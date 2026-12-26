// Sync customization categories (owner Dec 22, 2026): the header
// Sync popup lets the OWNER choose, per category and per
// direction, what syncs between live and the offline main
// computer. Default is everything ON both ways, so live and
// offline hold the same data: a change made on live arrives
// offline, and all offline work arrives on live where it can be
// managed online.
//
// This module is the ONE definition of the categories and of
// which real sync paths each toggle gates:
//   pullTables   — live -> offline tables (offline/live-import.mjs,
//                  allowlisted server-side in
//                  apps/app/lib/offline-sync-tables.ts)
//   pushEntities — offline -> live outbox entities (sale/money
//                  receivers + record receivers on the server)
//   masterTables — offline -> live master rows captured by the
//                  local change triggers (offline/master-queue.mjs)
//                  and upserted newer-wins by the master receiver
// A toggle is never UI-only: the sync worker reads the saved
// settings and gates queueing, pushing and pulling with them.
// Turning a direction OFF never loses data: pending rows stay
// queued, and the pull watermark for that category stays put, so
// turning it back ON catches up the exact delta — no duplicate,
// no miss, no mix.
//
// Shop identity (tenants + branches) always pulls: without it
// rows could land in the wrong shop. Per-PC device settings
// (printer name, counter/session device state) are in NO
// category and never sync in either direction.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SYNC_CATEGORIES = [
  {
    id: "products",
    label: "Products & Prices",
    hint: "Products, units, barcodes, branch/customer prices and discount schemes.",
    pullTables: [
      "retail_line_items", "retail_subcategories", "retail_product_groups",
      "departments", "products", "product_units", "product_barcodes",
      "retail_branch_prices", "retail_customer_prices", "retail_schemes",
    ],
    pushEntities: [],
    masterTables: [
      "retail_line_items", "retail_subcategories", "retail_product_groups",
      "departments", "products", "product_units", "product_barcodes",
      "retail_branch_prices", "retail_customer_prices", "retail_schemes",
    ],
  },
  {
    id: "stock",
    label: "Stock",
    hint: "Stock quantities, batches, locations, adjustments, counts and transfers.",
    pullTables: [
      "stock_locations", "stock_batches", "retail_stock_adjustments",
      "retail_stock_counts", "retail_stock_count_lines",
      "stock_transfers", "stock_transfer_items", "stock_transfer_batches",
    ],
    pushEntities: ["stock_adjustment", "stock_count", "stock_transfer"],
    masterTables: ["stock_locations"],
  },
  {
    id: "customers",
    label: "Customers",
    hint: "Customer records and customer types. Balances ride with Expenses, Payments & Ledgers.",
    pullTables: ["retail_customer_types", "customers"],
    pushEntities: [],
    masterTables: ["retail_customer_types", "customers"],
  },
  {
    id: "suppliers",
    label: "Suppliers",
    hint: "Supplier records. Balances ride with Expenses, Payments & Ledgers.",
    pullTables: ["suppliers"],
    pushEntities: [],
    masterTables: ["suppliers"],
  },
  {
    id: "sales",
    label: "Sales & Returns",
    hint: "Bills, bill lines, sale returns and voids from every counter.",
    pullTables: [
      "retail_sales", "retail_sale_items",
      "retail_sale_returns", "retail_sale_return_items",
    ],
    pushEntities: ["sale", "sale_void"],
    masterTables: [],
  },
  {
    id: "purchases",
    label: "Purchases & Returns",
    hint: "GRNs (goods received) and purchase returns to suppliers.",
    pullTables: [
      "retail_grns", "retail_grn_items",
      "retail_purchase_returns", "retail_purchase_return_lines",
    ],
    pushEntities: ["grn", "purchase_return"],
    masterTables: [],
  },
  {
    id: "money",
    label: "Expenses, Payments & Ledgers",
    hint: "Expenses, customer/supplier payments, Head Office, receiving, bank and both ledgers.",
    pullTables: [
      "retail_banks", "accounts", "expense_categories", "h_office_accounts",
      "expenses", "retail_cash_movements",
      "credit_transactions", "supplier_transactions",
    ],
    pushEntities: ["expense", "supplier_entry", "customer_entry", "cash_movement"],
    masterTables: ["retail_banks", "accounts", "expense_categories", "h_office_accounts"],
  },
  {
    id: "users",
    label: "Users & Permissions",
    hint: "Users, logins/PINs, roles, permission ticks and salespersons.",
    pullTables: [
      "roles", "users", "user_credentials", "retail_salespersons",
      "retail_role_permissions", "retail_user_permissions",
    ],
    pushEntities: [],
    masterTables: [
      "roles", "users", "user_credentials", "retail_salespersons",
      "retail_role_permissions", "retail_user_permissions",
    ],
  },
  {
    id: "settings",
    label: "Settings & Themes",
    hint: "Shop settings, theme, slip/label designs, payment methods and tax. Printer stays on this PC.",
    pullTables: [
      "payment_methods", "tax_profiles", "retail_label_templates",
      "retail_receipt_designs", "loyalty_settings", "tenant_settings",
      // The sync settings themselves (owner Dec 22): settable
      // from live or offline, newer change wins both ways.
      "offline_sync_settings",
    ],
    pushEntities: [],
    masterTables: [
      "branches", "payment_methods", "tax_profiles",
      "retail_label_templates", "retail_receipt_designs",
      "loyalty_settings", "tenant_settings", "offline_sync_settings",
    ],
  },
  {
    id: "held",
    label: "Held Bills & Sessions",
    hint: "Held bills and counter sessions (open, float and close).",
    pullTables: ["retail_cash_counts", "retail_held_receipts"],
    pushEntities: ["held_receipt", "session_open", "session_close"],
    masterTables: [],
  },
];

export const SYNC_CATEGORY_IDS = SYNC_CATEGORIES.map((c) => c.id);

/** Tables that always pull so data can never mix between shops. */
export const CORE_PULL_TABLES = ["tenants", "branches"];

/**
 * Per-PC device columns living inside a synced settings row.
 * Sync never overwrites them in either direction: the printer
 * name set on this computer stays on this computer, and a live
 * printer name never lands here (owner Dec 22).
 */
export const DEVICE_SETTING_COLUMNS = {
  tenant_settings: ["kitchen_printer_name", "cashier_printer_name"],
  user_credentials: ["failed_login_count", "locked_until"],
};

const TABLE_CATEGORY = new Map();
for (const cat of SYNC_CATEGORIES) {
  for (const t of cat.pullTables) TABLE_CATEGORY.set(t, cat.id);
}
const ENTITY_CATEGORY = new Map();
for (const cat of SYNC_CATEGORIES) {
  for (const e of cat.pushEntities) ENTITY_CATEGORY.set(e, cat.id);
}
const MASTER_TABLE_CATEGORY = new Map();
for (const cat of SYNC_CATEGORIES) {
  for (const t of cat.masterTables) MASTER_TABLE_CATEGORY.set(t, cat.id);
}

export function categoryForPullTable(table) {
  return TABLE_CATEGORY.get(table) ?? null;
}
export function categoryForPushEntity(entity) {
  return ENTITY_CATEGORY.get(entity) ?? null;
}
export function categoryForMasterTable(table) {
  return MASTER_TABLE_CATEGORY.get(table) ?? null;
}

/** Every master table captured by the local change triggers. */
export const MASTER_SYNC_TABLES = [...MASTER_TABLE_CATEGORY.keys()];

/**
 * Normalize the saved category switches. Anything missing or
 * malformed means ON — the default is full two-way sync, and a
 * corrupt settings file must never silently stop data moving.
 */
export function normalizeCategorySettings(raw) {
  const out = {};
  for (const id of SYNC_CATEGORY_IDS) {
    const v = raw && typeof raw === "object" ? raw[id] : null;
    out[id] = {
      pull: !v || typeof v !== "object" ? true : v.pull !== false,
      push: !v || typeof v !== "object" ? true : v.push !== false,
    };
  }
  return out;
}

export const SYNC_INTERVALS = [1, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

// Explicit sync choices (owner Dec 22, 2026): opening the Sync
// popup or connecting NEVER imports by itself. The owner presses
// one of these: "selected" = Sync Now with the ticked categories,
// "import-all" = full live -> offline import of the ticked pull
// categories, "full-everything" = every category both ways for
// this one run. "auto" is the background timer: delta only, and
// it never runs the first full import on its own.
// "upload-first" (owner Dec 24, 2026): the first attach to a
// FRESH sync server — this computer's data goes UP first and
// nothing is imported at all in that run. Manual-only: it is
// never a live-side request mode and auto never picks it.
export const SYNC_MODES = ["selected", "import-all", "full-everything", "upload-first", "resend", "auto"];

/** Canonical origin for comparing two sync server addresses. */
export function syncServerOrigin(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * First-sync state is PER SERVER (owner Dec 24, 2026): the
 * first import is never automatic — not on the very first
 * connect, and not again when the owner moves this computer
 * to a new sync address (fresh subdomain). A full import
 * completed against the OLD address does not count for the
 * new one: auto sync waits for the owner's click, exactly
 * like the first time.
 */
export function firstSyncPendingForServer({ fullImportCompletedAt, stateServerUrl, serverUrl }) {
  if (!fullImportCompletedAt) return true;
  const a = syncServerOrigin(stateServerUrl);
  const b = syncServerOrigin(serverUrl);
  if (!a || !b) return true;
  return a !== b;
}

export function normalizeSyncRequest(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!["selected", "import-all", "full-everything"].includes(raw.mode)) return null;
  const at = typeof raw.requestedAt === "string" ? raw.requestedAt : null;
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  return { mode: raw.mode, requestedAt: at };
}

/**
 * Pure run decision. Returns the effective mode, or
 * { wait: true } when an auto run must not import because the
 * owner has not chosen an import option yet. A live-side request
 * (owner pressed Import All / Full Everything on live) counts as
 * the owner's explicit choice and is honoured once.
 */
export function decideSyncRun({ mode, fullImportCompletedAt, syncRequest, handledRequestAt }) {
  const req = normalizeSyncRequest(syncRequest);
  const reqFresh = req && req.requestedAt !== handledRequestAt;
  if (mode === "auto") {
    if (reqFresh) return { mode: req.mode, request: req };
    if (!fullImportCompletedAt) return { wait: true, reason: "waiting-import-choice" };
    return { mode: "selected", request: null };
  }
  const m = SYNC_MODES.includes(mode) ? mode : "selected";
  // (GAP-B, sync audit Dec 24) A manual Sync Now (selected) must
  // not silently swallow a fresh live-side request for a BIGGER
  // run: the request is upgraded to its own mode, so the run
  // that marks it handled is the run the owner on live actually
  // asked for. A manual Import All / Full Everything / Upload
  // First Time keeps its own mode as pressed.
  if (m === "selected" && reqFresh && req && req.mode !== "selected") {
    return { mode: req.mode, request: req };
  }
  return { mode: m, request: reqFresh ? req : null };
}

export function allCategoriesOn() {
  const out = {};
  for (const id of SYNC_CATEGORY_IDS) out[id] = { pull: true, push: true };
  return out;
}

/** Whole sync-settings.json shape, normalized with defaults. */
export function normalizeSyncSettings(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    syncEnabled: r.syncEnabled !== false,
    autoSync: r.autoSync !== false,
    intervalMinutes: SYNC_INTERVALS.includes(Number(r.intervalMinutes))
      ? Number(r.intervalMinutes)
      : 5,
    categories: normalizeCategorySettings(r.categories),
    // When the owner last changed these settings on either
    // side; the newer change wins live <-> offline.
    updatedAt:
      typeof r.updatedAt === "string" && Number.isFinite(Date.parse(r.updatedAt))
        ? r.updatedAt
        : null,
    // Owner pressed Import All / Full Everything on live; the
    // offline main honours it once on its next sync run.
    syncRequest: normalizeSyncRequest(r.syncRequest),
  };
}

export function loadSyncSettings(dataDir) {
  const file = join(dataDir, "sync-settings.json");
  if (!existsSync(file)) return normalizeSyncSettings({});
  try {
    return normalizeSyncSettings(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return normalizeSyncSettings({});
  }
}

export function pullEnabled(categories, table) {
  if (CORE_PULL_TABLES.includes(table)) return true;
  // The sync settings themselves always travel (control plane):
  // otherwise turning a direction OFF on live could never be
  // turned back ON from live.
  if (table === "offline_sync_settings") return true;
  const id = categoryForPullTable(table);
  if (!id) return true; // unmapped repair/core pass — never block
  return normalizeCategorySettings(categories)[id].pull;
}

export function pushEnabled(categories, entity, payload) {
  const cats = normalizeCategorySettings(categories);
  if (entity === "master") {
    if (payload?.table === "offline_sync_settings") return true;
    const id = categoryForMasterTable(payload?.table);
    return id ? cats[id].push : false;
  }
  const id = categoryForPushEntity(entity);
  return id ? cats[id].push : false;
}

/** Pending outbox rows grouped per category (popup badges). */
export function pendingByCategory(rows) {
  const out = {};
  for (const id of SYNC_CATEGORY_IDS) out[id] = 0;
  for (const row of rows ?? []) {
    const entity = row.entity ?? row[0];
    const payload = row.payload ?? null;
    const id =
      entity === "master"
        ? categoryForMasterTable(payload?.table)
        : categoryForPushEntity(entity);
    if (id) out[id] += Number(row.n ?? row.count ?? 1) || 0;
  }
  return out;
}

/**
 * Conflict rule (owner Dec 22): the newer change wins, the loser
 * is kept in the conflict log. Equal timestamps keep the local
 * row on pull and let the offline row win on push, so both
 * directions settle on the same winner instead of flip-flopping.
 */
export function newerWins(localAt, remoteAt) {
  const l = Date.parse(localAt ?? "");
  const r = Date.parse(remoteAt ?? "");
  if (!Number.isFinite(r)) return "local";
  if (!Number.isFinite(l)) return "remote";
  return r > l ? "remote" : "local";
}
