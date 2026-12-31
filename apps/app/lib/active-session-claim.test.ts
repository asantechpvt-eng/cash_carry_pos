// Claim-logic tests for one-account-one-login (owner Dec 15 + 19).
// The decision core (lib/active-session-core.ts) is the same rule
// the claim SQL enforces atomically per user row; these tests pin
// the rule itself: owner + Counter 1 + Counter 2 together, the
// same account refused elsewhere (409), stale takeover, and a
// force-logged-out token no longer held. The SQL atomicity itself
// still needs a staging DB drive — see REPORT-F baaki list.
// Run: node --test --import ./test-loader.mjs lib/active-session-claim.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRESENCE_FRESH_MINUTES,
  STALE_AFTER_MINUTES,
  decideClaim,
  isHolderStale,
  isPresenceFresh,
  sessionStillHeld,
  shouldAutoTakeover,
  type ActiveSessionHolder,
} from "./active-session-core.ts";

const NOW = Date.parse("2026-12-19T00:30:00+05:00");
const MIN = 60_000;

/** Per-user holder registry, mirroring user_active_sessions
 *  (one row per user_id): claim applies decideClaim to that
 *  user's row only — other users are never touched. */
function makeRegistry() {
  const holders = new Map<string, ActiveSessionHolder>();
  return {
    holders,
    claim(userId: string, sessionId: string, nowMs: number) {
      const decision = decideClaim({
        holder: holders.get(userId) ?? null,
        sessionId,
        nowMs,
      });
      if (decision.allowed) {
        holders.set(userId, { sessionId, lastSeenAtMs: nowMs });
      }
      return decision;
    },
    release(userId: string, sessionId: string) {
      if (holders.get(userId)?.sessionId === sessionId) {
        holders.delete(userId);
      }
    },
    forceLogout(userId: string) {
      holders.delete(userId);
    },
  };
}

test("owner + Counter 1 + Counter 2 sign in together, no clash", () => {
  const reg = makeRegistry();
  assert.deepEqual(reg.claim("owner", "s-owner", NOW), {
    allowed: true,
    reason: "free",
  });
  assert.deepEqual(reg.claim("counter1", "s-c1", NOW), {
    allowed: true,
    reason: "free",
  });
  assert.deepEqual(reg.claim("counter2", "s-c2", NOW), {
    allowed: true,
    reason: "free",
  });
  // All three still hold their own account afterwards.
  assert.equal(
    sessionStillHeld({ holder: reg.holders.get("owner")!, sessionId: "s-owner" }),
    true,
  );
  assert.equal(
    sessionStillHeld({ holder: reg.holders.get("counter1")!, sessionId: "s-c1" }),
    true,
  );
  assert.equal(
    sessionStillHeld({ holder: reg.holders.get("counter2")!, sessionId: "s-c2" }),
    true,
  );
});

test("same account on another system while fresh: refused (409 path)", () => {
  const reg = makeRegistry();
  reg.claim("counter2", "s-counter-pc", NOW);
  // Counter 2 account also opened on the main PC a minute later.
  const second = reg.claim("counter2", "s-main-pc", NOW + MIN);
  assert.deepEqual(second, { allowed: false, reason: "already-logged-in" });
  // The first holder is untouched by the refused login.
  assert.equal(reg.holders.get("counter2")?.sessionId, "s-counter-pc");
  assert.equal(
    sessionStillHeld({
      holder: reg.holders.get("counter2")!,
      sessionId: "s-counter-pc",
    }),
    true,
  );
});

test("same session re-claiming is allowed (heartbeat / re-login same device)", () => {
  const reg = makeRegistry();
  reg.claim("counter1", "s-c1", NOW);
  assert.deepEqual(reg.claim("counter1", "s-c1", NOW + 5 * MIN), {
    allowed: true,
    reason: "same-session",
  });
});

test("stale holder (>30 min unseen) is taken over; exactly 30 min is not", () => {
  const holder = { sessionId: "s-old", lastSeenAtMs: NOW };
  assert.equal(isHolderStale(holder, NOW + STALE_AFTER_MINUTES * MIN), false);
  assert.equal(
    isHolderStale(holder, NOW + STALE_AFTER_MINUTES * MIN + 1),
    true,
  );
  const reg = makeRegistry();
  reg.claim("counter2", "s-old", NOW);
  const takeover = reg.claim(
    "counter2",
    "s-new",
    NOW + (STALE_AFTER_MINUTES + 1) * MIN,
  );
  assert.deepEqual(takeover, { allowed: true, reason: "stale-takeover" });
  // The old token is now dead: its next API call must answer 401.
  assert.equal(
    sessionStillHeld({ holder: reg.holders.get("counter2")!, sessionId: "s-old" }),
    false,
  );
});

test("logout releases at once; force logout kills the old token", () => {
  const reg = makeRegistry();
  reg.claim("counter1", "s-c1", NOW);
  reg.release("counter1", "s-c1");
  assert.deepEqual(reg.claim("counter1", "s-c1-new", NOW + MIN), {
    allowed: true,
    reason: "free",
  });

  reg.claim("counter2", "s-c2", NOW);
  reg.forceLogout("counter2");
  assert.equal(
    sessionStillHeld({ holder: reg.holders.get("counter2") ?? null, sessionId: "s-c2" }),
    false,
  );
  // After force logout the account can sign in again immediately.
  assert.equal(reg.claim("counter2", "s-c2-again", NOW + MIN).allowed, true);
});

test("one account's clash never blocks the other two accounts", () => {
  const reg = makeRegistry();
  reg.claim("owner", "s-owner", NOW);
  reg.claim("counter1", "s-c1", NOW);
  reg.claim("counter2", "s-c2", NOW);
  // Counter 2 clash elsewhere is refused...
  assert.equal(reg.claim("counter2", "s-other", NOW + MIN).allowed, false);
  // ...while owner and Counter 1 keep working / re-claiming.
  assert.equal(reg.claim("owner", "s-owner", NOW + MIN).allowed, true);
  assert.equal(reg.claim("counter1", "s-c1", NOW + MIN).allowed, true);
});

test("presence: connected means heartbeat within minutes, never the 30-min takeover rule (owner Dec 31 photo)", () => {
  // The owner's exact case: last seen 7:27, looked at after the
  // server had been running since 7:39 — the account was signed
  // in nowhere, yet the old rule showed it green for 30 minutes.
  const lastSeen = Date.parse("2026-12-31T07:27:00+05:00");
  const lookedAt = Date.parse("2026-12-31T07:45:00+05:00");
  assert.equal(isPresenceFresh(lastSeen, lookedAt), false);
  // A live app heartbeats every minute: 1-2 minutes old is live.
  assert.equal(isPresenceFresh(lastSeen, lastSeen + 1 * MIN), true);
  assert.equal(isPresenceFresh(lastSeen, lastSeen + 2 * MIN), true);
  // Boundary: exactly PRESENCE_FRESH_MINUTES is still fresh, one
  // millisecond past it is not — and the window is far below the
  // takeover staleness rule, which stays untouched.
  assert.equal(
    isPresenceFresh(lastSeen, lastSeen + PRESENCE_FRESH_MINUTES * MIN),
    true,
  );
  assert.equal(
    isPresenceFresh(lastSeen, lastSeen + PRESENCE_FRESH_MINUTES * MIN + 1),
    false,
  );
  assert.ok(PRESENCE_FRESH_MINUTES < STALE_AFTER_MINUTES);
});

test("auto-takeover: presence-dead holder never blocks a proven login; presence-fresh holder does", () => {
  // Leftover row (tab/app closed without sign-out): last beat
  // 18 minutes ago — inside the 30-minute takeover window, far
  // outside the presence window. It must NOT block.
  const leftover = Date.parse("2026-12-31T07:27:00+05:00");
  const now = Date.parse("2026-12-31T07:45:00+05:00");
  assert.equal(shouldAutoTakeover(leftover, now), true);
  // Genuinely live holder (beat a minute ago): keeps blocking —
  // the single-login rule and the explicit takeover button own
  // that case.
  assert.equal(shouldAutoTakeover(now - 1 * MIN, now), false);
  assert.equal(shouldAutoTakeover(now - PRESENCE_FRESH_MINUTES * MIN, now), false);
  assert.equal(shouldAutoTakeover(now - PRESENCE_FRESH_MINUTES * MIN - 1, now), true);
  // No holder row at all: nothing to take over (claim already won).
  assert.equal(shouldAutoTakeover(null, now), false);
});
