import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { MAX_PRICE_PAISA } from "@/lib/retail-product-payload";
import type { DefaultDiscountValue } from "@/lib/retail-schemes";
import { syncProductDefaultDiscount } from "@/lib/retail-schemes-store";

// POST /api/retail/products/[id]/default-discount — set (or
// clear) ONE product's Default Discount from a report row, without
// a full product save (the product PUT rewrites every field).
// Owner + supervisor only.
//
// Body: { default_discount:
//   { type: "flat_off", amountPaisa: <integer paisa> } |
//   { type: "percent_off", percent: <0..100, up to 3 decimals> } |
//   null (clear) }
// A flat 0 clears, exactly like the product form. The write reuses
// syncProductDefaultDiscount, so a Promotion-page scheme is
// adopted in place (never duplicated) and a cleared value
// deactivates (never deletes) the scheme — past sales keep their
// recorded savings. The counter caps the saving at the unit price,
// so a flat amount above the price is accepted but never over-pays.
const WRITE_ROLES = ["owner", "supervisor"] as const;

type Ctx = { params: Promise<{ id: string }> };

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function parseBody(
  body: unknown,
): { value: DefaultDiscountValue | null } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Body must be an object with default_discount" };
  }
  const raw = (body as Record<string, unknown>).default_discount;
  if (raw === undefined) {
    return { error: "default_discount is required (null clears it)" };
  }
  if (raw === null) return { value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "default_discount must be an object or null" };
  }
  const dd = raw as Record<string, unknown>;
  if (dd.type === "flat_off") {
    const amt = dd.amountPaisa ?? dd.amount_paisa;
    if (typeof amt !== "number" || !Number.isInteger(amt) || amt < 0 || amt > MAX_PRICE_PAISA) {
      return { error: "Default discount amount must be a valid non-negative amount" };
    }
    return amt === 0
      ? { value: null }
      : { value: { type: "flat_off", amountPaisa: amt } };
  }
  if (dd.type === "percent_off") {
    const pct = dd.percent;
    if (
      typeof pct !== "number" ||
      !Number.isFinite(pct) ||
      pct <= 0 ||
      pct > 100 ||
      Math.abs(pct * 1000 - Math.round(pct * 1000)) > 1e-6
    ) {
      return { error: "Default discount percent must be a number between 0 and 100 (up to 3 decimal places)" };
    }
    return { value: { type: "percent_off", percent: pct } };
  }
  return { error: "default_discount type must be 'flat_off' or 'percent_off'" };
}

/** The product-detail wire shape for a standing discount. */
function toPayload(
  value: DefaultDiscountValue | null,
): { type: "flat_off"; amount_paisa: number } | { type: "percent_off"; percent: number } | null {
  if (value === null) return null;
  return value.type === "flat_off"
    ? { type: "flat_off", amount_paisa: value.amountPaisa }
    : { type: "percent_off", percent: value.percent };
}

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "promotions_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id, name FROM products WHERE id = $1",
        [id],
      );
      if (existing.rowCount === 0) return { missing: true } as const;
      const name = existing.rows[0].name as string;
      const sync = await syncProductDefaultDiscount(
        client,
        session.tenantId,
        id,
        name,
        parsed.value,
      );
      await audit(client, session, "retail.product.default-discount", "product", id, {
        action: sync.action,
        scheme_id: sync.schemeId,
        default_discount: toPayload(parsed.value),
      });
      return { sync } as const;
    });
    if ("missing" in outcome) return notFound("Product not found");
    return NextResponse.json({
      product_id: id,
      default_discount: toPayload(parsed.value),
      action: outcome.sync.action,
      scheme_id: outcome.sync.schemeId,
    });
  } catch {
    return error(500, "Could not save the default discount");
  }
}
