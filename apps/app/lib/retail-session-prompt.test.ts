import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sessionPromptDismissedKey,
  shouldAutoOpenSessionPrompt,
  shouldOpenSessionPopupFromPill,
} from "./retail-session-prompt.ts";

test("auto prompt only when session not open, not dismissed, first time", () => {
  assert.equal(
    shouldAutoOpenSessionPrompt({
      state: "not_open",
      dismissed: false,
      promptedThisMount: false,
    }),
    true,
  );
  // Session ON / closed / unknown: never pop up.
  for (const state of ["open", "closed", null] as const) {
    assert.equal(
      shouldAutoOpenSessionPrompt({
        state,
        dismissed: false,
        promptedThisMount: false,
      }),
      false,
    );
  }
  // "Later" remembered: no repeat after refresh/reconnect.
  assert.equal(
    shouldAutoOpenSessionPrompt({
      state: "not_open",
      dismissed: true,
      promptedThisMount: false,
    }),
    false,
  );
  // Once per mount even without dismissal.
  assert.equal(
    shouldAutoOpenSessionPrompt({
      state: "not_open",
      dismissed: false,
      promptedThisMount: true,
    }),
    false,
  );
});

test("dismissed key is per day and counter, branch-independent", () => {
  const a = sessionPromptDismissedKey("2026-12-09", 1, "branch-1");
  assert.notEqual(a, sessionPromptDismissedKey("2026-12-10", 1, "branch-1"));
  assert.notEqual(a, sessionPromptDismissedKey("2026-12-09", 2, "branch-1"));
  // Branch resolves async on the counter; key must not change.
  assert.equal(a, sessionPromptDismissedKey("2026-12-09", 1, "branch-2"));
  assert.equal(a, sessionPromptDismissedKey("2026-12-09", 1, ""));
  assert.equal(a, sessionPromptDismissedKey("2026-12-09", 1, null));
});

test("header pill never opens popup while session is ON", () => {
  assert.equal(shouldOpenSessionPopupFromPill("open"), false);
  assert.equal(shouldOpenSessionPopupFromPill("not_open"), true);
  assert.equal(shouldOpenSessionPopupFromPill("closed"), true);
  assert.equal(shouldOpenSessionPopupFromPill(null), true);
});
