import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { priceToPaisa } from "@/lib/money";
import { getStorefrontSettings } from "@/lib/storefront";

const COLS = `tenant_id, branch_id, enabled, accepting_orders, headline,
  welcome_text, announcement, banner_color, min_order_paisa, created_at, updated_at`;

// GET /api/settings/storefront — the tenant's storefront settings
// (defaults when no row exists yet: disabled, accepting, no minimum).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "online_store");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const settings = await withTenant(session.tenantId, (client) =>
    getStorefrontSettings(client, session.tenantId),
  );
  return NextResponse.json({ settings });
}

// PUT /api/settings/storefront — upsert. Absent keys keep stored
// values, so partial saves from one card never zero another field.
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "online_store");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const enabled = optBool(body.enabled);
  const accepting = optBool(body.acceptingOrders);
  const headline = optString(body.headline, 200);
  if (headline === undefined) return badRequest("headline must be a string");
  const welcomeText = optString(body.welcomeText, 2000);
  if (welcomeText === undefined) return badRequest("welcomeText must be a string");
  const announcement = optString(body.announcement, 500);
  if (announcement === undefined) return badRequest("announcement must be a string");
  let bannerColor: string | null | undefined;
  if (body.bannerColor !== undefined) {
    if (typeof body.bannerColor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(body.bannerColor)) {
      return badRequest("bannerColor must be a hex colour like #b91c1c");
    }
    bannerColor = body.bannerColor;
  }
  let minOrderPaisa: number | null | undefined;
  if (body.minOrderPaisa !== undefined || body.minOrder !== undefined) {
    minOrderPaisa = priceToPaisa({ price: body.minOrder, pricePaisa: body.minOrderPaisa });
    if (minOrderPaisa === null || minOrderPaisa < 0) {
      return badRequest("minOrder must be a non-negative amount");
    }
  }
  let branchId: string | null | undefined;
  if (body.branchId !== undefined) {
    if (body.branchId !== null && !isUuid(body.branchId)) {
      return badRequest("branchId is invalid");
    }
    branchId = body.branchId as string | null;
  }

  const row = await withTenant(session.tenantId, async (client) => {
    const current = await getStorefrontSettings(client, session.tenantId);
    if (branchId) {
      const b = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [branchId],
      );
      if (b.rowCount === 0) return null;
    }
    const merged = {
      branch_id: branchId !== undefined ? branchId : current.branch_id,
      enabled: enabled ?? current.enabled,
      accepting_orders: accepting ?? current.accepting_orders,
      headline: body.headline !== undefined ? headline : current.headline,
      welcome_text: body.welcomeText !== undefined ? welcomeText : current.welcome_text,
      announcement: body.announcement !== undefined ? announcement : current.announcement,
      banner_color: bannerColor !== undefined && bannerColor !== null ? bannerColor : current.banner_color,
      min_order_paisa: minOrderPaisa ?? current.min_order_paisa,
    };
    const res = await client.query(
      `INSERT INTO storefront_settings
         (tenant_id, branch_id, enabled, accepting_orders, headline,
          welcome_text, announcement, banner_color, min_order_paisa)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (tenant_id) DO UPDATE SET
         branch_id = EXCLUDED.branch_id,
         enabled = EXCLUDED.enabled,
         accepting_orders = EXCLUDED.accepting_orders,
         headline = EXCLUDED.headline,
         welcome_text = EXCLUDED.welcome_text,
         announcement = EXCLUDED.announcement,
         banner_color = EXCLUDED.banner_color,
         min_order_paisa = EXCLUDED.min_order_paisa,
         updated_at = now()
       RETURNING ${COLS}`,
      [
        session.tenantId,
        merged.branch_id,
        merged.enabled,
        merged.accepting_orders,
        merged.headline,
        merged.welcome_text,
        merged.announcement,
        merged.banner_color,
        merged.min_order_paisa,
      ],
    );
    await audit(client, session, "settings.storefront.update", "storefront_settings", session.tenantId, {
      enabled: merged.enabled,
      accepting_orders: merged.accepting_orders,
    });
    return res.rows[0];
  });
  if (!row) return badRequest("branchId does not belong to this restaurant");
  return NextResponse.json({ settings: row });
}
