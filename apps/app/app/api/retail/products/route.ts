import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchBatchWhereClause,
  resolveBranchStockScope,
} from "@/lib/branch-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseProductBody } from "@/lib/retail-product-payload";
import {
  fetchProductDetail,
  fetchProductDetails,
  findProductConflict,
  insertUnits,
  retailPgErrorResponse,
} from "@/lib/retail-product-store";
import {
  fetchProductDefaultDiscountSchemes,
  syncProductDefaultDiscount,
} from "@/lib/retail-schemes-store";
import { defaultDiscountValueOf } from "@/lib/retail-schemes";
import { retailProductSearchPatterns } from "@/lib/retail-product-search";

// Retail catalog API (036, Retail POS C1 step 2) — data foundation
// only; the catalog screens are a later step. Every route is behind
// requireFeature("retail_catalog"), whose check runs the business-
// type gate FIRST (035, lib/features.ts): a restaurant tenant gets a
// 403 here even if a tenant_features row claims the module is on.

const READ_ROLES = ["owner", "supervisor", "cashier", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

// GET /api/retail/products?q=&limit=&offset=&department_id=&supplier_id=&category=
// — the tenant's products with their units.
// (speed round 3, owner Dec 8 "Hr ak ak tab foran khulni chaye")
// The whole-catalog edit screens (Prices, Branch Prices, Labels,
// Receive, Opening, Assembly, Purchase Counter, Customer Prices)
// page/search server-side through this same route; the extra
// params they need, all additive:
//   ids=<uuid,uuid…>     only these products (cap 500)
//   codes=<code,code…>   exact SKU/barcode/alt-barcode/unit-barcode
//                        match, case-insensitive (cap 1000)
//   product_type=<type>  exact product_type (Assembly picker)
//   active=1             active products only
//   include_inactive=1   search also returns deleted/inactive
//                        products (default: a q/codes SEARCH
//                        excludes inactive — audit Dec 15, a
//                        deleted product still appeared in
//                        search; the plain catalog list still
//                        shows inactive rows for reactivation)
//   bins=1 (light only)  bin_codes per product, branch-scoped
//                        exactly like GET /api/retail/stock with no
//                        branch param (staff: own branch; owner: all)
//   totals=0             skip the catalog-totals scans (the paged
//                        screens never read them)
// q matches name, SKU and barcode (case-insensitive substring),
// plus brand, category, supplier name and the grouping names
// (line item / subcategory / product group) — the same nine
// fields the Products screen's search haystacks matched when
// the list was client-side.
// category= filters server-side (owner Dec 8, 2026): absent =
// all categories; "" = uncategorised (NULL or blank category);
// a name = exact match on the trimmed name — the same rule as
// lib matchesCategory, so API, screen and export agree.
// (speed-46810, owner Dec 8) Paged mode: limit/offset slice the
// list and the response carries total (filtered) + the true
// catalog totals (activeCount, unitCount, categoryCount,
// categories) the header cards and the form's category
// suggestions read. Without limit the full list loads exactly
// as before (Branch Prices, Customer Prices, Prices, the import
// screen) — those callers are unchanged.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const sp = new URL(req.url).searchParams;
  const query = (sp.get("q") ?? "").trim();
  const limitRaw = sp.get("limit");
  const offsetRaw = sp.get("offset");
  const departmentId = sp.get("department_id");
  const supplierId = sp.get("supplier_id");
  const category = sp.get("category");
  if (category !== null && category.length > 120) {
    return badRequest("category must be at most 120 characters");
  }
  let limit: number | undefined;
  if (limitRaw !== null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return badRequest("limit must be a whole number between 1 and 500");
    }
  }
  let offset = 0;
  if (offsetRaw !== null) {
    offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return badRequest("offset must be a whole number >= 0");
    }
  }
  if (departmentId !== null && departmentId !== "general" && !isUuid(departmentId)) {
    return badRequest("department_id must be a valid id or 'general'");
  }
  if (supplierId !== null && supplierId !== "none" && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id or 'none'");
  }
  // (speed round 3) ids/codes/product_type/active/bins/totals —
  // see the header note. Validated before any query runs.
  const idsParam = sp.get("ids");
  let idsFilter: string[] | null = null;
  if (idsParam !== null) {
    idsFilter = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (idsFilter.length === 0 || idsFilter.length > 500 || !idsFilter.every(isUuid)) {
      return badRequest("ids must be 1-500 product ids");
    }
  }
  const codesParam = sp.get("codes");
  let codesFilter: string[] | null = null;
  if (codesParam !== null) {
    codesFilter = codesParam
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (codesFilter.length === 0 || codesFilter.length > 1000) {
      return badRequest("codes must be 1-1000 codes");
    }
  }
  const productType = sp.get("product_type");
  if (productType !== null && (productType.length === 0 || productType.length > 40)) {
    return badRequest("product_type must be 1-40 characters");
  }
  const includeInactive = sp.get("include_inactive") === "1";
  const activeOnly =
    sp.get("active") === "1" ||
    (!includeInactive && (query !== "" || codesParam !== null));
  const withBins = sp.get("bins") === "1";
  const skipTotals = sp.get("totals") === "0";

  const { products, total, activeCount, unitCount, categoryCount, categories } =
    await withTenant(session.tenantId, async (client) => {
      const values: unknown[] = [];
      const conds: string[] = [];
      if (query) {
        // Owner Dec 23: a digits-only query is a barcode/code
        // exact-or-prefix search only ("112" must not surface a
        // barcode containing 112 in the middle). Text keeps the
        // name/brand/category substring search; codes are prefix.
        const patterns = retailProductSearchPatterns(query);
        let containsParam: string | null = null;
        if (!patterns.numeric) {
          values.push(patterns.contains);
          containsParam = `$${values.length}`;
        }
        values.push(patterns.codePrefix);
        const prefixParam = `$${values.length}`;
        // codeExact is only USED by the numeric branch below, so
        // it is only pushed there. Pushing it for a text search
        // left an unused $3 in the values array and Postgres
        // rejected every such query (08P01: "bind message
        // supplies 3 parameters, but prepared statement requires
        // 2") — every name search on this endpoint 500'd
        // (owner Dec 23, 2026, Add Purchase picker).
        let exactParam = "";
        if (patterns.numeric) {
          values.push(patterns.codeExact);
          exactParam = `$${values.length}`;
        }
        // Multi-word NAME queries ("sultan ghee") also match
        // word-by-word: every word somewhere in name/brand/
        // category, any order — name search is never exact, so
        // the words need not sit side by side in the name.
        // Digits-only queries never reach this (nameWords is
        // empty there), so the exact-barcode rule is untouched.
        let nameWordsSql = "";
        if (patterns.nameWords.length > 0) {
          const groups = patterns.nameWords.map((w) => {
            values.push(w);
            const wp = `$${values.length}`;
            return `(name ILIKE ${wp} ESCAPE '\\' OR brand ILIKE ${wp} ESCAPE '\\' OR category ILIKE ${wp} ESCAPE '\\')`;
          });
          nameWordsSql = ` OR (${groups.join(" AND ")})`;
        }
        // (speed round 2) IN-subqueries, not per-row EXISTS: the
        // planner hashes the (small) matched id sets once instead
        // of probing tables for every one of 46,817 products.
        conds.push(
          patterns.numeric
            ? `((sku = ${exactParam} OR barcode = ${exactParam}` +
                ` OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = ${exactParam})` +
                ` OR id IN (SELECT product_id FROM product_units WHERE barcode = ${exactParam}))` +
                ` OR ((sku ILIKE ${prefixParam} ESCAPE '\\' OR barcode ILIKE ${prefixParam} ESCAPE '\\'` +
                ` OR id IN (SELECT product_id FROM product_barcodes WHERE barcode ILIKE ${prefixParam} ESCAPE '\\')` +
                ` OR id IN (SELECT product_id FROM product_units WHERE barcode ILIKE ${prefixParam} ESCAPE '\\'))` +
                ` AND NOT EXISTS (SELECT 1 FROM products e WHERE e.sku = ${exactParam} OR e.barcode = ${exactParam}` +
                ` OR e.id IN (SELECT product_id FROM product_barcodes WHERE barcode = ${exactParam})` +
                ` OR e.id IN (SELECT product_id FROM product_units WHERE barcode = ${exactParam}))))`
            : `(name ILIKE ${containsParam} ESCAPE '\\' OR sku ILIKE ${prefixParam} ESCAPE '\\' OR barcode ILIKE ${prefixParam} ESCAPE '\\' OR brand ILIKE ${containsParam} ESCAPE '\\' OR category ILIKE ${containsParam} ESCAPE '\\'` +
                // Alternate + nested pack-unit barcodes/names are
                // searchable everywhere product search runs.
                ` OR id IN (SELECT product_id FROM product_barcodes WHERE barcode ILIKE ${prefixParam} ESCAPE '\\')` +
                ` OR id IN (SELECT product_id FROM product_units WHERE barcode ILIKE ${prefixParam} ESCAPE '\\' OR unit_name ILIKE ${containsParam} ESCAPE '\\')` +
                ` OR supplier_id IN (SELECT id FROM suppliers WHERE name ILIKE ${containsParam} ESCAPE '\\')` +
                ` OR line_item_id IN (SELECT id FROM retail_line_items WHERE name ILIKE ${containsParam} ESCAPE '\\')` +
                ` OR subcategory_id IN (SELECT id FROM retail_subcategories WHERE name ILIKE ${containsParam} ESCAPE '\\')` +
                ` OR product_group_id IN (SELECT id FROM retail_product_groups WHERE name ILIKE ${containsParam} ESCAPE '\\')${nameWordsSql})`,
        );
      }
      if (departmentId !== null) {
        if (departmentId === "general") conds.push(`department_id IS NULL`);
        else {
          values.push(departmentId);
          conds.push(`department_id = $${values.length}`);
        }
      }
      if (supplierId !== null) {
        if (supplierId === "none") conds.push(`supplier_id IS NULL`);
        else {
          values.push(supplierId);
          conds.push(`supplier_id = $${values.length}`);
        }
      }
      if (category !== null) {
        values.push(category.trim());
        conds.push(`COALESCE(NULLIF(TRIM(category), ''), '') = $${values.length}`);
      }
      if (idsFilter !== null) {
        values.push(idsFilter);
        conds.push(`id = ANY($${values.length})`);
      }
      if (codesFilter !== null) {
        values.push(codesFilter);
        const p = `$${values.length}`;
        conds.push(
          `(lower(sku) = ANY(${p}) OR lower(barcode) = ANY(${p})` +
            ` OR id IN (SELECT product_id FROM product_barcodes WHERE lower(barcode) = ANY(${p}))` +
            ` OR id IN (SELECT product_id FROM product_units WHERE lower(barcode) = ANY(${p})))`,
        );
      }
      if (productType !== null) {
        values.push(productType);
        conds.push(`product_type = $${values.length}`);
      }
      if (activeOnly) conds.push(`is_active = true`);
      const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
      const totalRes = await client.query(
        `SELECT COUNT(*)::int AS n FROM products ${where}`,
        values,
      );
      const light = sp.get("light") === "1";
      const idsRes = light
        ? { rows: [] as { id: string }[] }
        : await client.query(
            `SELECT id FROM products ${where} ORDER BY name` +
              (limit !== undefined
                ? ` LIMIT $${values.length + 1} OFFSET $${values.length + 2}`
                : ""),
            limit !== undefined ? [...values, limit, offset] : values,
          );
      // (speed round 2) light=1: the dropdown/table pages that
      // load the whole catalog (Prices, Branch Prices, Labels,
      // Receive, Schemes...) get only the fields they render, in
      // one query + units/alt-barcodes/default-discount batches —
      // not the full 47-column detail shape per product.
      let products: unknown[];
      if (light) {
        // Direct ordered select (no ids round-trip + ANY(46,817)).
        const rowsRes = await client.query(
          `SELECT id, sku, barcode, name, brand, category, department_id,
                  supplier_id, base_unit, cost_paisa, retail_price_paisa,
                  wholesale_price_paisa, is_active, is_sellable,
                  low_stock_alert, not_for_discount, no_barcode_print,
                  product_type, purchase_tax_percent, purchase_tax_basis,
                  additional_attribute
             FROM products ${where} ORDER BY name` +
            (limit !== undefined
              ? ` LIMIT $${values.length + 1} OFFSET $${values.length + 2}`
              : ""),
          limit !== undefined ? [...values, limit, offset] : values,
        );
        const ids = rowsRes.rows.map((r) => r.id as string);
        const wholeCatalog = conds.length === 0 && limit === undefined;
        const unitsRes = await client.query(
          `SELECT id, product_id, unit_name, factor_to_base, barcode,
                  retail_price_paisa, wholesale_price_paisa
             FROM product_units ${wholeCatalog ? "" : "WHERE product_id = ANY($1)"}
            ORDER BY factor_to_base, unit_name`,
          wholeCatalog ? [] : [ids],
        );
        const altRes = await client.query(
          `SELECT id, product_id, barcode, label FROM product_barcodes
            ${wholeCatalog ? "" : "WHERE product_id = ANY($1)"} ORDER BY created_at`,
          wholeCatalog ? [] : [ids],
        );
        const ddSchemes = await fetchProductDefaultDiscountSchemes(
          client,
          wholeCatalog ? null : ids,
        );
        // (speed round 3) bins=1: the distinct bin codes each
        // product's batches sit in (Barcode Labels prints them).
        // Branch-scoped exactly like GET /api/retail/stock with no
        // branch param — staff see their own branch's bins, the
        // owner sees all — so the label never shows another
        // branch's shelf to bound staff.
        const binsBy = new Map<string, string[]>();
        if (withBins && ids.length > 0) {
          const meta = await fetchReportScopeMeta(
            client,
            session.tenantId,
            session.userId,
          );
          const role = await sessionRole(session);
          const scoped = resolveReportScope({
            role,
            businessType: meta.businessType,
            userBranchId: meta.userBranchId,
            mainBranchId: meta.mainBranchId,
            userId: session.userId,
            requestedBranchId: null,
            requestedAll: false,
          });
          const branchId =
            "error" in scoped
              ? null
              : effectiveListBranchId({
                  businessType: meta.businessType,
                  scope: scoped.scope,
                });
          const stockScope = await resolveBranchStockScope(
            client,
            session.tenantId,
            branchId,
          );
          const clause = branchBatchWhereClause(stockScope, 2);
          const binsRes = await client.query(
            `SELECT product_id, bin_code FROM stock_batches
              WHERE product_id = ANY($1) AND bin_code IS NOT NULL AND btrim(bin_code) <> ''${clause.sql}
              GROUP BY product_id, bin_code ORDER BY product_id, bin_code`,
            [ids, ...clause.params],
          );
          for (const r of binsRes.rows) {
            const list = binsBy.get(r.product_id as string) ?? [];
            list.push(r.bin_code as string);
            binsBy.set(r.product_id as string, list);
          }
        }
        const unitsBy = new Map<string, Record<string, unknown>[]>();
        for (const u of unitsRes.rows) {
          const list = unitsBy.get(u.product_id as string) ?? [];
          list.push(u);
          unitsBy.set(u.product_id as string, list);
        }
        const altBy = new Map<string, { id: string; barcode: string; label: string | null }[]>();
        for (const r of altRes.rows) {
          const list = altBy.get(r.product_id as string) ?? [];
          list.push({ id: r.id as string, barcode: r.barcode as string, label: (r.label as string | null) ?? null });
          altBy.set(r.product_id as string, list);
        }
        const byId = new Map(rowsRes.rows.map((r) => [r.id as string, r]));
        products = ids.map((id) => {
          const row = byId.get(id);
          if (!row) return null;
          const ddScheme = ddSchemes.get(id) ?? null;
          const ddValue = ddScheme && ddScheme.is_active ? defaultDiscountValueOf(ddScheme) : null;
          return {
            ...row,
            cost_paisa: Number(row.cost_paisa),
            retail_price_paisa: Number(row.retail_price_paisa),
            wholesale_price_paisa:
              row.wholesale_price_paisa === null
                ? null
                : Number(row.wholesale_price_paisa),
            units: (unitsBy.get(id) ?? []).map((u) => ({
              ...u,
              retail_price_paisa: Number(u.retail_price_paisa),
              wholesale_price_paisa:
                u.wholesale_price_paisa === null
                  ? null
                  : Number(u.wholesale_price_paisa),
            })),
            alt_barcodes: altBy.get(id) ?? [],
            ...(withBins ? { bin_codes: binsBy.get(id) ?? [] } : {}),
            default_discount:
              ddValue === null
                ? null
                : ddValue.type === "flat_off"
                  ? { type: "flat_off" as const, amount_paisa: ddValue.amountPaisa }
                  : { type: "percent_off" as const, percent: ddValue.percent },
          };
        });
      } else {
        // (speed train, owner Dec 6) One batched read for the whole
        // list — the old per-row fetchProductDetail loop cost ~4
        // queries per product. Same shape, same order, same figures.
        products = await fetchProductDetails(
          client,
          idsRes.rows.map((r) => r.id as string),
        );
      }
      // True catalog totals (unfiltered) for the header cards and
      // the form's category suggestions. (speed round 2) One scan
      // for counts + category list instead of three. (speed round
      // 3) totals=0 skips both scans — the paged edit screens
      // never read them, and at 46,817 products the scans are
      // most of a page fetch's remaining cost.
      if (skipTotals) {
        return {
          products,
          total: totalRes.rows[0].n as number,
          activeCount: 0,
          unitCount: 0,
          categoryCount: 0,
          categories: [] as string[],
        };
      }
      const totals = await client.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE is_active)::int AS active,
                COUNT(DISTINCT category)::int AS cats,
                ARRAY(SELECT DISTINCT category FROM products
                       WHERE category IS NOT NULL AND btrim(category) <> ''
                       ORDER BY category) AS categories
           FROM products`,
      );
      const units = await client.query(
        `SELECT COUNT(*)::int AS n FROM product_units`,
      );
      return {
        products,
        total: totalRes.rows[0].n as number,
        activeCount: totals.rows[0].active as number,
        unitCount: units.rows[0].n as number,
        categoryCount: totals.rows[0].cats as number,
        categories: (totals.rows[0].categories as string[] | null) ?? [],
      };
    });
  return NextResponse.json({ products, total, activeCount, unitCount, categoryCount, categories });
}

// POST /api/retail/products — create a product, optionally with its
// units in the same payload. SKU and barcode are unique per tenant;
// a clash is a 409, never a silent overwrite.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseProductBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  type Outcome =
    | { conflict: { field: "sku" | "barcode"; value: string } }
    | { product: Awaited<ReturnType<typeof fetchProductDetail>> };
  try {
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const conflict = await findProductConflict(client, parsed, null);
      if (conflict) return { conflict };
      const res = await client.query(
        `INSERT INTO products
           (tenant_id, sku, barcode, name, brand, category, department_id, is_sellable, shelf_life_days, cost_paisa,
            retail_price_paisa, wholesale_price_paisa, base_unit, photo_url, is_active, low_stock_alert,
            line_item_id, subcategory_id, product_group_id, supplier_id, tax_code,
            purchase_tax_percent, purchase_tax_basis, sales_tax_mode, sales_tax_percent, sales_tax_value_paisa,
            optimal_stock, maximum_stock, technical_detail, internal_comments, price_effective_date, product_type,
            age_group, packaging_type, cal_season, product_gender, quality, life_type, acquire_type, purchase_type, additional_attribute,
            not_for_discount, allow_price_change, allow_below_cost_sale, no_barcode_print, floating_price, user_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
                 $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,
                 $33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47) RETURNING id`,
        [
          session.tenantId,
          parsed.sku,
          parsed.barcode,
          parsed.name,
          parsed.brand,
          parsed.category,
          parsed.department_id,
          parsed.is_sellable,
          parsed.shelf_life_days,
          parsed.cost_paisa,
          parsed.retail_price_paisa,
          parsed.wholesale_price_paisa,
          parsed.base_unit,
          parsed.photo_url,
          parsed.is_active,
          parsed.low_stock_alert ?? null,
          parsed.line_item_id,
          parsed.subcategory_id,
          parsed.product_group_id,
          parsed.supplier_id,
          parsed.tax_code,
          parsed.purchase_tax_percent,
          parsed.purchase_tax_basis,
          parsed.sales_tax_mode,
          parsed.sales_tax_percent,
          parsed.sales_tax_value_paisa,
          parsed.optimal_stock,
          parsed.maximum_stock,
          parsed.technical_detail,
          parsed.internal_comments,
          parsed.price_effective_date,
          parsed.product_type,
          parsed.age_group,
          parsed.packaging_type,
          parsed.cal_season,
          parsed.product_gender,
          parsed.quality,
          parsed.life_type,
          parsed.acquire_type,
          parsed.purchase_type,
          parsed.additional_attribute,
          parsed.not_for_discount,
          parsed.allow_price_change,
          parsed.allow_below_cost_sale,
          parsed.no_barcode_print,
          parsed.floating_price,
          parsed.user_price,
        ],
      );
      const productId = res.rows[0].id as string;
      if (parsed.units) {
        await insertUnits(client, session.tenantId, productId, parsed.units);
      }
      // (Dec 2) Default Discount: the product and its discount
      // scheme land in this one transaction. Absent = no scheme
      // touched (a fresh product has none anyway).
      const ddSync =
        parsed.default_discount !== undefined
          ? await syncProductDefaultDiscount(
              client,
              session.tenantId,
              productId,
              parsed.name,
              parsed.default_discount === null
                ? null
                : parsed.default_discount.type === "flat_off"
                  ? { type: "flat_off", amountPaisa: parsed.default_discount.amount_paisa }
                  : { type: "percent_off", percent: parsed.default_discount.percent },
            )
          : null;
      await audit(client, session, "retail.product.create", "product", productId, {
        sku: parsed.sku,
        name: parsed.name,
        retail_price_paisa: parsed.retail_price_paisa,
        // (Price change history, owner Dec 8, 2026) The initial price —
        // the history view shows it as old "—" → new price.
        after: {
          retail_price_paisa: parsed.retail_price_paisa,
          wholesale_price_paisa: parsed.wholesale_price_paisa,
          cost_paisa: parsed.cost_paisa,
        },
        ...(ddSync && ddSync.action !== "none"
          ? { default_discount: ddSync.action, scheme_id: ddSync.schemeId }
          : {}),
      });
      return { product: await fetchProductDetail(client, productId) };
    });
    if ("conflict" in outcome) {
      return error(
        409,
        outcome.conflict.field === "sku"
          ? `A product with SKU "${outcome.conflict.value}" already exists`
          : `A product or unit with barcode "${outcome.conflict.value}" already exists`,
      );
    }
    return NextResponse.json({ product: outcome.product }, { status: 201 });
  } catch (err) {
    const mapped = retailPgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
