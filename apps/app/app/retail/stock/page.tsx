import { requireAdminSession } from "@/lib/guard";
import StockApp from "./StockApp";

export const dynamic = "force-dynamic";

// Retail Stock (038, Retail POS C1) — per-product stock from
// stock_batches, batch detail, and low-stock / expiry alerts.
// Retail tenants only: the API gates on retail_catalog + the 035
// business-type gate, and the sidebar entry renders retail-only.
export default async function RetailStockPage() {
  await requireAdminSession();
  return <StockApp />;
}
