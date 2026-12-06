import type { KeyboardEvent } from "react";

// Owner order (Dec 3, 2026 ~21:48 PKT): "kisi form mn chezain likh
// raha hu to enter sy next field m jay cursor ... jasy ham ny kkr
// pos m kia tha tab waly key sy jta h bydefault but ham ny enter sy
// b wo krna h" — in FORMS, Enter moves the cursor to the next field
// (the Tab behaviour), and Enter on the last field saves.
//
// One shared mechanism for every retail data-entry form/pop-up:
// attach `handleEnterToNextField` to the <form> (or form container)
// onKeyDown. Rules:
//   - Enter in a text/number/date/select field → focus the next
//     usable field in DOM (visual) order, skipping disabled,
//     read-only and hidden fields (collapsed sections).
//   - Enter on the last field → save: the onLastField callback when
//     given, else the form's requestSubmit(), else a
//     [data-enter-submit] button inside the container.
//   - Textareas keep Enter = newline; buttons keep Enter = activate.
//   - A field's own Enter handler that preventDefaults is always
//     respected — this handler never double-acts.
//   - A field/region marked data-enter-next="off" opts out.
// NEVER attach this to the counter surface itself — the
// counter's Enter and shortcut semantics are separate (owner
// guardrail Dec 3 ~21:49: Classic/Cards shortcut keys must not
// be disturbed). (Dec 6, owner order) It MAY sit inside the
// counter's modal/pop-up containers (checkout, returns) and
// the purchase counter's entry rows — never on the counter
// root, the entry row, the grid or the rail (those keep their
// bespoke Enter walks). When this handler acts it stops
// propagation, so a form pop-up over the counter can never
// leak an Enter into the counter's key handling.

const EXCLUDED_INPUT_TYPES = new Set([
  "hidden",
  "submit",
  "button",
  "reset",
  "image",
  "file",
]);

/** May Enter on this element mean "next field"? (Pure — unit-tested.) */
export function isEnterNextFieldType(
  tagName: string,
  inputType?: string,
): boolean {
  const tag = tagName.toUpperCase();
  if (tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  return !EXCLUDED_INPUT_TYPES.has((inputType ?? "text").toLowerCase());
}

const FIELD_SELECTOR = [
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]):not([type="file"])',
  "select",
  "textarea",
].join(",");

function isUsableField(el: HTMLElement): boolean {
  const field = el as HTMLInputElement;
  if (field.disabled) return false;
  if (field.readOnly) return false;
  // Hidden (collapsed section / display:none) fields take no focus.
  if (el.getClientRects().length === 0) return false;
  return true;
}

/** Every field Enter can land on inside the container, in DOM order. */
export function collectFormFields(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FIELD_SELECTOR),
  ).filter(isUsableField);
}

/**
 * The shared form onKeyDown handler. Usage:
 *   <form onSubmit={save} onKeyDown={handleEnterToNextField}>
 *   <div onKeyDown={(e) => handleEnterToNextField(e, () => void save())}>
 */
export function handleEnterToNextField(
  e: KeyboardEvent<HTMLElement>,
  onLastField?: () => void,
): void {
  if (e.key !== "Enter") return;
  if (e.defaultPrevented) return;
  if (e.nativeEvent.isComposing) return;
  const target = e.target as HTMLElement;
  if (!(target instanceof HTMLElement)) return;
  if (target.isContentEditable) return;
  if (!isEnterNextFieldType(target.tagName, (target as HTMLInputElement).type))
    return;
  if (target.closest('[data-enter-next="off"]')) return;

  const container = e.currentTarget;
  const fields = collectFormFields(container);
  const next = fields.find(
    (f) =>
      f !== target &&
      (target.compareDocumentPosition(f) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
  );

  e.preventDefault();
  e.stopPropagation();

  if (next) {
    next.focus();
    if (next instanceof HTMLInputElement) {
      try {
        next.select();
      } catch {
        // date/number inputs in some browsers — focus alone is fine.
      }
    }
    return;
  }

  // Last field — save, exactly like clicking the Save button.
  if (onLastField) {
    onLastField();
    return;
  }
  if (container instanceof HTMLFormElement) {
    container.requestSubmit();
    return;
  }
  container.querySelector<HTMLElement>("[data-enter-submit]")?.click();
}
