import assert from "node:assert/strict";
import { test } from "node:test";
import {
  effectiveSessionState,
  sessionBlocksPunching,
  sessionGateVisible,
  sessionInputBlocked,
  sessionScopeKey,
  shouldOpenSessionPopupFromPill,
} from "./retail-session-prompt.ts";

test("punching blocked until session open — no Later escape", () => {
  assert.equal(sessionGateVisible("not_open"), true);
  assert.equal(sessionGateVisible("closed"), true);
  assert.equal(sessionGateVisible("open"), false);
  // Unknown (loading): NO popup flash…
  assert.equal(sessionGateVisible(null), false);
  assert.equal(sessionBlocksPunching(null), false);
  // …but input is held until confirmed open.
  assert.equal(sessionInputBlocked(null), true);
  assert.equal(sessionInputBlocked("not_open"), true);
  assert.equal(sessionInputBlocked("closed"), true);
  assert.equal(sessionInputBlocked("open"), false);
});

test("verdict only counts for its own branch+counter (flash fix)", () => {
  assert.equal(sessionScopeKey("", 1, false), null);
  const wrongScope = { scope: "none:1", state: "not_open" as const, floatPaisa: 0 };
  assert.equal(effectiveSessionState(wrongScope, null), null);
  const key = sessionScopeKey("branch-1", 1, true);
  assert.equal(key, "branch-1:1");
  assert.equal(effectiveSessionState(wrongScope, key), null);
  assert.equal(sessionGateVisible(effectiveSessionState(wrongScope, key)), false);
  const open = { scope: "branch-1:1", state: "open" as const, floatPaisa: 5000000 };
  assert.equal(effectiveSessionState(open, key), "open");
  const key2 = sessionScopeKey("branch-2", 1, true);
  assert.equal(effectiveSessionState(open, key2), null);
  assert.equal(sessionInputBlocked(effectiveSessionState(open, key2)), true);
  assert.equal(effectiveSessionState(open, sessionScopeKey("branch-1", 2, true)), null);
  assert.equal(sessionScopeKey("", 1, true), "none:1");
  assert.equal(effectiveSessionState(wrongScope, "none:1"), "not_open");
});

test("header pill never opens popup while session is ON", () => {
  assert.equal(shouldOpenSessionPopupFromPill("open"), false);
  assert.equal(shouldOpenSessionPopupFromPill("not_open"), true);
  assert.equal(shouldOpenSessionPopupFromPill("closed"), true);
  assert.equal(shouldOpenSessionPopupFromPill(null), true);
});
