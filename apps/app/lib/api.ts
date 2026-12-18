// Shared helpers for tenant-scoped API route handlers.
//
// Every Phase 1 route follows the same shape (mirroring /api/me):
//   1. requireSession()      — 401 when there is no valid session cookie.
//   2. withTenant(tid, fn)   — all SQL runs as pos_app under RLS.
//   3. validate inputs       — bad input is a 400 with a plain message,
//                              never a 500 and never a silent default.
//   4. audit() on mutations  — menu/settings changes are exactly what the
//                              audit_log exists for (001: "price changes,
//                              settings changes").

import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import {
  readSession,
  resolveUserActive,
  resolveUserRole,
  type SessionClaims,
} from "@/lib/auth";
import { activeSessionStillHeld } from "@/lib/active-session";
import {
  FEATURE_LABELS,
  tenantBakeryAllowed,
  tenantDepartmentStoreAllowed,
  tenantFeatureEnabled,
  tenantRestaurantSuiteAllowed,
  type FeatureKey,
} from "@/lib/features";

export type { SessionClaims };

export function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}
export const badRequest = (m: string) => error(400, m);
export const notFound = (m = "Not found") => error(404, m);
export const unauthorized = () => error(401, "Not signed in");
export const forbidden = (m = "Not allowed for your role") => error(403, m);

export async function requireSession(): Promise<SessionClaims | null> {
  const session = await readSession();
  if (!session) return null;
  // One account, one active login (owner Dec 15, 2026): a token that
  // claimed the account at login dies the moment the account is
  // released (logout / owner force logout / stale takeover) — the
  // registry check is one indexed lookup and also touches the
  // heartbeat. Pre-feature tokens carry no session id and are
  // grandfathered until logout/expiry; /api/me claims for them.
  if (session.sessionId) {
    const held = await activeSessionStillHeld({
      tenantId: session.tenantId,
      userId: session.userId,
      sessionId: session.sessionId,
    }).catch(() => true); // registry hiccup must never lock the till
    if (!held) return null;
  }
  const active = await resolveUserActive(session.tenantId, session.userId)
    .catch(() => true);
  if (!active) return null;
  return session;
}

/**
 * The caller's role for this request, read from the DB every
 * time. The token claim is frozen at login (12h / 30d remember),
 * so trusting it let a demoted supervisor keep admin access
 * under a Counter name (owner Dec 19, 2026). One indexed lookup
 * under RLS; the claim is only a fallback if the lookup itself
 * fails, never an override of the stored role.
 */
export async function sessionRole(
  session: SessionClaims,
): Promise<string | null> {
  try {
    return await resolveUserRole(session.tenantId, session.userId);
  } catch {
    return session.role;
  }
}

/**
 * Role gate to run right after requireSession(). Returns a 403 response
 * when the caller's role is not in `roles` (or, with { pin: true }, when
 * the session has not completed the PIN step); returns null when the
 * request may proceed. Role names are compared lowercase, matching the
 * per-tenant roles rows ("owner", "supervisor", "cashier", ...).
 */
export async function requireRole(
  session: SessionClaims,
  roles: readonly string[],
  opts: { pin?: boolean } = {},
): Promise<NextResponse | null> {
  if (opts.pin && !session.pinVerified) {
    return forbidden("PIN verification is required for this area");
  }
  const role = await sessionRole(session);
  if (!role) return forbidden();
  // Counter replaced Cashier (owner Dec 15): the two names are the
  // same seat, so a gate listing either admits both — route role
  // lists written before the rename still say "cashier" while new
  // counter users carry role "counter" (Dec 15 audit: till Head
  // Office / receiving options 403 for a limited counter).
  const seat = (r: string) => (r === "counter" ? "cashier" : r);
  if (!roles.some((r) => seat(r) === seat(role))) return forbidden();
  return null;
}

/**
 * Feature gate to run right after requireSession() (and after
 * requireRole where a route has one — order between the two does not
 * matter for correctness). Returns a 403 with code FEATURE_DISABLED
 * when the platform has switched this feature off for the caller's
 * tenant; returns null when the request may proceed. The check reads
 * tenant_features under the tenant's own RLS context
 * (absence-means-enabled — see 013), so it can never see or be fooled
 * by another tenant's switches.
 */
export async function requireFeature(
  session: SessionClaims,
  key: FeatureKey,
): Promise<NextResponse | null> {
  const enabled = await tenantFeatureEnabled(session.tenantId, key);
  if (enabled) return null;
  return NextResponse.json(
    {
      error: `The ${FEATURE_LABELS[key]} feature is not enabled for this business`,
      code: "FEATURE_DISABLED",
      feature: key,
    },
    { status: 403 },
  );
}

/**
 * Business-type gate to run right after requireSession() in every
 * restaurant-suite route (the families classified in
 * lib/business-type.ts: menu, kds, waiter, rider, delivery,
 * reservations, till, orders, branch floors/tables, delivery zones,
 * the rider user list). Returns a 403 with code FEATURE_DISABLED —
 * the same shape requireFeature uses — when the caller's tenant is
 * not a restaurant; returns null when the request may proceed.
 * The feature gate alone cannot cover these families: menu/till/
 * orders have no feature key (they are the restaurant's always-on
 * core), so without this check a retail session reached them and
 * got an empty 200 instead of a refusal. RLS was never breached —
 * this is the endpoint refusing, as the no-mixing standard demands.
 */
export async function requireRestaurantTenant(
  session: SessionClaims,
): Promise<NextResponse | null> {
  if (await tenantRestaurantSuiteAllowed(session.tenantId)) return null;
  return NextResponse.json(
    {
      error:
        "This module is part of the restaurant suite and is not available for a retail business",
      code: "FEATURE_DISABLED",
    },
    { status: 403 },
  );
}

/**
 * Business-type gate for the bakery module (144, Phase B/D1) —
 * mirrors requireRestaurantTenant. Returns a 403 with code
 * FEATURE_DISABLED when the caller's tenant is not a bakery;
 * returns null when the request may proceed. The /api/bakery/*
 * routes apply this FIRST (D4), then requireFeature
 * ("bakery_karkhana" / "bakery_advance_orders") for the module
 * switch. In D1 the /bakery/* routes do not exist yet, so a bakery
 * session gets 403/404 on them by design — this helper is the gate
 * D4 wires in.
 */
export async function requireBakeryTenant(
  session: SessionClaims,
): Promise<NextResponse | null> {
  if (await tenantBakeryAllowed(session.tenantId)) return null;
  return NextResponse.json(
    {
      error:
        "This module is part of the bakery suite and is not available for this business",
      code: "FEATURE_DISABLED",
    },
    { status: 403 },
  );
}

/**
 * Business-type gate for chain-only endpoints (144, Phase B/D1) —
 * mirrors requireRestaurantTenant. Returns a 403 with code
 * FEATURE_DISABLED when the caller's tenant is not a department
 * store; returns null when the request may proceed. Chain-only
 * endpoints apply this FIRST, then requireFeature("multi_branch")
 * for the module switch.
 */
export async function requireDepartmentStoreTenant(
  session: SessionClaims,
): Promise<NextResponse | null> {
  if (await tenantDepartmentStoreAllowed(session.tenantId)) return null;
  return NextResponse.json(
    {
      error:
        "This module is part of the department-store chain suite and is not available for this business",
      code: "FEATURE_DISABLED",
    },
    { status: 403 },
  );
}

/**
 * Retail-family gate for shared people/shop endpoints (166, Phase 3
 * People/Shop) — the shift roster serves both the bakery and the
 * department-store chain, so either business type passes; a retail
 * or restaurant tenant gets a 403 with code FEATURE_DISABLED.
 */
export async function requireBakeryOrDepartmentTenant(
  session: SessionClaims,
): Promise<NextResponse | null> {
  if (await tenantBakeryAllowed(session.tenantId)) return null;
  if (await tenantDepartmentStoreAllowed(session.tenantId)) return null;
  return NextResponse.json(
    {
      error:
        "This module is part of the bakery and department-store suite and is not available for this business",
      code: "FEATURE_DISABLED",
    },
    { status: 403 },
  );
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** A required, non-empty trimmed string, or null. */
export function reqString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

/** An optional string (empty/null clears), or undefined when malformed. */
export function optString(value: unknown, max = 2000): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

export function optBool(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : undefined;
}

export function reqBool(value: unknown, fallback: boolean): boolean | null {
  if (value === undefined) return fallback;
  return typeof value === "boolean" ? value : null;
}

/** Non-negative integer field; fallback when absent, null when malformed. */
export function optInt(
  value: unknown,
  fallback: number,
  min = 0,
  max = 1_000_000,
): number | null {
  if (value === undefined || value === null) return fallback;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  ) {
    return value;
  }
  return null;
}

/** A percentage as numeric (0 < p <= 100 unless allowZero), or null. */
export function optPercent(
  value: unknown,
  allowZero = false,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 100) return null;
  if (!allowZero && value === 0) return null;
  return value;
}

/** Optional ISO timestamp string -> Date-safe string, or null/undefined. */
export function optTimestamp(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Append an audit_log row inside the caller's tenant transaction. */
export async function audit(
  client: PoolClient,
  session: SessionClaims,
  action: string,
  entityType: string,
  entityId: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (tenant_id, actor_user_id, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      session.tenantId,
      session.userId,
      action,
      entityType,
      entityId,
      JSON.stringify(details),
    ],
  );
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}
