import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  badRequest,
  isUuid,
  notFound,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { DATE_RE, isFailure } from "@/lib/accounting";
import {
  isPaidFrom,
  updateExpense,
  voidExpense,
  type ExpenseRow,
  type PaidFrom,
} from "@/lib/expenses";
import { priceToPaisa } from "@/lib/money";

type Ctx = { params: Promise<{ id: string }> };

async function loadExpense(
  client: import("pg").PoolClient,
  id: string,
): Promise<ExpenseRow | null> {
  const res = await client.query(
    `SELECT id, tenant_id, branch_id, category_id, account_id, amount_paisa,
            expense_date::text AS expense_date, note, status, paid_from,
            journal_entry_id, created_by, created_at, updated_at
       FROM expenses WHERE id = $1`,
    [id],
  );
  return (res.rows[0] as ExpenseRow) ?? null;
}

// PUT /api/accounting/expenses/[id] — edit. Note-only edits touch no
// journal rows; changing amount/date/category reverses the original
// entry and posts a fresh one (the books keep both halves of the
// correction — see lib/expenses.ts).
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid expense id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await loadExpense(client, id);
    if (!existing) return null;
    let categoryId = existing.category_id;
    let accountId = existing.account_id;
    if (body.categoryId !== undefined) {
      if (!isUuid(body.categoryId)) {
        return { failure: true, status: 400, payload: { error: "categoryId is invalid" } } as const;
      }
      const cat = await client.query<{ id: string; account_id: string }>(
        "SELECT id, account_id FROM expense_categories WHERE id = $1",
        [body.categoryId],
      );
      if (!cat.rows[0]) {
        return { failure: true, status: 400, payload: { error: "Expense category not found" } } as const;
      }
      categoryId = cat.rows[0].id;
      accountId = cat.rows[0].account_id;
    }
    let amount = existing.amount_paisa;
    if (body.amount !== undefined || body.amountPaisa !== undefined) {
      const parsed = priceToPaisa({ price: body.amount, pricePaisa: body.amountPaisa });
      if (parsed === null || parsed <= 0) {
        return { failure: true, status: 400, payload: { error: "amount must be a positive amount" } } as const;
      }
      amount = parsed;
    }
    let expenseDate = String(existing.expense_date).slice(0, 10);
    if (body.expenseDate !== undefined) {
      if (typeof body.expenseDate !== "string" || !DATE_RE.test(body.expenseDate)) {
        return { failure: true, status: 400, payload: { error: "expenseDate must be YYYY-MM-DD" } } as const;
      }
      expenseDate = body.expenseDate;
    }
    let note = existing.note;
    if (body.note !== undefined) {
      const parsed = optString(body.note, 500);
      if (parsed === undefined) {
        return { failure: true, status: 400, payload: { error: "note must be a string" } } as const;
      }
      note = parsed;
    }
    let paidFrom: PaidFrom = existing.paid_from ?? "cash";
    if (body.paidFrom !== undefined && body.paidFrom !== null) {
      if (!isPaidFrom(body.paidFrom)) {
        return { failure: true, status: 400, payload: { error: "paidFrom must be 'cash' or 'bank'" } } as const;
      }
      paidFrom = body.paidFrom;
    }
    return updateExpense(client, session, existing, {
      amount_paisa: amount,
      expense_date: expenseDate,
      category_id: categoryId,
      account_id: accountId,
      note,
      paid_from: paidFrom,
    });
  });
  if (!result) return notFound("Expense not found");
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}

// DELETE /api/accounting/expenses/[id] — void: the journal entry is
// reversed and the row is marked voided, never deleted (the trail is
// the product).
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid expense id");
  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await loadExpense(client, id);
    if (!existing) return null;
    return voidExpense(client, session, existing);
  });
  if (!result) return notFound("Expense not found");
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
