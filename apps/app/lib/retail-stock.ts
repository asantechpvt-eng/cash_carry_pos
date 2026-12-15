// Pure retail stock logic (038, Retail POS C1) — GRN payload parsing,
// batch-merge planning, stock totals and alert classification.
// No DB and no server imports (mirrors lib/retail-product-payload.ts /
// lib/customers.ts), so lib/retail-stock.test.ts can cover it directly
// with node --test. The DB side lives in lib/retail-stock-store.ts.
//
// Threshold note (Xona parity P3): the low-stock level defaults to
// LOW_STOCK_THRESHOLD = 5 base units (the Xona default) and is
// tenant-customizable via Retail Settings
// (tenant_settings.retail_low_stock_threshold, migration 140,
// lib/retail-wave1-settings.ts). The stock API resolves the tenant's
// level and passes it into isLowStock / stockStatus / the filters
// below, so the pure helpers here always take an explicit threshold
// and never silently fall back to a different one. Products still
// have NO per-product reorder field — one tenant level applies to
// every product; the product form must NOT gain a single expiry
// date either (expiry is per-batch, see parseGrnBody).

import { asPaisa, rupeesToPaisa } from "./money.ts";

// Movement kinds (167, Phase 1 stock truth) — the labels for the
// per-product movement history, shared by the store (server) and
// the movement screen (client). Kinds live here, not in the store,
// so the client never imports server code.
export type MovementKind =
  | "grn"
  | "sale"
  | "sale_return"
  | "sale_void"
  | "adjustment"
  | "audit"
  | "transfer_out"
  | "transfer_in"
  | "purchase_return"
  | "production_use"
  | "production";

/** Kinds that count as a return of stock — shown on the Movement
 *  screen's "Return movement" tab (owner Dec 7, 2026): goods that
 *  came back from a customer (sale returns + voided sales) and
 *  goods sent back to the supplier (purchase returns). */
export const RETURN_MOVEMENT_KINDS: MovementKind[] = [
  "sale_return",
  "sale_void",
  "purchase_return",
];

/** Kinds for the Movement screen's per-type tabs (owner Dec 8, 2026):
 *  "Sale" = only order-punch sales (a sale is a completed bill line
 *  with base_qty >= 0 — negative-qty return lines are NOT sales,
 *  they belong to the Return tab); "Purchase" = only GRN receipts;
 *  "Purchase Return" = only goods sent back to the supplier. */
export const SALE_MOVEMENT_KINDS: MovementKind[] = ["sale"];
export const PURCHASE_MOVEMENT_KINDS: MovementKind[] = ["grn"];
export const PURCHASE_RETURN_MOVEMENT_KINDS: MovementKind[] = [
  "purchase_return",
];
/** More per-kind tabs (owner Dec 8, 2026 — every movement kind
 *  gets a tab): sale returns, voided sales, stock adjustments,
 *  transfers in/out, and karkhana production — "Production Use"
 *  (stock consumed in production) and "Production" (finished
 *  goods produced) are SEPARATE tabs, so no kind is ever hidden. */
export const SALE_RETURN_MOVEMENT_KINDS: MovementKind[] = ["sale_return"];
export const VOIDED_SALE_MOVEMENT_KINDS: MovementKind[] = ["sale_void"];
export const ADJUSTMENT_MOVEMENT_KINDS: MovementKind[] = ["adjustment"];
/** Audit-count variance (owner Dec 8, 2026 — every kind gets a
 *  tab): stock found short/extra in an audit count. Separate from
 *  plain adjustments, which exclude audit reasons. */
export const AUDIT_MOVEMENT_KINDS: MovementKind[] = ["audit"];
export const TRANSFER_IN_MOVEMENT_KINDS: MovementKind[] = ["transfer_in"];
export const TRANSFER_OUT_MOVEMENT_KINDS: MovementKind[] = ["transfer_out"];
export const PRODUCTION_USE_MOVEMENT_KINDS: MovementKind[] = [
  "production_use",
];
export const PRODUCTION_MOVEMENT_KINDS: MovementKind[] = ["production"];

export const MOVEMENT_KIND_LABELS: Record<MovementKind, string> = {
  grn: "Purchase received",
  sale: "Sale",
  sale_return: "Sale return — stock returned",
  sale_void: "Sale voided — stock returned",
  adjustment: "Stock adjustment",
  audit: "Audit adjustment",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  purchase_return: "Returned to supplier",
  production_use: "Used in production",
  production: "Produced in karkhana",
};

/** Base units at or below which a product counts as low stock. */
export const LOW_STOCK_THRESHOLD = 5;

/** Effective low-stock level for one product (Xona clone, migration
 *  144): the product's own level when set, else the tenant default.
 *  A stored 0 is a real level (alert at zero on hand), so only null /
 *  undefined fall through — never `??` on a falsy check. */
export function effectiveLowStockThreshold(
  productAlert: number | null | undefined,
  tenantThreshold: number = LOW_STOCK_THRESHOLD,
): number {
  return productAlert ?? tenantThreshold;
}

/** Days ahead that count as "expiring soon" for stock alerts. */
export const EXPIRING_SOON_DAYS = 30;

/** Batch number used on stock_batches when a GRN line names none
 *  (stock_batches.batch_no is NOT NULL in 036). */
export const NO_BATCH = "NO-BATCH";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidValue(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Parse a `?branch=<id|all>` query param (DoE combined): absent or
 * "all" means unscoped (null); a well-formed UUID means that
 * branch; anything else is an error — "branch must be a valid id".
 * The check runs BEFORE any SQL: without it the value reaches a
 * query that casts it to uuid and Postgres throws, surfacing as a
 * 500 (the cash-counts GET was the first instance, fixed by DoE
 * Train B with the same rule; this is the shared form of it). A
 * well-formed but unknown id passes validation here; each route's
 * own branch-existence check still refuses it as "Unknown branch".
 */
export function parseRetailBranchParam(
  value: string | null,
): { branchId: string | null } | { error: string } {
  if (value === null || value === "all") return { branchId: null };
  if (!isUuidValue(value)) return { error: "branch must be a valid id" };
  return { branchId: value };
}

function reqString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function optString(value: unknown, max = 200): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

/** A quantity in base units: finite, > 0, at most 3 decimal places
 *  (the numeric(14,3) columns), or null when invalid. A numeric
 *  string is accepted too — the Direct Purchase popup keeps qty as
 *  the typed string ("100"), and rejecting it made every stock-in
 *  line read as quantity 0 (owner Dec 13, 2026: QTY 100, Total
 *  Rs 0, "must be above 0"). The string form is strict: digits with
 *  an optional 1–3 decimal fraction, nothing else. */
export function parseQty(value: unknown): number | null {
  if (typeof value === "string") {
    const s = value.trim();
    if (!/^\d+(\.\d{1,3})?$/.test(s) && !/^\.\d{1,3}$/.test(s)) return null;
    value = Number(s);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0 || value > 1_000_000_000) return null;
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) return null;
  return value;
}

/** An optional YYYY-MM-DD calendar date, or null/undefined. */
export function parseExpiryDate(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return undefined;
  // Reject rollovers like 2026-02-31.
  if (d.toISOString().slice(0, 10) !== s) return undefined;
  return s;
}

export interface GrnItemInput {
  product_id: string;
  qty: number;
  /** Cost per base unit, integer paisa. */
  cost_paisa: number;
  batch_no: string | null;
  /** Expiry date, YYYY-MM-DD. OPTIONAL on stock-in (owner Dec 7,
   *  2026 — a line without one saves NULL; a given date must be
   *  today or later, enforced by parseGrnBody). Expiry is
   *  per-batch — never a product-level date. */
  expiry_date: string | null;
  /** Manufacturing date, YYYY-MM-DD (owner Dec 12, 2026 — stickers
   *  must show MFG). OPTIONAL on the line: blank defaults to the
   *  GRN date (the `today` parse day) at parseGrnBody, so a batch
   *  always has an MFG to print unless the pack says otherwise.
   *  A given date must be today or earlier, and on or before the
   *  expiry when both are given. Per-batch, like expiry. */
  mfg_date: string | null;
  /** (172, Candela C4) In-GRN discount % on this line (0–100); the
   *  line discount total is derived from it at create time. */
  discount_percent?: number | null;
  /** (172, Candela C4) Purchase-tax % on this line (0–100); defaults
   *  to the product's C2 purchase_tax_percent. The line purchase-tax
   *  total is derived from it at create time, per the product's
   *  purchase_tax_basis. */
  purchase_tax_percent?: number | null;
  /** (172, Candela C4) Per-line comment (free text, shown on the
   *  GRN detail + printout). */
  comment?: string | null;
}

export interface GrnInput {
  supplier_name: string;
  supplier_id: string | null;
  branch_id: string | null;
  items: GrnItemInput[];
  /** (172, Candela C4) Optional header depth — all nullable; absent
   *  means "not recorded", never a guessed value. */
  invoice_no?: string | null;
  invoice_amount_paisa?: number | null;
  bill_no?: string | null;
  bill_date?: string | null;
  due_date?: string | null;
  payment_mode?: "cash" | "credit" | null;
  comments?: string | null;
  po_id?: string | null;
  loading_expense_paisa?: number;
  freight_expense_paisa?: number;
  other_expense_paisa?: number;
  advance_tax_percent?: number | null;
  advance_tax_paisa?: number;
  adj_amount_paisa?: number;
}

/** (172, Candela C4) An optional non-negative money amount, rupees
 *  or integer paisa — null when absent, an error string when malformed.
 *  `rupees` accepts a plain number or a decimal string; `paisa`
 *  accepts an integer number only (same convention as parseGrnBody's
 *  cost fields). */
function parseOptionalPaisa(value: unknown, field: string): number | null | string {
  if (value === undefined || value === null || value === "") return null;
  let parsed: number | null;
  if (typeof value === "number") {
    parsed = Number.isInteger(value) ? value : null;
  } else if (typeof value === "string" && /^\d+(\.\d{1,2})?$/.test(value.trim())) {
    parsed = rupeesToPaisa(value.trim());
  } else {
    parsed = null;
  }
  if (parsed === null || parsed < 0) return `${field} must be a valid non-negative amount`;
  return parsed;
}

/** (172, Candela C4) Like parseOptionalPaisa but signed — the GRN
 *  adjustment amount may be negative. `rupeesToPaisa` refuses
 *  negatives, so the sign is handled here. */
function parseOptionalSignedPaisa(value: unknown, field: string): number | null | string {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return `${field} must be a valid amount`;
    return value;
  }
  if (typeof value === "string") {
    const m = /^(-?)(\d+)(\.\d{1,2})?$/.exec(value.trim());
    if (!m) return `${field} must be a valid amount`;
    const sign = m[1] === "-" ? -1 : 1;
    const frac = (m[3] ?? ".").slice(1).padEnd(2, "0");
    return sign * (parseInt(m[2], 10) * 100 + parseInt(frac, 10));
  }
  return `${field} must be a valid amount`;
}

/** (172, Candela C4) An optional percentage, 0–100, up to 3 decimals. */
function parseOptionalPercent(value: unknown, field: string): number | null | string {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 100) return `${field} must be a percentage between 0 and 100`;
  if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6) return `${field} must have at most 3 decimal places`;
  return n;
}

/** (172, Candela C4) An optional YYYY-MM-DD calendar date (no
 *  today-or-later rule — a due date or bill date may be in the past). */
function parseOptionalDate(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return undefined;
  return s;
}

/**
 * Parse a POST /api/retail/grns body:
 *   { supplierName (or supplier_name), supplierId?, branchId?,
 *     items: [{ productId, qty, costPaisa | cost, batchNo?, expiryDate, mfgDate }] }
 * Cost follows the house convention: rupees (`cost`) or integer paisa
 * (`costPaisa`), never both; absent cost defaults to 0 (a free / bonus
 * delivery is legitimate, a malformed one is not).
 * Expiry is OPTIONAL on every line (owner Dec 7, 2026): a line
 * without an expiry saves with expiry_date NULL and the batch
 * lands with no expiry (FEFO/expiry reports skip it, as they
 * already do for legacy NULL-expiry batches). When an expiry IS
 * given it must be today or later — a batch already expired on
 * arrival is refused with a plain message. `today` is injectable
 * (YYYY-MM-DD) so tests can pin the boundary; it defaults to the
 * current UTC calendar day.
 * MFG is OPTIONAL on every line (owner Dec 12, 2026 — stickers
 * must show MFG): a blank line defaults to the GRN date (`today`),
 * so every new batch has an MFG to print. A given date must be a
 * real YYYY-MM-DD date, today or earlier, and on or before the
 * expiry when both are given.
 */
export function parseGrnBody(
  body: Record<string, unknown>,
  today = new Date().toISOString().slice(0, 10),
): GrnInput | { error: string } {
  const supplier_name = reqString(
    body.supplierName ?? body.supplier_name,
    200,
  );
  if (!supplier_name) return { error: "Supplier name is required" };

  let supplier_id: string | null = null;
  const rawSupplier = body.supplierId ?? body.supplier_id;
  if (rawSupplier !== undefined && rawSupplier !== null && rawSupplier !== "") {
    if (!isUuidValue(rawSupplier)) return { error: "supplierId must be a valid id" };
    supplier_id = rawSupplier;
  }
  let branch_id: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    if (!isUuidValue(rawBranch)) return { error: "branchId must be a valid id" };
    branch_id = rawBranch;
  }

  // (172, Candela C4) Optional header depth — validated, never guessed.
  const invoice_no = optString(body.invoiceNo ?? body.invoice_no, 60);
  if (invoice_no === undefined) return { error: "invoiceNo must be a string (max 60 characters)" };
  const invoice_amount_paisa = parseOptionalPaisa(
    body.invoiceAmountPaisa ?? body.invoice_amount_paisa ?? body.invoiceAmount,
    "invoiceAmount",
  );
  if (typeof invoice_amount_paisa === "string") return { error: invoice_amount_paisa };
  const bill_no = optString(body.billNo ?? body.bill_no, 60);
  if (bill_no === undefined) return { error: "billNo must be a string (max 60 characters)" };
  const bill_date = parseOptionalDate(body.billDate ?? body.bill_date);
  if (bill_date === undefined) return { error: "billDate must be a YYYY-MM-DD date" };
  const due_date = parseOptionalDate(body.dueDate ?? body.due_date);
  if (due_date === undefined) return { error: "dueDate must be a YYYY-MM-DD date" };
  let payment_mode: "cash" | "credit" | null = null;
  const rawPayment = body.paymentMode ?? body.payment_mode;
  if (rawPayment !== undefined && rawPayment !== null && rawPayment !== "") {
    if (rawPayment !== "cash" && rawPayment !== "credit") {
      return { error: "paymentMode must be cash or credit" };
    }
    payment_mode = rawPayment;
  }
  const comments = optString(body.comments, 1000);
  if (comments === undefined) return { error: "comments must be a string (max 1000 characters)" };
  let po_id: string | null = null;
  const rawPo = body.poId ?? body.po_id;
  if (rawPo !== undefined && rawPo !== null && rawPo !== "") {
    if (!isUuidValue(rawPo)) return { error: "poId must be a valid id" };
    po_id = rawPo;
  }
  const loading_expense_paisa = parseOptionalPaisa(
    body.loadingExpensePaisa ?? body.loading_expense_paisa ?? body.loadingExpense,
    "loadingExpense",
  );
  if (typeof loading_expense_paisa === "string") return { error: loading_expense_paisa };
  const freight_expense_paisa = parseOptionalPaisa(
    body.freightExpensePaisa ?? body.freight_expense_paisa ?? body.freightExpense,
    "freightExpense",
  );
  if (typeof freight_expense_paisa === "string") return { error: freight_expense_paisa };
  const other_expense_paisa = parseOptionalPaisa(
    body.otherExpensePaisa ?? body.other_expense_paisa ?? body.otherExpense,
    "otherExpense",
  );
  if (typeof other_expense_paisa === "string") return { error: other_expense_paisa };
  const advance_tax_percent = parseOptionalPercent(
    body.advanceTaxPercent ?? body.advance_tax_percent,
    "advanceTaxPercent",
  );
  if (typeof advance_tax_percent === "string") return { error: advance_tax_percent };
  const advance_tax_paisa = parseOptionalPaisa(
    body.advanceTaxPaisa ?? body.advance_tax_paisa ?? body.advanceTax,
    "advanceTax",
  );
  if (typeof advance_tax_paisa === "string") return { error: advance_tax_paisa };
  // Adj amount is signed (a negative adjustment is legitimate);
  // parseOptionalPaisa refuses negatives, so it has its own parse.
  const adj_amount_paisa = parseOptionalSignedPaisa(
    body.adjAmountPaisa ?? body.adj_amount_paisa ?? body.adjAmount,
    "adjAmount",
  );
  if (typeof adj_amount_paisa === "string") return { error: adj_amount_paisa };

  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
    return { error: "items must be a non-empty array (max 100)" };
  }
  const items: GrnItemInput[] = [];
  for (let i = 0; i < body.items.length; i++) {
    const raw = body.items[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Line ${i + 1}: each item must be an object` };
    }
    const product_id = raw.productId ?? raw.product_id;
    if (!isUuidValue(product_id)) {
      return { error: `Line ${i + 1}: productId is required` };
    }
    const qty = parseQty(raw.qty);
    if (qty === null) {
      return { error: `Line ${i + 1}: quantity must be above 0 (up to 3 decimals, in base units)` };
    }
    const hasRupees = raw.cost !== undefined && raw.cost !== null;
    const hasPaisa = raw.costPaisa !== undefined && raw.costPaisa !== null;
    if (hasRupees && hasPaisa) {
      return { error: `Line ${i + 1}: provide either cost or costPaisa, not both` };
    }
    let cost_paisa = 0;
    if (hasRupees || hasPaisa) {
      const parsed = hasRupees ? rupeesToPaisa(raw.cost) : asPaisa(raw.costPaisa);
      if (parsed === null) {
        return { error: `Line ${i + 1}: cost must be a valid non-negative amount` };
      }
      cost_paisa = parsed;
    } else if (raw.cost_paisa !== undefined && raw.cost_paisa !== null) {
      const parsed = asPaisa(raw.cost_paisa);
      if (parsed === null) {
        return { error: `Line ${i + 1}: cost must be a valid non-negative amount` };
      }
      cost_paisa = parsed;
    }
    const batch_no = optString(raw.batchNo ?? raw.batch_no, 120);
    if (batch_no === undefined) {
      return { error: `Line ${i + 1}: batchNo must be a string` };
    }
    // Expiry is optional (owner Dec 7, 2026): blank saves NULL.
    // A given date must be a real YYYY-MM-DD date, today or later.
    const rawExpiry = raw.expiryDate ?? raw.expiry_date;
    const expiry_date = parseExpiryDate(rawExpiry);
    if (expiry_date === undefined) {
      return { error: `Line ${i + 1}: expiryDate must be a YYYY-MM-DD date` };
    }
    if (expiry_date !== null && expiry_date < today) {
      return { error: `Line ${i + 1}: expiryDate must be today or later — expired stock cannot be received` };
    }
    // MFG is optional (owner Dec 12, 2026): blank defaults to the
    // GRN date so the batch always has an MFG for the sticker. A
    // given date must be real, today or earlier, and on or before
    // the expiry when both are given.
    const rawMfg = raw.mfgDate ?? raw.mfg_date;
    let mfg_date = parseExpiryDate(rawMfg);
    if (mfg_date === undefined) {
      return { error: `Line ${i + 1}: mfgDate must be a YYYY-MM-DD date` };
    }
    if (mfg_date === null) {
      mfg_date = today;
    } else {
      if (mfg_date > today) {
        return { error: `Line ${i + 1}: mfgDate must be today or earlier — a future manufacturing date cannot be received` };
      }
      if (expiry_date !== null && mfg_date > expiry_date) {
        return { error: `Line ${i + 1}: mfgDate must be on or before expiryDate` };
      }
    }
    // (172, Candela C4) In-GRN discount % and purchase-tax % on the
    // line; per-line comment. Discount/tax totals are derived from
    // these at create time, never typed as money directly.
    const discount_percent = parseOptionalPercent(
      raw.discountPercent ?? raw.discount_percent,
      `Line ${i + 1}: discountPercent`,
    );
    if (typeof discount_percent === "string") return { error: discount_percent };
    const purchase_tax_percent = parseOptionalPercent(
      raw.purchaseTaxPercent ?? raw.purchase_tax_percent,
      `Line ${i + 1}: purchaseTaxPercent`,
    );
    if (typeof purchase_tax_percent === "string") return { error: purchase_tax_percent };
    const comment = optString(raw.comment, 200);
    if (comment === undefined) {
      return { error: `Line ${i + 1}: comment must be a string (max 200 characters)` };
    }
    items.push({ product_id, qty, cost_paisa, batch_no, expiry_date, mfg_date, discount_percent, purchase_tax_percent, comment });
  }
  return {
    supplier_name,
    supplier_id,
    branch_id,
    items,
    invoice_no,
    invoice_amount_paisa,
    bill_no,
    bill_date,
    due_date,
    payment_mode,
    comments,
    po_id,
    loading_expense_paisa: loading_expense_paisa ?? 0,
    freight_expense_paisa: freight_expense_paisa ?? 0,
    other_expense_paisa: other_expense_paisa ?? 0,
    advance_tax_percent,
    advance_tax_paisa: advance_tax_paisa ?? 0,
    adj_amount_paisa: adj_amount_paisa ?? 0,
  };
}

/** (172, Candela C4) A draft-GRN header patch. Every field is
 *  optional: absent means "leave unchanged", null means "clear"
 *  (nullable columns go to NULL, NOT NULL numerics go to 0).
 *  `items` carries per-line edits ({ id, qty?, cost_paisa?,
 *  discount_percent?, purchase_tax_percent?, comment? }) — a qty
 *  or cost edit recomputes every line/header total in the store
 *  (audit Dec 15: a qty PATCH was silently ignored). */
export interface GrnDraftPatchInput {
  invoice_no?: string | null;
  invoice_amount_paisa?: number | null;
  bill_no?: string | null;
  bill_date?: string | null;
  due_date?: string | null;
  payment_mode?: "cash" | "credit" | null;
  comments?: string | null;
  loading_expense_paisa?: number | null;
  freight_expense_paisa?: number | null;
  other_expense_paisa?: number | null;
  advance_tax_percent?: number | null;
  advance_tax_paisa?: number | null;
  adj_amount_paisa?: number | null;
  items?: {
    id: string;
    qty?: number;
    cost_paisa?: number;
    discount_percent?: number | null;
    purchase_tax_percent?: number | null;
    comment?: string | null;
  }[];
}

/**
 * Parse a PATCH /api/retail/grns/[id] body (draft GRNs only — the
 * store refuses a received GRN). Same validation as parseGrnBody for
 * the fields it shares; a body with no recognised field is refused
 * so a typo'd PATCH cannot silently do nothing.
 */
export function parseGrnDraftPatchBody(
  body: Record<string, unknown>,
): { patch: GrnDraftPatchInput } | { error: string } {
  const patch: GrnDraftPatchInput = {};
  let present = 0;
  const snakeKey = (camel: string) => camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  // An explicit null CLEARS the field, so presence is checked with
  // hasOwnProperty — `??` would swallow a null into "absent".
  const rawField = (camel: string): unknown =>
    Object.prototype.hasOwnProperty.call(body, camel)
      ? body[camel]
      : body[snakeKey(camel)];
  const takeString = (key: string, max: number): string | null | undefined | "ERR" => {
    const raw = rawField(key);
    if (raw === undefined) return undefined;
    present += 1;
    if (raw === null) return null;
    const s = optString(raw, max);
    return s === undefined ? "ERR" : s;
  };
  const takePaisa = (key: string): number | null | undefined | string => {
    const raw = rawField(key);
    if (raw === undefined) return undefined;
    present += 1;
    if (raw === null) return null;
    const parsed = parseOptionalPaisa(raw, key);
    return typeof parsed === "string" ? parsed : parsed;
  };
  const takePercent = (key: string): number | null | undefined | string => {
    const raw = rawField(key);
    if (raw === undefined) return undefined;
    present += 1;
    if (raw === null) return null;
    return parseOptionalPercent(raw, key);
  };
  const takeDate = (key: string): string | null | undefined | "ERR" => {
    const raw = rawField(key);
    if (raw === undefined) return undefined;
    present += 1;
    if (raw === null) return null;
    const parsed = parseOptionalDate(raw);
    return parsed === undefined ? "ERR" : parsed;
  };

  const invoiceNo = takeString("invoiceNo", 60);
  if (invoiceNo === "ERR") return { error: "invoiceNo must be a string (max 60 characters)" };
  if (invoiceNo !== undefined) patch.invoice_no = invoiceNo;
  const invoiceAmount = takePaisa("invoiceAmountPaisa");
  if (typeof invoiceAmount === "string") return { error: invoiceAmount };
  if (invoiceAmount !== undefined) patch.invoice_amount_paisa = invoiceAmount;
  const billNo = takeString("billNo", 60);
  if (billNo === "ERR") return { error: "billNo must be a string (max 60 characters)" };
  if (billNo !== undefined) patch.bill_no = billNo;
  const billDate = takeDate("billDate");
  if (billDate === "ERR") return { error: "billDate must be a YYYY-MM-DD date" };
  if (billDate !== undefined) patch.bill_date = billDate;
  const dueDate = takeDate("dueDate");
  if (dueDate === "ERR") return { error: "dueDate must be a YYYY-MM-DD date" };
  if (dueDate !== undefined) patch.due_date = dueDate;
  const rawPayment = rawField("paymentMode");
  if (rawPayment !== undefined) {
    present += 1;
    if (rawPayment === null) patch.payment_mode = null;
    else if (rawPayment === "cash" || rawPayment === "credit") patch.payment_mode = rawPayment;
    else return { error: "paymentMode must be cash or credit" };
  }
  const comments = takeString("comments", 1000);
  if (comments === "ERR") return { error: "comments must be a string (max 1000 characters)" };
  if (comments !== undefined) patch.comments = comments;
  for (const key of ["loadingExpensePaisa", "freightExpensePaisa", "otherExpensePaisa"] as const) {
    const v = takePaisa(key);
    if (typeof v === "string") return { error: v };
    if (v !== undefined) {
      if (key === "loadingExpensePaisa") patch.loading_expense_paisa = v;
      if (key === "freightExpensePaisa") patch.freight_expense_paisa = v;
      if (key === "otherExpensePaisa") patch.other_expense_paisa = v;
    }
  }
  const advPct = takePercent("advanceTaxPercent");
  if (typeof advPct === "string") return { error: advPct };
  if (advPct !== undefined) patch.advance_tax_percent = advPct;
  const advPaisa = takePaisa("advanceTaxPaisa");
  if (typeof advPaisa === "string") return { error: advPaisa };
  if (advPaisa !== undefined) patch.advance_tax_paisa = advPaisa;
  const rawAdj = rawField("adjAmountPaisa");
  if (rawAdj !== undefined) {
    present += 1;
    if (rawAdj === null) patch.adj_amount_paisa = null;
    else {
      const parsed = parseOptionalSignedPaisa(rawAdj, "adjAmount");
      if (typeof parsed === "string") return { error: parsed };
      patch.adj_amount_paisa = parsed;
    }
  }
  const rawItems = body.items;
  if (rawItems !== undefined) {
    present += 1;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return { error: "items must be a non-empty array of { id, qty?, costPaisa?, comment? }" };
    }
    const items: NonNullable<GrnDraftPatchInput["items"]> = [];
    const seenIds = new Set<string>();
    const allowedItemKeys = new Set([
      "id", "qty", "quantity", "costPaisa", "cost_paisa",
      "discountPercent", "discount_percent",
      "purchaseTaxPercent", "purchase_tax_percent", "comment",
    ]);
    for (let i = 0; i < rawItems.length; i++) {
      const raw = rawItems[i] as Record<string, unknown>;
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || !isUuidValue(raw.id)) {
        return { error: `items[${i}]: id must be a valid id` };
      }
      // Never silently ignore a line field (audit Dec 15: qty was
      // dropped and the PATCH still reported success).
      for (const key of Object.keys(raw)) {
        if (!allowedItemKeys.has(key)) {
          return { error: `items[${i}]: unknown field "${key}"` };
        }
      }
      if (seenIds.has(raw.id as string)) {
        return { error: `items[${i}]: this line is edited twice` };
      }
      seenIds.add(raw.id as string);
      const item: NonNullable<GrnDraftPatchInput["items"]>[number] = {
        id: raw.id as string,
      };
      const rawQty = raw.qty ?? raw.quantity;
      if (rawQty !== undefined) {
        const qty = parseQty(rawQty);
        if (qty === null) return { error: `items[${i}]: qty must be above 0 (max 3 decimal places)` };
        item.qty = qty;
      }
      const rawCost = raw.costPaisa ?? raw.cost_paisa;
      if (rawCost !== undefined) {
        if (typeof rawCost !== "number" || !Number.isInteger(rawCost) || rawCost < 0) {
          return { error: `items[${i}]: costPaisa must be a non-negative whole number of paisa` };
        }
        item.cost_paisa = rawCost;
      }
      for (const [camel, snake, field] of [
        ["discountPercent", "discount_percent", "discount_percent"],
        ["purchaseTaxPercent", "purchase_tax_percent", "purchase_tax_percent"],
      ] as const) {
        const rawPct = Object.prototype.hasOwnProperty.call(raw, camel)
          ? raw[camel]
          : raw[snake];
        if (rawPct !== undefined) {
          if (rawPct === null) {
            item[field] = null;
          } else {
            const pct = parseOptionalPercent(rawPct, `items[${i}].${camel}`);
            if (typeof pct === "string") return { error: pct };
            item[field] = pct;
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(raw, "comment")) {
        const comment = optString(raw.comment, 200);
        if (comment === undefined) return { error: `items[${i}]: comment must be a string (max 200 characters)` };
        item.comment = comment;
      }
      if (Object.keys(item).length === 1) {
        return { error: `items[${i}]: provide qty, costPaisa, a percent, or comment to change` };
      }
      items.push(item);
    }
    patch.items = items;
  }
  if (present === 0) return { error: "Nothing to update — provide at least one field" };
  return { patch };
}

/** Line total in paisa: qty (base units) × cost per base unit, rounded
 *  to the nearest paisa — money is integer paisa everywhere. */
export function grnLineTotalPaisa(item: Pick<GrnItemInput, "qty" | "cost_paisa">): number {
  return Math.round(item.qty * item.cost_paisa);
}

export function grnTotalPaisa(items: readonly Pick<GrnItemInput, "qty" | "cost_paisa">[]): number {
  return items.reduce((sum, item) => sum + grnLineTotalPaisa(item), 0);
}

// ---------------------------------------------------------------------------
// Candela C4 (172) — landed cost, purchase tax, discount, grand total,
// effective batch cost, margins. All pure, all integer paisa.
// ---------------------------------------------------------------------------

export interface GrnLandedLine {
  /** Line gross total in paisa (qty × cost_paisa). */
  gross_paisa: number;
  qty: number;
}

/**
 * Allocate a header landed-cost total across GRN lines, pro-rata by
 * line gross total. When the goods total is 0 (an all-free delivery)
 * the split falls back to pro-rata by quantity. The last line takes
 * the rounding remainder, so the shares always sum to exactly the
 * total. A zero total allocates all zeros.
 */
export function allocateLandedCost(
  lines: readonly GrnLandedLine[],
  totalLandedPaisa: number,
): number[] {
  if (lines.length === 0) return [];
  if (totalLandedPaisa <= 0) return lines.map(() => 0);
  const grossTotal = lines.reduce((s, l) => s + l.gross_paisa, 0);
  const qtyTotal = lines.reduce((s, l) => s + l.qty, 0);
  const byGross = grossTotal > 0;
  const shares = lines.map((l) => {
    const weight = byGross ? l.gross_paisa : l.qty;
    const base = byGross ? grossTotal : qtyTotal;
    if (base <= 0 || weight <= 0) return 0;
    return Math.round((totalLandedPaisa * weight) / base);
  });
  const assigned = shares.reduce((s, v) => s + v, 0);
  shares[shares.length - 1] += totalLandedPaisa - assigned;
  return shares;
}

/** Line discount total in paisa from a % of the line gross total. */
export function grnLineDiscountPaisa(
  grossPaisa: number,
  discountPercent: number | null | undefined,
): number {
  if (!discountPercent) return 0;
  return Math.round((grossPaisa * discountPercent) / 100);
}

/**
 * Line purchase-tax total in paisa. The base follows the product's
 * C2 purchase_tax_basis: 'retail' taxes the retail value
 * (qty × retail price), 'purchase' taxes the purchase value
 * (qty × cost). A null percent or basis taxes nothing.
 */
export function grnLinePurchaseTaxPaisa(args: {
  qty: number;
  cost_paisa: number;
  retail_price_paisa: number;
  purchase_tax_percent: number | null | undefined;
  purchase_tax_basis: "retail" | "purchase" | null | undefined;
}): number {
  const pct = args.purchase_tax_percent;
  if (!pct) return 0;
  const base =
    args.purchase_tax_basis === "retail"
      ? args.qty * args.retail_price_paisa
      : args.qty * args.cost_paisa;
  return Math.round((base * pct) / 100);
}

export interface GrnGrandTotalParts {
  /** Goods gross total (Σ line gross) — the unchanged total_cost_paisa. */
  goods_paisa: number;
  discount_paisa: number;
  landed_paisa: number;
  purchase_tax_paisa: number;
  advance_tax_paisa: number;
  /** Signed adjustment (may be negative). */
  adj_paisa: number;
}

/**
 * The GRN grand total: goods − discounts + landed + purchase tax
 * + advance tax + adj. Purchase/advance tax are shown on the bill
 * but are NOT part of batch cost (see grnEffectiveUnitCostPaisa).
 */
export function grnGrandTotalPaisa(parts: GrnGrandTotalParts): number {
  return (
    parts.goods_paisa -
    parts.discount_paisa +
    parts.landed_paisa +
    parts.purchase_tax_paisa +
    parts.advance_tax_paisa +
    parts.adj_paisa
  );
}

/**
 * The cost a received batch actually lands at, per base unit:
 * (line gross − line discount + line landed share) / qty, rounded.
 * This is the batch cost — landed cost flows into average cost and
 * margins; purchase tax and advance tax do not.
 */
export function grnEffectiveUnitCostPaisa(args: {
  qty: number;
  cost_paisa: number;
  discount_paisa: number;
  landed_paisa: number;
}): number {
  if (!(args.qty > 0)) return 0;
  const net = Math.round(args.qty * args.cost_paisa) - args.discount_paisa + args.landed_paisa;
  return Math.max(0, Math.round(net / args.qty));
}

/** Margin in paisa: retail price minus the effective (landed) cost. */
export function grnMarginPaisa(retailPricePaisa: number, effectiveCostPaisa: number): number {
  return retailPricePaisa - effectiveCostPaisa;
}

/**
 * Margin % on the selling price (gross margin): (retail − cost) /
 * retail × 100, one decimal. Null when there is no retail price to
 * measure against — a zero-price product has no margin %.
 */
export function grnMarginPercent(
  retailPricePaisa: number,
  effectiveCostPaisa: number,
): number | null {
  if (!(retailPricePaisa > 0)) return null;
  return Math.round(((retailPricePaisa - effectiveCostPaisa) / retailPricePaisa) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// DOE audit sweep (Nov 24 2026) — GRN #25/#40 pack & conversion text,
// GRN #28 print-in-sequence ordering. Pure helpers, one definition
// shared by the receive wizard, the saved GRN detail and the
// labels page, so the three screens can never spell a pack
// differently.
// ---------------------------------------------------------------------------

export interface GrnPack {
  unit_name: string;
  factor_to_base: number;
}

/**
 * Display form of one pack's unit name + factor (DoE combined):
 * the factor is a number, never a raw NUMERIC string ("12.0000"
 * from a pg row that skipped Number()), and the unit name reads as
 * a label ("Carton", not "carton"). Shared by formatPacks and
 * formatConversion so the same pack is never spelled two ways on
 * one screen.
 */
function packDisplay(pack: GrnPack): { name: string; factor: number } {
  const name = pack.unit_name ?? "";
  return {
    name: name.length > 0 ? name.charAt(0).toUpperCase() + name.slice(1) : name,
    factor: Number(pack.factor_to_base),
  };
}

/**
 * Pack column text for one product: "Carton × 12", several packs
 * joined with ", ". A pack whose factor is 1 is the base unit
 * itself and is skipped; no packs at all renders "—", never a
 * blank cell that looks like missing data.
 */
export function formatPacks(packs: readonly GrnPack[]): string {
  const parts = packs
    .map((p) => packDisplay(p))
    .filter((p) => p.factor > 1)
    .map((p) => `${p.name} × ${p.factor}`);
  return parts.length > 0 ? parts.join(", ") : "—";
}

/**
 * Conversion detail for one pack: "1 Carton = 12 pcs" — the
 * sentence form Candela shows beside the line while receiving.
 * Null when the pack is the base unit itself (factor 1) or
 * invalid.
 */
export function formatConversion(
  pack: GrnPack,
  baseUnit: string,
): string | null {
  const { name, factor } = packDisplay(pack);
  if (!name || !baseUnit || !(factor > 1)) return null;
  return `1 ${name} = ${factor} ${baseUnit}`;
}

/** Every conversion line for a product's packs, in pack order. */
export function formatConversions(
  packs: readonly GrnPack[],
  baseUnit: string,
): string[] {
  return packs
    .map((p) => formatConversion(p, baseUnit))
    .filter((s): s is string => s !== null);
}

/**
 * Print-in-sequence ordering (GRN #28): the labels for a GRN print
 * in GRN line sequence order — the order the lines appear on the
 * GRN. Given the products to print and the GRN's line product ids
 * in line order, return the products in that order; products not
 * on the GRN keep their input order after the sequenced ones, so
 * an extra hand-picked product never vanishes from the sheet.
 * The definition is pinned here and in fix-notes: sequence IS the
 * GRN line order, not a stored sequence number.
 */
export function sortByGrnSequence<T extends { id: string }>(
  products: readonly T[],
  grnLineProductIds: readonly string[],
): T[] {
  const order = new Map(grnLineProductIds.map((id, i) => [id, i]));
  const sequenced = products.filter((p) => order.has(p.id));
  const extra = products.filter((p) => !order.has(p.id));
  sequenced.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return [...sequenced, ...extra];
}

// ---------------------------------------------------------------------------
// Batch merge planning — the receiving rule, as a pure function.
// ---------------------------------------------------------------------------

export interface BatchKey {
  product_id: string;
  batch_no: string;
  expiry_date: string | null;
  /** Manufacturing date — part of the batch identity (owner Dec 12,
   *  2026): same product + batch + expiry but a different MFG is a
   *  different pile, so each sticker shows its own MFG. */
  mfg_date: string | null;
}

/** The identity a received quantity merges under: same product +
 *  same batch number + same expiry + same MFG (NULL matches NULL). */
export function batchKeyOf(item: Pick<GrnItemInput, "product_id" | "batch_no" | "expiry_date" | "mfg_date">): BatchKey {
  return {
    product_id: item.product_id,
    batch_no: item.batch_no?.trim() ? item.batch_no.trim() : NO_BATCH,
    expiry_date: item.expiry_date,
    mfg_date: item.mfg_date ?? null,
  };
}

export function sameBatch(a: BatchKey, b: BatchKey): boolean {
  return (
    a.product_id === b.product_id &&
    a.batch_no === b.batch_no &&
    a.expiry_date === b.expiry_date &&
    a.mfg_date === b.mfg_date
  );
}

export interface PlannedBatch extends BatchKey {
  /** Total quantity to add under this key (all matching lines summed). */
  qty: number;
  /** Cost per base unit: the WEIGHTED AVERAGE of the merged lines'
   *  costs (DoE money train A) — a cheaper old pile is not
   *  repriced to a dearer new receive, nor the reverse. */
  cost_paisa: number;
}

/**
 * Weighted-average unit cost when a new quantity joins an existing
 * pile at a different cost (DoE money train A): the pile's total
 * value divided by its total quantity, rounded to integer paisa.
 *   10 units @ Rs 100 + 10 @ Rs 120 → Rs 110, not Rs 120.
 * A pile with nothing on hand takes the incoming cost as-is.
 */
export function weightedAverageCostPaisa(
  oldQty: number,
  oldCostPaisa: number,
  newQty: number,
  newCostPaisa: number,
): number {
  const totalQty = oldQty + newQty;
  if (!(totalQty > 0)) return newCostPaisa;
  return Math.max(
    0,
    Math.round((oldQty * oldCostPaisa + newQty * newCostPaisa) / totalQty),
  );
}

/**
 * Collapse GRN lines into one planned stock addition per batch key.
 * Two lines for the same product + batch + expiry + MFG merge into a single
 * addition (their quantities sum) instead of creating two batches;
 * the merged cost is the WEIGHTED AVERAGE of the lines' costs (DoE
 * money train A — the old "latest cost wins" repriced the whole
 * pile to the newest line). The store then merges each plan into an
 * existing stock_batches row with the same key, or inserts a new row
 * when none exists.
 */
export function planBatchMerges(items: readonly GrnItemInput[]): PlannedBatch[] {
  const plans: PlannedBatch[] = [];
  // Exact accumulated value per key (Σ qty × cost, unrounded) so
  // the merged cost is the true weighted average with one rounding
  // at the end — not a chain of rounded averages drifting a paisa
  // per line.
  const values = new Map<PlannedBatch, number>();
  for (const item of items) {
    const key = batchKeyOf(item);
    const existing = plans.find((p) => sameBatch(p, key));
    if (existing) {
      const value = (values.get(existing) ?? 0) + item.qty * item.cost_paisa;
      values.set(existing, value);
      existing.qty = Math.round((existing.qty + item.qty) * 1000) / 1000;
      existing.cost_paisa =
        existing.qty > 0 ? Math.max(0, Math.round(value / existing.qty)) : item.cost_paisa;
    } else {
      const plan: PlannedBatch = { ...key, qty: item.qty, cost_paisa: item.cost_paisa };
      plans.push(plan);
      values.set(plan, item.qty * item.cost_paisa);
    }
  }
  return plans;
}

// ---------------------------------------------------------------------------
// Stock summary + alert classification.
// ---------------------------------------------------------------------------

export type StockStatus = "ok" | "attention" | "alert";

/** Whole days from `today` (YYYY-MM-DD) until `date` (YYYY-MM-DD);
 *  negative when the date is already past. Both are calendar dates —
 *  no timezone conversion is applied. */
export function daysUntil(date: string, today: string): number {
  const a = Date.parse(`${date}T00:00:00Z`);
  const b = Date.parse(`${today}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

export interface StockFacts {
  total_qty: number;
  nearest_expiry: string | null;
  has_expired: boolean;
}

export function isLowStock(totalQty: number, threshold = LOW_STOCK_THRESHOLD): boolean {
  return totalQty <= threshold;
}

export function isExpiringSoon(
  nearestExpiry: string | null,
  today: string,
  withinDays = EXPIRING_SOON_DAYS,
): boolean {
  if (!nearestExpiry) return false;
  const d = daysUntil(nearestExpiry, today);
  return d >= 0 && d <= withinDays;
}

/**
 * One status per product, in the UI's three colours only:
 *   alert     (red)   — an expired batch is on hand;
 *   attention (amber) — low stock (<= threshold) or expiring soon;
 *   ok        (green) — neither.
 * `threshold` is the tenant's low-stock level (default 5); callers
 * that resolved a tenant setting pass it here.
 */
export function stockStatus(facts: StockFacts, today: string, threshold = LOW_STOCK_THRESHOLD): StockStatus {
  if (facts.has_expired) return "alert";
  if (isLowStock(facts.total_qty, threshold) || isExpiringSoon(facts.nearest_expiry, today)) {
    return "attention";
  }
  return "ok";
}

// ---------------------------------------------------------------------------
// Xona-parity Stock Management KPIs + status filters (Phase 3).
// ---------------------------------------------------------------------------

/** The default expiry offered on a new stock-in line: one year from
 *  today (the Xona default). A suggestion only — the cashier may
 *  change it; the server still requires a date today or later. */
export function defaultExpiryDate(today = new Date().toISOString().slice(0, 10)): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Stock-page status filters (Xona: In Stock / Low / Out / Expired).
 *  Definitions, all against the same threshold the low-stock
 *  classification uses:
 *    all      — every catalog product;
 *    in_stock — qty above the threshold;
 *    low      — qty above 0 and at or below the threshold;
 *    out      — qty 0 (no stock on hand at all);
 *    expired  — an expired batch is on hand, whatever the quantity.
 *  In Stock / Low / Out partition every row exactly (disjoint and
 *  exhaustive); Expired is a cross-cutting view — an expired product
 *  also appears under its quantity bucket, and its red Alert pill
 *  says why it needs attention. */
export type StockFilter = "all" | "in_stock" | "low" | "out" | "expired";

export const STOCK_FILTERS: { key: StockFilter; label: string }[] = [
  { key: "all", label: "All Products" },
  { key: "in_stock", label: "In Stock" },
  { key: "low", label: "Low Stock" },
  { key: "out", label: "Out of Stock" },
  { key: "expired", label: "Expired" },
];

export interface StockFilterRow {
  total_qty: number;
  has_expired: boolean;
}

export function filterStockRows<T extends StockFilterRow>(
  rows: readonly T[],
  filter: StockFilter,
  threshold = LOW_STOCK_THRESHOLD,
): T[] {
  switch (filter) {
    case "all":
      return [...rows];
    case "in_stock":
      return rows.filter((r) => r.total_qty > threshold);
    case "low":
      return rows.filter((r) => r.total_qty > 0 && r.total_qty <= threshold);
    case "out":
      return rows.filter((r) => r.total_qty <= 0);
    case "expired":
      return rows.filter((r) => r.has_expired);
  }
}

/** One row's figures for the KPI computation. `stock_value_paisa`
 *  is the batch-cost value (Σ qty × batch cost — the same figure
 *  the stock API has always reported); `stock_retail_value_paisa`
 *  is the same stock valued at the product's current retail price. */
export interface StockKpiRow {
  total_qty: number;
  low_stock: boolean;
  has_expired: boolean;
  expired_batch_count: number;
  stock_value_paisa: number;
  stock_retail_value_paisa: number;
}

export interface StockKpis {
  total_products: number;
  low_stock_count: number;
  out_of_stock_count: number;
  expired_count: number;
  expired_batch_count: number;
  /** Σ qty × batch cost — what the stock on hand cost to buy. */
  purchase_price_paisa: number;
  /** Σ qty × current retail price — what it would sell for. */
  stock_retail_value_paisa: number;
  /** All-time gross profit estimate, passed in by the caller (the
   *  API computes it from retail_sales via
   *  lib/retail-dashboard.grossProfitEstimatePaisa — this function
   *  never re-derives it). */
  total_sales_profit_paisa: number;
}

/**
 * The 7 Xona Stock Management KPI cards, computed from the same
 * per-product rows the table renders — so a card and its filtered
 * list always agree. Every count is a plain count of those rows;
 * both money figures are plain sums of the rows' values, so the
 * cards reconcile with the table row for row.
 */
export function computeStockKpis(
  rows: readonly StockKpiRow[],
  totalSalesProfitPaisa: number,
): StockKpis {
  return {
    total_products: rows.length,
    low_stock_count: rows.filter((r) => r.low_stock).length,
    out_of_stock_count: rows.filter((r) => r.total_qty <= 0).length,
    expired_count: rows.filter((r) => r.has_expired).length,
    expired_batch_count: rows.reduce((sum, r) => sum + r.expired_batch_count, 0),
    purchase_price_paisa: rows.reduce((sum, r) => sum + r.stock_value_paisa, 0),
    stock_retail_value_paisa: rows.reduce((sum, r) => sum + r.stock_retail_value_paisa, 0),
    total_sales_profit_paisa: totalSalesProfitPaisa,
  };
}

/** DEPRECATED (166, Phase 3 People/Shop) — do not use for labels:
 *  barcode bar widths from the digits of a code — a deterministic,
 *  font-free pattern for printed labels (NOT a scannable symbology;
 *  the human-readable number printed under the bars is the code).
 *  Labels now render a real Code 128 barcode from
 *  lib/barcode-code128.ts. Kept only so older code that imports it
 *  still compiles; no page uses it anymore.
 *  Each digit maps to a 1–4 unit bar; a space of 1 unit separates bars. */
export function barcodeBars(code: string): number[] {
  const digits = code.replace(/\D/g, "") || "0";
  return [...digits].map((ch) => (Number(ch) % 4) + 1);
}

// ---------------------------------------------------------------------------
// Item History (owner Dec 8, 2026 — "complete history" of one item:
// how much stock is on hand, how much moved, from which vendor on
// which date). Pure helpers, so the movement screen and the tests
// share one definition of the figures.
// ---------------------------------------------------------------------------

/** One batch on hand, as the movement API returns it. */
export interface HistoryBatch {
  id: string;
  batch_no: string;
  qty_on_hand: number;
  cost_paisa: number;
  expiry_date: string | null;
  /** Manufacturing date (owner Dec 12, 2026 sticker MFG). */
  mfg_date: string | null;
  bin_code: string | null;
  markdown_percent: number | null;
  received_at: string | null;
}

/** One GRN receipt line for the item, as the movement API returns it. */
export interface HistoryReceipt {
  grn_id: string;
  grn_item_id: string;
  grn_no: string;
  supplier_id: string | null;
  supplier_name: string;
  /** ISO timestamp the GRN was posted / received. */
  at: string;
  qty: number;
  cost_paisa: number;
  batch_no: string | null;
  expiry_date: string | null;
}

/** A movement row, in the shape the movement API returns it. */
export interface HistoryMovementLike {
  kind: string;
  at: string;
  qtyDelta: number;
  batchNo: string | null;
}

/**
 * The PKT (Asia/Karachi) calendar day of an ISO timestamp — the
 * day the shop lived it. Movement timestamps are stored in UTC,
 * so slicing the ISO string would put a 01:00 PKT sale on the
 * previous UTC day and hide it from the Today view; the PKT day
 * is the only correct one for a Pakistani shop.
 */
export function pktDay(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return String(iso).slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(t));
}

/**
 * Is this movement inside the date range? Both bounds are
 * OPTIONAL (owner Dec 8, 2026 — "date optional"): a blank bound
 * means no limit on that side, so blank + blank is all time.
 * Days compare as PKT calendar days (see pktDay).
 */
export function movementInRange(
  m: HistoryMovementLike,
  from: string,
  to: string,
): boolean {
  const day = pktDay(m.at);
  if (from !== "" && day < from) return false;
  if (to !== "" && day > to) return false;
  return true;
}

export interface HistoryKindTotal {
  inQty: number;
  outQty: number;
  count: number;
}

export interface HistoryTotals {
  /** Total received in the range (Σ positive qtyDelta). */
  inQty: number;
  /** Total sent out in the range (Σ |negative qtyDelta|). */
  outQty: number;
  /** inQty − outQty for the range. */
  netQty: number;
  /** Rows counted in the range. */
  count: number;
  byKind: Partial<Record<string, HistoryKindTotal>>;
}

/**
 * Totals for the date range (blank bounds = all time). Current
 * stock is NEVER part of this — it is a point-in-time figure from
 * the batches and does not move with the date filter.
 */
export function computeHistoryTotals(
  movements: readonly HistoryMovementLike[],
  from: string,
  to: string,
): HistoryTotals {
  const totals: HistoryTotals = {
    inQty: 0,
    outQty: 0,
    netQty: 0,
    count: 0,
    byKind: {},
  };
  for (const m of movements) {
    if (!movementInRange(m, from, to)) continue;
    totals.count += 1;
    const k = totals.byKind[m.kind] ?? { inQty: 0, outQty: 0, count: 0 };
    if (m.qtyDelta > 0) {
      totals.inQty += m.qtyDelta;
      k.inQty += m.qtyDelta;
    } else if (m.qtyDelta < 0) {
      totals.outQty += -m.qtyDelta;
      k.outQty += -m.qtyDelta;
    }
    k.count += 1;
    totals.byKind[m.kind] = k;
  }
  totals.netQty = totals.inQty - totals.outQty;
  return totals;
}

export interface VendorReceiptTotal {
  supplierName: string;
  supplierId: string | null;
  /** Total units received from this vendor. */
  qty: number;
  /** Total amount paid to this vendor (Σ qty × cost). */
  amountPaisa: number;
  /** Number of receipt lines from this vendor. */
  count: number;
  firstAt: string;
  lastAt: string;
}

/**
 * Group receipt lines by vendor — "kis vendor se kitna aaya,
 * kis date par": one row per vendor with totals + first/last
 * receipt date. Vendors sort by amount, largest first.
 */
export function groupReceiptsByVendor(
  receipts: readonly HistoryReceipt[],
): VendorReceiptTotal[] {
  const byKey = new Map<string, VendorReceiptTotal>();
  for (const r of receipts) {
    const key = r.supplier_id ?? `name:${r.supplier_name}`;
    const row = byKey.get(key) ?? {
      supplierName: r.supplier_name,
      supplierId: r.supplier_id,
      qty: 0,
      amountPaisa: 0,
      count: 0,
      firstAt: r.at,
      lastAt: r.at,
    };
    row.qty += r.qty;
    row.amountPaisa += Math.round(r.qty * r.cost_paisa);
    row.count += 1;
    if (r.at < row.firstAt) row.firstAt = r.at;
    if (r.at > row.lastAt) row.lastAt = r.at;
    byKey.set(key, row);
  }
  return [...byKey.values()].sort((a, b) => b.amountPaisa - a.amountPaisa);
}

/**
 * The receipt a batch came from, matched on batch number: the
 * latest receipt for that batch number wins (a batch number is
 * re-used only when a batch is topped up). Null when the batch
 * did not come from a GRN receipt (manual / opening stock).
 */
export function findReceiptForBatch(
  batchNo: string | null,
  receipts: readonly HistoryReceipt[],
): HistoryReceipt | null {
  if (!batchNo) return null;
  let found: HistoryReceipt | null = null;
  for (const r of receipts) {
    if (r.batch_no !== batchNo) continue;
    if (!found || r.at > found.at) found = r;
  }
  return found;
}

/**
 * How much of a batch has already gone back to the supplier
 * through sent purchase returns (Σ |qtyDelta| of purchase_return
 * rows naming the batch). The return popup caps a new return at
 * min(on hand, received − already returned).
 */
export function returnedQtyByBatch(
  movements: readonly HistoryMovementLike[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of movements) {
    if (m.kind !== "purchase_return" || !m.batchNo) continue;
    out.set(m.batchNo, (out.get(m.batchNo) ?? 0) + Math.abs(m.qtyDelta));
  }
  return out;
}

/**
 * Counts per tab / kind group, for the date range only (blank
 * bounds = all time). A `null` group counts every movement in
 * range (the "All movements" tab); a movement can count in more
 * than one group (a sale return counts on its own tab AND on
 * the combined Return tab) — the same rule the movement screen
 * has always used. The counts follow the range, so with the
 * Today filter on, every tab shows today's count for its kind.
 */
export function countByKindGroups(
  movements: readonly HistoryMovementLike[],
  from: string,
  to: string,
  groups: Readonly<Record<string, readonly string[] | null>>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const key of Object.keys(groups)) counts[key] = 0;
  for (const m of movements) {
    if (!movementInRange(m, from, to)) continue;
    for (const [key, kinds] of Object.entries(groups)) {
      if (kinds === null || kinds.includes(m.kind)) counts[key] += 1;
    }
  }
  return counts;
}
