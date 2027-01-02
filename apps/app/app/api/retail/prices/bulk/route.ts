import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseBulkPriceBody } from "@/lib/retail-prices";
import { retailPgErrorResponse } from "@/lib/retail-product-store";
import {
  defaultDiscountValueOf,
  type DefaultDiscountValue,
} from "@/lib/retail-schemes";
import {
  fetchProductDefaultDiscountScheme,
  syncProductDefaultDiscount,
} from "@/lib/retail-schemes-store";

// POST /api/retail/prices/bulk — central price control (Retail POS
// C3). Owner ONLY, gated on retail_catalog (035 business-type gate
// first).
//
// Body: { updates: [{ productId, retailPrice?, wholesalePrice?,
//         costPrice?, defaultDiscount? }] } — rupees or integer-paisa
// spellings exactly as the product payload (retailPricePaisa /
// wholesalePricePaisa / costPaisa), parsed by lib/retail-prices.
//
// (owner Jan 2, 2027) An update may also SET the product's standing
// Default Discount (defaultDiscount, scheme units). The write is
// the Product form's own syncProductDefaultDiscount — the same one
// dedicated scheme, adopted in place, never a second storage. An
// update WITHOUT the key leaves the discount exactly as it stands
// (the Price Control screen's field is blank-to-keep).
// (owner Jan 2, 2027, later the same day) An explicit null REMOVES
// the standing discount — the Price screen's 0 — through the same
// sync (a clear deactivates the scheme, never deletes it).
//
// The catalog is ONE per tenant (036 products have no branch
// column): an update writes the tenant's product row and therefore
// applies to ALL branches immediately. The response states this
// plainly — there is no per-branch price in this schema and nothing
// here pretends otherwise.
//
// Each update is applied independently inside the one transaction
// and reported per item: a product that no longer exists, or an
// update that failed to parse, is a per-item error and does not roll
// back the others. Every applied update is audited with its old and
// new prices.
const ROLES = ["owner"] as const;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** The product-detail wire shape for a standing discount — the
 *  same spelling the catalog payload carries. */
function discountPayload(
  value: DefaultDiscountValue | null,
): { type: "flat_off"; amount_paisa: number } | { type: "percent_off"; percent: number } | null {
  if (value === null) return null;
  return value.type === "flat_off"
    ? { type: "flat_off", amount_paisa: value.amountPaisa }
    : { type: "percent_off", percent: value.percent };
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "price_change");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBulkPriceBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const results = await withTenant(session.tenantId, async (client) => {
      const out: Record<string, unknown>[] = [];
      for (const update of parsed.updates) {
        if ("error" in update) {
          out.push({ productId: null, success: false, error: update.error });
          continue;
        }
        const existing = await client.query(
          `SELECT id, name, sku, cost_paisa, retail_price_paisa, wholesale_price_paisa
             FROM products WHERE id = $1`,
          [update.product_id],
        );
        if (existing.rowCount === 0) {
          out.push({
            productId: update.product_id,
            success: false,
            error: "Product not found",
          });
          continue;
        }
        const before = existing.rows[0];
        await client.query(
          `UPDATE products SET
             retail_price_paisa = COALESCE($1, retail_price_paisa),
             wholesale_price_paisa = COALESCE($2, wholesale_price_paisa),
             cost_paisa = COALESCE($3, cost_paisa),
             updated_at = now()
           WHERE id = $4`,
          [
            update.retail_price_paisa,
            update.wholesale_price_paisa,
            update.cost_paisa,
            update.product_id,
          ],
        );
        const after = {
          retail_price_paisa:
            update.retail_price_paisa ?? num(before.retail_price_paisa),
          wholesale_price_paisa:
            update.wholesale_price_paisa ?? num(before.wholesale_price_paisa),
          cost_paisa: update.cost_paisa ?? num(before.cost_paisa),
        };
        // (owner Jan 2, 2027) The standing Default Discount, when
        // the update carries a write: read the standing value for
        // the audit, then the Product form's own scheme sync
        // applies the new one inside this same transaction — a
        // "clear" write syncs null, which deactivates the scheme.
        let discountAudit: Record<string, unknown> | null = null;
        let discountAfter: DefaultDiscountValue | null = null;
        let discountTouched = false;
        if (update.default_discount.state !== "absent") {
          discountTouched = true;
          const newValue =
            update.default_discount.state === "value"
              ? update.default_discount.value
              : null;
          const beforeScheme = await fetchProductDefaultDiscountScheme(
            client,
            update.product_id,
          );
          const beforeValue =
            beforeScheme && beforeScheme.is_active
              ? defaultDiscountValueOf(beforeScheme)
              : null;
          const sync = await syncProductDefaultDiscount(
            client,
            session.tenantId,
            update.product_id,
            before.name as string,
            newValue,
          );
          discountAfter = newValue;
          discountAudit = {
            before: discountPayload(beforeValue),
            after: discountPayload(newValue),
            action: sync.action,
            scheme_id: sync.schemeId,
          };
        }
        await audit(
          client,
          session,
          "retail.price.bulk_update",
          "product",
          update.product_id,
          {
            sku: before.sku as string,
            name: before.name as string,
            before: {
              retail_price_paisa: num(before.retail_price_paisa),
              wholesale_price_paisa: num(before.wholesale_price_paisa),
              cost_paisa: num(before.cost_paisa),
            },
            after,
            ...(discountAudit ? { default_discount: discountAudit } : {}),
            applies_to: "all_branches",
          },
        );
        out.push({
          productId: update.product_id,
          success: true,
          product: {
            id: update.product_id,
            name: before.name as string,
            sku: before.sku as string,
            ...after,
            ...(discountTouched
              ? { default_discount: discountPayload(discountAfter) }
              : {}),
          },
        });
      }
      return out;
    });

    const succeeded = results.filter((r) => r.success).length;
    return NextResponse.json({
      results,
      succeeded,
      failed: results.length - succeeded,
      applies_to: "all_branches",
      note: "Prices apply to all branches immediately",
    });
  } catch (err) {
    const mapped = retailPgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
