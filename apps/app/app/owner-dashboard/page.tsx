import { requireRestaurantSuitePage } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { ACCOUNTING_DASHBOARD_ROLES } from "@/lib/finance-roles";
import OwnerDashboardApp from "./OwnerDashboardApp";
import FinanceOnlyNotice from "../components/FinanceOnlyNotice";

export const dynamic = "force-dynamic";

// Owner Dashboard — the owner's cross-branch P&L view. Owner +
// accountant ONLY (the finance gate lists live in
// lib/finance-roles.ts): the page refuses every other role
// server-side, and /api/owner-dashboard enforces the same
// ACCOUNTING_DASHBOARD_ROLES gate with PIN on top.
export default async function OwnerDashboardPage() {
  const session = await requireRestaurantSuitePage();
  const role = await sessionRole(session);
  if (!role || !ACCOUNTING_DASHBOARD_ROLES.includes(role)) {
    return <FinanceOnlyNotice area="The Accounting Dashboard" />;
  }
  return <OwnerDashboardApp />;
}
