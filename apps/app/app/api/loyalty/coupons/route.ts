import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optBool,
  optInt,
  optPercent,
  optTimestamp,
  readJson,
  reqString,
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

// GET /api/loyalty/coupons — the tenant's coupons with live usage.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): coupon admin is owner/supervisor
  // only. Coupon apply/redeem flows through order creation (the
  // till never calls these endpoints), so the till is unaffected.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const coupons = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM coupons c ORDER BY c.created_at DESC`,
    );
    return res.rows;
  });
  return NextResponse.json({ coupons });
}

// POST /api/loyalty/coupons — create a coupon. Codes are case-insensitive
// (stored UPPERCASE; the till normalizes the typed code the same way).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const codeRaw = reqString(body.code, 40);
  if (!codeRaw) return badRequest("code is required");
  const code = codeRaw.toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]*$/.test(code)) {
    return badRequest("code may contain letters, digits, - and _ only");
  }
  const kind = body.kind;
  if (kind !== "percent" && kind !== "fixed") {
    return badRequest("kind must be \"percent\" or \"fixed\"");
  }
  let valuePercent: number | null = null;
  let valuePaisa: number | null = null;
  if (kind === "percent") {
    const p = optPercent(body.valuePercent);
    if (p === null) return badRequest("Percent coupons need valuePercent between 0 and 100");
    valuePercent = p;
  } else {
    const v = moneyField(body, "value", "valuePaisa");
    if (v === undefined) return badRequest("Give the fixed value in rupees (value) or paisa (valuePaisa), not both");
    if (v === null || v <= 0) return badRequest("Fixed coupons need a positive value");
    valuePaisa = v;
  }
  const minBill = moneyField(body, "minBill", "minBillPaisa") ?? 0;
  if (minBill === undefined) return badRequest("minBill/minBillPaisa: give only one");
  if (minBill < 0) return badRequest("minBill cannot be negative");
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
    const dup = await client.query("SELECT id FROM coupons WHERE code = $1", [code]);
    if ((dup.rowCount ?? 0) > 0) return null;
    const res = await client.query(
      `INSERT INTO coupons
         (tenant_id, code, kind, value_percent, value_paisa, min_bill_paisa,
          valid_from, valid_to, usage_limit, per_customer_limit, is_active, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id`,
      [
        session.tenantId, code, kind, valuePercent, valuePaisa, minBill,
        validFrom, validTo, usageLimit, perCustomerLimit, isActive, session.userId,
      ],
    );
    const id = res.rows[0].id as string;
    await audit(client, session, "loyalty.coupon_create", "coupon", id, {
      code, kind, value_percent: valuePercent, value_paisa: valuePaisa,
    });
    const row = await client.query(`SELECT ${COLS} FROM coupons c WHERE c.id = $1`, [id]);
    return row.rows[0];
  });
  if (!coupon) {
    return NextResponse.json(
      { error: `A coupon with code "${code}" already exists`, code: "COUPON_CODE_TAKEN" },
      { status: 409 },
    );
  }
  return NextResponse.json({ coupon }, { status: 201 });
}
