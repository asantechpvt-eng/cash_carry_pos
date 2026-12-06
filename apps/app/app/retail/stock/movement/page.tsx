import { requireAdminSession } from "@/lib/guard";
import MovementApp from "./MovementApp";

export const dynamic = "force-dynamic";

// Retail Movement History (167, Phase 1 stock truth) — every
// stock movement for one product, in one place. Retail tenants
// only: the API gates on retail_catalog, and
// /retail/stock/movement is on the retail nav allowlist.
export default async function RetailMovementPage() {
  await requireAdminSession();
  return <MovementApp />;
}
