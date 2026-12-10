import { requireAdminSession } from "@/lib/guard";
import DayCloseApp from "./DayCloseApp";

export const dynamic = "force-dynamic";

// Retail Shift Close (Retail POS C2) — per-counter / per-cashier totals
// for one day, the consolidated summary, and sale voiding.
// Owner/supervisor only: the API enforces the same roles, and the
// sidebar entry renders for those roles only. Cashiers close from
// the counter screen, as in the restaurant pattern.
export default async function RetailDayClosePage() {
  await requireAdminSession();
  return <DayCloseApp />;
}
