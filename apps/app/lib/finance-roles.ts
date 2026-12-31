// Finance permission matrix — the ONE source every finance gate
// reads (Accounting Dashboard build, Oct 2026).
//
// The owner asked for a separate ACCOUNTANT role that can run the
// restaurant's whole accounting — the books and the staff salaries —
// and nothing operational. Before this module each API route carried
// its own inline role list, so widening "owner-only" to
// "owner + accountant" route-by-route would have drifted. Every
// finance route below now imports its list from here, the sidebar
// (AppShell) reads the same lists for nav visibility, and
// lib/finance-roles.test.ts pins the matrix.
//
// The matrix (all lists are ADDITIONALLY PIN-gated at the routes —
// requireRole(..., { pin: true }) — exactly as before; the accountant
// unlocks with their OWN login + PIN, never the owner's):
//
//   ACCOUNTING_DASHBOARD_ROLES  /owner-dashboard (the Finance Suite
//                               extended into the Accounting
//                               Dashboard: P&L, balances, salaries)
//   ACCOUNTING_BOOKS_ROLES      /api/accounting/* (journal, expenses,
//                               categories, periods, P&L, post-day)
//                               + the /api/expenses reads (overview,
//                               templates) — the money book.
//   PAYROLL_ROLES               /api/payroll/{employees, sheets,
//                               advances, adjustments, commission,
//                               overview} — salary fields & sheets
//   OWNER_ONLY_ROLES            payroll attendance admin + leave
//                               decisions: HR operations, NOT
//                               accounting. The Oct-12 salary lock is
//                               preserved by construction: supervisor
//                               ("manager") is in NO payroll list, so
//                               salaries stay invisible to them; the
//                               manager's attendance-correction rights
//                               (a sibling build) live on attendance
//                               endpoints, never on salary data.
//
// FINANCE PRIVACY LOCKDOWN (owner order, Oct 22 2026): the money
// book — expenses, accounting, profit/loss, payroll figures — is
// owner + accountant ONLY. The supervisor and every other role get
// NOTHING of it: not the screens, not the data behind them. Until
// this order the books list still carried the supervisor (the
// Train-8 "pre-existing gate", deliberately left unnarrowed by
// Train 36B — audit item M-3: a supervisor could still POST an
// expense through the legacy /api/accounting/expenses route). The
// owner has now closed that himself: supervisor is out of every
// finance list below, which shuts the legacy route, the expense
// reads and the nav entries in one move, because they all read
// these constants. A staff member's OWN salary data is not part of
// this lockdown — it flows through the self-scoped "mine" routes
// and canViewSalarySlip below, never through these lists.
//
// Deliberately NOT here: PIN-approval roles for till actions (voids,
// refunds, discount approvals — lib/approver.ts verifySupervisorPassword) stay
// owner + supervisor. An accountant is not a till approver, and a
// supervisor's approval password does not become an accounting login.

import { isRetailFamilyBusinessType } from "@/lib/business-type";

/** Accounting Dashboard (/owner-dashboard): owner + accountant. */
export const ACCOUNTING_DASHBOARD_ROLES: readonly string[] = [
  "owner",
  "accountant",
];

/** Books & journal (/api/accounting/*) + expense reads: owner +
 *  accountant ONLY (Oct-22 lockdown — the supervisor's Train-8
 *  place in this list is revoked; see the header note). */
export const ACCOUNTING_BOOKS_ROLES: readonly string[] = [
  "owner",
  "accountant",
];

/** Payroll money surface (salary fields, sheets, advances,
 *  adjustments, commission, overview): owner + accountant. */
export const PAYROLL_ROLES: readonly string[] = ["owner", "accountant"];

/** HR operations inside payroll (attendance admin): owner only —
 *  unchanged. Leave DECISIONS used to sit here too; they moved to
 *  LEAVE_DECIDE_ROLES below (owner order, Oct 25 2026) — deciding
 *  a leave is an HR act, not a money act: the decide/list routes
 *  carry no salary figure at all, only names, dates and reasons,
 *  so the supervisor (who already manages attendance in Staff)
 *  may decide one. He stays out of every money list above. */
export const OWNER_ONLY_ROLES: readonly string[] = ["owner"];

/** Leave requests — who may see the queue and approve / reject
 *  (owner order, Oct 25 2026, "Dono banao"): owner + supervisor.
 *  The supervisor's place here is deliberately narrow: the leave
 *  list and decide routes return ONLY leave rows (name, dates,
 *  reason, status, decider) — no salary, no advance, no sheet
 *  figure ever flows through them — and the /payroll page itself
 *  stays PAYROLL_ROLES, so the supervisor still never sees the
 *  money tabs. His own request is refused by the route itself
 *  (isSelfDecision in lib/staff-requests.ts), never by this list. */
export const LEAVE_DECIDE_ROLES: readonly string[] = [
  "owner",
  "supervisor",
];

/** May this session view the salary slip of the employee `targetUserId`?
 *  The finance pair (PAYROLL_ROLES) may view anyone's; EVERY staff
 *  member may additionally view their OWN slip — and only their own
 *  (owner order, Oct 22 2026: a staff member sees his own salary,
 *  deductions and their reasons, nobody else's). Pure, so the slip
 *  route's rule is unit-pinned in lib/finance-roles.test.ts. The
 *  PIN requirement the finance pair additionally carries lives at
 *  the route, not here — a member reading his own slip follows the
 *  self-service "mine" pattern (plain session), like his advances. */
export function canViewSalarySlip(
  role: string | null | undefined,
  sessionUserId: string,
  targetUserId: string,
  businessType?: string | null,
): boolean {
  if (sessionUserId && targetUserId && sessionUserId === targetUserId) {
    return true;
  }
  return (
    typeof role === "string" &&
    payrollRolesForBusinessType(businessType).includes(role)
  );
}

/** Retail-family payroll access (owner order, Dec 5, 2026): at
 *  retail shops the manager (supervisor — there is no separate
 *  "manager" role) has COMPLETE payroll + salary + staff access:
 *  every Payroll & HR tab, salary edits, payroll runs, advances,
 *  adjustments, staff add/delete. Restaurant tenants keep the
 *  Oct-22 lockdown EXACTLY — the base lists above never change;
 *  only a retail-family tenant's resolved list gains the
 *  supervisor. Pure, so the matrix is unit-pinned in
 *  lib/finance-roles.test.ts; the routes resolve the tenant's
 *  business type through lib/payroll-gate.ts. */
export function payrollRolesForBusinessType(
  businessType: string | null | undefined,
): readonly string[] {
  return isRetailFamilyBusinessType(businessType)
    ? [...PAYROLL_ROLES, "supervisor"]
    : PAYROLL_ROLES;
}

/** The OWNER_ONLY payroll-admin surface (attendance admin, month
 *  register, leave creation) resolved the same way: retail-family
 *  tenants add the supervisor (complete access, Dec 5, 2026);
 *  restaurant tenants stay owner-only. */
export function payrollAdminRolesForBusinessType(
  businessType: string | null | undefined,
): readonly string[] {
  return isRetailFamilyBusinessType(businessType)
    ? [...OWNER_ONLY_ROLES, "supervisor"]
    : OWNER_ONLY_ROLES;
}
