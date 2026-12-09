import { requireAdminSession } from "@/lib/guard";
import AccountsApp from "../AccountsApp";

export const dynamic = "force-dynamic";

// Retail Accounts (owner Dec 9, 2026 — Nimbus-style Accounts menu).
export default async function AccountsPage() {
  await requireAdminSession();
  return <AccountsApp tab="supplier-payment" />;
}
