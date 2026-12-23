import { requireAdminSession } from "@/lib/guard";
import CardPaymentsApp from "./CardPaymentsApp";

export const dynamic = "force-dynamic";

// Card Payments (owner Dec 23, 2026): card money on its own page,
// beside the bank side — list, totals, date filter, running Card
// Bank balance. Owner/supervisor only, matching its API.
export default async function RetailCardPaymentsPage() {
  await requireAdminSession();
  return <CardPaymentsApp />;
}
