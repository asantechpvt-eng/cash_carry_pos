// Sidebar Find — inner tabs (owner order, 7 Dec 2026 ~22:10:
// "is m andr wali tabs b ayn search m"). The Find box used to
// index ONLY the sidebar's top-level entries, so an inner tab —
// a Payroll tab, one report inside the Reports hub, a Stock
// sub-view, a System Configuration section — never appeared in
// search at all. This module is the catalog of those inner
// entries: each one deep-links straight to its tab/section
// (Payroll ?tab=, Reports ?report= — already supported by the
// hub — Settings ?section=, Top Selling ?tab=, Stock sub-routes
// are plain pages), with the parent's label so the shell can
// show where the hit lives ("in Payroll & HR").
//
// Gating mirrors the screens exactly — an entry is built ONLY
// when its parent entry is visible for this user (the caller
// passes the shell's own navVisible as parentVisible, so
// business-type, feature, module-deny and role gates all apply
// once) AND the entry's own role rule allows it. A cashier
// never sees owner-only tabs in search, because he never sees
// them on the screen either; the APIs keep enforcing the real
// gate regardless, like every other nav entry.
import { allReports, reportVisibleToRole } from "./retail-reports-hub.ts";
import {
  isRetailFamilyBusinessType,
  type BusinessType,
} from "./business-type.ts";

export interface SidebarInnerEntry {
  /** Deep link — parent page + the tab/section selector. */
  href: string;
  /** The tab/section name, exactly as the screen shows it. */
  label: string;
  /** Parent sidebar entry (must be visible for this user). */
  parentHref: string;
  /** Parent sidebar label, e.g. "Payroll & HR". */
  parentLabel: string;
  /** Short parent tag shown beside the hit, e.g. "Payroll". */
  parentShort: string;
  /** Extra search words (codes, synonyms) — matched like labels. */
  keywords?: string;
}

// --- Payroll tabs (app/payroll/PayrollApp.tsx TAB_LABELS, kept in
// sync by the test below). The page's own visibleTabs rule:
// owner sees all nine; at retail-family shops the supervisor
// (manager) sees all nine too; the accountant sees the six
// accounting tabs; anyone else sees no payroll tab at all
// (the parent entry is hidden for them anyway).
export const PAYROLL_TABS: readonly { id: string; label: string }[] = [
  { id: "employees", label: "Employees" },
  { id: "attendance", label: "Today Attendance" },
  { id: "register", label: "Month Register" },
  { id: "leaves", label: "Leaves" },
  { id: "adjustments", label: "Adjustments" },
  { id: "advances", label: "Advances" },
  { id: "commission", label: "Commission" },
  { id: "sheets", label: "Payroll Run" },
  { id: "settings", label: "Payroll Settings" },
];

const PAYROLL_ACCOUNTANT_TAB_IDS: readonly string[] = [
  "employees",
  "adjustments",
  "advances",
  "commission",
  "sheets",
  "settings",
];

/** The payroll tabs this role may open — the PayrollApp rule. */
export function payrollTabsForRole(
  role: string | null | undefined,
  businessType: BusinessType | null | undefined,
): readonly { id: string; label: string }[] {
  if (role === "owner") return PAYROLL_TABS;
  if (role === "supervisor" && isRetailFamilyBusinessType(businessType)) {
    return PAYROLL_TABS;
  }
  if (role === "accountant") {
    return PAYROLL_TABS.filter((t) => PAYROLL_ACCOUNTANT_TAB_IDS.includes(t.id));
  }
  return [];
}

// --- System Configuration sections
// (app/retail/settings/RetailSettingsApp.tsx — one card per
// section; the ?section= value is the wrapper div's id suffix).
// Owner only, like the parent entry and its API.
export const RETAIL_SETTINGS_SECTIONS: readonly {
  id: string;
  label: string;
  keywords: string;
}[] = [
  { id: "business-profile", label: "Business Profile", keywords: "shop name address phone profile" },
  { id: "tax-fbr", label: "Tax & FBR", keywords: "gst fbr tax pos id" },
  { id: "operations", label: "Stock & Pricing Operations", keywords: "stock pricing operations" },
  { id: "stock-truth", label: "Purchase Orders, Reorder & Markdown", keywords: "purchase orders reorder markdown" },
  { id: "phase4", label: "Branches, Department Tills & Roles", keywords: "branches tills roles departments" },
  { id: "receipt", label: "Receipt — Logo, Thank You Note & Scan to Pay", keywords: "receipt logo thank you qr scan to pay" },
  { id: "color-scheme", label: "Color Scheme — Light & Dark", keywords: "color scheme colour light dark theme appearance" },
  { id: "wave2", label: "Schemes, Blind Close, Loyalty & Recovery", keywords: "schemes blind close loyalty recovery" },
  { id: "counter-behaviour", label: "Counter Behaviour", keywords: "counter behaviour" },
  { id: "cash", label: "Cash Handling", keywords: "cash handling" },
  { id: "printers", label: "Printers", keywords: "printers printer bill label report print asanprint" },
  { id: "shift-time", label: "Shift Time", keywords: "shift time start end" },
  { id: "bakery-dept", label: "Department Store — Transfers, Schemes & Loyalty", keywords: "department store transfers schemes loyalty" },
  { id: "store-hours", label: "Store Hours", keywords: "store hours opening times" },
  { id: "scale-test", label: "Weighing Scale Test", keywords: "weighing scale test weight" },
  { id: "wave3", label: "Weighing Scales, GST on Bills & Tax Authority", keywords: "weighing scales gst bills tax authority" },
  { id: "counter-payments", label: "Counter Payments — Card, JazzCash & EasyPaisa", keywords: "counter payments card jazzcash easypaisa wallet" },
  { id: "banks", label: "Banks — Card & Bank-Transfer Accounts", keywords: "banks bank accounts card transfer" },
  { id: "data-reset", label: "Data Reset", keywords: "data reset wipe" },
  { id: "month-closing", label: "Month Closing", keywords: "month closing" },
];

// --- Stock sub-views (app/retail/stock/StockApp.tsx buttons +
// each sub-page's own title). Plain routes — no tab state to
// deep-link. Owner/supervisor only, like the Stock entry.
export const STOCK_VIEWS: readonly {
  href: string;
  label: string;
  keywords: string;
}[] = [
  { href: "/retail/stock/movement", label: "Movement History", keywords: "movement history stock in out" },
  { href: "/retail/stock/labels", label: "Barcode Labels", keywords: "print labels barcode" },
  { href: "/retail/stock/label-templates", label: "Sticker Templates", keywords: "sticker templates barcode label sizes shelf sticker price tag offer" },
  { href: "/retail/stock/opening", label: "Opening Stock", keywords: "opening stock initial" },
  { href: "/retail/stock/receive", label: "Receive Stock", keywords: "receive stock grn goods received" },
  { href: "/retail/stock/markdown", label: "Markdown", keywords: "near expiry markdown" },
  { href: "/retail/stock/matrix", label: "Stock by Location", keywords: "stock by location branch" },
  { href: "/retail/stock/assembly", label: "Product Assembly", keywords: "assembly pack bundle" },
  { href: "/retail/stock/posting", label: "Goods Receipts Posting", keywords: "goods receipts posting grn" },
  { href: "/retail/stock/purchase-counter", label: "Purchase Counter", keywords: "purchase counter stock received" },
  { href: "/retail/stock/recall", label: "Lot Recall", keywords: "lot recall batch" },
  { href: "/retail/stock/rate-compare", label: "Compare Rates", keywords: "compare supplier rates cheapest purchase rate" },
];

// --- Stock page inner tabs (app/retail/stock/StockApp.tsx tab
// bar; the main "Stock" tab is the page itself, already in the
// sidebar). Deep link ?tab=<key> — StockApp reads it on open.
export const STOCK_TABS: readonly {
  id: string;
  label: string;
  keywords: string;
}[] = [
  { id: "grns", label: "GRNs", keywords: "grns goods received notes receipts" },
  { id: "adjustments", label: "Adjustments", keywords: "stock adjustments adjust quantity" },
  // No "returns" inner entry: Purchase Return is a top-level
  // sidebar entry now (owner Dec 10, 2026) — Find must show it
  // once, not twice.
  { id: "audit", label: "Audit Stock", keywords: "audit stock count counts counting physical count variance checking" },
  { id: "vendor", label: "Supplier Schemes", keywords: "supplier schemes benefits rebate" },
  { id: "transfers", label: "Transfers", keywords: "branch transfers stock transfer" },
];

// --- Movement History kind tabs (app/retail/stock/movement/
// MovementApp.tsx; "All movements" is the page itself). Deep
// link ?tab=<key> — MovementApp reads it on open and applies
// it when an item's history is shown.
export const MOVEMENT_TABS: readonly {
  id: string;
  label: string;
  keywords: string;
}[] = [
  { id: "sale", label: "Sale", keywords: "movement sale sold" },
  { id: "purchase", label: "Purchase", keywords: "movement purchase bought grn" },
  { id: "purchase_return", label: "Purchase Return", keywords: "movement purchase return supplier" },
  { id: "sale_return", label: "Sale Return", keywords: "movement sale return customer" },
  { id: "sale_void", label: "Voided Sales", keywords: "movement voided sales cancelled" },
  { id: "adjustment", label: "Adjustments", keywords: "movement adjustments" },
  { id: "audit", label: "Audit", keywords: "movement audit variance" },
  { id: "transfer_in", label: "Transfer In", keywords: "movement transfer in branch" },
  { id: "transfer_out", label: "Transfer Out", keywords: "movement transfer out branch" },
  { id: "production_use", label: "Production Use", keywords: "movement production use consumed" },
  { id: "production", label: "Production", keywords: "movement production produced" },
  { id: "returns", label: "Return movement", keywords: "movement return movement returns" },
];

/**
 * Every inner entry this user may open, in parent NAV order
 * (Reports, Top Selling, Payroll, Stock, Settings). Empty when
 * nothing is visible — e.g. while /api/me is still loading, the
 * parent gate fails closed, exactly like the sidebar itself.
 */
export function buildSidebarInnerEntries(opts: {
  role: string | null | undefined;
  businessType: BusinessType | null | undefined;
  parentVisible: (href: string) => boolean;
  /** Effective permission ticks (null/undefined = not loaded yet). */
  permissions?: ReadonlySet<string> | readonly string[] | null;
}): SidebarInnerEntry[] {
  const { role, businessType, parentVisible, permissions } = opts;
  const out: SidebarInnerEntry[] = [];

  // Reports hub — per-report ticks decide (owner Dec 15 breakdown;
  // audit Dec 18: Find leaked every report title to a counter /
  // accountant ticked for one report). Same rule as the hub
  // itself: owner sees all; with ticks loaded only ticked
  // report:<id> entries show; before ticks load, legacy access —
  // supervisor/accountant every report, counter/cashier only
  // Customer Ledger (the one report his API answers unticked).
  // ?report=<id> is the hub's own deep link.
  if (parentVisible("/retail/reports")) {
    const ticked: ReadonlySet<string> | null =
      permissions == null
        ? null
        : permissions instanceof Set
          ? permissions
          : new Set(permissions);
    for (const report of allReports()) {
      if (!reportVisibleToRole(report, role)) continue;
      if (role !== "owner") {
        if (ticked) {
          if (!ticked.has(`report:${report.id}`)) continue;
        } else if (role === "cashier" || role === "counter") {
          if (report.id !== "customer-ledgers") continue;
        } else if (role !== "supervisor" && role !== "accountant") {
          continue;
        }
      }
      out.push({
        href: `/retail/reports?report=${report.id}`,
        label: report.title,
        parentHref: "/retail/reports",
        parentLabel: "Reports",
        parentShort: "Reports",
        keywords: report.keywords,
      });
    }
  }

  // Top Selling — the Slow / Dead Stock tab (?tab=slow).
  if (
    parentVisible("/retail/top-selling") &&
    (role === "owner" || role === "supervisor")
  ) {
    out.push({
      href: "/retail/top-selling?tab=slow",
      label: "Slow / Dead Stock",
      parentHref: "/retail/top-selling",
      parentLabel: "Top Selling",
      parentShort: "Top Selling",
      keywords: "slow dead stock not moving",
    });
  }

  // Payroll & HR tabs (?tab=).
  if (parentVisible("/payroll")) {
    for (const tab of payrollTabsForRole(role, businessType)) {
      out.push({
        href: `/payroll?tab=${tab.id}`,
        label: tab.label,
        parentHref: "/payroll",
        parentLabel: "Payroll & HR",
        parentShort: "Payroll",
        keywords: "payroll salary staff hr",
      });
    }
  }

  // Stock sub-views.
  if (
    parentVisible("/retail/stock") &&
    (role === "owner" || role === "supervisor")
  ) {
    for (const view of STOCK_VIEWS) {
      out.push({
        href: view.href,
        label: view.label,
        parentHref: "/retail/stock",
        parentLabel: "Stock",
        parentShort: "Stock",
        keywords: view.keywords,
      });
    }
    for (const tab of STOCK_TABS) {
      out.push({
        href: `/retail/stock?tab=${tab.id}`,
        label: tab.label,
        parentHref: "/retail/stock",
        parentLabel: "Stock",
        parentShort: "Stock",
        keywords: tab.keywords,
      });
    }
    for (const tab of MOVEMENT_TABS) {
      out.push({
        href: `/retail/stock/movement?tab=${tab.id}`,
        label: tab.label,
        parentHref: "/retail/stock",
        parentLabel: "Movement History",
        parentShort: "Movement",
        keywords: tab.keywords,
      });
    }
  }

  // Accounts: Transactions only (owner Dec 13, 2026 — Heads tab removed).
  if (
    parentVisible("/retail/accounts/transactions") &&
    (role === "owner" || role === "supervisor")
  ) {
    for (const view of [
      { href: "/retail/accounts/transactions", label: "Account Transactions", keywords: "accounts journal voucher debit credit transactions" },
    ]) {
      out.push({
        href: view.href,
        label: view.label,
        parentHref: "/retail/accounts/transactions",
        parentLabel: "Finance",
        parentShort: "Finance",
        keywords: view.keywords,
      });
    }
  }

  // System Configuration sections (?section=).
  if (parentVisible("/retail/settings") && role === "owner") {
    for (const section of RETAIL_SETTINGS_SECTIONS) {
      out.push({
        href: `/retail/settings?section=${section.id}`,
        label: section.label,
        parentHref: "/retail/settings",
        parentLabel: "System Configuration",
        parentShort: "Settings",
        keywords: section.keywords,
      });
    }
  }

  return out;
}
