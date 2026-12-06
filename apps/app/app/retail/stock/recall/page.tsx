import { requireAdminSession } from "@/lib/guard";
import RecallApp from "./RecallApp";

export const dynamic = "force-dynamic";

// Retail Lot Recall (167, Phase 1 stock truth) — find every sale
// / usage of one batch/lot. Retail tenants only: the API gates
// on retail_catalog, and /retail/stock/recall is on the retail
// nav allowlist.
export default async function RetailRecallPage() {
  await requireAdminSession();
  return <RecallApp />;
}
