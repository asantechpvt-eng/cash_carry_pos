import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import {
  DATE_RE,
  assertPeriodOpen,
  ensureChartOfAccounts,
  isFailure,
} from "@/lib/accounting";
import { isPaidFrom, journalExpense, type PaidFrom } from "@/lib/expenses";
import { priceToPaisa } from "@/lib/money";
import { fail } from "@/lib/till";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

const LIST_COLS = `e.id, e.tenant_id, e.branch_id, e.category_id, e.account_id,
  e.amount_paisa, e.expense_date::text AS expense_date, e.note, e.status,
  e.paid_from, e.journal_entry_id, e.created_by, e.created_at, e.updated_at,
  b.name AS branch_name, c.name AS category_name,
  a.code AS account_code, a.name AS account_name, u.full_name AS created_by_name`;

// GET /api/accounting/expenses?from=&to=&branchId=&categoryId=&status=
// Voided expenses stay visible (status filter) — the books keep the
// trail; P&L comes from the journal, where a void nets to zero.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  const branchId = q.get("branchId");
  const categoryId = q.get("categoryId");
  const status = q.get("status");
  if (from !== null && !DATE_RE.test(from)) return badRequest("from must be YYYY-MM-DD");
  if (to !== null && !DATE_RE.test(to)) return badRequest("to must be YYYY-MM-DD");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (categoryId !== null && !isUuid(categoryId)) return badRequest("categoryId is invalid");
  if (status !== null && status !== "active" && status !== "voided") {
    return badRequest("status must be active or voided");
  }
  const rows = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (from) { values.push(from); where.push(`e.expense_date >= $${values.length}::date`); }
    if (to) { values.push(to); where.push(`e.expense_date <= $${values.length}::date`); }
    if (branchId) { values.push(branchId); where.push(`e.branch_id = $${values.length}`); }
    if (categoryId) { values.push(categoryId); where.push(`e.category_id = $${values.length}`); }
    if (status) { values.push(status); where.push(`e.status = $${values.length}`); }
    const res = await client.query(
      `SELECT ${LIST_COLS}
         FROM expenses e
         JOIN branches b ON b.id = e.branch_id
         JOIN expense_categories c ON c.id = e.category_id
         JOIN accounts a ON a.id = e.account_id
         JOIN users u ON u.id = e.created_by
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY e.expense_date DESC, e.created_at DESC
        LIMIT 500`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ expenses: rows });
}

// POST /api/accounting/expenses — { branchId, categoryId,
// amount|amountPaisa, expenseDate, note?, paidFrom? }. Journals
// immediately: Dr category expense account / Cr Cash (or Cr Bank when
// paidFrom is 'bank', 072). An expense dated inside a closed month is
// a loud 409 PERIOD_CLOSED.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.categoryId)) return badRequest("categoryId is required");
  const amount = priceToPaisa({ price: body.amount, pricePaisa: body.amountPaisa });
  if (amount === null || amount <= 0) {
    return badRequest("amount must be a positive amount");
  }
  if (typeof body.expenseDate !== "string" || !DATE_RE.test(body.expenseDate)) {
    return badRequest("expenseDate must be YYYY-MM-DD");
  }
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  let paidFrom: PaidFrom = "cash";
  if (body.paidFrom !== undefined && body.paidFrom !== null) {
    if (!isPaidFrom(body.paidFrom)) {
      return badRequest("paidFrom must be 'cash' or 'bank'");
    }
    paidFrom = body.paidFrom;
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [body.branchId],
    );
    if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
    const closed = await assertPeriodOpen(
      client, body.branchId as string, body.expenseDate as string,
    );
    if (closed) return closed;
    await ensureChartOfAccounts(client, session.tenantId);
    const cat = await client.query<{ id: string; account_id: string; is_active: boolean }>(
      "SELECT id, account_id, is_active FROM expense_categories WHERE id = $1",
      [body.categoryId],
    );
    if (!cat.rows[0]) return fail(400, { error: "Expense category not found" });
    if (!cat.rows[0].is_active) {
      return fail(400, { error: "That expense category is inactive" });
    }
    // (Mixfix A4, Dec 17) Ensure + explicit till stamp before
    // insert, like the retail expense path.
    const tillCounterNo = await ensureTillCounterNo(
      client,
      session.tenantId,
      session.userId,
    );
    const id = crypto.randomUUID();
    const entry = await journalExpense(client, session, {
      id,
      branch_id: body.branchId as string,
      account_id: cat.rows[0].account_id,
      amount_paisa: amount,
      expense_date: body.expenseDate as string,
      paid_from: paidFrom,
    });
    if (isFailure(entry)) return entry;
    const res = await client.query(
      `INSERT INTO expenses
         (id, tenant_id, branch_id, category_id, account_id, amount_paisa,
          expense_date, note, paid_from, journal_entry_id, created_by, till_counter_no)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, tenant_id, branch_id, category_id, account_id, amount_paisa, expense_date::text AS expense_date, note, status, paid_from, journal_entry_id, created_by, created_at, updated_at`,
      [
        id, session.tenantId, body.branchId, body.categoryId,
        cat.rows[0].account_id, amount, body.expenseDate, note, paidFrom,
        entry.id, session.userId, tillCounterNo,
      ],
    );
    await audit(client, session, "accounting.expense.create", "expense", id, {
      branch_id: body.branchId,
      category_id: body.categoryId,
      amount_paisa: amount,
      expense_date: body.expenseDate,
      paid_from: paidFrom,
    });
    const full = await client.query(
      `SELECT ${LIST_COLS}
         FROM expenses e
         JOIN branches b ON b.id = e.branch_id
         JOIN expense_categories c ON c.id = e.category_id
         JOIN accounts a ON a.id = e.account_id
         JOIN users u ON u.id = e.created_by
        WHERE e.id = $1`,
      [id],
    );
    return { expense: full.rows[0] };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
