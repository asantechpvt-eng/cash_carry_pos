import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { authLookup, withTenant } from "@asantech/db";
import { audit } from "@/lib/api";
import { resolveUserRole } from "@/lib/auth";
import {
  SYNC_DEVICE_LOCKED_ERROR,
  canRegisterOfflineSyncDevice,
  decideSyncDeviceLock,
  parseOfflineSyncRegistration,
} from "@/lib/offline-sync-registration";
import { demoGuard } from "@/lib/demo-guard";

// Token-free secure registration (owner Dec 16, 2026). The owner
// signs in once in the offline app's header Sync popup with the
// live owner account. Only that verified owner of the pinned shop
// can register the main computer. The server then issues the
// device credential directly to the app over HTTPS; the owner
// never sees or pastes a token. Only its SHA-256 hash is stored.

const NO_STORE = { "Cache-Control": "no-store" };
const INVALID = "Invalid live owner username or password.";
// Compared when the username does not exist so response timing does
// not reveal whether an account is present.
const DUMMY_PASSWORD_HASH =
  "$2b$10$fisMvg7qGKfMLE6AQ4VOX.X19AIm84mq6vBhLuYpJMAqQTefrdWMm";
const attempts = new Map<string, { count: number; resetAt: number }>();

function rateLimited(key: string): boolean {
  const now = Date.now();
  if (attempts.size > 1000) {
    for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k);
  }
  const row = attempts.get(key);
  if (!row || row.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    return false;
  }
  row.count += 1;
  return row.count > 10;
}

export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const parsed = parseOfflineSyncRegistration(
    await req.json().catch(() => null),
  );
  if ("error" in parsed) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }
  const pinnedTenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!pinnedTenantId) {
    return NextResponse.json(
      { ok: false, error: "Live sync is not ready on the server yet." },
      { status: 503, headers: NO_STORE },
    );
  }
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (rateLimited(`${ip}:${parsed.username.toLowerCase()}`)) {
    return NextResponse.json(
      { ok: false, error: "Too many tries. Please wait 15 minutes and try again." },
      { status: 429, headers: NO_STORE },
    );
  }

  const user = await authLookup(parsed.username);
  const passwordOk = Boolean(
    user?.password_hash &&
      (await bcrypt.compare(
        parsed.password,
        user.password_hash || DUMMY_PASSWORD_HASH,
      )),
  );
  if (!user?.password_hash) {
    await bcrypt.compare(parsed.password, DUMMY_PASSWORD_HASH);
  }
  const role =
    user && passwordOk
      ? await resolveUserRole(user.tenant_id, user.user_id)
      : null;
  if (
    !user ||
    !passwordOk ||
    !canRegisterOfflineSyncDevice({
      tenantMatches: user.tenant_id === pinnedTenantId,
      tenantActive: user.tenant_status === "active",
      userActive: user.is_active,
      role,
    })
  ) {
    return NextResponse.json(
      { ok: false, error: INVALID },
      { status: 401, headers: NO_STORE },
    );
  }

  const deviceToken = randomBytes(32).toString("base64url");
  const tokenSha256 = createHash("sha256").update(deviceToken).digest("hex");
  const presentedKeySha256 = parsed.deviceKey
    ? createHash("sha256").update(parsed.deviceKey).digest("hex")
    : null;
  // One-main-computer lock (owner Dec 24, 2026): while a device
  // row exists, only the SAME computer (same device key) may
  // re-register. Any other computer is refused until the owner
  // disconnects the first one — registration never silently
  // takes the connection over any more.
  // The device_key_sha256 column comes from migration 262 only.
  // NEVER run DDL from this route: the app connects as pos_app,
  // which does not own the table, so an ALTER fails with "must be
  // owner of table" — and a failed statement inside the tenant
  // transaction aborts the whole transaction, so the SELECT below
  // then died with 25P02 and the route returned a 500 HTML page.
  // The desktop app could not read an error from that page and
  // showed only "Could not connect. Please check the internet and
  // try again." even with the correct password (owner Dec 24,
  // 2026: connect failed at 22:54/22:55 PKT, server log 25P02 at
  // the same seconds; reproduced as pos_app in psql).
  const lock = await withTenant(pinnedTenantId, async (client) => {
    const existing = await client.query(
      `SELECT device_key_sha256 FROM offline_sync_devices
        WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [pinnedTenantId],
    );
    return decideSyncDeviceLock({
      hasExistingDevice: existing.rows.length > 0,
      existingDeviceKeySha256:
        (existing.rows[0]?.device_key_sha256 as string | null) ?? null,
      presentedDeviceKeySha256: presentedKeySha256,
    });
  });
  if (lock === "refuse") {
    return NextResponse.json(
      { ok: false, error: SYNC_DEVICE_LOCKED_ERROR },
      { status: 409, headers: NO_STORE },
    );
  }
  const shopName = await withTenant(pinnedTenantId, async (client) => {
    await client.query("DELETE FROM offline_sync_devices WHERE tenant_id = $1", [
      pinnedTenantId,
    ]);
    await client.query(
      `INSERT INTO offline_sync_devices (tenant_id, name, token_sha256, last_seen_at, device_key_sha256)
       VALUES ($1, $2, $3, now(), $4)`,
      [pinnedTenantId, parsed.deviceName, tokenSha256, presentedKeySha256],
    );
    await audit(
      client,
      {
        tenantId: pinnedTenantId,
        userId: user.user_id,
        pinVerified: true,
        role: "owner",
      },
      "offline_sync_device_registered",
      "offline_sync_device",
      null,
      { device: parsed.deviceName, method: "owner_sign_in" },
    ).catch(() => {});
    const tenant = await client.query(
      "SELECT name FROM tenants WHERE id = $1",
      [pinnedTenantId],
    );
    return (tenant.rows[0]?.name as string | undefined) ?? "Alkareem Cash and Carry";
  });

  // Sync server address (owner Dec 24, 2026): the shop is moving
  // sync to its own subdomain (pos.akcc.pk). The address handed
  // back is the origin THIS request actually arrived on — behind
  // the proxy that is the public host the desktop app called — so
  // registration works unchanged on whichever subdomain serves
  // the shop, and no address is baked into the server either. The
  // desktop stores its owner's chosen host and only accepts this
  // reported origin when it is that same host.
  const forwardedProto = req.headers.get("x-forwarded-proto");
  const forwardedHost =
    req.headers.get("x-forwarded-host") || req.headers.get("host");
  const serverUrl = forwardedHost
    ? `${forwardedProto || "https"}://${forwardedHost}`
    : new URL(req.url).origin;

  return NextResponse.json(
    {
      ok: true,
      deviceToken,
      serverUrl,
      shopName,
    },
    { headers: NO_STORE },
  );
}
