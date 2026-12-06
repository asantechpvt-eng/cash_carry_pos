import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  notFound,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  ensureChartOfAccounts,
  insertJournalEntry,
  isFailure,
  khataBalance,
  khataStatement,
  todayPkt,
} from "@/lib/accounting";
import { priceToPaisa } from "@/lib/money";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/customers/[id]/khata — the customer's khata statement:
// every due/wasooli row with a running balance. The balance is
// computed from the entries, never stored.
export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer not found");
  const data = await withTenant(session.tenantId, async (client) => {
    const cust = await client.query(
      "SELECT id, name, phone FROM customers WHERE id = $1",
      [id],
    );
    if (!cust.rows[0]) return null;
    const statement = await khataStatement(client, id);
    return { customer: cust.rows[0], ...statement };
  });
  if (!data) return notFound("Customer not found");
  return NextResponse.json(data);
}

// POST /api/customers/[id]/khata — { kind: 'due'|'payment',
// amount|amountPaisa, note? }: a manual khata entry from the customer
// screen. Manual entries journal immediately so the Khata Receivable
// account always equals the sum of customer balances:
//   due (udhaar diya)     Dr Khata Receivable / Cr Other Income
//   payment (wasooli)     Dr Cash / Cr Khata Receivable
// (Order-linked dues are written by the pay chokepoint instead and
// reach the receivable through the day posting.)
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const kind = body.kind;
  if (kind !== "due" && kind !== "payment") {
    return badRequest('kind must be "due" or "payment"');
  }
  const amount = priceToPaisa({ price: body.amount, pricePaisa: body.amountPaisa });
  if (amount === null || amount <= 0) {
    return badRequest("amount must be a positive amount");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");

  const result = await withTenant(session.tenantId, async (client) => {
    const cust = await client.query(
      "SELECT id, merged_into_id FROM customers WHERE id = $1",
      [id],
    );
    if (!cust.rows[0]) {
      return { failure: true, status: 404, payload: { error: "Customer not found" } } as const;
    }
    if (cust.rows[0].merged_into_id) {
      return {
        failure: true, status: 400,
        payload: { error: "This record was merged into another customer — post khata there" },
      } as const;
    }
    const today = await todayPkt(client);
    const closed = await assertPeriodOpen(client, null, today);
    if (closed) return closed;
    await ensureChartOfAccounts(client, session.tenantId);
    const entry = await insertJournalEntry(client, session, {
      branchId: null,
      entryDate: today,
      source: "khata",
      sourceRef: id,
      memo: kind === "due" ? "Khata — manual due" : "Khata — wasooli (payment received)",
      lines:
        kind === "due"
          ? [
              { code: ACCOUNT_CODES.khataReceivable, debit: amount, credit: 0 },
              { code: ACCOUNT_CODES.otherIncome, debit: 0, credit: amount },
            ]
          : [
              { code: ACCOUNT_CODES.cash, debit: amount, credit: 0 },
              { code: ACCOUNT_CODES.khataReceivable, debit: 0, credit: amount },
            ],
    });
    if (isFailure(entry)) return entry;
    const res = await client.query(
      `INSERT INTO khata_entries
         (tenant_id, customer_id, kind, amount_paisa, note, journal_entry_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [session.tenantId, id, kind, amount, note, entry.id, session.userId],
    );
    await audit(client, session, `khata.${kind}`, "customer", id, {
      amount_paisa: amount,
      journal_entry_id: entry.id,
    });
    const balance = await khataBalance(client, id);
    return { entry: res.rows[0], balance_paisa: balance };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
