import { isRetailFamilyBusinessType } from "./business-type.ts";

// Staff roles for PLATFORM staff management — the established
// per-tenant role names (roles rows are per-tenant; the platform
// find-or-creates the row inside the tenant it is acting on).
//
// "owner" and "supervisor" are the PIN-approval roles (lib/pin.ts);
// "kitchen" is the KDS role created by convention when the test staff
// were provisioned (KDS endpoints are session-gated, the role name is
// what RBAC surfaces). "accountant" (Accounting Dashboard build) runs
// the finance surface only — the gate lists live in
// lib/finance-roles.ts — and is NOT a PIN-approval role. "purchaser"
// (071, Desi section demands) is the market buyer: he works the
// Demands screen (purchase list + receive) and nothing else — the
// demand gate lists live in lib/section-inventory.ts.
// "section_staff" (076, owner's order Oct 21 2026) is ONE login per
// kitchen section: the role is bound to a MANDATORY inventory
// section at creation (POST /api/staff refuses it without one), and
// that binding is what scopes him — he lands on My Section, sees
// only his section, and his demands are forced to his section
// server-side. He decides and receives nothing: the demand
// decide/receive lists do NOT include him. Keep this list in step
// with the role names the tenant-side gates (lib/api.ts
// requireRole) recognise.

export const STAFF_ROLES = [
  "owner",
  "supervisor",
  "cashier",
  "kitchen",
  "waiter",
  "rider",
  "purchaser",
  "section_staff",
  "accountant",
  "karigar",
  // Phase 4 (168): the retail-family floor roles — a salesman sells
  // at the counter, a stock keeper keeps the stock. They are
  // selectable when creating staff for a retail / bakery /
  // department-store tenant; restaurant tenants are unaffected
  // (their role pickers list the same roles, and the role-landing
  // map sends these two nowhere in a restaurant).
  "salesman",
  "stock_keeper",
  // Owner Dec 15: Cash & Carry counters are the cashiers — retail
  // tenants get "counter" instead of "cashier" (filtered below).
  "counter",
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  owner: "Owner",
  supervisor: "Supervisor",
  cashier: "Cashier",
  kitchen: "Kitchen",
  waiter: "Waiter",
  rider: "Rider",
  purchaser: "Purchaser",
  section_staff: "Section Staff",
  accountant: "Accountant",
  karigar: "Karigar",
  salesman: "Salesman",
  stock_keeper: "Stock Keeper",
  counter: "Counter",
};

export function isStaffRole(value: unknown): value is StaffRole {
  return (
    typeof value === "string" &&
    (STAFF_ROLES as readonly string[]).includes(value)
  );
}

/** The two roles that exist ONLY on the restaurant floor: the KDS
 *  board ("kitchen") and waiter table service ("waiter"). Neither
 *  surface exists in the retail engine, so a retail-family tenant
 *  (retail / bakery / department_store) must never be offered them
 *  — owner standing rule, Dec 5 2026: no KKR restaurant mention or
 *  mixing anywhere in the Cash & Carry POS. Restaurant and desi
 *  tenants are unchanged. */
export const RESTAURANT_ONLY_STAFF_ROLES = ["kitchen", "waiter"] as const;

/** The staff roles a tenant of this business type may be given:
 *  the full canonical list, minus the restaurant-floor roles for
 *  retail-family tenants. Accepts the RAW businessType value;
 *  anything unrecognised keeps the full list (fail toward the
 *  restaurant default, like the copy modules). */
export function staffRolesForBusinessType(
  businessType: unknown,
): readonly StaffRole[] {
  if (!isRetailFamilyBusinessType(businessType))
    return STAFF_ROLES.filter((r) => r !== "counter");
  return STAFF_ROLES.filter(
    (r) =>
      r !== "cashier" &&
      !(RESTAURANT_ONLY_STAFF_ROLES as readonly string[]).includes(r),
  );
}

/**
 * Fail-closed sidebar scoping for LIMITED roles (071). The shell's
 * ordinary discipline (AppShell NAV_ROLES) is a denylist of gated
 * entries: fine for roles that work across the suite, wrong for a
 * role whose whole job is one screen — every module added later
 * would appear in his sidebar by default. So a role listed here
 * renders ONLY its allowlist (the mirror of the retail business-type
 * allowlist in lib/business-type.ts, which AppShell's navVisible
 * also consults): any href not listed — present or future — stays
 * hidden. Roles NOT listed here are unscoping (navAllowedForRole
 * returns true) and keep the ordinary gates.
 *
 * The purchaser's list: Home ("/" lands him on /demands via
 * lib/role-landing.ts), the Demands screen itself, the Warehouse
 * (Train 36A — the store room is his floor: direct purchases,
 * wastage, counts, suppliers; his landing stays /demands, the
 * purchase list is still his primary queue), My Section (only
 * ever rendered when he is also assigned a section — the shell's
 * section gate still applies on top), and "/account" (the shell
 * footer renders "Account & PIN" outside the NAV list for every
 * role; it is account plumbing, not a suite module, exactly as in
 * the retail allowlist).
 */
export const ROLE_NAV_ALLOWLISTS: Readonly<
  Partial<Record<StaffRole, readonly string[]>>
> = {
  purchaser: ["/", "/demands", "/warehouse", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"],
  // The section_staff member's whole world is his section (076):
  // Home (which lands him on /my-section via lib/role-landing.ts),
  // My Section itself, and the account plumbing. NOT /demands —
  // that is the managers'/purchaser's book; his demands live
  // inside My Section.
  section_staff: ["/", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"],
  // The waiter's floor (audit fix, Oct 2026 — M-4): Home ("/" lands
  // him on /waiter via lib/role-landing.ts), the Waiter surface
  // itself, Staff Self Orders (every staff member's own self orders
  // + period totals live there — his working entry, not the
  // cashier's confirm queue alone), My Section (rendered only when
  // he is also assigned a section — the shell's section gate still
  // applies on top, exactly as for the purchaser), and the account
  // plumbing. The till, orders board, customers, menu, reservations
  // and the rest of the suite are no longer offered to a role that
  // cannot use them; server gates are unchanged.
  // My Salary + My Attendance + My Requests (owner order, Oct 25
  // 2026) are on every limited role's list below: a staff member's
  // own salary, attendance and leave/advance records belong in
  // their own sidebar, in every role. The accountant's list
  // deliberately does NOT carry the salary/attendance tabs — his
  // tabs stay Payroll & HR (the NAV_ROLES gates agree), so his own
  // figures never sit beside the books.
  waiter: ["/", "/waiter", "/self-orders", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"],
  // The kitchen's whole world is the board (audit fix, Oct 2026 —
  // M-4): Home ("/" lands him on /kds), the KDS itself, My Section
  // when he is also a section's man (section gate on top, as
  // above), and the account plumbing. A kitchen login is no longer
  // offered a till.
  kitchen: ["/", "/kds", "/my-section", "/my-salary", "/my-attendance", "/my-requests", "/account"],
  // The rider's whole world is his deliveries (audit fix, Oct 2026
  // — Full Audit v2 HIGH-4): Home ("/" lands him on /rider via
  // lib/role-landing.ts), the Rider board itself, and the account
  // plumbing. He is no longer offered the till, KDS, waiter tables,
  // orders board, customers or menu — none of which are his
  // surfaces (their POSTs already refused him; the till orders
  // list GET now refuses him too — HIGH-2). Staff Self Orders is
  // deliberately NOT listed: his own self orders stay reachable by
  // URL/API like the kitchen's, but the sidebar offers only his
  // delivery work.
  rider: ["/", "/rider", "/my-salary", "/my-attendance", "/my-requests", "/account"],
  // The accountant's world is the books (audit fix, Oct 2026 —
  // Full Audit v2 #16, same family): Home ("/" lands him on
  // /owner-dashboard), the Accounting Dashboard, the Accounting
  // books, Expenses, Payroll & HR, and Demands — the last because
  // demand adjust/decide is his by design (078; NAV_ROLES agrees).
  // The till, KDS, waiter tables, rider board, orders, customers,
  // menu, settings and staff screens are no longer offered to a
  // role the product defines as "accounting and payroll only"
  // (their POST APIs already refused him), plus the account
  // plumbing. My Requests IS listed: the accountant is staff too
  // and files his own leave/advance here (staff-parity, Oct 25
  // 2026) — his DECIDE queues stay in Staff (leave) and Payroll
  // & HR (advance); this tab is only ever his own requests.
  accountant: [
    "/",
    "/owner-dashboard",
    "/accounting",
    "/expenses",
    "/payroll",
    "/demands",
    "/my-requests",
    "/account",
  ],
  // The karigar's whole world is the karkhana (148/149, Phase B/D4):
  // Home (which lands him on /bakery/production via
  // lib/role-landing.ts), the Production board itself, the Recipes
  // he works from, and the account plumbing. No counter, no finance,
  // no price change — the production APIs refuse him everywhere else
  // too (his own orders only). (D4.5) The Karkhana dashboard is his
  // section landing and Raw Materials his stock view — same
  // boundary, nothing wider.
  karigar: [
    "/",
    "/bakery/karkhana",
    "/bakery/raw-materials",
    "/bakery/production",
    "/bakery/recipes",
    "/my-salary",
    "/my-attendance",
    "/my-requests",
    "/account",
  ],
};

/** May this href render in the sidebar for this role? Pure — the
 *  shell's navVisible calls exactly this, like navHiddenByBusinessType. */
export function navAllowedForRole(
  role: string | null | undefined,
  href: string,
): boolean {
  if (typeof role !== "string") return true;
  const list = ROLE_NAV_ALLOWLISTS[role.toLowerCase() as StaffRole];
  if (!list) return true;
  return list.includes(href);
}
