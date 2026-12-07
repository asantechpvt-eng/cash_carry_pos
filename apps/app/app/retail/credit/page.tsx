import { requireAdminSession } from "@/lib/guard";
import CreditApp from "./CreditApp";

export const dynamic = "force-dynamic";

// Credit Ledger (039, Retail POS C2) — per-customer outstanding,
// credit limits, FIFO aging, payments and printable statements.
// Retail tenants only: the APIs gate on the udhaar feature + the
// 035 business-type gate, and the sidebar entry renders retail-only.
export default async function RetailCreditPage({
  searchParams,
}: {
  // (Dec 7, owner order) ?customer=<id> deep link — the Customer
  // Ledger's per-row Report shortcut opens that customer's own
  // report here, focused on them.
  searchParams: Promise<{ customer?: string }>;
}) {
  await requireAdminSession();
  const { customer } = await searchParams;
  return <CreditApp initialCustomerId={customer ?? null} />;
}
