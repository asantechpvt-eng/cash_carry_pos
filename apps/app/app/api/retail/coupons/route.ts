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
import { parseCouponBody } from "@/lib/retail-coupons";
import { fetchAllCoupons, insertCoupon } from "@/lib/retail-coupons-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail gift coupons (190, Candela completion T7 — Candela
// J24). Managed on the Schemes page, so the module gate is the
// schemes module. Behind requireFeature ("retail_catalog") —
// the 035 business-type gate runs first, so a restaurant tenant
// gets 403. Reads: owner/supervisor/cashier. Writes:
// owner/supervisor.

const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "schemes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const data = await withTenant(session.tenantId, async (client) => ({
    coupons: await fetchAllCoupons(client),
  }));
  return NextResponse.json(data);
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "schemes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "promotions_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCouponBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const input = parsed.coupon;
  if (
    input.code === undefined ||
    input.type === undefined ||
    input.percent === undefined ||
    input.amount_paisa === undefined ||
    input.min_bill_paisa === undefined ||
    input.starts_at === undefined ||
    input.ends_at === undefined ||
    input.usage_cap === undefined ||
    input.is_active === undefined
  ) {
    return badRequest("code, type and the coupon value are required");
  }
  try {
    const coupon = await withTenant(session.tenantId, async (client) => {
      const created = await insertCoupon(client, session.tenantId, {
        code: input.code as string,
        type: input.type as "percent" | "flat",
        percent: input.percent as number | null,
        amount_paisa: input.amount_paisa as number | null,
        min_bill_paisa: input.min_bill_paisa as number,
        starts_at: input.starts_at as string | null,
        ends_at: input.ends_at as string | null,
        usage_cap: input.usage_cap as number | null,
        is_active: input.is_active as boolean,
      });
      await audit(client, session, "retail.coupon.create", "retail_coupon", created.id, {
        code: created.code,
        type: created.type,
      });
      return created;
    });
    return NextResponse.json({ coupon }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
