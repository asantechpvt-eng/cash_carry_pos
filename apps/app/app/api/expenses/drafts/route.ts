import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import { pgErrorResponse } from "@/lib/pg-errors";
import { fail, isFailure } from "@/lib/till";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// POST /api/expenses/drafts — resolve one recurring draft for a
// month: { templateId, month, action: 'confirm' | 'dismiss',
// expenseId? }.
//
// Confirm does NOT create the expense here: the client first records
// it through the normal write path (POST /api/accounting/expenses —
// the same table, the same journal helper; there is no second
// expense store), then calls this route with the created expense's
// id to mark the month resolved. Dismiss just marks it resolved
// with no expense. The UNIQUE (tenant, template, month) constraint
// makes a month resolvable exactly once — a double-confirm or a
// confirm-after-dismiss is a loud 409, never a silent double.
//
// Owner + accountant only: the supervisor reads drafts but may not
// resolve them.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_DASHBOARD_ROLES, { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.templateId)) return badRequest("templateId is required");
  if (typeof body.month !== "string" || !MONTH_RE.test(body.month)) {
    return badRequest("month must be YYYY-MM");
  }
  if (body.action !== "confirm" && body.action !== "dismiss") {
    return badRequest("action must be 'confirm' or 'dismiss'");
  }
  if (body.action === "confirm" && !isUuid(body.expenseId)) {
    return badRequest("expenseId is required to confirm a draft");
  }

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const template = await client.query(
        "SELECT id, day_of_month FROM expense_recurring_templates WHERE id = $1",
        [body.templateId],
      );
      if (!template.rows[0]) return fail(404, { error: "Template not found" });
      if (body.action === "confirm") {
        const exp = await client.query(
          "SELECT id FROM expenses WHERE id = $1",
          [body.expenseId],
        );
        if (!exp.rows[0]) return fail(400, { error: "Expense not found" });
      }
      const id = crypto.randomUUID();
      await client.query(
        `INSERT INTO expense_recurring_drafts
           (id, tenant_id, template_id, month, status, expense_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          session.tenantId,
          body.templateId,
          body.month,
          body.action === "confirm" ? "confirmed" : "dismissed",
          body.action === "confirm" ? body.expenseId : null,
          session.userId,
        ],
      );
      await audit(
        client, session, "expenses.recurring.draft",
        "expense_recurring_template", body.templateId as string,
        {
          month: body.month,
          action: body.action,
          expense_id: body.action === "confirm" ? body.expenseId : null,
        },
      );
      return { draft: { id, status: body.action === "confirm" ? "confirmed" : "dismissed" } };
    });
    if (isFailure(result)) {
      return NextResponse.json(result.payload, { status: result.status });
    }
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    // The UNIQUE (tenant, template, month) fires on a double resolve.
    if ((err as { code?: string } | null)?.code === "23505") {
      return NextResponse.json(
        { error: "This month's draft was already resolved" },
        { status: 409 },
      );
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
