import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { PERIOD_RE } from "@/lib/accounting";
import { commissionForPeriod } from "@/lib/payroll";

// GET /api/payroll/commission?period=YYYY-MM — the Commission view:
// per-staff attributable sales + commission for a period, computed by
// the same canonical functions the salary sheet uses (lib/payroll.ts),
// so the view and a generated sheet always agree to the paisa.
// Gate: Payroll & HR — owner-only + PIN, feature 'payroll'.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const period = new URL(req.url).searchParams.get("period");
  if (!period || !PERIOD_RE.test(period)) {
    return badRequest("period must be YYYY-MM");
  }
  const rows = await withTenant(session.tenantId, (client) =>
    commissionForPeriod(client, period),
  );
  return NextResponse.json({ period, rows });
}
