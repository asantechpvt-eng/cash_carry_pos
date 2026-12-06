import { requireAdminSession } from "@/lib/guard";
import CustomersApp from "./CustomersApp";

export const dynamic = "force-dynamic";

// Retail Customers (Xona full-parity, Nov 2026) — the dedicated
// customer directory Xona has. It reads the SHARED customer core
// (GET /api/customers — full profiles, not Xona's name+phone
// only) plus GET /api/retail/credit for the live outstanding,
// and creating here POSTs to /api/customers — no second customer
// store is forked. Each row links to its ledger. Retail tenants
// only: the APIs gate on their own keys (the 035 business-type
// gate refuses restaurant tenants), and /retail/customers is on
// the retail nav allowlist. The shared /customers page stays
// restaurant-shaped and is NOT allowlisted for retail.
export default async function RetailCustomersPage() {
  await requireAdminSession();
  return <CustomersApp />;
}
