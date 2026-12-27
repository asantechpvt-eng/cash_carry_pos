// Offline money sync receivers (mix audit Dec 18, 2026, slice C).
//
// Sales already replay paisa-exact through the push route; every
// other money row recorded offline — expense, supplier payment,
// customer receipt, till Receiving / Head Office / safe drop /
// bank deposit, posted GRN, session close, sale void, and
// cancel-after-sync deletes — now lands on live through here.
//
// Exactness rules (owner: hisaab kitab kabhi farq na aye):
//   * The row keeps its offline UUID. Re-push = duplicate:true,
//     nothing changes; the delta pull upserts by the same id, so
//     local + live can never double-count khata/drawer/stock.
//   * Amount, date, branch, till stamp, cashier, method, bank
//     and note land exactly as stored offline. Creation gates
//     (payable cap, drawer cap, period guards at punch time) are
//     NOT re-run — the money already moved at the counter;
//     stranding it would lose a real entry. A closed accounting
//     period on live still refuses the journal, and the row
//     parks with that reason for the owner.
//   * The journal leg is re-posted through the same helpers the
//     live routes use (injected as deps by the push route), so
//     Account Transactions / bank / profit tie to the row.
//   * Referenced masters created offline (Head Office account,
//     expense head/category, supplier, customer) are created or
//     mapped by their natural identity (account code, category
//     name, customer phone) instead of parking the money.
//   * A session close that conflicts with a DIFFERENT live close
//     of the same drawer parks with both figures — never a
//     silent overwrite. A re-close of our own synced close
//     (payload.supersedes) updates exact.
//
// This file has no runtime imports from the journal stores: the
// push route injects them, so the exact-figure tests drive the
// real receiver logic against a fake client.
import {
  grnEffectiveUnitCostPaisa,
  planBatchMerges,
  weightedAverageCostPaisa,
} from "./retail-stock.ts";

export interface MoneySyncSession {
  tenantId: string;
  userId: string;
  pinVerified: boolean;
  role: string | null;
}

type JournalResult = { journalEntryId: string | null } | MoneyFailure;
type MoneyFailure = { status: number; payload: { error?: string } };

export interface MoneySyncDeps {
  journalExpense: (
    client: never,
    session: MoneySyncSession,
    expense: {
      id: string;
      branch_id: string;
      account_id: string;
      amount_paisa: number;
      expense_date: string;
      paid_from?: string;
      credit_code?: string;
      memo?: string;
    },
  ) => Promise<{ id: string } | MoneyFailure>;
  journalSupplierPayment: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  journalCustomerReceipt: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  journalReceiving: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  journalOwnerCashOut: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  journalBankDeposit: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  journalGrnPost: (
    client: never,
    session: MoneySyncSession,
    args: Record<string, unknown>,
  ) => Promise<JournalResult>;
  reverseJournalEntry: (
    client: never,
    session: MoneySyncSession,
    entryId: string,
    opts: { requirePin: boolean; memo?: string },
  ) => Promise<Record<string, unknown> | MoneyFailure>;
  syncCashVarianceHit: (
    client: never,
    session: MoneySyncSession,
    count: {
      id: string;
      branch_id: string | null;
      counter_no: number;
      business_date: string;
      variance_paisa: number | null;
      counted_by: string;
    },
  ) => Promise<void>;
  voidRetailSale: (
    client: never,
    saleId: string,
    reason: string,
  ) => Promise<Record<string, unknown> | { error: string; status: number }>;
  resolveDefaultGrnLocationId: (
    client: never,
    session: MoneySyncSession,
    branchId: string | null,
  ) => Promise<{ locationId: string | null; branchScoped: boolean }>;
  audit: (
    client: never,
    session: MoneySyncSession,
    action: string,
    entityType: string,
    entityId: string | null,
    details?: Record<string, unknown>,
  ) => Promise<void>;
}

export type MoneySyncOutcome =
  | { duplicate: boolean; id: string; note?: string }
  | { error: string; status: number };

/** Thrown inside the receiver transaction so a failure after a
 *  write rolls the whole entry back and parks the outbox row
 *  with this reason — never a half-posted money row. */
export class MoneySyncParkError extends Error {
  status = 422;
  constructor(message: string) {
    super(message);
    this.name = "MoneySyncParkError";
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const MONEY_SYNC_ENTITIES = [
  "expense",
  "supplier_entry",
  "customer_entry",
  "cash_movement",
  "grn",
  "session_close",
  "sale_void",
] as const;

function isFailure(v: unknown): v is MoneyFailure {
  return (
    !!v &&
    typeof v === "object" &&
    "status" in (v as Record<string, unknown>) &&
    "payload" in (v as Record<string, unknown>)
  );
}

function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown, max = 1000): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function uuid(v: unknown): string | null {
  return typeof v === "string" && UUID_RE.test(v) ? v : null;
}

function intOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Math.trunc(num(v));
}

/** Counter number on a synced money row (owner Dec 18): a real
 *  till only — Counter 1..79, Supervisor 80..89, Owner 90..99 —
 *  so Counter 3 money lands in Counter 3's own drawer and a
 *  made-up number parks instead of opening a phantom drawer.
 *  (Audit fix B, Dec 18) A MISSING counter parks too — it must
 *  never default to Counter 1 and charge that drawer. */
function syncCounterNo(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
}

interface Ctx {
  tenantId: string;
  /** Pinned sync user — fallback actor only. */
  syncUserId: string;
  deps: MoneySyncDeps;
}

// The entry belongs to the till that recorded it, not the
// pinned sync user (same rule as offline bills): stamped
// cashier when that user exists on live, else the till
// identity's user, else the pinned sync user. The till stamp
// itself is carried in the payload and wins for attribution.
async function resolveActor(
  client: QueryClient,
  ctx: Ctx,
  createdBy: unknown,
  tillCounterNo: unknown,
): Promise<string> {
  const stamped = uuid(createdBy);
  if (stamped) {
    const byId = await client.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [ctx.tenantId, stamped],
    );
    if (byId.rows[0]) return byId.rows[0].id as string;
  }
  const till = intOrNull(tillCounterNo);
  if (till !== null && till >= 1 && till <= 99) {
    const tillUser = await client.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND till_counter_no = $2 LIMIT 1`,
      [ctx.tenantId, till],
    );
    if (tillUser.rows[0]) return tillUser.rows[0].id as string;
  }
  return ctx.syncUserId;
}

function sessionFor(ctx: Ctx, userId: string): MoneySyncSession {
  return { tenantId: ctx.tenantId, userId, pinVerified: false, role: null };
}

/** The pinned sync user is only a fallback actor, but if its id is
 *  wrong or the account was deactivated, every journal leg that
 *  falls back to it dies on the journal_entries posted_by FK and
 *  the whole sync run stops on a 500 (live incident Dec 27, 2026:
 *  OFFLINE_SYNC_USER_ID pointed at a user id that does not exist
 *  on live, so 93 waiting expenses could not move). Self-heal:
 *  a pinned id that is not an ACTIVE user of this tenant falls
 *  back to the tenant's active owner, then to the earliest
 *  active user — a configuration slip can never strand the queue
 *  again. */
export async function resolveEffectiveSyncUserId(
  client: QueryClient,
  tenantId: string,
  pinnedId: string,
): Promise<string> {
  const users = await client.query(
    `SELECT id, role_id, is_active FROM users
      WHERE tenant_id = $1 ORDER BY created_at ASC`,
    [tenantId],
  );
  const active = users.rows.filter((r) => r.is_active !== false);
  if (pinnedId && active.some((r) => r.id === pinnedId)) return pinnedId;
  const roles = await client.query(
    `SELECT id, name FROM roles WHERE tenant_id = $1`,
    [tenantId],
  );
  const ownerRoleIds = new Set(
    roles.rows
      .filter((r) => String(r.name ?? "").toLowerCase() === "owner")
      .map((r) => r.id),
  );
  const owner = active.find((r) => ownerRoleIds.has(r.role_id as string));
  if (owner) return owner.id as string;
  if (active[0]) return active[0].id as string;
  return pinnedId;
}

/** A foreign-key failure (PG 23503) while replaying ONE offline
 *  entry means that entry points at a record the live server
 *  does not have — a per-entry problem, never a server fault.
 *  It parks with its reason like every other entry-level
 *  refusal; the rest of the run keeps moving. */
export function isMissingLiveRecordError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { code?: unknown }).code === "23503"
  );
}

export const MISSING_LIVE_RECORD_PARK =
  "This entry points to a record that is not on the live server — parked for checking, nothing was lost";

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

async function branchOk(
  client: QueryClient,
  branchId: string | null,
): Promise<boolean> {
  if (!branchId) return true;
  const r = await client.query(`SELECT id FROM branches WHERE id = $1 LIMIT 1`, [
    branchId,
  ]);
  return r.rows.length > 0;
}

async function bankName(
  client: QueryClient,
  bankId: string | null,
): Promise<string | null | undefined> {
  if (!bankId) return null;
  const r = await client.query(
    `SELECT name FROM retail_banks WHERE id = $1 LIMIT 1`,
    [bankId],
  );
  return r.rows[0] ? (r.rows[0].name as string) : undefined;
}

/** Head Office account created offline: same id when free, the
 *  live account of the same name when it already exists (the
 *  unique active-name index), else insert exact snapshot. */
async function ensureHOfficeAccount(
  client: QueryClient,
  ctx: Ctx,
  snap: Record<string, unknown> | null,
  actorId: string,
): Promise<string | null> {
  if (!snap) return null;
  const id = uuid(snap.id);
  const name = str(snap.name, 200);
  if (!id || !name) return null;
  const byId = await client.query(
    `SELECT id FROM h_office_accounts WHERE id = $1 LIMIT 1`,
    [id],
  );
  if (byId.rows[0]) return id;
  const byName = await client.query(
    `SELECT id FROM h_office_accounts
      WHERE tenant_id = $1 AND lower(name) = lower($2) AND is_active = true
      LIMIT 1`,
    [ctx.tenantId, name],
  );
  if (byName.rows[0]) return byName.rows[0].id as string;
  await client.query(
    `INSERT INTO h_office_accounts
       (id, tenant_id, name, phone, note, opening_balance_paisa, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      id,
      ctx.tenantId,
      name,
      str(snap.phone, 60),
      str(snap.note, 500),
      Math.trunc(num(snap.openingBalancePaisa)),
      actorId,
    ],
  );
  return id;
}

/** Chart account (expense head / receiving type): map by code
 *  first — the offline seed chart carries its own UUIDs for the
 *  same codes, and the code is the identity the journal reads. */
async function ensureAccount(
  client: QueryClient,
  ctx: Ctx,
  snap: Record<string, unknown> | null,
): Promise<{ id: string; code: string | null; name: string | null } | null> {
  if (!snap) return null;
  const id = uuid(snap.id);
  const code = str(snap.code, 20);
  const name = str(snap.name, 200);
  if (code) {
    const byCode = await client.query(
      `SELECT id, code, name FROM accounts
        WHERE tenant_id = $1 AND code = $2 LIMIT 1`,
      [ctx.tenantId, code],
    );
    if (byCode.rows[0]) {
      return {
        id: byCode.rows[0].id as string,
        code: byCode.rows[0].code as string,
        name: byCode.rows[0].name as string,
      };
    }
  }
  if (id) {
    const byId = await client.query(
      `SELECT id, code, name FROM accounts WHERE id = $1 LIMIT 1`,
      [id],
    );
    if (byId.rows[0]) {
      return {
        id,
        code: (byId.rows[0].code as string) ?? code,
        name: (byId.rows[0].name as string) ?? name,
      };
    }
  }
  if (!id || !code || !name) return null;
  const type = ["asset", "liability", "income", "expense", "equity"].includes(
    String(snap.type),
  )
    ? String(snap.type)
    : "expense";
  await client.query(
    `INSERT INTO accounts (id, tenant_id, code, name, type, is_system)
     VALUES ($1,$2,$3,$4,$5,false)`,
    [id, ctx.tenantId, code, name, type],
  );
  return { id, code, name };
}

async function ensureExpenseCategory(
  client: QueryClient,
  ctx: Ctx,
  snap: Record<string, unknown> | null,
  accountId: string,
): Promise<string | null> {
  if (!snap) return null;
  const id = uuid(snap.id);
  const name = str(snap.name, 200);
  if (id) {
    const byId = await client.query(
      `SELECT id FROM expense_categories WHERE id = $1 LIMIT 1`,
      [id],
    );
    if (byId.rows[0]) return id;
  }
  if (name) {
    const byName = await client.query(
      `SELECT id FROM expense_categories
        WHERE tenant_id = $1 AND name = $2 LIMIT 1`,
      [ctx.tenantId, name],
    );
    if (byName.rows[0]) return byName.rows[0].id as string;
  }
  if (!id || !name) return null;
  await client.query(
    `INSERT INTO expense_categories (id, tenant_id, name, account_id, is_system)
     VALUES ($1,$2,$3,$4,false)`,
    [id, ctx.tenantId, name, accountId],
  );
  return id;
}

async function ensureSupplier(
  client: QueryClient,
  ctx: Ctx,
  snap: Record<string, unknown> | null,
): Promise<string | null> {
  if (!snap) return null;
  const id = uuid(snap.id);
  const name = str(snap.name, 200);
  if (!id) return null;
  const byId = await client.query(`SELECT id FROM suppliers WHERE id = $1 LIMIT 1`, [
    id,
  ]);
  if (byId.rows[0]) return id;
  if (!name) return null;
  // Inserted under its offline UUID as its own supplier: merging
  // by name could mix two real same-name suppliers' khata. The
  // figures stay exact; the owner can merge parties on live.
  await client.query(
    `INSERT INTO suppliers (id, tenant_id, name, contact_name, phone, email, address)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      id,
      ctx.tenantId,
      name,
      str(snap.contactName, 200),
      str(snap.phone, 60),
      str(snap.email, 200),
      str(snap.address, 500),
    ],
  );
  return id;
}

async function ensureCustomer(
  client: QueryClient,
  ctx: Ctx,
  snap: Record<string, unknown> | null,
): Promise<string | null> {
  if (!snap) return null;
  const id = uuid(snap.id);
  const name = str(snap.name, 200);
  if (!id) return null;
  const byId = await client.query(`SELECT id FROM customers WHERE id = $1 LIMIT 1`, [
    id,
  ]);
  if (byId.rows[0]) return id;
  const phoneNormalized = str(snap.phoneNormalized, 40);
  if (phoneNormalized) {
    // Phone is the customer identity (unique index): the same
    // person created offline and on live is one khata, never two.
    const byPhone = await client.query(
      `SELECT id FROM customers
        WHERE tenant_id = $1 AND phone_normalized = $2
          AND merged_into_id IS NULL LIMIT 1`,
      [ctx.tenantId, phoneNormalized],
    );
    if (byPhone.rows[0]) return byPhone.rows[0].id as string;
  }
  if (!name) return null;
  await client.query(
    `INSERT INTO customers (id, tenant_id, name, phone, phone_normalized, email, address)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      id,
      ctx.tenantId,
      name,
      str(snap.phone, 60) ?? phoneNormalized ?? "",
      phoneNormalized ?? "",
      str(snap.email, 200),
      str(snap.address, 500),
    ],
  );
  return id;
}

// ---------------------------------------------------------------------------
// Expense
// ---------------------------------------------------------------------------

async function receiveExpense(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const amount = Math.trunc(num(p.amountPaisa));
  const date = typeof p.expenseDate === "string" ? p.expenseDate : "";
  const branchId = uuid(p.branchId);
  const paidFrom = ["cash", "card", "bank", "h_office"].includes(
    String(p.paidFrom),
  )
    ? String(p.paidFrom)
    : "cash";
  const status = p.status === "voided" ? "voided" : "active";
  if (!id || amount <= 0 || !DATE_RE.test(date) || !branchId) {
    return { error: "This offline expense is incomplete — parked for checking", status: 422 };
  }
  if (!(await branchOk(client, branchId))) {
    return { error: "This offline expense names a branch that is not on the live server — parked for checking", status: 422 };
  }
  const bankId = uuid(p.bankId);
  const liveBankName = await bankName(client, bankId);
  if (liveBankName === undefined) {
    return { error: "This offline expense names a bank that is not on the live server — parked for checking", status: 422 };
  }
  const actorId = await resolveActor(client, ctx, p.createdBy, p.tillCounterNo);
  const session = sessionFor(ctx, actorId);
  const account = await ensureAccount(
    client,
    ctx,
    (p.account as Record<string, unknown>) ?? null,
  );
  if (!account) {
    return { error: "This offline expense head is not on the live server — parked for checking", status: 422 };
  }
  const categoryId = await ensureExpenseCategory(
    client,
    ctx,
    (p.category as Record<string, unknown>) ?? null,
    account.id,
  );
  if (!categoryId) {
    return { error: "This offline expense category is not on the live server — parked for checking", status: 422 };
  }
  const hOfficeId = await ensureHOfficeAccount(
    client,
    ctx,
    (p.hOfficeAccount as Record<string, unknown>) ?? null,
    actorId,
  );
  if (paidFrom === "h_office" && !hOfficeId) {
    return { error: "This offline expense names a Head Office account that could not be created on live — parked for checking", status: 422 };
  }

  const existing = await client.query(
    `SELECT id, amount_paisa, expense_date::text AS expense_date, status,
            paid_from, journal_entry_id
       FROM expenses WHERE id = $1 LIMIT 1`,
    [id],
  );
  const memo = expenseMemo(p, account.name, liveBankName ?? null);
  const creditCode =
    paidFrom === "card"
      ? "1010"
      : paidFrom === "bank"
        ? "1040"
        : paidFrom === "h_office"
          ? "3000"
          : "1000";

  if (existing.rows[0]) {
    const row = existing.rows[0];
    const sameMoney =
      num(row.amount_paisa) === amount &&
      String(row.expense_date).slice(0, 10) === date &&
      row.paid_from === paidFrom &&
      row.status === status;
    if (sameMoney) {
      await client.query(
        `UPDATE expenses SET note = $2, paid_to = $3, updated_at = now()
          WHERE id = $1`,
        [id, str(p.note, 1000), str(p.paidTo, 200)],
      );
      return { duplicate: true, id };
    }
    // Edited or voided offline after it synced: reverse the old
    // journal and repost exact, like the live edit path.
    if (row.journal_entry_id) {
      const reversal = await ctx.deps.reverseJournalEntry(
        client as never,
        session,
        row.journal_entry_id as string,
        { requirePin: false, memo: `Expense ${id} corrected offline — reversal` },
      );
      if (isFailure(reversal)) {
        throw new MoneySyncParkError(
          reversal.payload?.error ?? "The expense journal could not be reversed",
        );
      }
    }
    let journalEntryId: string | null = null;
    if (status === "active") {
      const entry = await ctx.deps.journalExpense(client as never, session, {
        id,
        branch_id: branchId,
        account_id: account.id,
        amount_paisa: amount,
        expense_date: date,
        paid_from: paidFrom === "bank" ? "bank" : "cash",
        credit_code: creditCode,
        memo,
      });
      if (isFailure(entry)) {
        throw new MoneySyncParkError(
          entry.payload?.error ?? "The expense could not be journalled",
        );
      }
      journalEntryId = entry.id;
    }
    await client.query(
      `UPDATE expenses
          SET branch_id = $2, category_id = $3, account_id = $4,
              amount_paisa = $5, expense_date = $6::date, note = $7,
              status = $8, paid_from = $9, bank_id = $10,
              journal_entry_id = $11, paid_to = $12, paid_by = $13,
              h_office_account_id = $14, till_counter_no = $15,
              updated_at = now()
        WHERE id = $1`,
      [
        id, branchId, categoryId, account.id, amount, date,
        str(p.note, 1000), status, paidFrom, bankId, journalEntryId,
        str(p.paidTo, 200), str(p.paidBy, 200), hOfficeId,
        intOrNull(p.tillCounterNo),
      ],
    );
    await ctx.deps.audit(client as never, session, "retail.expense.sync_update", "expense", id, {
      amount_paisa: amount, expense_date: date, status,
    });
    return { duplicate: false, id, note: "updated" };
  }

  let journalEntryId: string | null = null;
  if (status === "active") {
    const entry = await ctx.deps.journalExpense(client as never, session, {
      id,
      branch_id: branchId,
      account_id: account.id,
      amount_paisa: amount,
      expense_date: date,
      paid_from: paidFrom === "bank" ? "bank" : "cash",
      credit_code: creditCode,
      memo,
    });
    if (isFailure(entry)) {
      return { error: entry.payload?.error ?? "The expense could not be journalled", status: 422 };
    }
    journalEntryId = entry.id;
  }
  await client.query(
    `INSERT INTO expenses
       (id, tenant_id, branch_id, category_id, account_id, amount_paisa,
        expense_date, note, status, paid_from, bank_id, journal_entry_id,
        created_by, paid_to, paid_by, h_office_account_id, till_counter_no,
        created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
             COALESCE($18::timestamptz, now()))`,
    [
      id, ctx.tenantId, branchId, categoryId, account.id, amount, date,
      str(p.note, 1000), status, paidFrom, bankId, journalEntryId, actorId,
      str(p.paidTo, 200), str(p.paidBy, 200), hOfficeId,
      intOrNull(p.tillCounterNo),
      typeof p.createdAt === "string" ? p.createdAt : null,
    ],
  );
  await ctx.deps.audit(client as never, session, "retail.expense.sync_create", "expense", id, {
    amount_paisa: amount, expense_date: date, paid_from: paidFrom,
    till_counter_no: intOrNull(p.tillCounterNo),
  });
  return { duplicate: false, id };
}

function expenseMemo(
  p: Record<string, unknown>,
  headName: string | null,
  liveBankName: string | null,
): string {
  const paidFrom = String(p.paidFrom || "cash");
  const hOffice = p.hOfficeAccount as Record<string, unknown> | null;
  const methodLabel =
    paidFrom === "card"
      ? `Card — ${liveBankName ?? str(p.bankName, 200) ?? "Card Bank"}`
      : paidFrom === "bank"
        ? `Bank Transfer — ${liveBankName ?? str(p.bankName, 200) ?? "Bank"}`
        : paidFrom === "h_office"
          ? `Head Office — ${str(hOffice?.name, 200) ?? "Head Office"}`
          : "Cash";
  const paidTo = str(p.paidTo, 200);
  const note = str(p.note, 1000);
  return `Expense — ${headName ?? "Other"}${paidTo ? ` to ${paidTo}` : ""}${note ? ` (${note})` : ""} (${methodLabel})`;
}

// ---------------------------------------------------------------------------
// Supplier / customer ledger entries
// ---------------------------------------------------------------------------

async function receiveLedgerEntry(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
  party: "supplier" | "customer",
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const amount = Math.trunc(num(p.amountPaisa));
  const kind = ["payment", "opening", "adjustment"].includes(String(p.kind))
    ? String(p.kind)
    : null;
  const branchId = uuid(p.branchId);
  const entryDate =
    typeof p.entryDate === "string" && DATE_RE.test(p.entryDate)
      ? p.entryDate
      : null;
  if (!id || amount === 0 || !kind || !entryDate) {
    return { error: `This offline ${party} entry is incomplete — parked for checking`, status: 422 };
  }
  // Sign convention is stored fact: payment negative, opening
  // positive. A payload breaking it is corrupt — park, never flip.
  if ((kind === "payment" && amount > 0) || (kind === "opening" && amount < 0)) {
    return { error: `This offline ${party} entry has the wrong sign — parked for checking`, status: 422 };
  }
  if (!(await branchOk(client, branchId))) {
    return { error: `This offline ${party} entry names a branch that is not on the live server — parked for checking`, status: 422 };
  }
  const bankId = uuid(p.bankId);
  const liveBankName = await bankName(client, bankId);
  if (liveBankName === undefined) {
    return { error: `This offline ${party} entry names a bank that is not on the live server — parked for checking`, status: 422 };
  }
  const table = party === "supplier" ? "supplier_transactions" : "credit_transactions";
  const partyColumn = party === "supplier" ? "supplier_id" : "customer_id";
  const existing = await client.query(
    `SELECT id, ${partyColumn} AS party_id, kind, amount_paisa
       FROM ${table} WHERE id = $1 LIMIT 1`,
    [id],
  );
  if (existing.rows[0]) {
    const row = existing.rows[0];
    if (num(row.amount_paisa) === amount && row.kind === kind) {
      return { duplicate: true, id };
    }
    return {
      error: `This offline ${party} entry already exists on live with different figures — parked for checking`,
      status: 422,
    };
  }
  const actorId = await resolveActor(client, ctx, p.createdBy, p.tillCounterNo);
  const session = sessionFor(ctx, actorId);
  const snap = (party === "supplier" ? p.supplier : p.customer) as
    | Record<string, unknown>
    | null;
  const partyId =
    party === "supplier"
      ? await ensureSupplier(client, ctx, snap)
      : await ensureCustomer(client, ctx, snap);
  if (!partyId) {
    return { error: `This offline ${party} is not on the live server — parked for checking`, status: 422 };
  }
  const method = str(p.paymentMethod, 40);
  await client.query(
    `INSERT INTO ${table}
       (id, tenant_id, ${partyColumn}, kind, amount_paisa, note, created_by,
        branch_id, payment_method, bank_id, capital_person, till_counter_no,
        created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
             COALESCE($13::timestamptz, now()))`,
    [
      id, ctx.tenantId, partyId, kind, amount, str(p.note, 1000), actorId,
      branchId, method, bankId, str(p.capitalPerson, 200),
      intOrNull(p.tillCounterNo),
      typeof p.createdAt === "string" ? p.createdAt : null,
    ],
  );
  if (kind === "payment") {
    const journalArgs = {
      txId: id,
      method: method ?? "cash",
      bankName: liveBankName ?? str(p.bankName, 200),
      capitalPerson: str(p.capitalPerson, 200),
      amountPaisa: Math.abs(amount),
      entryDate,
      branchId,
    };
    const journal =
      party === "supplier"
        ? await ctx.deps.journalSupplierPayment(client as never, session, {
            ...journalArgs,
            supplierName: str(snap?.name, 200) ?? "Supplier",
          })
        : await ctx.deps.journalCustomerReceipt(client as never, session, {
            ...journalArgs,
            customerName: str(snap?.name, 200) ?? "Customer",
          });
    if (isFailure(journal)) {
      // Throw, never return: the ledger row above must roll back
      // with the journal failure, or a retry would read it as a
      // duplicate and the journal leg would be lost forever.
      throw new MoneySyncParkError(
        journal.payload?.error ?? "The payment could not be journalled",
      );
    }
    if (journal.journalEntryId) {
      await client.query(
        `UPDATE ${table} SET journal_entry_id = $2 WHERE id = $1`,
        [id, journal.journalEntryId],
      );
    }
  }
  await ctx.deps.audit(
    client as never,
    session,
    party === "supplier" ? "retail.supplier.sync_entry" : "retail.credit.sync_entry",
    party,
    partyId,
    { tx_id: id, kind, amount_paisa: amount, payment_method: method, branch_id: branchId },
  );
  return { duplicate: false, id };
}

// ---------------------------------------------------------------------------
// Till cash movement (Receiving / Head Office / safe drop / deposit)
// ---------------------------------------------------------------------------

async function receiveCashMovement(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const amount = Math.trunc(num(p.amountPaisa));
  const kind = ["receiving", "owner_cash_out", "safe_drop", "bank_deposit"].includes(
    String(p.kind),
  )
    ? String(p.kind)
    : null;
  const date = typeof p.businessDate === "string" ? p.businessDate : "";
  const branchId = uuid(p.branchId);
  const counterNo = syncCounterNo(p.counterNo);
  if (!id || amount <= 0 || !kind || !DATE_RE.test(date) || counterNo === null) {
    return { error: "This offline cash movement is incomplete — parked for checking", status: 422 };
  }
  if (!(await branchOk(client, branchId))) {
    return { error: "This offline cash movement names a branch that is not on the live server — parked for checking", status: 422 };
  }
  const bankId = uuid(p.bankId);
  const liveBankName = await bankName(client, bankId);
  if (liveBankName === undefined) {
    return { error: "This offline cash movement names a bank that is not on the live server — parked for checking", status: 422 };
  }
  const existing = await client.query(
    `SELECT id, kind, amount_paisa FROM retail_cash_movements WHERE id = $1 LIMIT 1`,
    [id],
  );
  if (existing.rows[0]) {
    if (num(existing.rows[0].amount_paisa) === amount && existing.rows[0].kind === kind) {
      return { duplicate: true, id };
    }
    return { error: "This offline cash movement already exists on live with different figures — parked for checking", status: 422 };
  }
  const actorId = await resolveActor(client, ctx, p.createdBy, counterNo);
  const session = sessionFor(ctx, actorId);
  const hOfficeId = await ensureHOfficeAccount(
    client,
    ctx,
    (p.hOfficeAccount as Record<string, unknown>) ?? null,
    actorId,
  );
  const head = await ensureAccount(
    client,
    ctx,
    (p.accountHead as Record<string, unknown>) ?? null,
  );
  const method = str(p.paymentMethod, 40) ?? "cash";
  await client.query(
    `INSERT INTO retail_cash_movements
       (id, tenant_id, branch_id, counter_no, business_date, kind,
        amount_paisa, created_by, note, bank_id, account_head_id,
        party_name, payment_method, h_office_account_id, created_at)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,
             COALESCE($15::timestamptz, now()))`,
    [
      id, ctx.tenantId, branchId, counterNo, date, kind, amount, actorId,
      str(p.note, 1000), bankId, head?.id ?? null, str(p.partyName, 200),
      method, hOfficeId,
      typeof p.createdAt === "string" ? p.createdAt : null,
    ],
  );
  let journal: JournalResult | null = null;
  if (kind === "receiving") {
    const hOffice = p.hOfficeAccount as Record<string, unknown> | null;
    journal = await ctx.deps.journalReceiving(client as never, session, {
      movementId: id,
      note: str(p.note, 1000),
      amountPaisa: amount,
      entryDate: date,
      branchId,
      creditCode: head?.code ?? undefined,
      typeName: hOfficeId
        ? `Head Office — ${str(hOffice?.name, 200) ?? "Head Office"}`
        : head?.name ?? null,
      partyName: str(p.partyName, 200),
      paymentMethod: method,
      bankName: liveBankName ?? str(p.bankName, 200),
    });
  } else if (kind === "owner_cash_out") {
    journal = await ctx.deps.journalOwnerCashOut(client as never, session, {
      movementId: id,
      note: str(p.note, 1000),
      partyName: str(p.partyName, 200),
      paymentMethod: method,
      bankName: liveBankName ?? str(p.bankName, 200),
      amountPaisa: amount,
      entryDate: date,
      branchId,
    });
  } else if (kind === "bank_deposit") {
    journal = await ctx.deps.journalBankDeposit(client as never, session, {
      movementId: id,
      amountPaisa: amount,
      entryDate: date,
      branchId,
    });
  }
  if (journal && isFailure(journal)) {
    throw new MoneySyncParkError(
      journal.payload?.error ?? "The cash movement could not be journalled",
    );
  }
  if (journal?.journalEntryId) {
    await client.query(
      `UPDATE retail_cash_movements SET journal_entry_id = $2 WHERE id = $1`,
      [id, journal.journalEntryId],
    );
  }
  await ctx.deps.audit(client as never, session, "retail.cash.sync_movement", "retail_cash_movement", id, {
    kind, amount_paisa: amount, business_date: date, counter_no: counterNo,
  });
  return { duplicate: false, id };
}

// ---------------------------------------------------------------------------
// Posted GRN (stock + supplier payable)
// ---------------------------------------------------------------------------

async function receiveGrn(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const branchId = uuid(p.branchId);
  const items = Array.isArray(p.items)
    ? (p.items as Record<string, unknown>[])
    : [];
  if (!id || p.status !== "posted" || !items.length) {
    return { error: "This offline GRN is incomplete — parked for checking", status: 422 };
  }
  if (!(await branchOk(client, branchId))) {
    return { error: "This offline GRN names a branch that is not on the live server — parked for checking", status: 422 };
  }
  const existing = await client.query(
    `SELECT id, grand_total_paisa, total_cost_paisa, grn_no
       FROM retail_grns WHERE id = $1 LIMIT 1`,
    [id],
  );
  if (existing.rows[0]) {
    if (
      num(existing.rows[0].grand_total_paisa) === Math.trunc(num(p.grandTotalPaisa)) &&
      num(existing.rows[0].total_cost_paisa) === Math.trunc(num(p.totalCostPaisa))
    ) {
      return { duplicate: true, id, note: String(existing.rows[0].grn_no) };
    }
    return { error: "This offline GRN already exists on live with different figures — parked for checking", status: 422 };
  }
  // Every line product must exist on live; a product created
  // offline with no live copy parks the GRN whole (stock and
  // payable together, never half) until the product syncs.
  for (const item of items) {
    const productId = uuid(item.productId);
    if (!productId || num(item.qty) <= 0) {
      return { error: "This offline GRN has an invalid line — parked for checking", status: 422 };
    }
    const prod = await client.query(`SELECT id FROM products WHERE id = $1 LIMIT 1`, [
      productId,
    ]);
    if (!prod.rows[0]) {
      return {
        error: `This offline GRN carries a product that is not on the live server (${str(item.productName, 200) ?? productId}) — parked for checking`,
        status: 422,
      };
    }
  }
  const actorId = await resolveActor(client, ctx, p.postedBy ?? p.createdBy, null);
  const session = sessionFor(ctx, actorId);
  const supplierId = p.supplierId
    ? await ensureSupplier(
        client,
        ctx,
        (p.supplier as Record<string, unknown>) ?? {
          id: p.supplierId,
          name: p.supplierName,
        },
      )
    : null;
  // GRN number: keep the offline number when free; a collision
  // with a different live GRN renumbers on live (figures exact,
  // number is the only difference, reported in the ack note).
  let grnNo = str(p.grnNo, 40) ?? "GRN-1";
  const clash = await client.query(
    `SELECT id FROM retail_grns WHERE tenant_id = $1 AND grn_no = $2 LIMIT 1`,
    [ctx.tenantId, grnNo],
  );
  let renumbered = false;
  if (clash.rows[0]) {
    const seq = await client.query(
      `SELECT COALESCE(MAX((substring(grn_no FROM 5))::bigint), 0) + 1 AS n
         FROM retail_grns
        WHERE tenant_id = $1 AND grn_no ~ '^GRN-[0-9]+$'`,
      [ctx.tenantId],
    );
    grnNo = `GRN-${seq.rows[0].n}`;
    renumbered = true;
  }
  const postedDate =
    typeof p.postedDate === "string" && DATE_RE.test(p.postedDate)
      ? p.postedDate
      : null;
  if (!postedDate) {
    return { error: "This offline GRN has no posted date — parked for checking", status: 422 };
  }
  const journal = await ctx.deps.journalGrnPost(client as never, session, {
    grnId: id,
    grnNo,
    supplierName: str(p.supplierName, 200) ?? "Supplier",
    amountPaisa: Math.trunc(num(p.totalCostPaisa)),
    entryDate: postedDate,
    branchId,
  });
  if (isFailure(journal)) {
    return { error: journal.payload?.error ?? "The GRN could not be journalled", status: 422 };
  }
  const receivedBy = await resolveActor(client, ctx, p.receivedBy, null);
  await client.query(
    `INSERT INTO retail_grns
       (id, tenant_id, branch_id, supplier_id, supplier_name, grn_no, status,
        received_by, received_at, posted_by, posted_at, total_cost_paisa,
        invoice_no, invoice_amount_paisa, bill_no, bill_date, due_date,
        payment_mode, comments, loading_expense_paisa, freight_expense_paisa,
        other_expense_paisa, discount_total_paisa, purchase_tax_total_paisa,
        advance_tax_percent, advance_tax_paisa, adj_amount_paisa,
        grand_total_paisa, journal_entry_id, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,'posted',$7,$8::timestamptz,$9,$10::timestamptz,
             $11,$12,$13,$14,$15::date,$16::date,$17,$18,$19,$20,$21,$22,$23,
             $24,$25,$26,$27,$28,$29,COALESCE($30::timestamptz, now()))`,
    [
      id, ctx.tenantId, branchId, supplierId,
      str(p.supplierName, 200) ?? "Supplier", grnNo,
      receivedBy,
      typeof p.receivedAt === "string" ? p.receivedAt : null,
      actorId,
      typeof p.postedAt === "string" ? p.postedAt : null,
      Math.trunc(num(p.totalCostPaisa)),
      str(p.invoiceNo, 100), intOrNull(p.invoiceAmountPaisa),
      str(p.billNo, 100),
      typeof p.billDate === "string" ? p.billDate : null,
      typeof p.dueDate === "string" ? p.dueDate : null,
      str(p.paymentMode, 40), str(p.comments, 1000),
      Math.trunc(num(p.loadingExpensePaisa)),
      Math.trunc(num(p.freightExpensePaisa)),
      Math.trunc(num(p.otherExpensePaisa)),
      Math.trunc(num(p.discountTotalPaisa)),
      Math.trunc(num(p.purchaseTaxTotalPaisa)),
      p.advanceTaxPercent === null || p.advanceTaxPercent === undefined
        ? null
        : num(p.advanceTaxPercent),
      Math.trunc(num(p.advanceTaxPaisa)),
      Math.trunc(num(p.adjAmountPaisa)),
      Math.trunc(num(p.grandTotalPaisa)),
      journal.journalEntryId,
      actorId,
      typeof p.createdAt === "string" ? p.createdAt : null,
    ],
  );
  for (const item of items) {
    await client.query(
      `INSERT INTO retail_grn_items
         (id, tenant_id, grn_id, product_id, product_name, qty, cost_paisa,
          batch_no, expiry_date, mfg_date, discount_percent, discount_paisa,
          purchase_tax_percent, purchase_tax_paisa, landed_cost_paisa,
          comment, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12,$13,$14,$15,
               $16,COALESCE($17::timestamptz, now()))`,
      [
        uuid(item.id), ctx.tenantId, id, uuid(item.productId),
        str(item.productName, 300), num(item.qty),
        Math.trunc(num(item.costPaisa)), str(item.batchNo, 100),
        typeof item.expiryDate === "string" ? item.expiryDate : null,
        typeof item.mfgDate === "string" ? item.mfgDate : null,
        item.discountPercent === null || item.discountPercent === undefined
          ? null
          : num(item.discountPercent),
        Math.trunc(num(item.discountPaisa)),
        item.purchaseTaxPercent === null || item.purchaseTaxPercent === undefined
          ? null
          : num(item.purchaseTaxPercent),
        Math.trunc(num(item.purchaseTaxPaisa)),
        Math.trunc(num(item.landedCostPaisa)),
        str(item.comment, 500),
        typeof item.createdAt === "string" ? item.createdAt : null,
      ],
    );
  }
  // Stock lands exactly like postGrn: effective unit cost
  // (gross − line discount + landed share), merged into the
  // branch main-store pile at weighted-average cost.
  const resolved = await ctx.deps.resolveDefaultGrnLocationId(
    client as never,
    session,
    branchId,
  );
  const locationId = resolved.locationId;
  if (resolved.branchScoped && !locationId) {
    throw new MoneySyncParkError(
      "No main store location found for this branch on live — GRN parked for checking",
    );
  }
  const effectiveItems = items.map((item) => ({
    product_id: uuid(item.productId) as string,
    qty: num(item.qty),
    cost_paisa: grnEffectiveUnitCostPaisa({
      qty: num(item.qty),
      cost_paisa: Math.trunc(num(item.costPaisa)),
      discount_paisa: Math.trunc(num(item.discountPaisa)),
      landed_paisa: Math.trunc(num(item.landedCostPaisa)),
    }),
    batch_no: str(item.batchNo, 100),
    expiry_date: typeof item.expiryDate === "string" ? item.expiryDate : null,
    mfg_date: typeof item.mfgDate === "string" ? item.mfgDate : null,
  }));
  for (const plan of planBatchMerges(effectiveItems)) {
    const existingBatch = locationId
      ? await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2
              AND expiry_date IS NOT DISTINCT FROM $3::date
              AND mfg_date IS NOT DISTINCT FROM $4::date
              AND location_id = $5
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date, plan.mfg_date, locationId],
        )
      : await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2
              AND expiry_date IS NOT DISTINCT FROM $3::date
              AND mfg_date IS NOT DISTINCT FROM $4::date
              AND location_id IS NULL
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date, plan.mfg_date],
        );
    if (existingBatch.rows[0]) {
      const mergedCost = weightedAverageCostPaisa(
        num(existingBatch.rows[0].qty_on_hand),
        num(existingBatch.rows[0].cost_paisa),
        plan.qty,
        plan.cost_paisa,
      );
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $1, cost_paisa = $2,
                updated_at = now()
          WHERE id = $3`,
        [plan.qty, mergedCost, existingBatch.rows[0].id],
      );
    } else {
      await client.query(
        `INSERT INTO stock_batches
           (tenant_id, product_id, batch_no, expiry_date, mfg_date,
            qty_on_hand, cost_paisa, location_id)
         VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8)`,
        [
          ctx.tenantId, plan.product_id, plan.batch_no, plan.expiry_date,
          plan.mfg_date, plan.qty, plan.cost_paisa, locationId,
        ],
      );
    }
  }
  await ctx.deps.audit(client as never, session, "retail.grn.sync_post", "retail_grn", id, {
    grn_no: grnNo,
    total_cost_paisa: Math.trunc(num(p.totalCostPaisa)),
    grand_total_paisa: Math.trunc(num(p.grandTotalPaisa)),
    items: items.length,
    ...(renumbered ? { offline_grn_no: str(p.grnNo, 40) } : {}),
  });
  return { duplicate: false, id, note: grnNo };
}

// ---------------------------------------------------------------------------
// Session close
// ---------------------------------------------------------------------------

async function receiveSessionClose(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const branchId = uuid(p.branchId);
  const counterNo = syncCounterNo(p.counterNo);
  const date = typeof p.businessDate === "string" ? p.businessDate : "";
  const counted = intOrNull(p.countedCashPaisa);
  if (!id || !DATE_RE.test(date) || counted === null || counted < 0 || counterNo === null) {
    return { error: "This offline session close is incomplete — parked for checking", status: 422 };
  }
  if (!(await branchOk(client, branchId))) {
    return { error: "This offline session close names a branch that is not on the live server — parked for checking", status: 422 };
  }
  const depositBankId = uuid(p.depositBankId);
  if ((await bankName(client, depositBankId)) === undefined) {
    return { error: "This offline session close names a deposit bank that is not on the live server — parked for checking", status: 422 };
  }
  const actorId = await resolveActor(client, ctx, p.countedBy, counterNo);
  const session = sessionFor(ctx, actorId);
  const expected = intOrNull(p.expectedCashPaisa);
  const variance = intOrNull(p.variancePaisa);
  const deposit = Math.trunc(num(p.depositPaisa));
  const nextFloat = intOrNull(p.nextFloatPaisa);
  const floatPaisa = Math.trunc(num(p.floatPaisa));

  // The close lands on the OFFLINE bucket row (branch + counter
  // + date + origin='offline', owner Dec 24 / migration 261) —
  // never on the live session's own bucket: the two sessions
  // stay separate, and inserting a second counted row in the
  // offline bucket would double the close in Counter History.
  const bucket = await client.query(
    `SELECT id, counted_cash_paisa, expected_cash_paisa, variance_paisa,
            deposit_paisa, next_float_paisa
       FROM retail_cash_counts
      WHERE tenant_id = $1 AND business_date = $2::date AND counter_no = $3
        AND branch_id IS NOT DISTINCT FROM $4
        AND origin = 'offline'
      ORDER BY created_at DESC LIMIT 1`,
    [ctx.tenantId, date, counterNo, branchId],
  );
  const live = bucket.rows[0] ?? null;
  const figuresMatch = (
    row: Record<string, unknown>,
    f: {
      countedCashPaisa: number | null;
      expectedCashPaisa: number | null;
      variancePaisa: number | null;
      depositPaisa: number;
      nextFloatPaisa: number | null;
    },
  ) =>
    intOrNull(row.counted_cash_paisa) === f.countedCashPaisa &&
    intOrNull(row.expected_cash_paisa) === f.expectedCashPaisa &&
    intOrNull(row.variance_paisa) === f.variancePaisa &&
    Math.trunc(num(row.deposit_paisa)) === f.depositPaisa &&
    intOrNull(row.next_float_paisa) === f.nextFloatPaisa;

  const mine = {
    countedCashPaisa: counted,
    expectedCashPaisa: expected,
    variancePaisa: variance,
    depositPaisa: deposit,
    nextFloatPaisa: nextFloat,
  };
  if (live && live.counted_cash_paisa !== null) {
    if (figuresMatch(live, mine)) {
      return { duplicate: true, id: live.id as string };
    }
    const supersedes = p.supersedes as Record<string, unknown> | undefined;
    const isMyEarlierClose =
      live.id === id ||
      (supersedes &&
        figuresMatch(live, {
          countedCashPaisa: intOrNull(supersedes.countedCashPaisa),
          expectedCashPaisa: intOrNull(supersedes.expectedCashPaisa),
          variancePaisa: intOrNull(supersedes.variancePaisa),
          depositPaisa: Math.trunc(num(supersedes.depositPaisa)),
          nextFloatPaisa: intOrNull(supersedes.nextFloatPaisa),
        }));
    if (!isMyEarlierClose) {
      return {
        error:
          `Counter ${counterNo} offline session was already closed for ${date} ` +
          `with counted Rs ${(num(live.counted_cash_paisa) / 100).toLocaleString("en-PK")}, ` +
          `and this close says counted Rs ${(counted / 100).toLocaleString("en-PK")} — ` +
          `both closes kept, parked for the owner to decide`,
        status: 422,
      };
    }
  }

  let countId: string;
  if (live) {
    countId = live.id as string;
    await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_cash_paisa = $3,
              expected_cash_paisa = $4, variance_paisa = $5,
              counted_by = $6, note = COALESCE($7, note),
              denominations_paisa = $8, closed_at = COALESCE($9::timestamptz, now()),
              deposit_paisa = $10, deposit_bank_id = $11,
              next_float_paisa = $12, updated_at = now()
        WHERE id = $1`,
      [
        countId, floatPaisa, counted, expected, variance, actorId,
        str(p.note, 1000),
        p.denominationsPaisa ? JSON.stringify(p.denominationsPaisa) : null,
        typeof p.closedAt === "string" ? p.closedAt : null,
        deposit, depositBankId, nextFloat,
      ],
    );
  } else {
    countId = id;
    await client.query(
      `INSERT INTO retail_cash_counts
         (id, tenant_id, branch_id, counter_no, business_date, float_paisa,
          counted_cash_paisa, expected_cash_paisa, variance_paisa, counted_by,
          note, denominations_paisa, opened_by, opened_at, closed_at,
          deposit_paisa, deposit_bank_id, next_float_paisa, created_at, origin)
       VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,
               $14::timestamptz, COALESCE($15::timestamptz, now()),
               $16,$17,$18,COALESCE($19::timestamptz, now()), 'offline')`,
      [
        id, ctx.tenantId, branchId, counterNo, date, floatPaisa, counted,
        expected, variance, actorId, str(p.note, 1000),
        p.denominationsPaisa ? JSON.stringify(p.denominationsPaisa) : null,
        actorId,
        typeof p.openedAt === "string" ? p.openedAt : null,
        typeof p.closedAt === "string" ? p.closedAt : null,
        deposit, depositBankId, nextFloat,
        typeof p.createdAt === "string" ? p.createdAt : null,
      ],
    );
  }

  // Variance hits the books exactly like the live close
  // (Cash Shortage expense / Cash Extra income, linked row).
  await ctx.deps.syncCashVarianceHit(client as never, session, {
    id: countId,
    branch_id: branchId,
    counter_no: counterNo,
    business_date: date,
    variance_paisa: variance,
    counted_by: actorId,
  });

  // Linked close deposit: replace any previous one (re-close),
  // journal reversed — never a second deposit.
  const prior = await client.query(
    `SELECT id, journal_entry_id FROM retail_cash_movements
      WHERE source_cash_count_id = $1 AND kind = 'bank_deposit'`,
    [countId],
  );
  for (const d of prior.rows) {
    if (d.journal_entry_id) {
      const reversal = await ctx.deps.reverseJournalEntry(
        client as never,
        session,
        d.journal_entry_id as string,
        { requirePin: false, memo: "Shift Close deposit corrected — reversal" },
      );
      if (isFailure(reversal)) {
        throw new MoneySyncParkError(
          reversal.payload?.error ?? "The close deposit could not be corrected",
        );
      }
    }
    await client.query(`DELETE FROM retail_cash_movements WHERE id = $1`, [d.id]);
  }
  if (deposit > 0) {
    const movementId = crypto.randomUUID();
    const journal = await ctx.deps.journalBankDeposit(client as never, session, {
      movementId,
      amountPaisa: deposit,
      entryDate: date,
      branchId,
    });
    if (isFailure(journal)) {
      throw new MoneySyncParkError(
        journal.payload?.error ?? "The close deposit could not be journalled",
      );
    }
    await client.query(
      `INSERT INTO retail_cash_movements
         (id, tenant_id, branch_id, counter_no, business_date, kind,
          amount_paisa, created_by, note, bank_id, source_cash_count_id,
          payment_method, journal_entry_id)
       VALUES ($1,$2,$3,$4,$5::date,'bank_deposit',$6,$7,
               'Shift Close deposit',$8,$9,'cash',$10)`,
      [
        movementId, ctx.tenantId, branchId, counterNo, date, deposit,
        actorId, depositBankId, countId, journal.journalEntryId,
      ],
    );
  }

  // Tomorrow's carried float, same rule as the live close: an
  // untouched carried row is corrected, an opened session is
  // never overwritten.
  if (nextFloat !== null) {
    const tomorrow = new Date(`${date}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const tomorrowDate = tomorrow.toISOString().slice(0, 10);
    await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $5::bigint, counted_by = $6, updated_at = now()
        WHERE tenant_id = $1 AND business_date = $4::date
          AND counter_no = $3::int
          AND branch_id IS NOT DISTINCT FROM $2::uuid
          AND counted_cash_paisa IS NULL AND opened_at IS NULL
          AND origin = 'offline'
          AND note = 'Opening float carried from Shift Close'`,
      [ctx.tenantId, branchId, counterNo, tomorrowDate, nextFloat, actorId],
    );
    await client.query(
      `INSERT INTO retail_cash_counts
         (tenant_id, branch_id, counter_no, business_date, float_paisa,
          counted_cash_paisa, counted_by, note, origin)
       SELECT $1,$2::uuid,$3::int,$4::date,$5::bigint,NULL,$6,
              'Opening float carried from Shift Close', 'offline'
        WHERE NOT EXISTS (
          SELECT 1 FROM retail_cash_counts
           WHERE business_date = $4::date AND counter_no = $3::int
             AND branch_id IS NOT DISTINCT FROM $2::uuid
             AND origin = 'offline')`,
      [ctx.tenantId, branchId, counterNo, tomorrowDate, nextFloat, actorId],
    );
  }

  await ctx.deps.audit(client as never, session, "retail.day_close.sync_close", "retail_cash_count", countId, {
    counter_no: counterNo, business_date: date, branch_id: branchId,
    counted_cash_paisa: counted, expected_cash_paisa: expected,
    variance_paisa: variance, deposit_paisa: deposit,
    next_float_paisa: nextFloat,
  });
  return { duplicate: false, id: countId };
}

// ---------------------------------------------------------------------------
// Sale void + cancel-after-sync deletes
// ---------------------------------------------------------------------------

async function receiveSaleVoid(
  client: QueryClient,
  ctx: Ctx,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const clientRef = uuid(p.clientRef);
  if (!clientRef) {
    return { error: "This offline void is incomplete — parked for checking", status: 422 };
  }
  const sale = await client.query(
    `SELECT id, status FROM retail_sales WHERE client_ref = $1 LIMIT 1`,
    [clientRef],
  );
  if (!sale.rows[0]) {
    return {
      error: "This void is for a bill that is not on the live server yet — parked for checking",
      status: 422,
    };
  }
  if (sale.rows[0].status === "void") {
    return { duplicate: true, id: sale.rows[0].id as string };
  }
  const outcome = await ctx.deps.voidRetailSale(
    client as never,
    sale.rows[0].id as string,
    str(p.reason, 500) ?? "Voided offline",
  );
  if ("error" in outcome) {
    return { error: String(outcome.error), status: 422 };
  }
  const actorId = await resolveActor(client, ctx, p.cashierUserId, p.counterNo);
  await ctx.deps.audit(
    client as never,
    sessionFor(ctx, actorId),
    "retail.sale.sync_void",
    "retail_sale",
    sale.rows[0].id as string,
    { client_ref: clientRef, total_paisa: Math.trunc(num(p.totalPaisa)) },
  );
  return { duplicate: false, id: sale.rows[0].id as string };
}

const DELETE_TABLES: Record<string, string> = {
  supplier_entry: "supplier_transactions",
  customer_entry: "credit_transactions",
  cash_movement: "retail_cash_movements",
};

async function receiveMoneyDelete(
  client: QueryClient,
  ctx: Ctx,
  entity: string,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  const id = uuid(p.id);
  const table = DELETE_TABLES[entity];
  if (!id || !table) {
    return { error: "This offline delete is incomplete — parked for checking", status: 422 };
  }
  const existing = await client.query(
    `SELECT id, journal_entry_id FROM ${table} WHERE id = $1 LIMIT 1`,
    [id],
  );
  if (!existing.rows[0]) return { duplicate: true, id };
  const actorId = await resolveActor(client, ctx, null, p.tillCounterNo ?? p.counterNo);
  const session = sessionFor(ctx, actorId);
  if (existing.rows[0].journal_entry_id) {
    const reversal = await ctx.deps.reverseJournalEntry(
      client as never,
      session,
      existing.rows[0].journal_entry_id as string,
      { requirePin: false, memo: "Offline entry cancelled — reversal" },
    );
    if (isFailure(reversal)) {
      // Already reversed on live = the cancel already landed.
      if (reversal.payload?.error?.includes("already been reversed")) {
        await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
        return { duplicate: true, id };
      }
      throw new MoneySyncParkError(
        reversal.payload?.error ?? "The entry journal could not be reversed",
      );
    }
  }
  await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
  await ctx.deps.audit(client as never, session, "retail.sync_delete", entity, id, {
    amount_paisa: Math.trunc(num(p.amountPaisa)),
  });
  return { duplicate: false, id };
}

/** Dispatch one non-sale push. Runs inside the caller's tenant
 *  transaction; a MoneySyncParkError (or a variance-hit throw)
 *  rolls the entry back whole and the route answers 422 so the
 *  outbox row parks with the reason, visible, never lost. */
export async function receiveOfflineMoney(
  client: QueryClient,
  args: {
    tenantId: string;
    syncUserId: string;
    entity: string;
    action: string;
    payload: Record<string, unknown>;
    deps: MoneySyncDeps;
  },
): Promise<MoneySyncOutcome> {
  const ctx: Ctx = {
    tenantId: args.tenantId,
    syncUserId: args.syncUserId,
    deps: args.deps,
  };
  const p = args.payload ?? {};
  try {
    return await dispatchOfflineMoney(client, ctx, args.entity, args.action, p);
  } catch (err) {
    if (isMissingLiveRecordError(err)) {
      throw new MoneySyncParkError(MISSING_LIVE_RECORD_PARK);
    }
    throw err;
  }
}

async function dispatchOfflineMoney(
  client: QueryClient,
  ctx: Ctx,
  entity: string,
  action: string,
  p: Record<string, unknown>,
): Promise<MoneySyncOutcome> {
  if (action === "delete") {
    return receiveMoneyDelete(client, ctx, entity, p);
  }
  switch (entity) {
    case "expense":
      return receiveExpense(client, ctx, p);
    case "supplier_entry":
      return receiveLedgerEntry(client, ctx, p, "supplier");
    case "customer_entry":
      return receiveLedgerEntry(client, ctx, p, "customer");
    case "cash_movement":
      return receiveCashMovement(client, ctx, p);
    case "grn":
      return receiveGrn(client, ctx, p);
    case "session_close":
      return receiveSessionClose(client, ctx, p);
    case "sale_void":
      return receiveSaleVoid(client, ctx, p);
    default:
      return {
        error: `entity-not-yet-supported:${entity}`,
        status: 422,
      };
  }
}

/** Sale replay helper (slice C re-audit): a customer created
 *  offline on a credit bill must exist on live before the bill
 *  replays, or the whole bill parks as "Customer not found".
 *  Same identity rule as customer receipts: phone maps to the
 *  existing khata, otherwise insert under the offline UUID. */
export async function ensureSyncCustomer(
  client: QueryClient,
  tenantId: string,
  snap: Record<string, unknown> | null,
): Promise<string | null> {
  return ensureCustomer(
    client,
    { tenantId, syncUserId: "", deps: undefined as never },
    snap,
  );
}
