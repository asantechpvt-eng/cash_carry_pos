import { requireAdminSession } from "@/lib/guard";
import CreditApp from "./CreditApp";

export const dynamic = "force-dynamic";

// Credit Ledger (039, Retail POS C2) — per-customer outstanding,
// credit limits, FIFO aging, payments and printable statements.
// Retail tenants only: the APIs gate on the udhaar feature + the
// 035 business-type gate, and the sidebar entry renders retail-only.
export default async function RetailCreditPage() {
  await requireAdminSession();
  return <CreditApp />;
}
