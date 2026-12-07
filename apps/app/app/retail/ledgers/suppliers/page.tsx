import { requireAdminSession } from "@/lib/guard";
import SupplierLedgerApp from "./SupplierLedgerApp";

export const dynamic = "force-dynamic";

// All Supplier Ledger (Xona parity Phase 4) — the payables khata:
// received GRNs (038), sent purchase returns (059) and the
// supplier_transactions ledger (141). Retail tenants only: the
// APIs gate on the retail_catalog feature + the 035 business-type
// gate, and the sidebar entries render retail-only.
export default async function RetailSupplierLedgerPage({
  searchParams,
}: {
  // (Dec 7, owner order) ?supplier=<id> deep link — opens that
  // supplier's own report, focused on them.
  searchParams: Promise<{ supplier?: string }>;
}) {
  await requireAdminSession();
  const { supplier } = await searchParams;
  return <SupplierLedgerApp initialSupplierId={supplier ?? null} />;
}
