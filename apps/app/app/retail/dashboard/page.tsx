import { requireAdminSession } from "@/lib/guard";
import DashboardApp from "./DashboardApp";

export const dynamic = "force-dynamic";

// Retail Owner Dashboard (Retail POS C3) — today's sales, gross
// profit estimate, stock value and credit outstanding across every
// branch, with branch/counter breakdowns and the sales report.
// Owner/supervisor only: the APIs enforce the same roles, and the
// sidebar entry renders for those roles only.
export default async function RetailDashboardPage() {
  await requireAdminSession();
  return <DashboardApp />;
}
