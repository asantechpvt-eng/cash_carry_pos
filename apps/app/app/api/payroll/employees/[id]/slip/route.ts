import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  notFound,
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { canViewSalarySlip } from "@/lib/finance-roles";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { tenantBusinessType } from "@/lib/features";
import { PERIOD_RE } from "@/lib/accounting";
import { salarySlip } from "@/lib/payroll";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/payroll/employees/[id]/slip?period=YYYY-MM — the printable
// salary slip's data for one employee and month. The figures are the
// salary sheet's own line: the FROZEN line of a finalized sheet, or
// the live computeSalaryLine the popup shows (lib/payroll salarySlip
// — no slip-specific math). Pure read: printing never finalizes,
// posts or settles anything.
//
// Gate: the payroll roles (owner + accountant; at retail-family
// shops also the manager/supervisor — owner order Dec 5, 2026)
// with a PIN-verified session, as the employee detail endpoint —
// PLUS the member himself for HIS OWN slip (owner order, Oct 22
// 2026: a staff member sees his own salary, deductions and slip —
// nobody else's). The rule is lib/finance-roles canViewSalarySlip,
// unit-pinned: self reads follow the self-service "mine" pattern
// (own signed-in session, no extra PIN demand); anyone else's
// slip keeps the payroll gate exactly as it was, PIN included,
// and everyone else is refused before any lookup.
// The id is a USER id of this tenant; RLS scopes the lookup, so
// another tenant's user id finds nothing and answers 404.
export async function GET(req: Request, ctx: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await ctx.params;
  if (!isUuid(id)) return badRequest("A valid employee id is required");
  const role = await sessionRole(session);
  const businessType = await tenantBusinessType(session.tenantId);
  if (!canViewSalarySlip(role, session.userId, id, businessType)) {
    return forbidden("Not allowed for your role");
  }
  if (id !== session.userId) {
    const roleDenied = await requirePayrollRole(session);
    if (roleDenied) return roleDenied;
  }
  const period = new URL(req.url).searchParams.get("period");
  if (!period || !PERIOD_RE.test(period)) {
    return badRequest("period must be YYYY-MM");
  }
  const slip = await withTenant(session.tenantId, (client) =>
    salarySlip(client, session.tenantId, id, period),
  );
  if (!slip) return notFound("Salary slip not available for this employee");
  return NextResponse.json({ slip });
}
