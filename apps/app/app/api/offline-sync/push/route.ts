import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { parseRetailSaleBody } from "@/lib/retail-sale";
import { createRetailSale } from "@/lib/retail-sale-store";

// Offline POS sync receiver (owner Dec 15, 2026: "or sync wala b").
// A counter PC pushes queued offline bills here when internet is
// available. Auth is a device token issued by the owner: only its
// SHA-256 hash lives on the server (OFFLINE_SYNC_TOKEN_SHA256),
// the token itself lives only in the counter PC's AppData config —
// never in app files, never a user password. The tenant/user the
// device writes as are pinned server-side by env, so a device can
// never write into another shop. Sales replay through the exact
// counter sale path and dedupe on clientRef: re-syncing the same
// bill returns duplicate:true and changes nothing.

export function deviceAuthorized(req: Request): boolean {
  const expected = process.env.OFFLINE_SYNC_TOKEN_SHA256 || "";
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !token) return false;
  const actual = createHash("sha256").update(token).digest("hex");
  const a = Buffer.from(actual);
  const b = Buffer.from(expected.toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!deviceAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  const userId = process.env.OFFLINE_SYNC_USER_ID || "";
  if (!tenantId || !userId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503 },
    );
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ ok: false, error: "bad-json" }, { status: 400 });

  if (body.entity !== "sale") {
    // Expenses / receiving / day close ride the same outbox; their
    // receivers land with the next sync slice. Answering ok:false
    // keeps the row queued on the counter PC — nothing is lost.
    return NextResponse.json(
      { ok: false, error: `entity-not-yet-supported:${String(body.entity)}` },
      { status: 422 },
    );
  }

  const payload = (body.payload ?? {}) as Record<string, unknown>;
  const parsed = parseRetailSaleBody(payload);
  if ("error" in parsed) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 422 });
  }
  const outcome = await withTenant(tenantId, (client) =>
    createRetailSale(client, tenantId, userId, parsed, { cashierRole: "owner" }),
  );
  if ("error" in outcome) {
    return NextResponse.json({ ok: false, error: outcome.error }, { status: 422 });
  }
  return NextResponse.json({
    ok: true,
    duplicate: outcome.sale.duplicate === true,
    saleId: outcome.sale.id,
  });
}
