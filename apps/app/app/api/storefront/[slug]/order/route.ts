import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { readJson } from "@/lib/api";
import { clientIp, rateLimitAllow } from "@/lib/rate-limit";
import { emitTenantEvent } from "@/lib/realtime";
import {
  getStorefrontSettings,
  isFailure,
  placeStorefrontOrder,
  resolveStorefrontSlug,
  sanitizePublicOrder,
} from "@/lib/storefront";
import { featureEnabledWithClient } from "@/lib/features";
import { notifyOnlineOrder } from "@/lib/notifications";

// POST /api/storefront/[slug]/order — place an online order. No
// session. Defences, in order: payload size cap, per-IP rate limit,
// slug resolution, storefront enabled, body sanitizing (ids + qty
// only — prices are recomputed by the engine, client prices are
// dropped, see lib/storefront.ts), accepting/session/min-order gates
// inside the placement itself.
const MAX_BODY_BYTES = 64 * 1024;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Order payload too large", code: "PAYLOAD_TOO_LARGE" },
      { status: 413 },
    );
  }
  if (!rateLimitAllow(`store-order:${slug}:${clientIp(req)}`)) {
    return NextResponse.json(
      { error: "Too many orders in a short time — please wait a minute and try again", code: "RATE_LIMITED" },
      { status: 429 },
    );
  }
  const tenant = await resolveStorefrontSlug(slug);
  if (!tenant) {
    return NextResponse.json(
      { error: "Storefront not found", code: "STOREFRONT_NOT_FOUND" },
      { status: 404 },
    );
  }
  const body = await readJson(req);
  if (!body) {
    return NextResponse.json(
      { error: "Invalid order body", code: "BODY_INVALID" },
      { status: 400 },
    );
  }
  const result = await withTenant(tenant.tenant_id, async (client) => {
    // Platform feature control (013): Online Store switched off for
    // this tenant → the same dark 404 as a disabled storefront.
    if (!(await featureEnabledWithClient(client, tenant.tenant_id, "online_store"))) {
      return { notFound: true as const };
    }
    const settings = await getStorefrontSettings(client, tenant.tenant_id);
    if (!settings.enabled) {
      return { notFound: true as const };
    }
    const input = sanitizePublicOrder(body);
    if (isFailure(input)) return input;
    const placed = await placeStorefrontOrder(client, tenant.tenant_id, settings, input);
    if (isFailure(placed)) return placed;
    // Notification (online_order): cashier + owner bells, written in
    // the placement transaction — if the order rolls back, so does
    // the alert.
    const notifiedUserIds = await notifyOnlineOrder(client, tenant.tenant_id, {
      orderId: placed.orderId,
      orderNumber: placed.orderNumber,
    });
    return { ...placed, notifiedUserIds };
  });
  if ("notFound" in result) {
    return NextResponse.json(
      { error: "Storefront not found", code: "STOREFRONT_NOT_FOUND" },
      { status: 404 },
    );
  }
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  // Doorbell for the merchant board — the order itself is committed
  // data; NO ticket event fires here, tickets only exist on acceptance.
  await emitTenantEvent(tenant.tenant_id, "order.created", {
    orderId: result.orderId,
    orderNumber: result.orderNumber,
    source: "online",
  });
  if (result.notifiedUserIds.length > 0) {
    await emitTenantEvent(tenant.tenant_id, "notification.created", {
      kind: "online_order",
      userIds: result.notifiedUserIds,
    });
  }
  return NextResponse.json(
    {
      order: {
        order_number: result.orderNumber,
        status: "pending",
        message:
          "Order placed — the restaurant will confirm it shortly. Keep this order number for pickup/delivery queries.",
        grand_total_paisa: result.grandTotalPaisa,
        delivery_fee_paisa: result.deliveryFeePaisa,
        fulfillment: result.fulfillment,
      },
    },
    { status: 201 },
  );
}
