import { Suspense } from "react";
import { requireRestaurantSuitePage } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import ExpensesApp from "./ExpensesApp";
import FinanceOnlyNotice from "../components/FinanceOnlyNotice";

export const dynamic = "force-dynamic";

// Expenses (Train 36B) — the money-out book. Owner + accountant
// ONLY (Oct-22 finance privacy lockdown): the page refuses every
// other role server-side, and the data routes enforce the same
// ACCOUNTING_BOOKS_ROLES gate (lib/finance-roles.ts is the one
// source; the writes narrow further where they always did).
export default async function ExpensesPage() {
  const session = await requireRestaurantSuitePage();
  const role = await sessionRole(session);
  if (!role || !ACCOUNTING_BOOKS_ROLES.includes(role)) {
    return <FinanceOnlyNotice area="Expenses" />;
  }
  return (
    <Suspense fallback={null}>
      <ExpensesApp />
    </Suspense>
  );
}
