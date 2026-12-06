import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchInventoryWorth } from "@/lib/retail-reports-a-suite-store";
import { fetchTenantName, requireReportAccess } from "@/lib/retail-report-route";

// GET /api/retail/reports/inventory-worth — A-02 Net Inventory
// Worth: every product with stock on hand, what it cost (batch
// cost), what it would sell for at the retail price, and the margin
// between them. As-of now; the totals are Σ lines, so the footer
// ties exactly to the rows above it.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session);
  if (denied) return denied;
  const worth = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchInventoryWorth(client)),
  }));
  return NextResponse.json({ ...worth });
}
