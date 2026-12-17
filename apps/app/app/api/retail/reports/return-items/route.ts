import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchReturnItems } from "@/lib/retail-return-items-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/return-items?from=YYYY-MM-DD&to=YYYY-MM-DD&q=<item>
// — Return Items Report (owner Dec 3, 2026): every returned item
// line in the range from all return sources — bill returns,
// returns carried on a new bill (exchange), bill-less manual
// returns, and negative-qty return lines on bills — with the
// return number, qty, rate, amount returned, customer, type and
// reason, plus totals. Money is the stored line figures.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "return-items");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const search = params.get("q");
  // Premium filters (owner Dec 7, 2026): ?department=<uuid>|general
  // narrows to one department (manual returns carry no product, so
  // they drop out of a department view).
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchReturnItems(client, parsed.from, parsed.to, search, department ?? null, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
