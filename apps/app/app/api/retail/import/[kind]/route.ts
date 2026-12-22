import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import * as XLSX from "xlsx";
import type { PoolClient } from "pg";
import {
  audit,
  badRequest,
  forbidden,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  type SessionClaims,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import type { RetailModuleKey } from "@/lib/retail-roles-core";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
  resolveEntryBranchId,
} from "@/lib/branch-stock";
import { normalizePhone } from "@/lib/customers";
import { billRefForSale } from "@/lib/retail-receipt";
import { pgErrorResponse } from "@/lib/pg-errors";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import {
  existingLedgerEntryImportKey,
  importedLedgerNote,
  isLedgerImportKind,
  isPartyImportKind,
  parsePartyImportCsv,
  parsePartyImportRows,
  partyImportLabel,
  partyKindOf,
  partyNameKey,
  planDirectoryImport,
  planLedgerImport,
  type DirectoryImportRow,
  type DuplicateChoice,
  type ExistingParty,
  type LedgerImportRow,
  type PartyImportKind,
} from "@/lib/retail-party-import";

// POST /api/retail/import/[kind] (dashboard #50, Dec 22, 2026) —
// import a Supplier / Supplier Ledger / Customer / Customer Ledger
// file back in. The file is the export this software produces
// (CSV or Excel, same headings — lib/retail-party-import), so an
// exported file re-imports as-is.
//
// Owner only: importing writes opening balances and ledger
// entries, so the role gate is owner + the screen's retail module
// + the screen's permission tick. Branch-safe: the actor branch
// lock decides the branch (the popup passes the branch on screen;
// a locked actor can never import into another branch), parties
// are the tenant-wide master rows, and every entry written is
// stamped with that branch.
//
// Body: multipart form (file + mode + duplicateChoice + branchId +
// partyId/partyName/partyPhone) or JSON ({ mode, duplicateChoice,
// branchId, party…, csv } or { …, rows } where rows is an array of
// sheet rows or of heading-keyed objects).
//   mode=preview  reads only — counts new / duplicate / error and
//                 the first rows, writes nothing.
//   mode=commit   applies the same plan in one transaction.
// duplicateChoice=skip|update (directory kinds): an existing party
// is left alone or its details are updated from the file. Either
// way an existing party's BALANCE is never touched by a directory
// import — the file figure is reported as skipped. A new party's
// Outstanding / Payable becomes a signed opening entry, so its
// balance equals the file figure exactly.
//
// Ledger rows become kind 'adjustment' entries dated the row date
// (noon Asia/Karachi, the Record Payment date pattern), note
// "Imported: <description> — Ref: <ref>", with NO payment method,
// bank or drawer movement — balance only, no cash/sale/purchase
// side effects. Re-importing the same exported ledger skips every
// row (duplicate keys in lib/retail-party-import).

type Ctx = { params: Promise<{ kind: string }> };

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 5000;

const FEATURE: Record<PartyImportKind, "customers" | "retail_catalog" | "udhaar"> = {
  customers: "customers",
  suppliers: "retail_catalog",
  "customer-ledger": "udhaar",
  "supplier-ledger": "retail_catalog",
};
const MODULE: Record<PartyImportKind, RetailModuleKey> = {
  customers: "customers",
  suppliers: "suppliers",
  "customer-ledger": "ledgers",
  "supplier-ledger": "suppliers",
};
const PERMISSION: Record<PartyImportKind, string> = {
  customers: "customers_manage",
  suppliers: "purchase",
  "customer-ledger": "report:customer-ledgers",
  "supplier-ledger": "report:supplier-ledgers",
};

interface ImportRequest {
  mode: "preview" | "commit";
  duplicateChoice: DuplicateChoice;
  branchId: string | null;
  partyId: string | null;
  partyName: string | null;
  partyPhone: string | null;
  rows: unknown[][] | null;
  csv: string | null;
}

function cleanString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().slice(0, max);
  return v === "" ? null : v;
}

/** JSON rows: sheet rows (arrays) or heading-keyed objects. */
function jsonRowsToSheet(rows: unknown): unknown[][] | null {
  if (!Array.isArray(rows)) return null;
  if (rows.every((r) => Array.isArray(r))) return rows as unknown[][];
  if (rows.every((r) => r !== null && typeof r === "object")) {
    const headings: string[] = [];
    for (const r of rows as Record<string, unknown>[]) {
      for (const key of Object.keys(r)) {
        if (!headings.includes(key)) headings.push(key);
      }
    }
    return [
      headings,
      ...(rows as Record<string, unknown>[]).map((r) =>
        headings.map((h) => r[h] ?? ""),
      ),
    ];
  }
  return null;
}

async function readImportRequest(
  req: Request,
): Promise<ImportRequest | { error: string }> {
  const contentType = req.headers.get("content-type") ?? "";
  const fields: Record<string, unknown> = {};
  let rows: unknown[][] | null = null;
  let csv: string | null = null;
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return { error: "The upload could not be read — pick the file again." };
    for (const key of ["mode", "duplicateChoice", "branchId", "partyId", "partyName", "partyPhone"]) {
      fields[key] = form.get(key);
    }
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { error: "Pick a CSV or Excel file to import." };
    }
    if (file.size > MAX_FILE_BYTES) {
      return { error: "This file is larger than 10 MB — split it into smaller files and import them one by one." };
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const isXlsx =
      /\.xlsx?$/i.test(file.name) ||
      (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b);
    if (isXlsx) {
      try {
        const wb = XLSX.read(buffer, { type: "buffer", cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        if (!ws) return { error: "This Excel file has no sheet to read." };
        rows = XLSX.utils.sheet_to_json(ws, {
          header: 1,
          defval: "",
          raw: true,
        }) as unknown[][];
      } catch {
        return { error: "This Excel file could not be read — export it again and import that file." };
      }
    } else {
      csv = buffer.toString("utf-8");
    }
  } else {
    const body = (await req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== "object") {
      return { error: "Send the file as an upload, or JSON with csv / rows." };
    }
    Object.assign(fields, body);
    if (typeof body.csv === "string") csv = body.csv;
    else if (body.rows !== undefined) {
      rows = jsonRowsToSheet(body.rows);
      if (!rows) return { error: "rows must be an array of sheet rows or heading-keyed objects." };
    }
    if (csv === null && rows === null) {
      return { error: "Send the file as an upload, or JSON with csv / rows." };
    }
  }
  const modeRaw = cleanString(fields.mode, 20) ?? "preview";
  if (modeRaw !== "preview" && modeRaw !== "commit") {
    return { error: "mode must be preview or commit." };
  }
  const choiceRaw = cleanString(fields.duplicateChoice, 20) ?? "skip";
  if (choiceRaw !== "skip" && choiceRaw !== "update") {
    return { error: "duplicateChoice must be skip or update." };
  }
  const partyId = cleanString(fields.partyId, 64);
  if (partyId !== null && !isUuid(partyId)) {
    return { error: "partyId must be a valid id." };
  }
  return {
    mode: modeRaw,
    duplicateChoice: choiceRaw,
    branchId: cleanString(fields.branchId, 64),
    partyId,
    partyName: cleanString(fields.partyName, 120),
    partyPhone: cleanString(fields.partyPhone, 40),
    rows,
    csv,
  };
}

interface PartyRow extends ExistingParty {
  isActive: boolean;
}

async function fetchParties(
  client: PoolClient,
  kind: PartyImportKind,
): Promise<PartyRow[]> {
  if (partyKindOf(kind) === "customer") {
    const res = await client.query(
      `SELECT id, name, phone, phone_normalized, card_no, is_active
         FROM customers
        WHERE merged_into_id IS NULL
        ORDER BY is_active DESC, name`,
    );
    return res.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      phone: (r.phone as string | null) ?? null,
      phoneNormalized: (r.phone_normalized as string | null) ?? null,
      cardNo: (r.card_no as string | null) ?? null,
      isActive: Boolean(r.is_active),
    }));
  }
  const res = await client.query(
    `SELECT id, name, phone, is_active FROM suppliers
      ORDER BY is_active DESC, name`,
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    phone: (r.phone as string | null) ?? null,
    phoneNormalized: r.phone ? normalizePhone(r.phone as string) : null,
    cardNo: null,
    isActive: Boolean(r.is_active),
  }));
}

/** Match one party by phone first, else exact name — the same rule
 *  the directory plan uses. Inactive parties still match (an
 *  import must never create a second copy of a deactivated party);
 *  the caller reports that plainly. */
function matchParty(
  parties: readonly PartyRow[],
  name: string | null,
  phone: string | null,
): PartyRow | null {
  const norm = phone ? normalizePhone(phone) : null;
  if (norm) {
    const byPhone = parties.find(
      (p) => (p.phoneNormalized ?? (p.phone ? normalizePhone(p.phone) : null)) === norm,
    );
    if (byPhone) return byPhone;
  }
  if (name) {
    const key = partyNameKey(name);
    return parties.find((p) => partyNameKey(p.name) === key) ?? null;
  }
  return null;
}

/** Insert one balance-only ledger entry. Columns mirror
 *  insertCreditEntry / insertSupplierEntry exactly; written
 *  directly here so a whole file lands in a few statements with
 *  one till-identity stamp, and no payable/outstanding re-read
 *  per row. payment_method / bank stay NULL — imported money
 *  never moves the drawer. */
async function insertImportedEntry(
  client: PoolClient,
  args: {
    tenantId: string;
    partyKind: "customer" | "supplier";
    partyId: string;
    entryKind: "opening" | "adjustment";
    amountPaisa: number;
    note: string;
    createdBy: string;
    branchId: string | null;
    tillCounterNo: number | null;
    /** YYYY-MM-DD business date; null = now. */
    date: string | null;
  },
): Promise<void> {
  const table =
    args.partyKind === "customer" ? "credit_transactions" : "supplier_transactions";
  const partyColumn = args.partyKind === "customer" ? "customer_id" : "supplier_id";
  await client.query(
    `INSERT INTO ${table}
       (tenant_id, ${partyColumn}, kind, amount_paisa, note, created_by,
        payment_method, bank_id, branch_id, capital_person, till_counter_no${args.date ? ", created_at" : ""})
     VALUES ($1, $2, $3, $4, $5, $6, NULL, NULL, $7, NULL, $8${args.date ? ", $9::timestamptz" : ""})`,
    [
      args.tenantId,
      args.partyId,
      args.entryKind,
      args.amountPaisa,
      args.note,
      args.createdBy,
      args.branchId,
      args.tillCounterNo,
      ...(args.date ? [`${args.date}T12:00:00+05:00`] : []),
    ],
  );
}

async function createParty(
  client: PoolClient,
  tenantId: string,
  kind: PartyImportKind,
  row: DirectoryImportRow,
  customerTypeId: string | null,
): Promise<string> {
  if (partyKindOf(kind) === "customer") {
    const res = await client.query<{ id: string }>(
      `INSERT INTO customers
         (tenant_id, name, phone, phone_normalized, phone2, email, address,
          group_name, card_no, customer_type_id, customer_type, credit_limit_paisa)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11,'retail'),COALESCE($12,0))
       RETURNING id`,
      [
        tenantId, row.name, row.phone, row.phoneNormalized, row.phone2,
        row.email, row.address, row.groupName, row.cardNo, customerTypeId,
        row.rateType, row.creditLimitPaisa,
      ],
    );
    return res.rows[0].id;
  }
  const res = await client.query<{ id: string }>(
    `INSERT INTO suppliers
       (tenant_id, name, contact_name, phone, email, address, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id`,
    [tenantId, row.name, row.contactName, row.phone, row.email, row.address],
  );
  return res.rows[0].id;
}

/** Update only the fields the file actually carries — an empty
 *  cell never wipes what is already saved. */
async function updateParty(
  client: PoolClient,
  kind: PartyImportKind,
  partyId: string,
  row: DirectoryImportRow,
  customerTypeId: string | null,
): Promise<void> {
  if (partyKindOf(kind) === "customer") {
    await client.query(
      `UPDATE customers SET
         name = $2,
         phone = COALESCE($3, phone),
         phone_normalized = COALESCE($4, phone_normalized),
         phone2 = COALESCE($5, phone2),
         email = COALESCE($6, email),
         address = COALESCE($7, address),
         group_name = COALESCE($8, group_name),
         card_no = COALESCE($9, card_no),
         customer_type_id = COALESCE($10, customer_type_id),
         customer_type = COALESCE($11, customer_type),
         credit_limit_paisa = COALESCE($12, credit_limit_paisa),
         updated_at = now()
       WHERE id = $1`,
      [
        partyId, row.name, row.phone, row.phoneNormalized, row.phone2,
        row.email, row.address, row.groupName, row.cardNo, customerTypeId,
        row.rateType, row.creditLimitPaisa,
      ],
    );
    return;
  }
  await client.query(
    `UPDATE suppliers SET
       name = $2,
       contact_name = COALESCE($3, contact_name),
       phone = COALESCE($4, phone),
       email = COALESCE($5, email),
       address = COALESCE($6, address),
       updated_at = now()
     WHERE id = $1`,
    [partyId, row.name, row.contactName, row.phone, row.email, row.address],
  );
}

/**
 * Duplicate keys of the entries a party already has in this
 * branch, in exported form (lib/retail-party-import). Legacy
 * entries with no branch stamp count only for the main branch —
 * they are the main branch's unattributed history, and counting
 * them for another branch would skip money that branch never had.
 */
async function fetchExistingLedgerKeys(
  client: PoolClient,
  kind: "customer-ledger" | "supplier-ledger",
  partyIds: readonly string[],
  branchId: string | null,
  mainBranchId: string | null,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (partyIds.length === 0) return counts;
  const includeLegacy = branchId === null || branchId === mainBranchId;
  const add = (
    partyId: string,
    date: string,
    entryKind: string,
    signedPaisa: number,
    note: string | null,
    ref: string,
  ) => {
    const key = existingLedgerEntryImportKey({
      partyKind: partyKindOf(kind),
      partyKey: partyId,
      date,
      kind: entryKind,
      signedPaisa,
      note,
      ref,
    });
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const num = (v: unknown) => (typeof v === "string" ? Number(v) : (v as number));
  if (kind === "customer-ledger") {
    const res = await client.query(
      `SELECT ct.customer_id, ct.kind, ct.amount_paisa, ct.note, ct.sale_id,
              (ct.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS day,
              COALESCE(s.branch_id, ct.branch_id) AS entry_branch_id
         FROM credit_transactions ct
         LEFT JOIN retail_sales s ON s.id = ct.sale_id
        WHERE ct.customer_id = ANY($1)`,
      [partyIds],
    );
    for (const r of res.rows) {
      const entryBranch = (r.entry_branch_id as string | null) ?? null;
      if (branchId !== null && entryBranch !== branchId) {
        if (!(entryBranch === null && includeLegacy)) continue;
      }
      add(
        r.customer_id as string,
        r.day as string,
        r.kind as string,
        num(r.amount_paisa),
        (r.note as string | null) ?? null,
        // The export's Ref # for a credit sale (exports route).
        r.sale_id ? billRefForSale(r.sale_id as string) : "",
      );
    }
    return counts;
  }
  const [tx, grns, returns] = await Promise.all([
    client.query(
      `SELECT supplier_id, kind, amount_paisa, note, branch_id,
              ('TX-' || substr(id::text, 1, 8)) AS ref,
              (created_at AT TIME ZONE 'Asia/Karachi')::date::text AS day
         FROM supplier_transactions WHERE supplier_id = ANY($1)`,
      [partyIds],
    ),
    client.query(
      `SELECT supplier_id, total_cost_paisa, grn_no, branch_id,
              (COALESCE(posted_at, created_at) AT TIME ZONE 'Asia/Karachi')::date::text AS day
         FROM retail_grns
        WHERE status = 'posted' AND supplier_id = ANY($1)`,
      [partyIds],
    ),
    client.query(
      `SELECT supplier_id, total_claim_paisa, return_no, branch_id,
              (COALESCE(sent_at, created_at) AT TIME ZONE 'Asia/Karachi')::date::text AS day
         FROM retail_purchase_returns
        WHERE status = 'sent' AND supplier_id = ANY($1)`,
      [partyIds],
    ),
  ]);
  const inBranch = (entryBranch: string | null, legacyIsMain: boolean) => {
    if (branchId === null) return true;
    const attributed = entryBranch ?? (legacyIsMain ? mainBranchId : null);
    if (attributed === branchId) return true;
    return attributed === null && includeLegacy;
  };
  for (const r of tx.rows) {
    if (!inBranch((r.branch_id as string | null) ?? null, false)) continue;
    // Stored sign is already the payable delta (payment negative).
    add(r.supplier_id as string, r.day as string, r.kind as string,
      num(r.amount_paisa), (r.note as string | null) ?? null, r.ref as string);
  }
  for (const r of grns.rows) {
    // A legacy NULL-branch GRN belongs to the Main Branch (the
    // supplier ledger store's rule).
    if (!inBranch((r.branch_id as string | null) ?? null, true)) continue;
    add(r.supplier_id as string, r.day as string, "purchase",
      num(r.total_cost_paisa), null, (r.grn_no as string) ?? "");
  }
  for (const r of returns.rows) {
    if (!inBranch((r.branch_id as string | null) ?? null, false)) continue;
    add(r.supplier_id as string, r.day as string, "return",
      -num(r.total_claim_paisa), null, (r.return_no as string) ?? "");
  }
  return counts;
}

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const { kind: kindRaw } = await params;
  if (!isPartyImportKind(kindRaw)) return badRequest("Unknown import kind.");
  const kind = kindRaw;
  const featureDenied = await requireFeature(session, FEATURE[kind]);
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, MODULE[kind]);
  if (moduleDenied) return moduleDenied;
  // Owner only — an import writes opening balances / ledger entries.
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, PERMISSION[kind]);
  if (permDenied) return permDenied;

  const input = await readImportRequest(req);
  if ("error" in input) return badRequest(input.error);
  const label = partyImportLabel(kind);
  const parsed =
    input.csv !== null
      ? parsePartyImportCsv(kind as never, input.csv)
      : parsePartyImportRows(kind as never, input.rows ?? []);
  if (parsed.totalDataRows > MAX_ROWS) {
    return badRequest(
      `This file has ${parsed.totalDataRows} rows — import at most ${MAX_ROWS} rows at a time. Split the file and import the parts one by one.`,
    );
  }
  // A whole-file problem (heading row not found) is a 400, never a
  // preview of nothing.
  const fileError = parsed.errors.find((e) => e.row === 0);
  if (fileError) return badRequest(fileError.message);

  try {
    const role = await sessionRole(session);
    const outcome = await withTenant(session.tenantId, async (client) => {
      // Branch-safe: the actor lock decides; the requested branch
      // (the branch on screen) is refused when it is not theirs.
      const lock = await fetchActorBranchLock(
        client,
        session.tenantId,
        session.userId,
        role,
      );
      const refused = branchLockRefused(lock, input.branchId);
      if (refused) return { error: refused, status: 403 } as const;
      const branchId = resolveEntryBranchId({
        lockedBranchId: lockedBranchId(lock, input.branchId),
        userBranchId: lock.userBranchId,
        mainBranchId: lock.mainBranchId,
      });
      let branchName: string | null = null;
      if (branchId !== null) {
        const br = await client.query<{ name: string }>(
          "SELECT name FROM branches WHERE id = $1 AND is_active = true",
          [branchId],
        );
        if (!br.rowCount) return { error: "Unknown branch.", status: 400 } as const;
        branchName = br.rows[0].name;
      }
      const base = {
        kind,
        mode: input.mode,
        branch: branchId ? { id: branchId, name: branchName } : null,
        totalDataRows: parsed.totalDataRows,
        errors: parsed.errors.slice(0, 50),
        errorCount: parsed.errors.length,
      };

      if (!isLedgerImportKind(kind)) {
        return importDirectory(client, {
          session,
          tenantId: session.tenantId,
          userId: session.userId,
          kind: kind as "customers" | "suppliers",
          input,
          rows: parsed.rows as unknown as DirectoryImportRow[],
          branchId,
          base,
        });
      }
      return importLedger(client, {
        session,
        tenantId: session.tenantId,
        userId: session.userId,
        kind: kind as "customer-ledger" | "supplier-ledger",
        input,
        rows: parsed.rows as unknown as LedgerImportRow[],
        headingParty: parsed.headingParty,
        branchId,
        mainBranchId: lock.mainBranchId,
        base,
      });
    });
    if ("error" in outcome) {
      return outcome.status === 403
        ? forbidden(outcome.error)
        : badRequest(outcome.error);
    }
    return NextResponse.json(outcome.body, {
      status: input.mode === "commit" ? 201 : 200,
    });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

type Base = {
  kind: PartyImportKind;
  mode: "preview" | "commit";
  branch: { id: string; name: string | null } | null;
  totalDataRows: number;
  errors: { row: number; message: string }[];
  errorCount: number;
};

async function importDirectory(
  client: PoolClient,
  args: {
    session: SessionClaims;
    tenantId: string;
    userId: string;
    kind: "customers" | "suppliers";
    input: ImportRequest;
    rows: DirectoryImportRow[];
    branchId: string | null;
    base: Base;
  },
): Promise<{ body: Record<string, unknown> }> {
  const { kind, input, rows, base } = args;
  const parties = await fetchParties(client, kind);
  let typeIdByName = new Map<string, string>();
  if (kind === "customers") {
    const types = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM retail_customer_types WHERE is_active = true",
    );
    typeIdByName = new Map(
      types.rows.map((t) => [partyNameKey(t.name), t.id]),
    );
  }
  const plan = planDirectoryImport(kind, rows, parties, input.duplicateChoice, {
    knownCustomerTypeNames: new Set(typeIdByName.keys()),
  });
  const inactiveIds = new Set(
    parties.filter((p) => !p.isActive).map((p) => p.id),
  );
  const warnings = [
    ...plan.items.flatMap((item) =>
      item.warnings.map((message) => ({ row: item.row.rowNumber, message })),
    ),
    ...plan.items
      .filter((item) => item.existingId !== null && inactiveIds.has(item.existingId))
      .map((item) => ({
        row: item.row.rowNumber,
        message: `${item.existingName} is deactivated — this row matches that ${kind === "customers" ? "customer" : "supplier"}, so no second copy will be created. Reactivate them if they should appear in the lists again.`,
      })),
  ];
  const body: Record<string, unknown> = {
    ...base,
    duplicateChoice: input.duplicateChoice,
    counts: {
      new: plan.counts.create,
      duplicate: plan.counts.duplicate,
      update: plan.counts.update,
      error: plan.counts.error + base.errorCount,
      openingTotalPaisa: plan.counts.openingTotalPaisa,
      balanceSkippedCount: plan.counts.balanceSkippedCount,
      balanceSkippedPaisa: plan.counts.balanceSkippedPaisa,
    },
    warnings: warnings.slice(0, 50),
    previewRows: plan.items.slice(0, 20).map((item) => ({
      rowNumber: item.row.rowNumber,
      name: item.row.name,
      phone: item.row.phone,
      action: item.action,
      existingName: item.existingName,
      balancePaisa: item.row.balancePaisa,
      openingPaisa: item.openingPaisa,
      balanceSkippedPaisa: item.balanceSkippedPaisa,
      message: item.message,
    })),
  };
  if (input.mode === "preview") return { body };

  const tillCounterNo = await ensureTillCounterNo(client, args.tenantId, args.userId);
  const realId = new Map<string, string>();
  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const item of plan.items) {
    const typeId = item.row.customerTypeName
      ? (typeIdByName.get(partyNameKey(item.row.customerTypeName)) ?? null)
      : null;
    if (item.action === "create") {
      const id = await createParty(client, args.tenantId, kind, item.row, typeId);
      realId.set(`new:${item.row.rowNumber}`, id);
      created += 1;
      if (item.openingPaisa !== 0) {
        await insertImportedEntry(client, {
          tenantId: args.tenantId,
          partyKind: partyKindOf(kind),
          partyId: id,
          entryKind: "opening",
          amountPaisa: item.openingPaisa,
          note: "Opening balance (imported)",
          createdBy: args.userId,
          branchId: args.branchId,
          tillCounterNo,
          date: null,
        });
      }
    } else if (item.action === "update" && item.existingId) {
      const id = realId.get(item.existingId) ?? item.existingId;
      await updateParty(client, kind, id, item.row, typeId);
      updated += 1;
    } else {
      skipped += 1;
    }
  }
  await audit(client, args.session,
    `retail.import.${kind}`, partyKindOf(kind), null, {
      created,
      updated,
      skipped,
      errors: plan.counts.error + base.errorCount,
      opening_total_paisa: plan.counts.openingTotalPaisa,
      balance_skipped_count: plan.counts.balanceSkippedCount,
      branch_id: args.branchId,
    });
  body.applied = { created, updated, skipped };
  return { body };
}

interface ResolvedParty {
  /** Plan key: existing id, or "new:<identity>" for a party the
   *  import will create. */
  key: string;
  existingId: string | null;
  name: string;
  phone: string | null;
  willCreate: boolean;
  inactive: boolean;
}

async function importLedger(
  client: PoolClient,
  args: {
    session: SessionClaims;
    tenantId: string;
    userId: string;
    kind: "customer-ledger" | "supplier-ledger";
    input: ImportRequest;
    rows: LedgerImportRow[];
    headingParty: { name: string; phone: string | null } | null;
    branchId: string | null;
    mainBranchId: string | null;
    base: Base;
  },
): Promise<
  { body: Record<string, unknown> } | { error: string; status: number }
> {
  const { kind, input, rows, base } = args;
  const partyWord = partyKindOf(kind) === "customer" ? "customer" : "supplier";
  const parties = await fetchParties(client, kind);
  const warnings: { row: number; message: string }[] = [];

  // Resolve the party for every row: the row's own Customer /
  // Supplier column wins, then the party picked on screen, then
  // the name/phone sent with the file, then the Excel heading.
  const resolved = new Map<string, ResolvedParty>();
  const resolveOne = (
    name: string | null,
    phone: string | null,
    partyId: string | null,
  ): ResolvedParty | { error: string } => {
    let existing: PartyRow | null = null;
    if (partyId) {
      existing = parties.find((p) => p.id === partyId) ?? null;
      if (!existing) {
        return { error: `That ${partyWord} was not found — pick the ${partyWord} again.` };
      }
    } else {
      existing = matchParty(parties, name, phone);
    }
    if (existing) {
      const key = existing.id;
      if (!resolved.has(key)) {
        resolved.set(key, {
          key,
          existingId: existing.id,
          name: existing.name,
          phone: existing.phone,
          willCreate: false,
          inactive: !existing.isActive,
        });
      }
      return resolved.get(key) as ResolvedParty;
    }
    if (!name) {
      return {
        error: `This ${partyImportLabel(kind)} file does not say which ${partyWord} it belongs to. Pick the ${partyWord} on the ledger screen first, or write the ${partyWord} name and phone in the import box, then import again.`,
      };
    }
    const identity = phone && normalizePhone(phone)
      ? `phone:${normalizePhone(phone)}`
      : `name:${partyNameKey(name)}`;
    const key = `new:${identity}`;
    if (!resolved.has(key)) {
      resolved.set(key, {
        key,
        existingId: null,
        name,
        phone,
        willCreate: true,
        inactive: false,
      });
    }
    return resolved.get(key) as ResolvedParty;
  };

  const filePartyName = input.partyName ?? args.headingParty?.name ?? null;
  const filePartyPhone = input.partyPhone ?? args.headingParty?.phone ?? null;
  if (
    input.partyId &&
    args.headingParty &&
    partyNameKey(args.headingParty.name) !==
      partyNameKey(
        parties.find((p) => p.id === input.partyId)?.name ?? "",
      )
  ) {
    warnings.push({
      row: 0,
      message: `This file's heading names ${args.headingParty.name}, but you picked a different ${partyWord} on screen. The entries will go to the ${partyWord} you picked — check this is the right file.`,
    });
  }

  const planned: { row: LedgerImportRow; partyKey: string }[] = [];
  for (const row of rows) {
    const party = row.partyName || row.partyPhone
      ? resolveOne(row.partyName, row.partyPhone, null)
      : resolveOne(filePartyName, filePartyPhone, input.partyId);
    if ("error" in party) return { error: party.error, status: 400 };
    planned.push({ row, partyKey: party.key });
  }
  for (const party of resolved.values()) {
    if (party.inactive) {
      warnings.push({
        row: 0,
        message: `${party.name} is deactivated — the entries will still be added to that ${partyWord}'s ledger. Reactivate the ${partyWord} if they should appear in the lists again.`,
      });
    }
  }

  const existingIds = [...resolved.values()]
    .map((p) => p.existingId)
    .filter((id): id is string => id !== null);
  const existingKeys = await fetchExistingLedgerKeys(
    client,
    kind,
    existingIds,
    // Importing from the All Branches view: the file was exported
    // consolidated, so duplicates are checked across every branch
    // (new entries still stamp the resolved branch named above).
    input.branchId === "all" ? null : args.branchId,
    args.mainBranchId,
  );
  const plan = planLedgerImport(planned, existingKeys);
  const partyByKey = new Map([...resolved.values()].map((p) => [p.key, p]));
  const body: Record<string, unknown> = {
    ...base,
    counts: {
      new: plan.counts.import,
      duplicate: plan.counts.duplicate,
      error: base.errorCount,
      debitTotalPaisa: plan.counts.debitTotalPaisa,
      creditTotalPaisa: plan.counts.creditTotalPaisa,
      netSignedPaisa: plan.counts.netSignedPaisa,
      partiesToCreate: [...resolved.values()].filter((p) => p.willCreate).length,
    },
    warnings: warnings.slice(0, 50),
    parties: [...resolved.values()].map((p) => ({
      name: p.name,
      phone: p.phone,
      willCreate: p.willCreate,
    })),
    headingParty: args.headingParty,
    previewRows: plan.items.slice(0, 20).map((item) => ({
      rowNumber: item.row.rowNumber,
      partyName: partyByKey.get(item.partyKey)?.name ?? null,
      date: item.row.date,
      type: item.row.type,
      ref: item.row.ref,
      description: item.row.description,
      debitPaisa: item.row.debitPaisa,
      creditPaisa: item.row.creditPaisa,
      action: item.action,
      message:
        item.action === "skip-duplicate"
          ? "Already in the ledger — this row will be skipped."
          : null,
    })),
  };
  if (input.mode === "preview") return { body };

  const tillCounterNo = await ensureTillCounterNo(client, args.tenantId, args.userId);
  const realId = new Map<string, string>();
  let partiesCreated = 0;
  for (const party of resolved.values()) {
    if (party.existingId) {
      realId.set(party.key, party.existingId);
      continue;
    }
    const id = await createParty(client, args.tenantId, kind, {
      rowNumber: 0,
      name: party.name,
      phone: party.phone,
      phoneNormalized: party.phone ? normalizePhone(party.phone) : null,
      phone2: null,
      contactName: null,
      email: null,
      address: null,
      groupName: null,
      customerTypeName: null,
      rateType: null,
      creditLimitPaisa: null,
      balancePaisa: null,
      cardNo: null,
    }, null);
    realId.set(party.key, id);
    partiesCreated += 1;
  }
  let imported = 0;
  let skipped = 0;
  for (const item of plan.items) {
    if (item.action !== "import") {
      skipped += 1;
      continue;
    }
    await insertImportedEntry(client, {
      tenantId: args.tenantId,
      partyKind: partyKindOf(kind),
      partyId: realId.get(item.partyKey) as string,
      entryKind: "adjustment",
      amountPaisa: item.row.signedPaisa,
      note: importedLedgerNote(item.row),
      createdBy: args.userId,
      branchId: args.branchId,
      tillCounterNo,
      date: item.row.date,
    });
    imported += 1;
  }
  await audit(client, args.session,
    `retail.import.${kind}`, partyKindOf(kind), null, {
      imported,
      skipped_duplicates: skipped,
      parties_created: partiesCreated,
      errors: base.errorCount,
      net_signed_paisa: plan.counts.netSignedPaisa,
      branch_id: args.branchId,
    });
  body.applied = { imported, skipped, partiesCreated };
  return { body };
}
