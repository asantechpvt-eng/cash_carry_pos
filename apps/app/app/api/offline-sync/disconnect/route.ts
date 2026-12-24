import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";

// Device self-disconnect (owner Dec 24, 2026): the connected
// main computer can release the one-main-computer lock itself —
// from its Sync popup's Disconnect button. The request carries
// that computer's own device token; only the row matching the
// token is deleted, so no computer can disconnect another one.
// After this, the shop has no connected main computer and a
// different computer may register.
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!token || !tenantId) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }
  const tokenSha256 = createHash("sha256").update(token).digest("hex");
  const removed = await withTenant(tenantId, async (client) => {
    const res = await client.query(
      `DELETE FROM offline_sync_devices
        WHERE tenant_id = $1 AND token_sha256 = $2`,
      [tenantId, tokenSha256],
    );
    return (res.rowCount ?? 0) > 0;
  }).catch(() => false);
  if (!removed) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
