import { requireAdminSession } from "@/lib/guard";
import SalesApp from "./SalesApp";

export const dynamic = "force-dynamic";

// Retail Sales (Xona full-parity, Nov 2026) — the dedicated
// per-bill sales page Xona has: monthly Jan–Dec chart, Total
// Sales / Profit / Paid / Pending, Units Sold, and the bill table
// (Bill No / Date / Customer / Items / Amount / Paid / Pending /
// Profit / Sale Type). Rows come from GET /api/retail/sales
// ?summary=1 — one SQL round trip with the customer name and the
// profit estimate — and the exports are the existing per-bill
// /api/retail/exports/sales (CSV/PDF/Excel). Retail tenants only:
// the APIs gate on retail_counter + owner/supervisor, and
// /retail/sales is on the retail nav allowlist.
export default async function RetailSalesPage() {
  await requireAdminSession();
  return <SalesApp />;
}
