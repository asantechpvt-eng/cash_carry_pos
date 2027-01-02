// DB access for retail counter sales (037, shared by the
// /api/retail/sales and /api/retail/counter routes). All queries run
// inside the caller's withTenant transaction, so RLS confines every
// read and write to the caller's tenant.
//
// The create path is the money path, and it follows one rule: the
// SERVER resolves every price from products / product_units (036),
// computes every total itself, checks stock, and only then deducts —
// all inside the one transaction the caller opened. Batches are read
// FOR UPDATE in FEFO order so two counters cannot sell the same stock.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { nestedDisplayName } from "./retail-barcodes.ts";
import { belowCostViolation } from "./retail-below-cost.ts";
import {
  retailProductSearchPatterns,
  scanCodeDigits,
} from "./retail-product-search.ts";
import {
  allocateFefoWithShortfall,
  computeSaleTotals,
  EXACT_CHARGE_METHODS,
  lineBaseQty,
  resolveUnitPricePaisa,
  todayInKarachi,
  totalBatchQty,
  type RetailSaleInput,
  type RateType,
  type SyncSnapshot,
} from "@/lib/retail-sale";
import {
  canRoleBackdate,
  canRoleEditPrice,
  resolveRetailCounterSettings,
  type NegativeStockMode,
  type RetailCounterSettingsRow,
} from "@/lib/retail-counter-settings";
import { COUNTER_SETTINGS_COLS } from "@/lib/retail-counter-settings-store";
import { computeCouponDiscountPaisa } from "@/lib/retail-coupons";
import { fetchCouponByCode, redeemCoupon } from "@/lib/retail-coupons-store";
import { computeCheckoutLinePaisa } from "@/lib/retail-checkout";
import { MAX_CASH_OVER_PAISA } from "@/lib/retail-cash-short";
import {
  computeCustomerDiscountPaisa,
  effectiveCustomerDiscountPercent,
  resolveCustomerDiscountPercent,
} from "@/lib/retail-customer-types";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import {
  evaluateCreditLimit,
  isWholesaleCustomerType,
} from "@/lib/retail-credit";
import { resolveTierAwarePrice, type PriceTier } from "@/lib/retail-tiers";
import { fetchAllTiersByProduct } from "@/lib/retail-tiers-store";
import {
  alignLineSchemeDiscounts,
  evaluateSchemes,
  type SchemeEvaluation,
} from "@/lib/retail-schemes";
import { fetchActiveSchemesForSlice } from "@/lib/retail-schemes-store";
import { planRedemption, pointsEarnedFor } from "@/lib/retail-loyalty";
import { splitLegsFromStored } from "@/lib/retail-split";
import type { SplitLeg } from "@/lib/retail-sale";
import { computeMixedSplit, type MixedSplit } from "@/lib/retail-mixed-sale";
import {
  fetchLoyaltyBalance,
  insertLoyaltyTx,
} from "@/lib/retail-loyalty-store";
import {
  resolveRetailWave2Settings,
  type RetailWave2SettingsRow,
} from "@/lib/retail-wave2-settings";
import { WAVE2_SETTINGS_COLS } from "@/lib/retail-wave2-settings-store";
import {
  resolveRetailWave3Settings,
  type RetailWave3SettingsRow,
} from "@/lib/retail-wave3-settings";
import { WAVE3_SETTINGS_COLS } from "@/lib/retail-wave3-settings-store";
import {
  resolveRetailPaymentSettings,
  type RetailPaymentSettingsRow,
} from "@/lib/retail-payment-settings";
import { PAYMENT_SETTINGS_COLS } from "@/lib/retail-payment-settings-store";
import {
  buildCustomerPriceMap,
  lookupCustomerPrice,
  resolveCustomerPricePaisa,
} from "@/lib/retail-customer-prices";
import {
  buildBranchPriceMap,
  lookupBranchPrice,
  resolveBranchPricePaisa,
  type BranchPriceMap,
} from "@/lib/retail-branch-prices";
import { fetchRetailPhase4SettingsSafe } from "@/lib/retail-phase4-settings-store";
import { fetchActiveBankIds, fetchCardBank } from "@/lib/retail-banks";
import { isCounterTenderEnabled } from "@/lib/retail-counter-payments";
import {
  branchBatchWhereClause,
  crossBranchSaleRefused,
  fetchMainBranchId,
  fetchBranchFefoBatchesForProducts,
  resolveBranchStockScope,
  type BranchStockScope,
} from "@/lib/branch-stock";
import {
  allocateBillLevelDiscountPaisa,
  billLevelDiscountPaisa,
  computeRetailTax,
} from "@/lib/retail-tax";
import {
  clampBillDiscountPaisa,
  PRICE_BELOW_COST_ERROR,
  resolveProductSalesTax,
  typedPriceBelowCost,
} from "@/lib/retail-candela-c2-flags";
import { receiptPercentBasePaisa, resolveBillDiscountPaisa } from "@/lib/retail-bill";
import {
  resolveRetailTaxSettings,
  type RetailTaxSettingsRow,
} from "@/lib/retail-tax-settings";
import { enqueueRetailFbrInvoice } from "@/lib/retail-fbr-store";
import { FBR_TRANSMISSION_ACTIVE } from "@/lib/retail-fbr";
import { verifySupervisorPassword } from "@/lib/approver";
import { currentShiftDate, shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  backdatedCashSaleRefusal,
  cashSessionState,
  counterSessionSaleRefusal,
  saleCarriesCashLeg,
} from "@/lib/retail-day-close-easy";
import { closedDrawerBucketError } from "@/lib/retail-drawer-guard-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function priceRow<T extends Record<string, unknown>>(row: T): T {
  const rec = row as Record<string, unknown>;
  for (const key of [
    "cost_paisa",
    "retail_price_paisa",
    "wholesale_price_paisa",
    "subtotal_paisa",
    "discount_paisa",
    "total_paisa",
    "given_paisa",
    "change_paisa",
    "unit_price_paisa",
    "line_total_paisa",
    "scheme_discount_paisa",
    "loyalty_redeem_paisa",
    "tax_paisa",
    "amount_received_paisa",
    "price_override_paisa",
    // (170, Candela C2) Fixed per-product sales-tax value (bigint).
    "sales_tax_value_paisa",
    // (189) Mixed-bill return totals (bigint).
    "return_total_paisa",
    "return_offset_paisa",
    // (190) The coupon's portion of discount_paisa (bigint).
    "coupon_discount_paisa",
  ]) {
    if (typeof rec[key] === "string") rec[key] = num(rec[key]);
  }
  return row;
}

/** The next invoice number for one branch+counter (owner
 *  Dec 22, 2026 — shown beside the Customer button on the
 *  till). This is the EXACT expression the sale INSERT below
 *  assigns (COALESCE(MAX(invoice_no),0)+1 per
 *  tenant+branch+counter+series, migrations 244 + 260), read
 *  back without writing: what the till shows is what the next
 *  completed bill on this counter will carry. Holds never
 *  consume a number (retail_held_receipts has none); a return
 *  through the till is a retail_sales row and does. The unique
 *  index (tenant_id, branch_id, counter_no, invoice_series,
 *  invoice_no) serves the MAX, so the read stays cheap at any
 *  bill count. */
/** Invoice series for THIS runtime (owner Dec 24, 2026:
 *  "invoice number har session ke apne apne hon, mix na hon —
 *  live, offline, counter sab alag series"). Migration 260
 *  scopes invoice_no per tenant+branch+counter+series: the
 *  offline desktop app (its server carries OFFLINE_VERSION)
 *  numbers its own bills in the 'offline' series, the live
 *  server in the 'live' series, and sync replay always lands
 *  in 'offline'. The series never share numbers. */
export function invoiceSeriesForRuntime(): "live" | "offline" {
  return process.env.OFFLINE_VERSION ? "offline" : "live";
}

/** Session origin for THIS runtime (sync audit Dec 24, GAP-C2):
 *  the same rule as cashCountOriginForRuntime in
 *  lib/retail-cash-counts-store.ts. Defined locally so this
 *  module does not import the cash-counts store. */
export function cashCountOriginForRuntime(): "live" | "offline" {
  return process.env.OFFLINE_VERSION ? "offline" : "live";
}

export async function fetchNextRetailInvoiceNo(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  counterNo: number,
  series: "live" | "offline" = invoiceSeriesForRuntime(),
): Promise<number> {
  const res = await client.query<{ next_invoice_no: string | number }>(
    `SELECT COALESCE(MAX(invoice_no),0)+1 AS next_invoice_no
       FROM retail_sales
      WHERE tenant_id = $1 AND branch_id = $2 AND counter_no = $3 AND invoice_series = $4`,
    [tenantId, branchId, counterNo, series],
  );
  return Number(res.rows[0]?.next_invoice_no ?? 1);
}

/** The counter catalog: active products with their units and the
 *  summed batch stock (in base units), in one round of queries.
 *  (156) Raw materials never appear here: is_sellable = false rows
 *  are filtered out for every business type — plain retail rows are
 *  all sellable by default, so retail is unchanged. (157) When a
 *  branch scope is passed (bakery / department_store / retail
 *  counter), the stock sum counts ONLY that branch's locations —
 *  the other branch's stock is invisible at this counter, never
 *  pooled in.
 *  (speed-46810, owner Dec 8) At 46,810 products the full catalog
 *  is a ~30 MB / ~20 s load, so the counter no longer loads it:
 *  pass opts to fetch a slice instead — `q` for a name/SKU/barcode
 *  search (top 50 by name), `barcode` for one exact code (own,
 *  pack-unit or alternate barcode, else SKU), `limit` for a browse
 *  set (first N by name, for the Cards shelf). With no opts the
 *  full catalog loads exactly as before (other readers). The
 *  secondary reads (units, alternate barcodes, stock sums, tiers)
 *  are scoped to the matched ids, so a slice stays cheap. */
export async function fetchCounterCatalog(
  client: PoolClient,
  scope?: BranchStockScope | null,
  opts?: {
    q?: string;
    barcode?: string;
    limit?: number;
    tenantId?: string;
    /** (Jan 2 2027, held-bill resume) Exact products by id — the
     *  resume fetches a held bill's lines whose products this
     *  till's 240-product browse cache never loaded, so a live
     *  product is never mistaken for a removed one. */
    ids?: string[];
  },
) {
  const COLS = `id, sku, barcode, name, brand, category, cost_paisa,
            retail_price_paisa, wholesale_price_paisa, base_unit,
            photo_url, is_active, department_id, is_sellable,
            -- (170, Candela C2) Flags + per-product tax ride the
            -- catalog so the counter can enforce them in preview;
            -- the sale transaction re-reads them and never trusts
            -- the preview.
            not_for_discount, allow_price_change, allow_below_cost_sale,
            floating_price, user_price, no_barcode_print,
            sales_tax_mode, sales_tax_percent, sales_tax_value_paisa`;
  const BASE_WHERE = `WHERE is_active = true AND is_sellable = true`;
  // pg rows are untyped here, exactly as the single-query shape
  // before — callers read id/category/department_id off them.
  let productRows: any[];
  if (opts?.q && !opts?.barcode && !(opts?.ids && opts.ids.length > 0)) {
    // (Audit fix Dec 15, counter search 18-24s vs products?q
    // 778ms) Exact-first WITHOUT the old ORDER BY CASE: that
    // sort key carried two IN-subqueries, so the planner could
    // not walk the name index and stop at the LIMIT — it had to
    // materialise and sort EVERY substring match (a typed code's
    // digits match thousands of barcodes) before returning 50.
    // Two bounded reads instead, exact matches first exactly as
    // Dec 14 ordered them: (1) exact code/SKU equality (unique
    // indexes), (2) the substring search for the remaining
    // slots, both ORDER BY name with their own LIMIT — the same
    // shape products?q runs in well under a second.
    const n = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    if (opts.tenantId) {
      // (speed Dec 26, migration 264) The matched id set comes
      // from retail_product_search_ids(): ILIKE is not leakproof,
      // so under RLS the planner could never serve these searches
      // from the pg_trgm indexes and every keystroke scanned the
      // tenant's whole catalog (~47k rows). The function (the
      // auth_lookup SECURITY DEFINER pattern) resolves the same
      // match set through the indexes; the outer reads below keep
      // the exact-first shape, ordering and limits of the old
      // inline SQL, so the rows returned are unchanged.
      const patterns = retailProductSearchPatterns(opts.q);
      const exact = await client.query(
        `SELECT ${COLS} FROM products ${BASE_WHERE}
           AND id = ANY(ARRAY(SELECT retail_product_search_ids($1, 'counter', NULL, NULL, $2, NULL, $3)))
          ORDER BY name LIMIT ${n}`,
        [opts.tenantId, opts.q, scanCodeDigits(opts.q)],
      );
      productRows = exact.rows;
      // Owner Dec 23 (100000): exact barcode typed -> ONLY that
      // item — the rest search runs only when no exact code hit.
      // (Jan 2 2027) A letter-prefixed scan code is exact-only
      // too: its rest arms are all inert (contains NULL, the
      // codePrefix carries no wildcard), so a prefixed miss
      // returns nothing here, never name rows.
      if (productRows.length === 0) {
        const rest = await client.query(
          `SELECT ${COLS} FROM products ${BASE_WHERE}
             AND id = ANY(ARRAY(SELECT retail_product_search_ids($1, 'counter', $2, $3, NULL, $4, NULL)))
            ORDER BY name LIMIT ${n}`,
          [
            opts.tenantId,
            patterns.contains,
            patterns.codePrefix,
            patterns.nameWords,
          ],
        );
        productRows = [...productRows, ...rest.rows];
      }
    } else {
    let exact = await client.query(
      `SELECT ${COLS} FROM products ${BASE_WHERE}
        AND (barcode = $1 OR sku = $1
             OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = $1)
             OR id IN (SELECT product_id FROM product_units WHERE barcode = $1))
       ORDER BY name LIMIT ${n}`,
      [opts.q],
    );
    // (Jan 2 2027) Letter-prefixed scan code: the same exact
    // lookup on the digits tail, only when the full code matched
    // nothing — the shared scan rule (codeLookupCandidates).
    if (exact.rows.length === 0) {
      const digits = scanCodeDigits(opts.q);
      if (digits) {
        exact = await client.query(
          `SELECT ${COLS} FROM products ${BASE_WHERE}
            AND (barcode = $1 OR sku = $1
                 OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = $1)
                 OR id IN (SELECT product_id FROM product_units WHERE barcode = $1))
           ORDER BY name LIMIT ${n}`,
          [digits],
        );
      }
    }
    productRows = exact.rows;
    // Owner Dec 23 (100000): exact barcode typed -> ONLY that item,
    // prefix suggestions (100000xxx) must not fill the list.
    if (productRows.length === 0 && productRows.length < n) {
      const exactIds = productRows.map((r) => r.id as string);
      // Owner Dec 23: "112" is a barcode/code prefix, never a
      // substring — a barcode containing 112 in the middle must
      // not appear. Digits search codes only; text keeps name
      // substring search and still matches codes by prefix.
      const patterns = retailProductSearchPatterns(opts.q);
      const restValues: unknown[] = patterns.numeric
        ? [patterns.codePrefix]
        : [patterns.contains, patterns.codePrefix];
      const containsParam = patterns.numeric ? null : "$1";
      const prefixParam = patterns.numeric ? "$1" : "$2";
      let excludeSql = "";
      if (exactIds.length > 0) {
        restValues.push(exactIds);
        excludeSql = `AND id <> ALL($${restValues.length})`;
      }
      // Multi-word name query: every word somewhere in the name
      // (or a unit name), any order — name search is never exact.
      // Numeric queries carry no nameWords, so the exact-barcode
      // rule above is untouched.
      let nameWordsSql = "";
      if (patterns.nameWords.length > 0) {
        const groups = patterns.nameWords.map((w) => {
          restValues.push(w);
          const wp = `$${restValues.length}`;
          return `(name ILIKE ${wp} ESCAPE '\\' OR id IN (SELECT product_id FROM product_units WHERE unit_name ILIKE ${wp} ESCAPE '\\'))`;
        });
        nameWordsSql = ` OR (${groups.join(" AND ")})`;
      }
      const rest = await client.query(
        `SELECT ${COLS} FROM products ${BASE_WHERE}
          AND (${containsParam ? `name ILIKE ${containsParam} ESCAPE '\\' OR ` : ""}sku ILIKE ${prefixParam} ESCAPE '\\' OR barcode ILIKE ${prefixParam} ESCAPE '\\'
               OR id IN (SELECT product_id FROM product_barcodes WHERE barcode ILIKE ${prefixParam} ESCAPE '\\')
               OR id IN (SELECT product_id FROM product_units WHERE barcode ILIKE ${prefixParam} ESCAPE '\\'${containsParam ? ` OR unit_name ILIKE ${containsParam} ESCAPE '\\'` : ""})${nameWordsSql})
          ${excludeSql}
         ORDER BY name LIMIT ${n - productRows.length}`,
        restValues,
      );
      productRows = [...productRows, ...rest.rows];
    }
    }
  } else {
    const values: unknown[] = [];
    let where = BASE_WHERE;
    let limitSql = ``;
    if (opts?.ids && opts.ids.length > 0) {
      // (Jan 2 2027, held-bill resume) By-id slice: exactly the
      // requested products (active + sellable, like every counter
      // read) — no name ordering or limit, the caller asked for
      // these rows and no others.
      values.push(opts.ids);
      where += ` AND id = ANY($${values.length})`;
    } else if (opts?.barcode) {
      // (228, owner Dec 10 barcode test) Nested carton/pack barcode
      // bhi fresh scan par resolve ho — product_units missing tha,
      // is liye carton pehli scan mein fail hota tha.
      if (opts.tenantId) {
        // (speed Dec 26, migration 264) Same exact-code match set
        // via retail_product_search_ids() — see the q path above.
        // (270) The digits tail of a letter-prefixed scan rides
        // as the alt: the function only uses it when the full
        // code matched nothing.
        values.push(opts.tenantId, opts.barcode, scanCodeDigits(opts.barcode));
        where += ` AND id = ANY(ARRAY(SELECT retail_product_search_ids($1, 'counter', NULL, NULL, $2, NULL, $3)))`;
      } else {
        values.push(opts.barcode);
        const p = `$${values.length}`;
        let cond = `(barcode = ${p} OR sku = ${p} OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = ${p}) OR id IN (SELECT product_id FROM product_units WHERE barcode = ${p}))`;
        // (Jan 2 2027) Same digits fallback inline: the digits
        // group is gated on the full code matching NOTHING in
        // any code field, so full-code precedence holds here too.
        const digits = scanCodeDigits(opts.barcode);
        if (digits) {
          values.push(digits);
          const a = `$${values.length}`;
          cond = `(${cond} OR ((barcode = ${a} OR sku = ${a} OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = ${a}) OR id IN (SELECT product_id FROM product_units WHERE barcode = ${a}))
            AND NOT EXISTS (SELECT 1 FROM products px WHERE px.barcode = ${p} OR px.sku = ${p})
            AND NOT EXISTS (SELECT 1 FROM product_barcodes pbx WHERE pbx.barcode = ${p})
            AND NOT EXISTS (SELECT 1 FROM product_units pux WHERE pux.barcode = ${p})))`;
        }
        where += ` AND ${cond}`;
      }
      limitSql = ` LIMIT 1`;
    } else if (opts?.limit) {
      const n = Math.min(Math.max(opts.limit, 1), 500);
      limitSql = ` LIMIT ${n}`;
    }
    const products = await client.query(
      `SELECT ${COLS} FROM products ${where} ORDER BY name${limitSql}`,
      values,
    );
    productRows = products.rows;
  }
  const products = { rows: productRows };
  const ids = products.rows.map((r) => r.id as string);
  // A slice with no matches needs no secondary reads at all.
  if (ids.length === 0) return [];
  const scoped =
    opts?.q !== undefined ||
    opts?.barcode !== undefined ||
    opts?.limit !== undefined ||
    opts?.ids !== undefined;
  const units = await client.query(
    scoped
      ? `SELECT id, product_id, unit_name, factor_to_base, barcode,
                retail_price_paisa, wholesale_price_paisa
           FROM product_units WHERE product_id = ANY($1) ORDER BY factor_to_base, unit_name`
      : `SELECT id, product_id, unit_name, factor_to_base, barcode,
                retail_price_paisa, wholesale_price_paisa
           FROM product_units ORDER BY factor_to_base, unit_name`,
    scoped ? [ids] : [],
  );
  // (171, Candela C3) Alternate barcodes ride the catalog so the
  // counter can resolve a scan of any of them to the same product.
  const altBarcodes = await client.query(
    scoped
      ? "SELECT product_id, barcode FROM product_barcodes WHERE product_id = ANY($1) ORDER BY created_at"
      : "SELECT product_id, barcode FROM product_barcodes ORDER BY created_at",
    scoped ? [ids] : [],
  );
  const altByProduct = new Map<string, string[]>();
  for (const row of altBarcodes.rows) {
    const list = altByProduct.get(row.product_id as string) ?? [];
    list.push(row.barcode as string);
    altByProduct.set(row.product_id as string, list);
  }
  const stockClause =
    scope?.scoped === true ? branchBatchWhereClause(scope, 1) : { sql: "", params: [] as unknown[] };
  const stockParams: unknown[] = [...stockClause.params];
  let stockSql = `SELECT product_id, COALESCE(SUM(qty_on_hand), 0) AS stock_qty
       FROM stock_batches WHERE 1=1${stockClause.sql}`;
  if (scoped) {
    stockParams.push(ids);
    stockSql += ` AND product_id = ANY($${stockParams.length})`;
  }
  stockSql += ` GROUP BY product_id`;
  const stock = await client.query(stockSql, stockParams);
  const stockByProduct = new Map<string, number>(
    stock.rows.map((r) => [r.product_id as string, num(r.stock_qty)]),
  );
  const unitsByProduct = new Map<string, Record<string, unknown>[]>();
  for (const unit of units.rows) {
    const row = priceRow(unit);
    row.factor_to_base = num(row.factor_to_base);
    const list = unitsByProduct.get(unit.product_id as string) ?? [];
    list.push(row);
    unitsByProduct.set(unit.product_id as string, list);
  }
  // Wave 1 (b3): quantity-break tiers ride along so the counter can
  // preview tier prices; the sale transaction re-resolves them
  // server-side and never trusts the preview.
  const tiersByProduct = await fetchAllTiersByProduct(client, scoped ? ids : undefined);
  return products.rows.map((p) => ({
    ...priceRow(p),
    stock_qty: stockByProduct.get(p.id as string) ?? 0,
    units: unitsByProduct.get(p.id as string) ?? [],
    // (171, Candela C3) Alternate barcodes for scan resolution.
    altBarcodes: altByProduct.get(p.id as string) ?? [],
    tiers: tiersByProduct.get(p.id as string) ?? [],
  }));
}

/**
 * (187, Candela completion T4 — Candela O5) The batch an oversell
 * lands on in warn/allow mode: the LAST batch in FEFO order within
 * the sale's stock scope (its qty_on_hand goes negative; On Hand =
 * SUM(qty_on_hand) stays exact). When the product has no batch at
 * all in scope, a carrier batch is created (batch_no 'OVERSELL',
 * qty 0, the product's cost) so the FEFO record and any later
 * return have a real batch to point at. Returns the carrier id
 * plus the TRUE on-hand (SUM over every batch in scope, negative
 * batches included) for the warning / audit figures. Null when a
 * branch-scoped sale's branch has no store location at all — its
 * pool is empty by definition, so it cannot oversell.
 * (speed slice 4, Dec 18) `rows` is the product's group from the
 * one locked FEFO query (fetchBranchFefoBatchesForProducts,
 * qty <= 0 rows included) — the same rows, in the same FEFO
 * order, the old per-product re-query returned, so the carrier
 * and the available figure are identical and the re-query is gone.
 */
async function resolveOversellCarrierBatch(
  client: PoolClient,
  tenantId: string,
  productId: string,
  scope: BranchStockScope,
  costPaisa: number,
  rows: { id: string; qty_on_hand: number }[],
): Promise<{ id: string; available: number } | null> {
  const available = totalBatchQty(rows);
  const last = rows[rows.length - 1];
  if (last) return { id: last.id, available };
  if (scope.scoped && scope.locationIds.length === 0 && !scope.includeNullPool) {
    return null;
  }
  const locationId = scope.scoped ? (scope.locationIds[0] ?? null) : null;
  const ins = await client.query(
    `INSERT INTO stock_batches (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
     VALUES ($1, $2, 'OVERSELL', 0, $3, $4) RETURNING id`,
    [tenantId, productId, costPaisa, locationId],
  );
  return { id: ins.rows[0].id as string, available };
}

/** (187, Candela completion T4) A completed oversell, recorded so
 *  the caller can audit it: the tenant's mode and each short
 *  product's available / required / shortfall in base units. */
export interface NegativeStockRecord {
  mode: NegativeStockMode;
  confirmed: boolean;
  shortfalls: {
    productId: string;
    productName: string;
    available: number;
    required: number;
    shortfall: number;
  }[];
}

export type CreateSaleOutcome =
  | {
      sale: Record<string, unknown>;
      negativeStock?: NegativeStockRecord;
      /** (189, Candela completion T6) Present only on a mixed
       *  bill: how the carried returns settled against this
       *  sale (netted / cash refund / net payable). */
      mixed?: MixedSplit;
      /** (189) Declared-absent so the mixed orchestrator's
       *  outcome unions with this one at the route: a plain
       *  sale never carries a recorded return. */
      ret?: undefined;
    }
  | {
      error: string;
      status: number;
      code?: string;
      shortPaisa?: number;
      overPaisa?: number;
      totalPaisa?: number;
      receivedPaisa?: number;
    };

/** (Audit fix Dec 15, duplicate bill guard) Serialize concurrent
 *  submits of the SAME idempotency key: the second transaction
 *  waits on this advisory lock until the first commits, then its
 *  client_ref lookup finds the landed bill and returns it as a
 *  duplicate — same bill, no second bill, no second stock
 *  deduction. Without the lock both passed the lookup, both
 *  deducted stock, and the loser died on the partial UNIQUE
 *  index (066) with a generic 400 instead of the same bill.
 *  Transaction-scoped: released on commit/rollback, re-entrant
 *  within one transaction (mixed bills lock, then the sale
 *  create locks again harmlessly). */
export async function lockRetailSaleClientRef(
  client: PoolClient,
  tenantId: string,
  clientRef: string | null | undefined,
): Promise<void> {
  if (!clientRef) return;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    `retail_sale:${tenantId}:${clientRef}`,
  ]);
}

/**
 * Create a completed retail sale. Returns a plain outcome object —
 * errors that mean "reject the bill" are values, not exceptions, so
 * the caller's transaction commits nothing for them (no sale row is
 * written before every check has passed, and stock is deducted only
 * after the full allocation for every line is known to succeed).
 */
export async function createRetailSale(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string,
  input: RetailSaleInput,
  // (187, Candela completion T4) The caller's role for the
  // price-edit right (Candela D5). The sales route passes the
  // session role; internal system callers (advance-order
  // delivery, whose prices are order-time snapshots, never typed
  // at a counter) omit it and stay ungated.
  // (189, Candela completion T6) mixedReturn: this bill carries
  // return lines from a completed bill (Candela L1). The mixed
  // orchestrator (lib/retail-mixed-sale-store.ts) planned the
  // return first — its total refund value and the khata
  // reversal — and this sale settles only the NET payable
  // (sale total − netted). The sale row still stores the full
  // sale total (positive lines only); the return records link
  // back to it. Absent = a plain sale, exactly as before.
  opts?: {
    cashierRole?: string | null;
    mixedReturn?: { returnTotalPaisa: number; creditReversedPaisa: number };
    /** (Audit fix Dec 15) Counter-surface sales only: refuse a
     *  current-shift bill while the counter session is not open.
     *  Internal system callers (advance-order delivery) omit it. */
    requireOpenSession?: boolean;
    /** (Mix audit Dec 17, C3/C4) Trusted offline-sync replay:
     *  the stored figures of a bill already punched on the
     *  offline main computer. ONLY the device-token push route
     *  passes this. Schemes / customer % / coupon / loyalty are
     *  NOT re-evaluated (their portions ride the snapshot), and
     *  gates that judge a fresh counter bill (typed price,
     *  below cost, tender toggles, credit limit, month close,
     *  negative-stock block) do not strand a real stored bill.
     *  Stock, khata, drawer and reports still run exactly. */
    syncReplay?: SyncSnapshot;
  },
): Promise<CreateSaleOutcome> {
  // Idempotency (066, Wave 3 j1): a client_ref this tenant already
  // has returns the ORIGINAL sale (flagged duplicate) BEFORE any
  // price, stock, credit or loyalty work — a retried offline bill
  // can never double-apply any of them. RLS confines the lookup to
  // this tenant; the partial UNIQUE index backs it structurally.
  if (input.clientRef) {
    await lockRetailSaleClientRef(client, tenantId, input.clientRef);
    const existing = await client.query(
      "SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1",
      [input.clientRef],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      const sale = await fetchRetailSale(client, existing.rows[0].id as string);
      if (sale) return { sale: { ...sale, duplicate: true } };
    }
  }

  const replay = opts?.syncReplay ?? null;
  // Month closing (183): a sale dated inside a closed month is
  // refused before any price, stock, credit or loyalty work. The
  // idempotent replay above stays first — re-asking for a sale
  // that already exists is not creating one in a closed month.
  const monthClosed = replay
    ? null
    : await assertRetailMonthOpen(client, input.saleDate);
  if (monthClosed) return { error: monthClosed, status: 409 };

  // (187, Candela completion T4) Counter behaviour settings —
  // the cashier price-edit right (D5) gates the line loop below;
  // the negative-stock mode (O5) gates the FEFO allocation; the
  // back-date right (190, Candela O3) gates right here.
  // (speed slice 4, Dec 18) tenant_settings is read ONCE here:
  // every strict settings resolver this sale needs (counter,
  // payment tenders, tier switch, wave2 schemes/loyalty, wave3
  // GST, the tax rate pair) resolves from this one row, instead
  // of up to six SELECTs of the same row spread through the
  // transaction. Each resolver is the same pure function its
  // fetch* store wrapper ran, fed the same columns (the COLS
  // constants are imported, never re-typed), so every resolved
  // value is identical. The two fail-safe reads stay separate
  // on purpose: Phase 4 (fetchRetailPhase4SettingsSafe) and
  // shift settings swallow a missing-column error and default
  // OFF — folding them in would let a not-yet-migrated column
  // break selling, which their safe variants exist to prevent.
  // Nothing is ACTED on earlier than before: each setting is
  // still consulted at exactly its old point below, so refusal
  // precedence is unchanged.
  const settingsRowRes = await client.query(
    `SELECT ${COUNTER_SETTINGS_COLS}, ${PAYMENT_SETTINGS_COLS},
            retail_tier_pricing_enabled, ${WAVE2_SETTINGS_COLS},
            ${WAVE3_SETTINGS_COLS},
            retail_tax_inclusive, retail_gst_rate
       FROM tenant_settings LIMIT 1`,
  );
  const settingsRow = (settingsRowRes.rows[0] ?? null) as Record<
    string,
    unknown
  > | null;
  const counterSettings = resolveRetailCounterSettings(
    settingsRow as RetailCounterSettingsRow | null,
  );
  const paymentSettings = resolveRetailPaymentSettings(
    settingsRow as RetailPaymentSettingsRow | null,
  );
  // fetchTierPricingEnabled's exact rule: no row = enabled.
  const tierPricingEnabled =
    settingsRow === null ||
    settingsRow.retail_tier_pricing_enabled !== false;
  const wave2 = resolveRetailWave2Settings(
    settingsRow as RetailWave2SettingsRow | null,
  );
  const wave3 = resolveRetailWave3Settings(
    settingsRow as RetailWave3SettingsRow | null,
  );

  // Back-date rights gate (190, Candela O3 "Allow Back Date
  // Sales"): a sale dated before today (Karachi) needs the
  // back-date right. Owner/supervisor always have it; a cashier
  // only while the tenant setting is ON (the default — today's
  // behaviour). Internal system callers pass no role and stay
  // ungated, exactly like the price-edit gate. Refused before
  // any price, stock, credit or loyalty work.
  if (
    input.saleDate < todayInKarachi() &&
    opts?.cashierRole != null &&
    !canRoleBackdate(opts.cashierRole, counterSettings)
  ) {
    return {
      error: "Back-dated sales are not allowed for cashiers — ask a supervisor",
      status: 400,
    };
  }

  // Counter tenders (088, Xona parity Phase 2): Card, JazzCash and
  // EasyPaisa are switched on in Retail Settings (all default OFF);
  // a bill sent with a disabled method is rejected here, in the
  // sale transaction — the counter preview is never trusted. Cash
  // and credit (udhaar) are never gated. "split" is not a counter
  // tender and is not gated either.
  if (
    !replay &&
    (input.paymentMethod === "card" ||
      input.paymentMethod === "jazzcash" ||
      input.paymentMethod === "easypaisa")
  ) {
    if (
      !isCounterTenderEnabled(input.paymentMethod, paymentSettings)
    ) {
      const label =
        input.paymentMethod === "card"
          ? "Card"
          : input.paymentMethod === "jazzcash"
            ? "JazzCash"
            : "EasyPaisa";
      return {
        error: `${label} payments are not switched on for this shop. Enable ${label} in Retail Settings first.`,
        status: 400,
      };
    }
  }

  // Bank capture (175, Candela C6): a bank id on the sale — the
  // single-method bank or a split leg's bank — must name an ACTIVE
  // bank in this tenant. A missing bank is fine (the sale completes
  // unassigned); a bank that does not exist, or was deactivated,
  // is a 400 before any stock moves.
  // (218, owner Dec 9) Card money posts to the shop's separate
  // Card Bank — server-side, whatever the counter sent — so card
  // never merges into the bank-transfer bank in any ledger/report.
  // (speed slice 4, Dec 18) The Card Bank is only consulted when
  // card money is actually on the bill (the method itself or a
  // split leg) — a cash/credit/wallet bill never read it for any
  // figure, so the query is skipped outright there.
  const hasCardMoney =
    input.paymentMethod === "card" ||
    (input.splitLegs ?? []).some((l) => l.method === "card");
  const cardBank =
    replay || !hasCardMoney ? null : await fetchCardBank(client);
  if (cardBank) {
    if (input.paymentMethod === "card") input.paymentBankId = cardBank.id;
    for (const leg of input.splitLegs ?? []) {
      if (leg.method === "card") leg.paymentBankId = cardBank.id;
    }
  }
  const bankIdsToCheck = [
    input.paymentBankId,
    ...(input.splitLegs ?? []).map((l) => l.paymentBankId),
  ].filter((b): b is string => b !== null && b !== undefined);
  if (bankIdsToCheck.length > 0 && replay) {
    // A bank deactivated/deleted since the bill was punched must
    // not strand it: keep the bank when it still exists (active
    // or not), drop the attribution only when it is gone.
    const existing = await client.query(
      `SELECT id FROM retail_banks WHERE id = ANY($1::uuid[])`,
      [bankIdsToCheck],
    );
    const existingIds = new Set(existing.rows.map((r) => r.id as string));
    if (input.paymentBankId && !existingIds.has(input.paymentBankId)) {
      input.paymentBankId = null;
    }
    for (const leg of input.splitLegs ?? []) {
      if (leg.paymentBankId && !existingIds.has(leg.paymentBankId)) {
        leg.paymentBankId = null;
      }
    }
  } else if (bankIdsToCheck.length > 0) {
    const activeBankIds = await fetchActiveBankIds(client);
    if (bankIdsToCheck.some((b) => !activeBankIds.has(b))) {
      return { error: "The selected bank is not available for this shop", status: 400 };
    }
  }

  // Branch: explicit, else the cashier's own branch, else the first
  // active branch (a single-branch shop never has to think about it).
  let branchId = input.branchId;
  if (branchId) {
    const branch = await client.query(
      replay
        ? "SELECT id FROM branches WHERE id = $1"
        : "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (branch.rowCount === 0) return { error: "Branch not found", status: 400 };
  } else {
    const user = await client.query<{ branch_id: string | null }>(
      "SELECT branch_id FROM users WHERE id = $1",
      [cashierUserId],
    );
    branchId = user.rows[0]?.branch_id ?? null;
    if (!branchId) {
      const first = await client.query(
        "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
      );
      branchId = (first.rows[0]?.id as string) ?? null;
    }
    if (!branchId) return { error: "No active branch found", status: 400 };
  }

  // Branch-scoped stock (147, Phase B/D1; retail branch-scoped
  // since Dec 8, 2026 — owner order: Cash & Carry runs two
  // branches): a branch-bound cashier may only sell for THAT
  // branch — an explicit other branch is a plain 403, never a
  // silent pool. Only the owner may sell for
  // any branch even when their user row carries a branch_id (the
  // live owner row does) — the role, not the row, decides.
  const cashierRow = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [cashierUserId],
  );
  const cashierBranchId = cashierRow.rows[0]?.branch_id ?? null;
  // (Owner Dec 17, 2026) Session identity per user: owner 99,
  // Owner 2 98, Counter 1 user 1, Counter 2 user 2 — device par
  // jo counter save ho, user ki apni till jeet-ti hai. Ek ka
  // shift close doosre ko nahi rokta.
  if (opts?.requireOpenSession) {
    const tillNo = await ensureTillCounterNo(client, tenantId, cashierUserId);
    if (tillNo === null) {
      // No-till role (salesman/accountant) client counterNo bhej
      // kar kisi aur ke drawer mein bill nahi daal sakta
      // (audit Dec 19). Punching sirf till wale account se.
      return {
        error: "This account has no counter till. Sign in with a counter account to sell.",
        status: 403,
      };
    }
    input.counterNo = tillNo;
  }
  const businessTypeRow = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  const businessType = businessTypeRow.rows[0]?.business_type ?? null;
  const branchTick = await client.query<{ allowed: boolean }>(
    `SELECT allowed FROM retail_user_permissions
      WHERE user_id = $1 AND permission = 'branch_switch'`,
    [cashierUserId],
  ).catch(() => ({ rows: [] as { allowed: boolean }[] }));
  const refused = replay
    ? null
    : crossBranchSaleRefused({
        businessType,
        requestedBranchId: input.branchId ?? null,
        cashierBranchId,
        role: cashierRow.rows[0]?.role_name ?? null,
        mainBranchId: await fetchMainBranchId(client, tenantId),
        permissions:
          branchTick.rows[0]?.allowed === true ? ["branch_switch"] : [],
      });
  if (refused) return { error: refused, status: 403 };

  // (Audit fix Dec 15) Session gate: no punching without an open
  // session — enforced HERE, in the sale transaction, not only
  // by the counter screen prompt. Runs after the idempotent
  // replay above (re-asking for a landed bill is not new
  // punching, so an offline sync after close still returns the
  // same bill). Current-shift bills need an OPEN session; a
  // back-dated bill keeps its existing rules EXCEPT a cash bill
  // after today's Shift Close (audit fix B below). The session row
  // is the cash-count row for (shift date, counter, branch) —
  // the same match fetchCashSession reads (exact branch first,
  // a legacy NULL-branch row still counts).
  if (opts?.requireOpenSession) {
    const shiftDate = currentShiftDate(
      new Date(),
      await fetchShiftSettings(client),
    );
    if (input.saleDate >= shiftDate) {
      const sessionRow = await client.query<{
        counted_cash_paisa: string | number | null;
        opened_at: string | null;
        note: string | null;
      }>(
        `SELECT counted_cash_paisa, opened_at, note FROM retail_cash_counts
          WHERE business_date = $1::date AND counter_no = $2
            AND (branch_id IS NOT DISTINCT FROM $3 OR branch_id IS NULL)
            AND origin = $4
          ORDER BY (branch_id IS NOT DISTINCT FROM $3) DESC, created_at DESC
          LIMIT 1`,
        [shiftDate, input.counterNo, branchId, cashCountOriginForRuntime()],
      );
      const row = sessionRow.rows[0];
      const refusal = counterSessionSaleRefusal(
        cashSessionState(
          row
            ? {
                counted_cash_paisa:
                  row.counted_cash_paisa === null
                    ? null
                    : num(row.counted_cash_paisa),
                opened_at: row.opened_at ? String(row.opened_at) : null,
                note: row.note ?? null,
              }
            : null,
        ),
        input.counterNo,
      );
      if (refusal) return { error: refusal, status: 409 };
    } else if (saleCarriesCashLeg(input) || opts?.mixedReturn) {
      // (Audit fix B, Dec 18) Back-dated CASH bill: the drawer
      // buckets sales by shiftDate(created_at), so this cash
      // lands in TODAY's drawer even though saleDate is older.
      // If today's session for this till is already counted,
      // saving it would rewrite that closed day's expected
      // cash. Same choice as the cash-expense closed-bucket
      // guard: block plainly, re-open first — never re-bucket
      // cash away from the drawer it physically entered.
      const closedError = await closedDrawerBucketError(client, {
        businessDate: shiftDate,
        counterNo: input.counterNo,
        branchId,
      });
      const refusal = backdatedCashSaleRefusal({
        saleDate: input.saleDate,
        shiftDate,
        // A mixed/return bill's refund cash also leaves today's
        // drawer, whatever tender the net payable used.
        paymentMethod: opts?.mixedReturn ? "cash" : input.paymentMethod,
        splitLegs: input.splitLegs,
        todaySessionClosed: closedError !== null,
        counterNo: input.counterNo,
      });
      if (refusal) return { error: refusal, status: 409 };
    }
  }
  const stockScope = await resolveBranchStockScope(client, tenantId, branchId);

  // Customer (039): the record drives two things — the default rate
  // (wholesale / distributor customers are billed wholesale unless the
  // request explicitly set a rate) and, for credit sales, the limit.
  // (185, Candela completion T2) It also drives the customer discount
  // %: the per-customer override when set, else the discount type's
  // percent, else 0 — resolved HERE, server-side; the counter
  // preview computes the same figure with the same pure functions
  // (lib/retail-customer-types.ts) and is never trusted.
  let customerType: string | null = null;
  let creditLimitPaisa = 0;
  let customerDiscountPercent = 0;
  if (input.customerId) {
    const customer = await client.query(
      `SELECT c.id, c.customer_type, c.credit_limit_paisa, c.discount_percent,
              t.discount_percent AS type_discount_percent
         FROM customers c
         LEFT JOIN retail_customer_types t ON t.id = c.customer_type_id
        WHERE c.id = $1 ${replay ? "" : "AND c.is_active = true"}`,
      [input.customerId],
    );
    if (customer.rowCount === 0) {
      return { error: "Customer not found", status: 400 };
    }
    customerType = customer.rows[0].customer_type as string;
    creditLimitPaisa = num(customer.rows[0].credit_limit_paisa);
    customerDiscountPercent = effectiveCustomerDiscountPercent({
      percent: resolveCustomerDiscountPercent({
        discountPercentOverride: customer.rows[0].discount_percent as string | null,
        typeDiscountPercent: customer.rows[0].type_discount_percent as string | null,
      }),
      // (Dec 2, Candela rail) "% Age Allowed" unticked on the
      // counter = the customer % does not apply to THIS bill.
      // Absent/true keeps the percent, exactly as before.
      allowed: !replay && input.applyCustomerDiscount !== false,
    });
  }
  const effectiveRateType: RateType = input.rateTypeExplicit
    ? input.rateType
    : isWholesaleCustomerType(customerType)
      ? "wholesale"
      : input.rateType;

  // Per-customer prices (088, Xona parity Phase 2): the attached
  // customer's overrides ride along as a lookup map; each line
  // applies its override as the fallback price before tiers (see
  // the line loop below). No customer, no overrides.
  const customerPriceMap = input.customerId
    ? buildCustomerPriceMap(
        (
          await client.query(
            `SELECT customer_id, product_id, unit_id, price_paisa
               FROM retail_customer_prices WHERE customer_id = $1`,
            [input.customerId],
          )
        ).rows.map((r) => ({
          customer_id: r.customer_id as string,
          product_id: r.product_id as string,
          unit_id: (r.unit_id as string | null) ?? null,
          price_paisa: num(r.price_paisa),
        })),
      )
    : null;

  // Phase 4 (168): per-branch prices + department tills. Both are
  // opt-in settings (default OFF) — with them off, nothing here runs
  // and pricing / till behaviour is byte-identical to before.
  const phase4Settings = await fetchRetailPhase4SettingsSafe(client);
  let branchPriceMap: BranchPriceMap | null = null;
  if (phase4Settings.retail_branch_pricing_enabled) {
    const branchPrices = await client.query(
      `SELECT branch_id, product_id, unit_id, retail_price_paisa, wholesale_price_paisa
         FROM retail_branch_prices WHERE branch_id = $1`,
      [branchId],
    );
    branchPriceMap = buildBranchPriceMap(
      branchPrices.rows.map((r) => ({
        branch_id: r.branch_id as string,
        product_id: r.product_id as string,
        unit_id: (r.unit_id as string | null) ?? null,
        retail_price_paisa:
          r.retail_price_paisa === null ? null : num(r.retail_price_paisa),
        wholesale_price_paisa:
          r.wholesale_price_paisa === null ? null : num(r.wholesale_price_paisa),
      })),
    );
  }
  // The department bound to this counter (a department till): null
  // when tills are off or no department claims this counter.
  // Branch-specific bindings win over chain-wide ones.
  let tillDepartment: { id: string; name: string } | null = null;
  if (phase4Settings.retail_department_tills_enabled) {
    const dept = await client.query(
      `SELECT id, name FROM departments
        WHERE counter_no = $1 AND is_active = true
          AND (branch_id IS NULL OR branch_id = $2)
        ORDER BY branch_id NULLS LAST LIMIT 1`,
      [input.counterNo, branchId],
    );
    if (dept.rowCount && dept.rowCount > 0) {
      tillDepartment = {
        id: dept.rows[0].id as string,
        name: dept.rows[0].name as string,
      };
    }
  }

  // (speed slice 4, Dec 18) Line reads are batched: products,
  // units and price tiers for the WHOLE bill are fetched in one
  // =ANY query each (distinct ids) before the line loop, instead
  // of up to three queries per line. The loop below still walks
  // the items in input order and applies every check at exactly
  // its old point, so the first refusal on a bill — and every
  // resolved price — is identical; only the round trips change.
  // Tier pricing (056, Wave 1 b3): the tenant switch rode the
  // single tenant_settings read above; with it OFF the tiers
  // query is skipped entirely (resolveTierAwarePrice ignores
  // tiers when disabled, so the figures cannot move). With it
  // ON, fetchAllTiersByProduct returns each product's tiers in
  // the same min_qty order fetchProductTiers did.
  const billProductIds = [...new Set(input.items.map((i) => i.productId))];
  const billUnitIds = [
    ...new Set(
      input.items
        .map((i) => i.unitId)
        .filter((id): id is string => id !== null),
    ),
  ];
  const productById = new Map<string, Record<string, unknown>>();
  if (billProductIds.length > 0) {
    const productRes = await client.query(
      `SELECT id, name, category, department_id, retail_price_paisa, wholesale_price_paisa,
              cost_paisa, not_for_discount, allow_price_change, allow_below_cost_sale,
              floating_price, user_price, sales_tax_mode, sales_tax_percent, sales_tax_value_paisa
         FROM products WHERE id = ANY($1) ${replay ? "" : "AND is_active = true AND is_sellable = true"}`,
      [billProductIds],
    );
    for (const row of productRes.rows) {
      productById.set(row.id as string, row as Record<string, unknown>);
    }
  }
  const unitById = new Map<string, Record<string, unknown>>();
  if (billUnitIds.length > 0) {
    const unitRes = await client.query(
      `SELECT id, product_id, unit_name, factor_to_base, retail_price_paisa, wholesale_price_paisa
         FROM product_units WHERE id = ANY($1)`,
      [billUnitIds],
    );
    for (const row of unitRes.rows) {
      unitById.set(row.id as string, row as Record<string, unknown>);
    }
  }
  const tiersByProduct: Map<string, PriceTier[]> =
    tierPricingEnabled && billProductIds.length > 0
      ? await fetchAllTiersByProduct(client, billProductIds)
      : new Map();

  // Resolve every line from the catalog — never from the client.
  interface Line {
    productId: string | null;
    productName: string;
    category: string | null;
    departmentId: string | null;
    unitId: string | null;
    unitName: string | null;
    qty: number;
    factorToBase: number;
    baseQty: number;
    unitPricePaisa: number;
    /** Gross = price × qty, before this line's own Dis%. */
    grossLineTotalPaisa: number;
    /** This line's Dis% in paisa (0 when no Dis% was set). */
    lineDiscountPaisa: number;
    /** Net line total = gross − line discount. */
    lineTotalPaisa: number;
    isTierPrice: boolean;
    discountPercent: number;
    priceOverridePaisa: number | null;
    rateType: "retail" | "wholesale";
    /** (170, Candela C2) Product-master flags + tax, snapshotted
     *  from the product row for the discount / tax steps below. */
    notForDiscount: boolean;
    costPaisa: number;
    salesTaxMode: string | null;
    salesTaxPercent: number | string | null;
    salesTaxValuePaisa: number | null;
    /** (188, Candela D3/I3) Per-line salesperson (SP Code):
     *  null = the line follows the bill-level salesperson. */
    salespersonId: string | null;
    /** (Dec 9) Set on an appended Buy X Get Y free line: the
     *  scheme that granted it (stored as scheme_name). */
    freeSchemeName?: string | null;
  }
  const lines: Line[] = [];
  for (const [itemIndex, item] of input.items.entries()) {
    const snapLine = replay?.lines[itemIndex] ?? null;
    const productRow = productById.get(item.productId) ?? null;
    if (productRow === null && !replay) {
      return { error: "A product on this bill was not found or is inactive", status: 400 };
    }
    // Replay of a bill whose product was deleted on live since
    // punching: the line lands with its name/price snapshot and
    // no product link (stock cannot move for a gone product),
    // instead of stranding the whole bill in the queue.
    const productMissing = productRow === null;
    const p = priceRow(
      productMissing
        ? {
            id: item.productId,
            name: snapLine?.productName ?? "Item",
            category: null,
            department_id: null,
            retail_price_paisa: item.unitPricePaisa ?? 0,
            wholesale_price_paisa: item.unitPricePaisa ?? 0,
            cost_paisa: 0,
            not_for_discount: snapLine?.notForDiscount ?? false,
            allow_price_change: true,
            allow_below_cost_sale: true,
            floating_price: false,
            user_price: true,
            sales_tax_mode: null,
            sales_tax_percent: null,
            sales_tax_value_paisa: null,
          }
        : productRow,
    );
    // (170, Candela C2) Flag enforcement — the server is the source
    // of truth; the counter preview applies the same rules, but a
    // direct API call cannot dodge them.
    const allowPriceChange = p.allow_price_change !== false;
    const allowBelowCostSale = p.allow_below_cost_sale !== false;
    const floatingPrice = p.floating_price === true;
    const notForDiscount = p.not_for_discount === true;
    const userPrice = p.user_price !== false;
    // (T1, Candela completion) A floating-price (User Price)
    // product REQUIRES a counter-entered price (the 400 below),
    // so its entered price is accepted even when Allow price
    // change is OFF — the flag pair would otherwise make the
    // product unsellable. Non-floating products keep the gate
    // exactly as before.
    if (!replay && item.unitPricePaisa !== null && !allowPriceChange && !floatingPrice) {
      return {
        error: `"${p.name as string}" does not allow a price change — remove its changed price and try again.`,
        status: 400,
      };
    }
    // (187, Candela completion T4 — Candela D5) Per-user price-edit
    // right: with the tenant setting OFF, a cashier's typed rate
    // override is refused here even when the product allows price
    // changes — BOTH gates must pass. Owner/supervisor are never
    // gated. Floating-price entry stays exempt (T1: the entered
    // price IS the price, not an edit of one), and callers that
    // pass no role (advance-order delivery — order-time snapshot
    // prices) stay ungated.
    if (
      !replay &&
      item.unitPricePaisa !== null &&
      !floatingPrice &&
      opts?.cashierRole != null &&
      !canRoleEditPrice(opts.cashierRole, counterSettings)
    ) {
      return {
        error: `Price changes are not allowed for cashiers — ask a supervisor to change the price of "${p.name as string}".`,
        status: 400,
      };
    }
    if (!replay && floatingPrice && item.unitPricePaisa === null) {
      return {
        error: `"${p.name as string}" has a floating price — enter its price at the counter before completing the bill.`,
        status: 400,
      };
    }
    // Department till (168): a counter bound to a department sells
    // ONLY that department's products — refused here, in the sale
    // transaction, never trusted to the counter preview.
    if (
      !replay &&
      tillDepartment &&
      (p.department_id as string | null) !== tillDepartment.id
    ) {
      return {
        error: `Counter ${input.counterNo} only sells ${tillDepartment.name}. "${p.name as string}" belongs to another department.`,
        status: 400,
      };
    }
    let unit: Record<string, unknown> | null = null;
    if (item.unitId) {
      // The batched unit read is by id alone; belonging is
      // checked here — the exact row the old
      // `WHERE id = $1 AND product_id = $2` returned, or none.
      const fetchedUnit = unitById.get(item.unitId) ?? null;
      const ownedUnit =
        fetchedUnit && fetchedUnit.product_id === item.productId
          ? fetchedUnit
          : null;
      if (ownedUnit === null && !replay) {
        return {
          error: `The selected unit does not belong to "${p.name as string}"`,
          status: 400,
        };
      }
      if (ownedUnit !== null) {
        const unitRow = priceRow({ ...ownedUnit }) as Record<string, unknown>;
        unitRow.factor_to_base = num(unitRow.factor_to_base);
        unit = unitRow;
      }
    }
    const unitSnapshot = unit;
    // Replay stock must move by the factor stored on the bill,
    // even if the unit's factor was edited on live afterwards.
    const factor =
      snapLine?.factorToBase ??
      (unitSnapshot ? (unitSnapshot.factor_to_base as number) : 1);
    const pricedProduct = {
      retail_price_paisa: p.retail_price_paisa as number,
      wholesale_price_paisa: p.wholesale_price_paisa as number,
    };
    const pricedUnit = unitSnapshot
      ? {
          retail_price_paisa: unitSnapshot.retail_price_paisa as number | null,
          wholesale_price_paisa:
            unitSnapshot.wholesale_price_paisa as number | null,
          factor_to_base: factor,
        }
      : null;
    // Resolution order (168): customer override → branch override →
    // catalog → tier. A negotiated customer price stays supreme; the
    // branch price is second; tiers still break below any of them.
    // The branch override has a retail side and a wholesale side —
    // each falls back to its own central price when not set. The
    // bill's rate picks the side for the base price; the wholesale
    // fallback always takes the wholesale side.
    // (170, Candela C2) A product with user_price OFF ignores the
    // customer's override entirely — the catalog/branch price stands.
    const customerOverride = userPrice
      ? lookupCustomerPrice(customerPriceMap, item.productId, item.unitId)
      : null;
    const branchOverride = lookupBranchPrice(branchPriceMap, branchId, item.productId, item.unitId);
    // Line ka apna mode (owner Dec 16): F7 wholesale line retail
    // item add hone ke baad bhi wholesale hi rehti hai.
    const lineRateType = item.rateType ?? effectiveRateType;
    const branchBaseSide =
      lineRateType === "wholesale" ? branchOverride?.wholesale : branchOverride?.retail;
    const basePrice = resolveCustomerPricePaisa({
      fallbackPaisa: resolveBranchPricePaisa({
        fallbackPaisa: resolveUnitPricePaisa(pricedProduct, pricedUnit, lineRateType),
        overridePaisa: branchBaseSide ?? null,
      }),
      overridePaisa: customerOverride,
    });
    const wholesalePrice = resolveCustomerPricePaisa({
      fallbackPaisa: resolveBranchPricePaisa({
        fallbackPaisa: resolveUnitPricePaisa(pricedProduct, pricedUnit, "wholesale"),
        overridePaisa: branchOverride?.wholesale ?? null,
      }),
      overridePaisa: customerOverride,
    });
    const tiered = resolveTierAwarePrice({
      fallbackPaisa: basePrice,
      fallbackWholesalePaisa: wholesalePrice,
      tiers: tiersByProduct.get(item.productId) ?? [],
      unitId: item.unitId,
      qty: item.qty,
      rateType: lineRateType,
      enabled: tierPricingEnabled,
    });
    // Per-line checkout overrides (145): a cashier-set Price wins
    // outright — no tier applies on top of it — and the Dis% is
    // that percent of the line's gross, computed by the SAME pure
    // function the counter preview uses (lib/retail-checkout.ts),
    // so the preview and the stored bill agree to the paisa.
    // (170, Candela C2) A Not For Discount line carries no Dis%
    // (the near-expiry markdown included); a below-cost refusal
    // compares the per-base-unit price against the product cost.
    const unitPrice =
      item.unitPricePaisa !== null ? item.unitPricePaisa : tiered.unitPricePaisa;
    // (owner Dec 15: "price cost se kam na likh saken") A typed
    // price — wholesale or retail price edit — can never be
    // below the item cost for the sold unit, on ANY product
    // (the allow-below-cost flag governs catalog prices, never
    // a typed rate). Cost-equal is allowed.
    if (
      !replay &&
      item.unitPricePaisa !== null &&
      typedPriceBelowCost({
        pricePaisa: item.unitPricePaisa,
        factorToBase: factor,
        costPaisa: num(p.cost_paisa),
      })
    ) {
      return {
        error: `"${p.name as string}": ${PRICE_BELOW_COST_ERROR}`,
        status: 400,
      };
    }
    if (!replay && !allowBelowCostSale && unitPrice > 0) {
      const factorScaled = Math.round(factor * 10000);
      const costPaisa = num(p.cost_paisa);
      if (factorScaled > 0 && unitPrice * 10000 < costPaisa * factorScaled) {
        return {
          error: `"${p.name as string}" is selling below cost — this product does not allow below-cost sales.`,
          status: 400,
        };
      }
    }
    const effectiveDiscountPercent = snapLine
      ? item.discountPercent
      : notForDiscount
        ? 0
        : item.discountPercent;
    // Replay: the stored line figures win paisa-exact (the
    // percent re-derived from them can round a paisa off).
    const lineMoney = snapLine
      ? {
          grossPaisa: Math.round(unitPrice * item.qty),
          discountPaisa: snapLine.lineDiscountPaisa,
          totalPaisa: snapLine.lineTotalPaisa,
        }
      : computeCheckoutLinePaisa({
          unitPricePaisa: unitPrice,
          qty: item.qty,
          discountPercent: effectiveDiscountPercent,
        });
    lines.push({
      productId: productMissing ? null : item.productId,
      productName:
        snapLine?.productName ??
        nestedDisplayName(
          p.name as string,
          unitSnapshot ? (unitSnapshot.unit_name as string) : null,
        ),
      category: (p.category as string | null) ?? null,
      departmentId: (p.department_id as string | null) ?? null,
      unitId: unitSnapshot ? item.unitId : null,
      unitName:
        snapLine?.unitName ??
        (unitSnapshot ? (unitSnapshot.unit_name as string) : null),
      qty: item.qty,
      factorToBase: factor,
      baseQty: lineBaseQty(item.qty, factor),
      unitPricePaisa: unitPrice,
      grossLineTotalPaisa: lineMoney.grossPaisa,
      lineDiscountPaisa: lineMoney.discountPaisa,
      lineTotalPaisa: lineMoney.totalPaisa,
      isTierPrice: replay
        ? false
        : item.unitPricePaisa !== null
          ? false
          : tiered.isTierPrice,
      discountPercent: effectiveDiscountPercent,
      priceOverridePaisa: snapLine
        ? snapLine.priceOverridePaisa
        : item.unitPricePaisa,
      notForDiscount: snapLine ? snapLine.notForDiscount : notForDiscount,
      costPaisa: num(p.cost_paisa),
      salesTaxMode: (p.sales_tax_mode as string | null) ?? null,
      salesTaxPercent: (p.sales_tax_percent as number | string | null) ?? null,
      salesTaxValuePaisa: (p.sales_tax_value_paisa as number | null) ?? null,
      salespersonId: item.salespersonId,
      rateType: lineRateType,
    });
  }

  // (170, Candela C2) The bill discount can only touch
  // discountable lines: clamp the client's figure to the
  // discountable gross. The counter computes with the same base,
  // so this is a no-op for its bills and a backstop for direct
  // API calls. The pre-existing guard above it (discount >
  // subtotal) still stands.
  // (Dec 3, % Age gate — owner: "% allowed m off kia tha but phr
  // b lga") "% Age Allowed" off zeroes a PERCENT bill discount
  // here too, not just the customer % below: the counter sends
  // its discount mode (and the typed percent), and the store
  // recomputes a percent discount from the resolved gross with
  // the same pure math — a % discount sent with the tick off
  // can never land. A flat rupees discount is untouched.
  const discountableGrossPaisa = lines.reduce(
    (a, l) => a + (l.notForDiscount ? 0 : l.grossLineTotalPaisa),
    0,
  );
  // (Audit fix, Dec 6, 2026 — owner: "to ap b net pr lgao phr")
  // The bill discount is resolved AFTER the scheme evaluation
  // below: a Receipt % applies on the NET after line-level
  // discounts (manual Dis% + scheme / Default Discount),
  // Candela-matching — not on the gross. The flat rupees figure
  // still clamps to the discountable gross, exactly as before.

  // Wave 2 settings (061/063): schemes and loyalty ride the same
  // tenant_settings row (resolved from the single settings read
  // at the top of this sale); both features are enforced HERE,
  // in the sale transaction — the counter preview is never trusted.

  // Schemes (061, b4): evaluate the tenant's active schemes against
  // the resolved bill. The scheme discount joins the sale's
  // discount_paisa; buy_x_get_y free units are appended as zero-price
  // lines BEFORE the stock check so they deduct FEFO like any line.
  let schemeEval: SchemeEvaluation | null = null;
  let schemeDiscountPaisa = 0;
  // (194) Per-line scheme discount (full-line indices; appended
  // free lines have no entry and store 0).
  let lineSchemeDiscountsPaisa: number[] = [];
  // (Dec 9) Winning scheme name per full-bill line index.
  let lineSchemeNames: (string | null)[] = [];
  if (replay) {
    schemeDiscountPaisa = replay.schemeDiscountPaisa;
    lineSchemeDiscountsPaisa = replay.lines.map((l) => l.schemeDiscountPaisa);
    lineSchemeNames = replay.lines.map((l) => l.schemeName);
  } else if (wave2.retail_schemes_enabled) {
    const now = new Date();
    // (speed round 2) Only schemes that can affect THIS bill —
    // its products, their categories, bundle schemes and
    // bill-level schemes — not all ~27k standing discounts.
    const schemes = await fetchActiveSchemesForSlice(
      client,
      now,
      [
        ...new Set(
          lines
            .map((l) => l.productId)
            .filter((id): id is string => id !== null),
        ),
      ],
      [
        ...new Set(
          lines.map((l) => l.category).filter((c): c is string => !!c),
        ),
      ],
    );
    if (schemes.length > 0) {
      schemeEval = evaluateSchemes(
        // (170, Candela C2) Schemes never see a Not For Discount
        // line — neither as a discount target nor towards a bundle
        // threshold, and never as a free item.
        lines
          .filter(
            (l): l is typeof l & { productId: string } =>
              !l.notForDiscount && l.productId !== null,
          )
          .map((l) => ({
            productId: l.productId,
            unitId: l.unitId,
            category: l.category,
            qty: l.qty,
            factorToBase: l.factorToBase,
            unitPricePaisa: l.unitPricePaisa,
            lineTotalPaisa: l.lineTotalPaisa,
            rateType: l.rateType,
          })),
        schemes,
        now,
        // (Dec 9) Branch-scoped schemes run only on their branch —
        // the resolved sale branch, never the client's word alone
        // (branch lock above already refused a foreign branch).
        { branchId, rateType: effectiveRateType },
      );
      const subtotalNow = lines.reduce((a, l) => a + l.lineTotalPaisa, 0);
      // (Audit fix, Dec 6, 2026) The scheme saving is capped by
      // the lines' net after their own Dis% — the bill discount
      // now resolves AFTER schemes (its percent base is net of
      // the scheme saving), so it no longer shrinks this cap.
      schemeDiscountPaisa = Math.min(
        schemeEval.totalDiscountPaisa,
        Math.max(subtotalNow, 0),
      );
      // (194, owner Dec 3) The per-line slice of the scheme saving
      // — the SAME alignment the counter preview runs
      // (alignLineSchemeDiscounts over the full lines, capped
      // total), computed BEFORE the free lines are appended so
      // the indices stay the bill's own. Stored per line below so
      // the grid DISC column, the slip DISC. column and every
      // reprint read the stored figure, never a recomputation.
      lineSchemeDiscountsPaisa = alignLineSchemeDiscounts(
        lines.map((l) => ({ notForDiscount: l.notForDiscount })),
        schemeEval,
        schemeDiscountPaisa,
      );
      {
        let filteredIndex = 0;
        lineSchemeNames = lines.map((l) =>
          l.notForDiscount
            ? null
            : (schemeEval?.lineSchemeNames[filteredIndex++] ?? null),
        );
      }
      for (const free of schemeEval.freeLines) {
        const src = lines.find(
          (l) => l.productId === free.productId && l.unitId === free.unitId,
        );
        if (!src) continue;
        lines.push({
          ...src,
          freeSchemeName: free.schemeName,
          qty: free.qty,
          baseQty: lineBaseQty(free.qty, src.factorToBase),
          unitPricePaisa: 0,
          grossLineTotalPaisa: 0,
          lineDiscountPaisa: 0,
          lineTotalPaisa: 0,
          isTierPrice: false,
        });
      }
    }
  }

  // Bill discount (170 + audit fix Dec 6, 2026): resolved after
  // schemes so a Receipt % lands on the NET — the discountable
  // lines' totals (already net of manual Dis%) minus the scheme /
  // Default Discount saving (receiptPercentBasePaisa, the same
  // pure math the counter preview runs). A flat rupees discount
  // still clamps to the discountable gross, untouched. The % Age
  // gate still zeroes a percent discount outright.
  const discountableNetPaisa = lines.reduce(
    (a, l) => a + (l.notForDiscount ? 0 : l.lineTotalPaisa),
    0,
  );
  const billDiscountPaisa = replay
    ? replay.billDiscountPaisa
    : input.billDiscountMode === "percent"
      ? resolveBillDiscountPaisa({
          subtotalPaisa: discountableGrossPaisa,
          percentBasePaisa: receiptPercentBasePaisa({
            discountableNetPaisa,
            schemeDiscountPaisa,
          }),
          discountPaisa: input.discountPaisa,
          mode: input.billDiscountMode,
          percent: input.billDiscountPercent,
          percentAllowed: input.applyCustomerDiscount !== false,
        })
      : clampBillDiscountPaisa(
          input.discountPaisa,
          receiptPercentBasePaisa({
            discountableNetPaisa,
            schemeDiscountPaisa,
          }),
        );

  // The bill discount is checked against the GROSS subtotal (the
  // sum of the lines before their own Dis% — the 037 identity is
  // total = subtotal − discount with every discount folded in).
  // A percent discount the % Age gate zeroed (or recomputed) is
  // checked by its EFFECTIVE figure — the refused % never errors
  // the sale, it simply does not apply.
  const requestedBillDiscountPaisa =
    input.billDiscountMode === "percent" ? billDiscountPaisa : input.discountPaisa;
  if (requestedBillDiscountPaisa > lines.reduce((a, l) => a + l.grossLineTotalPaisa, 0)) {
    return { error: "Discount cannot be greater than the subtotal", status: 400 };
  }

  // Customer discount % (185, Candela completion T2): the attached
  // customer's type/override percent on the REMAINING discountable
  // net — after per-line Dis% (line totals are already net) and
  // after schemes; Not-For-Discount lines never enter the base.
  // Capped so bill + scheme + customer discounts together can never
  // exceed what is left payable on discountable lines. The paisa
  // joins discount_paisa below and is also stored on its own in
  // customer_discount_paisa. Walk-in (no customer) → 0.
  const customerDiscountPaisa = replay
    ? replay.customerDiscountPaisa
    : customerDiscountPercent > 0
      ? computeCustomerDiscountPaisa({
          discountableNetPaisa: lines.reduce(
            (a, l) => a + (l.notForDiscount ? 0 : l.lineTotalPaisa),
            0,
          ),
          billDiscountPaisa,
          schemeDiscountPaisa,
          percent: customerDiscountPercent,
        })
      : 0;

  // Gift coupon (190, Candela completion T7 — Candela J24): the
  // typed code resolves against THIS tenant's coupons and is
  // re-evaluated on the resolved bill — after per-line Dis%,
  // the bill discount, schemes and the customer %, before
  // loyalty (the scheme evaluation ordering). The paisa joins
  // discount_paisa below and is also stored on its own in
  // coupon_discount_paisa (the customer_discount_paisa pattern).
  // An unknown / inactive / exhausted / below-minimum code is a
  // plain 400 — never a silent no-discount. The used_count
  // increment itself waits until just before the sale INSERT
  // (redeemCoupon), after every check that can refuse the bill.
  let couponId: string | null = null;
  let couponDiscountPaisa = 0;
  if (replay) {
    // The coupon already redeemed offline: carry its portion,
    // never redeem a second use on live.
    couponDiscountPaisa = replay.couponDiscountPaisa;
    if (replay.couponId) {
      const existing = await client.query(
        `SELECT id FROM retail_coupons WHERE id = $1`,
        [replay.couponId],
      ).catch(() => ({ rowCount: 0 }));
      couponId = existing.rowCount ? replay.couponId : null;
    }
  } else if (input.couponCode) {
    const coupon = await fetchCouponByCode(client, input.couponCode);
    if (!coupon) {
      return { error: `Coupon "${input.couponCode}" was not found`, status: 400 };
    }
    const evaluated = computeCouponDiscountPaisa({
      coupon,
      discountableNetPaisa: lines.reduce(
        (a, l) => a + (l.notForDiscount ? 0 : l.lineTotalPaisa),
        0,
      ),
      alreadyDiscountedPaisa:
        billDiscountPaisa + schemeDiscountPaisa + customerDiscountPaisa,
      now: new Date(),
    });
    if ("error" in evaluated) return { error: evaluated.error, status: 400 };
    couponId = coupon.id;
    couponDiscountPaisa = evaluated.discountPaisa;
  }

  // Loyalty redemption (063, b6): validate the requested points
  // against the customer's live balance and the amount due after
  // manual + scheme discounts; the redemption paisa joins the sale's
  // discount_paisa (037's total identity is preserved) and is also
  // recorded in loyalty_redeem_paisa.
  let loyaltyRedeemPoints = 0;
  let loyaltyRedeemPaisa = 0;
  if (replay) {
    loyaltyRedeemPoints = replay.loyaltyPointsRedeemed;
    loyaltyRedeemPaisa = replay.loyaltyRedeemPaisa;
  } else if (input.loyaltyRedeemPoints !== null) {
    if (!wave2.retail_loyalty_enabled) {
      return { error: "Loyalty points are not enabled for this shop", status: 400 };
    }
    if (!input.customerId) {
      return { error: "Loyalty redemption requires a customer on the bill", status: 400 };
    }
    const subtotalNow = lines.reduce((a, l) => a + l.lineTotalPaisa, 0);
    // (189) On a mixed bill the carried returns already cover
    // part of the amount due (the offset: return value minus
    // the khata reversal) — points can only redeem against
    // what is still due after them.
    const mixedOffsetForRedeem = opts?.mixedReturn
      ? Math.max(
          opts.mixedReturn.returnTotalPaisa -
            opts.mixedReturn.creditReversedPaisa,
          0,
        )
      : 0;
    const amountDue = Math.max(
      subtotalNow -
        billDiscountPaisa -
        schemeDiscountPaisa -
        customerDiscountPaisa -
        couponDiscountPaisa -
        mixedOffsetForRedeem,
      0,
    );
    const balance = await fetchLoyaltyBalance(client, input.customerId);
    const plan = planRedemption({
      requestedPoints: input.loyaltyRedeemPoints,
      balancePoints: balance,
      amountDuePaisa: amountDue,
      paisaPerPoint: wave2.retail_loyalty_paisa_per_point,
    });
    if ("error" in plan) return { error: plan.error, status: 400 };
    loyaltyRedeemPoints = plan.points;
    loyaltyRedeemPaisa = plan.paisa;
  }

  // Checkout Payment Status (145): UNPAID books the whole total
  // on credit (the Udhaar flow, stored as method 'credit');
  // PARTIAL is cash with 0 < received < total, the remainder on
  // credit. The EFFECTIVE method is what the totals, the stored
  // row and the ledger all see — a cashier-chosen method never
  // leaks into a credit sale's stored method.
  const isUnpaid = input.paymentStatus === "unpaid";
  const isPartial = input.paymentStatus === "partial";
  const isCreditSale = input.paymentMethod === "credit" || isUnpaid;
  const effectiveMethod = isCreditSale ? "credit" : input.paymentMethod;
  // (Dec 3, rail split) A split's Credit leg is new khata debt —
  // it posts below under the same limit + supervisor-PIN rules
  // as a credit sale / partial remainder. The legs' sum check
  // against the net payable runs further down (it needs the
  // mixed-bill net), so the credit figure is only derived here.
  const splitCreditLegPaisa = (input.splitLegs ?? [])
    .filter((l) => l.method === "credit")
    .reduce((s, l) => s + l.amountPaisa, 0);
  const hasSplitCredit = splitCreditLegPaisa > 0;
  // What lands in payment_status: a split carrying a Credit leg
  // is part-paid in hand, part on khata — "partial", so the
  // receipt's balance-on-credit maths (net − given) reads the
  // credit leg exactly. The client sends "paid"; the stored
  // truth is derived here, never trusted.
  const storedPaymentStatus = hasSplitCredit
    ? "partial"
    : isCreditSale
      ? "unpaid"
      : input.paymentStatus;

  const lineDiscountTotalPaisa = lines.reduce(
    (a, l) => a + l.lineDiscountPaisa,
    0,
  );
  const combinedDiscountPaisa =
    billDiscountPaisa +
    lineDiscountTotalPaisa +
    schemeDiscountPaisa +
    customerDiscountPaisa +
    couponDiscountPaisa +
    loyaltyRedeemPaisa;
  // computeSaleTotals sums its line list into the subtotal, so it
  // receives the GROSSES — the subtotal is pre-discount by the 037
  // identity, and every discount (bill, per-line, scheme, customer
  // %, loyalty) is folded into discount_paisa.
  const baseTotals = computeSaleTotals({
    lineTotalsPaisa: lines.map((l) => l.grossLineTotalPaisa),
    discountPaisa: combinedDiscountPaisa,
    paymentMethod: effectiveMethod,
    // A PARTIAL payment's received amount is its given — fall back
    // to amountReceivedPaisa when the client sent no givenPaisa, so
    // a partial sale can never read as "nothing received".
    givenPaisa: isPartial
      ? (input.amountReceivedPaisa ?? input.givenPaisa)
      : input.givenPaisa,
  });

  // GST on bills (065/066, Wave 3 i1): only when the tenant turned
  // retail_gst_on_bills_enabled ON — otherwise tax stays 0 and the
  // totals are exactly the pre-Wave-3 figures. The rate/inclusive
  // pair comes from the existing retail tax settings (040, with the
  // default tax profile fallback). Per-line tax is stored with each
  // line (retail_sale_items.tax_paisa) and sums to the header's.
  let taxPaisa = 0;
  let taxRatePercent = 0;
  let taxInclusive = false;
  let lineTaxPaisa: number[] = lines.map(() => 0);
  if (replay) {
    taxPaisa = replay.taxPaisa;
    taxRatePercent = replay.taxRatePercent;
    taxInclusive = replay.taxInclusive;
    lineTaxPaisa = replay.lines.map((l) => l.taxPaisa);
  } else if (wave3.retail_gst_on_bills_enabled) {
    // The tax rate pair rode the single tenant_settings read.
    const profileRes = await client.query(
      "SELECT rate_percent FROM tax_profiles WHERE is_default = true AND is_active = true LIMIT 1",
    );
    const taxSettings = resolveRetailTaxSettings(
      settingsRow as RetailTaxSettingsRow | null,
      (profileRes.rows[0]?.rate_percent as string | undefined) ?? null,
    );
    taxRatePercent = taxSettings.retail_gst_rate;
    taxInclusive = taxSettings.retail_tax_inclusive;
    // (170, Candela C2) Per-product sales tax: a line's own rate /
    // fixed value replaces the tenant rate for that line; 'inherit'
    // keeps it, 'exempt' is 0. The arrays align with `lines`
    // (free lines ride along with 0 totals, so their tax is 0).
    const lineRatesPercent = lines.map((l) => {
      const spec = resolveProductSalesTax({
        sales_tax_mode: l.salesTaxMode,
        sales_tax_percent: l.salesTaxPercent,
        sales_tax_value_paisa: l.salesTaxValuePaisa,
      });
      if (spec.mode === "percent") return spec.ratePercent;
      if (spec.mode === "exempt") return 0;
      return null;
    });
    const lineFixedTaxPaisa = lines.map((l) => {
      const spec = resolveProductSalesTax({
        sales_tax_mode: l.salesTaxMode,
        sales_tax_percent: l.salesTaxPercent,
        sales_tax_value_paisa: l.salesTaxValuePaisa,
      });
      return spec.mode === "value" ? spec.fixedPaisaPerLine : null;
    });
    const taxLineTotalsPaisa = lines.map((l) => l.lineTotalPaisa);
    const tax = computeRetailTax({
      lineTotalsPaisa: taxLineTotalsPaisa,
      // Lines enter net of their manual discount, so only the
      // bill-level discounts come off here (never the line
      // discounts a second time).
      discountPaisa: billLevelDiscountPaisa({
        billDiscountPaisa,
        schemeDiscountPaisa,
        customerDiscountPaisa,
        couponDiscountPaisa,
        loyaltyRedeemPaisa,
      }),
      discountAllocationsPaisa: allocateBillLevelDiscountPaisa({
        lineTotalsPaisa: taxLineTotalsPaisa,
        discountable: lines.map((l) => l.notForDiscount !== true),
        exactLineDiscountsPaisa: lineSchemeDiscountsPaisa,
        restrictedDiscountPaisa:
          billDiscountPaisa + customerDiscountPaisa + couponDiscountPaisa,
        wholeBillDiscountPaisa: loyaltyRedeemPaisa,
      }),
      ratePercent: taxRatePercent,
      inclusive: taxInclusive,
      enabled: true,
      lineRatesPercent,
      lineFixedTaxPaisa,
    });
    taxPaisa = tax.tax_paisa;
    lineTaxPaisa = tax.line_tax_paisa;
  }
  // The payable total: base total, plus the tax when it is charged
  // on top (exclusive). Change is recomputed against the payable.
  const payablePaisa =
    (replay ? taxPaisa > 0 : wave3.retail_gst_on_bills_enabled) && !taxInclusive
      ? baseTotals.total_paisa + taxPaisa
      : baseTotals.total_paisa;
  // (173, Candela C5) Receipt adjustment: a signed final tweak
  // applied AFTER tax (Net Total = Net Gross + Adjustment +
  // Sales Tax). The payable must stay >= 0 — an adjustment bigger
  // than the bill is refused, never silently clamped.
  const receiptAdjustmentPaisa = input.receiptAdjustmentPaisa ?? 0;
  const adjustedPayablePaisa = payablePaisa + receiptAdjustmentPaisa;
  if (adjustedPayablePaisa < 0) {
    return {
      error: "Receipt adjustment cannot make the bill total negative",
      status: 400,
    };
  }
  // No sale below cost, any path (owner Dec 16): line/bill
  // discount Rs/%, scheme, customer %, coupon, loyalty and a
  // negative receipt adjustment together can never take a
  // line's net below its cost. Exact cost is allowed.
  const belowCost = belowCostViolation(
    lines.map((l, i) => ({
      name: l.productName,
      qty: l.qty,
      baseQty: l.baseQty,
      grossPaisa: l.grossLineTotalPaisa,
      lineDiscountPaisa: l.lineDiscountPaisa,
      schemeDiscountPaisa: lineSchemeDiscountsPaisa[i] ?? 0,
      costPaisa: l.costPaisa,
      freeSchemeLine: l.freeSchemeName != null,
      notForDiscount: l.notForDiscount,
    })),
    billDiscountPaisa + customerDiscountPaisa + couponDiscountPaisa + loyaltyRedeemPaisa,
    receiptAdjustmentPaisa,
  );
  if (!replay && belowCost) return { error: belowCost, status: 400 };
  // (189, Candela completion T6) Mixed bill: the carried
  // returns settle against this payable — khata reversal
  // first (decided by the orchestrator's plan), then netting,
  // then cash back (lib/retail-mixed-sale.ts). The stored
  // total_paisa stays the SALE total (positive lines only —
  // the 037 identity and its CHECK are untouched); every
  // payment figure below (given, change, split legs, credit
  // remainder) runs against the NET payable. Without
  // mixedReturn the split is the identity: netPayable ===
  // adjustedPayablePaisa, exactly today's figures.
  const mixedSplit = computeMixedSplit({
    saleTotalPaisa: adjustedPayablePaisa,
    returnTotalPaisa: opts?.mixedReturn?.returnTotalPaisa ?? 0,
    creditReversedPaisa: opts?.mixedReturn?.creditReversedPaisa ?? 0,
  });
  const netPayablePaisa = mixedSplit.netPayablePaisa;
  const totals = {
    ...baseTotals,
    total_paisa: adjustedPayablePaisa,
    // An exact-charge sale (card, wallets, bank transfer, COD)
    // with no explicit given amount charges exactly the payable
    // (tax included); cash/split keep the cashier's given; credit
    // takes nothing in hand. (189) On a mixed bill the charge
    // and the change run against the NET payable.
    given_paisa:
      effectiveMethod === "credit"
        ? 0
        : input.splitLegs
          ? // (Dec 3, rail split) Money in hand is DERIVED from
            // the legs (every leg except Credit) — the client's
            // given is never trusted over the stored legs.
            input.splitLegs
              .filter((l) => l.method !== "credit")
              .reduce((s, l) => s + l.amountPaisa, 0)
          : (EXACT_CHARGE_METHODS as readonly string[]).includes(effectiveMethod) &&
              input.givenPaisa === null
            ? netPayablePaisa
            : baseTotals.given_paisa,
    change_paisa:
      effectiveMethod === "credit" || input.splitLegs
        ? // A split settles exactly (legs sum to the net
          // payable) — change is always 0.
          0
        : Math.max(
            ((EXACT_CHARGE_METHODS as readonly string[]).includes(effectiveMethod) &&
            input.givenPaisa === null
              ? netPayablePaisa
              : baseTotals.given_paisa) - netPayablePaisa,
            0,
          ),
  };
  // Loyalty earn (063): on the amount actually paid (the sale total
  // after every discount, redemption included). Computed now because
  // the sale row records it; the ledger row is written below.
  // (189) On a mixed bill the amount actually paid is the NET
  // payable — the returned value was paid on the original bill.
  const loyaltyPointsEarned = replay
    ? replay.loyaltyPointsEarned
    : wave2.retail_loyalty_enabled && input.customerId
      ? pointsEarnedFor(netPayablePaisa, wave2.retail_loyalty_points_per_100rs)
      : 0;
  // Split legs (175, Candela C6): when the client sent legs, they
  // must sum to the bill total — a leg total that disagrees with
  // the payable is a broken bill, never a stored one. The client
  // already enforces this; the server re-checks because the stored
  // legs are what the card/bank reports read.
  if (input.splitLegs) {
    const legsTotal = input.splitLegs.reduce((s, l) => s + l.amountPaisa, 0);
    // (189) The legs settle the NET payable on a mixed bill.
    if (legsTotal !== netPayablePaisa) {
      // (Owner Dec 15, 2026) Split kam ya Rs 4,999 se zyada over:
      // counter wahi Payment short / too much popup sound ke
      // saath dikhata hai.
      if (legsTotal < netPayablePaisa) {
        return {
          error: "Payment short",
          status: 400,
          code: "payment_short",
          shortPaisa: netPayablePaisa - legsTotal,
          totalPaisa: netPayablePaisa,
          receivedPaisa: legsTotal,
        };
      }
      if (legsTotal - netPayablePaisa > MAX_CASH_OVER_PAISA) {
        return {
          error: "Payment too much",
          status: 400,
          code: "payment_too_much",
          overPaisa: legsTotal - netPayablePaisa,
          totalPaisa: netPayablePaisa,
          receivedPaisa: legsTotal,
        };
      }
      return {
        error: "The split payment legs must add up to the bill total",
        status: 400,
      };
    }
  }
  // A PARTIAL payment is the one cash sale that may hand over less
  // than the total — 0 < received < payable, the remainder going on
  // credit (checked in the credit block below). Every other cash /
  // split sale must cover the total in hand. (189) On a mixed bill
  // "the total" here is the NET payable — what the customer
  // actually hands over after the returns net.
  if (isPartial) {
    if (totals.given_paisa <= 0 || totals.given_paisa >= netPayablePaisa) {
      return {
        error: "Partial payment needs an amount received above 0 and below the bill total",
        status: 400,
      };
    }
  } else if (
    !input.splitLegs &&
    (effectiveMethod === "cash" || effectiveMethod === "split") &&
    totals.given_paisa < netPayablePaisa
  ) {
    // (Dec 3, rail split) With legs present the cover check is
    // the legs-sum check above — a Credit leg is khata, not
    // money in hand, so given legitimately sits below the net.
    return {
      error: "Payment short",
      status: 400,
      code: "payment_short",
      shortPaisa: netPayablePaisa - totals.given_paisa,
      totalPaisa: netPayablePaisa,
      receivedPaisa: totals.given_paisa,
    };
  }
  // (Owner Dec 15, 2026) Cash zyada diff max Rs 4,999 allow
  // (change wapas), zyada block — bill 2,005 cash 7,004 allow,
  // 7,005 block. PARTIAL/credit explicit flow unchanged.
  if (
    !isPartial &&
    !input.splitLegs &&
    (effectiveMethod === "cash" || effectiveMethod === "split") &&
    totals.given_paisa - netPayablePaisa > MAX_CASH_OVER_PAISA
  ) {
    return {
      error: "Payment too much",
      status: 400,
      code: "payment_too_much",
      overPaisa: totals.given_paisa - netPayablePaisa,
      totalPaisa: netPayablePaisa,
      receivedPaisa: totals.given_paisa,
    };
  }

  // An exact-charge method charges exactly the net payable. An
  // explicit given amount that disagrees (short or over) is a
  // broken bill: storing it would leave amount_received, change
  // and the method bucket telling three different stories.
  if (
    !replay &&
    (EXACT_CHARGE_METHODS as readonly string[]).includes(effectiveMethod) &&
    input.givenPaisa !== null &&
    input.givenPaisa !== netPayablePaisa
  ) {
    return {
      error: "This payment method charges exactly the bill total",
      status: 400,
    };
  }

  // Credit sales (039): enforce the customer's credit line BEFORE any
  // stock moves. A limit of 0 means NO credit line — the sale is
  // refused outright and a supervisor password can NOT override it (a
  // limit must be set on the customer first; see evaluateCreditLimit
  // in lib/retail-credit.ts). Over the limit, a valid owner /
  // supervisor approvalPassword allows the sale and the approver is
  // recorded on the ledger row written below. For a PARTIAL payment
  // only the REMAINDER is new credit — the received part is cash in
  // hand, never debt.
  let creditApprover: { userId: string; fullName: string; roleName: string } | null =
    null;
  let outstandingBeforePaisa = 0;
  let creditLedgerAmountPaisa = 0;
  if (isCreditSale || isPartial || hasSplitCredit) {
    if (!input.customerId) {
      return { error: "A credit sale requires a customer", status: 400 };
    }
    // (189) The new debt is the NET payable (or its unpaid
    // remainder on a partial) — the returns already covered
    // the rest of the sale total. (Dec 3, rail split) A split's
    // new debt is exactly its Credit leg.
    creditLedgerAmountPaisa = hasSplitCredit
      ? splitCreditLegPaisa
      : isPartial
        ? netPayablePaisa - totals.given_paisa
        : netPayablePaisa;
    const ledger = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
         FROM credit_transactions WHERE customer_id = $1`,
      [input.customerId],
    );
    outstandingBeforePaisa = num(ledger.rows[0]?.outstanding);
    // (189) The carried return's khata reversal lands in this
    // same transaction (the orchestrator writes it right after
    // this sale), so the limit is judged against the
    // post-reversal outstanding — returning goods frees
    // headroom on the same bill.
    const outstandingForLimit = Math.max(
      outstandingBeforePaisa - mixedSplit.creditReversedPaisa,
      0,
    );
    // (Dec 3, negative-qty return lines) A bill that books NO new
    // debt — a return-only bill settled on credit (net payable 0:
    // the return only credits the khata) — needs no credit line:
    // the limit guards new debt, and there is none. The verdict
    // below still runs for every bill that actually adds debt.
    const verdict = replay
      ? ({ decision: "allow" } as const)
      : creditLedgerAmountPaisa > 0
        ? evaluateCreditLimit({
            creditLimitPaisa,
            outstandingPaisa: outstandingForLimit,
            newCreditPaisa: creditLedgerAmountPaisa,
          })
        : ({ decision: "allow" } as const);
    if (verdict.decision === "no_credit_line") {
      return {
        error:
          "This customer has no credit limit set. Set a credit limit in Customer before selling on credit.",
        status: 409,
      };
    }
    if (verdict.decision === "over_limit") {
      if (!input.approvalPassword) {
        return {
          error: `Credit limit exceeded: outstanding Rs ${(
            outstandingForLimit / 100
          ).toLocaleString("en-PK")} plus this bill Rs ${(
            creditLedgerAmountPaisa / 100
          ).toLocaleString("en-PK")} exceeds the credit limit of Rs ${(
            creditLimitPaisa / 100
          ).toLocaleString("en-PK")}. A supervisor password approval is required.`,
          status: 409,
        };
      }
      creditApprover = await verifySupervisorPassword(client, input.approvalPassword);
      if (!creditApprover) {
        return {
          error:
            "The approval password was not recognised. Credit limit exceeded — the sale was not completed.",
          status: 409,
        };
      }
    }
  }

  // (173, Candela C5) Salesperson master: resolve the id to the
  // master name (the authoritative snapshot on the sale); an
  // unknown or deactivated id is a 400. A bare name from an older
  // client passes through unchanged.
  // (speed slice 4, Dec 18) Bill-level and per-line salesperson
  // ids resolve in ONE =ANY read (distinct ids) instead of one
  // query per id. Resolution below still runs bill-level first,
  // then lines in bill order, so the first refusal is unchanged.
  const salespersonIds = [
    ...new Set(
      [input.salespersonId, ...lines.map((l) => l.salespersonId)].filter(
        (id): id is string => id !== null,
      ),
    ),
  ];
  const salespersonById = new Map<
    string,
    { name: string; code: string | null }
  >();
  if (salespersonIds.length > 0) {
    const spRes = await client.query(
      replay
        ? `SELECT id, name, code FROM retail_salespersons WHERE id = ANY($1)`
        : `SELECT id, name, code FROM retail_salespersons WHERE id = ANY($1) AND is_active = true`,
      [salespersonIds],
    );
    for (const row of spRes.rows) {
      salespersonById.set(row.id as string, {
        name: row.name as string,
        code: (row.code as string | null) ?? null,
      });
    }
  }
  let resolvedSalespersonName = input.salespersonName;
  if (input.salespersonId) {
    const spRow = salespersonById.get(input.salespersonId) ?? null;
    if (!spRow && !replay) {
      return { error: "Salesperson not found", status: 400 };
    }
    if (spRow) {
      resolvedSalespersonName = spRow.name as string;
    } else {
      // Salesperson deleted on live since punching: keep the
      // stored name, drop the link, never strand the bill.
      input.salespersonId = null;
    }
  }

  // (188, Candela D3/I3) Per-line salespersons (SP Code): every
  // distinct line id must be one of this tenant's active
  // salespersons — the same rule as the bill-level picker above.
  // The resolved name + code ride on the returned items so the
  // receipt prints the code without a second lookup. A line with
  // no id of its own follows the bill-level salesperson (the
  // report's combined rule); nothing is stored for it.
  const lineSalespersonById = new Map<string, { name: string; code: string | null }>();
  for (const line of lines) {
    if (line.salespersonId && !lineSalespersonById.has(line.salespersonId)) {
      const spRow = salespersonById.get(line.salespersonId) ?? null;
      if (!spRow && !replay) {
        return { error: "Salesperson not found", status: 400 };
      }
      if (!spRow) {
        line.salespersonId = null;
        continue;
      }
      lineSalespersonById.set(line.salespersonId, spRow);
    }
  }

  // FEFO stock check + allocation, per product, batches locked.
  // Requirements are aggregated per product first: two lines of the
  // same product (base + carton) draw from one batch pool.
  // (157) For bakery / department_store / retail tenants the pool
  // is the cashier's branch ONLY — Branch B's batches are never in
  // it, so a Branch A sale leaves Branch B stock exact. (Retail is
  // branch-scoped since Dec 8, 2026 — owner order: two branches.)
  const requiredByProduct = new Map<string, number>();
  for (const line of lines) {
    if (!line.productId) continue;
    requiredByProduct.set(
      line.productId,
      lineBaseQty(
        (requiredByProduct.get(line.productId) ?? 0) + line.baseQty,
        1,
      ),
    );
  }
  const allocationsByProduct = new Map<
    string,
    { batch_id: string; qty: number }[]
  >();
  // (187, Candela completion T4 — Candela O5) Negative-stock mode:
  // 'block' (default) refuses exactly as before; 'warn' refuses
  // with a confirm demand (409) unless the cashier confirmed at
  // the counter; 'allow' proceeds. In the last two, the shortfall
  // is recorded against the last FEFO batch (qty goes negative)
  // and reported on the outcome so the caller can audit it.
  // Replay: the goods already left the shelf offline; a live
  // stock shortage records the honest negative instead of
  // stranding the bill (the pull then reconciles batches).
  const negativeStockMode = replay
    ? "allow"
    : counterSettings.retail_negative_stock_mode;
  const negativeStockShortfalls: NegativeStockRecord["shortfalls"] = [];
  // (speed slice 4, Dec 18) ONE locked query for every product's
  // batch pool (qty <= 0 rows included, grouped in JS) instead
  // of a locked query per product plus an oversell re-query.
  // The allocation loop still walks requiredByProduct in bill
  // order, so the first short product refuses exactly as before;
  // lock acquisition order is now deterministic (product_id,
  // then FEFO) and qty <= 0 rows are locked too — lock semantics
  // identical or stronger, allocation figures identical.
  const batchGroups = await fetchBranchFefoBatchesForProducts(
    client,
    [...requiredByProduct.keys()],
    stockScope,
  );
  for (const [productId, required] of requiredByProduct) {
    const allBatchRows = batchGroups.get(productId) ?? [];
    // The exact pool the old per-product query returned.
    const batchRows = allBatchRows.filter((b) => b.qty_on_hand > 0);
    const { allocations, shortfall } = allocateFefoWithShortfall(batchRows, required);
    if (shortfall > 0) {
      const line = lines.find((l) => l.productId === productId);
      const productName = line?.productName ?? "product";
      if (negativeStockMode === "block") {
        return {
          error: `Insufficient stock for "${productName}": available ${totalBatchQty(batchRows)}, requested ${required}`,
          status: 400,
        };
      }
      const carrier = await resolveOversellCarrierBatch(
        client,
        tenantId,
        productId,
        stockScope,
        line?.costPaisa ?? 0,
        allBatchRows,
      );
      if (!carrier) {
        return {
          error: `Insufficient stock for "${productName}": available ${totalBatchQty(batchRows)}, requested ${required}`,
          status: 400,
        };
      }
      if (
        negativeStockMode === "warn" &&
        // (269, owner Jan 1 2027) Popup OFF in Settings = the
        // owner's standing Yes: no 409 confirm demand — the sale
        // proceeds and the shortfall is recorded as usual.
        counterSettings.retail_negative_stock_popup_enabled &&
        input.negativeStockConfirmed !== true
      ) {
        return {
          error: `Only ${carrier.available} in stock for "${productName}" — the bill needs ${required}. Confirm to sell anyway.`,
          status: 409,
          code: "negative_stock_confirm",
        };
      }
      const existing = allocations.find((a) => a.batch_id === carrier.id);
      if (existing) {
        existing.qty = Math.round((existing.qty + shortfall) * 1000) / 1000;
      } else {
        allocations.push({ batch_id: carrier.id, qty: shortfall });
      }
      negativeStockShortfalls.push({
        productId,
        productName,
        available: carrier.available,
        required,
        // The honest shortfall against TRUE on-hand (a prior
        // oversell's negative batch counts against it).
        shortfall: Math.round((required - carrier.available) * 1000) / 1000,
      });
    }
    allocationsByProduct.set(productId, allocations);
  }

  // (190, Candela J24) Redeem the coupon's one use NOW — after
  // every check that can refuse the bill, before the first
  // write. The guarded increment is the cap's last word: two
  // counters racing for the last use cannot both land (the
  // loser's UPDATE affects 0 rows and the bill is refused
  // plainly, with nothing written).
  if (couponId && !replay) {
    const redeemed = await redeemCoupon(client, couponId);
    if (!redeemed) {
      return {
        error: `Coupon "${input.couponCode}" has already been fully used`,
        status: 400,
      };
    }
  }

  // Every check has passed — write the sale, its lines, the FEFO
  // record, and deduct the batches, all in this transaction.
  // Sequential invoice number per branch+counter+SERIES, no
  // duplicate (owner Dec 16 + Dec 24): advisory lock serializes
  // counters racing. Series (260): live till bills number in
  // the 'live' series, offline bills in the 'offline' series —
  // the two never mix. Offline sync replay (249): keep the
  // printed number when it is still free inside the OFFLINE
  // series, so the customer's slip and the synced bill carry
  // the same number. When the offline series already used it
  // for another bill, renumber to the next OFFLINE number and
  // store the printed number as the permanent reference —
  // never a duplicate, never a silent remap, and never a
  // number taken from the live series. The check runs under
  // the same advisory lock, and the 260 unique index is the
  // structural backstop.
  const printedInvoiceNo = replay?.printedInvoiceNo ?? null;
  const saleSeries: "live" | "offline" = replay
    ? "offline"
    : invoiceSeriesForRuntime();
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1))",
    [`retail-invoice:${tenantId}:${branchId}:${input.counterNo}`],
  );
  const saleRes = await client.query(
    `INSERT INTO retail_sales
       (invoice_no, printed_invoice_no, invoice_series, tenant_id, branch_id, counter_no, cashier_user_id, customer_id,
        status, payment_method, payment_status, amount_received_paisa,
        salesperson_name, salesperson_id, note, additional_note,
        receipt_adjustment_paisa, receipt_adjustment_note,
        receipt_type, receipt_copies, sale_date,
        rate_type, subtotal_paisa, discount_paisa,
        total_paisa, given_paisa, change_paisa,
        scheme_discount_paisa, loyalty_redeem_paisa,
        loyalty_points_redeemed, loyalty_points_earned,
        client_ref, tax_paisa, tax_rate_percent, tax_inclusive, tax_authority,
        payment_bank_id, split_legs, walk_in_name, customer_discount_paisa,
        return_total_paisa, return_offset_paisa,
        coupon_id, coupon_discount_paisa, created_at)
     VALUES ((SELECT CASE WHEN $41::bigint IS NOT NULL AND NOT EXISTS (SELECT 1 FROM retail_sales WHERE tenant_id=$1 AND branch_id=$2 AND counter_no=$3 AND invoice_series=$42 AND invoice_no=$41) THEN $41 ELSE COALESCE(MAX(invoice_no),0)+1 END FROM retail_sales WHERE tenant_id=$1 AND branch_id=$2 AND counter_no=$3 AND invoice_series=$42),$41,$42,$1,$2,$3,$4,$5,'completed',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,COALESCE($43::timestamptz, now()))
     RETURNING *`,
    [
      tenantId,
      branchId,
      input.counterNo,
      cashierUserId,
      input.customerId,
      effectiveMethod,
      storedPaymentStatus,
      totals.given_paisa,
      resolvedSalespersonName,
      input.salespersonId,
      input.note,
      input.additionalNote,
      receiptAdjustmentPaisa,
      input.receiptAdjustmentNote,
      input.receiptType ?? "primary",
      input.receiptCopies ?? 1,
      input.saleDate,
      effectiveRateType,
      totals.subtotal_paisa,
      totals.discount_paisa,
      totals.total_paisa,
      totals.given_paisa,
      totals.change_paisa,
      schemeDiscountPaisa,
      loyaltyRedeemPaisa,
      loyaltyRedeemPoints,
      loyaltyPointsEarned,
      input.clientRef,
      taxPaisa,
      replay || wave3.retail_gst_on_bills_enabled ? taxRatePercent : 0,
      replay || wave3.retail_gst_on_bills_enabled ? taxInclusive : false,
      wave3.retail_tax_authority,
      input.paymentBankId ?? null,
      input.splitLegs ? JSON.stringify(input.splitLegs) : null,
      // (182) The typed walk-in name is a label for a NO-customer
      // bill only — with a customer attached the customer's own
      // name is the identity, so the label is dropped.
      input.customerId ? null : (input.walkInName ?? null),
      // (185) The customer-% portion of discount_paisa.
      customerDiscountPaisa,
      // (189) The returns this bill carried: their total value
      // and the part that offset this bill's money (netted +
      // cash handed back). Both 0 on a plain sale.
      mixedSplit.returnTotalPaisa,
      mixedSplit.returnOffsetPaisa,
      // (190) The redeemed gift coupon and its portion of
      // discount_paisa (null / 0 when no coupon rode the bill).
      couponId,
      couponDiscountPaisa,
      printedInvoiceNo,
      saleSeries,
      // (Owner Dec 30, 2026) Trusted replay only: the bill's
      // original created_at from its snapshot, so the received
      // copy buckets to the punching day on every surface.
      // A live counter sale never passes a replay — always
      // null here, always now().
      replay?.createdAt ?? null,
    ],
  );
  const sale = priceRow(saleRes.rows[0]);

  // Scheme usage record (061): one row per applied scheme, with the
  // paisa it contributed (free-unit value included for buy_x_get_y).
  if (schemeEval) {
    for (const app of schemeEval.applications) {
      await client.query(
        `INSERT INTO retail_sale_schemes
           (tenant_id, sale_id, scheme_id, scheme_name, discount_paisa, free_value_paisa)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          tenantId, sale.id, app.schemeId, app.schemeName,
          app.discountPaisa + app.freeValuePaisa,
          // (Dec 9, migration 214) The free-unit slice on its own,
          // so the slip's YOU HAVE SAVED can add it to the money
          // discount without double-counting.
          app.freeValuePaisa,
        ],
      );
    }
  }

  if (replay && schemeDiscountPaisa > 0) {
    // Scheme usage record from the snapshot line savings (the
    // scheme evaluation did not re-run): one row per scheme
    // name, plus any bundle remainder the lines do not carry.
    const byName = new Map<string, number>();
    replay.lines.forEach((l) => {
      if (l.schemeDiscountPaisa > 0) {
        const name = l.schemeName ?? "Scheme discount";
        byName.set(name, (byName.get(name) ?? 0) + l.schemeDiscountPaisa);
      }
    });
    const lined = [...byName.values()].reduce((a, b) => a + b, 0);
    if (schemeDiscountPaisa > lined) {
      byName.set(
        "Scheme discount",
        (byName.get("Scheme discount") ?? 0) + (schemeDiscountPaisa - lined),
      );
    }
    for (const [name, paisa] of byName) {
      await client.query(
        `INSERT INTO retail_sale_schemes
           (tenant_id, sale_id, scheme_id, scheme_name, discount_paisa, free_value_paisa)
         VALUES ($1,$2,NULL,$3,$4,0)`,
        [tenantId, sale.id, name, paisa],
      );
    }
  }

  // Loyalty ledger (063): redeem first, then earn — both inside this
  // transaction, so a sale and its points are one atomic fact.
  let loyaltyBalanceAfter: number | null = null;
  if (input.customerId && (wave2.retail_loyalty_enabled || replay)) {
    if (loyaltyRedeemPoints > 0) {
      await insertLoyaltyTx(client, {
        tenantId,
        customerId: input.customerId,
        saleId: sale.id as string,
        type: "redeem",
        points: -loyaltyRedeemPoints,
        paisaValue: loyaltyRedeemPaisa,
        createdBy: cashierUserId,
      });
    }
    if (loyaltyPointsEarned > 0) {
      await insertLoyaltyTx(client, {
        tenantId,
        customerId: input.customerId,
        saleId: sale.id as string,
        type: "earn",
        points: loyaltyPointsEarned,
        paisaValue: 0,
        createdBy: cashierUserId,
      });
    }
    if (loyaltyRedeemPoints > 0 || loyaltyPointsEarned > 0) {
      loyaltyBalanceAfter = await fetchLoyaltyBalance(client, input.customerId);
    }
  }

  // Credit (039): the ledger row lands in the SAME transaction as the
  // sale and the FEFO deduction below — a credit sale and its debt are
  // one atomic fact, never one without the other. A PARTIAL payment
  // books only its REMAINDER here; the received part is cash, never
  // debt. The note says which it was, so the ledger reads plainly.
  let creditOutstandingAfterPaisa: number | null = null;
  if (isCreditSale || isPartial || hasSplitCredit) {
    // (189) A mixed bill whose returns covered the whole payable
    // books no new debt — skip the zero ledger row (the return's
    // own reversal row is the only khata movement).
    if (creditLedgerAmountPaisa > 0) {
      await client.query(
        `INSERT INTO credit_transactions
         (tenant_id, customer_id, kind, amount_paisa, sale_id, note,
          created_by, approved_by)
       VALUES ($1, $2, 'credit_sale', $3, $4, $5, $6, $7)`,
        [
          tenantId,
          input.customerId,
          creditLedgerAmountPaisa,
          sale.id,
          hasSplitCredit
            ? `Split payment: received Rs ${(totals.given_paisa / 100).toLocaleString("en-PK")}, balance Rs ${(creditLedgerAmountPaisa / 100).toLocaleString("en-PK")} on credit${creditApprover ? ` — over-limit approved by ${creditApprover.fullName} (${creditApprover.roleName})` : ""}`
            : isPartial
              ? `Partial payment: received Rs ${(totals.given_paisa / 100).toLocaleString("en-PK")}, balance Rs ${(creditLedgerAmountPaisa / 100).toLocaleString("en-PK")} on credit${creditApprover ? ` — over-limit approved by ${creditApprover.fullName} (${creditApprover.roleName})` : ""}`
              : creditApprover
                ? `Over-limit credit approved by ${creditApprover.fullName} (${creditApprover.roleName})`
                : null,
          cashierUserId,
          creditApprover?.userId ?? null,
        ],
      );
    }
    // (189) The carried return's khata reversal lands in this
    // same transaction (written by the orchestrator right after
    // this sale), so the outstanding the receipt prints already
    // reflects it.
    creditOutstandingAfterPaisa =
      outstandingBeforePaisa -
      mixedSplit.creditReversedPaisa +
      creditLedgerAmountPaisa;
  }

  // Allocations are consumed line by line, in bill order, so each
  // line's FEFO record is exact even when lines share a batch pool.
  // (speed slice 4, Dec 18) The writes are batched: ONE multi-row
  // INSERT for retail_sale_items, ONE for retail_sale_batches and
  // ONE aggregated UPDATE for stock_batches, instead of three
  // queries per line/allocation. Item and batch ids are supplied
  // from Node (randomUUID) so each RETURNING row maps back to its
  // exact line/allocation regardless of RETURNING order — the
  // stored rows and the returned items are identical, in bill
  // order. The pool consumption below is the old milli-exact
  // arithmetic, run in JS before any write; the stock deduction
  // is pre-aggregated per batch in milli units, so the single
  // UPDATE subtracts exactly the sum the per-allocation UPDATEs
  // subtracted (qty_on_hand is numeric(14,3)).
  const pools = new Map(
    [...allocationsByProduct].map(([k, v]) => [k, v.map((a) => ({ ...a }))]),
  );
  const itemIds = lines.map(() => randomUUID());
  const batchPlanByLine: { id: string; batch_id: string; qty: number }[][] =
    lines.map(() => []);
  const deductionMilliByBatch = new Map<string, number>();
  for (const [lineIndex, line] of lines.entries()) {
    const pool = line.productId ? (pools.get(line.productId) ?? []) : [];
    let remainingMilli = Math.round(line.baseQty * 1000);
    for (const alloc of pool) {
      if (remainingMilli <= 0) break;
      const availableMilli = Math.round(alloc.qty * 1000);
      if (availableMilli <= 0) continue;
      const takeMilli = Math.min(availableMilli, remainingMilli);
      alloc.qty = (availableMilli - takeMilli) / 1000;
      remainingMilli -= takeMilli;
      batchPlanByLine[lineIndex].push({
        id: randomUUID(),
        batch_id: alloc.batch_id,
        qty: takeMilli / 1000,
      });
      deductionMilliByBatch.set(
        alloc.batch_id,
        (deductionMilliByBatch.get(alloc.batch_id) ?? 0) + takeMilli,
      );
    }
  }
  const itemRowById = new Map<string, Record<string, unknown>>();
  if (lines.length > 0) {
    const itemValues: unknown[] = [];
    const itemTuples = lines.map((line, lineIndex) => {
      const base = itemValues.length;
      itemValues.push(
        itemIds[lineIndex],
        tenantId,
        sale.id,
        line.productId,
        line.unitId,
        line.productName,
        line.unitName,
        line.qty,
        line.factorToBase,
        line.baseQty,
        line.unitPricePaisa,
        line.lineTotalPaisa,
        lineTaxPaisa[lineIndex] ?? 0,
        // (155) Department snapshot at sale time — per-department
        // sales never depend on a product being re-categorised later.
        line.departmentId,
        line.lineDiscountPaisa,
        line.priceOverridePaisa,
        // (176, DoE money train A) Snapshot the discountable flag
        // at sale time — the C5 return allocates the bill pool
        // across discountable lines only, and must use the flag as
        // it was when the discount was computed, not the product's
        // current flag.
        line.notForDiscount,
        // (188, Candela D3/I3) The line's own salesperson, or NULL
        // = bill-level default.
        line.salespersonId,
        // (194, owner Dec 3) The line's scheme/Default-Discount
        // saving (aligned before free lines were appended; free
        // lines store 0).
        lineSchemeDiscountsPaisa[lineIndex] ?? 0,
        // (Dec 9, migration 214) The scheme behind this line's
        // saving — or, on a free line, the scheme that granted it.
        line.freeSchemeName ?? lineSchemeNames[lineIndex] ?? null,
      );
      return `(${Array.from({ length: 20 }, (_, i) => `$${base + i + 1}`).join(",")})`;
    });
    const itemRes = await client.query(
      `INSERT INTO retail_sale_items
         (id, tenant_id, sale_id, product_id, unit_id, product_name, unit_name,
          qty, factor_to_base, base_qty, unit_price_paisa, line_total_paisa,
          tax_paisa, department_id, discount_paisa, price_override_paisa,
          not_for_discount, salesperson_id, scheme_discount_paisa, scheme_name)
       VALUES ${itemTuples.join(",")} RETURNING *`,
      itemValues,
    );
    for (const row of itemRes.rows) {
      const itemRow = priceRow(row) as Record<string, unknown>;
      itemRow.qty = num(itemRow.qty);
      itemRow.base_qty = num(itemRow.base_qty);
      itemRow.factor_to_base = num(itemRow.factor_to_base);
      itemRowById.set(itemRow.id as string, itemRow);
    }
  }
  const batchRowById = new Map<string, Record<string, unknown>>();
  const batchPlan = batchPlanByLine.flatMap((plan, lineIndex) =>
    plan.map((b) => ({ ...b, sale_item_id: itemIds[lineIndex] })),
  );
  if (batchPlan.length > 0) {
    const batchValues: unknown[] = [];
    const batchTuples = batchPlan.map((b) => {
      const base = batchValues.length;
      batchValues.push(b.id, tenantId, b.sale_item_id, b.batch_id, b.qty);
      return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5})`;
    });
    const batchRes = await client.query(
      `INSERT INTO retail_sale_batches (id, tenant_id, sale_item_id, batch_id, qty)
       VALUES ${batchTuples.join(",")} RETURNING *`,
      batchValues,
    );
    for (const row of batchRes.rows) {
      const batchRow = row as Record<string, unknown>;
      batchRow.qty = num(batchRow.qty);
      batchRowById.set(batchRow.id as string, batchRow);
    }
  }
  if (deductionMilliByBatch.size > 0) {
    const deductionValues: unknown[] = [];
    const deductionTuples = [...deductionMilliByBatch].map(
      ([batchId, milli]) => {
        const base = deductionValues.length;
        deductionValues.push(batchId, milli / 1000);
        return `($${base + 1}::uuid,$${base + 2}::numeric)`;
      },
    );
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand - v.qty, updated_at = now()
         FROM (VALUES ${deductionTuples.join(",")}) AS v(id, qty)
        WHERE stock_batches.id = v.id`,
      deductionValues,
    );
  }
  const itemsOut: Record<string, unknown>[] = lines.map((line, lineIndex) => {
    // (188) The line's own salesperson snapshot (name + code) for
    // the receipt; null when the line follows the bill-level SP.
    const lineSp = line.salespersonId ? lineSalespersonById.get(line.salespersonId) : undefined;
    return {
      ...itemRowById.get(itemIds[lineIndex]),
      is_tier_price: line.isTierPrice,
      salesperson_name: lineSp?.name ?? null,
      salesperson_code: lineSp?.code ?? null,
      batches: batchPlanByLine[lineIndex].map((b) => batchRowById.get(b.id)),
    };
  });

  // FBR store-and-forward (067, Wave 3 i2) — BUILT BUT INACTIVE:
  // enqueueRetailFbrInvoice is gated on the hard-off activation
  // constant in lib/retail-fbr.ts and creates no row in this build;
  // the call site is real so activation is a future one-line change.
  // (speed slice 4, Dec 18) While FBR_TRANSMISSION_ACTIVE is
  // false the enqueue is a guaranteed no-op, so its settings read
  // (and the call) are skipped outright — flipping the constant
  // restores both, unchanged.
  if (FBR_TRANSMISSION_ACTIVE) {
  const fbrRowRes = await client.query(
    `SELECT fbr_enabled, fbr_invoice_prefix FROM tenant_settings LIMIT 1`,
  );
  await enqueueRetailFbrInvoice(
    client,
    tenantId,
    {
      id: sale.id as string,
      created_at:
        sale.created_at instanceof Date
          ? sale.created_at.toISOString()
          : String(sale.created_at),
      counter_no: sale.counter_no as number,
      payment_method: sale.payment_method as string,
      subtotal_paisa: totals.subtotal_paisa,
      discount_paisa: totals.discount_paisa,
      tax_paisa: taxPaisa,
      tax_rate_percent: wave3.retail_gst_on_bills_enabled ? taxRatePercent : 0,
      tax_inclusive: wave3.retail_gst_on_bills_enabled ? taxInclusive : false,
      tax_authority: wave3.retail_tax_authority,
      total_paisa: totals.total_paisa,
      items: itemsOut.map((i) => ({
        product_name: i.product_name as string,
        qty: i.qty as number,
        unit_price_paisa: i.unit_price_paisa as number,
        line_total_paisa: i.line_total_paisa as number,
        tax_paisa: (i.tax_paisa as number) ?? 0,
      })),
    },
    {
      fbr_enabled: fbrRowRes.rows[0]?.fbr_enabled === true,
      fbr_invoice_prefix: (fbrRowRes.rows[0]?.fbr_invoice_prefix as string | null) ?? null,
    },
  );
  }

  return {
    sale: {
      ...sale,
      tax_paisa: taxPaisa,
      // The resolved rate, camelCase for API consumers (the row's
      // rate_type carries the same value): a wholesale customer's
      // bill reports "wholesale" even when the request set no rate.
      rateType: effectiveRateType,
      ...(creditOutstandingAfterPaisa !== null
        ? { credit_outstanding_paisa: creditOutstandingAfterPaisa }
        : {}),
      scheme_discount_paisa: schemeDiscountPaisa,
      schemes_applied: replay
        ? replay.lines
            .filter((l) => l.schemeDiscountPaisa > 0)
            .map((l) => ({
              scheme_id: null,
              scheme_name: l.schemeName ?? "Scheme discount",
              discount_paisa: l.schemeDiscountPaisa,
              free_value_paisa: 0,
            }))
        : schemeEval
          ? schemeEval.applications.map((a) => ({
            scheme_id: a.schemeId,
            scheme_name: a.schemeName,
            discount_paisa: a.discountPaisa + a.freeValuePaisa,
            // (Dec 9) Free-unit slice — the immediate slip's
            // YOU HAVE SAVED adds it (reprint reads the column).
            free_value_paisa: a.freeValuePaisa,
          }))
        : [],
      loyalty: {
        redeemed_points: loyaltyRedeemPoints,
        redeem_paisa: loyaltyRedeemPaisa,
        earned_points: loyaltyPointsEarned,
        balance_after: loyaltyBalanceAfter,
      },
      items: itemsOut,
    },
    // (187, Candela completion T4) Present only when the sale
    // oversold in warn/allow mode — the caller audits it.
    ...(negativeStockShortfalls.length > 0
      ? {
          negativeStock: {
            mode: negativeStockMode,
            confirmed: input.negativeStockConfirmed === true,
            shortfalls: negativeStockShortfalls,
          } satisfies NegativeStockRecord,
        }
      : {}),
    // (189, Candela completion T6) Present only on a mixed
    // bill — the orchestrator records the returns against
    // these figures and the counter shapes the receipt from
    // them.
    ...(opts?.mixedReturn ? { mixed: mixedSplit } : {}),
  };
}

/** One sale with its items (the caller's tenant only, via RLS).
 *  (188) Each item carries its own salesperson's name + code (the
 *  SP Code snapshot for the receipt) — null when the line follows
 *  the bill-level salesperson.
 *  (189) A mixed bill also carries the returns it netted
 *  (mixed_returns, linked by retail_sale_returns.new_sale_id),
 *  each with its lines in the ORIGINAL sale's item terms, so a
 *  reprint shows the same negative lines the first print did. */
export async function fetchRetailSale(client: PoolClient, saleId: string) {
  const sale = await client.query("SELECT * FROM retail_sales WHERE id = $1", [
    saleId,
  ]);
  if (sale.rowCount === 0) return null;
  const items = await client.query(
    `SELECT i.*, sp.name AS salesperson_name, sp.code AS salesperson_code
       FROM retail_sale_items i
       LEFT JOIN retail_salespersons sp ON sp.id = i.salesperson_id
      WHERE i.sale_id = $1
      ORDER BY i.created_at, i.id`,
    [saleId],
  );
  const saleRow = priceRow(sale.rows[0]);
  // (189) The returns this bill carried (usually none; one
  // original bill per mixed bill today, but the link is a list
  // so a future multi-bill return needs no shape change).
  const mixedReturns: Record<string, unknown>[] = [];
  if (num(saleRow.return_total_paisa) > 0) {
    // (Dec 3, negative-qty return lines) LEFT JOIN: a bill-less
    // return's items anchor on the product (sale_item_id NULL,
    // the 192 shape) and carry their own name / unit / rate
    // snapshots — the COALESCEs read those when there is no
    // original sale item, so a reprint shows the same negative
    // lines the first print did. Bill-referenced items (T6) read
    // the original line exactly as before.
    const retRes = await client.query(
      `SELECT r.id, r.return_no, r.reason, r.total_paisa,
              r.refund_paisa, r.credit_reversed_paisa,
              r.netted_paisa, r.gross_paisa, r.discount_paisa,
              r.created_at, r.sale_id AS original_sale_id,
              ri.sale_item_id, ri.qty, ri.amount_paisa,
              COALESCE(i.product_name, ri.product_name) AS product_name,
              COALESCE(i.unit_name, ri.unit_label) AS unit_name,
              COALESCE(i.unit_price_paisa, ri.rate_paisa) AS unit_price_paisa,
              -- (owner Dec 6) The original line's stored figures —
              -- the mixed slip derives each return line's DISC.
              -- share from them. NULL on bill-less items.
              i.qty AS orig_qty,
              i.line_total_paisa AS orig_line_total_paisa,
              i.discount_paisa AS orig_discount_paisa,
              i.tax_paisa AS orig_tax_paisa,
              sp.name AS salesperson_name, sp.code AS salesperson_code
         FROM retail_sale_returns r
         JOIN retail_sale_return_items ri ON ri.return_id = r.id
         LEFT JOIN retail_sale_items i ON i.id = ri.sale_item_id
         LEFT JOIN retail_salespersons sp ON sp.id = i.salesperson_id
        WHERE r.new_sale_id = $1
        ORDER BY r.created_at ASC, r.return_no ASC, ri.created_at ASC`,
      [saleId],
    );
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of retRes.rows) {
      const rid = row.id as string;
      let entry = byId.get(rid);
      if (!entry) {
        entry = {
          id: rid,
          return_no: row.return_no,
          reason: row.reason,
          total_paisa: num(row.total_paisa),
          refund_paisa: num(row.refund_paisa),
          credit_reversed_paisa: num(row.credit_reversed_paisa),
          netted_paisa: num(row.netted_paisa),
          gross_paisa: num(row.gross_paisa),
          discount_paisa: num(row.discount_paisa),
          created_at: row.created_at,
          original_sale_id: row.original_sale_id,
          items: [],
        };
        byId.set(rid, entry);
      }
      (entry.items as Record<string, unknown>[]).push({
        sale_item_id: row.sale_item_id,
        qty: num(row.qty),
        amount_paisa: num(row.amount_paisa),
        product_name: row.product_name,
        unit_name: row.unit_name,
        unit_price_paisa: num(row.unit_price_paisa),
        salesperson_name: row.salesperson_name ?? null,
        salesperson_code: row.salesperson_code ?? null,
        // (owner Dec 6) Original line figures for the DISC.
        // derivation on the mixed slip (null = bill-less item).
        orig_qty: row.orig_qty === null ? null : num(row.orig_qty),
        orig_line_total_paisa:
          row.orig_line_total_paisa === null
            ? null
            : num(row.orig_line_total_paisa),
        orig_discount_paisa:
          row.orig_discount_paisa === null
            ? null
            : num(row.orig_discount_paisa),
        orig_tax_paisa:
          row.orig_tax_paisa === null ? null : num(row.orig_tax_paisa),
      });
    }
    mixedReturns.push(...byId.values());
  }
  return {
    ...saleRow,
    rateType: saleRow.rate_type,
    items: items.rows.map((r) => {
      const row = priceRow(r);
      row.qty = num(row.qty);
      row.base_qty = num(row.base_qty);
      row.factor_to_base = num(row.factor_to_base);
      return row;
    }),
    ...(mixedReturns.length > 0 ? { mixed_returns: mixedReturns } : {}),
    // (Dec 2) The schemes this bill actually used — the reprint
    // slip names each scheme's saving (a product's Default
    // Discount prints as its own named row). Same shape the POST
    // response already carries.
    schemes_applied: await fetchSaleSchemesApplied(client, saleId),
  };
}

/** The recorded scheme applications of one sale (retail_sale_
 *  schemes), in the POST response's shape. Free-unit value is
 *  folded into discount_paisa there too (the create path stores
 *  discount + free value in the one column). */
export async function fetchSaleSchemesApplied(
  client: PoolClient,
  saleId: string,
): Promise<{ scheme_id: string | null; scheme_name: string; discount_paisa: number }[]> {
  const res = await client.query(
    `SELECT scheme_id, scheme_name, discount_paisa, free_value_paisa
       FROM retail_sale_schemes WHERE sale_id = $1
      ORDER BY created_at, scheme_name`,
    [saleId],
  );
  return res.rows.map((r) => ({
    scheme_id: (r.scheme_id as string | null) ?? null,
    scheme_name: r.scheme_name as string,
    discount_paisa: num(r.discount_paisa),
    free_value_paisa: num(r.free_value_paisa ?? 0),
  }));
}

/** Batched twin of fetchRetailSale (speed train, owner Dec 6):
 *  the same per-sale shape for many sales in FOUR queries total
 *  (sales, items, carried returns, schemes applied) instead of
 *  3–4 queries PER sale. The sales list route ran the single read
 *  in a loop — a 50-bill page cost ~150–200 queries (0.34s
 *  measured); this keeps the list flat however many bills it
 *  carries. Output order follows `saleIds`; a missing id yields
 *  null in its slot, exactly like the single read. */
export async function fetchRetailSales(
  client: PoolClient,
  saleIds: readonly string[],
) {
  if (saleIds.length === 0) return [];
  const sales = await client.query(
    "SELECT * FROM retail_sales WHERE id = ANY($1)",
    [saleIds],
  );
  const saleById = new Map<string, Record<string, unknown>>();
  for (const row of sales.rows) saleById.set(row.id as string, priceRow(row));
  const items = await client.query(
    `SELECT i.*, sp.name AS salesperson_name, sp.code AS salesperson_code
       FROM retail_sale_items i
       LEFT JOIN retail_salespersons sp ON sp.id = i.salesperson_id
      WHERE i.sale_id = ANY($1)
      ORDER BY i.created_at, i.id`,
    [saleIds],
  );
  const itemsBySale = new Map<string, Record<string, unknown>[]>();
  for (const r of items.rows) {
    const row = priceRow(r);
    row.qty = num(row.qty);
    row.base_qty = num(row.base_qty);
    row.factor_to_base = num(row.factor_to_base);
    const list = itemsBySale.get(row.sale_id as string) ?? [];
    list.push(row);
    itemsBySale.set(row.sale_id as string, list);
  }
  // Carried returns — only for the sales that carry any (the
  // single read skips the query entirely when return_total is 0).
  const withReturns = saleIds.filter((id) => {
    const s = saleById.get(id);
    return s && num(s.return_total_paisa) > 0;
  });
  const returnsBySale = new Map<string, Record<string, unknown>[]>();
  if (withReturns.length > 0) {
    const retRes = await client.query(
      `SELECT r.id, r.return_no, r.reason, r.total_paisa,
              r.refund_paisa, r.credit_reversed_paisa,
              r.netted_paisa, r.gross_paisa, r.discount_paisa,
              r.created_at, r.sale_id AS original_sale_id,
              r.new_sale_id,
              ri.sale_item_id, ri.qty, ri.amount_paisa,
              COALESCE(i.product_name, ri.product_name) AS product_name,
              COALESCE(i.unit_name, ri.unit_label) AS unit_name,
              COALESCE(i.unit_price_paisa, ri.rate_paisa) AS unit_price_paisa,
              i.qty AS orig_qty,
              i.line_total_paisa AS orig_line_total_paisa,
              i.discount_paisa AS orig_discount_paisa,
              i.tax_paisa AS orig_tax_paisa,
              sp.name AS salesperson_name, sp.code AS salesperson_code
         FROM retail_sale_returns r
         JOIN retail_sale_return_items ri ON ri.return_id = r.id
         LEFT JOIN retail_sale_items i ON i.id = ri.sale_item_id
         LEFT JOIN retail_salespersons sp ON sp.id = i.salesperson_id
        WHERE r.new_sale_id = ANY($1)
        ORDER BY r.created_at ASC, r.return_no ASC, ri.created_at ASC`,
      [withReturns],
    );
    const entryByReturnId = new Map<string, Record<string, unknown>>();
    for (const row of retRes.rows) {
      const rid = row.id as string;
      let entry = entryByReturnId.get(rid);
      if (!entry) {
        entry = {
          id: rid,
          return_no: row.return_no,
          reason: row.reason,
          total_paisa: num(row.total_paisa),
          refund_paisa: num(row.refund_paisa),
          credit_reversed_paisa: num(row.credit_reversed_paisa),
          netted_paisa: num(row.netted_paisa),
          gross_paisa: num(row.gross_paisa),
          discount_paisa: num(row.discount_paisa),
          created_at: row.created_at,
          original_sale_id: row.original_sale_id,
          items: [],
        };
        entryByReturnId.set(rid, entry);
        const list = returnsBySale.get(row.new_sale_id as string) ?? [];
        list.push(entry);
        returnsBySale.set(row.new_sale_id as string, list);
      }
      (entry.items as Record<string, unknown>[]).push({
        sale_item_id: row.sale_item_id,
        qty: num(row.qty),
        amount_paisa: num(row.amount_paisa),
        product_name: row.product_name,
        unit_name: row.unit_name,
        unit_price_paisa: num(row.unit_price_paisa),
        salesperson_name: row.salesperson_name ?? null,
        salesperson_code: row.salesperson_code ?? null,
        orig_qty: row.orig_qty === null ? null : num(row.orig_qty),
        orig_line_total_paisa:
          row.orig_line_total_paisa === null
            ? null
            : num(row.orig_line_total_paisa),
        orig_discount_paisa:
          row.orig_discount_paisa === null
            ? null
            : num(row.orig_discount_paisa),
        orig_tax_paisa:
          row.orig_tax_paisa === null ? null : num(row.orig_tax_paisa),
      });
    }
  }
  const schemesRes = await client.query(
    `SELECT sale_id, scheme_id, scheme_name, discount_paisa, free_value_paisa
       FROM retail_sale_schemes WHERE sale_id = ANY($1)
      ORDER BY created_at, scheme_name`,
    [saleIds],
  );
  const schemesBySale = new Map<
    string,
    { scheme_id: string | null; scheme_name: string; discount_paisa: number; free_value_paisa: number }[]
  >();
  for (const r of schemesRes.rows) {
    const list = schemesBySale.get(r.sale_id as string) ?? [];
    list.push({
      scheme_id: (r.scheme_id as string | null) ?? null,
      scheme_name: r.scheme_name as string,
      discount_paisa: num(r.discount_paisa),
      free_value_paisa: num(r.free_value_paisa ?? 0),
    });
    schemesBySale.set(r.sale_id as string, list);
  }
  return saleIds.map((saleId) => {
    const saleRow = saleById.get(saleId);
    if (!saleRow) return null;
    const mixedReturns = returnsBySale.get(saleId) ?? [];
    return {
      ...saleRow,
      rateType: saleRow.rate_type,
      items: itemsBySale.get(saleId) ?? [],
      ...(mixedReturns.length > 0 ? { mixed_returns: mixedReturns } : {}),
      schemes_applied: schemesBySale.get(saleId) ?? [],
    };
  });
}

/**
 * Per-bill summary rows for the Sales page (Xona full-parity, Nov
 * 2026) — one SQL round trip for the range: the sale, the customer
 * name, the item count / base units, and the profit ESTIMATE.
 * Profit is total_paisa − Σ round(base_qty × CURRENT product
 * cost) — the dashboard's grossProfitEstimatePaisa formula
 * (lib/retail-dashboard.ts), evaluated here in SQL with the same
 * per-line rounding (soldItemCostPaisa); a voided bill reports 0
 * profit and counts in no page total. The full-detail fetch above
 * is untouched — the counter's Recent Bills still use it.
 */
export interface RetailSaleSummary {
  id: string;
  created_at: string;
  sale_date: string;
  customer_id: string | null;
  customer_name: string | null;
  status: string;
  payment_method: string;
  /** (Dec 3, split clarity) Per-tender legs of a split bill —
   *  sale lists show the breakdown next to "Split". */
  split_legs: SplitLeg[] | null;
  payment_status: string | null;
  amount_received_paisa: number | null;
  rate_type: string;
  salesperson_name: string | null;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  /** (173, Candela C5) What line returns took back from this bill
   *  (0 when nothing was returned) — the sales page's marker. */
  returned_paisa: number;
  item_count: number;
  units: number;
  profit_paisa: number;
  /** (Bill Search, Nov 2026) The counter the bill was punched at —
   *  the Searching-and-Printing screen's POS identity. */
  counter_no: number;
  /** (Bill Search, Nov 2026) Who punched the bill (users.full_name). */
  cashier_name: string | null;
  /** (Bill Search, Nov 2026) The branch the bill belongs to. */
  branch_name: string | null;
  /** (Owner Dec 24, 2026) Bill origin — "live" | "offline"
   *  (invoice_series, migration 260): bill lists tag every row
   *  Live/Offline so the two records never look mixed. */
  invoice_series: string;
  /** (Dec 30, 2026 — owner: Searching and Printing par bills
   *  hex jaisay code se dikh rahe thay, slip wala number nahi)
   *  The sequential invoice number(s) for this bill: the live
   *  invoice_no and the number actually printed on the
   *  customer's slip (printed_invoice_no, 249). Bill lists show
   *  the slip number via saleSlipRef — the summary query never
   *  selected these, so every list fell back to the UUID hex
   *  reference and a cashier holding a slip could not find the
   *  bill by its printed number. */
  invoice_no: number | null;
  printed_invoice_no: number | null;
}

/**
 * (Bill Search, Nov 2026) Clean a typed transaction ID down to the
 * characters a bill reference can contain (hex digits — the ref is
 * the first 8 chars of the dash-stripped UUID, billRefForSale).
 * Anything else (spaces, dashes, punctuation a cashier pastes in)
 * is dropped so the prefix match below can never be widened by
 * LIKE wildcards in the input.
 */
export function sanitizeBillRefInput(raw: string): string {
  return raw.replace(/[^0-9a-zA-Z]/g, "");
}

/**
 * (Bill Search, Nov 2026) The WHERE clauses for the Searching-and-
 * Printing filters, shared by the summary query below and the
 * plain list query in the sales route so the two can never drift.
 * `push` appends a value to the caller's parameter list and
 * returns its placeholder ("$3"); `saleRef` is how the query
 * names retail_sales ("s" in the summary query, "retail_sales"
 * in the plain list query).
 *
 * - txn: a transaction ID as the cashier types it — matches the
 *   bill reference (dash-stripped UUID prefix, case-insensitive)
 *   and, when the input is a whole number, the counter number
 *   too (the Tr. Search lookup the counter already does).
 * - itemId: bills containing an item whose product SKU or
 *   barcode contains the text.
 * - itemName: bills containing an item whose snapshot product
 *   name contains the text.
 * Contains-matching uses POSITION(LOWER(..) IN LOWER(..)) so
 * LIKE wildcards in user input stay literal.
 */
export function saleSearchClauses(
  push: (value: unknown) => string,
  saleRef: string,
  args: {
    txn?: string | null;
    itemId?: string | null;
    itemName?: string | null;
  },
): string[] {
  const clauses: string[] = [];
  const txn = sanitizeBillRefInput(args.txn ?? "");
  if (txn) {
    const asCounter = /^\d+$/.test(txn) ? Number(txn) : null;
    if (asCounter !== null && Number.isInteger(asCounter) && asCounter >= 1) {
      const counterPh = push(asCounter);
      // (249) A typed number is the invoice number on the
      // customer's slip: match the counter number, the live
      // invoice_no AND the printed offline reference, so a
      // renumbered bill is still found by the number the
      // customer is holding. EXACT matches only — a number is
      // NEVER matched against the internal UUID prefix: bills
      // whose UUID happens to start with the typed digits
      // (e.g. "35" also surfacing bills 101 and 165) are not
      // the bill the cashier is looking for (owner, Jan 2 2027).
      clauses.push(
        `(${saleRef}.counter_no = ${counterPh} OR ${saleRef}.invoice_no = ${counterPh} OR ${saleRef}.printed_invoice_no = ${counterPh})`,
      );
    } else {
      // An alphanumeric input is a transaction reference (the
      // short ref printed on the slip): prefix-match it against
      // the internal bill id, as before.
      const refPh = push(txn);
      clauses.push(
        `replace(${saleRef}.id::text, '-', '') ILIKE ${refPh} || '%'`,
      );
    }
  }
  const itemId = (args.itemId ?? "").trim();
  if (itemId) {
    const ph = push(itemId);
    clauses.push(
      `EXISTS (SELECT 1 FROM retail_sale_items i2
                LEFT JOIN products p2 ON p2.id = i2.product_id
               WHERE i2.sale_id = ${saleRef}.id
                 AND (POSITION(LOWER(${ph}) IN LOWER(COALESCE(p2.sku, i2.product_sku, ''))) > 0
                      OR POSITION(LOWER(${ph}) IN LOWER(COALESCE(p2.barcode, ''))) > 0))`,
    );
  }
  const itemName = (args.itemName ?? "").trim();
  if (itemName) {
    const ph = push(itemName);
    clauses.push(
      `EXISTS (SELECT 1 FROM retail_sale_items i2
               WHERE i2.sale_id = ${saleRef}.id
                 AND POSITION(LOWER(${ph}) IN LOWER(i2.product_name)) > 0)`,
    );
  }
  return clauses;
}

/**
 * (Bill Search, Nov 2026) One bill's profit estimate — the SAME
 * formula the summary rows carry (total − Σ round(base_qty ×
 * CURRENT product cost), void → 0), for the detail read. The
 * caller gates it: only owner/supervisor sessions ever receive
 * the number (the counter margin gate, C5).
 */
export async function fetchRetailSaleProfitPaisa(
  client: PoolClient,
  sale: { id: string; status: string; total_paisa: number },
): Promise<number> {
  if (sale.status === "void") return 0;
  const res = await client.query(
    `SELECT COALESCE(sum(ROUND(i.base_qty * COALESCE(i.cost_paisa, p.cost_paisa, 0))), 0) AS cost_paisa
       FROM retail_sale_items i
       LEFT JOIN products p ON p.id = i.product_id
      WHERE i.sale_id = $1`,
    [sale.id],
  );
  return sale.total_paisa - num(res.rows[0]?.cost_paisa);
}

export async function fetchRetailSaleSummaries(
  client: PoolClient,
  args: {
    from: string | null;
    to: string | null;
    date: string | null;
    counterNo: number | null;
    limit: number;
    /** (Bill Search, Nov 2026) Transaction-ID / item filters +
     *  paging for the Searching-and-Printing screen. All
     *  optional — existing callers are unchanged. */
    txn?: string | null;
    itemId?: string | null;
    itemName?: string | null;
    offset?: number;
    /** (Dec 8, 2026 — branch-wise stock) When set, only this
     *  branch's bills. Null = all branches, exactly as before. */
    branchId?: string | null;
  },
): Promise<RetailSaleSummary[]> {
  const values: unknown[] = [];
  const push = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  const where: string[] = [];
  if (args.from) {
    where.push(`${shiftDateSql("s.created_at")} >= ${push(args.from)}::date`);
  }
  if (args.to) {
    where.push(`${shiftDateSql("s.created_at")} <= ${push(args.to)}::date`);
  }
  if (args.date) {
    where.push(`${shiftDateSql("s.created_at")} = ${push(args.date)}::date`);
  }
  if (args.counterNo !== null) {
    where.push(`s.counter_no = ${push(args.counterNo)}`);
  }
  if (args.branchId) {
    where.push(`s.branch_id = ${push(args.branchId)}`);
  }
  where.push(...saleSearchClauses(push, "s", args));
  const limitPh = push(args.limit);
  const offsetPh = push(Math.max(0, Math.trunc(args.offset ?? 0)));
  const res = await client.query(
    `SELECT s.id, s.created_at::text AS created_at,
            ${shiftDateSql("s.created_at")}::text AS sale_date,
            s.customer_id, COALESCE(c.name, s.walk_in_name) AS customer_name, s.status,
            s.payment_method, s.split_legs, s.payment_status, s.amount_received_paisa,
            s.rate_type, s.salesperson_name,
            s.subtotal_paisa, s.discount_paisa, s.total_paisa,
            s.returned_paisa, s.counter_no, s.invoice_series,
            s.invoice_no, s.printed_invoice_no,
            u.full_name AS cashier_name, b.name AS branch_name,
            (SELECT count(*)::int FROM retail_sale_items i WHERE i.sale_id = s.id) AS item_count,
            (SELECT COALESCE(sum(i.base_qty), 0) FROM retail_sale_items i WHERE i.sale_id = s.id) AS units,
            (SELECT COALESCE(sum(ROUND(i.base_qty * COALESCE(i.cost_paisa, p.cost_paisa, 0))), 0)
               FROM retail_sale_items i
               LEFT JOIN products p ON p.id = i.product_id
              WHERE i.sale_id = s.id) AS cost_paisa
       FROM retail_sales s
       LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN users u ON u.id = s.cashier_user_id
       LEFT JOIN branches b ON b.id = s.branch_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY s.created_at DESC LIMIT ${limitPh} OFFSET ${offsetPh}`,
    values,
  );
  return res.rows.map((r) => {
    const total = num(r.total_paisa);
    const cost = num(r.cost_paisa);
    return {
      id: r.id as string,
      created_at: r.created_at as string,
      sale_date: r.sale_date as string,
      customer_id: (r.customer_id as string | null) ?? null,
      customer_name: (r.customer_name as string | null) ?? null,
      status: r.status as string,
      payment_method: r.payment_method as string,
      split_legs: (() => {
        const legs = splitLegsFromStored(r.split_legs);
        return legs.length > 0 ? legs : null;
      })(),
      payment_status: (r.payment_status as string | null) ?? null,
      amount_received_paisa:
        r.amount_received_paisa === null || r.amount_received_paisa === undefined
          ? null
          : num(r.amount_received_paisa),
      rate_type: r.rate_type as string,
      salesperson_name: (r.salesperson_name as string | null) ?? null,
      subtotal_paisa: num(r.subtotal_paisa),
      discount_paisa: num(r.discount_paisa),
      total_paisa: total,
      returned_paisa: num(r.returned_paisa),
      item_count: num(r.item_count),
      units: num(r.units),
      profit_paisa: r.status === "void" ? 0 : total - cost,
      counter_no: num(r.counter_no),
      cashier_name: (r.cashier_name as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      invoice_series: (r.invoice_series as string | null) ?? "live",
      invoice_no:
        r.invoice_no === null || r.invoice_no === undefined
          ? null
          : num(r.invoice_no),
      printed_invoice_no:
        r.printed_invoice_no === null || r.printed_invoice_no === undefined
          ? null
          : num(r.printed_invoice_no),
    };
  });
}
