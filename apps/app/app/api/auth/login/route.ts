import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { authLookup } from "@asantech/db";
import {
  createSessionToken,
  resolveUserRole,
  setSessionCookie,
} from "@/lib/auth";
import {
  SINGLE_LOGIN_MESSAGE,
  claimActiveSessionForTenant,
  fetchActiveSessionHolderForTenant,
  forceClaimActiveSessionForTenant,
  newSessionId,
  shouldAutoTakeover,
} from "@/lib/active-session";
import {
  ownMachineAddresses,
  serverLoginPlaceAllowed,
  serverLoginPlaceFromRequest,
  serverLoginRefusal,
} from "@/lib/server-account";

// POST /api/auth/login — email + password.
// The credential row is fetched through the SECURITY DEFINER auth_lookup()
// function (the only cross-tenant read in the system); everything after
// this point is tenant-scoped. The password itself is never stored or
// logged — only its bcrypt hash lives in user_credentials.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    email?: unknown;
    password?: unknown;
    remember?: unknown;
    force?: unknown;
  } | null;
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const remember = body?.remember === true;
  // "End the other session and sign in here" (owner Dec 31,
  // 2026): honoured ONLY below, after the password has been
  // proven and the tenant / server-place gates have passed —
  // a wrong password can never end the holder's session.
  const force = body?.force === true;
  if (!email || !password) {
    return NextResponse.json(
      { error: "Username and password are required" },
      { status: 400 },
    );
  }

  const user = await authLookup(email);
  // Same message for unknown email and wrong password (no user enumeration).
  if (!user || !user.password_hash) {
    return NextResponse.json(
      { error: "Invalid username or password" },
      { status: 401 },
    );
  }
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) {
    return NextResponse.json(
      { error: "Invalid username or password" },
      { status: 401 },
    );
  }

  // Phase 10 (M16): a suspended/closed tenant is refused at the door —
  // checked only AFTER the password, so this message can never be used
  // to probe whether an account exists. The storefront is dark for the
  // same tenant (storefront_lookup resolves 'active' tenants only).
  if (user.tenant_status !== "active") {
    return NextResponse.json(
      {
        error:
          user.tenant_status === "suspended"
            ? "Your restaurant's account is suspended — please contact AsanTech support to reactivate it."
            : "Your restaurant's account is closed — please contact AsanTech support.",
        code: "ACCOUNT_SUSPENDED",
        tenantStatus: user.tenant_status,
      },
      { status: 403 },
    );
  }

  // Server account place gate (owner Dec 31, 2026; migration 268):
  // the Server account signs in ONLY inside the offline app on the
  // main computer itself. The live web and counter computers (which
  // reach the main computer over the LAN, never as a bare loopback
  // request) are refused here — after the password check, so the
  // message can never probe whether the account exists, and before
  // the single-login claim, so a refused try never takes the
  // account over. Normal accounts never enter this branch.
  const isServerAccount = user.is_server_account === true;
  if (isServerAccount) {
    const place = serverLoginPlaceFromRequest((name) => req.headers.get(name));
    const own = ownMachineAddresses();
    if (!serverLoginPlaceAllowed(place, own)) {
      return NextResponse.json(
        { error: serverLoginRefusal(place, own), code: "SERVER_ACCOUNT_PLACE" },
        { status: 403 },
      );
    }
  }

  // Role claim for API role-gating (lib/api.ts requireRole): resolved
  // once here, inside the user's own tenant under RLS, so gated routes
  // never need a per-request lookup for tokens issued from now on.
  const role = await resolveUserRole(user.tenant_id, user.user_id);

  // One account, one active login (owner Dec 15, 2026): claim the
  // account for this device. Another fresh session (web or the
  // offline sync device) holding it refuses this login in plain
  // English; a stale holder (unseen 30 minutes) is taken over.
  // With force (the password above already proven — the login
  // page's "End the other session and sign in here"), the holder
  // row is replaced at once: the classic trap was the owner's
  // OWN machine after an Update, where the old session stayed
  // fresh and the new tab read as "another device".
  const sessionId = newSessionId();
  const claimArgs = {
    tenantId: user.tenant_id,
    userId: user.user_id,
    sessionId,
    source: "web" as const,
    deviceLabel: (req.headers.get("user-agent") || "").slice(0, 160) || null,
  };
  let claimed = force
    ? await forceClaimActiveSessionForTenant(claimArgs)
    : await claimActiveSessionForTenant(claimArgs);
  if (!claimed) {
    // Dead-holder auto-takeover (owner Dec 31, 2026): the claim
    // above refuses while the holder is inside the 30-minute
    // takeover window — but a holder whose heartbeat has been
    // silent past the PRESENCE window is not a live login at
    // all (every live app beats every minute; this is a tab or
    // app that closed without signing out, its row left
    // behind). It has no right to wall the account holder out:
    // the password is already proven and every gate above has
    // passed, so take the account over at once. A holder that
    // IS presence-fresh is genuinely open somewhere — it keeps
    // the 409 below, and the login page's explicit takeover
    // button remains the road in for that case.
    const holder = await fetchActiveSessionHolderForTenant({
      tenantId: user.tenant_id,
      userId: user.user_id,
    }).catch(() => null);
    if (holder && shouldAutoTakeover(holder.lastSeenAtMs, Date.now())) {
      claimed = await forceClaimActiveSessionForTenant(claimArgs);
    }
  }
  if (!claimed) {
    return NextResponse.json(
      { error: SINGLE_LOGIN_MESSAGE, code: "ALREADY_LOGGED_IN" },
      { status: 409 },
    );
  }

  // (Owner Jan 1 2027, item 5) The Server account is a machine
  // account, not a person: its sign-in is always the long
  // (30-day) remembered one, whatever the form sent, so the
  // Server tab on the main computer is found already signed in
  // when the software opens — the tab remembers its login on
  // that machine alone. Every other account keeps the form's
  // own remember choice exactly as before.
  const effectiveRemember = remember || isServerAccount;

  const token = await createSessionToken({
    userId: user.user_id,
    tenantId: user.tenant_id,
    role,
    sessionId,
    remember: effectiveRemember,
    serverAccount: isServerAccount,
  });
  await setSessionCookie(token, effectiveRemember);
  return NextResponse.json({
    ok: true,
    tenantId: user.tenant_id,
  });
}
