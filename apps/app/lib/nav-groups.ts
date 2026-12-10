/**
 * Sidebar nav groups (owner order, 25 Oct 2026: "left sidebar panel
 * ko b grouped mn pyara sa kr k organized krna h professional way
 * m"). Presentation ONLY — grouping never changes what renders:
 * role gates, feature gates, business-type gates and the allowlists
 * all run before this, in AppShell's navVisible. A group with no
 * visible entries renders nothing, so a role that sees only two
 * entries never sees an empty header.
 *
 * Within a group, entries keep their existing NAV order — no
 * reordering, no surprises. Group headers are plain text labels,
 * never links or buttons.
 *
 * "/my-salary" and "/my-attendance" are pre-registered here (Staff
 * group) even though their branches have not merged yet: when they
 * land, they render in the Staff group right after Staff Self
 * Orders, with no further change to this file.
 */
export type NavGroupId =
  | "general"
  | "sales"
  | "operations"
  | "inventory"
  | "staff"
  | "finance"
  | "setup";

export const NAV_GROUPS: readonly { id: NavGroupId; label: string }[] = [
  { id: "general", label: "General" },
  { id: "sales", label: "Sales" },
  { id: "operations", label: "Operations" },
  { id: "inventory", label: "Inventory" },
  { id: "staff", label: "Staff" },
  { id: "finance", label: "Finance" },
  { id: "setup", label: "Setup" },
];

const NAV_GROUP_IDS = new Set<string>(NAV_GROUPS.map((g) => g.id));

export const NAV_GROUP_BY_HREF: Readonly<Record<string, NavGroupId>> = {
  "/": "general",
  "/assistant": "general",
  "/retail/dashboard": "general",
  "/till": "sales",
  "/orders": "sales",
  "/reservations": "sales",
  "/reports": "sales",
  "/customers": "sales",
  "/loyalty": "sales",
  "/promotions": "sales",
  "/retail/counter": "sales",
  "/retail/day-close": "sales",
  "/retail/owner-day-close": "sales",
  // (DoE Train B) Reports hub + Schemes sit with the other sales
  // views, next to the restaurant Reports tab.
  "/retail/reports": "sales",
  "/retail/schemes": "sales",
  // Credit (khata) page: no sidebar entry of its own (owner
  // Dec 9, 2026 — Customer Ledger was listed twice); it groups
  // with Finance when it surfaces through Find.
  "/retail/credit": "finance",
  // Udhaar Reminders (owner Dec 8, 2026) sits with the khata views.
  "/retail/credit/reminders": "sales",
  "/retail/expenses": "sales",
  "/retail/sales": "sales",
  "/retail/top-selling": "sales",
  "/retail/customers": "sales",
  "/kds": "operations",
  "/waiter": "operations",
  "/rider": "operations",
  "/delivery": "operations",
  "/feedback": "operations",
  "/menu": "operations",
  "/inventory": "inventory",
  "/warehouse": "inventory",
  "/demands": "inventory",
  "/my-section": "inventory",
  "/retail/products": "inventory",
  // (155) Departments organise the catalog — inventory group.
  "/retail/departments": "inventory",
  "/retail/categories": "inventory",
  "/retail/prices": "inventory",
  "/retail/stock": "inventory",
  "/retail/purchases": "inventory",
  "/retail/purchase-returns": "inventory",
  "/retail/suppliers": "inventory",
  "/retail/transfers": "inventory",
  "/self-orders": "staff",
  "/payroll": "staff",
  "/staff": "staff",
  // (166, Phase 3 People/Shop) — the shift roster and karigar
  // performance are staff views, next to Staff and Payroll.
  "/staff/roster": "staff",
  "/bakery/performance": "staff",
  // Pre-registered for the incoming sibling branches (my-salary-tab,
  // my-attendance-tab): Staff group, after Staff Self Orders.
  "/my-salary": "staff",
  "/my-attendance": "staff",
  "/owner-dashboard": "finance",
  "/accounting": "finance",
  "/expenses": "finance",
  "/retail/manual-profits": "finance",
  // Account Transactions / Heads sit in Finance with Manual
  // Profits (owner Dec 9, 2026 — no separate Accounts group at
  // the end; it looked like a new separate feature).
  "/retail/accounts/transactions": "finance",
  "/retail/accounts/heads": "finance",
  // The two ledgers sit together in Finance (owner Dec 9, 2026:
  // Customer Ledger once, beside Supplier Ledger — they used to
  // fall back to General at the top, away from the money views).
  "/retail/ledgers/customers": "finance",
  "/retail/ledgers/suppliers": "finance",
  "/retail/h-office": "finance",
  "/settings": "setup",
  "/retail/settings": "setup",
  // (157) Branches are chain setup, next to Retail Settings.
  "/retail/branches": "setup",
  // Stock sub-views (7 Dec 2026, inner-tab search): plain
  // routes under /retail/stock — inventory group, like Stock.
  "/retail/stock/movement": "inventory",
  "/retail/stock/labels": "inventory",
  "/retail/stock/label-templates": "inventory",
  "/retail/stock/opening": "inventory",
  "/retail/stock/receive": "inventory",
  "/retail/stock/markdown": "inventory",
  "/retail/stock/matrix": "inventory",
  "/retail/stock/assembly": "inventory",
  "/retail/stock/posting": "inventory",
  "/retail/stock/purchase-counter": "inventory",
  "/retail/stock/recall": "inventory",
  "/retail/stock/rate-compare": "inventory",
};

/** Group an already-visible nav list (NAV order preserved inside
 * each group). Unmapped hrefs fall back to General — an entry is
 * never dropped by grouping. Empty groups are omitted. Inner
 * entries carry a query string (?tab= / ?report= / ?section=) —
 * the group lookup strips it, so a report hit groups with
 * Reports and a payroll tab with Payroll & HR. */
export function groupNavItems<T extends { href: string }>(
  items: readonly T[],
): { id: NavGroupId; label: string; items: T[] }[] {
  const byGroup = new Map<NavGroupId, T[]>();
  for (const item of items) {
    const path = item.href.split("?")[0];
    const group = NAV_GROUP_BY_HREF[path] ?? "general";
    const list = byGroup.get(group);
    if (list) list.push(item);
    else byGroup.set(group, [item]);
  }
  const out: { id: NavGroupId; label: string; items: T[] }[] = [];
  for (const g of NAV_GROUPS) {
    const list = byGroup.get(g.id);
    if (list && list.length > 0) out.push({ id: g.id, label: g.label, items: list });
  }
  return out;
}

/** Every registered group id is one of the declared groups (guard
 * against a typo in the map above). */
export function navGroupsAreValid(): boolean {
  return Object.values(NAV_GROUP_BY_HREF).every((g) => NAV_GROUP_IDS.has(g));
}
