import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { employeeDetail } from "@/lib/payroll";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/payroll/employees/[id]/detail — the employee detail popup's
// one aggregate read (072): profile, salary arrangement (fixed /
// per-day + per-day rate), the current month's attendance counts and
// salary accrued so far (the SAME computation the salary sheet uses —
// the frozen finalized line when the month is sealed), money owed
// (tracked advances, staff self-order dues, this month's bonuses) and
// leave taken vs the profile's yearly allowance.
//
// Gate: identical to the employees list — owner + accountant
// (lib/payroll-gate), PIN-verified session, payroll feature. The id is a
// USER id of this tenant; RLS scopes the lookup, so another tenant's
// user id finds nothing and answers 404 — never a hint that the id
// exists elsewhere.
export async function GET(_req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("A valid employee id is required");
  const detail = await withTenant(session.tenantId, (client) =>
    employeeDetail(client, id),
  );
  if (!detail) return notFound("Employee not found");
  return NextResponse.json({ detail });
}
