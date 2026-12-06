import { requireAdminSession } from "@/lib/guard";
import ExpensesApp from "./ExpensesApp";

export const dynamic = "force-dynamic";

// Retail Expenses (Xona full-parity, Nov 2026) — the shop's
// manual expenses with the 8 date-filter presets. Retail tenants
// only: the API gates on retail_counter + owner/supervisor, and
// /retail/expenses is on the retail nav allowlist.
export default async function RetailExpensesPage() {
  await requireAdminSession();
  return <ExpensesApp />;
}
