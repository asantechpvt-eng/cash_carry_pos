// Force takeover at login (owner Dec 31, 2026): "already
// logged in on another device" must never lock the account
// holder out of their OWN machine — after an Update the old
// session stayed fresh and the new tab read as a second
// device. The login page now offers "End the other session
// and sign in here" once the password is proven.
//
// The safety rule is ordering: the password is verified
// (bcrypt) BEFORE any force claim can run, and the tenant /
// server-place gates sit between them — a wrong password
// never touches the holder's session. These pins lock that
// order in the route source; the claim SQL itself is proven
// on real PG by the harness (hidden_files/login-takeover-dec31).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const route = readFileSync(
  new URL("../app/api/auth/login/route.ts", import.meta.url),
  "utf8",
);
const activeSession = readFileSync(
  new URL("./active-session.ts", import.meta.url),
  "utf8",
);
const loginClient = readFileSync(
  new URL("../app/login/LoginClient.tsx", import.meta.url),
  "utf8",
);

test("force sirf password sabit honay ke BAAD chalta hai — order pin", () => {
  const bcryptAt = route.indexOf("bcrypt.compare");
  const forceCallAt = route.indexOf("forceClaimActiveSessionForTenant(claimArgs)");
  assert.ok(bcryptAt > -1, "route must verify the password with bcrypt");
  assert.ok(forceCallAt > -1, "route must force-claim on the takeover path");
  assert.ok(
    bcryptAt < forceCallAt,
    "the force claim must come after the password check",
  );
  // The tenant-status and server-place refusals also sit
  // between the password check and the claim.
  const tenantGateAt = route.indexOf("ACCOUNT_SUSPENDED");
  const placeGateAt = route.indexOf("SERVER_ACCOUNT_PLACE");
  assert.ok(bcryptAt < tenantGateAt && tenantGateAt < forceCallAt);
  assert.ok(bcryptAt < placeGateAt && placeGateAt < forceCallAt);
  // force comes from the request body, defaulting off.
  assert.match(route, /const force = body\?\.force === true;/);
});

test("bina force ke purana refusal waisa ka waisa — 409 ALREADY_LOGGED_IN", () => {
  assert.match(route, /claimActiveSessionForTenant\(claimArgs\)/);
  assert.match(route, /code: "ALREADY_LOGGED_IN"/);
  assert.match(route, /status: 409/);
});

test("force claim unconditional hai — holder row replace, stale shart nahi", () => {
  const start = activeSession.indexOf("export async function forceClaimActiveSession(");
  assert.ok(start > -1);
  const body = activeSession.slice(start, start + 2200);
  assert.match(body, /ON CONFLICT \(user_id\) DO UPDATE/);
  assert.doesNotMatch(body, /WHERE user_active_sessions/);
  assert.match(activeSession, /export async function forceClaimActiveSessionForTenant/);
});

test("login page par takeover button — conflict par hi, auto sign-in kabhi force nahi", () => {
  assert.match(loginClient, /End the other session and sign in here/);
  assert.match(loginClient, /code === "ALREADY_LOGGED_IN"/);
  assert.match(loginClient, /setSessionConflict\(true\)/);
  assert.match(loginClient, /force: true/);
  // performLogin defaults the takeover OFF — the saved-login /
  // counter auto sign-in callers pass only three arguments.
  assert.match(loginClient, /forceTakeover = false/);
});

test("dead holder auto-takeover: refused claim ke baad, 409 se pehle, password ke baad", () => {
  // The route must consult the holder and the presence rule
  // between the refused claim and the 409 — and still only
  // after the password proof (the order pin above covers the
  // force call; this one covers the auto path).
  const bcryptAt = route.indexOf("bcrypt.compare");
  const holderAt = route.indexOf("fetchActiveSessionHolderForTenant({");
  const decideAt = route.indexOf("shouldAutoTakeover(holder.lastSeenAtMs, Date.now())");
  const refuseAt = route.indexOf('code: "ALREADY_LOGGED_IN"');
  assert.ok(holderAt > -1, "route must read the holder after a refused claim");
  assert.ok(decideAt > -1, "route must apply shouldAutoTakeover to the holder");
  assert.ok(bcryptAt < holderAt && holderAt < decideAt && decideAt < refuseAt,
    "auto-takeover sits after password proof and before the 409");
});
