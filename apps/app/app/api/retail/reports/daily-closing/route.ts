import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireSession, unauthorized } from "@/lib/api";
import { fetchDailyClosingRows } from "@/lib/retail-daily-closing-report-store";
import { dailyClosingTotals } from "@/lib/retail-daily-closing-report";
import {
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/daily-closing?from=YYYY-MM-DD&to=YYYY-MM-DD
// — Daily Closing Report (owner Dec 31, 2026): EVERY closing in
// the range, manual or auto, shift close or day close, one row
// per closing with date, counter, opened by, closed by (name or
// Auto), the Manual / Auto marker, opening, sale, expected,
// counted, variance and the closing time. Figures are the
// counted cash-count records themselves — the same records
// Counter History, My Today and Day Close read.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "daily-closing");
  if (denied) return denied;
  const branch = await resolveReportBranch(
    session,
    new URL(req.url).searchParams.get("branch"),
  );
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const rows = await withTenant(session.tenantId, (client) =>
    fetchDailyClosingRows(client, parsed.from, parsed.to, {
      branchId: branch.branchId,
    }),
  );
  return NextResponse.json({
    from: parsed.from,
    to: parsed.to,
    rows,
    totals: dailyClosingTotals(rows),
  });
}
