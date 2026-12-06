import { requireRestaurantSuitePage } from "@/lib/guard";
import CustomersApp from "./CustomersApp";

export const dynamic = "force-dynamic";

// Customers (Phase 3, M6) — the ONE customer database the till searches
// too. Guarantee #8: a customer found here is found at the POS, by phone
// in any format; duplicates merge here.
export default async function CustomersPage() {
  await requireRestaurantSuitePage();
  return <CustomersApp />;
}
