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
// counter sale path and dedupe on clientRef. The payload counterNo
// is preserved exactly (Counter 1/2/Owner never mix into the pinned
// sync user till); re-syncing the same
// bill returns duplicate:true and changes nothing.

export async function deviceAuthorized(req: Request): Promise<boolean> {
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return false;
  const actual = createHash("sha256").update(token).digest("hex");
  const expected = process.env.OFFLINE_SYNC_TOKEN_SHA256 || "";
  if (expected) {
    const a = Buffer.from(actual);
    const b = Buffer.from(expected.toLowerCase());
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  // Owner-generated device token (Settings > Offline Sync): only the
  // SHA-256 hash is stored, in offline_sync_devices for the pinned
  // tenant. Generating a new token replaces the old one.
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) return false;
  try {
    return await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE offline_sync_devices SET last_seen_at = now()
          WHERE tenant_id = $1 AND token_sha256 = $2 RETURNING id`,
        [tenantId, actual],
      );
      return (res.rowCount ?? 0) > 0;
    });
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  if (!(await deviceAuthorized(req))) {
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
  // (Mix audit Dec 17) The bill belongs to the till that punched
  // it, not the pinned sync user: resolve the cashier from the
  // payload counter's till identity so cashier-wise reports and
  // My Today never mix every offline bill into the owner. An
  // unknown counter (user removed since) falls back to the
  // pinned sync user — the bill is never lost. No live session
  // gate: the bill was punched under the counter PC's own open
  // session; stranding it here would lose a real sale.
  const outcome = await withTenant(tenantId, async (client) => {
    const tillUser = await client.query<{
      id: string;
      role_name: string | null;
    }>(
      `SELECT u.id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.tenant_id = $1 AND u.till_counter_no = $2
        LIMIT 1`,
      [tenantId, parsed.counterNo],
    );
    const cashierId = tillUser.rows[0]?.id ?? userId;
    // Role gates stay ungated (null): the bill was already
    // punched offline under that till's rules — a price edit or
    // yesterday's date must not strand a real sale in the queue.
    return createRetailSale(client, tenantId, cashierId, parsed, {
      cashierRole: null,
    });
  });
  if ("error" in outcome) {
    return NextResponse.json({ ok: false, error: outcome.error }, { status: 422 });
  }
  return NextResponse.json({
    ok: true,
    duplicate: outcome.sale.duplicate === true,
    saleId: outcome.sale.id,
  });
}
