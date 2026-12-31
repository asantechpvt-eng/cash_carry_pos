// Tests for counter auto sign-in after a main-computer IP change
// (owner Dec 19). Every guard fails closed to the prefilled form:
// owner/main never auto sign-in, a live session is never clashed
// with, and a wrong password / 409 never loops.
// Run: node --test --import ./test-loader.mjs lib/counter-auto-signin.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoSignInFailedKey,
  decideCounterAutoSignIn,
  isLanMainHostname,
} from "./counter-auto-signin.ts";

const READY = {
  hasBridge: true,
  role: "counter",
  hostname: "192.168.1.15",
  savedUsername: "counter2",
  savedPassword: "saved-password",
  sessionProbe: "signed-out" as const,
  alreadyAttempted: false,
  failedBefore: false,
  deliberateSignOut: false,
};

test("counter on new main IP, signed out, saved login: auto sign-in fires", () => {
  assert.deepEqual(decideCounterAutoSignIn(READY), { ok: true });
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, hostname: "10.0.0.8" }),
    { ok: true },
  );
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, hostname: "172.16.0.8" }),
    { ok: true },
  );
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, hostname: "main-pc.local" }),
    { ok: true },
  );
});

test("a hand-opened extra tab never auto sign-in (owner Dec 31: another ID signs in there)", () => {
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, tabKind: "extra" }), {
    ok: false,
    reason: "extra-tab",
  });
  // The primary tab keeps the Dec 19 behaviour exactly.
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, tabKind: "primary" }), { ok: true });
  // Older desktop builds mark no tab: legacy behaviour, fires.
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, tabKind: null }), { ok: true });
  assert.deepEqual(decideCounterAutoSignIn({ ...READY }), { ok: true });
});

test("owner / main computer never auto sign-in", () => {
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, role: "main" }), {
    ok: false,
    reason: "not-counter-role",
  });
  // Older desktop app: bridge present but no role reported.
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, role: undefined }), {
    ok: false,
    reason: "not-counter-role",
  });
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, role: null }), {
    ok: false,
    reason: "not-counter-role",
  });
  // Loopback is the main computer itself, even with a counter role.
  for (const hostname of ["localhost", "127.0.0.1", "::1"]) {
    assert.deepEqual(decideCounterAutoSignIn({ ...READY, hostname }), {
      ok: false,
      reason: "not-lan-main-origin",
    });
  }
});

test("public web / no bridge / no saved login: prefill only, as before", () => {
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, hostname: "cashcarry.example.com" }),
    { ok: false, reason: "not-lan-main-origin" },
  );
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, hasBridge: false }), {
    ok: false,
    reason: "no-bridge",
  });
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, savedPassword: "" }), {
    ok: false,
    reason: "no-saved-login",
  });
  assert.deepEqual(decideCounterAutoSignIn({ ...READY, savedUsername: null }), {
    ok: false,
    reason: "no-saved-login",
  });
});

test("live session on this origin: never clash with our own claim", () => {
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, sessionProbe: "signed-in" }),
    { ok: false, reason: "session-alive" },
  );
});

test("main unreachable / probe unknown: do not fire into the dark", () => {
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, sessionProbe: "unreachable" }),
    { ok: false, reason: "session-unknown" },
  );
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, sessionProbe: "unknown" }),
    { ok: false, reason: "session-unknown" },
  );
});

test("one attempt only: wrong password / 409 never loops", () => {
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, alreadyAttempted: true }),
    { ok: false, reason: "already-attempted" },
  );
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, failedBefore: true }),
    { ok: false, reason: "failed-before" },
  );
});

test("deliberate Logout stays logged out (account switch possible)", () => {
  assert.deepEqual(
    decideCounterAutoSignIn({ ...READY, deliberateSignOut: true }),
    { ok: false, reason: "deliberate-sign-out" },
  );
});

test("LAN hostname check boundaries", () => {
  assert.equal(isLanMainHostname("192.168.1.8"), true);
  assert.equal(isLanMainHostname("172.31.255.1"), true);
  assert.equal(isLanMainHostname("172.32.0.1"), false);
  assert.equal(isLanMainHostname("8.8.8.8"), false);
  assert.equal(isLanMainHostname(""), false);
  assert.equal(
    autoSignInFailedKey(" Counter2 "),
    "asantech.autoSignIn.failed.counter2",
  );
});
