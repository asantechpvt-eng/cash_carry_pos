import { requireAdminSession } from "@/lib/guard";
import CustomerLedgerApp from "./CustomerLedgerApp";

export const dynamic = "force-dynamic";

// All Customer Ledger (Xona parity Phase 4) — a read view over the
// credit ledger (039). Retail tenants only: the API gates on the
// udhaar feature + the 035 business-type gate, and the sidebar
// entries render retail-only.
export default async function RetailCustomerLedgerPage() {
  await requireAdminSession();
  return <CustomerLedgerApp />;
}
