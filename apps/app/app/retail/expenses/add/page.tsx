import { requireAdminSession } from "@/lib/guard";
import AddExpenseApp from "./AddExpenseApp";

export const dynamic = "force-dynamic";

// Add Expense (Xona full-parity, Nov 2026) — the 3-field form:
// name, amount, date. Retail tenants only: the API gates on
// retail_counter + owner/supervisor, and /retail/expenses/add is
// on the retail nav allowlist.
export default async function RetailAddExpensePage() {
  await requireAdminSession();
  return <AddExpenseApp />;
}
