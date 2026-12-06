import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  ACCOUNTING_BOOKS_ROLES,
  ACCOUNTING_DASHBOARD_ROLES,
} from "@/lib/finance-roles";
import { isPaidFrom, type PaidFrom } from "@/lib/expenses";
import {
  isAutoCategory,
  listRecurringTemplates,
} from "@/lib/expense-management";
import { priceToPaisa } from "@/lib/money";
import { fail, isFailure } from "@/lib/till";

// Recurring expense templates (074): the owner's standing monthly
// expenses (rent, bijli). A template never posts anything itself —
// it surfaces a draft on the Expenses screen once its day arrives,
// and only a human confirm creates the expense (through the normal
// expense write path). Reads + writes: owner + accountant ONLY
// (the Oct-22 finance privacy lockdown removed the supervisor's
// former read access here, exactly like the books).

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const templates = await withTenant(session.tenantId, (client) =>
    listRecurringTemplates(client),
  );
  return NextResponse.json({ templates });
}

// POST /api/expenses/templates — { branchId, categoryId,
// amount|amountPaisa, dayOfMonth, note?, paidFrom? }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_DASHBOARD_ROLES, { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.categoryId)) return badRequest("categoryId is required");
  const amount = priceToPaisa({
    price: body.amount,
    pricePaisa: body.amountPaisa,
  });
  if (amount === null || amount <= 0) {
    return badRequest("amount must be a positive amount");
  }
  const day = body.dayOfMonth;
  if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 31) {
    return badRequest("dayOfMonth must be a whole day between 1 and 31");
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
    const cat = await client.query<{
      id: string; is_active: boolean; is_system: boolean; name: string;
    }>(
      "SELECT id, is_active, is_system, name FROM expense_categories WHERE id = $1",
      [body.categoryId],
    );
    if (!cat.rows[0]) return fail(400, { error: "Expense category not found" });
    if (!cat.rows[0].is_active) {
      return fail(400, { error: "That expense category is inactive" });
    }
    if (isAutoCategory(cat.rows[0])) {
      return fail(400, {
        error:
          "That category is automatic — its money is computed, so it cannot carry a recurring template",
      });
    }
    const id = crypto.randomUUID();
    await client.query(
      `INSERT INTO expense_recurring_templates
         (id, tenant_id, branch_id, category_id, amount_paisa,
          day_of_month, note, paid_from, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id, session.tenantId, body.branchId, body.categoryId, amount,
        day, note, paidFrom, session.userId,
      ],
    );
    await audit(client, session, "expenses.recurring.create", "expense_recurring_template", id, {
      branch_id: body.branchId,
      category_id: body.categoryId,
      amount_paisa: amount,
      day_of_month: day,
    });
    const templates = await listRecurringTemplates(client);
    return { template: templates.find((t) => t.id === id) };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
