import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { readJson } from "@/lib/api";
import { clientIp, rateLimitAllow } from "@/lib/rate-limit";
import { resolveStorefrontSlug } from "@/lib/storefront";
import { featureEnabledWithClient } from "@/lib/features";
import {
  resolveOrderRef,
  sanitizeFeedback,
  submitFeedback,
  type FeedbackSource,
} from "@/lib/feedback";
import { notifyFeedbackNew } from "@/lib/notifications";

// POST /api/feedback/[slug] — PUBLIC feedback submission (schema
// 030). No session. Defences, in order: payload size cap, per-IP
// rate limit, honeypot, slug resolution, the tenant's "feedback"
// feature switch, body sanitizing. Two sources share this door:
//   * "storefront" — the order-confirmation card; carries the placed
//     order's number, which MUST resolve to an order in this tenant
//     (the one-feedback-per-order row is then updated on a repeat).
//   * "link" — the shareable /feedback/<slug> page; an invoice/order
//     reference is optional and resolves opportunistically.
// The response never echoes stored data — { ok: true } is all a
// public caller ever learns. When the feature is off (or the slug
// unknown) the surface answers the same dark 404 as the storefront.
const MAX_BODY_BYTES = 16 * 1024;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Feedback payload too large", code: "PAYLOAD_TOO_LARGE" },
      { status: 413 },
    );
  }
  if (!rateLimitAllow(`feedback:${slug}:${clientIp(req)}`)) {
    return NextResponse.json(
      {
        error: "Too many submissions in a short time — please wait a minute and try again",
        code: "RATE_LIMITED",
      },
      { status: 429 },
    );
  }
  const tenant = await resolveStorefrontSlug(slug);
  if (!tenant) {
    return NextResponse.json(
      { error: "Page not found", code: "NOT_FOUND" },
      { status: 404 },
    );
  }
  const body = await readJson(req);
  if (!body) {
    return NextResponse.json(
      { error: "Invalid feedback body", code: "BODY_INVALID" },
      { status: 400 },
    );
  }
  // Honeypot: a field no human ever sees or fills. A bot that fills
  // it gets a cheerful success and nothing is stored.
  if (typeof body.website === "string" && body.website.trim() !== "") {
    return NextResponse.json({ ok: true }, { status: 201 });
  }
  const source: FeedbackSource =
    body.source === "storefront" ? "storefront" : "link";
  const input = sanitizeFeedback(body, source);
  if ("error" in input) {
    return NextResponse.json(
      { error: input.error, code: "FEEDBACK_INVALID" },
      { status: 400 },
    );
  }
  const result = await withTenant(tenant.tenant_id, async (client) => {
    if (
      !(await featureEnabledWithClient(client, tenant.tenant_id, "feedback"))
    ) {
      return { notFound: true as const };
    }
    let orderId: string | null = null;
    let invoiceRef = input.invoiceRef;
    if (source === "storefront") {
      // The confirmation card always names the order it belongs to;
      // the number resolves inside this tenant (most recent wins).
      invoiceRef = `#${input.orderNumber}`;
      orderId = await resolveOrderRef(client, String(input.orderNumber));
      if (!orderId) {
        return {
          invalid:
            "We couldn't find that order — please check the number on your receipt",
        };
      }
    } else if (invoiceRef) {
      orderId = await resolveOrderRef(client, invoiceRef);
    }
    const created = await submitFeedback(
      client,
      tenant.tenant_id,
      source,
      { ...input, invoiceRef },
      orderId,
    );
    // Bell + toast for the owner/supervisor — only for a genuinely
    // NEW row (a repeat submission updates in place and must not
    // notify twice). The fan-out runs behind the notifications
    // lib's own SAVEPOINT, so a bell failure can never fail the
    // customer's submission.
    if (created) {
      await notifyFeedbackNew(client, tenant.tenant_id, {
        rating: input.overall,
      });
    }
    return { ok: true as const };
  });
  if ("notFound" in result) {
    return NextResponse.json(
      { error: "Page not found", code: "NOT_FOUND" },
      { status: 404 },
    );
  }
  if ("invalid" in result) {
    return NextResponse.json(
      { error: result.invalid, code: "ORDER_NOT_FOUND" },
      { status: 400 },
    );
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
