import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest } from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { warehousePeriodReport, warehouseGate } from "@/lib/warehouse-server";

// GET /api/warehouse/report?from=&to=&branchId= — the warehouse
// period statement: Opening value + Purchases − Usage − Wastage
// ± Adjustments & counts = Closing value. The movement lines are
// Train 31's stockInOutReport for the same period folded by
// lib/warehouse.ts, and Opening is the ledger's cumulative
// value_paisa before the period — so Closing − Opening always
// equals the Stock in & out net for the identical window, by
// construction. With no from/to the period is the current trading
// day (the canonical default every other report uses).
export async function GET(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, (client) =>
    warehousePeriodReport(client, {
      from: parsed.filters.from,
      to: parsed.filters.to,
      branchId: parsed.filters.branchId,
    }),
  );
  return NextResponse.json({ report });
}
