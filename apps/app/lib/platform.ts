// Platform Admin sessions (Phase 10, M16) — AsanTech's OWN back office,
// deliberately a SEPARATE auth surface from tenant sessions:
//
//   * Its own cookie (asantech_platform), its own JWT claim shape
//     ({ scope: "platform", sub: admin_id }) signed with the same
//     server secret but verified only here.
//   * A platform token carries NO tenant id, so the tenant session
//     reader (lib/auth.ts readSession, which demands a string `tid`
//     claim) rejects it — a platform session can never act as a tenant.
//   * A tenant token has no `scope: "platform"` claim, so the reader
//     below rejects it — a tenant session can never open /platform.
//   * The data doors are the SECURITY DEFINER functions in
//     packages/db (platformLookup / platformListTenants /
//     provisionTenant / platformSetTenantStatus); platform_admins
//     itself is never granted to the app role.
//
// Platform ACTIONS are audited into the AFFECTED tenant's audit_log
// (actor_user_id NULL — the actor is not a tenant user — with the
// admin's id + email in details), written through withTenant(that
// tenant) so RLS is honoured exactly like any other write.

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

export const PLATFORM_COOKIE = "asantech_platform";
const PLATFORM_TTL_SECONDS = 60 * 60 * 8; // 8 hours at the back office

function secret(): Uint8Array {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error("AUTH_SECRET is not set");
  return new TextEncoder().encode(value);
}

export interface PlatformClaims {
  adminId: string;
  email: string;
  name: string;
}

export async function createPlatformToken(admin: {
  id: string;
  email: string;
  name: string;
}): Promise<string> {
  return new SignJWT({ scope: "platform", email: admin.email, name: admin.name })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(admin.id)
    .setIssuedAt()
    .setExpirationTime(`${PLATFORM_TTL_SECONDS}s`)
    .sign(secret());
}

export async function readPlatformSession(): Promise<PlatformClaims | null> {
  const store = await cookies();
  const token = store.get(PLATFORM_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub || payload.scope !== "platform") return null;
    return {
      adminId: payload.sub,
      email: typeof payload.email === "string" ? payload.email : "",
      name: typeof payload.name === "string" ? payload.name : "",
    };
  } catch {
    return null;
  }
}

/**
 * Write a platform action into the AFFECTED tenant's audit log. The
 * actor column stays NULL (the actor is not a tenant user); the
 * admin's identity rides in details. Runs through withTenant(tenant)
 * so the audit row obeys the same RLS as every other write.
 */
export async function platformAudit(
  tenantId: string,
  admin: PlatformClaims,
  action: string,
  entityId: string | null,
  details: Record<string, unknown> = {},
  entityType: string = "tenant",
): Promise<void> {
  const { withTenant } = await import("@asantech/db");
  await withTenant(tenantId, async (client) => {
    await client.query(
      `INSERT INTO audit_log (tenant_id, actor_user_id, action, entity_type, entity_id, details)
       VALUES ($1, NULL, $2, $5, $3, $4)`,
      [
        tenantId,
        action,
        entityId,
        JSON.stringify({
          ...details,
          platform_admin_id: admin.adminId,
          platform_admin_email: admin.email,
        }),
        entityType,
      ],
    );
  });
}

export async function setPlatformCookie(token: string): Promise<void> {
  const store = await cookies();
  store.set(PLATFORM_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: PLATFORM_TTL_SECONDS,
  });
}

export async function clearPlatformCookie(): Promise<void> {
  const store = await cookies();
  store.set(PLATFORM_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: 0,
  });
}

/** Slugs are public (they are storefront URLs): lowercase words and
 *  hyphens, 3–40 chars, no leading/trailing hyphen. */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
