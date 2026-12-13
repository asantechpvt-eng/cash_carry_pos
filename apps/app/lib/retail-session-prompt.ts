// Session gate rules (owner Dec 10: "Later wala button ku
// araha h without session on kiye day ya session start kiye
// bgr punching ni honi chahye start"). There is NO "Later —
// continue punching" any more: while today's session is not
// open (never opened, or closed), the session popup blocks
// the counter — Classic and Cards alike — until the session
// is opened (opening float, Rs 0 allowed) or re-opened.
// Session ON never pops up; the header pill is enough.
//
// Flash fix (owner Dec 13 ~22:26: "session on hony k bavjood
// ye ku ajata h phr gaib hota ak br aa k"): the counter mounts
// with branchId "" / counter 1 and fetched the session BEFORE
// the catalog load resolved the real branch. A branch-less
// owner query resolves to a NULL-branch scope, which does not
// see the Branch-1 session row, so the server truthfully said
// "not_open" for that wrong scope — gate up — then the branch
// resolved, the refetch said "open", gate gone. The verdict is
// now scoped: a session state only counts for the exact
// branch+counter it was fetched for, no fetch fires until the
// branch is resolved, and while the state for THIS scope is
// still unknown the popup stays down (input is silently held
// instead — no line can be punched before the session is
// confirmed open, and no popup flashes when it already is).

export type CashSessionPromptState = "not_open" | "open" | "closed" | null;

/** A session verdict, tied to the branch+counter it belongs to. */
export interface ScopedCashSession {
  scope: string;
  state: Exclude<CashSessionPromptState, null>;
  floatPaisa: number;
}

/** The scope a session verdict must match to count. Null while
 * the branch is still unresolved — no verdict can be fetched
 * or applied yet. A tenant with no branches resolves to the
 * branch-less scope once the catalog load has settled. */
export function sessionScopeKey(
  branchId: string,
  counterNo: number,
  branchResolved: boolean,
): string | null {
  if (branchId) return `${branchId}:${counterNo}`;
  return branchResolved ? `none:${counterNo}` : null;
}

/** The session state for THIS scope, or null (unknown) when the
 * only verdict in hand belongs to another branch/counter or
 * the branch has not resolved yet. */
export function effectiveSessionState(
  scoped: ScopedCashSession | null,
  scopeKey: string | null,
): CashSessionPromptState {
  if (!scoped || !scopeKey || scoped.scope !== scopeKey) return null;
  return scoped.state;
}

/** The blocking popup shows ONLY on a confirmed not-open /
 * closed verdict for this scope. Unknown (loading, branch
 * unresolved, fetch failed) never pops the gate up. */
export function sessionGateVisible(state: CashSessionPromptState): boolean {
  return state === "not_open" || state === "closed";
}

/** Punching input is held until the session is CONFIRMED open
 * for this scope — unknown holds silently (no popup), a
 * confirmed closed/not-open holds behind the gate. */
export function sessionInputBlocked(state: CashSessionPromptState): boolean {
  return state !== "open";
}

/** Back-compat name: the gate blocks punching. */
export function sessionBlocksPunching(
  state: CashSessionPromptState,
): boolean {
  return sessionGateVisible(state);
}

/** Tapping the header pill only does something when there is
 * something to do (open / re-open / retry load). Session ON:
 * no popup. */
export function shouldOpenSessionPopupFromPill(
  state: CashSessionPromptState,
): boolean {
  return state !== "open";
}
