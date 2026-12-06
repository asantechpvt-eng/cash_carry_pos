import { requireAdminSession } from "@/lib/guard";
import ImportSales from "./ImportSales";

export const dynamic = "force-dynamic";

// Load Sales CSV (190, Candela completion T7 — Candela O2).
// Session + PIN via requireAdminSession; the write goes
// through POST /api/retail/sales/import, which enforces the
// retail_catalog feature (behind the 035 business-type gate)
// and the owner/supervisor roles.
export default async function RetailSalesImportPage() {
  await requireAdminSession();
  return <ImportSales />;
}
