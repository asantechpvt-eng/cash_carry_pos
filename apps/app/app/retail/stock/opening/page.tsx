import { requireAdminSession } from "@/lib/guard";
import OpeningStockApp from "./OpeningStockApp";

export const dynamic = "force-dynamic";

// Retail Opening Stock (171, Candela C3) — the dedicated opening
// entry, separate from GRN. Retail tenants only: the API gates on
// retail_catalog, and /retail/stock/opening is on the retail nav
// allowlist.
export default async function RetailOpeningStockPage() {
  await requireAdminSession();
  return <OpeningStockApp />;
}
