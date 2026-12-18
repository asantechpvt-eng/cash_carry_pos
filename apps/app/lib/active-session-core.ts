// Pure constants for one-account-one-login (owner Dec 15, 2026),
// split from active-session.ts so unit tests need no DB imports.
import { randomUUID } from "node:crypto";

export const SINGLE_LOGIN_MESSAGE =
  "This account is already logged in on another device. Log out there first.";
export const STALE_AFTER_MINUTES = 30;

export type ActiveSessionSource = "web" | "offline";

export function newSessionId(): string {
  return randomUUID();
}

// --- Claim decision (pure core, owner Dec 19) ---------------------
//
// One account, one active login. The claim is PER USER: owner,
// Counter 1 and Counter 2 are three different users, so all three
// hold their accounts at the same time with no clash. A clash is
// only the SAME account signing in somewhere else while its holder
// is still fresh.
//
// active-session.ts enforces exactly this decision atomically in
// SQL (INSERT ... ON CONFLICT ... WHERE same-session OR stale), so
// two simultaneous logins cannot both win. This pure function is
// the same rule stated once, unit-tested without a database; if
// the rule ever changes, change both together.

export interface ActiveSessionHolder {
  sessionId: string;
  /** Heartbeat of the holding session, epoch milliseconds. */
  lastSeenAtMs: number;
}

export type ClaimDecision =
  | { allowed: true; reason: "free" | "same-session" | "stale-takeover" }
  | { allowed: false; reason: "already-logged-in" };

/** A holder unseen for longer than STALE_AFTER_MINUTES is stale:
 *  a closed/crashed device must never lock the account forever. */
export function isHolderStale(
  holder: ActiveSessionHolder,
  nowMs: number,
): boolean {
  return nowMs - holder.lastSeenAtMs > STALE_AFTER_MINUTES * 60_000;
}

export function decideClaim(args: {
  holder: ActiveSessionHolder | null;
  sessionId: string;
  nowMs: number;
}): ClaimDecision {
  if (!args.holder) return { allowed: true, reason: "free" };
  if (args.holder.sessionId === args.sessionId) {
    return { allowed: true, reason: "same-session" };
  }
  if (isHolderStale(args.holder, args.nowMs)) {
    return { allowed: true, reason: "stale-takeover" };
  }
  return { allowed: false, reason: "already-logged-in" };
}

/** Is this token still the session holding the account? A missing
 *  row (logout / owner force logout) or a different holder (stale
 *  takeover elsewhere) means the token is dead even though its JWT
 *  has not expired — its next API call answers 401. */
export function sessionStillHeld(args: {
  holder: ActiveSessionHolder | null;
  sessionId: string;
}): boolean {
  return !!args.holder && args.holder.sessionId === args.sessionId;
}
