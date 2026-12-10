import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sessionBlocksPunching,
  shouldOpenSessionPopupFromPill,
} from "./retail-session-prompt.ts";

test("punching blocked until session open — no Later escape", () => {
  // Never opened today: blocked.
  assert.equal(sessionBlocksPunching("not_open"), true);
  // Closed (day close done): blocked until re-opened.
  assert.equal(sessionBlocksPunching("closed"), true);
  // Session ON: punching free, popup never shows.
  assert.equal(sessionBlocksPunching("open"), false);
  // Unknown (loading / offline): do not trap the till.
  assert.equal(sessionBlocksPunching(null), false);
});

test("header pill never opens popup while session is ON", () => {
  assert.equal(shouldOpenSessionPopupFromPill("open"), false);
  assert.equal(shouldOpenSessionPopupFromPill("not_open"), true);
  assert.equal(shouldOpenSessionPopupFromPill("closed"), true);
  assert.equal(shouldOpenSessionPopupFromPill(null), true);
});
