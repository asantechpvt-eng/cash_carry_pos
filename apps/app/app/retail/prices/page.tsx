import { requireAdminSession } from "@/lib/guard";
import PricesApp from "./PricesApp";

export const dynamic = "force-dynamic";

// Central Price Control (Retail POS C3) — bulk price updates for the
// tenant catalog. The catalog is shared by every branch, so updates
// apply to all branches immediately; the screen says so plainly.
// Owner only at the API; the sidebar entry renders for owners only.
export default async function RetailPricesPage() {
  await requireAdminSession();
  return <PricesApp />;
}
