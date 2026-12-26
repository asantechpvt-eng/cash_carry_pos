import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyActiveElement,
  shouldFocusEntryAfterClick,
  shouldReclaimEntryFocus,
  shouldWatchdogReclaimEntryFocus,
} from "./retail-entry-focus.ts";

const entry = { tagName: "INPUT" };
const body = { tagName: "BODY" };

test("classifier: entry, other fields, buttons, selects, body", () => {
  assert.equal(classifyActiveElement(entry, entry), "entry");
  assert.equal(classifyActiveElement({ tagName: "INPUT" }, entry), "field");
  assert.equal(classifyActiveElement({ tagName: "TEXTAREA" }, entry), "field");
  assert.equal(classifyActiveElement({ tagName: "SELECT" }, entry), "select");
  assert.equal(classifyActiveElement({ tagName: "BUTTON" }, entry), "button");
  assert.equal(classifyActiveElement({ tagName: "A" }, entry), "button");
  assert.equal(
    classifyActiveElement({ tagName: "DIV", isContentEditable: true }, entry),
    "editable",
  );
  assert.equal(classifyActiveElement(body, entry), "none");
  assert.equal(classifyActiveElement(null, entry), "none");
});

test("reclaim ONLY when focus fell to nowhere and no popup/gate owns the screen", () => {
  // The owner-video case: focus on body, nothing open -> reclaim.
  assert.equal(
    shouldReclaimEntryFocus({ activeKind: "none", popupOpen: false, gateBlocking: false }),
    true,
  );
  // Any real focus holder is never fought.
  for (const kind of ["entry", "field", "button", "select", "editable"] as const) {
    assert.equal(
      shouldReclaimEntryFocus({ activeKind: kind, popupOpen: false, gateBlocking: false }),
      false,
      kind,
    );
  }
  // A popup or the session gate / lock always wins.
  assert.equal(
    shouldReclaimEntryFocus({ activeKind: "none", popupOpen: true, gateBlocking: false }),
    false,
  );
  assert.equal(
    shouldReclaimEntryFocus({ activeKind: "none", popupOpen: false, gateBlocking: true }),
    false,
  );
});

test("watchdog: same narrow rule + window focused + pointer free (owner Dec 27: cursor bilkul active nahi hota tha)", () => {
  const base = {
    activeKind: "none" as const,
    popupOpen: false,
    gateBlocking: false,
    windowFocused: true,
    pointerHeld: false,
  };
  // Focus nowhere, nothing open, window focused, pointer free -> reclaim.
  assert.equal(shouldWatchdogReclaimEntryFocus(base), true);
  // Another app holds OS focus -> never yank.
  assert.equal(
    shouldWatchdogReclaimEntryFocus({ ...base, windowFocused: false }),
    false,
  );
  // A drag / selection is in progress -> never interrupt.
  assert.equal(
    shouldWatchdogReclaimEntryFocus({ ...base, pointerHeld: true }),
    false,
  );
  // Any real focus holder is never fought.
  for (const kind of ["entry", "field", "button", "select", "editable"] as const) {
    assert.equal(
      shouldWatchdogReclaimEntryFocus({ ...base, activeKind: kind }),
      false,
      kind,
    );
  }
  // Popup / gate still win.
  assert.equal(
    shouldWatchdogReclaimEntryFocus({ ...base, popupOpen: true }),
    false,
  );
  assert.equal(
    shouldWatchdogReclaimEntryFocus({ ...base, gateBlocking: true }),
    false,
  );
});

test("click insurance: focus only when the click did not already land focus on the field", () => {
  // Click landed (field is active) -> leave the click alone.
  assert.equal(shouldFocusEntryAfterClick(entry, entry), false);
  // Click swallowed (focus on body / another element) -> focus it now.
  assert.equal(shouldFocusEntryAfterClick(body, entry), true);
  assert.equal(shouldFocusEntryAfterClick(null, entry), true);
  assert.equal(shouldFocusEntryAfterClick({ tagName: "BUTTON" }, entry), true);
  // No field mounted -> nothing to focus.
  assert.equal(shouldFocusEntryAfterClick(body, null), false);
});
