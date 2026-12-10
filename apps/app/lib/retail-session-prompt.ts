// Session gate rules (owner Dec 10: "Later wala button ku
// araha h without session on kiye day ya session start kiye
// bgr punching ni honi chahye start"). There is NO "Later —
// continue punching" any more: while today's session is not
// open (never opened, or closed), the session popup blocks
// the counter — Classic and Cards alike — until the session
// is opened (opening float, Rs 0 allowed) or re-opened.
// Session ON never pops up; the header pill is enough.
// Unknown state (still loading / offline fetch failed) does
// not trap the till — the gate applies once the server has
// actually said the session is not open.

export type CashSessionPromptState = "not_open" | "open" | "closed" | null;

/** Punching is blocked until the session is open. */
export function sessionBlocksPunching(
  state: CashSessionPromptState,
): boolean {
  return state === "not_open" || state === "closed";
}

/** Tapping the header pill only does something when there is
 * something to do (open / re-open / retry load). Session ON:
 * no popup. */
export function shouldOpenSessionPopupFromPill(
  state: CashSessionPromptState,
): boolean {
  return state !== "open";
}
