// Server account (owner Dec 31, 2026; migration 268) — the pure
// rules and the app proxy gate:
//   * login place: only the offline app on the main computer
//     itself may sign the Server account in; the live web and a
//     counter computer over the LAN are refused;
//   * API confinement: a Server-account session gets 403 on the
//     till / sales / settings APIs (and everything else) and may
//     call only its own status/history APIs (+ /api/me, PIN,
//     logout);
//   * normal accounts are completely unaffected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SERVER_API_REFUSAL,
  SERVER_LOGIN_REFUSAL,
  serverAccountApiAllowed,
  serverGateRefuses,
  serverLoginPlaceAllowed,
  serverLoginPlaceFromRequest,
  serverLoginRefusal,
} from "./server-account-core.ts";
import { createSessionToken } from "./auth.ts";
import { proxy } from "../proxy.ts";

process.env.AUTH_SECRET = process.env.AUTH_SECRET || "server-account-test-secret";

test("server login place: main computer offline app is allowed", () => {
  assert.equal(
    serverLoginPlaceAllowed({ offlinePos: true, loopbackHost: true, forwardedFor: false }),
    true,
  );
});

test("server login place: live web is refused (no offline marker)", () => {
  assert.equal(
    serverLoginPlaceAllowed({ offlinePos: false, loopbackHost: true, forwardedFor: false }),
    false,
  );
  assert.equal(
    serverLoginPlaceAllowed({ offlinePos: false, loopbackHost: false, forwardedFor: true }),
    false,
  );
});

test("server login place: a counter computer over the LAN is refused", () => {
  // Counter reaches the main computer over the LAN: the host is
  // the main computer's LAN address, not loopback.
  assert.equal(
    serverLoginPlaceAllowed({ offlinePos: true, loopbackHost: false, forwardedFor: false }),
    false,
  );
  // …and anything that arrived through a proxy hop is not "this
  // very computer" either.
  assert.equal(
    serverLoginPlaceAllowed({ offlinePos: true, loopbackHost: true, forwardedFor: true }),
    false,
  );
});

test("server login place: header reading matches the offline recovery pattern", () => {
  const place = serverLoginPlaceFromRequest(
    (name) =>
      ({ host: "127.0.0.1:3000", "x-forwarded-for": null })[name] ?? null,
    { OFFLINE_POS: "1" },
  );
  assert.deepEqual(place, {
    offlinePos: true,
    loopbackHost: true,
    forwardedFor: false,
    remoteAddress: null,
  });
  const lan = serverLoginPlaceFromRequest(
    (name) =>
      ({ host: "192.168.1.10:3000", "x-forwarded-for": null })[name] ?? null,
    { OFFLINE_POS: "1" },
  );
  assert.equal(serverLoginPlaceAllowed(lan), false);
});

test("server login place: gate-stamped address decides over the Host header", () => {
  const headers = (remoteAddress: string | null) => (name: string) =>
    ({ host: "127.0.0.1:3100", "x-forwarded-for": null, "x-cc-remote-address": remoteAddress })[name] ?? null;
  // A counter cannot make itself local by claiming a loopback
  // Host: the gate saw its real LAN address.
  const counter = serverLoginPlaceFromRequest(headers("192.168.1.44"), { OFFLINE_POS: "1" });
  assert.equal(serverLoginPlaceAllowed(counter, ["192.168.1.10"]), false);
  assert.match(serverLoginRefusal(counter, ["192.168.1.10"]), /came from another computer/);
  // The same machine addressing its own server by its own LAN
  // address (standalone test setup) is the main computer.
  const ownLan = serverLoginPlaceFromRequest(headers("192.168.1.10"), { OFFLINE_POS: "1" });
  assert.equal(serverLoginPlaceAllowed(ownLan, ["192.168.1.10"]), true);
  // IPv4-mapped loopback from the local window is local too.
  const loopback = serverLoginPlaceFromRequest(headers("::ffff:127.0.0.1"), { OFFLINE_POS: "1" });
  assert.equal(serverLoginPlaceAllowed(loopback, []), true);
  // The stamped path still requires the machine's own local
  // server marker; the live web never qualifies.
  const live = serverLoginPlaceFromRequest(headers("127.0.0.1"), {});
  assert.equal(serverLoginPlaceAllowed(live, []), false);
  assert.match(serverLoginRefusal(live, []), /did not come through the offline app/);
});

test("server API allowlist: only its own APIs plus me/password/logout", () => {
  for (const p of [
    "/api/server/status",
    "/api/server/sessions",
    "/api/me",
    "/api/auth/password",
    "/api/auth/verify-password",
    "/api/auth/logout",
  ]) {
    assert.equal(serverAccountApiAllowed(p), true, p);
  }
  for (const p of [
    "/api/till/sessions",
    "/api/till/orders",
    "/api/retail/sales",
    "/api/retail/counter",
    "/api/settings/general",
    "/api/retail/settings/offline-sync",
    "/api/retail/users",
    "/api/retail/dashboard",
    "/api/server", // the bare prefix is not an endpoint
    "/api/serverx/status",
  ]) {
    assert.equal(serverAccountApiAllowed(p), false, p);
  }
});

test("server gate: server session refused outside its APIs, normal session never", () => {
  assert.equal(serverGateRefuses({ pathname: "/api/till/sessions", serverAccount: true }), true);
  assert.equal(serverGateRefuses({ pathname: "/api/retail/sales", serverAccount: true }), true);
  assert.equal(serverGateRefuses({ pathname: "/api/settings/general", serverAccount: true }), true);
  assert.equal(serverGateRefuses({ pathname: "/api/server/status", serverAccount: true }), false);
  assert.equal(serverGateRefuses({ pathname: "/api/server/sessions", serverAccount: true }), false);
  // Normal accounts: the gate never fires, on any path.
  assert.equal(serverGateRefuses({ pathname: "/api/till/sessions", serverAccount: false }), false);
  assert.equal(serverGateRefuses({ pathname: "/api/retail/sales", serverAccount: false }), false);
  assert.equal(serverGateRefuses({ pathname: "/api/settings/general", serverAccount: false }), false);
});

test("server messages are plain English", () => {
  assert.equal(
    SERVER_LOGIN_REFUSAL,
    "The Server account can only sign in on the main computer, in the offline app.",
  );
  assert.equal(SERVER_API_REFUSAL, "The Server account can only use the Server page.");
});

async function fakeRequest(pathname: string, token?: string) {
  return {
    cookies: {
      get: (name: string) =>
        name === "asantech_session" && token ? { value: token } : undefined,
    },
    nextUrl: { pathname },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

test("proxy: server token gets 403 on till/sales/settings, passes on its own APIs", async () => {
  const serverToken = await createSessionToken({
    userId: "00000000-0000-0000-0000-000000000001",
    tenantId: "00000000-0000-0000-0000-000000000002",
    pinVerified: true,
    role: "server",
    sessionId: null,
    serverAccount: true,
  });
  for (const p of ["/api/till/sessions", "/api/retail/sales", "/api/settings/general", "/api/retail/dashboard"]) {
    const res = await proxy(await fakeRequest(p, serverToken));
    assert.ok(res, `expected a response for ${p}`);
    assert.equal(res.status, 403, p);
    assert.equal(JSON.parse(res.body).error, SERVER_API_REFUSAL);
  }
  for (const p of ["/api/server/status", "/api/server/sessions", "/api/me", "/api/auth/logout"]) {
    const res = await proxy(await fakeRequest(p, serverToken));
    assert.equal(res, undefined, `expected pass-through for ${p}`);
  }
});

test("proxy: normal account token passes everywhere (unchanged behaviour)", async () => {
  const ownerToken = await createSessionToken({
    userId: "00000000-0000-0000-0000-000000000003",
    tenantId: "00000000-0000-0000-0000-000000000002",
    pinVerified: true,
    role: "owner",
    sessionId: null,
  });
  for (const p of ["/api/till/sessions", "/api/retail/sales", "/api/settings/general"]) {
    const res = await proxy(await fakeRequest(p, ownerToken));
    assert.equal(res, undefined, p);
  }
  // No cookie / bad cookie: pass-through — the route's own
  // requireSession stays the auth authority.
  assert.equal(await proxy(await fakeRequest("/api/till/sessions")), undefined);
  assert.equal(await proxy(await fakeRequest("/api/till/sessions", "not-a-jwt")), undefined);
});

test("migration 268: flag column, auth_lookup column and schema_version entry", () => {
  const sql = readFileSync(
    new URL("../../../infra/db/init/268_server_account.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /ADD COLUMN IF NOT EXISTS is_server_account boolean NOT NULL DEFAULT false/);
  assert.match(sql, /is_server_account boolean/);
  assert.match(sql, /VALUES \(268,/);
});
