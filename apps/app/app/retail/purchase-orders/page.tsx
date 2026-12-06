import { requireAdminSession } from "@/lib/guard";
import PurchaseOrdersApp from "./PurchaseOrdersApp";

export const dynamic = "force-dynamic";

// Retail Purchase Orders (167, Phase 1 stock truth) — order stock
// from a supplier BEFORE it arrives, then receive it into stock
// through the GRN machinery. Retail tenants only: the APIs gate on
// retail_catalog, and /retail/purchase-orders is on the retail nav
// allowlist.
export default async function RetailPurchaseOrdersPage() {
  await requireAdminSession();
  return <PurchaseOrdersApp />;
}
