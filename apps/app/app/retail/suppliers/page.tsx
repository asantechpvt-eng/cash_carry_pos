import { requireAdminSession } from "@/lib/guard";
import SuppliersApp from "./SuppliersApp";

export const dynamic = "force-dynamic";

// Retail Suppliers (Xona full-parity, Nov 2026) — the dedicated
// supplier directory Xona has. It reads the ONE `suppliers`
// master table through GET /api/retail/suppliers (the
// retail-scoped twin of GET /api/inventory/suppliers — the
// inventory write gate requires the "inventory" feature, which
// the business-type gate forces OFF for retail, so retail
// creates through this route instead), and each row links to
// its ledger. The heading is "Suppliers" — Xona's own page
// copy-pastes "Customer List" there, and that bug is NOT copied.
// Retail tenants only: the APIs gate on retail_catalog +
// owner/supervisor, and /retail/suppliers is on the retail nav
// allowlist.
export default async function RetailSuppliersPage() {
  await requireAdminSession();
  return <SuppliersApp />;
}
