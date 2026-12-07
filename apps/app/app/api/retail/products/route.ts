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
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseProductBody } from "@/lib/retail-product-payload";
import {
  fetchProductDetail,
  fetchProductDetails,
  findProductConflict,
  insertUnits,
  retailPgErrorResponse,
} from "@/lib/retail-product-store";
import { syncProductDefaultDiscount } from "@/lib/retail-schemes-store";

// Retail catalog API (036, Retail POS C1 step 2) — data foundation
// only; the catalog screens are a later step. Every route is behind
// requireFeature("retail_catalog"), whose check runs the business-
// type gate FIRST (035, lib/features.ts): a restaurant tenant gets a
// 403 here even if a tenant_features row claims the module is on.

const READ_ROLES = ["owner", "supervisor", "cashier", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

// GET /api/retail/products?q=&limit=&offset=&department_id=&supplier_id=&category=
// — the tenant's products with their units.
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

  const { products, total, activeCount, unitCount, categoryCount, categories } =
    await withTenant(session.tenantId, async (client) => {
      const values: unknown[] = [];
      const conds: string[] = [];
      if (query) {
        values.push(`%${query}%`);
        const p = `$${values.length}`;
        conds.push(
          `(name ILIKE ${p} OR sku ILIKE ${p} OR barcode ILIKE ${p} OR brand ILIKE ${p} OR category ILIKE ${p}` +
            ` OR EXISTS (SELECT 1 FROM suppliers s WHERE s.id = products.supplier_id AND s.name ILIKE ${p})` +
            ` OR EXISTS (SELECT 1 FROM retail_line_items li WHERE li.id = products.line_item_id AND li.name ILIKE ${p})` +
            ` OR EXISTS (SELECT 1 FROM retail_subcategories sc WHERE sc.id = products.subcategory_id AND sc.name ILIKE ${p})` +
            ` OR EXISTS (SELECT 1 FROM retail_product_groups pg WHERE pg.id = products.product_group_id AND pg.name ILIKE ${p}))`,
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
      const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
      const totalRes = await client.query(
        `SELECT COUNT(*)::int AS n FROM products ${where}`,
        values,
      );
      const idsRes = await client.query(
        `SELECT id FROM products ${where} ORDER BY name` +
          (limit !== undefined
            ? ` LIMIT $${values.length + 1} OFFSET $${values.length + 2}`
            : ""),
        limit !== undefined ? [...values, limit, offset] : values,
      );
      // (speed train, owner Dec 6) One batched read for the whole
      // list — the old per-row fetchProductDetail loop cost ~4
      // queries per product and made this the slowest retail
      // endpoint measured. Same shape, same order, same figures.
      // (speed-46810) In paged mode the batched read covers only
      // the page's ids.
      const products = await fetchProductDetails(
        client,
        idsRes.rows.map((r) => r.id as string),
      );
      // True catalog totals (unfiltered) for the header cards and
      // the form's category suggestions — the list itself may be
      // a filtered page, but the cards always show the catalog.
      const totals = await client.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active, COUNT(DISTINCT category)::int AS cats FROM products`,
      );
      const units = await client.query(
        `SELECT COUNT(*)::int AS n FROM product_units u JOIN products p ON p.id = u.product_id`,
      );
      const cats = await client.query(
        `SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND btrim(category) <> '' ORDER BY category`,
      );
      return {
        products,
        total: totalRes.rows[0].n as number,
        activeCount: totals.rows[0].active as number,
        unitCount: units.rows[0].n as number,
        categoryCount: totals.rows[0].cats as number,
        categories: cats.rows.map((r) => r.category as string),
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
