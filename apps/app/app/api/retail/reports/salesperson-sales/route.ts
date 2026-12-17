import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchSalespersonSales } from "@/lib/retail-salesperson-report-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/salesperson-sales?from=YYYY-MM-DD&to=YYYY-MM-DD
// — Sales by Salesperson (Candela C-11/C-12 equivalent, 188,
// Candela completion T5): per salesperson, the bills they sold
// on, line count, quantity, gross, line discount and net — under
// the combined rule: a line belongs to its own salesperson (SP
// Code) when it has one, else to the bill's salesperson, else
// to the single "No salesperson" row. Money is line-level stored
// figures (gross = line total + line discount); bill-level
// discount/tax/adjustment are not spread. Totals tie to the
// completed sale lines in the range.
// Nimbus filter (owner Dec 7, 2026): ?department=<uuid>|general
// narrows to lines in one department.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "salesperson-sales");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const department = new URL(req.url).searchParams.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchSalespersonSales(client, parsed.from, parsed.to, {
      departmentId: department ?? null,
      branchId: branch.branchId,
    })),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
