import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseProductBody } from "@/lib/retail-product-payload";
import {
  fetchProductBatches,
  fetchProductDetail,
  findProductConflict,
  replaceUnits,
  retailPgErrorResponse,
} from "@/lib/retail-product-store";
import { syncProductDefaultDiscount } from "@/lib/retail-schemes-store";
import {
  deleteProductPermanently,
  fetchProductDeletePreview,
} from "@/lib/retail-product-delete-store";

// /api/retail/products/[id] — read, replace, deactivate one product.
// The feature + business-type gate is identical to the list route:
// requireFeature("retail_catalog") runs the 035 gate first, so a
// restaurant tenant is a 403 on every verb here.

const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const data = await withTenant(session.tenantId, async (client) => {
    const product = await fetchProductDetail(client, id);
    if (!product) return null;
    const batches = await fetchProductBatches(client, id);
    return { product, batches };
  });
  if (!data) return notFound("Product not found");
  return NextResponse.json(data);
}

// PUT is a full replace (same body shape as POST). Units are replaced
// wholesale when provided; when omitted, the existing units are kept.
export async function PUT(req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseProductBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  type Outcome =
    | { missing: true }
    | { conflict: { field: "sku" | "barcode"; value: string } }
    | { product: Awaited<ReturnType<typeof fetchProductDetail>> };
  try {
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        `SELECT id, low_stock_alert, retail_price_paisa, wholesale_price_paisa, cost_paisa
           FROM products WHERE id = $1`,
        [id],
      );
      if (existing.rowCount === 0) return { missing: true } as const;
      const conflict = await findProductConflict(client, parsed, id);
      if (conflict) return { conflict };
      // low_stock_alert: undefined = not provided (keep stored);
      // explicit null = clear back to the tenant default.
      const lowStockAlert =
        parsed.low_stock_alert === undefined
          ? (existing.rows[0].low_stock_alert as number | null)
          : parsed.low_stock_alert;
      await client.query(
        `UPDATE products SET
           sku = $1, barcode = $2, name = $3, brand = $4, category = $5,
          department_id = $6, is_sellable = $7, shelf_life_days = $8,
          cost_paisa = $9, retail_price_paisa = $10, wholesale_price_paisa = $11,
          base_unit = $12, photo_url = $13, is_active = $14,
          low_stock_alert = $15,
          line_item_id = $17, subcategory_id = $18, product_group_id = $19,
          supplier_id = $20, tax_code = $21,
          purchase_tax_percent = $22, purchase_tax_basis = $23,
          sales_tax_mode = $24, sales_tax_percent = $25, sales_tax_value_paisa = $26,
          optimal_stock = $27, maximum_stock = $28,
          technical_detail = $29, internal_comments = $30,
          price_effective_date = $31, product_type = $32,
          age_group = $33, packaging_type = $34, cal_season = $35,
          product_gender = $36, quality = $37, life_type = $38,
          acquire_type = $39, purchase_type = $40, additional_attribute = $41,
          not_for_discount = $42, allow_price_change = $43,
          allow_below_cost_sale = $44, no_barcode_print = $45,
          floating_price = $46, user_price = $47,
          updated_at = now()
        WHERE id = $16`,
        [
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
          lowStockAlert,
          id,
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
      await replaceUnits(client, session.tenantId, id, parsed);
      // (Dec 2) Default Discount sync — same transaction as the
      // product write. Absent field = scheme left alone; null =
      // deactivate; a value = create/update in place (a
      // Promotion-page scheme for this product is adopted, never
      // duplicated).
      const ddSync =
        parsed.default_discount !== undefined
          ? await syncProductDefaultDiscount(
              client,
              session.tenantId,
              id,
              parsed.name,
              parsed.default_discount === null
                ? null
                : parsed.default_discount.type === "flat_off"
                  ? { type: "flat_off", amountPaisa: parsed.default_discount.amount_paisa }
                  : { type: "percent_off", percent: parsed.default_discount.percent },
            )
          : null;
      // (Price change history, owner Dec 8, 2026) The audit row carries
      // the old and new prices — same before/after shape as the bulk
      // prices route — so the history view can show old vs new side by
      // side. Only when a price actually moved.
      const oldPrices = {
        retail_price_paisa: Number(existing.rows[0].retail_price_paisa),
        wholesale_price_paisa: Number(existing.rows[0].wholesale_price_paisa),
        cost_paisa: Number(existing.rows[0].cost_paisa),
      };
      const newPrices = {
        retail_price_paisa: parsed.retail_price_paisa,
        wholesale_price_paisa: parsed.wholesale_price_paisa,
        cost_paisa: parsed.cost_paisa,
      };
      const pricesChanged =
        oldPrices.retail_price_paisa !== newPrices.retail_price_paisa ||
        oldPrices.wholesale_price_paisa !== newPrices.wholesale_price_paisa ||
        oldPrices.cost_paisa !== newPrices.cost_paisa;
      await audit(client, session, "retail.product.update", "product", id, {
        sku: parsed.sku,
        name: parsed.name,
        retail_price_paisa: parsed.retail_price_paisa,
        ...(pricesChanged ? { before: oldPrices, after: newPrices } : {}),
        ...(ddSync && ddSync.action !== "none"
          ? { default_discount: ddSync.action, scheme_id: ddSync.schemeId }
          : {}),
      });
      return { product: await fetchProductDetail(client, id) };
    });
    if ("missing" in outcome) return notFound("Product not found");
    if ("conflict" in outcome) {
      return error(
        409,
        outcome.conflict.field === "sku"
          ? `A product with SKU "${outcome.conflict.value}" already exists`
          : `A product or unit with barcode "${outcome.conflict.value}" already exists`,
      );
    }
    return NextResponse.json({ product: outcome.product });
  } catch (err) {
    const mapped = retailPgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE — deactivate (stock batches and history keep their
// reference). With ?permanent=1 — permanent delete (owner order
// Dec 8, 2026 ~19:37 PKT): product, stock in every branch, units,
// prices and schemes are removed for good; history rows keep
// their snapshots and detach (migration 208). Owner/supervisor
// only, same gate as product edit; cashier is a 403.
export async function DELETE(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "delete_product");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");

  // (Dec 15 audit) Delete guard: a product with stock on hand or
  // sale/GRN history cannot be deleted or deactivated through
  // Delete — that stranded real stock unsellable and dropped its
  // value from inventory worth. A no-history, zero-stock product
  // still deletes exactly as before.
  const preview = await withTenant(session.tenantId, (client) =>
    fetchProductDeletePreview(client, id),
  );
  if (!preview) return notFound("Product not found");
  if (preview.stock_qty > 0 || preview.sale_lines > 0 || preview.grn_lines > 0) {
    const reasons: string[] = [];
    if (preview.stock_qty > 0) {
      reasons.push(`${preview.stock_qty} ${preview.base_unit} in stock`);
    }
    if (preview.sale_lines > 0) reasons.push("sale history");
    if (preview.grn_lines > 0) reasons.push("purchase (GRN) history");
    return error(
      409,
      `"${preview.name}" cannot be deleted — it has ${reasons.join(" and ")}. Sell or return the stock first; a product with history stays for the records.`,
    );
  }

  const permanent = new URL(req.url).searchParams.get("permanent") === "1";
  if (permanent) {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const result = await deleteProductPermanently(client, id);
      if (result.status === "deleted") {
        await audit(client, session, "retail.product.delete", "product", id, {
          name: result.preview.name,
          sku: result.preview.sku,
          barcode: result.preview.barcode,
          stock_qty_removed: result.preview.stock_qty,
          stock_value_paisa_removed: result.preview.stock_value_paisa,
          batch_count: result.preview.batch_count,
          branches: result.preview.branches,
          sale_lines_kept: result.preview.sale_lines,
          grn_lines_kept: result.preview.grn_lines,
          schemes_removed: result.schemesRemoved,
        });
      }
      return result;
    });
    if (outcome.status === "missing") return notFound("Product not found");
    if (outcome.status === "blocked") {
      return error(
        409,
        `"${outcome.preview.name}" is used in bakery production and cannot be deleted permanently. Use Inactive instead.`,
      );
    }
    return NextResponse.json({
      ok: true,
      deleted: {
        name: outcome.preview.name,
        sku: outcome.preview.sku,
        stock_qty_removed: outcome.preview.stock_qty,
        stock_value_paisa_removed: outcome.preview.stock_value_paisa,
      },
    });
  }

  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE products SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "retail.product.deactivate", "product", id);
    }
    return res.rows[0] ?? null;
  });
  if (!row) return notFound("Product not found");
  return NextResponse.json({ ok: true });
}
