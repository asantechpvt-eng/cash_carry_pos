// Session handling: a single httpOnly JWT cookie (jose, HS256, AUTH_SECRET).
// Claims: sub = user_id, tid = tenant_id, pin = PIN verified in this session,
// role = the user's per-tenant role name (lowercase), resolved at login.
// Password login issues pin=false; the /pin step re-issues with pin=true.
//
// Backward compatibility: tokens issued before the role claim existed
// carry no role — readSession() then yields role=null and the API layer
// (lib/api.ts sessionRole) resolves the role from the DB on demand, so
// nobody is locked out by an old cookie; the claim appears on the next
// PIN re-issue or login.

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { withTenant } from "@asantech/db";

export const SESSION_COOKIE = "asantech_session";
const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours — one long shift
// Remember me (owner Dec 15, 2026): account stays signed in on this
// device for 30 days. The password itself is never stored by the
// web app — only the username is remembered in the browser; the
// offline desktop app keeps the password in Windows secure storage.
export const REMEMBER_TTL_SECONDS = 60 * 60 * 24 * 30;

function secret(): Uint8Array {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error("AUTH_SECRET is not set");
  return new TextEncoder().encode(value);
}

export interface SessionClaims {
  userId: string;
  tenantId: string;
  pinVerified: boolean;
  /** Per-tenant role name (lowercase), or null for pre-role tokens. */
  role: string | null;
  /**
   * One-account-one-login session id (migration 239): the id this
   * token claimed in user_active_sessions at login. Null/absent on
   * tokens issued before the feature — grandfathered until
   * logout/expiry, claimed for them by /api/me when free.
   */
  sessionId?: string | null;
  /** Remember-me long session (30 days) vs one shift (12 hours). */
  remember?: boolean;
}

export async function createSessionToken(
  claims: SessionClaims,
): Promise<string> {
  return new SignJWT({
    tid: claims.tenantId,
    pin: claims.pinVerified,
    role: claims.role,
    sid: claims.sessionId ?? null,
    rem: claims.remember === true,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${claims.remember ? REMEMBER_TTL_SECONDS : SESSION_TTL_SECONDS}s`)
    .sign(secret());
}

export async function readSession(): Promise<SessionClaims | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub || typeof payload.tid !== "string") return null;
    return {
      userId: payload.sub,
      tenantId: payload.tid,
      pinVerified: payload.pin === true,
      role: typeof payload.role === "string" ? (payload.role === "counter" ? "cashier" : payload.role) : null,
      sessionId: typeof payload.sid === "string" ? payload.sid : null,
      remember: payload.rem === true,
    };
  } catch {
    return null;
  }
}

/**
 * The user's role name (lowercase) inside their own tenant, read under
 * RLS. Used at login/PIN time to fill the session claim, and by the API
 * layer as the on-demand fallback for pre-role tokens.
 */
export async function resolveUserRole(
  tenantId: string,
  userId: string,
): Promise<string | null> {
  return withTenant(tenantId, async (client) => {
    const { rows } = await client.query<{ role_name: string | null }>(
      `SELECT lower(r.name) AS role_name
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [userId],
    );
    const r = rows[0]?.role_name ?? null;
    return r === "counter" ? "cashier" : r;
  });
}

export async function setSessionCookie(token: string, remember = false): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    // Staging is reached over plain HTTP inside the Docker network and via
    // Caddy's internal CA; only send Secure cookies when explicitly enabled.
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: remember ? REMEMBER_TTL_SECONDS : SESSION_TTL_SECONDS,
  });
}

/** Clear the session cookie (logout). Same attributes as
 *  setSessionCookie so the browser matches and drops it. */
export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: 0,
  });
}

/**
 * Demo-only stale-session check (owner Dec 27, 2026): the nightly
 * reset rebuilds the demo tenant with NEW UUIDs, so a pre-reset
 * cookie's JWT still verifies but its user/tenant no longer exist.
 * Honouring it rendered the RESTAURANT home shell with "(unknown
 * tenant)" on the bakery/retail demos — a cross-software mix.
 * In demo mode the session is therefore only honoured while its
 * user row still exists and is active under its tenant; otherwise
 * it reads as signed out (401 / fresh login), never as another
 * suite's shell. Fail closed in demo on lookup errors (a reset in
 * flight is exactly the danger window; a fresh login is harmless).
 * Non-demo: always true, no query — behaviour unchanged.
 */
export async function sessionUserStillValid(
  claims: SessionClaims,
): Promise<boolean> {
  const { isDemoMode } = await import("@/lib/demo-mode");
  if (!isDemoMode()) return true;
  try {
    return await withTenant(claims.tenantId, async (client) => {
      const { rows } = await client.query<{ is_active: boolean }>(
        "SELECT is_active FROM users WHERE id = $1",
        [claims.userId],
      );
      return rows[0]?.is_active === true;
    });
  } catch {
    return false;
  }
}

/** Deactivate = logout (audit Dec 19): inactive user ka purana
 * token bhi nahi chalega. Lookup fail ho to caller till lock
 * nahi karta (registry hiccup philosophy). */
export async function resolveUserActive(
  tenantId: string,
  userId: string,
): Promise<boolean> {
  return withTenant(tenantId, async (client) => {
    const { rows } = await client.query<{ is_active: boolean }>(
      "SELECT is_active FROM users WHERE id = $1",
      [userId],
    );
    return rows[0]?.is_active === true;
  });
}
