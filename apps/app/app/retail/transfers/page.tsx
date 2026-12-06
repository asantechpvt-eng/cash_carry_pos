import { requireAdminSession } from "@/lib/guard";
import TransfersApp from "./TransfersApp";

export const dynamic = "force-dynamic";

// Stock Transfers (041, Retail POS C3) — stock locations (store /
// godown), the main-store pool, and transfers between them:
// draft -> in transit -> received, with cancel returning stock.
// Retail tenants only: the APIs gate on retail_catalog + the 035
// business-type gate, and the sidebar entry renders retail-only for
// owner / supervisor.
export default async function RetailTransfersPage() {
  await requireAdminSession();
  return <TransfersApp />;
}
