// Popup arrow-key button navigation (owner Dec 8, 2026 ~21:41,
// Holding popup screenshot: "in arrow sy ye button control kr
// skyn or enter krny sy wo select hojay buton like side arrow
// sy resume button pr ja k enter press kru to resume ho jay" +
// "isi trha baki popup mn b hona chahye" — arrow keys move
// between a popup's buttons, Enter selects, in EVERY popup).
// Pure index math lives here so it is unit-testable; the DOM
// wiring is PopupArrowKeys in app/components/ui.tsx.

export const POPUP_ARROW_KEYS = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
] as const;

export function isPopupArrowKey(key: string): boolean {
  return (POPUP_ARROW_KEYS as readonly string[]).includes(key);
}

/**
 * Next button index for an arrow press inside a popup.
 * Right/Down move forward, Left/Up move back, wrapping at both
 * ends so the cashier can cycle View → Resume → Discard → × →
 * View without ever getting stuck. `current` is -1 when no
 * popup button is focused yet: forward lands on the first
 * button, back lands on the last. Returns -1 when there are no
 * buttons to move between.
 */
export function popupArrowStep(
  current: number,
  count: number,
  key: string,
): number {
  if (count <= 0) return -1;
  const forward = key === "ArrowRight" || key === "ArrowDown";
  const back = key === "ArrowLeft" || key === "ArrowUp";
  if (!forward && !back) return current;
  if (current < 0 || current >= count) return forward ? 0 : count - 1;
  return forward
    ? (current + 1) % count
    : (current - 1 + count) % count;
}

/**
 * The popup's × chip is reachable by arrows like any button,
 * but it is never the button a popup opens focused on — the
 * first real action is. Matches DialogCloseButton's aria-label
 * ("Close", "Close retrieve", …) and a bare ✕/× glyph.
 */
export function isPopupCloseButton(
  ariaLabel: string | null,
  text: string,
): boolean {
  const t = text.trim();
  if (t === "✕" || t === "×" || t === "✖") return true;
  // Icon-only chip with no glyph text. A real action button
  // that merely starts with "Close" (e.g. "Close day") has
  // visible text and stays a normal default candidate.
  return t === "" && !!ariaLabel && /^close\b/i.test(ariaLabel.trim());
}
