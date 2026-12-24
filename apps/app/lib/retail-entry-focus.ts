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
}

/** Reclaim the entry/search focus only when it has fallen to
 *  nowhere and nothing else owns the screen. */
export function shouldReclaimEntryFocus(s: EntryFocusSnapshot): boolean {
  if (s.popupOpen || s.gateBlocking) return false;
  return s.activeKind === "none";
}
