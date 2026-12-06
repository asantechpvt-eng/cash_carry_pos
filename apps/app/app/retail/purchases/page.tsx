import { requireAdminSession } from "@/lib/guard";
import PurchasesApp from "./PurchasesApp";

export const dynamic = "force-dynamic";

// Retail Purchases (Xona full-parity, Nov 2026) — the dedicated
// purchases page Xona has: GRNs with a monthly Jan–Dec chart +
// totals, and the list/report table. The chart and the KPIs group
// the SAME rows the list fetches (GET /api/retail/reports/
// purchases — the endpoint Reports uses), so the page can never
// disagree with Reports. Receiving stays the existing flow
// (POST /api/retail/grns/[id]/receive, the Receive wizard and
// the Purchase Counter); this page adds no GRN entry. Retail
// tenants only: the APIs gate on retail_counter +
// owner/supervisor, and /retail/purchases is on the retail nav
// allowlist.
export default async function RetailPurchasesPage() {
  await requireAdminSession();
  return <PurchasesApp />;
}
