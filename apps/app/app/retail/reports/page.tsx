import { requireAdminSession } from "@/lib/guard";
import ReportsApp from "./ReportsApp";

export const dynamic = "force-dynamic";

// Retail Reports (060, Wave 1 c6/c7) — stock health: dead stock,
// movers, ageing and suggested reorder. Retail tenants only: the
// API gates on retail_counter + the 035 business-type gate, and
// /retail/reports is on the retail nav allowlist.
export default async function RetailReportsPage() {
  await requireAdminSession();
  return <ReportsApp />;
}
