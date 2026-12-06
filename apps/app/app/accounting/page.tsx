import { requireRestaurantSuitePage } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import AccountingApp from "./AccountingApp";
import FinanceOnlyNotice from "../components/FinanceOnlyNotice";

export const dynamic = "force-dynamic";

// Accounting books — chart of accounts, journal, P&L, Post Day,
// period close. Owner + accountant ONLY (Oct-22 finance privacy
// lockdown): the page refuses every other role server-side, and
// every /api/accounting/* route enforces the same
// ACCOUNTING_BOOKS_ROLES gate with PIN on top.
export default async function AccountingPage() {
  const session = await requireRestaurantSuitePage();
  const role = await sessionRole(session);
  if (!role || !ACCOUNTING_BOOKS_ROLES.includes(role)) {
    return <FinanceOnlyNotice area="Accounting" />;
  }
  return <AccountingApp />;
}
