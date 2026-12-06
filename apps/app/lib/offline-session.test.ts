// Unit tests for the offline-sync session placement rule
// (lib/offline-session.ts, Oct 23 2026): a queued sale re-homes to
// the same cashier's open session on the branch when its own
// session has closed — it is never stranded, and never moved
// across cashiers or branches.
// Run: node --test lib/offline-session.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideOfflineSession } from "./offline-session.ts";

test("open session: proceed untouched", () => {
  assert.deepEqual(
    decideOfflineSession({
      opSessionOpenedBy: "u1",
      opSessionStatus: "open",
      openSessionForUser: { id: "s-other" },
    }),
    { kind: "proceed" },
  );
});

test("closed session + same cashier has an open one: re-home", () => {
  assert.deepEqual(
    decideOfflineSession({
      opSessionOpenedBy: "u1",
      opSessionStatus: "closed",
      openSessionForUser: { id: "s-live" },
    }),
    { kind: "rehome", toSessionId: "s-live" },
  );
});

test("closed session + no open session for the cashier: refusal stands", () => {
  assert.deepEqual(
    decideOfflineSession({
      opSessionOpenedBy: "u1",
      opSessionStatus: "closed",
      openSessionForUser: null,
    }),
    { kind: "refuse" },
  );
});
