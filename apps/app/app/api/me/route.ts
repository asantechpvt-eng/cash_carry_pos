import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  clearSessionCookie,
  createSessionToken,
  readSession,
  sessionUserStillValid,
  setSessionCookie,
} from "@/lib/auth";
import {
  SINGLE_LOGIN_MESSAGE,
  activeSessionStillHeld,
  claimActiveSessionForTenant,
  newSessionId,
} from "@/lib/active-session";
import { getTenantFeatures } from "@/lib/features";
import { coerceBusinessType } from "@/lib/business-type";
import { getSubscriptionState } from "@/lib/subscriptions";
import type { SubscriptionBadge } from "@/lib/subscription-types";

// GET /api/me — the signed-in user and their tenant, read under RLS.
export async function GET() {
  const session = await readSession();
  if (!session) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  // Demo fail-closed (owner Dec 27, 2026): after a reset rebuilds
  // the demo tenant, a pre-reset token must read as signed out —
  // never as tenant:null + businessType "restaurant" on a
  // retail/bakery demo. No-op outside demo mode.
  if (!(await sessionUserStillValid(session))) {
    await clearSessionCookie();
    return NextResponse.json(
      { error: "Session expired — please sign in again", code: "STALE_SESSION" },
      { status: 401 },
    );
  }
  // One account, one active login (owner Dec 15, 2026). A claimed
  // token whose registry row is gone (logout elsewhere / owner
  // force logout / stale takeover) is signed out here so the shell
  // returns to the login screen instead of half-working.
  if (session.sessionId) {
    const held = await activeSessionStillHeld({
      tenantId: session.tenantId,
      userId: session.userId,
      sessionId: session.sessionId,
    }).catch(() => true);
    if (!held) {
      return NextResponse.json(
        { error: SINGLE_LOGIN_MESSAGE, code: "ALREADY_LOGGED_IN" },
        { status: 401 },
      );
    }
  } else {
    // Pre-feature token: grandfathered until logout/expiry so
    // nobody working now is locked out mid-shift. Claim the
    // account for this device if it is free (re-issuing the cookie
    // with the session id); if another device already claimed it,
    // this token simply stays grandfathered to its expiry.
    const sessionId = newSessionId();
    const claimed = await claimActiveSessionForTenant({
      tenantId: session.tenantId,
      userId: session.userId,
      sessionId,
      source: "web",
    }).catch(() => false);
    if (claimed) {
      await setSessionCookie(
        await createSessionToken({ ...session, sessionId }),
        session.remember,
      );
    }
  }
  const data = await withTenant(session.tenantId, async (client) => {
    const tenant = await client.query(
      "SELECT id, name, slug, status, plan_name, business_type FROM tenants WHERE id = $1",
      [session.tenantId],
    );
    const user = await client.query(
      `SELECT u.id, u.full_name, u.email, lower(r.name) AS role_name,
              u.branch_id, u.section_id, s.name AS section_name
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN inventory_sections s ON s.id = u.section_id
        WHERE u.id = $1`,
      [session.userId],
    );
    // Whether the caller HAS a PIN at all (never the PIN or its hash).
    // The PIN screen and the Account page use this to offer "Set your
    // PIN" instead of a dead-end verify form (RBAC completion / F2).
    const cred = await client.query<{ pin_set: boolean }>(
      "SELECT pin_hash IS NOT NULL AS pin_set FROM user_credentials WHERE user_id = $1",
      [session.userId],
    );
    const features = await getTenantFeatures(client, session.tenantId);
    // The tenant's current subscription record (016), reduced to the
    // slim badge the shell needs. Derived with the SAME rule the
    // platform uses (lib/subscriptions: Asia/Karachi today, ends_on
    // day itself = expiring/0, expired the day after). WARNING-ONLY
    // by the owner's decision (12 Oct 2026): this summary feeds a
    // non-blocking banner for the owner — no route, gate or flow
    // anywhere reads subscription state to refuse anything.
    const subState = await getSubscriptionState(client, session.tenantId);
    const subscription: SubscriptionBadge | null = subState.current
      ? {
          planName: subState.current.planName,
          status: subState.current.status,
          daysRemaining: subState.current.daysRemaining,
          endsOn: subState.current.endsOn,
        }
      : null;
    return {
      tenant: tenant.rows[0] ?? null,
      user: user.rows[0] ?? null,
      pinSet: cred.rows[0]?.pin_set ?? false,
      features,
      subscription,
    };
  });
  // Phase 10 (M16): an already-signed-in session of a tenant that has
  // since been suspended can still read /api/me — and sees exactly that
  // state here (tenant.status + the convenience flag). New logins are
  // refused in /api/auth/login.
  const { role_name: userRole, ...user } = data.user ?? {
    role_name: undefined,
  };
  return NextResponse.json({
    tenant: data.tenant,
    // The tenant's business type (035) — the shell gates the retail
    // pack and the restaurant-only modules on this FIRST, ahead of
    // the feature set below. Coerced so an unknown value can only
    // ever read as "restaurant".
    businessType: coerceBusinessType(data.tenant?.business_type),
    user: data.user ? user : null,
    pinVerified: session.pinVerified,
    pinSet: data.pinSet,
    // The caller's role (DB truth; the shell uses it only cosmetically
    // to hide nav entries whose APIs would 403 — the API gate itself
    // never trusts the client).
    role: userRole ?? session.role ?? null,
    // The tenant's effective feature set (013, platform-controlled;
    // absence-means-enabled). The shell hides disabled modules
    // cosmetically — requireFeature is the real gate.
    features: data.features,
    // Current subscription summary — attached for the OWNER only
    // (same disclosure rule as GET /api/settings/subscription);
    // every other role gets null and never sees the warning banner.
    subscription: userRole === "owner" ? data.subscription : null,
    tenantStatus: data.tenant?.status ?? null,
    suspended: data.tenant?.status !== undefined && data.tenant?.status !== "active",
  });
}
