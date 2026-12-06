import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { payrollOverview } from "@/lib/payroll";

// GET /api/payroll/overview — the Payroll & HR landing header:
// workforce, present / on leave / absent today, and the current
// month's net payroll (finalized sheets = money committed; draft
// totals ride along separately). Figures come from lib/payroll.ts
// payrollOverview — attendance + leave_requests + salary_sheets only.
// Gate: Payroll & HR — owner-only + PIN, feature 'payroll'.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const overview = await withTenant(session.tenantId, (client) =>
    payrollOverview(client),
  );
  return NextResponse.json({ overview });
}
