import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollAdminRole } from "@/lib/payroll-gate";
import { payrollRegister } from "@/lib/payroll";

// GET /api/payroll/register?month=YYYY-MM — the month register (191):
// every active staff member × every day of the month with the day
// code (P/L/H/A/LV/OFF), worked + overtime minutes and per-employee
// totals. Same gate as attendance admin (owner + PIN session) —
// salaries and attendance are the most private data in the system.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollAdminRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const month = new URL(req.url).searchParams.get("month");
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return badRequest("month must be YYYY-MM");
  }
  const register = await withTenant(session.tenantId, (client) =>
    payrollRegister(client, month),
  );
  return NextResponse.json({ register });
}
