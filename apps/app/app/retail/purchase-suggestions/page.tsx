import { requireAdminSession } from "@/lib/guard";
import PurchaseSuggestionsApp from "./PurchaseSuggestionsApp";

export const dynamic = "force-dynamic";

// Retail Purchase Suggestions (167, Phase 1 stock truth) — the
// buy list: what to order, from whom, and how much. Retail
// tenants only: the API gates on retail_catalog, and
// /retail/purchase-suggestions is on the retail nav allowlist.
export default async function RetailPurchaseSuggestionsPage() {
  await requireAdminSession();
  return <PurchaseSuggestionsApp />;
}
