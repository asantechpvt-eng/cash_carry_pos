// DB access for the retail Supplier Ledger (Xona parity Phase 4).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant. The pure
// rules (payable = opening + adjustments + POSTED GRNs − payments
// − sent RTV claims; the range filters activity only) live in
// lib/retail-ledgers.ts; this module only moves rows and shapes
// them for the API.
//
// Sources, and why there is exactly one of each:
//   * purchases — retail_grns with status 'posted' (038, 180).
//     A GRN is a payable only once POSTED from Goods Receipts
//     Posting: a merely received GRN has added no stock yet, so it
//     owes nothing yet. A GRN is never also posted to
//     supplier_transactions, so a purchase can never be
//     double-counted.
//   * returns — retail_purchase_returns with status 'sent' (059).
//     Draft returns are claims not yet made and do not count.
//   * opening / payment / adjustment — supplier_transactions (141),
//     signed like credit_transactions (039): payments stored
//     negative, openings positive. fetchActivity translates the
//     stored negative payment to the POSITIVE magnitude
//     summarizeSupplierLedger expects (Nov 9 payment-sign fix —
//     the store is the boundary; see the tx loop below). The
//     payable is always computed from these rows, so no stored
//     row ever needs correcting: a code-only fix is the whole fix.
// A GRN or return created from free text has supplier_id NULL; its
// supplier_name snapshot still belongs in the ledger, so unlinked
// rows are grouped by that snapshot name under a synthetic id
// `unlinked:<name>` (is_linked false — no payments or openings can
// be recorded against a name with no supplier row).
import type { PoolClient } from "pg";
import {
  attributeReturnBranch,
  type ReturnBranchLine,
} from "@/lib/retail-returns";
import {
  summarizeSupplierLedger,
  type RangeBounds,
  type SupplierLedgerActivityLike,
  type SupplierLedgerSummary,
} from "@/lib/retail-ledgers";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface SupplierLedgerRow {
  /** Supplier uuid, or `unlinked:<supplier_name>` for free-text rows. */
  id: string;
  name: string;
  phone: string;
  address: string;
  contact_name: string;
  is_linked: boolean;
  summary: SupplierLedgerSummary;
}

export interface SupplierLedgerEntry {
  id: string;
  kind: "purchase" | "opening" | "adjustment" | "payment" | "return";
  label: string;
  /** Signed delta to the payable (purchases/openings positive,
   *  payments/returns negative). */
  amount_paisa: number;
  ref: string | null;
  /** (Dec 3, owner order) The GRN behind a purchase entry — the
   *  Supplier Ledger's per-bill print loads that GRN's slip.
   *  Null for every other kind. */
  grn_id: string | null;
  note: string | null;
  created_at: string;
  balance_after_paisa: number;
  /** (213) How a payment moved + which bank; null on other kinds
   *  and legacy rows. tx_id is the supplier_transactions id a
   *  payment delete acts on. */
  payment_method: string | null;
  bank_name: string | null;
  tx_id: string | null;
}

export interface SupplierDetail {
  id: string;
  name: string;
  phone: string;
  address: string;
  contact_name: string;
  email: string;
  summary: SupplierLedgerSummary;
  entries: SupplierLedgerEntry[];
}

interface RawActivity extends SupplierLedgerActivityLike {
  supplier_id: string | null;
  supplier_name: string;
  ref: string | null;
  /** The GRN id behind a purchase row (Dec 3 ledger prints). */
  grn_id: string | null;
  note: string | null;
  payment_method: string | null;
  bank_name: string | null;
  tx_id: string | null;
}

/**
 * All ledger activity, optionally narrowed to one branch (Phase
 * B/D3, spec §3.4 — "existing supplier ledger + branch_id filter").
 * The branch attribution rules, and why they are what they are:
 *   * GRN purchases carry branch_id (038) — a NULL-branch GRN is a
 *     legacy row and belongs to the Main Branch.
 *   * Sent RTV claims (059) carry branch_id since 177 (DoE Train
 *     B): a claim with a stored branch belongs to that branch. A
 *     legacy NULL-branch claim falls back to the old batch
 *     attribution (attributeReturnBranch); anything else — mixed
 *     branches, or lines that name no batch — is consolidated-only
 *     and is EXCLUDED from a per-branch view rather than guessed at.
 *   * supplier_transactions (141, opening / payment / adjustment)
 *     carry branch_id since 177 (DoE Train B): a manual row with a
 *     stored branch belongs to that branch. A legacy NULL-branch
 *     row is consolidated-only and excluded from a per-branch view.
 * So a per-branch ledger is now the EXACT per-branch payable
 * (manual rows included) — the "future migration" the D3 notes
 * flagged is migration 177. The consolidated view (branchId null)
 * is exactly the old behaviour — every row, nothing filtered.
 */
async function fetchActivity(
  client: PoolClient,
  opts?: { branchId?: string | null },
): Promise<RawActivity[]> {
  const branchId = opts?.branchId ?? null;
  let mainBranchId: string | null = null;
  if (branchId !== null) {
    const main = await client.query<{ id: string }>(
      "SELECT id FROM branches ORDER BY created_at, name LIMIT 1",
    );
    mainBranchId = main.rows[0]?.id ?? null;
  }
  const [tx, grns, returns, returnLines] = await Promise.all([
    // (177, DoE Train B) Manual rows are branch-scoped now: a
    // per-branch view reads only this branch's stored rows; a
    // legacy NULL-branch row is consolidated-only, never guessed
    // into a branch. The consolidated view reads every row, as
    // before.
    client.query(
      `SELECT t.supplier_id, t.kind, t.amount_paisa, t.note, t.created_at, t.branch_id,
              t.payment_method, b.name AS bank_name,
              ('TX-' || substr(t.id::text, 1, 8)) AS ref, t.id
         FROM supplier_transactions t
         LEFT JOIN retail_banks b ON b.id = t.bank_id
        ${branchId !== null ? `WHERE t.branch_id = $1` : ""}
        ORDER BY t.created_at, t.id`,
      branchId !== null ? [branchId] : [],
    ),
    client.query(
      `SELECT supplier_id, supplier_name, total_cost_paisa, branch_id,
              COALESCE(posted_at, created_at) AS at, grn_no, id
         FROM retail_grns
        WHERE status = 'posted'
        ORDER BY at, id`,
    ),
    client.query(
      `SELECT supplier_id, supplier_name, total_claim_paisa, branch_id,
              COALESCE(sent_at, created_at) AS at, return_no, id
         FROM retail_purchase_returns
        WHERE status = 'sent'
        ORDER BY at, id`,
    ),
    branchId !== null
      ? client.query(
          `SELECT l.return_id, l.batch_id,
                  CASE WHEN l.batch_id IS NULL THEN NULL
                       ELSE COALESCE(loc.branch_id, (SELECT id FROM branches ORDER BY created_at, name LIMIT 1))
                  END AS batch_branch_id
             FROM retail_purchase_return_lines l
             LEFT JOIN stock_batches b ON b.id = l.batch_id
             LEFT JOIN stock_locations loc ON loc.id = b.location_id`,
        )
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
  ]);
  const out: RawActivity[] = [];
  for (const r of tx.rows) {
    // (177) JS-side branch filter — the same pattern as the GRN /
    // return loops below: the SQL already filters, but a row whose
    // stored branch is not this branch (or a legacy NULL-branch
    // row, which has no branch to claim it) never enters a
    // per-branch view. The consolidated view reads every row.
    if (branchId !== null && (r.branch_id as string | null) !== branchId)
      continue;
    // PAYMENT SIGN (Nov 9 fix — the bug D3 flagged and left open):
    // supplier_transactions stores a payment NEGATIVE, but
    // summarizeSupplierLedger + signedDelta take a POSITIVE payment
    // magnitude (see SupplierLedgerActivityLike: "positive magnitude
    // for purchase/payment/return"). Passing the stored value
    // through made `remaining -= amount` ADD the payment, so the
    // payable was overstated by 2x every payment (Ali Traders:
    // 150000 purchases + a 20000 payment showed 170000, correct
    // 130000) and manualPaidPaisa went negative. The store is the
    // boundary, so the translation lives here and nowhere else:
    // Math.abs also tolerates a payment stored positive. Openings /
    // adjustments are already signed and pass through unchanged.
    const kind = r.kind as "opening" | "adjustment" | "payment";
    const amountPaisa =
      kind === "payment"
        ? Math.abs(num(r.amount_paisa))
        : num(r.amount_paisa);
    out.push({
      kind,
      amount_paisa: amountPaisa,
      created_at: r.created_at as string,
      supplier_id: r.supplier_id as string,
      supplier_name: "",
      ref: r.ref as string,
      grn_id: null,
      note: (r.note as string) ?? null,
      payment_method: (r.payment_method as string | null) ?? null,
      bank_name: (r.bank_name as string | null) ?? null,
      tx_id: r.id as string,
    });
  }
  for (const r of grns.rows) {
    // Branch filter on purchases: the GRN's own branch, or the Main
    // Branch for a legacy NULL-branch GRN.
    if (branchId !== null) {
      const grnBranchId = (r.branch_id as string | null) ?? null;
      const attributed = grnBranchId ?? mainBranchId;
      if (attributed !== branchId) continue;
    }
    out.push({
      kind: "purchase",
      amount_paisa: num(r.total_cost_paisa),
      created_at: r.at as string,
      supplier_id: (r.supplier_id as string | null) ?? null,
      supplier_name: r.supplier_name as string,
      ref: r.grn_no as string,
      grn_id: r.id as string,
      note: null,
      payment_method: null,
      bank_name: null,
      tx_id: null,
    });
  }
  // Per-return branch attribution (only fetched for a branch view):
  // a return with a stored branch_id (177) belongs to that branch;
  // a legacy NULL-branch return falls back to batch attribution —
  // attributable only when its lines' named batches all sit at one
  // branch; anything else stays consolidated-only.
  const linesByReturn = new Map<string, ReturnBranchLine[]>();
  for (const l of returnLines.rows) {
    const list = linesByReturn.get(l.return_id as string) ?? [];
    list.push({
      batch_id: (l.batch_id as string | null) ?? null,
      batch_branch_id: (l.batch_branch_id as string | null) ?? null,
    });
    linesByReturn.set(l.return_id as string, list);
  }
  for (const r of returns.rows) {
    if (branchId !== null) {
      const stored = (r.branch_id as string | null) ?? null;
      const attributed =
        stored ??
        attributeReturnBranch(linesByReturn.get(r.id as string) ?? [])
          .branchId;
      if (attributed !== branchId) continue;
    }
    out.push({
      kind: "return",
      amount_paisa: num(r.total_claim_paisa),
      created_at: r.at as string,
      supplier_id: (r.supplier_id as string | null) ?? null,
      supplier_name: r.supplier_name as string,
      ref: r.return_no as string,
      grn_id: null,
      note: null,
      payment_method: null,
      bank_name: null,
      tx_id: null,
    });
  }
  out.sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  return out;
}

const KIND_LABELS: Record<RawActivity["kind"], string> = {
  purchase: "Purchase (GRN)",
  opening: "Opening Balance",
  adjustment: "Adjustment",
  payment: "Payment",
  return: "Purchase Return",
};

function signedDelta(a: RawActivity): number {
  if (a.kind === "purchase") return a.amount_paisa;
  if (a.kind === "payment" || a.kind === "return") return -a.amount_paisa;
  return a.amount_paisa; // opening / adjustment: already signed
}

/** Every supplier with their payable position, plus one synthetic
 *  row per unlinked supplier name that has GRN/RTV activity.
 *  opts.branchId narrows to one branch's attributable activity
 *  (D3 — see fetchActivity); null/omitted is the consolidated
 *  ledger, exactly as before. */
export async function fetchSupplierLedger(
  client: PoolClient,
  bounds: RangeBounds | null,
  opts?: { branchId?: string | null },
): Promise<SupplierLedgerRow[]> {
  const suppliers = await client.query(
    `SELECT id, name, phone, address, contact_name
       FROM suppliers
      WHERE is_active = true
      ORDER BY name`,
  );
  const activity = await fetchActivity(client, opts);
  const byKey = new Map<string, RawActivity[]>();
  for (const a of activity) {
    const key = a.supplier_id ?? `unlinked:${a.supplier_name}`;
    const list = byKey.get(key) ?? [];
    list.push(a);
    byKey.set(key, list);
  }
  const rows: SupplierLedgerRow[] = [];
  for (const s of suppliers.rows) {
    const id = s.id as string;
    rows.push({
      id,
      name: s.name as string,
      phone: (s.phone as string) ?? "",
      address: (s.address as string) ?? "",
      contact_name: (s.contact_name as string) ?? "",
      is_linked: true,
      summary: summarizeSupplierLedger(byKey.get(id) ?? [], bounds),
    });
  }
  for (const [key, list] of byKey) {
    if (!key.startsWith("unlinked:")) continue;
    const name = key.slice("unlinked:".length);
    rows.push({
      id: key,
      name: `${name} (unlinked)`,
      phone: "",
      address: "",
      contact_name: "",
      is_linked: false,
      summary: summarizeSupplierLedger(list, bounds),
    });
  }
  return rows.sort(
    (a, b) =>
      b.summary.remainingBalancePaisa - a.summary.remainingBalancePaisa ||
      a.name.localeCompare(b.name),
  );
}

/** One supplier's full ledger: header figures + every entry,
 *  newest first, with a running balance. Unlinked names have no
 *  detail (there is no supplier row to pay against).
 *  opts.branchId narrows to one branch's attributable activity
 *  (D3 — see fetchActivity); null/omitted is consolidated. */
export async function fetchSupplierDetail(
  client: PoolClient,
  supplierId: string,
  bounds: RangeBounds | null,
  opts?: { branchId?: string | null },
): Promise<SupplierDetail | null> {
  const res = await client.query(
    `SELECT id, name, phone, address, contact_name, email
       FROM suppliers
      WHERE id = $1 AND is_active = true`,
    [supplierId],
  );
  const supplier = res.rows[0] as Record<string, unknown> | undefined;
  if (!supplier) return null;
  const activity = (await fetchActivity(client, opts)).filter(
    (a) => a.supplier_id === supplierId,
  );
  const summary = summarizeSupplierLedger(activity, bounds);
  const entries: SupplierLedgerEntry[] = [];
  let running = 0;
  for (const a of activity) {
    running += signedDelta(a);
    entries.push({
      id: `${a.kind}-${a.ref ?? a.created_at}`,
      kind: a.kind,
      label: KIND_LABELS[a.kind],
      amount_paisa: signedDelta(a),
      ref: a.ref,
      grn_id: a.grn_id,
      note: a.note,
      created_at: a.created_at as string,
      balance_after_paisa: running,
      payment_method: a.payment_method,
      bank_name: a.bank_name,
      tx_id: a.tx_id,
    });
  }
  entries.reverse();
  return {
    id: supplier.id as string,
    name: supplier.name as string,
    phone: (supplier.phone as string) ?? "",
    address: (supplier.address as string) ?? "",
    contact_name: (supplier.contact_name as string) ?? "",
    email: (supplier.email as string) ?? "",
    summary,
    entries,
  };
}

/** Does this supplier exist (active) in this tenant? */
export async function supplierExists(
  client: PoolClient,
  supplierId: string,
): Promise<boolean> {
  const res = await client.query(
    "SELECT id FROM suppliers WHERE id = $1 AND is_active = true",
    [supplierId],
  );
  return res.rowCount !== 0;
}

/** Current all-time payable for one supplier (0 when no rows). */
export async function fetchSupplierPayable(
  client: PoolClient,
  supplierId: string,
): Promise<number> {
  const activity = (await fetchActivity(client)).filter(
    (a) => a.supplier_id === supplierId,
  );
  return summarizeSupplierLedger(activity, null).remainingBalancePaisa;
}

/** Total outstanding supplier payable for the whole tenant — the
 *  ONE figure every "Payable" display shows (counter header,
 *  dashboard card, Suppliers page total). It is the A-05
 *  definition exactly: Σ signed remaining balances over
 *  fetchSupplierLedger(client, null) — GRN payables (keyed off
 *  total_cost_paisa) minus supplier payments and returns, all-time
 *  and chain-wide. A negative per-supplier balance is money that
 *  supplier owes us and nets against what we owe the others,
 *  exactly as A-05 and the per-branch report do, so the counter,
 *  the dashboard, the Suppliers page and A-05 always agree to the
 *  paisa. Unlinked GRN/RTV names are included (they are ledger
 *  rows too). */
export async function fetchTotalPayablePaisa(
  client: PoolClient,
): Promise<number> {
  const rows = await fetchSupplierLedger(client, null);
  return rows.reduce((s, r) => s + r.summary.remainingBalancePaisa, 0);
}

// ---------------------------------------------------------------------------
// Exact per-branch supplier payables (177, DoE Train B).
// ---------------------------------------------------------------------------

export interface PerBranchSupplierPayableRow {
  id: string;
  name: string;
  phone: string;
  payable_paisa: number;
}

export interface PerBranchPayables {
  branch_id: string;
  branch_name: string;
  suppliers: PerBranchSupplierPayableRow[];
  total_payable_paisa: number;
}

export interface PerBranchSupplierPayablesReport {
  branches: PerBranchPayables[];
  /** Σ of the per-branch totals (signed — a negative payable is
   *  money the supplier owes us and stays negative here). */
  total_payable_paisa: number;
  /** The consolidated (tenant-wide) payable, for reconciliation. */
  consolidated_total_paisa: number;
  /** consolidated − Σ branches: the legacy NULL-branch rows no
   *  branch can claim (manual rows + unattributable returns
   *  written before 177). Zero on a tenant whose history is
   *  fully branch-stamped. */
  unattributed_paisa: number;
}

/**
 * Every branch's exact payable, from the same fetchSupplierLedger
 * the ledger screen uses — GRNs of the branch + stored-branch
 * returns + stored-branch manual rows (177) — so the report can
 * never disagree with the per-branch ledger. Suppliers with a
 * zero payable at a branch are omitted from that branch's list.
 * The identity consolidated = Σ branches + unattributed holds
 * exactly: a row is either in exactly one branch or in none
 * (legacy NULL-branch), never in two.
 */
export async function fetchPerBranchSupplierPayables(
  client: PoolClient,
): Promise<PerBranchSupplierPayablesReport> {
  const branchesRes = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM branches WHERE is_active = true ORDER BY created_at, name",
  );
  const branches: PerBranchPayables[] = [];
  let total = 0;
  for (const b of branchesRes.rows) {
    const rows = await fetchSupplierLedger(client, null, {
      branchId: b.id as string,
    });
    const suppliers: PerBranchSupplierPayableRow[] = [];
    let branchTotal = 0;
    for (const r of rows) {
      const payable = r.summary.remainingBalancePaisa;
      if (payable === 0) continue;
      suppliers.push({
        id: r.id,
        name: r.name,
        phone: r.phone,
        payable_paisa: payable,
      });
      branchTotal += payable;
    }
    total += branchTotal;
    branches.push({
      branch_id: b.id as string,
      branch_name: b.name as string,
      suppliers,
      total_payable_paisa: branchTotal,
    });
  }
  const consolidatedRows = await fetchSupplierLedger(client, null);
  const consolidated = consolidatedRows.reduce(
    (s, r) => s + r.summary.remainingBalancePaisa,
    0,
  );
  return {
    branches,
    total_payable_paisa: total,
    consolidated_total_paisa: consolidated,
    unattributed_paisa: consolidated - total,
  };
}

/** Insert one supplier ledger row and return the new payable. The
 *  caller has already validated the sign convention for the kind:
 *  payments are passed NEGATIVE, openings positive. */
export const SUPPLIER_ENTRY_BRANCH_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate an optional branchId from a manual-entry body (177, DoE
 * Train B): absent/empty → null (unscoped — the row stays
 * consolidated-only); a UUID naming no ACTIVE branch → error.
 * Runs inside the caller's withTenant transaction, so RLS confines
 * the branch lookup to the caller's tenant.
 */
export async function resolveSupplierEntryBranchId(
  client: PoolClient,
  raw: unknown,
): Promise<{ branchId: string | null } | { error: string }> {
  if (raw === undefined || raw === null || raw === "") {
    return { branchId: null };
  }
  if (typeof raw !== "string" || !SUPPLIER_ENTRY_BRANCH_UUID_RE.test(raw)) {
    return { error: "branchId must be a valid id" };
  }
  const res = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [raw],
  );
  if (res.rowCount === 0) return { error: "Unknown branch" };
  return { branchId: raw };
}
export async function insertSupplierEntry(
  client: PoolClient,
  args: {
    tenantId: string;
    supplierId: string;
    kind: "payment" | "opening" | "adjustment";
    amountPaisa: number;
    note: string | null;
    createdBy: string;
    /** (177, DoE Train B) The branch this manual row belongs to —
     *  null when the caller works unscoped (single-branch shops).
     *  A stored branch is what makes the per-branch payable exact. */
    branchId?: string | null;
    /** (Dec 7, Record Payment date) The entry's business date as an
     *  ISO timestamptz — noon Asia/Karachi on the chosen day, so the
     *  PKT-date reads (ledger, reports) land on that day. Absent =
     *  the row keeps created_at DEFAULT now(). */
    createdAt?: string | null;
    /** (213) How the money moved + which bank — a payment without
     *  these never moved bank cash (owner Dec 9). */
    paymentMethod?: string | null;
    capitalPerson?: string | null;
    bankId?: string | null;
    /** (Mixfix A4) Actor till stamp; ensured here when absent. */
    tillCounterNo?: number | null;
  },
): Promise<{ id: string; payable_paisa: number }> {
  // (Mixfix A4, Dec 17) Ensure BEFORE insert + explicit stamp —
  // see insertCreditEntry.
  const tillCounterNo =
    args.tillCounterNo !== undefined
      ? args.tillCounterNo
      : await ensureTillCounterNo(client, args.tenantId, args.createdBy);
  const res = await client.query<{ id: string }>(
    `INSERT INTO supplier_transactions
       (tenant_id, supplier_id, kind, amount_paisa, note, created_by, branch_id,
        payment_method, bank_id, capital_person, till_counter_no${args.createdAt ? ", created_at" : ""})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${args.createdAt ? ", $12::timestamptz" : ""})
     RETURNING id`,
    [
      args.tenantId,
      args.supplierId,
      args.kind,
      args.amountPaisa,
      args.note,
      args.createdBy,
      args.branchId ?? null,
      args.paymentMethod ?? null,
      args.bankId ?? null,
      args.capitalPerson ?? null,
      tillCounterNo,
      ...(args.createdAt ? [args.createdAt] : []),
    ],
  );
  return {
    id: res.rows[0]?.id ?? null,
    payable_paisa: await fetchSupplierPayable(client, args.supplierId),
  };
}
