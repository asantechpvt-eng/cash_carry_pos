// Offline sync — till-session placement (owner order, Oct 23 2026:
// a queued sale must never be stranded by session state). The
// incident behind the rule: an offline sale of Rs 7,079 sat in the
// owner's browser outbox from Oct 22 onward because the till
// session it was rung under had closed by the time it could sync —
// the server's SESSION_CLOSED verdict is retryable:false, so the
// till marked the op failed and no automatic path could ever land
// a sale the customer had already paid for.
//
// The rule: a queued sale belongs to the CASHIER and the BRANCH,
// not to the drawer session it happened to be rung under. When the
// op's own session is closed at sync time, the sale re-homes to
// the same cashier's currently-open session on the same branch —
// its money then sits in the drawer that is actually open, where
// the cash physically is — and the move is written to the audit
// trail with both session ids. Only when the cashier has NO open
// session on the branch does the closed-session refusal stand
// (there is no live drawer to attach money to; the op stays
// queued and visible, never silently dropped). A session belonging
// to another cashier is never a re-home target, and a session on
// another branch never is either — those refusals are untouched.

export interface OfflineSessionFacts {
  /** The op's own session: its owner and its status. */
  opSessionOpenedBy: string;
  opSessionStatus: string;
  /** The draining user's currently-open session on the op's
   *  branch, when one exists. */
  openSessionForUser: { id: string } | null;
}

export type OfflineSessionDecision =
  /** The op's session is live — proceed exactly as before. */
  | { kind: "proceed" }
  /** The op's session is closed, but the same cashier has an open
   *  session on the branch: attach the sale to it instead. */
  | { kind: "rehome"; toSessionId: string }
  /** Nothing to attach the sale to — the refusal stands. */
  | { kind: "refuse" };

export function decideOfflineSession(
  facts: OfflineSessionFacts,
): OfflineSessionDecision {
  if (facts.opSessionStatus === "open") return { kind: "proceed" };
  if (facts.openSessionForUser) {
    return { kind: "rehome", toSessionId: facts.openSessionForUser.id };
  }
  return { kind: "refuse" };
}
