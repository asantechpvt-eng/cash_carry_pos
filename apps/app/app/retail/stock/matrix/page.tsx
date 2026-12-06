import { requireAdminSession } from "@/lib/guard";
import StockMatrixApp from "./StockMatrixApp";

export const dynamic = "force-dynamic";

// Retail Stock Matrix (167, Phase 1 stock truth) — stock per
// product per location in one view. Retail tenants only: the API
// gates on retail_catalog, and /retail/stock/matrix is on the
// retail nav allowlist.
export default async function RetailStockMatrixPage() {
  await requireAdminSession();
  return <StockMatrixApp />;
}
