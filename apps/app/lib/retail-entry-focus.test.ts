import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyActiveElement,
  shouldReclaimEntryFocus,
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
