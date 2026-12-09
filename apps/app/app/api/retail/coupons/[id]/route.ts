import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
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
import { parseCouponBody } from "@/lib/retail-coupons";
import { deleteCoupon, fetchAllCoupons, updateCoupon } from "@/lib/retail-coupons-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// PATCH/DELETE /api/retail/coupons/[id] (190, Candela
// completion T7 — Candela J24). Owner/supervisor only, behind
// retail_catalog (035 gate first), schemes module (the coupons
// are managed on the Schemes page).

type Ctx = { params: Promise<{ id: string }> };
const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function PATCH(req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return notFound("Coupon not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCouponBody(body, true);
  if ("error" in parsed) return badRequest(parsed.error);
  // Value validation depends on the coupon's type: when the
  // patch carries a value but no type, re-validate against the
  // stored type by re-parsing with it (the schemes rule).
  let patch = parsed.coupon;
  if (
    (patch.percent !== undefined || patch.amount_paisa !== undefined) &&
    patch.type === undefined
  ) {
    const stored = await withTenant(session.tenantId, async (client) => {
      const all = await fetchAllCoupons(client);
      return all.find((c) => c.id === id) ?? null;
    });
    if (!stored) return notFound("Coupon not found");
    const reparsed = parseCouponBody({ ...body, type: stored.type }, true);
    if ("error" in reparsed) return badRequest(reparsed.error);
    patch = reparsed.coupon;
  }
  try {
    const coupon = await withTenant(session.tenantId, async (client) => {
      const updated = await updateCoupon(client, id, patch);
      if (updated) {
        await audit(client, session, "retail.coupon.update", "retail_coupon", id, { ...patch });
      }
      return updated;
    });
    if (!coupon) return notFound("Coupon not found");
    return NextResponse.json({ coupon });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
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
  const { id } = await params;
  if (!isUuid(id)) return notFound("Coupon not found");
  try {
    const deleted = await withTenant(session.tenantId, async (client) => {
      const ok = await deleteCoupon(client, id);
      if (ok) {
        await audit(client, session, "retail.coupon.delete", "retail_coupon", id, {});
      }
      return ok;
    });
    if (!deleted) return notFound("Coupon not found");
    return NextResponse.json({ ok: true });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
