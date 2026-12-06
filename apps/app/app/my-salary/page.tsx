import { requireAdminSession } from "@/lib/guard";
import MySalaryApp from "./MySalaryApp";

export const dynamic = "force-dynamic";

// My Salary (owner order, Oct 25 2026): every staff member's own
// salary record, reachable from their own sidebar in every role.
// The page gate is the standard signed-in + PIN-verified session;
// the figures themselves come only from the self-scoped
// /api/payroll/money/mine (and the self-only slip route), so a
// member can only ever see their own record here — the finance
// privacy rule is enforced by the APIs, not by this page hiding.
export default async function MySalaryPage() {
  await requireAdminSession();
  return <MySalaryApp />;
}
