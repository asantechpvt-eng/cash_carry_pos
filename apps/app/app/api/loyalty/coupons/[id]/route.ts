import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optTimestamp,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { asPaisa, rupeesToPaisa } from "@/lib/money";

const COLS = `c.id, c.code, c.kind, c.value_percent, c.value_paisa,
  c.min_bill_paisa, c.valid_from, c.valid_to, c.usage_limit,
  c.per_customer_limit, c.is_active, c.created_at, c.updated_at,
  (SELECT count(*)::int FROM coupon_redemptions cr
    WHERE cr.coupon_id = c.id AND cr.reversed_at IS NULL) AS redemptions,
  (SELECT COALESCE(sum(cr.discount_paisa), 0)::int FROM coupon_redemptions cr
    WHERE cr.coupon_id = c.id AND cr.reversed_at IS NULL) AS discount_given_paisa`;

function moneyField(
  body: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
): number | null | undefined {
  const hasR = body[rupeesKey] !== undefined && body[rupeesKey] !== null;
  const hasP = body[paisaKey] !== undefined && body[paisaKey] !== null;
  if (!hasR && !hasP) return null;
  if (hasR && hasP) return undefined;
  return hasR ? rupeesToPaisa(body[rupeesKey]) : asPaisa(body[paisaKey]);
}

// PUT /api/loyalty/coupons/[id] — full update of the editable fields
// (the code itself is the coupon's identity and never changes; past
// redemptions keep the discount they actually gave).
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): coupon admin is owner/supervisor
  // only. Coupon apply/redeem flows through order creation (the
  // till never calls these endpoints), so the till is unaffected.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Coupon not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const kind = body.kind;
  if (kind !== "percent" && kind !== "fixed") {
    return badRequest("kind must be \"percent\" or \"fixed\"");
  }
  let valuePercent: number | null = null;
  let valuePaisa: number | null = null;
  if (kind === "percent") {
    const p = typeof body.valuePercent === "number" ? body.valuePercent : null;
    if (p === null || !(p > 0) || p > 100) {
      return badRequest("Percent coupons need valuePercent between 0 and 100");
    }
    valuePercent = p;
  } else {
    const v = moneyField(body, "value", "valuePaisa");
    if (v === undefined) return badRequest("Give the fixed value in rupees (value) or paisa (valuePaisa), not both");
    if (v === null || v <= 0) return badRequest("Fixed coupons need a positive value");
    valuePaisa = v;
  }
  const minBill = moneyField(body, "minBill", "minBillPaisa") ?? 0;
  if (minBill === undefined) return badRequest("minBill/minBillPaisa: give only one");
  const validFrom = optTimestamp(body.validFrom);
  if (validFrom === undefined) return badRequest("validFrom must be an ISO date/time");
  const validTo = optTimestamp(body.validTo);
  if (validTo === undefined) return badRequest("validTo must be an ISO date/time");
  if (validFrom && validTo && validTo <= validFrom) {
    return badRequest("validTo must be after validFrom");
  }
  const usageLimit = body.usageLimit ?? null;
  if (usageLimit !== null && (!Number.isInteger(usageLimit) || (usageLimit as number) <= 0)) {
    return badRequest("usageLimit must be a positive integer or null");
  }
  const perCustomerLimit = body.perCustomerLimit ?? null;
  if (perCustomerLimit !== null && (!Number.isInteger(perCustomerLimit) || (perCustomerLimit as number) <= 0)) {
    return badRequest("perCustomerLimit must be a positive integer or null");
  }
  const isActive = optBool(body.isActive) ?? true;

  const coupon = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE coupons SET
         kind = $2, value_percent = $3, value_paisa = $4, min_bill_paisa = $5,
         valid_from = $6, valid_to = $7, usage_limit = $8,
         per_customer_limit = $9, is_active = $10, updated_at = now()
       WHERE id = $1
       RETURNING id`,
      [id, kind, valuePercent, valuePaisa, minBill, validFrom, validTo, usageLimit, perCustomerLimit, isActive],
    );
    if (res.rowCount === 0) return null;
    await audit(client, session, "loyalty.coupon_update", "coupon", id, { kind });
    const row = await client.query(`SELECT ${COLS} FROM coupons c WHERE c.id = $1`, [id]);
    return row.rows[0];
  });
  if (!coupon) return notFound("Coupon not found");
  return NextResponse.json({ coupon });
}

// DELETE /api/loyalty/coupons/[id] — deactivate (never a hard delete:
// redemptions reference the coupon, and history must stay readable).
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Coupon not found");
  const coupon = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "UPDATE coupons SET is_active = false, updated_at = now() WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount === 0) return null;
    await audit(client, session, "loyalty.coupon_deactivate", "coupon", id, {});
    const row = await client.query(`SELECT ${COLS} FROM coupons c WHERE c.id = $1`, [id]);
    return row.rows[0];
  });
  if (!coupon) return notFound("Coupon not found");
  return NextResponse.json({ coupon });
}
