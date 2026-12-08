import { requireAdminSession } from "@/lib/guard";
import RateCompareApp from "./RateCompareApp";

export const dynamic = "force-dynamic";

// Supplier rate compare (owner Dec 8, 2026) — one item's rates
// from every supplier, cheapest first. Owner/supervisor only:
// purchase rates are costs, and a cashier never sees costs.
export default async function RetailRateComparePage() {
  await requireAdminSession();
  return <RateCompareApp />;
}
