import { requireAdminSession } from "@/lib/guard";
import BranchPricesApp from "./BranchPricesApp";

export const dynamic = "force-dynamic";

// Branch Prices (Phase 4, migration 168) — one branch's price
// overrides on top of the central catalog. The central price is the
// fallback and is never changed here. Owner only at the API; the
// sidebar entry renders for owners only.
export default async function RetailBranchPricesPage() {
  await requireAdminSession();
  return <BranchPricesApp />;
}
