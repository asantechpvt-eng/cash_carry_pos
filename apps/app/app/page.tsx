import Link from "next/link";
import { redirect } from "next/navigation";
import { withTenant } from "@asantech/db";
import { readSession } from "@/lib/auth";
import { fetchLowStock } from "@/lib/inventory";
import { getTenantFeatures, getTenantBusinessType } from "@/lib/features";
import { normalizeHomeWidgets } from "@/lib/home-widgets";
import { roleLandingPath } from "@/lib/role-landing";
import { getSetupState, shouldShowWizard } from "@/lib/onboarding";
import {
  isRetailFamilyBusinessType,
  navHiddenByBusinessType,
} from "@/lib/business-type";
import {
  ACCOUNTING_BOOKS_ROLES,
  ACCOUNTING_DASHBOARD_ROLES,
  PAYROLL_ROLES,
} from "@/lib/finance-roles";
import OnboardingWizard from "./components/OnboardingWizard";
import type { FeatureKey } from "@/lib/feature-keys";
import type { ComponentType, SVGProps } from "react";
import HomeDashboard from "./components/HomeDashboard";
import {
  IconAccounting,
  IconCustomers,
  IconInventory,
  IconKds,
  IconLoyalty,
  IconMenu,
  IconOrders,
  IconOwner,
  IconPayroll,
  IconProducts,
  IconReports,
  IconReservations,
  IconRider,
  IconSettings,
  IconTill,
  IconWaiter,
  IconInbox,
} from "./components/icons";

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

export const dynamic = "force-dynamic";

// App home — proves the full auth + RLS path: the tenant name and branch
// list below are read through withTenant(...), i.e. as the pos_app role
// with app.tenant_id set, so Row Level Security does the filtering. The
// branches query deliberately has NO tenant filter of its own.
export default async function HomePage() {
  const session = await readSession();
  if (!session) redirect("/login");
  if (!session.pinVerified) redirect("/pin");

  const { tenantName, branches, lowStockCount, features, showWizard, role, homeWidgets, businessType, isServerAccount } =
    await withTenant(session.tenantId, async (client) => {
      const state = await getSetupState(client, session.tenantId);
      // Display Customize (schema 029): the tenant's Home widget
      // visibility map, normalized server-side — NULL/missing row =
      // the standard dashboard (every block on).
      const widgetsRow = await client.query<{ home_widgets: unknown }>(
        "SELECT home_widgets FROM tenant_settings WHERE tenant_id = $1",
        [session.tenantId],
      );
      const homeWidgets = normalizeHomeWidgets(widgetsRow.rows[0]?.home_widgets);
      const roleRow = await client.query<{ role_name: string | null; is_server_account: boolean }>(
        `SELECT lower(r.name) AS role_name, u.is_server_account
           FROM users u LEFT JOIN roles r ON r.id = u.role_id
          WHERE u.id = $1`,
        [session.userId],
      );
      const role = roleRow.rows[0]?.role_name ?? session.role ?? null;
      const isServerAccount = roleRow.rows[0]?.is_server_account === true;
      // Phase 7 (M10): low-stock badge on the Inventory card below —
      // count of tracked ingredients at/below reorder level, all branches.
      const low = await fetchLowStock(client, null);
      // Platform feature control (013): disabled modules leave the
      // home grid entirely (server-rendered — no flash, no dead cards).
      const features = await getTenantFeatures(client, session.tenantId);
      const businessType = await getTenantBusinessType(client, session.tenantId);
      return {
        tenantName: state.tenantName || "(unknown tenant)",
        branches: state.branches,
        lowStockCount: low.length,
        features,
        businessType,
        role,
        homeWidgets,
        // First-run wizard (021): the single rule from lib/onboarding —
        // owner + empty menu + setup not finished/skipped. Tenants with
        // a menu never see it; it never blocks the page either way.
        // Retail-family tenants are excluded outright: the wizard
        // is the restaurant menu-setup flow, and a retail-family
        // tenant's menu is permanently empty (its catalog is
        // products), so without this gate every retail owner would
        // meet a restaurant wizard here.
        showWizard:
          !isRetailFamilyBusinessType(businessType) &&
          shouldShowWizard(
            roleRow.rows[0]?.role_name ?? session.role ?? null,
            state,
          ),
        isServerAccount,
      };
    });

  // Server account (migration 268): its ONLY screen is the Server
  // page — Home is never rendered for it, whatever its role row
  // says. Every entry path resolves "/" through this page, so this
  // one redirect is the whole landing mechanism (same pattern as
  // the staff role landing below).
  if (isServerAccount) redirect("/server");

  // Staff PWA role landing: staff roles never settle on Home — each
  // is sent straight to the screen it works on (cashier → till,
  // waiter → tables, kitchen → KDS, rider → deliveries), falling
  // back here only when that module is switched off for the tenant.
  // Retail tenants land inside the retail suite instead (cashier →
  // retail counter): businessType is threaded through so a retail
  // cashier never lands on the restaurant till (lib/role-landing.ts).
  // Owner/supervisor stay: Home is their supervision dashboard.
  // Because every entry path (login → PIN, the installed PWA's
  // start_url, bookmarks) resolves "/" through this page, this one
  // redirect is the whole mechanism (lib/role-landing.ts).
  const landing = roleLandingPath(role, features, businessType);
  if (landing !== "/") redirect(landing);

  // Module cards behind a platform feature switch (013). Core cards
  // (/till, /orders, /menu, /settings) have no key and always render.
  const MODULE_FEATURES: Record<string, FeatureKey> = {
    "/kds": "kds",
    "/waiter": "waiter",
    "/rider": "rider",
    "/reports": "reports",
    "/customers": "customers",
    "/accounting": "accounting",
    "/inventory": "inventory",
    "/payroll": "payroll",
    "/loyalty": "loyalty",
    "/reservations": "reservations",
    // Retail Catalog (C1): getTenantFeatures already forces this key
    // OFF for restaurant tenants (035 gate), so the card below can
    // only ever render for a retail tenant with the module enabled.
    "/retail/products": "retail_catalog",
    // Retail Owner Dashboard (C3): same business-type forcing as the
    // catalog key above — retail_counter is forced OFF for restaurant
    // tenants by getTenantFeatures, so this card is retail-only too.
    "/retail/dashboard": "retail_counter",
    "/retail/prices": "retail_catalog",
  };

  const modules: {
    href: string;
    title: string;
    desc: string;
    icon: IconType;
    tile: string;
    badge?: number;
  }[] = [
    { href: "/till", title: "POS Till", desc: "Open a session, sell, hold orders, take payments, print receipts", icon: IconTill, tile: "bg-emerald-500/12 text-emerald-300" },
    // Owner-only cross-branch P&L — the grid filter below hides this
    // card for every other role, mirroring the nav + API gates.
    { href: "/owner-dashboard", title: "Accounting Dashboard", desc: "All branches together — net sales, stock cost, expenses, staff salaries and estimated profit", icon: IconOwner, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/kds", title: "Kitchen (KDS)", desc: "Live tickets per station — acknowledge, prepare, ready", icon: IconKds, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/waiter", title: "Waiter — Tables", desc: "Table orders from a tablet — rounds to the kitchen, bill requests", icon: IconWaiter, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/rider", title: "Rider — My Deliveries", desc: "Your deliveries only — COD amounts, pickup, delivered", icon: IconRider, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/orders", title: "Orders", desc: "Live board with kitchen state, riders, history + CSV export", icon: IconOrders, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/reservations", title: "Reservations", desc: "The booking book — phone and walk-in reservations, seat parties straight into table service", icon: IconReservations, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/reports", title: "Reports", desc: "Z-report, daily sales, payment modes, items, cashiers", icon: IconReports, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/customers", title: "Customers", desc: "One customer database — phone search that works at the till too", icon: IconCustomers, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/accounting", title: "Accounting", desc: "Day postings, P&L, expenses, journal, credit and month close — FBR register in Reports", icon: IconAccounting, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/inventory", title: "Inventory", desc: "Recipes deduct stock on every sale — coverage, counts, food cost", icon: IconInventory, tile: "bg-emerald-500/12 text-emerald-300", badge: lowStockCount },
    { href: "/payroll", title: "Payroll & HR", desc: "Employees, attendance, leaves, advances & fines, salary sheets that post to the books", icon: IconPayroll, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/loyalty", title: "Loyalty & Coupons", desc: "Points customers earn and redeem at the till, coupon codes with hard limits", icon: IconLoyalty, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/menu", title: "Menu", desc: "Categories, items, deals, discounts and CSV import", icon: IconMenu, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/retail/dashboard", title: "Retail Dashboard", desc: "Today across every branch — sales, estimated gross profit, stock value and credit outstanding", icon: IconOwner, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/retail/products", title: "Products", desc: "Retail catalog — prices, barcodes, pack sizes and bulk import", icon: IconProducts, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/retail/prices", title: "Price Control", desc: "Bulk price updates for the whole catalog — prices apply to all branches immediately", icon: IconProducts, tile: "bg-emerald-500/12 text-emerald-300" },
    { href: "/settings", title: "Settings", desc: "Taxes, payments, service charges, receipt, tables", icon: IconSettings, tile: "bg-emerald-500/12 text-emerald-300" },
  ];

  return (
    <main className="w-full">
      {/* greeting header */}
      <header className="panel-sheen relative overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-raised/60 via-panel/95 to-panel px-6 py-5 shadow-xl sm:px-7">
        <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-emerald-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 h-48 w-96 rounded-full bg-teal-500/[0.05] blur-3xl" />
        <p className="relative flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
          <span className="h-1.5 w-6 rounded-full bg-gradient-to-r from-emerald-400 to-teal-400" />
          {businessType === "bakery"
            ? "Bakery dashboard"
            : businessType === "department_store"
              ? "Department store dashboard"
              : businessType === "retail"
                ? "Retail dashboard"
                : "Restaurant dashboard"}
        </p>
        <h1 className="relative mt-1.5 text-[27px] font-bold leading-tight tracking-tight text-ink">
          {tenantName}
        </h1>
        <p className="relative mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
          You&rsquo;re signed in and your session is unlocked with PIN. Only
          this{" "}
          {businessType === "bakery"
            ? "bakery"
            : businessType === "department_store"
              ? "store"
              : businessType === "retail"
                ? "shop"
                : "restaurant"}
          &rsquo;s data is shown here.
        </p>
      </header>

      {/* first-run setup wizard — new owners with an empty menu only */}
      {showWizard && (
        <div id="onboarding" className="mt-5">
          <OnboardingWizard tenantName={tenantName} branches={branches} />
        </div>
      )}

      {/* operations dashboard — existing reports/KDS APIs only,
          role-aware exactly like the shell nav (fail closed) */}
      <div className="mt-5">
        <HomeDashboard role={role} features={features} lowStockCount={lowStockCount} widgets={homeWidgets} businessType={businessType} />
      </div>

      {/* module grid */}
      <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wider text-faint">
        Modules
      </h2>
      <nav className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {modules
          .filter((m) => {
            // Full separation (Oct 2026): the Home grid obeys the
            // same business-type allowlist as the sidebar — only the
            // tenant's own suite cards render. Without this, the
            // always-on restaurant cards (POS Till, Orders, Menu,
            // generic Settings…) sat on a retail Home even though
            // their nav entries and APIs were already closed to it.
            if (navHiddenByBusinessType(m.href, businessType)) {
              return false;
            }
            // Finance cards follow the finance gate lists in
            // lib/finance-roles.ts — the one source the nav entries
            // and the APIs read too (Oct-22 finance privacy
            // lockdown: owner + accountant everywhere; the
            // supervisor's old books place here is gone with the
            // constant's). Role comes from the DB row above.
            if (
              m.href === "/owner-dashboard" &&
              !ACCOUNTING_DASHBOARD_ROLES.includes(role ?? "")
            )
              return false;
            if (
              m.href === "/accounting" &&
              !ACCOUNTING_BOOKS_ROLES.includes(role ?? "")
            )
              return false;
            if (
              m.href === "/payroll" &&
              !PAYROLL_ROLES.includes(role ?? "")
            )
              return false;
            // Retail Dashboard / Price Control cards: same role gates
            // as their nav entries and APIs (owner/supervisor and
            // owner respectively), on top of the feature gate below —
            // which already confines them to retail tenants (035).
            if (
              m.href === "/retail/dashboard" &&
              role !== "owner" &&
              role !== "supervisor"
            )
              return false;
            if (m.href === "/retail/prices" && role !== "owner") return false;
            // Products card: till roles (counter/cashier/salesman)
            // work the counter, not the catalog — no card for them
            // on Home (they land on the till; this is the fallback).
            if (
              m.href === "/retail/products" &&
              (role === "counter" || role === "cashier" || role === "salesman")
            )
              return false;
            const key = MODULE_FEATURES[m.href];
            return !key || features[key];
          })
          .map((m) => {
          const I = m.icon;
          return (
            <Link
              key={m.href}
              href={m.href}
              className="panel-sheen group relative rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-5 shadow-xl transition-all duration-200 hover:-translate-y-0.5 brand-hover-border hover:shadow-emerald-500/10"
            >
              <div className="flex items-start justify-between">
                <span
                  className={`flex h-11 w-11 items-center justify-center rounded-xl shadow-inner ring-1 ring-inset ring-white/10 transition duration-200 group-hover:scale-105 ${m.tile}`}
                >
                  <I className="h-[22px] w-[22px]" />
                </span>
                {m.badge !== undefined && m.badge > 0 && (
                  <span className="rounded-full bg-red-500 px-2 py-0.5 text-xs font-bold text-white shadow-lg shadow-red-500/40">
                    {m.badge} low
                  </span>
                )}
              </div>
              <h3 className="mt-3.5 text-[15px] font-semibold tracking-tight text-ink">
                {m.title}
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{m.desc}</p>
              <span className="mt-3 block text-sm font-medium text-emerald-400 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                Open →
              </span>
            </Link>
          );
        })}
      </nav>

      {/* branches */}
      <section className="panel-sheen mt-8 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-6 shadow-xl">
        <h2 className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-ink">
          <span className="h-4 w-1 rounded-full bg-gradient-to-b from-emerald-400 to-teal-500 shadow-[0_0_8px_rgb(16_185_129/0.55)]" />
          Branches
        </h2>
        {branches.length === 0 ? (
          <div className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-dashed border-line2 px-4 py-8 text-center">
            <IconInbox className="h-7 w-7 text-faint" />
            <p className="text-sm text-muted">No branches yet.</p>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {branches.map((b) => (
              <li key={b.id} className="flex items-center justify-between py-2.5">
                <span className="font-medium text-ink2">{b.name}</span>
                {b.code && (
                  <span className="rounded-full bg-raised px-2.5 py-0.5 text-xs font-semibold text-muted">
                    {b.code}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
