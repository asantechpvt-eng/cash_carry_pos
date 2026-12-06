import { requireAdminSession } from "@/lib/guard";
import TopSellingApp from "./TopSellingApp";

export const dynamic = "force-dynamic";

// Retail Top Selling Products (Xona full-parity, Nov 2026) — the
// dedicated ranking page Xona has. It renders the SAME section
// /retail/reports uses (one component, one home), over the SAME
// GET /api/retail/reports/top-selling query — ranked by revenue,
// with a By-units view that re-sorts those same rows. Retail
// tenants only: the API gates on retail_counter + owner/
// supervisor, and /retail/top-selling is on the retail nav
// allowlist.
export default async function RetailTopSellingPage() {
  await requireAdminSession();
  return <TopSellingApp />;
}
