// Pure constants for one-account-one-login (owner Dec 15, 2026),
// split from active-session.ts so unit tests need no DB imports.
import { randomUUID } from "node:crypto";

export const SINGLE_LOGIN_MESSAGE =
  "This account is already logged in on another device. Log out there first.";
export const STALE_AFTER_MINUTES = 30;

/**
 * PRESENCE freshness (owner Dec 31, 2026) — a DIFFERENT rule from
 * STALE_AFTER_MINUTES above, and the two must never be swapped:
 * the 30-minute rule decides when a dead holder may be TAKEN OVER
 * at login (generous, so a crashed device never locks anyone out
 * for long); this rule decides when a screen may call an account
 * "connected" RIGHT NOW. The Server page reused the 30-minute
 * rule, so an account whose app had closed kept showing green
 * "Connected" for half an hour with an old last-seen time — a
 * false live state. A genuinely open app heartbeats /api/me
 * (AppShell, every 60 s; the held-check touches last_seen_at at
 * most once a minute), so a live sign-in is never more than
 * ~2 minutes old; 3 minutes leaves slack for one missed beat.
 */
export const PRESENCE_FRESH_MINUTES = 3;

/** Is this heartbeat fresh enough to call the account connected
 *  at this moment? Pure; the Server page's connected flag. */
export function isPresenceFresh(lastSeenAtMs: number, nowMs: number): boolean {
  return nowMs - lastSeenAtMs <= PRESENCE_FRESH_MINUTES * 60_000;
}

/**
 * Login block rule (owner Dec 31, 2026, same order): a session
 * that is not actually alive has no right to block a login. The
 * claim's 30-minute staleness rule still governs the atomic SQL,
 * but when a claim is refused the login route asks this: is the
 * holder's heartbeat already presence-dead (no beat inside
 * PRESENCE_FRESH_MINUTES, while every live app beats every
 * minute)? Then the holder is a leftover — a tab or app that
 * closed without signing out — and the password-proven login
 * takes the account over at once, no "already logged in" wall
 * and no button to hunt for. A holder that IS presence-fresh is
 * genuinely open somewhere: it keeps blocking (the single-login
 * rule), and the login page's explicit takeover button remains
 * the road in for that case.
 */
export function shouldAutoTakeover(
  holderLastSeenAtMs: number | null,
  nowMs: number,
): boolean {
  if (holderLastSeenAtMs === null) return false;
  return !isPresenceFresh(holderLastSeenAtMs, nowMs);
}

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
