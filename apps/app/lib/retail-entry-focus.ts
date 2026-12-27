// Till entry/search focus guard (owner Dec 25, 2026 video:
// owner session mein Classic till ke "Scan barcode or search
// by name" field par click ke bawajood cursor nahi aa raha
// tha, typing nahi ho rahi thi — screen atakti hui lagi).
//
// Code audit (Dec 25): the entry/search inputs themselves are
// plain autoFocus fields — no disabled/readOnly, no overlay,
// no focus-stealing handler anywhere in the till. What CAN
// happen on a busy shop PC is the field losing focus to
// NOTHING (document.body) — a swallowed click, a transient
// blur while the renderer is loaded — after which keystrokes
// go nowhere and the cashier sees a dead search box.
//
// The guard is deliberately narrow so it can never fight the
// cashier: focus is reclaimed ONLY when nothing meaningful
// holds it (active element is body / null) AND no popup,
// panel or gate owns the screen. Focus sitting in ANY other
// field, button, select or editable element is left exactly
// where the cashier put it.

export type ActiveElementKind =
  | "entry"
  | "field"
  | "button"
  | "select"
  | "editable"
  | "none";

/** The minimal structural shape of an element the classifier
 *  reads — the real active element satisfies it, and tests
 *  can pass plain objects. */
export interface ActiveElementLike {
  tagName?: string;
  isContentEditable?: boolean;
}

/** Classify what currently holds focus. `activeEl` is
 *  document.activeElement (or null); `entryEl` is the till's
 *  own entry/search input. */
export function classifyActiveElement(
  activeEl: ActiveElementLike | null,
  entryEl: ActiveElementLike | null,
): ActiveElementKind {
  if (!activeEl) return "none";
  if (entryEl && activeEl === entryEl) return "entry";
  const tag = (activeEl.tagName ?? "").toUpperCase();
  if (tag === "BODY" || tag === "HTML") return "none";
  if (activeEl.isContentEditable) return "editable";
  if (tag === "INPUT" || tag === "TEXTAREA") return "field";
  if (tag === "SELECT") return "select";
  if (tag === "BUTTON" || tag === "A") return "button";
  return "none";
}

export interface EntryFocusSnapshot {
  activeKind: ActiveElementKind;
  /** A popup / panel / dialog owns the screen right now. */
  popupOpen: boolean;
  /** The session gate or the idle lock covers the till. */
  gateBlocking: boolean;
  /** Focus sits INSIDE a dialog (owner Dec 27, 2026: the
   *  Shift Close popup's counted-cash field would not take
   *  the cursor — click and typing dead). The label-scan
   *  popupOpen check reads aria-labels; a dialog it does not
   *  know (the Shift Close popup among them, whenever the
   *  label list and the open popup disagree for a frame) left
   *  the guard free to treat focus on a plain dialog element
   *  as "nowhere" and yank it back to the till entry field —
   *  the popup's field could never hold the cursor. This flag
   *  is structural instead: focus inside ANY dialog element
   *  is a real focus holder, whatever the element is, and is
   *  never reclaimed. */
  activeInsideDialog?: boolean;
}

/** Structural dialog check: the element itself can answer it
 *  (tests pass plain objects with a stub). */
export interface DialogProbeLike {
  closest?: ((selectors: string) => unknown) | null;
}

export function elementInsideDialog(el: DialogProbeLike | null): boolean {
  if (!el || typeof el.closest !== "function") return false;
  try {
    return el.closest('[role="dialog"], [role="alertdialog"]') != null;
  } catch {
    return false;
  }
}

/** Reclaim the entry/search focus only when it has fallen to
 *  nowhere and nothing else owns the screen. */
export function shouldReclaimEntryFocus(s: EntryFocusSnapshot): boolean {
  if (s.popupOpen || s.gateBlocking || s.activeInsideDialog) return false;
  return s.activeKind === "none";
}

export interface EntryFocusWatchdogSnapshot extends EntryFocusSnapshot {
  /** The app window itself holds OS focus (a blur to another
   *  app must never be "repaired" by yanking focus back). */
  windowFocused: boolean;
  /** The pointer is currently held down (a drag / text
   *  selection in progress — never interrupt it). */
  pointerHeld: boolean;
}

/** Watchdog decision (owner Dec 27, 2026 video: the Dec 25
 *  focusout guard was not enough — on his PC the Classic entry
 *  field's cursor would not activate AT ALL, click after click;
 *  the screen also kept refreshing under the big sync). The
 *  focusout guard only fires when focus LEAVES an element; a
 *  click that never lands (swallowed while the renderer is
 *  busy), a field node replaced mid-click, or a recovery
 *  reload produces no focusout to react to, so the box stayed
 *  dead. The watchdog re-checks on a short interval with the
 *  same narrow rule as the guard — focus sitting NOWHERE, no
 *  popup/gate, window focused, pointer not held — and only
 *  then puts the cursor back in the entry/search field. Any
 *  real focus holder is never fought, exactly like the guard. */
export function shouldWatchdogReclaimEntryFocus(
  s: EntryFocusWatchdogSnapshot,
): boolean {
  if (!s.windowFocused || s.pointerHeld) return false;
  return shouldReclaimEntryFocus(s);
}

/** Click insurance decision: after a click on the entry/search
 *  field itself, focus it explicitly ONLY when the click did
 *  not already land focus there (a prevented or swallowed
 *  mousedown leaves the field unfocused even though the click
 *  event still fires). When the field already holds focus the
 *  click is left completely alone, so an ordinary click never
 *  resets the caret or the selection. */
export function shouldFocusEntryAfterClick(
  activeEl: ActiveElementLike | null,
  entryEl: ActiveElementLike | null,
): boolean {
  if (!entryEl) return false;
  return activeEl !== entryEl;
}
