import { requireRestaurantSuitePage } from "@/lib/guard";
import ReportsApp from "./ReportsApp";

export const dynamic = "force-dynamic";

// Core Reports (Phase 4, M7): Z-report, Daily Sales, Payment Modes,
// Items Sold, Sales by Cashier — read-models over the till's stored
// engine figures.
export default async function ReportsPage() {
  await requireRestaurantSuitePage();
  return <ReportsApp />;
}
