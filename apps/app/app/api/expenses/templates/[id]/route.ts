import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optString,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import { isPaidFrom, type PaidFrom } from "@/lib/expenses";
import {
  isAutoCategory,
  listRecurringTemplates,
} from "@/lib/expense-management";
import { priceToPaisa } from "@/lib/money";
import { fail, isFailure } from "@/lib/till";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/expenses/templates/[id] — edit a recurring template
// (amount, day, note, paid-from, category, branch, active). Owner +
// accountant only: the supervisor reads templates but never changes
// them. Deactivation is the delete — a template is never hard
// deleted, so a past draft's history always resolves.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_DASHBOARD_ROLES, { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid template id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await client.query(
      `SELECT id, branch_id, category_id, amount_paisa, day_of_month,
              note, paid_from, is_active
         FROM expense_recurring_templates WHERE id = $1`,
      [id],
    );
    if (!existing.rows[0]) return null;
    const t = existing.rows[0] as {
      branch_id: string; category_id: string; amount_paisa: number;
      day_of_month: number; note: string | null; paid_from: PaidFrom;
      is_active: boolean;
    };
    let branchId = t.branch_id;
    if (body.branchId !== undefined) {
      if (!isUuid(body.branchId)) return fail(400, { error: "branchId is invalid" });
      const b = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [body.branchId],
      );
      if (b.rowCount === 0) return fail(400, { error: "Branch not found" });
      branchId = body.branchId as string;
    }
    let categoryId = t.category_id;
    if (body.categoryId !== undefined) {
      if (!isUuid(body.categoryId)) return fail(400, { error: "categoryId is invalid" });
      const cat = await client.query<{
        id: string; is_active: boolean; is_system: boolean; name: string;
      }>(
        "SELECT id, is_active, is_system, name FROM expense_categories WHERE id = $1",
        [body.categoryId],
      );
      if (!cat.rows[0]) return fail(400, { error: "Expense category not found" });
      if (!cat.rows[0].is_active) return fail(400, { error: "That expense category is inactive" });
      if (isAutoCategory(cat.rows[0])) {
        return fail(400, {
          error:
            "That category is automatic — its money is computed, so it cannot carry a recurring template",
        });
      }
      categoryId = cat.rows[0].id;
    }
    let amount = t.amount_paisa;
    if (body.amount !== undefined || body.amountPaisa !== undefined) {
      const parsed = priceToPaisa({ price: body.amount, pricePaisa: body.amountPaisa });
      if (parsed === null || parsed <= 0) {
        return fail(400, { error: "amount must be a positive amount" });
      }
      amount = parsed;
    }
    let day = t.day_of_month;
    if (body.dayOfMonth !== undefined) {
      const d = body.dayOfMonth;
      if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > 31) {
        return fail(400, { error: "dayOfMonth must be a whole day between 1 and 31" });
      }
      day = d;
    }
    let note = t.note;
    if (body.note !== undefined) {
      const parsed = optString(body.note, 500);
      if (parsed === undefined) return fail(400, { error: "note must be a string" });
      note = parsed;
    }
    let paidFrom: PaidFrom = t.paid_from;
    if (body.paidFrom !== undefined && body.paidFrom !== null) {
      if (!isPaidFrom(body.paidFrom)) {
        return fail(400, { error: "paidFrom must be 'cash' or 'bank'" });
      }
      paidFrom = body.paidFrom;
    }
    let isActive = t.is_active;
    if (body.isActive !== undefined) {
      const parsed = optBool(body.isActive);
      if (parsed === undefined) return fail(400, { error: "isActive must be a boolean" });
      isActive = parsed;
    }
    await client.query(
      `UPDATE expense_recurring_templates
          SET branch_id = $2, category_id = $3, amount_paisa = $4,
              day_of_month = $5, note = $6, paid_from = $7,
              is_active = $8, updated_at = now()
        WHERE id = $1`,
      [id, branchId, categoryId, amount, day, note, paidFrom, isActive],
    );
    await audit(client, session, "expenses.recurring.update", "expense_recurring_template", id, {
      amount_paisa: amount, day_of_month: day, is_active: isActive,
    });
    const templates = await listRecurringTemplates(client);
    return { template: templates.find((x) => x.id === id) };
  });
  if (!result) return notFound("Template not found");
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
