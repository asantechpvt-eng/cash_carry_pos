"use client";

// App shell for the tenant app: left sidebar navigation + glassy top
// bar + full-width content region. Auth screens (/login, /pin), the
// platform back office (/platform…) and the public storefront
// (/store…) render bare — they carry their own chrome.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type SVGProps,
} from "react";
import {
  clearBootIdentity,
  deviceStorage as bootStorage,
  loadBootIdentity,
  saveMeAsBootIdentity,
} from "@/lib/boot-identity";
import { cacheCurrentDocument } from "@/lib/page-cache";
import { canOpenSyncPopup } from "@/lib/retail-permissions-core";
import { syncDotConnected } from "@/lib/sync-dot";
import SyncCategories, {
  SyncConflictLog,
  defaultSyncCategories,
  type SyncCategorySettings,
  type SyncConflictView,
} from "./SyncCategories";
import SyncReport, {
  SyncCompareTable,
  SyncConnectionCard,
  SyncProgressBar,
} from "./SyncReport";
import { NAV_PERMISSIONS } from "@/lib/nav-permissions";
import {
  classifyUnreachable,
  fetchWithRetries,
  recordProbeFailure,
  OFFLINE_BROWSER_GRACE_MS,
  OFFLINE_REPROBE_MS,
  type OfflineKind,
} from "@/lib/connectivity";
import {
  deviceSessionStorage,
  hasLocalTillStake,
} from "@/lib/local-session";
import {
  ACCOUNTING_BOOKS_ROLES,
  ACCOUNTING_DASHBOARD_ROLES,
  PAYROLL_ROLES,
} from "@/lib/finance-roles";
import {
  attemptServerPinUpgrade,
  clearLocalUnlock,
  deviceStorage as pinStorage,
  getLocalUnlock,
  hasPendingPin,
  sessionDeviceStorage as sessionPinStorage,
} from "@/lib/local-pin";
import {
  BrandLockup,
  BrandMark,
  IconAccounting,
  IconAlert,
  IconAssistant,
  IconBanknote,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconCustomers,
  IconFeedback,
  IconHome,
  IconInbox,
  IconInventory,
  IconKds,
  IconLock,
  IconLoyalty,
  IconMenu,
  IconOrders,
  IconOwner,
  IconPayroll,
  IconPin,
  IconProducts,
  IconPromotions,
  IconRefresh,
  IconReports,
  IconReservations,
  IconRider,
  IconSettings,
  IconSignOut,
  IconStore,
  IconTill,
  IconWaiter,
} from "./icons";
import { toggleSidebar } from "@/lib/sidebar";
import { dispatchRetailRefresh } from "@/lib/retail-refresh";
import { hasUnsavedWork } from "@/lib/unsaved-work";
import { getBrandCopy } from "@/lib/brand-copy";
import { demoPoweredBy, demoShopName, isDemoMode } from "@/lib/demo-mode";
import {
  akBrandColor,
  akColorScheme,
  getTenantBranding,
  getTenantBrandingByHostname,
} from "@/lib/tenant-branding";
import {
  isWideShellRoute,
  shellContentClass,
  shellHeaderClass,
  shellStripClass,
} from "@/lib/shell-layout";
import {
  RETAIL_TOGGLE_SIDEBAR_EVENT,
  isRetailFullWidthRoute,
} from "@/lib/retail-shell-nav";
import {
  dedupeSidebarItems,
  filterSidebarItems,
  firstSidebarMatch,
} from "@/lib/sidebar-search";
import {
  clearBackReturn,
  clampSidebarNavScroll,
  isElementVisibleInScrollParent,
  matchNavHref,
  readBackReturn,
  readPageScroll,
  readSidebarNavScroll,
  writePageScroll,
  writeSidebarNavScroll,
} from "@/lib/sidebar-scroll";
import { buildSidebarInnerEntries } from "@/lib/sidebar-inner-entries";
import {
  applyTheme,
  currentTheme,
  resolveRetailTheme,
  retailThemeStorageKey,
} from "@/lib/theme";
import {
  loadCachedBrandColor,
  readTillSnapshotBrandColor,
  resolveBrandTheme,
  saveCachedBrandColor,
} from "@/lib/brand-theme";
import {
  COLOR_SCHEME_CHANGED_EVENT,
  loadCachedColorScheme,
  parseColorScheme,
  resolveColorSchemeVars,
  saveCachedColorScheme,
  type ColorSchemeValue,
} from "@/lib/color-scheme";
import ThemeToggle from "./ThemeToggle";
import BranchSwitcher from "@/app/retail/components/BranchSwitcher";
import InstallPrompt from "./InstallPrompt";
import { ToastStack } from "./alerts";
import NotificationCenter from "./NotificationCenter";
import AgentWidget, { OPEN_ASAN_CHAT_EVENT } from "./AgentWidget";
import { AvatarFigure } from "./AvatarCompanion";
import { AVATAR_NAME } from "@/lib/avatar-lines";
import {
  coerceFeatureSet,
  type FeatureKey,
  type FeatureSet,
} from "@/lib/feature-keys";
import {
  COUNTER_FORBIDDEN_NAV_HREFS,
  isRetailFamilyBusinessType,
  resolveBusinessTypeOrNull,
  navCashierDayViewAllowed,
  navPayrollManagerAllowed,
  navHiddenByBusinessType,
  type BusinessType,
} from "@/lib/business-type";
import {
  accordionRetailNavGroupState,
  groupBakeryNavItems,
  groupNavItems,
  groupRetailNavItems,
  parseRetailNavGroupState,
  retailNavGroupForHref,
  retailNavGroupOpen,
  RETAIL_NAV_GROUPS_STORAGE_KEY,
  type RetailNavGroupId,
} from "@/lib/nav-groups";
import {
  subscriptionDaysText,
  type SubscriptionBadge,
} from "@/lib/subscription-types";
import { navAllowedForRole } from "@/lib/staff-roles";
import { RETAIL_MODULES } from "@/lib/retail-roles-core";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

const NAV: { href: string; label: string; icon: Icon }[] = [
  { href: "/", label: "Home", icon: IconHome },
  { href: "/owner-dashboard", label: "Accounting Dashboard", icon: IconOwner },
  { href: "/assistant", label: "AI Assistant", icon: IconAssistant },
  { href: "/till", label: "POS Till", icon: IconTill },
  { href: "/retail/counter", label: "Sale And Return", icon: IconTill },
  { href: "/retail/dashboard", label: "Retail Dashboard", icon: IconOwner },
  { href: "/retail/day-close", label: "Shift Close", icon: IconClock },
  { href: "/retail/counter-history", label: "Counter History", icon: IconClock },
  // Owner Day Close (owner Dec 9, 2026 ~19:44: "ak day close ham
  // ny owner k liye b bnana hai" — owner Dec 11 ~10:11: sidebar
  // name "Day Close", beside the cashier Shift Close) — the whole
  // shop's day on one screen. Owner/supervisor only (NAV_ROLES
  // below; the API 403s a cashier).
  { href: "/retail/owner-day-close", label: "Day Close", icon: IconReservations },
  // (DoE Train B, Nov 2026) Reports + Schemes were built with
  // their APIs, pages and retail-nav allowlist entries but no
  // sidebar entry, so no one could reach them from the shell.
  // Both pages already exist (/retail/reports = the C6/C7 report
  // hub, /retail/schemes = migration 061 SchemesApp.tsx); the
  // allowlist already lists them (lib/business-type.ts), so this
  // only adds the entries + their role/feature gates below.
  { href: "/retail/reports", label: "Reports", icon: IconReports },
  { href: "/retail/schemes", label: "Promotion", icon: IconPromotions },
  // No Customer entry here (owner Dec 9, 2026 ~19:22:
  // "ye customer ledger ka 2 dfa ku hai name menu m?") — the one
  // Customer entry is the asal page /retail/credit
  // below, beside Supplier. The A-03 report page
  // (/retail/ledgers/customers) has no menu entry; it lives in
  // Reports as "Customer Report (A-03)".
  // Credit Reminders (owner Dec 15, 2026): no sidebar entry — a
  // small button inside the Customer tab opens it.
  // Retail Expenses (Xona full-parity, Nov 2026): the manual
  // expenses page — owner/supervisor only, like its API.
  { href: "/retail/expenses", label: "Expenses", icon: IconBanknote },
  { href: "/retail/sales", label: "Sales", icon: IconBanknote },
  { href: "/retail/top-selling", label: "Top Selling", icon: IconProducts },
  { href: "/retail/manual-profits", label: "Other Income", icon: IconAccounting },
  // Accounts: Account Transactions only (owner Dec 13, 2026 —
  // Account Heads tab removed, heads confuse karte the; expense
  // type/category sirf Expense tab se banta hai). Owner/supervisor.
  { href: "/retail/accounts/transactions", label: "Account Transactions", icon: IconAccounting },
  // Customer / Customer Ledger / Supplier / Supplier Ledger are
  // four separate, clearly named entries together (Dec 15, client
  // feedback: "na pata customer kahan, na customer ledger kahan").
  { href: "/retail/customers", label: "Customer", icon: IconCustomers },
  { href: "/retail/credit", label: "Customer Ledger", icon: IconAccounting },
  { href: "/retail/suppliers", label: "Supplier", icon: IconStore },
  { href: "/retail/ledgers/suppliers", label: "Supplier Ledger", icon: IconAccounting },
  // Head Office (owner Dec 10, 2026): head-office money ledger beside
  // the Customer/Supplier pages. Owner/supervisor only.
  { href: "/retail/h-office", label: "Head Office", icon: IconAccounting },
  { href: "/kds", label: "Kitchen (KDS)", icon: IconKds },
  { href: "/waiter", label: "Waiter — Tables", icon: IconWaiter },
  { href: "/rider", label: "Rider", icon: IconRider },
  { href: "/delivery", label: "Delivery Board", icon: IconPin },
  { href: "/orders", label: "Orders", icon: IconOrders },
  { href: "/self-orders", label: "Staff Self Orders", icon: IconOrders },
  // My Salary (owner order, Oct 25 2026): every staff member's
  // own salary record, from their own sidebar in every role. The
  // role + feature gates below keep owner/accountant on Payroll
  // & HR instead — this tab is the staff self view only.
  { href: "/my-salary", label: "My Salary", icon: IconPayroll },
  // My Attendance (owner order, Oct 25 2026): every staff member's
  // own attendance record, from their own sidebar in every role. It
  // sits next to My Salary; the role + feature gates below keep
  // owner/accountant on Staff / Payroll & HR instead — this tab is
  // the staff self view only.
  { href: "/my-attendance", label: "My Attendance", icon: IconClock },
  // My Requests (owner order, Oct 25 2026): every staff member's
  // own leave + advance requests, from their own sidebar in every
  // role. The role + feature gates below keep the owner on his
  // queues (Staff / Payroll & HR) instead — this tab is the staff
  // self view only; the accountant files his own requests here
  // too (his decide queues stay in Staff / Payroll & HR).
  { href: "/my-requests", label: "My Requests", icon: IconInbox },
  { href: "/reservations", label: "Reservations", icon: IconReservations },
  { href: "/reports", label: "Reports", icon: IconReports },
  { href: "/customers", label: "Customers", icon: IconCustomers },
  { href: "/accounting", label: "Accounting", icon: IconAccounting },
  { href: "/expenses", label: "Expenses", icon: IconBanknote },
  { href: "/inventory", label: "Inventory", icon: IconInventory },
  { href: "/warehouse", label: "Warehouse", icon: IconInventory },
  { href: "/demands", label: "Demands", icon: IconInventory },
  { href: "/my-section", label: "My Section", icon: IconInventory },
  { href: "/payroll", label: "Payroll & HR", icon: IconPayroll },
  { href: "/staff", label: "Staff", icon: IconCustomers },
  // (166, Phase 3 People/Shop — overnight merge): the shift roster
  // was built with its API + page + allowlists but no sidebar
  // entry, so no one could reach it from the shell. It renders for
  // bakery + department-store tenants (their allowlists); the API
  // itself is full-access for now, so no NAV_ROLES entry here.
  { href: "/staff/roster", label: "Roster", icon: IconClock },
  { href: "/loyalty", label: "Loyalty & Coupons", icon: IconLoyalty },
  { href: "/promotions", label: "Promotions", icon: IconPromotions },
  { href: "/feedback", label: "Feedback", icon: IconFeedback },
  { href: "/menu", label: "Menu", icon: IconMenu },
  { href: "/retail/products", label: "Product Definition", icon: IconProducts },
  // (155/157) Departments + Branches — retail-family only (see
  // NAV_RETAIL_ONLY); the "departments" / "multi_branch" feature
  // keys hide them for tenants without the module. (148/149, Phase
  // B/D4) Karkhana Production + Recipes — bakery only, behind the
  // bakery_karkhana key (a department_store tenant's gate forces
  // that key OFF, so they never render there either).
  { href: "/retail/departments", label: "Departments", icon: IconProducts },
  { href: "/retail/branches", label: "Branches", icon: IconPin },
  // (D4.5) The Karkhana dashboard is the section landing, Raw
  // Materials its catalogue view — same key, same roles as
  // Production/Recipes below.
  { href: "/bakery/karkhana", label: "Production Dashboard", icon: IconInventory },
  { href: "/bakery/raw-materials", label: "Raw Materials", icon: IconProducts },
  { href: "/bakery/recipes", label: "Recipes", icon: IconProducts },
  { href: "/bakery/production", label: "Production Orders", icon: IconInventory },
  // (169) Departments-as-sections: Sections (departments as
  // production teams), Demands, My Section (karigar) — bakery only,
  // behind the bakery_karkhana key. My Section is the karigar's own
  // department (his stock, his demands, his orders); the owner and
  // supervisor reach the same work through Sections / Demands, so
  // NAV_ROLES below shows it to karigar only.
  { href: "/bakery/sections", label: "Sections", icon: IconInventory },
  { href: "/bakery/demands", label: "Demands", icon: IconInventory },
  { href: "/bakery/my-section", label: "My Section", icon: IconInventory },
  // (150, Phase B/D5) Advance / cake orders — bakery only, behind
  // the bakery_advance_orders key.
  { href: "/bakery/advance-orders", label: "Advance Orders", icon: IconProducts },
  // (164, Bakery P1 + Demo Bakery Dec 22, 2026) Bake Plan, Cakes,
  // Deliveries, Leftovers and Bakery Settings were built with
  // pages + bakery allowlist entries but no sidebar entry, so no
  // one could reach them from the shell. English labels only.
  { href: "/bakery/bake-plan", label: "Bake Plan", icon: IconInventory },
  { href: "/bakery/cakes", label: "Cakes", icon: IconProducts },
  { href: "/bakery/deliveries", label: "Deliveries", icon: IconPin },
  { href: "/bakery/leftovers", label: "Leftovers", icon: IconInventory },
  { href: "/bakery/settings", label: "Bakery Settings", icon: IconSettings },
  // (166, Phase 3 People/Shop — overnight merge): karigar
  // performance was built with its API + page + bakery allowlist
  // but no sidebar entry. Bakery only (allowlist); the API is
  // full-access for now, so no NAV_ROLES entry here.
  { href: "/bakery/performance", label: "Baker Performance", icon: IconCustomers },  { href: "/retail/categories", label: "Categories", icon: IconProducts },  { href: "/retail/prices", label: "Product Price", icon: IconProducts },
  // Phase 4 (168): per-branch price overrides — owner only, like
  // Price Control (see NAV_ROLES below).
  { href: "/retail/branch-prices", label: "Branch Prices", icon: IconProducts },
  { href: "/retail/stock", label: "Stock", icon: IconInventory },
  // (Dec 1, owner order) Candela name for the GRN screen — the
  // sidebar read "Purchases"; the owner wants the Candela term.
  { href: "/retail/purchases", label: "Goods Received Note", icon: IconOrders },
  // Purchase Return (owner Dec 10, 2026: "Yrr wo apny chupa k
  // rkha h" — it was only a tab inside Stock). One click in the
  // sidebar beside Goods Received Note; same screen, opened on
  // the returns tab. The Stock tab keeps working.
  { href: "/retail/purchase-returns", label: "Purchase Return", icon: IconOrders },
  { href: "/retail/transfers", label: "Transfers", icon: IconInventory },
  { href: "/retail/settings", label: "System Configuration", icon: IconSettings },
  // Printers (owner Dec 22): this PC's own printer settings —
  // counter logins hold the tick by default (nav-permissions).
  { href: "/retail/printers", label: "Printers", icon: IconSettings },
  // Owner user management (Dec 3 2026): the owner adds users with
  // roles himself — owner + manager, matching its API's gates.
  { href: "/retail/users", label: "Users", icon: IconCustomers },
  { href: "/settings", label: "Settings", icon: IconSettings },
];

// Retail group header icons (lib/nav-groups.ts icon keys).
// One distinct, professional icon per retail group (owner
// Dec 16: "Menu icons professional saaf") — no two groups share.
const RETAIL_GROUP_ICONS: Record<string, Icon> = {
  till: IconTill,
  home: IconHome,
  banknote: IconBanknote,
  customers: IconCustomers,
  store: IconStore,
  products: IconProducts,
  inventory: IconInventory,
  production: IconInventory,
  orders: IconOrders,
  accounting: IconAccounting,
  reports: IconReports,
  payroll: IconPayroll,
  settings: IconSettings,
  feedback: IconFeedback,
};

const BARE_PREFIXES = ["/login", "/pin", "/platform", "/store"];

// The identity fetch's bounded wait (see refreshMe): long enough for
// a slow-but-alive server, short enough that a blackholed connection
// degrades to the cached identity instead of freezing the shell.
const ME_FETCH_TIMEOUT_MS = 6000;

interface Me {
  tenant: { name: string; slug: string } | null;
  user: {
    full_name: string;
    email: string;
    /** The user's own branch (branch-bound staff); null = head
     *  office / unbound. (Dec 8, 2026 — Branch Switcher: the header
     *  badge shows a cashier's own branch, never a switcher.) */
    branch_id?: string | null;
    /** Assigned inventory section (069); null/absent = none. */
    section_id?: string | null;
    section_name?: string | null;
  } | null;
  pinVerified: boolean;
  role: string | null;
  features: FeatureSet | null;
  // Business type (035): the FIRST nav gate — ahead of roles and
  // feature switches. Null until /api/me resolves it.
  businessType: BusinessType | null;
  subscription: SubscriptionBadge | null;
}

// Nav entries whose APIs are role-gated server-side (lib/api.ts
// requireRole). Hiding them here is cosmetic only — the API enforces
// the gate regardless of what the shell renders. Gated entries are
// DEFAULT-HIDDEN (fail closed): they render only once /api/me has
// resolved a role that is actually allowed. While the role is unknown
// — me still loading, /api/me failed, or role missing — the entry
// stays hidden, so a gated role never sees an admin tab flash on
// cold load or refresh. Ungated entries render immediately. The
// feature gate below (013) follows the same discipline.
const NAV_ROLES: Record<string, readonly string[]> = {
  // Restaurant core is role-gated too (owner Dec 18, 2026): these
  // were ungated, so any shell whose business type had not
  // resolved rendered POS Till / Orders / Menu / Roster / Karigar
  // Performance on a retail counter. Counter is never listed.
  "/till": ["owner", "supervisor", "cashier"],
  "/orders": ["owner", "supervisor", "cashier", "waiter"],
  "/menu": ["owner", "supervisor"],
  "/staff/roster": ["owner", "supervisor"],
  "/bakery/performance": ["owner", "supervisor", "karigar"],
  "/delivery": ["owner", "supervisor", "cashier"],
  "/reports": ["owner", "supervisor"],
  // Accounting books: owner + accountant ONLY (Oct-22 finance
  // privacy lockdown — the supervisor's place was revoked by the
  // owner). The finance gate lists live in lib/finance-roles.ts —
  // one source for the API gates and this nav.
  "/accounting": ACCOUNTING_BOOKS_ROLES,
  // Expenses (36B): the money-out screen — same books list; the
  // write routes narrow further where they always did.
  "/expenses": ACCOUNTING_BOOKS_ROLES,
  "/settings": ["owner", "supervisor"],
  // Payroll & HR: owner + accountant (salaries) — the supervisor is
  // deliberately NOT here (Oct-12 salary lock); inventory and loyalty
  // admin stay owner/supervisor — same gates as their APIs.
  "/payroll": PAYROLL_ROLES,
  // My Salary (owner order, Oct 25 2026): the staff self view —
  // every staff role EXCEPT owner and accountant, whose tab stays
  // Payroll & HR (their figures live there; this page redirects
  // them there too). The data APIs are self-scoped regardless, so
  // a supervisor here sees only their own salary — never anyone
  // else's figures, never payroll totals.
  "/my-salary": [
    "supervisor",
    "cashier", "counter",
    "kitchen",
    "waiter",
    "rider",
    "purchaser",
    "section_staff",
  ],
  // My Attendance (owner order, Oct 25 2026): the staff self view —
  // every staff role EXCEPT owner and accountant, whose attendance
  // views stay in Staff (owner) and Payroll & HR (accountant) — the
  // page redirects them there too. The data API is self-scoped
  // regardless, so a supervisor here sees only their own days —
  // never anyone else's attendance.
  "/my-attendance": [
    "supervisor",
    "cashier", "counter",
    "kitchen",
    "waiter",
    "rider",
    "purchaser",
    "section_staff",
  ],
  // My Requests (owner order, Oct 25 2026): the staff self view —
  // every staff role EXCEPT the owner, whose queues stay in Staff
  // (leave) and Payroll & HR (advance). The accountant IS listed
  // (staff-parity, Oct 25 2026): he is staff too and files his own
  // leave/advance here — his decide queues stay where they are.
  // The data APIs are self-scoped regardless, so a supervisor here
  // sees only their own requests — never anyone else's, never the
  // approval queues.
  "/my-requests": [
    "supervisor",
    "cashier", "counter",
    "kitchen",
    "waiter",
    "rider",
    "purchaser",
    "section_staff",
    "accountant",
  ],
  // Staff (051): staff detail + attendance management — owner and
  // manager (supervisor). The APIs enforce the same pair; attendance
  // writes are owner/manager-only, salary never appears there.
  "/staff": ["owner", "supervisor"],
  // The Accounting Dashboard (cross-branch profit + staff salaries):
  // owner + accountant only (a supervisor session never sees this nav
  // entry; the API enforces the same gate with PIN on top).
  "/owner-dashboard": ACCOUNTING_DASHBOARD_ROLES,
  "/inventory": ["owner", "supervisor"],
  // Warehouse (Train 36A): the store room — the inventory pair plus
  // the PURCHASER, whose floor it is (his /api/warehouse routes
  // allow the same three roles). Retail never renders it: the
  // business-type allowlist hides every unlisted entry there.
  "/warehouse": ["owner", "supervisor", "purchaser"],
  // Stock Demands (069): the demand book — owner/supervisor work it
  // end to end; the purchaser (071) reads it and receives; the
  // accountant (078) reads it and decides/adjusts — matching its
  // APIs (DEMAND_READ_ROLES). The purchaser's sidebar is
  // additionally allowlist-scoped below.
  // My Section has no role entry: any role may be assigned a
  // section; the assignment itself gates the entry below.
  "/demands": ["owner", "supervisor", "purchaser", "accountant"],
  "/loyalty": ["owner", "supervisor"],
  "/promotions": ["owner", "supervisor"],
  "/feedback": ["owner", "supervisor"],
  // Reservations (025): front-desk work — owner/supervisor/cashier/
  // waiter manage the book; kitchen and rider never see it (their
  // APIs refuse them too).
  "/reservations": ["owner", "supervisor", "cashier", "waiter"],
  // Retail Catalog (C1): same roles as the API — owner/supervisor/
  // cashier read; writes are owner/supervisor at the API.
  "/retail/products": ["owner", "supervisor", "cashier", "counter"],
  // (155/157) Departments + Branches are owner/supervisor work,
  // matching their API write roles (reads also allow cashier at
  // the departments API; the sidebar keeps them off the till).
  "/retail/departments": ["owner", "supervisor"],
  "/retail/branches": ["owner", "supervisor"],
  // Karkhana (158/159): owner/supervisor run it, the karigar works
  // it (own orders only — the APIs enforce that, not the sidebar).
  // (D4.5) The dashboard + raw materials are the same roles.
  "/bakery/karkhana": ["owner", "supervisor", "karigar"],
  "/bakery/raw-materials": ["owner", "supervisor", "karigar"],
  "/bakery/production": ["owner", "supervisor", "karigar"],
  "/bakery/recipes": ["owner", "supervisor", "karigar"],
  // Sections + Demands (169): owner/supervisor run them, the
  // karigar works them (own department only — the APIs enforce
  // that, not the sidebar). My Section is the karigar's own page;
  // the owner/supervisor use Sections / Demands instead.
  "/bakery/sections": ["owner", "supervisor", "karigar"],
  "/bakery/demands": ["owner", "supervisor", "karigar"],
  "/bakery/my-section": ["owner", "supervisor", "karigar"], // API allows all three; owner demo must reach every bakery screen (Dec 22, 2026)
  // Advance orders (160): the cashier takes the order and collects
  // the advance at the counter; cancel stays owner/supervisor (the
  // cancel API enforces that, not the sidebar).
  "/bakery/advance-orders": ["owner", "supervisor", "cashier"],
  // (164, Bakery P1) Bake Plan / Leftovers are production work
  // (owner/supervisor run it, the baker works it); Cakes /
  // Deliveries sit with Advance Orders at the counter; Bakery
  // Settings is owner/supervisor, like its settings APIs.
  "/bakery/bake-plan": ["owner", "supervisor", "karigar"],
  "/bakery/cakes": ["owner", "supervisor", "cashier"],
  "/bakery/deliveries": ["owner", "supervisor", "cashier"],
  "/bakery/leftovers": ["owner", "supervisor", "karigar"],
  "/bakery/settings": ["owner", "supervisor"],
  // Retail stock (038): stock management is owner/supervisor work,
  // matching the GRN write roles (reads also allow cashier at the API).
  "/retail/stock": ["owner", "supervisor"],
  // Stock Transfers (041): moving stock between locations is
  // owner/supervisor work, matching its API write roles.
  "/retail/transfers": ["owner", "supervisor"],
  // Retail Counter (037): counter selling — owner/supervisor/cashier,
  // the same roles its APIs allow.
  "/retail/counter": ["owner", "supervisor", "cashier", "counter"],
  // Retail Shift Close (C2): the end-of-day money view is
  // owner/supervisor only, matching its API. Cashiers close from
  // the counter screen, as in the restaurant pattern — except a
  // bakery / department-store cashier, who sees their OWN day-close
  // (D2: navCashierDayViewAllowed + the scoped API).
  "/retail/day-close": ["owner", "supervisor"],
  "/retail/counter-history": ["owner", "supervisor"],
  "/retail/owner-day-close": ["owner", "supervisor"],
  // Retail Reports (DoE Train B): the C6/C7 report hub —
  // owner/supervisor only, matching the report APIs
  // (lib/retail-report-route.ts requireReportAccess).
  "/retail/reports": ["owner", "supervisor"],
  // Retail Schemes (061, DoE Train B): owner/supervisor/cashier
  // read, matching the schemes API read roles (writes are
  // owner/supervisor there).
  "/retail/schemes": ["owner", "supervisor", "cashier", "counter"],
  // Retail Owner Dashboard (C3): owner/supervisor only, matching
  // its API (the day's money, stock value and credit position) —
  // except a bakery / department-store cashier, who sees their OWN
  // branch's dashboard (D2: navCashierDayViewAllowed).
  "/retail/dashboard": ["owner", "supervisor"],
  // Central Price Control (C3): owner only, matching its API —
  // a bulk price update rewrites the whole tenant catalog.
  "/retail/prices": ["owner"],
  // Branch Prices (168): owner only, matching its API — a branch
  // override rewrites that branch's prices.
  "/retail/branch-prices": ["owner"],
  // Credit Ledger (039): owner/supervisor/cashier — payments are
  // recorded by all three at the API; limit edits are owner/
  // supervisor there.
  "/retail/credit": ["owner", "supervisor", "cashier", "counter"],
  // Udhaar Reminders (owner Dec 8, 2026): same audience as the
  // credit ledger — the cashier sends the reminder himself.
  "/retail/credit/reminders": ["owner", "supervisor", "cashier", "counter"],
  // Retail Expenses (Xona full-parity, Nov 2026): owner /
  // supervisor only — expenses are finance data (the finance
  // privacy lockdown), matching the retail reports/expenses API.
  // The shared /expenses screen stays owner/accountant-only;
  // this is the retail page's own gate, not that screen's.
  "/retail/expenses": ["owner", "supervisor"],
  // Retail Sales + Top Selling (Xona full-parity, Nov 2026):
  // per-bill sales and the ranking are owner/supervisor views —
  // they show profit and every bill — matching the reports
  // sales/top-selling APIs.
  "/retail/sales": ["owner", "supervisor"],
  "/retail/top-selling": ["owner", "supervisor"],
  // Retail Other Income (Xona full-parity, Nov 2026):
  // owner/supervisor only, matching the manual-profits API.
  "/retail/manual-profits": ["owner", "supervisor"],
  "/retail/accounts/transactions": ["owner", "supervisor"],
  // Retail Customers directory (Xona full-parity, Nov 2026):
  // owner/supervisor/cashier — the same roles the shared
  // customers API allows; the directory shows profiles and the
  // live outstanding, and creating a customer is open to the
  // same three.
  "/retail/customers": ["owner", "supervisor", "cashier", "counter"],
  // Retail Suppliers directory (Xona full-parity, Nov 2026):
  // owner/supervisor only, matching the inventory suppliers
  // read gate for retail (cashiers still see the Supplier
  // Ledger).
  "/retail/suppliers": ["owner", "supervisor"],
  // Retail Product Categories (Xona full-parity, Nov 2026):
  // owner/supervisor/cashier read; rename is owner/supervisor
  // at the API, like product writes.
  "/retail/categories": ["owner", "supervisor", "cashier", "counter"],
  // Retail Purchases (Xona full-parity, Nov 2026):
  // owner/supervisor only, matching the reports purchases API.
  "/retail/purchases": ["owner", "supervisor"],
  // Purchase Return: same audience as Goods Received Note.
  "/retail/purchase-returns": ["owner", "supervisor"],
  // Ledgers (Xona parity Phase 4): the same roles as the screens
  // they view over — the customer ledger over the credit ledger
  // (039), the supplier ledger over GRNs (038) + supplier
  // transactions (141). Recording a supplier payment/opening is
  // open to the same three roles, like a customer payment.
  "/retail/ledgers/customers": ["owner", "supervisor", "cashier", "counter"],
  "/retail/ledgers/suppliers": ["owner", "supervisor", "cashier", "counter"],
  "/retail/h-office": ["owner", "supervisor"],
  // Retail Settings (040): Tax & FBR readiness is owner only,
  // matching its API (settings are the owner's call, like the
  // restaurant settings writes).
  "/retail/settings": ["owner"],
  // Printers (owner Dec 22): owner, manager and counter — the
  // printer_settings tick (Users) is the real gate.
  "/retail/printers": ["owner", "supervisor", "cashier", "counter", "salesman", "accountant"],
  // Roles & Access (168): owner only, matching its API — the
  // matrix is the owner's call, and the owner can never be
  // restricted by it.
  "/retail/roles": ["owner"],
  // Users (Dec 3 2026): owner + manager, matching its API (the
  // registration matrix — role changes stay owner-only inside).
  "/retail/users": ["owner", "supervisor"],
};

// The business-type nav gate (035; full-separation allowlist,
// Oct 2026) lives in lib/business-type.ts: navHiddenByBusinessType
// + RETAIL_NAV_ALLOWLIST. A retail tenant's sidebar renders ONLY
// the allowlist (fail-closed — an unlisted entry, present or
// future, never renders), so the retail shell is the dedicated
// retail product, not the restaurant shell minus a few entries.
// Retail entries are gated the opposite way below (NAV_RETAIL_ONLY:
// restaurant tenants — and any shell whose business type has not
// resolved as "retail" — never render them). Both directions run
// BEFORE the role/feature gates, so the two suites can never mix
// in one sidebar.

// Nav entries that belong to the RETAIL family ONLY (035) — the
// mirror image of the set above: a restaurant tenant never renders
// them, and they render ONLY once the business type has resolved to
// a retail-family type (035/144: retail, bakery, department_store;
// fail closed while it is unknown, like every other gate).
// A desi_restaurant tenant (042) behaves like a restaurant here: it
// gets the restaurant nav and never renders retail entries.
const NAV_RETAIL_ONLY: ReadonlySet<string> = new Set([
  "/retail/products",
  "/retail/departments",
  "/retail/branches",
  "/bakery/karkhana",
  "/bakery/raw-materials",
  "/bakery/production",
  "/bakery/recipes",
  "/bakery/sections",
  "/bakery/demands",
  "/bakery/my-section",
  "/bakery/advance-orders",
  "/bakery/bake-plan",
  "/bakery/cakes",
  "/bakery/deliveries",
  "/bakery/leftovers",
  "/bakery/settings",
  "/bakery/performance",
  "/retail/categories",  "/retail/stock",
  "/retail/purchases",
  "/retail/purchase-returns",
  "/retail/transfers",
  "/retail/counter",
  "/retail/day-close",
  "/retail/counter-history",
  "/retail/owner-day-close",
  "/retail/reports",
  "/retail/schemes",
  "/retail/credit",
  "/retail/credit/reminders",
  "/retail/sales",
  "/retail/top-selling",
  "/retail/manual-profits",
  "/retail/accounts/transactions",
  "/retail/customers",
  "/retail/suppliers",
  "/retail/expenses",
  "/retail/ledgers/customers",
  "/retail/ledgers/suppliers",
  "/retail/h-office",
  "/retail/dashboard",
  "/retail/prices",
  "/retail/branch-prices",
  "/retail/settings",
  "/retail/printers",
  "/retail/roles",
  "/retail/users",
]);

// Nav entries behind a platform feature switch (013; requireFeature
// is the server-side gate). A disabled feature's module disappears
// here; the always-on core (Home, Till, Orders, Menu, Settings) has
// no feature key and always renders.
const NAV_FEATURES: Record<string, FeatureKey> = {
  "/assistant": "ai",
  "/kds": "kds",
  "/waiter": "waiter",
  "/rider": "rider",
  "/delivery": "rider",
  "/reports": "reports",
  "/customers": "customers",
  "/accounting": "accounting",
  "/expenses": "accounting",
  "/inventory": "inventory",
  "/warehouse": "inventory",
  "/demands": "desi_section_inventory",
  "/my-section": "desi_section_inventory",
  "/payroll": "payroll",
  // My Salary reads the same self-scoped payroll API as the card
  // on /account — the tab follows the same feature key, so a
  // tenant without payroll shows neither the tab nor the figures.
  "/my-salary": "payroll",
  // My Attendance reads the same self-scoped payroll API as the card
  // on /account — the tab follows the same feature key, so a tenant
  // without payroll shows neither the tab nor the record.
  "/my-attendance": "payroll",
  // My Requests reads the same self-scoped payroll APIs as the
  // cards on /account — the tab follows the same feature key, so a
  // tenant without payroll shows neither the tab nor the forms.
  "/my-requests": "payroll",
  "/staff": "payroll",
  "/loyalty": "loyalty",
  "/promotions": "promotions",
  "/feedback": "feedback",
  "/reservations": "reservations",
  "/self-orders": "staff_self_orders",
  "/retail/products": "retail_catalog",
  // (155) Departments hide behind their own feature key; (157)
  // Branches behind multi_branch — a single-branch bakery never
  // sees Branches, and a plain retail tenant sees neither.
  "/retail/departments": "departments",
  "/retail/branches": "multi_branch",
  // (158/159) Karkhana hides behind its own feature key — bakery
  // only, and only while the module is switched on. (D4.5) The
  // dashboard + raw materials are the same key.
  "/bakery/karkhana": "bakery_karkhana",
  "/bakery/raw-materials": "bakery_karkhana",
  "/bakery/production": "bakery_karkhana",
  "/bakery/recipes": "bakery_karkhana",
  // (169) Sections / Demands / My Section are the same key.
  "/bakery/sections": "bakery_karkhana",
  "/bakery/demands": "bakery_karkhana",
  "/bakery/my-section": "bakery_karkhana",
  // (160) Advance orders hide behind bakery_advance_orders.
  "/bakery/advance-orders": "bakery_advance_orders",
  // (164, Bakery P1) Bake Plan / Leftovers hide behind the
  // production key; Cakes / Deliveries behind advance orders.
  // Bakery Settings has no feature key — it must stay reachable
  // to switch the modules back on.
  "/bakery/bake-plan": "bakery_karkhana",
  "/bakery/leftovers": "bakery_karkhana",
  "/bakery/cakes": "bakery_advance_orders",
  "/bakery/deliveries": "bakery_advance_orders",
  "/retail/stock": "retail_catalog",
  "/retail/transfers": "retail_catalog",
  "/retail/counter": "retail_counter",
  "/retail/day-close": "retail_counter",
  "/retail/counter-history": "retail_counter",
  "/retail/owner-day-close": "retail_counter",
  "/retail/dashboard": "retail_counter",
  "/retail/reports": "retail_counter",
  "/retail/schemes": "retail_catalog",
  "/retail/sales": "retail_counter",
  "/retail/top-selling": "retail_counter",
  "/retail/manual-profits": "retail_counter",
  "/retail/accounts/transactions": "retail_counter",
  "/retail/purchases": "retail_counter",
  // Purchase Return API is behind retail_catalog, like Stock.
  "/retail/purchase-returns": "retail_catalog",
  "/retail/prices": "retail_catalog",
  "/retail/categories": "retail_catalog",
  "/retail/suppliers": "retail_catalog",
  "/retail/credit": "udhaar",
  "/retail/credit/reminders": "udhaar",
  "/retail/customers": "customers",
  "/retail/expenses": "retail_counter",
  "/retail/ledgers/customers": "udhaar",
  "/retail/ledgers/suppliers": "retail_catalog",
  "/retail/h-office": "retail_counter",
  "/retail/settings": "retail_catalog",
  "/retail/printers": "retail_catalog",
};

// Fail-closed on both gates: a gated entry renders only once /api/me
// has loaded AND cleared it. While the identity/feature set is still
// unknown, gated entries stay hidden (never flash-then-settle).
//
// Loading presentation: while /api/me is unresolved the nav does NOT
// render its entries at all — neither the gated ones (they must never
// leak) nor the ungated core (rendering only Home/Till/Orders/Menu
// reads as "tabs disappeared" to the user). Instead the shell shows
// neutral skeleton rows that hold the sidebar's layout, and the real
// permitted nav swaps in exactly once when the identity resolves. If
// /api/me fails outright, the shell falls back to the fail-closed
// core-only render (gated entries stay hidden without a role).
// Nav entries that render only for a user ASSIGNED to an inventory
// section (069): My Section is meaningless without an assignment,
// and a section user is the only audience for it.
const NAV_SECTION_REQUIRED: ReadonlySet<string> = new Set(["/my-section"]);

// Phase 4 (168): nav href → role-matrix module. Hrefs with no
// module (Home's restaurant screens, /retail/counter/display) are
// governed by the other gates only. Home "/" maps to the dashboard
// module for retail-family tenants (their Home IS the dashboard
// landing). Both ledger hrefs share the "ledgers" module.
const NAV_MODULES: Record<string, string> = Object.fromEntries(
  RETAIL_MODULES.map((m) => [m.href, m.key]),
);
NAV_MODULES["/retail/ledgers/suppliers"] = "ledgers";
NAV_MODULES["/retail/h-office"] = "ledgers";
// Purchase Return rides the Purchases module in the role matrix.
NAV_MODULES["/retail/purchase-returns"] = "purchases";

// Per-user permission ticks: nav href -> screen ticks that open
// it live in lib/nav-permissions.ts (owner Dec 19, 2026: a till
// action tick must never open an admin screen for a counter).
NAV_MODULES["/retail/expenses/add"] = "expenses";

function navVisible(
  href: string,
  role: string | null | undefined,
  features: FeatureSet | null | undefined,
  businessType?: BusinessType | null,
  hasSection?: boolean,
  deniedModules?: ReadonlySet<string>,
  myPermissions?: ReadonlySet<string> | null,
): boolean {
  // Counter login: restaurant/bakery entries NEVER render
  // (owner Dec 18, 2026 urgent: Roster / Karigar / POS Till /
  // Orders / Menu mixed into the counter sidebar).
  if (role === "counter" && COUNTER_FORBIDDEN_NAV_HREFS.has(href)) {
    return false;
  }
  if (navHiddenByBusinessType(href, businessType)) {
    return false;
  }
  // Owner Day Close never renders for a cashier (owner Dec 14,
  // 2026 limited counter IDs): their money screen is Shift Close
  // + My Today, own slice. No tick opens this entry for them.
  if (href === "/retail/owner-day-close" && (role === "cashier" || role === "counter")) {
    return false;
  }
  // Limited-role scoping (071): a role with a nav allowlist
  // (lib/staff-roles.ts ROLE_NAV_ALLOWLISTS — today only the
  // purchaser) renders ONLY its listed entries, fail-closed like
  // the retail allowlist above; unlisted roles are unaffected.
  if (!navAllowedForRole(role, href)) {
    // Per-user ticks (Dec 9): a retail-family user ticked for this
    // entry sees it even when a limited-role allowlist (the
    // restaurant purchaser list) would hide it.
    const tickOpens =
      isRetailFamilyBusinessType(businessType) &&
      !!myPermissions &&
      (NAV_PERMISSIONS[href] ?? []).some((k) => myPermissions.has(k));
    if (!tickOpens) return false;
  }
  if (NAV_SECTION_REQUIRED.has(href) && hasSection !== true) {
    return false;
  }
  // Retail-family entries fail closed on the business type
  // itself: they render ONLY for a resolved retail-family tenant
  // (144: retail, bakery, department_store).
  if (NAV_RETAIL_ONLY.has(href) && !isRetailFamilyBusinessType(businessType)) {
    return false;
  }
  // Phase 4 (168): the role matrix hides denied modules. Cosmetic
  // only — the API enforces the same denial server-side, so a
  // denied entry reached by URL still 403s. Home "/" is the
  // dashboard module for retail-family tenants.
  if (deniedModules && deniedModules.size > 0) {
    const module =
      href === "/" && isRetailFamilyBusinessType(businessType)
        ? "dashboard"
        : NAV_MODULES[href];
    if (module && deniedModules.has(module)) return false;
  }
  // Per-user ticks: no tick for this entry = hidden. Fail closed
  // while the tick set has not loaded (owner Dec 19, 2026: a
  // counter must never flash admin entries before ticks arrive;
  // owners always hold every tick).
  const navPerms = NAV_PERMISSIONS[href];
  if (navPerms && role !== "owner" && isRetailFamilyBusinessType(businessType)) {
    if (!myPermissions || !navPerms.some((k) => myPermissions.has(k))) return false;
  }
  const allowed = NAV_ROLES[href];
  if (allowed) {
    if (typeof role !== "string") return false;
    if (!allowed.includes(role)) {
      // A tick opens the entry even when the role alone would not.
      if (navPerms && myPermissions && navPerms.some((k) => myPermissions.has(k))) {
        // fall through to the feature gate below
      } else
      // (D2) Bakery / department-store cashiers see their own
      // day-close and dashboard — scoped server-side to their own
      // branch + sales (navCashierDayViewAllowed); retail cashiers
      // stay refused, exactly as before.
      // (Dec 5, 2026) The retail manager (supervisor) sees Payroll
      // & HR — complete payroll + staff access at retail-family
      // shops, enforced server-side (navPayrollManagerAllowed).
      if (
        !navCashierDayViewAllowed(href, role, businessType) &&
        !navPayrollManagerAllowed(href, role, businessType)
      ) {
        return false;
      }
    }
  }
  const feature = NAV_FEATURES[href];
  if (feature) {
    if (!features) return false;
    if (!features[feature]) return false;
  }
  return true;
}

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

// Skeleton placeholders shown while /api/me is unresolved. They carry
// no labels and no icons, so nothing about the user's role or feature
// set can be inferred from them; their geometry matches the real nav
// rows so the sidebar does not jump when the real nav swaps in.
const SKELETON_WIDTHS = [62, 48, 70, 55, 40, 52, 58, 66, 45, 60, 50, 72, 44, 57];

function NavSkeletonRows() {
  return (
    <div aria-hidden="true">
      {NAV.map((item, i) => (
        <div
          key={item.href}
          data-nav-skeleton
          className="flex items-center gap-3 rounded-xl px-3 py-2.5"
        >
          <span className="skeleton-shimmer h-5 w-5 shrink-0 rounded-md" />
          <span
            className="skeleton-shimmer h-3.5 rounded"
            style={{ width: `${SKELETON_WIDTHS[i % SKELETON_WIDTHS.length]}%` }}
          />
        </div>
      ))}
    </div>
  );
}

function NavSkeletonPills() {
  return (
    <>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          data-nav-skeleton
          aria-hidden="true"
          className="skeleton-shimmer h-[30px] w-20 shrink-0 rounded-lg"
        />
      ))}
    </>
  );
}

/** The app theme ("light" | "dark") as the html[data-theme]
 *  attribute sees it, kept live: the shell's sun/moon toggle flips
 *  the attribute without re-rendering React (lib/theme.ts), so the
 *  brand-variable applier below observes the attribute and
 *  re-derives the matching palette when it changes (the same
 *  pattern DesiTill uses for its own token restatement). */
function useAppTheme(): "light" | "dark" {
  const [mode, setMode] = useState<"light" | "dark">(() => currentTheme());
  useEffect(() => {
    const sync = () => setMode(currentTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return mode;
}

function IdentitySkeleton() {
  return (
    <>
      <span className="skeleton-shimmer h-9 w-9 shrink-0 rounded-full" />
      <span className="shell-identitytext min-w-0 flex-1 space-y-1.5" aria-hidden="true">
        <span className="skeleton-shimmer block h-3.5 w-24 rounded" />
        <span className="skeleton-shimmer block h-3 w-16 rounded" />
      </span>
    </>
  );
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  // Sidebar Find (owner order, 10 Nov 2026 ~04:19: "sidebar mn
  // find ki b field ho") — the search box at the top of the
  // sidebar filters its own items by name as the user types
  // and Enter jumps to the first match. No business-type
  // gating: it filters whatever items are visible for the
  // signed-in tenant, so retail, bakery, department-store,
  // restaurant and Desi tenants all get the same behaviour.
  const [navQuery, setNavQuery] = useState("");
  // The query clears on every navigation (like the
  // sidebar-shown override below): arriving on a page never
  // leaves the sidebar filtered.
  useEffect(() => {
    setNavQuery("");
  }, [pathname]);
  // Header refresh button (owner order, Dec 5 2026: "ak refresh
  // ka button b lgao") — retail-family header only. Soft path:
  // router.refresh() re-renders server parts, and the
  // retail-refresh bus asks the current screen to re-fetch its
  // data in place (lib/retail-refresh.ts) so the user keeps
  // their place — on the counter the bus handler is data-only
  // and can never wipe an in-progress bill. When no screen
  // handles the bus event, fall back to a full page reload so
  // the screen still ends up with fresh data.
  const [refreshing, setRefreshing] = useState(false);
  const onHeaderRefresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    router.refresh();
    const handled = dispatchRetailRefresh();
    if (!handled) {
      window.location.reload();
      return;
    }
    window.setTimeout(() => setRefreshing(false), 800);
  }, [refreshing, router]);
  // Header Logout button (owner order, Dec 6 2026: "logout ka
  // button b lgao") — one click ends the session and lands on
  // /login. The server cookie is cleared via POST /api/auth/logout
  // (best effort: offline, the local sign-out below still applies
  // and the dead cookie is refused by the server on reconnect).
  // Locally this mirrors refreshMe's clean sign-out (the 401 path):
  // when this device still holds local work (open till session,
  // unsynced sales, PIN verifier — lib/local-session.ts) the boot
  // scaffolding is PRESERVED so offline work is never stranded and
  // the login page's resume card still offers the way back;
  // otherwise the boot caches are cleared. Outboxes, held bills and
  // PIN verifiers are never touched. A screen with in-memory work
  // (the counter's in-progress bill) registers an unsaved-work
  // probe (lib/unsaved-work.ts) — only then does the platform's
  // usual window.confirm appear.
  const [loggingOut, setLoggingOut] = useState(false);
  const onLogout = useCallback(async () => {
    if (loggingOut) return;
    if (
      hasUnsavedWork() &&
      !window.confirm(
        "You have a bill in progress. If you logout, this bill will be cleared. Continue?",
      )
    ) {
      return;
    }
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* offline: the local sign-out below still applies */
    }
    if (!hasLocalTillStake(deviceSessionStorage)) {
      clearBootIdentity(bootStorage);
      clearLocalUnlock(pinStorage);
    }
    // Deliberate sign-out: counter auto sign-in (lib/counter-
    // auto-signin.ts) must not sign this device straight back in
    // on the login page — Logout stays logged out so another
    // account can sign in here. Cleared by a successful login.
    try {
      window.sessionStorage.setItem("asantech.autoSignIn.signedOut", "1");
    } catch {
      /* best-effort */
    }
    window.location.assign("/login");
  }, [loggingOut]);
  // "/feedback" itself is the ADMIN page (shell, role-gated); only
  // the public "/feedback/<tenant-slug>" page renders bare — the
  // customer filling it in has no session and must not see the shell.
  const bare =
    BARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`)) ||
    /^\/feedback\/[^/]+$/.test(pathname);
  // Wide work surfaces (lib/shell-layout.ts + lib/retail-shell-
  // nav.ts): the till, the retail counter and every other
  // sidebar-less retail page are full-bleed — on those routes the
  // header/warning/content wrappers drop the 1600px cap and use
  // slim padding, so the work zones take the whole width (and gain
  // it back when the sidebar collapses to the rail, on the routes
  // that keep one). Every other route keeps the capped, centred
  // column exactly as before.
  const isTill = pathname === "/till";
  // Retail counter route — the connectivity pill (item 4, layout batch
  // Nov 18 2026, KKR aaf165e9) is shown in the top header on this route
  // only, driven by the same `offline` state as the offline banner.
  const isRetailCounter = pathname === "/retail/counter";
  // Retail full-width routes (lib/retail-shell-nav.ts, Xona
  // full-parity Nov 2026; bakery /bakery/* routes included Nov
  // 2026 — owner rule 10 Nov 2026: the bakery sidebar behaves
  // EXACTLY like the retail sidebar): every retail-family page
  // except the Dashboard renders full-width with NO sidebar
  // (the Dashboard keeps it). Pathname-only, so the layout
  // never flashes while /api/me resolves; the sidebar itself
  // hides only once the business type has resolved to a
  // retail-family type (hideRetailSidebar below) — fail-closed
  // for restaurant/Desi tenants, whose routes never match the
  // retail-family rule in the first place.
  const isWide =
    isWideShellRoute(pathname) || isRetailFullWidthRoute(pathname);
  const [me, setMe] = useState<Me | null>(null);
  // Update button + version in the sidebar for EVERY account
  // (owner Dec 15, 2026). Offline desktop app: version + update
  // check come from the Electron bridge. Live web: version is
  // shown and Update reloads to the newest deployed build.
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  // Update progress percent/status (owner Dec 15): sidebar Update
  // button shows Checking / Updating 45% / Update ready.
  const [updateInfo, setUpdateInfo] = useState<{
    status: string; percent: number | null; version: string | null;
  } | null>(null);
  useEffect(() => {
    const bridge = (window as unknown as {
      offlineApp?: { updateStatus?: () => Promise<{ status: string; percent: number | null; version: string | null }> };
    }).offlineApp;
    if (!bridge?.updateStatus) return;
    // Mouse loading circle (owner Dec 23, v1.1.137 still): this
    // poll ran every second and set a NEW object each time, so the
    // whole shell re-rendered every second forever — on the shop
    // PCs (software rendering) that kept the window busy and the
    // Windows busy circle spinning. Poll fast only while an update
    // is actually moving, and only re-render on a real change.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const poll = async () => {
      let next: { status: string; percent: number | null; version: string | null } | null = null;
      try { next = await bridge.updateStatus!(); } catch { /* live web */ }
      if (stopped) return;
      if (next) {
        setUpdateInfo((cur) =>
          cur && cur.status === next!.status && cur.percent === next!.percent && cur.version === next!.version
            ? cur
            : next,
        );
      }
      const active = next && ["checking", "downloading", "installing"].includes(next.status);
      timer = setTimeout(() => void poll(), active ? 1000 : 30_000);
    };
    void poll();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, []);
  // Header Sync popup (owner Dec 16) — offline desktop only.
  // Sidebar panel removed; the top-header Sync button opens a
  // premium AK red/gold popup. Registration is token-free: the
  // owner signs in once with the live owner account.
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncUsername, setSyncUsername] = useState("");
  const [syncPassword, setSyncPassword] = useState("");
  // Sync server address (owner Dec 24, 2026): the owner picks the
  // sync subdomain himself (pos.akcc.pk once it is set up). Empty
  // until the desktop shell reports the saved/active address.
  const [syncServer, setSyncServer] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncReconnect, setSyncReconnect] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncInfo, setSyncInfo] = useState<{
    syncEnabled?: boolean; autoSync: boolean; intervalMinutes: number; running: boolean;
    configured: boolean; connected?: boolean | null; lastSyncAt: string | null; pending: number | null;
    serverUrl?: string | null;
    role?: string; pulled?: number | null; importMode?: string | null;
    fullImportCompletedAt?: string | null; lastError?: string | null;
    firstSyncPending?: boolean | null;
    importCounts?: Record<string, number> | null;
    categories?: SyncCategorySettings;
    pendingByCategory?: Record<string, number> | null;
    categoryPullAt?: Record<string, string> | null;
    conflicts?: SyncConflictView[] | null;
    disconnectReason?: string | null;
    history?: import("@/lib/sync-report").SyncHistoryEntry[] | null;
    progress?: import("./SyncReport").SyncProgressView | null;
    compare?: import("./SyncReport").SyncCompareView | null;
  } | null>(null);
  const refreshSync = useCallback(async () => {
    const bridge = (window as unknown as {
      offlineApp?: { syncStatus?: () => Promise<typeof syncInfo> };
    }).offlineApp;
    if (bridge?.syncStatus) {
      try {
        const next = await bridge.syncStatus();
        // Change-only: a fresh object every poll re-rendered the
        // whole shell (mouse busy circle, owner Dec 23).
        setSyncInfo((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      } catch { /* live web */ }
    } else if ((window as unknown as { offlineApp?: unknown }).offlineApp) {
      // Offline desktop without sync bridge (older build): still show
      // the Sync button beside Update so it is never hidden.
      // Change-only (mouse busy circle, owner Dec 23 — permanent
      // hal): this fallback used to set a FRESH object literal on
      // every poll, so the whole shell re-rendered every 15 s (2 s
      // with the popup open) even though the value never changes.
      // The bridge branch above already guards with JSON compare;
      // the fallback now keeps the current object once it matches.
      setSyncInfo((cur) =>
        cur && cur.autoSync === true && cur.intervalMinutes === 5 && cur.running === false &&
        cur.configured === false && cur.lastSyncAt === null && cur.pending === null && cur.role === "main"
          ? cur
          : { autoSync: true, intervalMinutes: 5, running: false, configured: false, lastSyncAt: null, pending: null, role: "main" },
      );
    }
  }, []);
  useEffect(() => {
    void refreshSync();
    const t = setInterval(() => void refreshSync(), syncOpen ? 2000 : 15000);
    return () => clearInterval(t);
  }, [refreshSync, syncOpen]);
  useEffect(() => {
    const bridge = (window as unknown as {
      offlineApp?: { onOpenSync?: (cb: () => void) => void };
    }).offlineApp;
    bridge?.onOpenSync?.(() => {
      setSyncMsg(null); setSyncReconnect(false); setSyncOpen(true);
      void refreshSync();
    });
  }, [refreshSync]);
  useEffect(() => {
    // Prefill the sync server field with the address the main
    // computer already uses/saved (host only, no scheme) — the
    // owner only types when he wants a different subdomain.
    if (!syncOpen) return;
    const host = (syncInfo?.serverUrl || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (host) setSyncServer((cur) => cur || host);
  }, [syncOpen, syncInfo?.serverUrl]);
  useEffect(() => {
    if (!syncOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setSyncMsg(null); setSyncReconnect(false); setSyncOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [syncOpen]);
  useEffect(() => {
    const bridge = (
      window as unknown as {
        offlineApp?: { version: () => Promise<string> };
      }
    ).offlineApp;
    if (bridge) {
      bridge.version().then(setAppVersion).catch(() => {});
    }
  }, []);
  const onUpdateClick = async () => {
    const bridge = (
      window as unknown as {
        offlineApp?: { checkForUpdates: () => Promise<boolean> };
      }
    ).offlineApp;
    if (bridge) {
      setUpdateBusy(true);
      try { await bridge.checkForUpdates(); } catch { /* dialog shows result */ }
      setUpdateBusy(false);
    } else {
      window.location.reload();
    }
  };
  // Compact retail header (owner order, Nov 30): retail-family
  // tenants get a shorter top bar, smaller header type and less
  // empty space under it. Restaurant/Desi/platform surfaces
  // never set this — their header stays byte-identical.
  const retailCompact = isRetailFamilyBusinessType(me?.businessType);
  // Owner Dec 21: Settings themes are soft with black text in
  // light mode, AND the header dark mode icon stays ("dark mode
  // bhi lagana tha"). Light/dark is each user's own choice on
  // this device (light by default); dark shows the owner-selected
  // theme's soft dark palette, light returns to that theme with
  // black text. Toggling never changes the owner's theme.
  const retailThemeKey = retailCompact
    ? retailThemeStorageKey(me?.tenant?.slug, me?.user?.email)
    : undefined;
  useEffect(() => {
    if (!retailCompact || !retailThemeKey) return;
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(retailThemeKey);
    } catch {
      /* storage blocked — light default applies */
    }
    applyTheme(resolveRetailTheme(stored));
  }, [retailCompact, retailThemeKey]);
  // Phase 4 (168): the caller's denied role-matrix modules, fetched
  // with the identity (retail family, non-owner only). Empty until
  // the fetch returns — the sidebar hiding is cosmetic only; the
  // APIs enforce the same denial server-side, so a denied entry
  // reached by URL still 403s.
  const [deniedModules, setDeniedModules] = useState<ReadonlySet<string>>(new Set());
  // Per-user permission ticks (Dec 9): null until loaded.
  const [myPermissions, setMyPermissions] = useState<ReadonlySet<string> | null>(null);
  // Sync popup gate (owner Dec 16): default owner only. Counter /
  // baaki roles see just the header Sync + Connected badge — the
  // badge is not clickable and the popup never renders for them.
  // The owner ticks "Sync connection popup" in Users to grant it.
  // Sync main only (owner Dec 16): counter system par Sync button
  // nahi, sirf chota dot badge. Popup sirf main computer par.
  const isCounterSystem = syncInfo?.role === "counter";
  const syncPopupAllowed =
    !isCounterSystem && canOpenSyncPopup(me?.role, myPermissions);
  useEffect(() => {
    if (syncOpen && !syncPopupAllowed) setSyncOpen(false);
  }, [syncOpen, syncPopupAllowed]);
  // Live header Sync (owner Dec 22): on the live site the owner
  // gets the same Sync popup — same categories/directions/auto/
  // interval. Settings save to the server and the offline main
  // adopts them on the next sync; newer change wins both ways.
  // Owner only; counters/other roles never see it on live.
  const [liveSyncOpen, setLiveSyncOpen] = useState(false);
  const [liveSync, setLiveSync] = useState<{
    settings: {
      syncEnabled: boolean; autoSync: boolean; intervalMinutes: number;
      categories: SyncCategorySettings;
      syncRequest?: { mode: string; requestedAt: string } | null;
    };
    settingsUpdatedAt: string | null;
    configured: boolean;
    connected?: boolean | null;
    deviceName: string | null;
    lastSyncAt: string | null;
    conflicts?: SyncConflictView[] | null;
  } | null>(null);
  const [liveSyncMsg, setLiveSyncMsg] = useState<string | null>(null);
  const isLiveOwnerSync =
    !syncInfo && retailCompact && me?.role === "owner";
  const refreshLiveSync = useCallback(async () => {
    try {
      const res = await fetch("/api/retail/settings/offline-sync", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const next = await res.json();
      setLiveSync((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    } catch { /* live sync status is best-effort in the header */ }
  }, []);
  useEffect(() => {
    if (!isLiveOwnerSync) return;
    void refreshLiveSync();
    const t = setInterval(() => void refreshLiveSync(), liveSyncOpen ? 15000 : 60000);
    return () => clearInterval(t);
  }, [isLiveOwnerSync, liveSyncOpen, refreshLiveSync]);
  const saveLiveSync = useCallback(async (settings: {
    syncEnabled: boolean; autoSync: boolean; intervalMinutes: number;
    categories: SyncCategorySettings;
    syncRequest?: { mode: string; requestedAt: string } | null;
  }) => {
    setLiveSync((cur) => (cur ? { ...cur, settings } : cur));
    try {
      const res = await fetch("/api/retail/settings/offline-sync", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings }),
      });
      if (!res.ok) throw new Error("save failed");
      const body = await res.json();
      setLiveSync((cur) =>
        cur
          ? { ...cur, settings: body.settings, settingsUpdatedAt: body.settingsUpdatedAt }
          : cur,
      );
      setLiveSyncMsg("Saved. The offline main computer will adopt these settings on the next sync.");
    } catch {
      setLiveSyncMsg("Could not save. Please check the internet and try again.");
      void refreshLiveSync();
    }
  }, [refreshLiveSync]);
  // Retail back arrow override (owner order, 9 Dec 2026): every
  // retail-family header back arrow is icon-only and toggles the
  // sidebar IN PLACE (no Dashboard/parent navigation). On a
  // sidebar-less page this override shows the normal sidebar for
  // the current page only and resets on navigation; Dashboard and
  // shared pages use the drawer/rail toggle in the event handler.
  const [retailSidebarShown, setRetailSidebarShown] = useState(false);
  // Mobile navigation drawer (Nov 2026): below lg the sidebar is an
  // off-canvas drawer (globals.css .mobile-nav-open rules) instead of
  // the desktop column. The hamburger in the sticky header opens it,
  // and the retail back arrow's event opens it too on phones — the
  // same "Open sidebar" behaviour as desktop, where the event shows
  // the normal column. Desktop is untouched: the drawer state is
  // only ever set on <lg viewports and the CSS only applies there.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarOpenTick, setSidebarOpenTick] = useState(0);
  const mobileNavTouchX = useRef<number | null>(null);
  useEffect(() => {
    setRetailSidebarShown(false);
    setMobileNavOpen(false);
    setSidebarOpenTick(0);
  }, [pathname]);
  useEffect(() => {
    const onToggleRetailSidebar = () => {
      // Owner order, 9 Dec 2026: every retail-family header back
      // arrow toggles the sidebar in place. Sidebar-less pages
      // flip their per-page override; Dashboard/shared pages flip
      // the mobile drawer or desktop collapsed rail. This is the
      // counter-consistent toggle: first click brings the sidebar,
      // next click puts it away again.
      if (!isRetailFamilyBusinessType(me?.businessType)) return;
      const mobile =
        typeof window !== "undefined" &&
        window.matchMedia("(max-width: 1023.5px)").matches;
      if (isRetailFullWidthRoute(pathname)) {
        if (mobile) {
          const next = !mobileNavOpen;
          setMobileNavOpen(next);
          setRetailSidebarShown(next);
        } else {
          setRetailSidebarShown((shown) => !shown);
          setMobileNavOpen(false);
        }
        return;
      }
      if (mobile) {
        setMobileNavOpen((open) => !open);
      } else {
        toggleSidebar();
        setSidebarOpenTick((tick) => tick + 1);
      }
    };
    window.addEventListener(
      RETAIL_TOGGLE_SIDEBAR_EVENT,
      onToggleRetailSidebar,
    );
    return () =>
      window.removeEventListener(
        RETAIL_TOGGLE_SIDEBAR_EVENT,
        onToggleRetailSidebar,
      );
  }, [pathname, me?.businessType, mobileNavOpen]);
  // Drawer housekeeping: Escape closes it; while open the page behind
  // cannot scroll (the drawer has its own scroll region).
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMobileNavOpen(false);
        setRetailSidebarShown(false);
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [mobileNavOpen]);
  // Sidebar-less retail-family pages (Xona full-parity, Nov 2026;
  // bakery /bakery/* included Nov 2026 — owner rule 10 Nov 2026):
  // the sidebar hides only once the business type has resolved
  // to a retail-family type (retail, bakery, department_store) —
  // fail-closed while the identity is unknown, so a
  // restaurant/Desi tenant never loses its sidebar to a
  // pathname-only rule. (Declared here, after `me`, because the
  // isWide block above runs before the state declarations.)
  const hideRetailSidebar =
    isRetailFamilyBusinessType(me?.businessType) &&
    isRetailFullWidthRoute(pathname) &&
    !retailSidebarShown;
  // Sidebar header toggle (owner report Nov 22 — the arrow opened
  // the sidebar once and then it would NOT close): on a sidebar-less
  // retail-family page the sidebar is shown only by the back-arrow
  // override, and the plain collapse toggle only shrank it to the
  // 75px rail — there was no way back to hidden. When the override
  // is showing an EXPANDED sidebar, "<" closes it back to hidden
  // (clears the override); when it is showing the collapsed rail,
  // ">" expands it as before (the normal toggle). Everywhere else
  // the button is the plain collapse toggle, exactly as before.
  const onSidebarToggle = () => {
    const retailFamily = isRetailFamilyBusinessType(me?.businessType);
    const mobile =
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 1023.5px)").matches;
    // In the mobile drawer this header button closes the drawer;
    // changing the desktop rail preference from a phone would be
    // invisible and confusing.
    if (retailFamily && mobile && mobileNavOpen) {
      setMobileNavOpen(false);
      setRetailSidebarShown(false);
      return;
    }
    const overrideShown =
      retailFamily &&
      isRetailFullWidthRoute(pathname) &&
      retailSidebarShown;
    if (
      overrideShown &&
      typeof document !== "undefined" &&
      document.documentElement.dataset.sidebar !== "collapsed"
    ) {
      setRetailSidebarShown(false);
      setMobileNavOpen(false);
      return;
    }
    toggleSidebar();
  };
  // "loading" until the first /api/me settles; "ready" once an identity
  // is in hand — live from the server OR from the boot identity cache
  // (offline boot); "failed" if the first fetch fails with no cache to
  // fall back on (the shell then falls back to the fail-closed
  // core-only nav). Refetches on navigation never return to "loading",
  // so the skeleton appears at most once.
  const [meStatus, setMeStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  // Offline state (owner's requirement, 18 Oct 2026): whenever the
  // network is known to be down the shell says so in a strip under
  // the top bar — the POS keeps working, sales queue on the device.
  const [offline, setOffline] = useState(false);
  // Which offline the strip names (false-offline fix, 25 Oct 2026):
  // "browser" when the browser itself reports offline, "server"
  // when the browser is online but the server did not answer after
  // retries. The device is never blamed for the server's silence.
  const [offlineKind, setOfflineKind] = useState<OfflineKind | null>(null);
  // A device-local (offline) PIN unlock is waiting for its one online
  // confirmation: the server still shows pinVerified=false while a
  // local-unlock flag exists on this device.
  const [pinConfirm, setPinConfirm] = useState(false);
  // The server has told us the sign-in session is over (401) while
  // this device still holds local work (an open till session,
  // unsynced sales, a PIN verifier). The local scaffolding is
  // PRESERVED in that case (see refreshMe) — this flag drives the
  // "session ended" strip instead of a silent wipe + login wall.
  const [sessionExpired, setSessionExpired] = useState(false);
  const meReadyRef = useRef(false);
  const bootedFromCacheRef = useRef(false);
  const offlineRef = useRef(false);
  useEffect(() => {
    offlineRef.current = offline;
  }, [offline]);
  // Sustained-failure streak (owner Dec 13 ~22:26: "server not
  // reach b bar bar araha h" on a healthy server): one failed
  // probe never raises the banner; consecutive failures do.
  // Success resets the streak and clears the banner at once.
  const probeFailuresRef = useRef(0);
  const probeFirstFailureAtRef = useRef<number | null>(null);
  // Single-flight + recent-success throttle (owner Dec 15 18:46,
  // banner bar bar while net on): navigation, focus, mount and the
  // watchdog all called refreshMe at once, so two CONCURRENT failed
  // probes declared "sustained" instantly, and a stale probe could
  // fail after a newer one succeeded and re-raise the banner.
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const lastMeSuccessAtRef = useRef(0);
  const reprobeTimerRef = useRef<number | null>(null);
  const browserOfflineTimerRef = useRef<number | null>(null);

  const applyLiveMe = useCallback((d: {
    tenant?: { id?: string; name: string; slug: string } | null;
    user?: { id?: string; full_name: string; email: string } | null;
    pinVerified?: boolean;
    role?: unknown;
    features?: unknown;
    subscription?: SubscriptionBadge | null;
    businessType?: unknown;
  }) => {
    setMe({
      tenant: d.tenant ?? null,
      user: d.user ?? null,
      pinVerified: Boolean(d.pinVerified),
      role: typeof d.role === "string" ? d.role : null,
      features: coerceFeatureSet(d.features),
      businessType: resolveBusinessTypeOrNull(d.businessType),
      subscription: d.subscription ?? null,
    });
    setMeStatus("ready");
    meReadyRef.current = true;
    probeFailuresRef.current = 0;
    probeFirstFailureAtRef.current = null;
    lastMeSuccessAtRef.current = Date.now();
    if (reprobeTimerRef.current !== null) {
      window.clearTimeout(reprobeTimerRef.current);
      reprobeTimerRef.current = null;
    }
    setOffline(false);
    setOfflineKind(null);
    setSessionExpired(false);
    // Refresh the boot cache at every server-confirmed identity: the
    // next outage boots with THIS user/role/features, not a stale
    // ones ("data update hota rahe" applies to the shell too).
    // The mapping lives in lib/boot-identity (saveMeAsBootIdentity)
    // so the login page's sign-in save can never drift from it.
    saveMeAsBootIdentity(bootStorage, d);
    if (d.pinVerified) {
      // The server itself confirms the unlock — any device-local
      // unlock state is fully superseded.
      clearLocalUnlock(pinStorage);
      setPinConfirm(false);
    } else if (getLocalUnlock(pinStorage)) {
      // A local (offline) unlock happened on this device but the
      // server has not confirmed it (the in-memory PIN hand-off was
      // lost, e.g. the browser restarted). Nothing is forced — the
      // server's own page gates bounce gated navigations to /pin —
      // but the strip makes the one remaining step visible.
      setPinConfirm(true);
    }
  }, []);

  // Render the shell from the device's last-known identity, if one
  // is cached and no identity is in hand yet. Returns whether an
  // identity is now in hand. This runs BEFORE any network wait: the
  // shell must never sit on its loading skeleton while a fetch
  // pends — on a half-dead connection (WiFi up, internet gone) a
  // bare fetch can hang for minutes, and a till that "looks broken"
  // is broken to the cashier standing at it (owner's live report,
  // 21 Oct 2026). The live fetch in refreshMe still revalidates and
  // replaces the cached identity the moment it answers.
  const applyCachedIdentity = useCallback((): boolean => {
    if (meReadyRef.current) return true;
    const cached = loadBootIdentity(bootStorage);
    if (!cached) return false;
    const unlock = getLocalUnlock(pinStorage);
    setMe({
      tenant: cached.tenant
        ? { name: cached.tenant.name, slug: cached.tenant.slug }
        : null,
      user: cached.user
        ? { full_name: cached.user.full_name, email: cached.user.email }
        : null,
      pinVerified:
        cached.pinVerified ||
        Boolean(
          unlock &&
            cached.user?.id &&
            unlock.userId === cached.user.id,
        ),
      role: cached.role,
      features: coerceFeatureSet(cached.features),
      businessType: resolveBusinessTypeOrNull(cached.businessType),
      subscription:
        (cached.subscription as SubscriptionBadge | null) ?? null,
    });
    setMeStatus("ready");
    meReadyRef.current = true;
    bootedFromCacheRef.current = true;
    return true;
  }, []);

  const refreshMeRef = useRef<() => Promise<void>>(async () => {});
  const refreshMeInner = useCallback(async () => {
    // Recent-success throttle: identity was just proven, the banner
    // is down and no failure streak is open — navigation/focus
    // hints inside 45 s need no new probe.
    if (
      meReadyRef.current &&
      !offlineRef.current &&
      probeFailuresRef.current === 0 &&
      Date.now() - lastMeSuccessAtRef.current < 45000
    ) {
      return;
    }
    // Cache first — the network only ever REPLACES this identity.
    applyCachedIdentity();
    try {
      // Bounded wait, RETRIED (false-offline fix, 25 Oct 2026): one
      // slow /api/me — a 4 s timeout against a starved server —
      // used to park the whole shell on "You're offline" while the
      // device had internet. Three attempts with backoff; only
      // sustained unreachability declares offline, and the kind
      // names the true cause (browser offline vs server silent).
      const r = await fetchWithRetries(
        "/api/me",
        {},
        { attempts: 3, timeoutMs: ME_FETCH_TIMEOUT_MS },
      );
      if (r.status === 401) {
        // The server says the sign-in session is over. What happens
        // next depends on what this DEVICE still holds
        // (lib/local-session.ts):
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          // A "verdict" that arrives while the browser itself
          // reports offline is not acted on: half-dead links and
          // middleboxes can manufacture responses, and the local
          // session must survive an offline reload regardless.
          // No instant banner: the browser-offline grace timer
          // names it only if the device stays offline.
          return;
        }
        if (hasLocalTillStake(deviceSessionStorage)) {
          // The device holds an open till session, unsynced sales
          // or the PIN verifier. The local scaffolding is PRESERVED
          // — wiping it (the old behaviour) stranded the cashier on
          // a login page an offline device cannot use, with the
          // till's own state orphaned on the device. Preservation
          // grants no server access: the cookie is dead and every
          // API call keeps failing until a real sign-in; it only
          // keeps the offline till usable and the way back in
          // (login page resume card, PIN pad) intact. The outbox
          // is, as always, never touched.
          setSessionExpired(true);
          if (meReadyRef.current) {
            window.location.assign("/login");
            return;
          }
          setMeStatus((s) => (s === "loading" ? "failed" : s));
          return;
        }
        // No local work to protect: the clean sign-out. The boot
        // caches belong to the dead session — clear them and let
        // the login page take over.
        clearBootIdentity(bootStorage);
        clearLocalUnlock(pinStorage);
        if (meReadyRef.current) {
          window.location.assign("/login");
          return;
        }
        setMeStatus((s) => (s === "loading" ? "failed" : s));
        return;
      }
      if (!r.ok) throw new Error(`me ${r.status}`);
      const d = await r.json();
      if (d) applyLiveMe(d);
      // Phase 4 (168): the role matrix, for retail-family
      // non-owners — the sidebar hides denied modules. Owners and
      // restaurant tenants get an empty set (owners are never
      // restricted; the endpoint 403s for non-retail tenants).
      if (d && isRetailFamilyBusinessType(d.businessType) && d.role && d.role !== "owner") {
        fetch("/api/retail/roles/my-permissions")
          .then((pr) => (pr.ok ? pr.json() : null))
          .then((pd) => {
            if (pd && Array.isArray(pd.deniedModules)) {
              setDeniedModules(new Set(pd.deniedModules as string[]));
            }
            if (pd && Array.isArray(pd.permissions)) {
              setMyPermissions(new Set(pd.permissions as string[]));
            }
          })
          .catch(() => {});
      } else {
        setDeniedModules(new Set());
        setMyPermissions(null);
      }
    } catch {
      // The server did not answer after retries (or a 5xx): the
      // cached identity applied above stands; with none, fail
      // closed to the core nav — NEVER a dead shell, NEVER an
      // eternal skeleton. The strip names the true cause: the
      // browser offline, or the server silent while the browser
      // is online (false-offline fix, 25 Oct 2026).
      if (!meReadyRef.current) {
        setMeStatus((s) => (s === "loading" ? "failed" : s));
      }
      // Confirm reachability with the lightweight health probe
      // before counting this failure at all: /api/me does DB work
      // and can time out / 5xx while the server is answering fine
      // (owner Dec 15 18:46 — banner while net was on). If health
      // answers, the server IS reachable: clear any banner/streak
      // and never name it unreachable for an identity hiccup.
      try {
        const h = await fetchWithRetries(
          "/api/health",
          { cache: "no-store" },
          { attempts: 2, timeoutMs: 3000 },
        );
        if (h.ok) {
          probeFailuresRef.current = 0;
          probeFirstFailureAtRef.current = null;
          setOffline(false);
          setOfflineKind(null);
          return;
        }
      } catch {
        /* health silent too — count the failure below */
      }
      // Sustained failure only: 3 consecutive failed probes AND
      // 20 s of silence (lib/connectivity). A single slow poll, a
      // deploy-swap 502, or a burst of concurrent failures shows
      // nothing; confirming re-probes keep running until success.
      const verdict = recordProbeFailure(
        probeFailuresRef.current,
        probeFirstFailureAtRef.current,
      );
      probeFailuresRef.current = verdict.failures;
      probeFirstFailureAtRef.current = verdict.firstFailureAt;
      if (verdict.declare) {
        setOffline(true);
        setOfflineKind(
          classifyUnreachable(
            typeof navigator !== "undefined" && navigator.onLine === false,
          ),
        );
      }
      if (reprobeTimerRef.current === null) {
        reprobeTimerRef.current = window.setTimeout(() => {
          reprobeTimerRef.current = null;
          void refreshMeRef.current();
        }, OFFLINE_REPROBE_MS);
      }
    }
  }, [applyLiveMe, applyCachedIdentity]);

  // Single-flight: every trigger (navigation, focus, online hint,
  // watchdog, re-probe) shares ONE in-flight probe.
  const refreshMe = useCallback(() => {
    if (refreshInFlightRef.current) return refreshInFlightRef.current;
    const p = refreshMeInner().finally(() => {
      if (refreshInFlightRef.current === p) {
        refreshInFlightRef.current = null;
      }
    });
    refreshInFlightRef.current = p;
    return p;
  }, [refreshMeInner]);

  refreshMeRef.current = refreshMe;
  useEffect(() => {
    if (bare) return;
    void refreshMe();
    // Keep the SW pages cache warm for THIS route (lib/page-
    // cache.ts): soft navigations never produce a document the
    // worker could record on its own.
    void cacheCurrentDocument();
  }, [bare, pathname, refreshMe]);

  // Connectivity: when the link drops, say so; when it returns,
  // first let a locally-unlocked PIN be confirmed by the server
  // (lib/local-pin keeps it in the browser session only), then
  // revalidate the identity — the server's word replaces the
  // cache's.
  //
  // The browser's "online" event is treated as a HINT, never the
  // only trigger: on a page that was itself served by the service
  // worker while offline, the event can be delayed or never
  // delivered even though navigator.onLine already reads true
  // (proven on the local rig — the offline strip stayed up while
  // onLine was true, and a manual event dispatch upgraded the PIN
  // instantly). So the same routine also runs on focus / tab
  // visibility, and a slow watchdog retries it while the shell
  // believes it is offline or a PIN confirmation is outstanding.
  // The routine only ever acts when the browser reports online.
  useEffect(() => {
    if (bare) return;
    let inFlight = false;
    const handleOnline = () => {
      if (inFlight) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      inFlight = true;
      // No optimistic clear (Dec 13 flap fix): the banner/pill
      // clear only when the probe actually succeeds
      // (applyLiveMe) — clearing on every focus/online hint and
      // re-raising on the failed probe was the flap cycle.
      if (browserOfflineTimerRef.current !== null) {
        window.clearTimeout(browserOfflineTimerRef.current);
        browserOfflineTimerRef.current = null;
      }
      void (async () => {
        try {
          await attemptServerPinUpgrade(pinStorage, sessionPinStorage);
          await refreshMe();
        } finally {
          inFlight = false;
        }
      })();
    };
    const onOffline = () => {
      // Grace period: a Wi-Fi blip that recovers inside it
      // never shows the banner (Dec 13 flap fix).
      if (browserOfflineTimerRef.current !== null) return;
      browserOfflineTimerRef.current = window.setTimeout(() => {
        browserOfflineTimerRef.current = null;
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          setOffline(true);
          setOfflineKind("browser");
        }
      }, OFFLINE_BROWSER_GRACE_MS);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") handleOnline();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", handleOnline);
    document.addEventListener("visibilitychange", onVisible);
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      onOffline();
    } else {
      // Already online at mount: an offline unlock earlier in this
      // page session may be waiting for its server confirmation.
      handleOnline();
    }
    const watchdog = window.setInterval(() => {
      if (typeof navigator === "undefined" || navigator.onLine === false) return;
      if (
        offlineRef.current ||
        probeFailuresRef.current > 0 ||
        hasPendingPin(sessionPinStorage)
      )
        handleOnline();
    }, 15000);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", handleOnline);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(watchdog);
      if (browserOfflineTimerRef.current !== null) {
        window.clearTimeout(browserOfflineTimerRef.current);
        browserOfflineTimerRef.current = null;
      }
    };
  }, [bare, refreshMe]);

  // Self-heal a failed session fetch on a flaky link: the first
  // /api/me races the till's boot storm on slow connections and can
  // lose to its own bounded wait. Rather than sitting on the
  // fail-closed core shell until an unrelated trigger revalidates,
  // retry a few times with backoff — a live verdict (ready, or the
  // preserved-session 401 path) stops the loop.
  const meRetryRef = useRef(0);
  useEffect(() => {
    if (bare) return;
    if (meStatus === "ready") {
      meRetryRef.current = 0;
      return;
    }
    if (meStatus !== "failed" || sessionExpired) return;
    // Keep retrying (backoff capped): with the business type
    // unknown the nav is fail-closed skeleton, so giving up
    // after 3 tries left the counter with no menu at all — and
    // the old fail-open core was the restaurant leakage.
    const delay = [2000, 5000, 12000][meRetryRef.current] ?? 15000;
    meRetryRef.current += 1;
    const t = window.setTimeout(() => {
      void refreshMe();
    }, delay);
    return () => window.clearTimeout(t);
  }, [bare, meStatus, sessionExpired, refreshMe]);

  // Brand colour — whole-dashboard theming (owner correction,
  // 19 Oct 2026). For a desi_restaurant tenant with a colour saved
  // (Settings → Display), the shell publishes the palette as
  // --brand-* variables on <html> (lib/brand-theme.ts; the palette
  // itself is lib/brand-color.ts) and every brand surface in the
  // app follows — sidebar, buttons, tabs, the Pay button. The
  // variables' defaults in globals.css are today's emerald
  // literals, so a tenant with NO colour saved renders exactly as
  // before — this block then resolves null and sets nothing.
  const [brandColor, setBrandColor] = useState<string | null>(null);
  // Color scheme (schema 199, owner order 8 Dec 2026): the owner
  // builds the light + dark scheme himself in Settings -> System
  // Configuration; the shell applies it per mode over the
  // brand-colour derivation (see the applier effect below). null =
  // no custom scheme (the current Alkareem look).
  const [colorScheme, setColorScheme] = useState<ColorSchemeValue | null>(
    null,
  );
  useEffect(() => {
    if (bare) return;
    // Desi tenants (045) and — since the Alkareem branding order
    // (6 Dec 2026) — retail-family tenants theme from a saved
    // brand colour. Everyone else resolves null and sets nothing.
    if (
      meStatus !== "ready" ||
      (me?.businessType !== "desi_restaurant" &&
        !isRetailFamilyBusinessType(me?.businessType))
    ) {
      setBrandColor(null);
      setColorScheme(null);
      return;
    }
    const slug = me.tenant?.slug ?? null;
    // On-device fallbacks first (instant paint + offline boot):
    // this shell's own cache, then the till's offline snapshot —
    // the same settings payload the till already keeps.
    const cached =
      loadCachedBrandColor(bootStorage, slug) ??
      readTillSnapshotBrandColor(bootStorage);
    if (cached) setBrandColor(akBrandColor(slug, cached));
    const cachedScheme = loadCachedColorScheme(bootStorage, slug);
    if (cachedScheme) setColorScheme(akColorScheme(slug, cachedScheme));
    let cancelled = false;
    void (async () => {
      try {
        // The same channel the till uses: /api/settings/general
        // carries brand_color (and, for desi + retail-family,
        // color_scheme) for the tenant. Roles the endpoint
        // refuses (kitchen, rider) keep the cached colour.
        const r = await fetch("/api/settings/general");
        if (!r.ok) return;
        const d = (await r.json()) as {
          settings?: { brand_color?: unknown; color_scheme?: unknown };
        };
        if (cancelled) return;
        const live =
          typeof d.settings?.brand_color === "string"
            ? d.settings.brand_color
            : null;
        const akLive = akBrandColor(slug, live);
        setBrandColor(akLive);
        saveCachedBrandColor(bootStorage, slug, akLive);
        const liveScheme = akColorScheme(
          slug,
          parseColorScheme(d.settings?.color_scheme),
        );
        setColorScheme(liveScheme);
        saveCachedColorScheme(bootStorage, slug, liveScheme);
      } catch {
        /* offline — the cached colour (if any) already applied */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bare, meStatus, me?.businessType, me?.tenant?.slug]);

  const themeMode = useAppTheme();
  useEffect(() => {
    if (bare) return;
    // The listener MUST attach even when no scheme/brand is saved yet
    // (vars null below): otherwise a save from the Color Scheme card
    // fires into the void and the app never repaints (staging drive,
    // 8 Dec 2026 — Royal Blue saved to API + DB, --brand-solid stayed
    // the CSS default). The old code returned before addEventListener
    // whenever vars was null, i.e. exactly the baseline state.
    const onChange = (e: Event) => {
      const next = akColorScheme(
        me?.tenant?.slug,
        parseColorScheme((e as CustomEvent).detail),
      );
      setColorScheme(next);
      saveCachedColorScheme(bootStorage, me?.tenant?.slug ?? null, next);
    };
    window.addEventListener(COLOR_SCHEME_CHANGED_EVENT, onChange);
    // The color scheme wins when it carries this mode; otherwise
    // the existing brand-colour derivation applies (a light-only
    // scheme never repaints dark mode, and a tenant with no scheme
    // renders exactly as before). The scheme's variables are a
    // superset of the brand derivation's, so the same cleanup
    // removes whichever set was applied.
    const vars =
      resolveColorSchemeVars({
        businessType: me?.businessType,
        colorScheme,
        brandColor,
        mode: themeMode,
        tenantSlug: me?.tenant?.slug,
      }) ??
      resolveBrandTheme({
        businessType: me?.businessType,
        brandColor,
        mode: themeMode,
      });
    if (!vars) {
      return () =>
        window.removeEventListener(COLOR_SCHEME_CHANGED_EVENT, onChange);
    }
    const root = document.documentElement;
    const names = Object.keys(vars);
    for (const name of names) root.style.setProperty(name, vars[name]);
    // Re-apply immediately when the Color Scheme card saves or
    // resets (no reload): the card fires this event with the new
    // scheme in the detail.
    return () => {
      window.removeEventListener(COLOR_SCHEME_CHANGED_EVENT, onChange);
      for (const name of names) root.style.removeProperty(name);
    };
  }, [bare, me?.businessType, me?.tenant?.slug, brandColor, colorScheme, themeMode]);

  // Per-tenant branding (lib/tenant-branding.ts; owner order
  // 6 Dec 2026): a branded tenant (cashcarry → Alkareem Cash and
  // Carry) shows its own logo/name lockup, browser title and
  // favicon. No registry entry → null → every surface renders
  // exactly as before.
  const tenantBranding = getTenantBranding(me?.tenant?.slug);
  useEffect(() => {
    if (bare || !tenantBranding) return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.type = "image/png";
    link.href = tenantBranding.iconSrc;
  }, [bare, tenantBranding]);
  // The tab title needs a stronger hand: the layout metadata
  // renders its own <title> FIRST in <head> (document.title reads
  // the first one) and Next re-applies it after hydration and on
  // re-renders, so one-shot writes lose. Watch <head> and
  // re-assert whenever the title drifts (a same-value write is a
  // no-op, so the observer cannot loop).
  useEffect(() => {
    if (bare || !tenantBranding) return;
    const apply = () => {
      if (document.title !== tenantBranding.displayName) {
        document.title = tenantBranding.displayName;
      }
    };
    apply();
    const obs = new MutationObserver(apply);
    obs.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => obs.disconnect();
  }, [bare, tenantBranding]);

  // The header date is client-only (waiter stale-date, Oct 25
  // 2026): the server renders in UTC, so SSR stamped "Saturday,
  // 24 October" while the browser stood on Sunday the 25th in PKT
  // — the screenshot caught the pre-hydration render. The client
  // fills it in after mount; the server renders nothing rather
  // than a wrong day.
  // These two hooks MUST sit above the `if (bare) return` below:
  // they used to sit below it, so navigating from a bare page
  // (/login, /pin) to a shelled page rendered MORE hooks than the
  // previous render — React #310, first load after login+PIN
  // crashed 12/12 (Oct 25, 2026). Bare pages never read `today`.
  const [today, setToday] = useState("");
  useEffect(() => {
    // Karachi business day, refreshed — the old code computed it
    // once at mount with the browser's local zone, so a till left
    // open past midnight still showed yesterday (Nov 2026 fix:
    // the header read Friday 13 Nov at 04:12 PKT on 14 Nov).
    const refresh = () =>
      setToday(
        new Date().toLocaleDateString("en-PK", {
          timeZone: "Asia/Karachi",
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        }),
      );
    refresh();
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, []);

  // Sidebar scroll restore (owner order 8 Dec 2026, live repro:
  // Movement History se back karke Stock khola to sidebar top par
  // chala gaya tha, Stock tab dobara scroll karke dhoondna para).
  // The <nav> remounts whenever the sidebar hides/shows (every
  // retail page except the Dashboard hides it on entry), so its
  // scrollTop resets to 0 unless saved + restored. The position
  // is saved on scroll (rAF-throttled) and restored whenever the
  // nav (re)mounts or its content settles; the active item is then
  // scrolled into view if it is still outside the viewport, so the
  // tab the user is on is always visible. While Find is filtering
  // the list the restore stays out of the way.
  //
  // Back-return place (owner order 8 Dec 2026 ~19:52, Prices
  // screenshot): "back krny sy usi tab m active rahu ... dashboard
  // arrow pr click kru to dashboard k start m pohnch jta hu phr
  // scroll krna prta h". Saved-scroll restore alone misses every
  // tab opened via Find / a dashboard card / a direct link (no
  // saved position, or Find filtering clamped it away). So the
  // legacy labelled back records the tab being left (rememberBackReturn in
  // ui.tsx) and ANY arrival from another tab is tracked here;
  // on landing the came-from tab's sidebar item is made visible
  // + highlighted, and a back-pill landing also restores the
  // page's own content scroll. The saved place still wins when
  // it already shows the came-from tab.
  // NOTE (Rules of Hooks, React #310, Oct 25 2026): these hooks
  // MUST sit above the `if (bare) return` below — on /login and
  // /pin the shell returns bare, and a hook below the return
  // renders more hooks on the next page and crashes React. The
  // gate uses meStatus directly because navLoading is declared
  // below the bare return.
  const navScrollRef = useRef<HTMLElement | null>(null);
  const navScrollSaveQueued = useRef(false);
  const prevPathnameRef = useRef<string | null>(null);
  const cameFromRef = useRef<string | null>(null);
  const [lastVisitedHref, setLastVisitedHref] = useState<string | null>(null);
  // Retail 13-group menu (owner order 16 Dec 2026): collapsible
  // group headers, roz ka kaam upar, open choices persisted on the
  // device. Hooks sit above the bare return (React #310 rule).
  const [retailGroupState, setRetailGroupState] = useState<
    Partial<Record<RetailNavGroupId, boolean>>
  >({});
  useEffect(() => {
    try {
      setRetailGroupState(
        parseRetailNavGroupState(
          window.localStorage.getItem(RETAIL_NAV_GROUPS_STORAGE_KEY),
        ),
      );
    } catch {
      /* storage blocked — defaults rule */
    }
  }, []);
  const toggleRetailGroup = (id: RetailNavGroupId, open: boolean) => {
    // Accordion (owner Dec 22, 2026): dusra dropdown open karein
    // to pichla close ho — opening one group closes all others.
    const next = accordionRetailNavGroupState(id, open);
    setRetailGroupState(next);
    try {
      window.localStorage.setItem(
        RETAIL_NAV_GROUPS_STORAGE_KEY,
        JSON.stringify(next),
      );
    } catch {
      /* best-effort */
    }
  };
  // Owner Dec 16: "Menu groups default close click submenu
  // neeche" — all groups closed by default; clicking a header
  // expands its submenu below it. The group holding the current
  // page auto-opens on navigation so the user sees where they
  // are — EXCEPT home/dashboard, where the default state is
  // every group closed (arriving there resets the menu; a click
  // afterwards still opens a group by hand).
  useEffect(() => {
    if (me?.businessType !== "retail" && me?.businessType !== "bakery") return;
    if (pathname === "/" || pathname === "/retail/dashboard") {
      setRetailGroupState((prev) =>
        Object.keys(prev).length === 0 ? prev : {},
      );
      return;
    }
    const id = retailNavGroupForHref(pathname);
    // Active page's group stays open — alone (accordion): every
    // other group closes on navigation.
    setRetailGroupState((prev) =>
      prev[id] === true &&
      Object.values(prev).filter(Boolean).length === 1
        ? prev
        : { [id]: true },
    );
  }, [pathname, me?.businessType]);
  // AK shell (owner order 16 Dec 2026): the cashcarry tenant — live
  // slug or the offline local/LAN hostname — carries .ak-shell so
  // globals.css paints the AK red/gold scheme (green sirf Cash+).
  const [akHost, setAkHost] = useState(false);
  useEffect(() => {
    setAkHost(!!getTenantBrandingByHostname(window.location.hostname));
  }, []);
  const saveNavScrollTop = (scrollTop: number) => {
    // While Find filters the list its height collapses and the
    // browser clamps scrollTop — saving that clamp would destroy
    // the owner's real place. Filtered scrolling is not saved.
    if (navQuery !== "") return;
    if (navScrollSaveQueued.current) return;
    navScrollSaveQueued.current = true;
    requestAnimationFrame(() => {
      navScrollSaveQueued.current = false;
      writeSidebarNavScroll(scrollTop);
    });
  };
  // Track the tab being left on every navigation; clear a stale
  // Find filter so the full sidebar (and the came-from tab) is
  // what greets the owner on landing.
  useEffect(() => {
    const prev = prevPathnameRef.current;
    if (prev !== null && prev !== pathname) {
      cameFromRef.current = prev;
      if (navQuery !== "") setNavQuery("");
    }
    prevPathnameRef.current = pathname;
    // navQuery is read for the clear only; re-running on typing
    // would re-record cameFrom. Pathname changes drive this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  // Save each page's content scroll so a legacy back landing can
  // restore the exact place (dashboard start complaint above).
  // Retail pages scroll inside .retail-scroll (the fit-layout
  // region), not the window — capture-phase listening sees both;
  // only the page scroller (or the window when there is none)
  // counts, never the sidebar nav or an inner list.
  useEffect(() => {
    if (
      pathname === "/login" ||
      pathname === "/pin" ||
      pathname.startsWith("/store") ||
      pathname === "/retail/counter/display"
    ) {
      return;
    }
    let queued = false;
    const onScroll = (e: Event) => {
      // After a navigation the browser scrolls to top; that event
      // must not overwrite the page just left (its listener is
      // still attached until effects re-run).
      if (window.location.pathname !== pathname || queued) return;
      const scroller = document.querySelector(".retail-scroll");
      if (scroller ? e.target !== scroller : e.target !== document) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (window.location.pathname !== pathname) return;
        const el = document.querySelector(".retail-scroll");
        writePageScroll(
          pathname,
          el instanceof HTMLElement ? el.scrollTop : window.scrollY,
        );
      });
    };
    document.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () =>
      document.removeEventListener("scroll", onScroll, { capture: true });
  }, [pathname]);
  useEffect(() => {
    if (meStatus === "loading" || navQuery !== "") return;
    // Legacy back landing: restore the page's content scroll FIRST
    // and independently of the sidebar — most retail tabs hide
    // the sidebar, so gating this on the nav existing would skip
    // it exactly where it matters (drive Dec 8: Prices content
    // saved 800, restored 0). Async content grows the page, so
    // retry briefly; never fight a scroll already past the place.
    const backReturn = readBackReturn();
    const backLanding = backReturn !== null && backReturn.to === pathname;
    if (backLanding) {
      const y = readPageScroll(pathname);
      if (y > 0) {
        const restore = () => {
          if (window.location.pathname !== pathname) return;
          const el = document.querySelector(".retail-scroll");
          if (el instanceof HTMLElement) {
            if (el.scrollTop < y - 4) el.scrollTop = y;
          } else if (window.scrollY < y - 4) {
            window.scrollTo(0, y);
          }
        };
        requestAnimationFrame(restore);
        window.setTimeout(restore, 250);
        window.setTimeout(restore, 700);
      }
      clearBackReturn();
    }
    const nav = navScrollRef.current;
    if (!nav) return;
    const saved = clampSidebarNavScroll(
      readSidebarNavScroll(),
      nav.scrollHeight,
      nav.clientHeight,
    );
    if (saved > 0) {
      // The owner's saved place wins (drive Dec 8 ~14:42: restoring
      // 300 then scrolling the Dashboard active item into view
      // dragged the nav back up to 85 with Stock off-screen — the
      // exact complaint this feature exists to fix).
      nav.scrollTop = saved;
    }
    // Came-from tab: the legacy back record wins; any other
    // arrival (sidebar link, browser back) uses the tracked
    // previous tab. Consumed once handled so later Find typing
    // never re-scrolls the nav under the owner.
    const cameFrom = backLanding ? backReturn.from : cameFromRef.current;
    let handledCameFrom = false;
    if (cameFrom && cameFrom !== pathname) {
      const hrefs = [...nav.querySelectorAll("a[href]")].map((a) =>
        a.getAttribute("href"),
      ).filter((h): h is string => h !== null);
      const href = matchNavHref(cameFrom, hrefs);
      const el = href
        ? nav.querySelector(`a[href="${href}"]`)
        : null;
      if (href && el instanceof HTMLElement) {
        handledCameFrom = true;
        setLastVisitedHref(href);
        const navRect = nav.getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        if (!isElementVisibleInScrollParent(rect, navRect)) {
          // Centre the came-from tab in the nav viewport by
          // moving only the nav (scrollIntoView could also move
          // the window). This is the "usi tab m active rahu"
          // landing: no scroll hunting from the top.
          nav.scrollTop +=
            rect.top - navRect.top - (nav.clientHeight - rect.height) / 2;
          writeSidebarNavScroll(nav.scrollTop);
        }
      }
    }
    // When the owner opens the sidebar in place with the back
    // arrow (or mobile drawer), the current tab must be visible
    // and active. The saved scroll position still wins whenever
    // it already shows that tab; only an off-screen active tab
    // moves the nav, and the new place is saved.
    const openedInPlace =
      retailSidebarShown || mobileNavOpen || sidebarOpenTick > 0;
    if (openedInPlace || (saved === 0 && !handledCameFrom)) {
      const active = nav.querySelector('[data-active="true"]');
      if (active instanceof HTMLElement) {
        const navRect = nav.getBoundingClientRect();
        const rect = active.getBoundingClientRect();
        if (!isElementVisibleInScrollParent(rect, navRect)) {
          nav.scrollTop +=
            rect.top - navRect.top - (nav.clientHeight - rect.height) / 2;
          writeSidebarNavScroll(nav.scrollTop);
        }
      }
    }
    cameFromRef.current = null;
  }, [
    pathname,
    meStatus,
    hideRetailSidebar,
    navQuery,
    retailSidebarShown,
    mobileNavOpen,
    sidebarOpenTick,
  ]);

  if (bare) return <>{children}</>;

  const navLoading = meStatus === "loading" || (meStatus === "failed" && !me?.businessType);

  // Subscription expiry warning (owner's policy, 12 Oct 2026:
  // WARNING ONLY — never lock anything). A slim strip under the top
  // bar, shown ONLY to the tenant owner and ONLY when the derived
  // status is expiring / expired / cancelled. It never blocks,
  // overlays, redirects or disables anything; /api/me only attaches
  // the summary for owners, and no API reads subscription state to
  // refuse work. Active, open-ended or no subscription → no strip.
  const subWarning = (() => {
    const sub = me?.role === "owner" ? me.subscription : null;
    if (!sub || sub.status === "active") return null;
    const fmtDate = (iso: string) =>
      new Date(`${iso}T00:00:00`).toLocaleDateString("en-PK", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    if (sub.status === "expiring" && sub.endsOn) {
      const days = subscriptionDaysText(sub);
      return {
        cls: "border-amber-500/25 bg-amber-500/[0.08] text-amber-200",
        iconCls: "text-amber-300",
        text: isDemoMode() ? "Demo bakery — sample data only. The demo resets every night." : `Your AsanTech subscription ends on ${fmtDate(sub.endsOn)}${days ? ` (${days.toLowerCase()})` : ""}. Please contact AsanTech to renew — everything keeps working.`,
      };
    }
    if (sub.status === "expired" && sub.endsOn) {
      return {
        cls: "border-red-500/25 bg-red-500/[0.07] text-red-200",
        iconCls: "text-red-300",
        text: isDemoMode() ? "Demo bakery — sample data only. The demo resets every night." : `Your AsanTech subscription ended on ${fmtDate(sub.endsOn)}. Please contact AsanTech to renew — everything keeps working.`,
      };
    }
    if (sub.status === "cancelled") {
      return {
        cls: "border-line bg-raised/60 text-muted",
        iconCls: "text-faint",
        text: isDemoMode() ? "Demo bakery — sample data only. The demo resets every night." : "Your AsanTech subscription was cancelled. Please contact AsanTech to renew — everything keeps working.",
      };
    }
    return null;
  })();

  const displayName =
    me?.user?.full_name === "Demo Owner"
      ? "Owner"
      : me?.user?.full_name === "Demo Cashier"
        ? "Counter 1"
        : me?.user?.full_name;
  const initials = (displayName ?? "?")
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const navLink = (
    item: (typeof NAV)[number] & { parentShort?: string; parentLabel?: string },
  ) => {
    const active = isActive(pathname, item.href);
    // Back-return landing (owner Dec 8 ~19:52): the tab just left
    // stays highlighted so the owner sees where he was.
    const lastVisited = !active && item.href === lastVisitedHref;
    const I = item.icon;
    // Inner-tab hits (7 Dec 2026) carry the parent's short tag —
    // "Payroll", "Reports", "Stock", "Settings" — so the user sees
    // WHERE the hit lives before clicking it.
    const parentTag = item.parentShort ? (
      <span
        className="ml-auto shrink-0 rounded-full bg-inset px-1.5 py-px text-[10px] font-semibold text-muted ring-1 ring-inset ring-line"
        aria-hidden="true"
      >
        {item.parentShort}
      </span>
    ) : null;
    // Retail premium sidebar: card-style items with a bare
    // duotone animated icon (owner Dec 16: gol bhara bg hatao),
    // inactive items carry a small status dot, the active item
    // is the highlighted card with a chevron. Retail-family
    // tenants only (retailCompact); restaurant/Desi render
    // exactly as before.
    if (retailCompact) {
      return (
        <Link
          key={item.href}
          href={item.href}
          title={item.parentLabel ? `${item.label} — in ${item.parentLabel}` : item.label}
          aria-label={item.parentLabel ? `${item.label}, in ${item.parentLabel}` : item.label}
          aria-current={active ? "page" : undefined}
          data-active={active ? "true" : undefined}
          data-last-visited={lastVisited ? "true" : undefined}
          onClick={() => {
            setMobileNavOpen(false);
            setNavQuery("");
          }}
          className={`shell-navlink group relative flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] ${
            active
              ? "bg-grad-primary text-white shadow-md brand-sel-shadow"
              : lastVisited
                ? "bg-[var(--brand-chip-bg)] text-ink ring-1 ring-[var(--brand-shadow-40)]"
                : "text-muted brand-navhover hover:text-ink"
          }`}
        >
          {/* Owner Dec 16: icon ka gol bhara bg hatao — bare
              premium duotone animated icon, koi chip nahi. */}
          <span
            className={`ak-navicon flex h-7 w-7 shrink-0 items-center justify-center ${
              active ? "ak-navicon-active" : ""
            }`}
            aria-hidden="true"
          >
            <I className="h-[21px] w-[21px]" />
          </span>
          <span className="shell-navlabel">{item.label}</span>
          {parentTag ??
            (active ? (
              <span
                className="shell-navchev ml-auto text-base leading-none"
                aria-hidden="true"
              >
                ›
              </span>
            ) : (
              <span
                className="shell-navdot ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--brand-solid)] opacity-50"
                aria-hidden="true"
              />
            ))}
        </Link>
      );
    }
    return (
      <Link
        key={item.href}
        href={item.href}
        title={item.parentLabel ? `${item.label} — in ${item.parentLabel}` : item.label}
        aria-label={item.parentLabel ? `${item.label}, in ${item.parentLabel}` : item.label}
        aria-current={active ? "page" : undefined}
        data-active={active ? "true" : undefined}
        data-last-visited={lastVisited ? "true" : undefined}
        onClick={() => {
          setMobileNavOpen(false);
          setNavQuery("");
        }}
        className={`shell-navlink group relative flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] ${
          active
            ? "bg-grad-primary text-white shadow-md brand-sel-shadow"
            : lastVisited
              ? "bg-[var(--brand-chip-bg)] text-ink ring-1 ring-[var(--brand-shadow-40)]"
              : "text-muted brand-navhover hover:text-ink"
        }`}
      >
        <I className="h-5 w-5 shrink-0" />
        <span className="shell-navlabel">{item.label}</span>
        {parentTag}
      </Link>
    );
  };

  // Sidebar Find (owner order, 10 Nov 2026 ~04:19): the visible
  // entries for this tenant, filtered by the search query
  // (lib/sidebar-search.ts). Grouping runs on the filtered list,
  // so a group with no matches renders nothing — the same rule
  // as a group with no visible entries. The mobile pill row
  // below keeps the unfiltered list (it is a horizontal scroll
  // row, not the sidebar).
  //
  // Inner tabs (owner order, 7 Dec 2026: "is m andr wali tabs b
  // ayn search m"): while a query is typed, the searchable list
  // also carries the inner entries (lib/sidebar-inner-entries.ts
  // — payroll tabs, reports, stock sub-views, settings sections,
  // top-selling slow tab), each already gated to what this user
  // may open, wearing its parent's icon. With an empty query the
  // list is exactly the top-level entries, so the sidebar itself
  // never changes — inner hits appear only as search results.
  const visibleNavItems = NAV.filter((item) =>
    navVisible(
      item.href,
      me?.role,
      me?.features,
      me?.businessType,
      !!me?.user?.section_id,
      deniedModules,
      myPermissions,
    ),
  );
  const sidebarInnerEntries = buildSidebarInnerEntries({
    role: me?.role,
    businessType: me?.businessType,
    permissions: myPermissions,
    parentVisible: (href) =>
      navVisible(
        href,
        me?.role,
        me?.features,
        me?.businessType,
        !!me?.user?.section_id,
        deniedModules,
        myPermissions,
      ),
  }).map((entry) => {
    const parent = NAV.find((n) => n.href === entry.parentHref);
    return { ...entry, icon: parent?.icon ?? IconReports };
  });
  const searchableNavItems =
    navQuery.trim() === ""
      ? visibleNavItems
      : dedupeSidebarItems([...visibleNavItems, ...sidebarInnerEntries]);
  const searchedNavItems = filterSidebarItems(searchableNavItems, navQuery);

  // Header Sync dot (owner Dec 24, 2026): green only on a REAL
  // connection, red otherwise. The bridge / live API report the
  // real state in `connected` (authenticated probe / device
  // last-seen); "configured" alone (registered once) no longer
  // paints the dot green.
  const syncConnected = syncDotConnected(syncInfo);
  const liveSyncConnected = syncDotConnected(liveSync);

  // "retail-shell" (Xona clone, Nov 2026; extended to the whole
  // retail family Nov 2026 — owner rule 10 Nov 2026: the bakery
  // sidebar must look AND behave exactly like retail's): every
  // retail-family tenant (retail, bakery, department_store) gets
  // the Xona-measured type scale + shell geometry via globals.css
  // (.retail-shell overrides — sidebar 255px, collapsed rail
  // 75px). Without the class the bakery sidebar would stay the
  // default 248px/68px and its pages the default type scale, so
  // the bakery sidebar still would not match retail's. The type
  // scale (28px headings, 48px inputs/buttons, 15px nav) rides
  // along with the geometry in the same class — bakery pages now
  // measure exactly like retail pages, which is the point.
  // Restaurant/Desi never carry the class, so their rendering
  // is byte-identical.
  return (
    <div
      className={`min-h-screen${isRetailFamilyBusinessType(me?.businessType) ? " retail-shell" : ""}${tenantBranding || (akHost && me?.businessType === "retail") ? " ak-shell" : ""}${hideRetailSidebar ? " retail-no-sidebar" : ""}${mobileNavOpen ? " mobile-nav-open" : ""}`}
    >
      {/* Branded tenant: React hoists this <title> to <head>, so
          the browser tab carries the shop name through every
          re-render (a bare document.title write gets reconciled
          back to the layout metadata by React). */}
      {tenantBranding && <title>{tenantBranding.displayName}</title>}
      {/* ---------- sidebar (desktop; collapses to a 68px icon rail —
          state is CSS-driven off html[data-sidebar], lib/sidebar.ts).
          Hidden entirely on sidebar-less retail pages (Xona
          full-parity, Nov 2026) — the page's own back arrow
          reopens it in place (owner rule, 9 Nov 2026), never a
          link to the Dashboard. The shell header stays: it
          carries the PIN badge, theme toggle and notifications. */}
      {(!hideRetailSidebar || mobileNavOpen) && (
      <aside
        className="shell-sidebar fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-line bg-panel max-lg:z-50"
        onTouchStart={(e) => {
          mobileNavTouchX.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const startX = mobileNavTouchX.current;
          mobileNavTouchX.current = null;
          if (startX === null) return;
          const endX = e.changedTouches[0]?.clientX ?? startX;
          if (startX - endX > 60) {
            setMobileNavOpen(false);
            setRetailSidebarShown(false);
          }
        }}
      >
        <div className="shell-head flex items-center border-b border-line px-5 py-5">
          <span className="inline-flex min-w-0 items-center gap-2.5">
            {/* Per-tenant branding (lib/tenant-branding.ts; owner
                order 6 Dec 2026): a branded tenant shows its own
                logo (small — owner Nov 21: never too big) + shop
                name + tagline. Unbranded tenants keep the product
                brand below, byte-identical.
                Owner order 6 Dec 2026 (evening): the sidebar shows
                JUST the logo icon — the stacked name + tagline text
                is removed from this spot (the shop name still shows
                in the browser title, login page, header, slips and
                reports).
                Owner order 6 Dec 2026 (night): "dot khtm kr k brand
                name likho agy" — the brand name is written next to
                the logo icon again (tagline stays off this spot)
                and the connectivity dot below is removed. */}
            {tenantBranding ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={tenantBranding.logoSrc}
                  alt={tenantBranding.displayName}
                  title={tenantBranding.displayName}
                  width={512}
                  height={512}
                  className="h-10 w-10 shrink-0 rounded-[10px] object-cover shadow-sm"
                />
                <span className="shell-brandtext leading-tight">
                  <span className="block text-[15px] font-bold leading-snug tracking-tight text-ink">
                    {tenantBranding.displayName}
                  </span>
                </span>
              </>
            ) : (
              <>
            <BrandMark className="h-10 w-10 shrink-0" />
            {/* Product brand (lib/brand-copy.ts): retail tenants show
                "Asan POS Billing / Inventory Management Software"
                (owner rename, 9 Nov 2026); restaurant and desi tenants
                render exactly as before. The retail title/subtitle
                drop whitespace-nowrap so the long name wraps instead
                of colliding with the collapse toggle; the full name
                is on the title attribute. */}
            <span
              className="shell-brandtext leading-tight"
              title={getBrandCopy(me?.businessType).fullName}
            >
              {isRetailFamilyBusinessType(me?.businessType) ? (
                <>
                  <span className="block text-[15px] font-bold leading-snug tracking-tight text-ink">
                    {getBrandCopy(me?.businessType).title}
                  </span>
                  <span className="block text-[11px] font-medium leading-snug tracking-wide text-faint">
                    {getBrandCopy(me?.businessType).subtitle}
                  </span>
                </>
              ) : (
                <>
                  <span className="block whitespace-nowrap text-[15px] font-bold tracking-tight text-ink">
                    {isDemoMode() ? demoShopName("") : <>AsanTech <span className="text-gradient-brand">POS</span></>}
                  </span>
                  <span className="block whitespace-nowrap text-[11px] font-medium tracking-wide text-faint">
                    {me?.businessType === "desi_restaurant"
                      ? "Desi Restaurant"
                      : me?.businessType === "restaurant"
                        ? "Restaurant Suite"
                        : "Point of Sale"}
                  </span>
                </>
              )}
            </span>
              </>
            )}
          </span>
          {/* Collapse toggle — an integrated header button in the
              design system's own language (bordered ghost chip, panel
              tokens, chevron icons): last item of the header row when
              expanded; the collapsed rail's column header centres it
              beneath the brand mark (globals.css shell rules). */}
          <button
            type="button"
            onClick={onSidebarToggle}
            title="Collapse / expand sidebar"
            aria-label="Collapse or expand sidebar"
            className="shell-toggle brand-toggle-acc ml-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-raised/70 text-muted shadow-sm transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 active:scale-95 max-[1100px]:h-11 max-[1100px]:w-11"
          >
            <IconChevronLeft className="shell-icon-collapse h-4 w-4" />
            <IconChevronRight className="shell-icon-expand h-4 w-4" />
          </button>
        </div>
        {/* Sidebar Find (owner order, 10 Nov 2026 ~04:19: "sidebar
            mn find ki b field ho") — a search box at the top of
            the sidebar, above the nav. Typing filters the
            sidebar's own items by name ("kark" shows Karkhana,
            "stock" shows Stock) — and the inner tabs too (7 Dec
            2026: payroll tabs, reports, stock sub-views, settings
            sections), each tagged with the screen it lives in;
            Enter jumps to the first match; the × clears it. Same
            behaviour for every tenant — it filters whatever items
            are visible here. Hidden in the collapsed icon rail
            (globals.css shell rules), like the labels. */}
        <div className="shell-navsearch px-3 pt-3">
          <div className="relative">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="16.5" y1="16.5" x2="21" y2="21" />
            </svg>
            <input
              type="search"
              value={navQuery}
              onChange={(e) => setNavQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                const first = firstSidebarMatch(searchableNavItems, navQuery);
                if (first) {
                  setNavQuery("");
                  router.push(first.href);
                }
              }}
              placeholder="Find…"
              aria-label="Find in menu"
              className="w-full rounded-lg border border-line bg-inset py-2 pl-9 pr-8 text-sm text-ink placeholder:text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)]"
            />
            {navQuery !== "" && (
              <button
                type="button"
                onClick={() => setNavQuery("")}
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted transition hover:bg-raised hover:text-ink"
              >
                ×
              </button>
            )}
          </div>
        </div>
        <nav
          ref={navScrollRef}
          onScroll={(e) => saveNavScrollTop(e.currentTarget.scrollTop)}
          className="shell-nav flex-1 space-y-1 overflow-y-auto px-3 py-4"
        >
          {navLoading ? (
            <NavSkeletonRows />
          ) : searchedNavItems.length === 0 ? (
            <p className="px-3.5 py-2 text-sm text-faint">
              No matching menu item.
            </p>
          ) : (
            // Retail menu (owner order 16 Dec 2026): exactly 13
            // groups, Counter upar, collapsible headers with
            // icon + rotating arrow + height animation, AK
            // red/gold. Search auto-expands every matching group.
            // Non-retail keeps the grouped sidebar below (25 Oct
            // 2026): plain-text section headers, labels only.
            me?.businessType === "retail" || me?.businessType === "bakery" ? (
              (me?.businessType === "bakery"
                ? groupBakeryNavItems(searchedNavItems)
                : groupRetailNavItems(searchedNavItems)
              ).map((group) => {
                const searching = navQuery.trim() !== "";
                const open =
                  searching || retailNavGroupOpen(retailGroupState, group.id);
                const GroupIcon = RETAIL_GROUP_ICONS[group.icon] ?? IconHome;
                const hasActive = group.items.some((i) =>
                  isActive(pathname, i.href),
                );
                return (
                  <div
                    key={group.id}
                    className="shell-navgroup-wrap pt-2 first:pt-0"
                  >
                    <button
                      type="button"
                      data-nav-group={group.id}
                      aria-expanded={open}
                      onClick={() => {
                        // While Find filters, matching groups stay
                        // expanded; a header click must not store
                        // a bogus closed state.
                        if (!searching) toggleRetailGroup(group.id, open);
                      }}
                      className={`shell-navgroup ak-navgroup flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[11px] font-extrabold uppercase tracking-[0.08em] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] ${
                        hasActive ? "ak-navgroup-active" : "text-faint"
                      }`}
                    >
                      <span
                        className="ak-navgroup-icon flex h-7 w-7 shrink-0 items-center justify-center"
                        aria-hidden="true"
                      >
                        <GroupIcon className="h-[22px] w-[22px]" />
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {group.label}
                      </span>
                      {/* Owner Dec 16: "Menu naam numbering hatao"
                          — no count badge beside the group name,
                          label + arrow only. */}
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={`ak-navgroup-arrow h-3.5 w-3.5 shrink-0 ${open ? "ak-navgroup-arrow-open" : ""}`}
                      >
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </button>
                    <div
                      className="shell-navgroup-items"
                      data-open={open ? "true" : "false"}
                      inert={!open}
                    >
                      <div className="min-h-0 overflow-hidden">
                        <div className="space-y-1 pt-1">
                          {group.items.map(navLink)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
            groupNavItems(searchedNavItems).map((group) => (
              <div key={group.id} className="shell-navgroup-wrap pt-4 first:pt-0">
                <p
                  data-nav-group={group.id}
                  className={`shell-navgroup px-3.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint${retailCompact ? " flex items-center gap-2" : ""}`}
                >
                  <span>{group.label}</span>
                  {/* Owner Dec 16: "Menu naam numbering hatao" —
                      no count pill beside the group name. */}
                </p>
                <div className="space-y-1">{group.items.map(navLink)}</div>
              </div>
            ))
            )
          )}
          <div className="space-y-3 border-t border-line px-4 py-4">
            {me?.businessType !== "retail" && me?.tenant?.slug && me?.features?.online_store && (
              <a
                href={`/store/${me.tenant.slug}`}
                target="_blank"
                rel="noreferrer"
                title="Online store"
                aria-label="Online store"
                className="shell-navlink flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)]"
              >
                <IconStore className="h-5 w-5 shrink-0" />
                <span className="shell-navlabel">Online store</span>
                <span className="shell-navlabel ml-auto text-xs text-faint">↗</span>
              </a>
            )}
            <button
              type="button"
              onClick={onUpdateClick}
              disabled={updateBusy}
              title="Check for updates"
              aria-label="Update"
              className="shell-navlink ak-update-btn flex w-full items-center gap-3 rounded-lg bg-grad-primary px-3 py-2.5 text-sm font-bold text-white shadow-sm ring-1 ring-[#bfa06f]/60 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] disabled:opacity-60"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 shrink-0" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
              <span className="shell-navlabel">
                {updateInfo?.status === "downloading"
                  ? `Updating ${updateInfo.percent ?? 0}%`
                  : updateInfo?.status === "ready"
                    ? "Update ready"
                    : updateInfo?.status === "checking" || updateBusy
                      ? "Checking…"
                      : updateInfo?.status === "up-to-date"
                        ? "Up to date"
                        : "Update"}
              </span>
              <span className="shell-navlabel ml-auto text-xs font-semibold opacity-90">
                {appVersion ? `v${appVersion}` : ""}
              </span>
            </button>
            {updateInfo?.status === "downloading" && (
              <div className="shell-navlabel px-1" aria-label={`Update downloading ${updateInfo.percent ?? 0} percent`}>
                <div className="h-2 overflow-hidden rounded-full bg-[var(--brand-chip-bg)]">
                  <div
                    className="h-full rounded-full bg-grad-primary transition-all"
                    style={{ width: `${updateInfo.percent ?? 0}%` }}
                  />
                </div>
                <p className="mt-1 text-[11px] font-semibold text-[var(--color-accent)]">
                  Update downloading… {updateInfo.percent ?? 0}%
                  {updateInfo.version ? ` (v${updateInfo.version})` : ""}
                </p>
              </div>
            )}
            <Link
              href="/account"
              title="Account & PIN"
              aria-label="Account & PIN"
              className="shell-navlink flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted transition hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)]"
            >
              <IconLock className="h-5 w-5 shrink-0" />
              <span className="shell-navlabel">Account &amp; PIN</span>
            </Link>
            <div className="shell-identity flex items-center gap-3 rounded-xl border border-line/60 bg-raised/70 px-3 py-2.5 shadow-sm">
              {navLoading ? (
                <IdentitySkeleton />
              ) : (
                <>
                  <span className="brand-avatar flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold">
                    {initials}
                  </span>
                  <span className="shell-identitytext min-w-0 leading-tight">
                    <span className="block break-words text-sm font-semibold leading-snug text-ink">
                      {displayName ?? "…"}
                    </span>
                    {/* Username only — email nahi dikhana (owner Dec 16). */}
                    {/* Retail premium (Dec 1): the bottom status
                        card — role chip + signed-in line (FINTO's
                        bottom card). Real role, real state. */}
                    {retailCompact && (
                      <span className="mt-1 flex items-center gap-1.5">
                        <span className="rounded-full bg-[var(--brand-chip-bg)] px-1.5 py-px text-[10px] font-bold capitalize text-[var(--color-accent)]">
                          {me?.role ?? "staff"}
                        </span>
                        <span className="flex items-center gap-1 text-[10px] font-semibold text-muted">
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-[var(--brand-solid)]"
                            aria-hidden="true"
                          />
                          Signed in
                        </span>
                      </span>
                    )}
                  </span>
                </>
              )}
            </div>
            <p className="shell-navlabel px-1 text-center text-[11px] text-faint">
              {demoPoweredBy("Powered by AsanAI POS · AsanTech (Pvt) Ltd")}
            </p>
          </div>
        </nav>
      </aside>
      )}

      {/* Mobile drawer backdrop — closes the drawer on tap. Desktop
          never renders it (lg:hidden); the drawer state is mobile-only. */}
      {mobileNavOpen && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => {
            setMobileNavOpen(false);
            setRetailSidebarShown(false);
          }}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      )}

      {/* ---------- main column ---------- */}
      <div className={`shell-main${hideRetailSidebar ? "" : " lg:pl-[248px]"}`}>
        <header className="sticky top-0 z-30 border-b border-line bg-panel/95 backdrop-blur-xl">
          <div className={shellHeaderClass(isWide, retailCompact)}>
            {/* Mobile drawer hamburger (Nov 2026): the only way to
                open the full navigation on a phone — the sidebar
                column is desktop-only, and the pill row below has no
                Find, groups or Account entry. Desktop never renders
                it (lg:hidden). */}
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
              title="Open menu"
              className="flex h-10 w-10 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-raised/70 text-muted transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] active:scale-95 lg:hidden"
            >
              <span aria-hidden="true" className="flex flex-col items-center gap-[5px]">
                <span className="block h-[2px] w-5 rounded bg-current" />
                <span className="block h-[2px] w-5 rounded bg-current" />
                <span className="block h-[2px] w-5 rounded bg-current" />
              </span>
            </button>
            <span className="lg:hidden">
              <BrandLockup
                compact
                brand={
                  tenantBranding
                    ? {
                        title: tenantBranding.displayName,
                        subtitle: tenantBranding.tagline,
                        fullName: tenantBranding.displayName,
                      }
                    : isRetailFamilyBusinessType(me?.businessType)
                      ? getBrandCopy(me?.businessType)
                      : undefined
                }
                logoSrc={tenantBranding?.logoSrc}
                iconOnly={!!tenantBranding}
              />
            </span>
            <div className="hidden min-w-0 lg:block">
              <p
                className={`truncate font-semibold text-ink ${
                  retailCompact ? "text-[13px]" : "text-[15px]"
                }`}
              >
                {demoShopName(me?.tenant?.name ?? "AsanTech POS")}
              </p>
              <p className={`${retailCompact ? "text-[11px]" : "text-xs"} text-faint`}>
                {today}
              </p>
            </div>
            <div className="ml-auto flex items-center gap-2.5">
              {navLoading ? (
                <>
                  <span
                    className="skeleton-shimmer h-[30px] w-[104px] rounded-full"
                    aria-hidden="true"
                  />
                  <span className="hidden items-center gap-2.5 sm:flex">
                    <span className="skeleton-shimmer h-9 w-9 shrink-0 rounded-full" />
                    <span className="hidden space-y-1.5 xl:block" aria-hidden="true">
                      <span className="skeleton-shimmer block h-3.5 w-24 rounded" />
                      <span className="skeleton-shimmer block h-3 w-16 rounded" />
                    </span>
                  </span>
                </>
              ) : (
                <>
                  {/* Phone entry point for Asan (re-audit v2 Pass 1
                      residual): the fixed companion cluster is hidden
                      below sm because any fixed corner dock covers
                      full-width phone content at some scroll position
                      — this sticky-header button is in-flow, so it
                      can never cover page content. Icon-only; opens
                      the same AgentWidget panel. */}
                  <button
                    type="button"
                    aria-label={`${AVATAR_NAME} — open the AI Assistant`}
                    title={`${AVATAR_NAME} — AI Assistant`}
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent(OPEN_ASAN_CHAT_EVENT),
                      )
                    }
                    className="flex h-9 w-9 min-h-11 min-w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-panel shadow-sm transition brand-hover-border sm:hidden"
                  >
                    <AvatarFigure
                      mood="idle"
                      animate={false}
                      className="h-[30px] w-[28px]"
                    />
                  </button>
                  {/* Refresh (owner order, Dec 5 2026) — retail-family
                      header only, next to the theme/bell icons.
                      Soft-refreshes the current screen in place;
                      spins briefly so the tap is visibly answered. */}
                  {retailCompact && (
                    <button
                      type="button"
                      onClick={onHeaderRefresh}
                      disabled={refreshing}
                      title="Refresh this screen"
                      aria-label="Refresh this screen"
                      className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised/70 text-muted shadow-sm transition brand-hover-border hover:text-ink disabled:opacity-70 max-[1100px]:h-11 max-[1100px]:w-11"
                    >
                      <IconRefresh
                        className={`h-[18px] w-[18px]${refreshing ? " animate-spin" : ""}`}
                      />
                    </button>
                  )}
                  {/* Branch switcher (owner order, Dec 8, 2026):
                      the current branch — "Branch 1" / "Branch 2" /
                      "All branches" — is ALWAYS visible in the header
                      and switches the whole screen for owner /
                      supervisor; a cashier sees only their own branch
                      as a static pill. Retail-family header only. */}
                  {retailCompact && (
                    <BranchSwitcher
                      role={me?.role ?? null}
                      userBranchId={me?.user?.branch_id ?? null}
                      multiBranchEnabled={me?.features?.multi_branch === true}
                      permissions={myPermissions}
                      akScheme={!!tenantBranding || (akHost && me?.businessType === "retail")}
                    />
                  )}
                  {/* Header Sync (owner Dec 16): AK red/gold Sync
                      button in the top header opens the premium
                      Sync popup. No sidebar Sync panel. Default
                      owner only — counter / baaki roles get the
                      same Sync + Connected badge as a plain,
                      non-clickable pill (no popup, no settings
                      click) until the owner ticks "Sync
                      connection popup" for them in Users. */}
                  {syncInfo && (isCounterSystem ? (
                    <span
                      title={syncConnected ? "Connected to main computer" : "Main computer not connected"}
                      aria-label={syncConnected ? "Connected to main computer" : "Main computer not connected"}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#ddd3c4] bg-white shadow-sm"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${syncConnected ? "bg-[#22c55e]" : "bg-[#dc2626]"}`}
                      />
                    </span>
                  ) : syncPopupAllowed ? (
                    <button
                      type="button"
                      title={syncConnected ? (syncInfo.lastSyncAt ? `Sync — Connected · Last sync: ${new Date(syncInfo.lastSyncAt).toLocaleString()}` : "Sync — Connected") : "Sync — Not connected"}
                      aria-label="Sync"
                      className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-2 text-[11px] font-extrabold leading-none text-white shadow-sm ring-1 ring-[#bfa06f]/70 transition hover:brightness-110"
                      onClick={() => { setSyncMsg(null); setSyncReconnect(false); setSyncOpen(true); void refreshSync(); }}
                    >
                      <IconRefresh className={`h-3 w-3 text-[#f5c542]${syncInfo.running ? " animate-spin" : ""}`} />
                      <span>Sync</span>
                      {/* Dot only (owner Dec 16; colour rule Dec 24):
                          green = actually connected, red = not
                          connected. No word. */}
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-full ring-1 ring-white/40 ${syncConnected ? "bg-[#34d399]" : "bg-[#ef4444]"}`}
                      />
                    </button>
                  ) : (
                    <span
                      title={syncConnected ? "Connected" : "Not connected"}
                      aria-label={syncConnected ? "Connected" : "Not connected"}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#ddd3c4] bg-white shadow-sm"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${syncConnected ? "bg-[#22c55e]" : "bg-[#dc2626]"}`}
                      />
                    </span>
                  ))}
                  {isLiveOwnerSync && liveSync && (
                    <button
                      type="button"
                      title={liveSyncConnected ? (liveSync.lastSyncAt ? `Sync — Offline main connected · Last sync: ${new Date(liveSync.lastSyncAt).toLocaleString()}` : "Sync — Offline main connected") : "Sync — Offline main not connected"}
                      aria-label="Sync"
                      className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-2 text-[11px] font-extrabold leading-none text-white shadow-sm ring-1 ring-[#bfa06f]/70 transition hover:brightness-110"
                      onClick={() => { setLiveSyncMsg(null); setLiveSyncOpen(true); void refreshLiveSync(); }}
                    >
                      <IconRefresh className="h-3 w-3 text-[#f5c542]" />
                      <span>Sync</span>
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-full ring-1 ring-white/40 ${liveSyncConnected ? "bg-[#34d399]" : "bg-[#ef4444]"}`}
                      />
                    </button>
                  )}
                  <ThemeToggle storageKey={retailThemeKey} />
                  <NotificationCenter businessType={me?.businessType} />
                  {/* Connectivity pill (layout batch Nov 18 2026, KKR
                      aaf165e9): the counter's Online indicator lives
                      here now — next to "Session unlocked" — so the
                      view-switcher line fits on one line at 1280px.
                      Driven by the same connectivity-verdict bus
                      subscription as the offline banner (the `offline`
                      state), never a fresh browser read — pill +
                      banner follow the one bus and can never
                      contradict. Shown on /retail/counter only; the
                      counter page's own status strip (with outbox
                      counts) is untouched. */}
                  <span
                    className={`hidden items-center gap-1.5 rounded-full font-semibold min-[420px]:inline-flex ${
                      isRetailCounter
                        ? "px-2.5 py-1 text-[11px]"
                        : "px-3 py-1.5 text-xs"
                    } ${
                      me?.pinVerified
                        ? "bg-[var(--brand-chip-bg)] text-[var(--color-accent)]"
                        : "bg-amber-500/12 text-amber-300"
                    }`}
                  >
                    <IconLock className="h-3.5 w-3.5" />
                    {me?.pinVerified ? "Session unlocked" : "PIN required"}
                  </span>
                  <Link
                    href="/account"
                    title="Account & PIN"
                    className="hidden min-h-10 items-center gap-2.5 sm:flex"
                  >
                    <span
                      className={`brand-avatar flex items-center justify-center rounded-full font-bold ${
                        retailCompact ? "h-8 w-8 text-xs" : "h-9 w-9 text-sm"
                      }`}
                    >
                      {initials}
                    </span>
                    <span className="hidden leading-tight xl:block">
                      <span
                        className={`block font-semibold text-ink ${
                          retailCompact ? "text-[13px]" : "text-sm"
                        }`}
                      >
                        {displayName ?? "…"}
                      </span>
                      {/* Username only — email nahi (owner Dec 16). */}
                    </span>
                  </Link>
                  {/* Logout (owner order, Dec 6 2026) — next to the
                      user name/avatar, on every shelled screen.
                      Icon + "Logout" label; icon-only below sm
                      (aria-label keeps the name). */}
                  <button
                    type="button"
                    onClick={() => void onLogout()}
                    disabled={loggingOut}
                    title="Logout"
                    aria-label="Logout"
                    className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-line bg-raised/70 px-3 text-[13px] font-semibold text-muted shadow-sm transition brand-hover-border hover:text-ink disabled:opacity-70 max-[1100px]:h-11 max-[1100px]:min-w-11 max-[1100px]:justify-center"
                  >
                    <IconSignOut className="h-[18px] w-[18px] shrink-0" />
                    <span className="hidden sm:inline">Logout</span>
                  </button>
                </>
              )}
            </div>
          </div>
          {/* mobile / tablet nav — horizontal scroll row. Hidden
              on sidebar-less retail pages, like the sidebar itself:
              the page's back arrow reopens the sidebar in place. */}
          {!hideRetailSidebar && (
          <nav className="flex gap-1.5 overflow-x-auto border-t border-line px-3 py-2 lg:hidden">
            {navLoading ? (
              <NavSkeletonPills />
            ) : (
              NAV.filter((item) => navVisible(item.href, me?.role, me?.features, me?.businessType, !!me?.user?.section_id, deniedModules, myPermissions)).map((item) => {
              const active = isActive(pathname, item.href);
              const I = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-ring-strong)] ${
                    active
                      ? "bg-grad-primary text-white shadow-sm brand-sel-shadow"
                      : "bg-inset text-muted hover:text-ink"
                  }`}
                >
                  <I className="h-4 w-4" />
                  {item.label}
                </Link>
              );
              })
            )}
          </nav>
          )}
        </header>

        {/* PWA install banner + manifest/SW wiring — tenant shell only
            (this whole branch renders solely for non-bare routes).
            IN FLOW directly under the top bar: while shown it takes
            layout space and scrolls away with the page, so it covers
            nothing — not the sidebar's user chip, not a modal, not
            the till's sticky bars. */}
        <InstallPrompt flush={isTill} />

        {subWarning && (
          <div role="status" className={`border-b ${subWarning.cls}`}>
            <div className={shellStripClass(isWide)}>
              <IconAlert className={`h-4 w-4 shrink-0 ${subWarning.iconCls}`} />
              <p className="text-[13px] leading-snug">{subWarning.text}</p>
            </div>
          </div>
        )}

        {/* Offline banner removed (owner Dec 18, 2026): counter/main
            run on the shop network, internet ka taluq nahi — the
            strip only confused. Connectivity state still drives
            retry/outbox internally; nothing is shown. */}

        {/* Session-ended strip: the server ended the sign-in
            session, but this device still holds the till (open
            session / unsynced sales / PIN verifier), so the local
            session was preserved instead of wiped. Pure information
            plus the way back in — selling continues offline and
            everything syncs after the next real sign-in. */}
        {sessionExpired && (
          <div
            role="status"
            className="border-b border-amber-500/25 bg-amber-500/[0.08] text-amber-200"
          >
            <div className={shellStripClass(isWide)}>
              <IconLock className="h-4 w-4 shrink-0 text-amber-300" />
              <p className="min-w-0 flex-1 text-[13px] leading-snug">
                Your sign-in session has ended. This device still has
                your till — you can keep selling offline and your
                sales stay saved here. Sign in again to sync them.
              </p>
              <Link
                href="/login"
                className="shrink-0 rounded-lg bg-amber-400/15 px-3 py-1.5 text-[13px] font-semibold text-amber-100 transition hover:bg-amber-400/25"
              >
                Sign in
              </Link>
            </div>
          </div>
        )}

        {/* PIN-confirm strip: this device was unlocked while offline
            (device-local verifier); the server still needs the PIN
            once, online, to confirm the session. */}
        {pinConfirm && !offline && (
          <div
            role="status"
            className="border-b border-amber-500/25 bg-amber-500/[0.08] text-amber-200"
          >
            <div className={shellStripClass(isWide)}>
              <IconLock className="h-4 w-4 shrink-0 text-amber-300" />
              <p className="min-w-0 flex-1 text-[13px] leading-snug">
                This device was unlocked while offline. Enter your PIN
                once to confirm the session with the server.
              </p>
              <Link
                href="/pin"
                className="shrink-0 rounded-lg bg-amber-400/15 px-3 py-1.5 text-[13px] font-semibold text-amber-100 transition hover:bg-amber-400/25"
              >
                Enter PIN
              </Link>
            </div>
          </div>
        )}

        {/* (Dec 2026, Asan Motion) Page cross-fade: the wrapper
            remounts on pathname change, so every screen fades in
            once per navigation. .am-page animates opacity ONLY —
            it can never become a containing block, so fixed
            popups inside the page stay centred on the viewport
            even mid-fade (the Oct 2026 modal-displacement bug
            cannot recur here). Search-param-only navigations keep
            the same pathname, so they do not replay. */}
        <div className={shellContentClass(isWide, retailCompact)}>
          <div key={pathname} className="am-page">
            {children}
          </div>
        </div>
      </div>
      {/* Order alerts (Phase 3): toast stack + sound engine live in
          components/alerts.tsx; screens raise them via notify(). */}

      {syncOpen && syncInfo && syncPopupAllowed && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Live Sync"
          onClick={() => { setSyncMsg(null); setSyncReconnect(false); setSyncOpen(false); }}
        >
          <div
            className="max-h-[calc(100vh-1rem)] w-full max-w-6xl overflow-y-auto rounded-2xl bg-[#faf8f5] text-[#2b2624] shadow-2xl ring-1 ring-[#bfa06f]/60"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 bg-gradient-to-r from-[#5d3a36] via-[#8a4a44] to-[#9c554d] px-4 py-2 text-white">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#d9b96a] text-sm font-black tracking-tight text-[#5d3a36] shadow">
                {isDemoMode() ? "DB" : "AK"}
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-black leading-tight">Live Sync</h2>
                <p className="truncate text-[11px] font-medium text-[#f0e2c4]">
                  {demoShopName("Alkareem Cash and Carry")} · Main computer
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Sync"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-lg font-bold text-white transition hover:bg-white/25"
                onClick={() => { setSyncMsg(null); setSyncReconnect(false); setSyncOpen(false); }}
              >×</button>
            </div>

            <div className="space-y-2.5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-0.5 rounded-xl bg-white px-3 py-1.5 text-xs ring-1 ring-[#ead9b0]">
                <span className="font-semibold text-[#8a6d1f]">
                  Connection:{" "}
                  <span className={`font-extrabold ${syncInfo.connected ? "text-emerald-700" : "text-red-700"}`}>
                    {syncInfo.connected ? "Connected" : "Not connected"}
                  </span>
                </span>
                <span className="font-semibold text-[#8a6d1f]">
                  Last sync:{" "}
                  <span className="font-extrabold text-[#2b2624]">
                    {syncInfo.lastSyncAt ? new Date(syncInfo.lastSyncAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "Not yet"}
                  </span>
                </span>
                <span className="font-semibold text-[#8a6d1f]">
                  Waiting to sync:{" "}
                  <span className={`font-extrabold ${(syncInfo.pending ?? 0) > 0 ? "text-red-700" : "text-[#92600a]"}`}>
                    {syncInfo.pending ?? 0}
                  </span>
                </span>
              </div>

              <SyncConnectionCard
                connected={syncInfo.connected ?? null}
                configured={syncInfo.configured}
                serverUrl={syncInfo.serverUrl}
                lastSyncAt={syncInfo.lastSyncAt}
                disconnectReason={syncInfo.disconnectReason}
                onTest={async () => {
                  const bridge = (window as unknown as {
                    offlineApp?: { syncTest?: (s?: string) => Promise<{ ok: boolean; reachable?: boolean; message: string; ms?: number }> };
                  }).offlineApp;
                  if (!bridge?.syncTest) {
                    return { ok: false, message: "The test is available in the offline app on the main computer." };
                  }
                  return bridge.syncTest(syncServer);
                }}
              />
              <SyncProgressBar
                running={syncInfo.running}
                progress={syncInfo.progress}
                pending={syncInfo.pending}
              />

              {syncInfo.role === "counter" ? (
                <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 ring-1 ring-amber-200">
                  Sync is set up on the main computer only. This counter
                  uses the main computer automatically.
                </p>
              ) : !syncInfo.configured || syncReconnect ? (
                <form
                  className="space-y-2.5"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setSyncBusy(true);
                    setSyncMsg(null);
                    const bridge = (window as unknown as {
                      offlineApp?: { syncRegister?: (u: string, p: string, s: string) => Promise<{ ok: boolean; error?: string; shopName?: string }> };
                    }).offlineApp;
                    const result = await bridge?.syncRegister?.(syncUsername, syncPassword, syncServer)
                      .catch(() => ({ ok: false, error: "Could not connect. Please check the internet and try again." }));
                    setSyncBusy(false);
                    if (result?.ok) {
                      setSyncPassword("");
                      setSyncReconnect(false);
                      setSyncMsg({ ok: true, text: "Connected. Nothing is imported yet — choose Sync Now, Import All from Live, Full Everything, or Upload All to Live below." });
                      setTimeout(() => void refreshSync(), 1200);
                    } else {
                      setSyncMsg({ ok: false, text: result?.error || "Could not connect. Please try again." });
                    }
                  }}
                >
                  <div className="space-y-2 rounded-2xl bg-white p-3 ring-2 ring-[#9c554d]/60">
                    <p className="text-sm font-black text-[#5d3a36]">
                      {syncInfo.configured ? "Reconnect this main computer" : "Connect this main computer"}
                    </p>
                    <label className="block">
                      <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">Step 1 · Sync server address</span>
                      <input
                        value={syncServer}
                        onChange={(e) => setSyncServer(e.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full rounded-xl border-2 border-[#9c554d]/50 bg-[#faf8f5] px-3 py-2 text-base font-extrabold text-[#5d3a36] outline-none focus:border-[#9c554d] focus:ring-2 focus:ring-[#bfa06f]/40"
                        placeholder="pos.akcc.pk"
                        autoFocus
                      />
                      <span className="mt-0.5 block text-[11px] font-semibold text-[#8a6d1f]">
                        The address of your live site — the same address you open in the browser.
                      </span>
                    </label>
                    <p className="text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">Step 2 · Sign in with the live owner account</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">Live owner username</span>
                        <input
                          value={syncUsername}
                          onChange={(e) => setSyncUsername(e.target.value)}
                          autoComplete="username"
                          className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-[#9c554d] focus:ring-2 focus:ring-[#bfa06f]/40"
                          placeholder="Username"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">Live owner password</span>
                        <input
                          type="password"
                          value={syncPassword}
                          onChange={(e) => setSyncPassword(e.target.value)}
                          autoComplete="current-password"
                          className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-[#9c554d] focus:ring-2 focus:ring-[#bfa06f]/40"
                          placeholder="Password"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={syncBusy || !syncUsername.trim() || !syncPassword || !syncServer.trim()}
                      className="w-full rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-2.5 text-sm font-black text-white shadow ring-1 ring-[#bfa06f]/70 transition hover:brightness-110 disabled:opacity-50"
                    >
                      {syncBusy ? "Connecting…" : syncInfo.configured ? "Reconnect Main Computer" : "Connect Main Computer"}
                    </button>
                    {syncInfo.configured ? (
                      <button
                        type="button"
                        className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-[13px] font-extrabold text-[#5d3a36] transition hover:bg-[#f1eadf]"
                        onClick={() => setSyncReconnect(false)}
                      >Cancel</button>
                    ) : null}
                    <p className="text-center text-xs font-semibold text-[#8a6d1f]">
                      Only the main computer connects — one per shop. Counters work through it.
                    </p>
                  </div>
                </form>
              ) : (
                <div className="grid items-start gap-3 lg:grid-cols-2">
                  <div className="space-y-2.5">
                  {syncInfo.serverUrl ? (
                    <div className="rounded-xl bg-white px-3 py-2 ring-2 ring-[#9c554d]/40">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">Sync server:</p>
                      <p className="mt-0.5 text-base font-black leading-tight text-[#5d3a36]">
                        {syncInfo.serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                      </p>
                      <p className="mt-0.5 text-[11px] font-semibold text-[#8a6d1f]">
                        To change the address, use Reconnect below.
                      </p>
                    </div>
                  ) : null}
                  <p className="rounded-xl bg-[#f6f1e9] px-3 py-2 text-[13px] font-semibold text-[#6f5b3e] ring-1 ring-[#bfa06f]/50">
                    {syncInfo.syncEnabled === false
                      ? "Sync is OFF — turn it ON below."
                      : syncInfo.running
                      ? "Syncing now in the background."
                      : syncInfo.fullImportCompletedAt
                        ? "Connected. Only changed data syncs now."
                        : "Connected. Nothing imports by itself — choose an action below."}
                  </p>
                  {syncInfo.lastError ? (
                    <p className="rounded-xl bg-red-50 px-3 py-2 text-[13px] font-bold text-red-800 ring-1 ring-red-200">
                      Last sync needs attention. Press Sync Now, or reconnect the main computer below.
                    </p>
                  ) : null}
                  {syncInfo.importCounts?.products ? (
                    <p className="text-center text-xs font-bold text-[#8a6d1f]">
                      Imported products: {syncInfo.importCounts.products.toLocaleString()}
                    </p>
                  ) : null}
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">
                      Sync actions — nothing starts by itself
                    </p>
                    {([
                      ["selected", "Sync Now (Both Ways)", "Ticked categories only: Offline to Online and Live to Offline."],
                      ["import-all", "Import All from Live (Live to Offline)", "Full live data import into this computer. Nothing is uploaded."],
                      ["full-everything", "Full Everything (Both Ways)", "Every category: Offline to Online and Live to Offline, one time."],
                      // Full offline -> online upload is ALWAYS offered
                      // (owner Dec 24, 2026): after a live reset the
                      // server can be empty while this computer's local
                      // first-sync stamp says "done" — the owner must
                      // still be able to send all data up. The button
                      // name itself carries the direction (owner
                      // Dec 24, 23:15 PKT: the old "Upload First Time"
                      // name did not say which way the data goes).
                      ...((!syncInfo.fullImportCompletedAt || syncInfo.firstSyncPending)
                        ? [["upload-first", "Upload All to Live (Offline to Online)", "First time on this server: send all of this computer's data up. Nothing is imported."] as const]
                        : [["upload-first", "Upload All to Live (Offline to Online)", "Send all of this computer's data to the live server. Nothing is imported."] as const]),
                      // Send Again (owner Dec 26, 2026): while
                      // anything is still waiting to go up, the
                      // owner gets one clear button that sends
                      // exactly the missing data and then runs
                      // the Offline vs Live check — no guessing
                      // which of the big buttons to press again.
                      ...(Number(syncInfo.pending ?? 0) > 0
                        ? [["resend", "Send Again — Send the Missing Data (Offline to Online)", "Sends everything still waiting on this computer to the live server, then checks both sides match."] as const]
                        : []),
                    ] as const).map(([mode, label, hint]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={syncInfo.running || syncInfo.syncEnabled === false}
                        className={`w-full rounded-xl px-3 py-2 text-left shadow ring-1 transition disabled:opacity-60 ${mode === "selected" ? "bg-gradient-to-r from-[#7d423c] to-[#9c554d] text-white ring-[#bfa06f]/70 hover:brightness-110" : "bg-white text-[#5d3a36] ring-[#ddd3c4] hover:bg-[#f1eadf]"}`}
                        onClick={async () => {
                          if (mode !== "selected" && !window.confirm(`${label}? This can take a few minutes. Punching stays fast and no data is deleted.`)) return;
                          const bridge = (window as unknown as { offlineApp?: { syncNow?: (quiet: boolean, mode: string) => Promise<boolean> } }).offlineApp;
                          await bridge?.syncNow?.(true, mode).catch(() => {});
                          setSyncMsg({ ok: true, text: `${label} started in the background.` });
                          setTimeout(() => void refreshSync(), 1200);
                        }}
                      >
                        <span className="block text-sm font-black">
                          {syncInfo.syncEnabled === false ? "Sync is OFF" : syncInfo.running ? "Syncing…" : label}
                        </span>
                        <span className={`block text-xs font-semibold ${mode === "selected" ? "text-[#f0e2c4]" : "text-[#8a6d1f]"}`}>{hint}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={me?.role !== "owner"}
                    className={`w-full rounded-xl px-3 py-2 text-[13px] font-extrabold ring-1 transition disabled:cursor-not-allowed disabled:opacity-50 ${syncInfo.syncEnabled === false ? "bg-red-50 text-red-800 ring-red-200 hover:bg-red-100" : "bg-[#f6f1e9] text-[#6f5b3e] ring-[#bfa06f]/50 hover:bg-[#f1eadf]"}`}
                    onClick={async () => {
                      const bridge = (window as unknown as { offlineApp?: { syncSettings?: (n: object) => Promise<unknown> } }).offlineApp;
                      await bridge?.syncSettings?.({ syncEnabled: syncInfo.syncEnabled === false }).catch(() => {});
                      void refreshSync();
                    }}
                  >
                    Sync: {syncInfo.syncEnabled === false ? "OFF — tap to turn ON" : "ON — tap to turn OFF"}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={me?.role !== "owner"}
                      className="flex-1 rounded-xl border border-[#ddd3c4] bg-white px-3 py-2.5 text-sm font-extrabold text-[#5d3a36] transition hover:bg-[#f1eadf] disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={async () => {
                        const bridge = (window as unknown as { offlineApp?: { syncSettings?: (n: object) => Promise<unknown> } }).offlineApp;
                        await bridge?.syncSettings?.({ autoSync: !syncInfo.autoSync }).catch(() => {});
                        void refreshSync();
                      }}
                    >
                      Auto Sync: {syncInfo.autoSync ? "ON" : "OFF"}
                    </button>
                    <select
                      disabled={me?.role !== "owner"}
                      aria-label="Auto sync interval"
                      className="rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-[13px] font-extrabold text-[#5d3a36]"
                      value={syncInfo.intervalMinutes}
                      onChange={async (e) => {
                        const bridge = (window as unknown as { offlineApp?: { syncSettings?: (n: object) => Promise<unknown> } }).offlineApp;
                        await bridge?.syncSettings?.({ intervalMinutes: Number(e.target.value) }).catch(() => {});
                        void refreshSync();
                      }}
                    >
                      {[1, 5, 10, 15, 30, 60, 120, 360, 720, 1440].map((m) => (
                        <option key={m} value={m}>
                          {m < 60 ? `Every ${m} min` : m === 60 ? "Every 1 hour" : `Every ${m / 60} hours`}
                        </option>
                      ))}
                    </select>
                  </div>
                  </div>
                  <div className="space-y-2.5">
                  <SyncCategories
                    categories={syncInfo.categories ?? defaultSyncCategories()}
                    pendingByCategory={syncInfo.pendingByCategory}
                    categoryPullAt={syncInfo.categoryPullAt}
                    canEdit={me?.role === "owner"}
                    onChange={async (next) => {
                      const bridge = (window as unknown as { offlineApp?: { syncSettings?: (n: object) => Promise<unknown> } }).offlineApp;
                      await bridge?.syncSettings?.({ categories: next }).catch(() => {});
                      void refreshSync();
                    }}
                  />
                  <SyncConflictLog conflicts={syncInfo.conflicts} />
                  <SyncCompareTable compare={syncInfo.compare} />
                  <SyncReport history={syncInfo.history} />
                  <button
                    type="button"
                    className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-[13px] font-extrabold text-[#5d3a36] transition hover:bg-[#f1eadf]"
                    onClick={() => { setSyncMsg(null); setSyncReconnect(true); }}
                  >Reconnect Main Computer (Change Address / Sign In Again)</button>
                  <button
                    type="button"
                    disabled={me?.role !== "owner"}
                    className="w-full rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-extrabold text-red-800 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={async () => {
                      if (!window.confirm("Disconnect this main computer? Sync will stop until a main computer connects again. Unsynced work stays safe on this computer — nothing is deleted.")) return;
                      const bridge = (window as unknown as { offlineApp?: { syncDisconnect?: () => Promise<{ ok: boolean; serverReleased?: boolean }> } }).offlineApp;
                      const r = await bridge?.syncDisconnect?.().catch(() => null);
                      setSyncMsg({
                        ok: true,
                        text: r?.serverReleased
                          ? "Disconnected. This computer no longer holds the sync connection — another main computer can connect now."
                          : "Disconnected on this computer. If the sync server still shows a connection, release it from Live: Sync → Disconnect Main Computer.",
                      });
                      setTimeout(() => void refreshSync(), 800);
                    }}
                  >Disconnect This Computer (Stop Sync)</button>
                  </div>
                </div>
              )}

              {syncMsg ? (
                <p className={`rounded-xl px-3 py-2 text-[13px] font-bold ring-1 ${syncMsg.ok ? "bg-[#f6f1e9] text-[#6f5b3e] ring-[#bfa06f]/50" : "bg-red-50 text-red-800 ring-red-200"}`}>
                  {syncMsg.text}
                </p>
              ) : null}
              <p className="text-center text-xs font-medium text-[#8a6d1f]">
                Only changed data syncs · Background sync · Punching stays fast
              </p>
            </div>
          </div>
        </div>
      )}
      {liveSyncOpen && liveSync && isLiveOwnerSync && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Live Sync"
          onClick={() => setLiveSyncOpen(false)}
        >
          <div
            className="max-h-[calc(100vh-1rem)] w-full max-w-6xl overflow-y-auto rounded-2xl bg-[#faf8f5] text-[#2b2624] shadow-2xl ring-1 ring-[#bfa06f]/60"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 bg-gradient-to-r from-[#5d3a36] via-[#8a4a44] to-[#9c554d] px-4 py-2 text-white">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#d9b96a] text-sm font-black tracking-tight text-[#5d3a36] shadow">
                {isDemoMode() ? "DC" : "AK"}
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-black leading-tight">Live Sync</h2>
                <p className="truncate text-[11px] font-medium text-[#f0e2c4]">
                  Alkareem Cash and Carry · Live settings
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Sync"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-lg font-bold text-white transition hover:bg-white/25"
                onClick={() => setLiveSyncOpen(false)}
              >×</button>
            </div>
            <div className="space-y-2.5 px-4 py-3">
              <div className="grid items-start gap-3 lg:grid-cols-2">
                <div className="space-y-2.5">
              <div className={`rounded-xl px-3 py-2 ring-1 ${liveSync.connected ? "bg-emerald-50 ring-emerald-300" : "bg-white ring-[#ead9b0]"}`}>
                <div className="flex items-center gap-2.5">
                  <span className={`h-3.5 w-3.5 shrink-0 rounded-full ${liveSync.connected ? "bg-emerald-500" : liveSync.configured ? "bg-red-500" : "bg-[#bfa06f]"}`} />
                  <p className={`text-sm font-black ${liveSync.connected ? "text-emerald-900" : "text-[#5d3a36]"}`}>
                    {liveSync.connected
                      ? "Main computer is connected"
                      : liveSync.configured
                        ? "Main computer is not connected right now"
                        : "No main computer connected yet"}
                  </p>
                </div>
                {liveSync.configured ? (
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    <div className="rounded-lg bg-white/80 px-2.5 py-1.5 ring-1 ring-[#ead9b0]">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">Computer</p>
                      <p className="mt-0.5 truncate text-[13px] font-extrabold text-[#5d3a36]">
                        {liveSync.deviceName || "Main Computer"}
                      </p>
                    </div>
                    <div className="rounded-lg bg-white/80 px-2.5 py-1.5 ring-1 ring-[#ead9b0]">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">Connected to</p>
                      <p className="mt-0.5 truncate text-[13px] font-extrabold text-[#5d3a36]">
                        {typeof window !== "undefined" ? window.location.host : ""}
                      </p>
                    </div>
                    <div className="rounded-lg bg-white/80 px-2.5 py-1.5 ring-1 ring-[#ead9b0]">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">Last sync</p>
                      <p className="mt-0.5 truncate text-[13px] font-extrabold text-[#5d3a36]">
                        {liveSync.lastSyncAt
                          ? new Date(liveSync.lastSyncAt).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
                          : "Not yet"}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1 text-xs font-semibold text-[#6f5b3e]">
                    Connect it from the main computer — the address is below.
                  </p>
                )}
              </div>
              <div className="rounded-xl bg-white px-3 py-2 ring-2 ring-[#9c554d]/50">
                <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">Sync server address</p>
                <p className="mt-0.5 text-base font-black leading-tight text-[#5d3a36]">
                  {typeof window !== "undefined" ? window.location.host : ""}
                </p>
                <p className="mt-0.5 text-xs font-semibold leading-snug text-[#6f5b3e]">
                  To connect the shop: on the <strong>main computer</strong>, open the
                  offline app, tap <strong>Sync</strong> in the top bar, type this address
                  in <strong>“Sync server address”</strong> and sign in with the live
                  owner account. Sync connects only from the main computer —
                  counters work through it. The data movement report is in that
                  same Sync popup on the main computer.
                </p>
              </div>
              {liveSync.configured ? (
                <p className="rounded-xl bg-[#f6f1e9] px-3 py-2 text-[13px] font-semibold text-[#6f5b3e] ring-1 ring-[#bfa06f]/50">
                  {liveSync.connected
                    ? "Settings saved here reach the main computer on its next sync."
                    : "Settings saved here apply when the main computer connects again."}
                </p>
              ) : null}
              <button
                type="button"
                className={`w-full rounded-xl px-3 py-2 text-[13px] font-extrabold ring-1 transition ${liveSync.settings.syncEnabled === false ? "bg-red-50 text-red-800 ring-red-200 hover:bg-red-100" : "bg-[#f6f1e9] text-[#6f5b3e] ring-[#bfa06f]/50 hover:bg-[#f1eadf]"}`}
                onClick={() => void saveLiveSync({ ...liveSync.settings, syncEnabled: !liveSync.settings.syncEnabled })}
              >
                Sync: {liveSync.settings.syncEnabled === false ? "OFF — tap to turn ON" : "ON — tap to turn OFF"}
              </button>
              {liveSync.settings.syncEnabled === false ? (
                <p className="rounded-lg bg-amber-50 px-3 py-1.5 text-[11px] font-bold text-amber-900 ring-1 ring-amber-200">
                  Applies on the main computer at its next sync.
                </p>
              ) : null}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="flex-1 rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-[13px] font-extrabold text-[#5d3a36] transition hover:bg-[#f1eadf]"
                  onClick={() => void saveLiveSync({ ...liveSync.settings, autoSync: !liveSync.settings.autoSync })}
                >
                  Auto Sync: {liveSync.settings.autoSync ? "ON" : "OFF"}
                </button>
                <select
                  aria-label="Auto sync interval"
                  className="rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-[13px] font-extrabold text-[#5d3a36]"
                  value={liveSync.settings.intervalMinutes}
                  onChange={(e) => void saveLiveSync({ ...liveSync.settings, intervalMinutes: Number(e.target.value) })}
                >
                  {[1, 5, 10, 15, 30, 60, 120, 360, 720, 1440].map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `Every ${m} min` : m === 60 ? "Every 1 hour" : `Every ${m / 60} hours`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">
                  Sync actions — nothing starts by itself
                </p>
                {([
                  ["selected", "Sync Now (Both Ways)", "Ticked categories, both ways, on the main computer's next sync."],
                  ["import-all", "Import All from Live (Live to Offline)", "Full live data import into the main computer."],
                  ["full-everything", "Full Everything (Both Ways)", "Every category, both ways, one time."],
                ] as const).map(([mode, label, hint]) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={liveSync.settings.syncEnabled === false}
                    className={`w-full rounded-xl px-3 py-2 text-left shadow ring-1 transition disabled:opacity-60 ${mode === "selected" ? "bg-gradient-to-r from-[#7d423c] to-[#9c554d] text-white ring-[#bfa06f]/70 hover:brightness-110" : "bg-white text-[#5d3a36] ring-[#ddd3c4] hover:bg-[#f1eadf]"}`}
                    onClick={() => {
                      if (mode !== "selected" && !window.confirm(`${label}? The offline main computer will run it on its next sync.`)) return;
                      void saveLiveSync({
                        ...liveSync.settings,
                        syncRequest: { mode, requestedAt: new Date().toISOString() },
                      });
                      setLiveSyncMsg(`${label} requested. The offline main computer will run it on its next sync — if Auto Sync is OFF, press Sync there.`);
                    }}
                  >
                    <span className="block text-sm font-black">{label}</span>
                    <span className={`block text-xs font-semibold ${mode === "selected" ? "text-[#f0e2c4]" : "text-[#8a6d1f]"}`}>{hint}</span>
                  </button>
                ))}
              </div>
                </div>
                <div className="space-y-2.5">
              <SyncCategories
                categories={liveSync.settings.categories}
                canEdit
                onChange={(next) => void saveLiveSync({ ...liveSync.settings, categories: next })}
              />
              <SyncConflictLog conflicts={liveSync.conflicts} />
              {liveSync.configured ? (
                <button
                  type="button"
                  className="w-full rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-extrabold text-red-800 transition hover:bg-red-100"
                  onClick={async () => {
                    if (!window.confirm("Disconnect the main computer? Its sync sign-in stops working at once and sync pauses until a main computer connects again. No shop data is deleted.")) return;
                    try {
                      const res = await fetch("/api/retail/settings/offline-sync", { method: "DELETE" });
                      if (!res.ok) throw new Error("disconnect failed");
                      setLiveSyncMsg("Main computer disconnected. A different main computer can now connect from its Sync popup.");
                      void refreshLiveSync();
                    } catch {
                      setLiveSyncMsg("Could not disconnect. Please check the internet and try again.");
                    }
                  }}
                >Disconnect Main Computer</button>
              ) : null}
              {liveSyncMsg ? (
                <p className="rounded-xl bg-[#f6f1e9] px-3 py-2 text-[13px] font-bold text-[#6f5b3e] ring-1 ring-[#bfa06f]/50">
                  {liveSyncMsg}
                </p>
              ) : null}
                </div>
              </div>
              <p className="text-center text-[11px] font-medium text-[#8a6d1f]">
                Only changed data syncs · Background sync · Punching stays fast
              </p>
            </div>
          </div>
        </div>
      )}
      <ToastStack />
      {/* Action Agent corner widget — same non-bare branch only, so
          it never appears on /login, /pin, /platform or /store; it
          hides itself when the AI feature is off for the tenant. */}
      <AgentWidget />
    </div>
  );
}
