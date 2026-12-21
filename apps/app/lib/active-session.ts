// One account, one active login (owner Dec 15, 2026: "ak account
// just ak jga e login ho sky ... jb tk phly wala logout na ho").
//
// user_active_sessions (migration 239) holds at most one row per
// user — the place that currently holds the account. A web login
// claims it; a second login (web or the offline POS sync device,
// source 'offline') is refused while the row is fresh. Logout
// deletes the row at once. A row whose heartbeat (last_seen_at,
// touched by authenticated API calls) is older than
// STALE_AFTER_MINUTES is stale: the next login takes the account
// over, so a closed or crashed device never locks the user out.
// The owner can force logout from Users — deleting the row makes
// the old token fail its next requireSession() check.
//
// Tokens issued before this feature carry no session id (sid) and
// are grandfathered until logout/expiry so nobody working right now
// is locked out mid-shift; /api/me claims the account for such a
// token on its next call when the account is free.
//
// DEMO_MODE exemption (owner Dec 21, 2026): the marketing demo has
// ONE shared login (demo1) for every prospect, so single-login
// would block the second visitor. When demoConcurrentSessions-
// Allowed() is true, claim/still-held/release below are all
// pass-throughs — many visitors use demo1 at once, nobody is
// refused or kicked, and one logout affects nobody else. The
// demo stack is its own database/tenant; with DEMO_MODE off this
// file behaves exactly as live.

import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  STALE_AFTER_MINUTES,
  type ActiveSessionSource,
} from "./active-session-core";
import { demoConcurrentSessionsAllowed } from "./demo-mode.ts";

export {
  SINGLE_LOGIN_MESSAGE,
  STALE_AFTER_MINUTES,
  decideClaim,
  isHolderStale,
  newSessionId,
  sessionStillHeld,
  type ActiveSessionHolder,
  type ActiveSessionSource,
  type ClaimDecision,
} from "./active-session-core";

/**
 * Claim the account for (tenantId, userId, sessionId). Returns true
 * when this session now holds the account: either it was free, the
 * previous holder is stale (unseen > STALE_AFTER_MINUTES), or the
 * same session is re-claiming. Returns false when another fresh
 * session holds it — the caller refuses the login.
 *
 * Atomic: the INSERT ... ON CONFLICT ... WHERE only overwrites a
 * stale or same-session row, so two simultaneous logins cannot both
 * win. Runs inside the caller's tenant transaction when a client is
 * given (the offline sync receiver pins its tenant/user server-side
 * and must claim with source 'offline' + its device id as
 * sessionId's stable companion — pass a per-device sessionId).
 */
export async function claimActiveSession(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    sessionId: string;
    source: ActiveSessionSource;
    deviceLabel?: string | null;
  },
): Promise<boolean> {
  // Demo shared login: claim nothing, refuse nobody (see header).
  if (demoConcurrentSessionsAllowed()) return true;
  const { rows } = await client.query<{ session_id: string }>(
    `INSERT INTO user_active_sessions
       (user_id, tenant_id, session_id, source, device_label, created_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, now(), now())
     ON CONFLICT (user_id) DO UPDATE
        SET tenant_id = EXCLUDED.tenant_id,
            session_id = EXCLUDED.session_id,
            source = EXCLUDED.source,
            device_label = EXCLUDED.device_label,
            created_at = now(),
            last_seen_at = now()
      WHERE user_active_sessions.session_id = EXCLUDED.session_id
         OR user_active_sessions.last_seen_at
              < now() - ($6 || ' minutes')::interval
     RETURNING session_id`,
    [
      args.userId,
      args.tenantId,
      args.sessionId,
      args.source,
      args.deviceLabel ?? null,
      String(STALE_AFTER_MINUTES),
    ],
  );
  return rows.length > 0;
}

/** Claim inside its own tenant transaction (web login / /api/me). */
export async function claimActiveSessionForTenant(args: {
  tenantId: string;
  userId: string;
  sessionId: string;
  source: ActiveSessionSource;
  deviceLabel?: string | null;
}): Promise<boolean> {
  if (demoConcurrentSessionsAllowed()) return true;
  return withTenant(args.tenantId, (client) =>
    claimActiveSession(client, args),
  );
}

/**
 * Is this token still the session holding the account? Touches the
 * heartbeat at most once a minute. A missing/different row means
 * logout, force logout, or a stale takeover happened elsewhere —
 * the token is dead even though its JWT has not expired.
 */
export async function activeSessionStillHeld(args: {
  tenantId: string;
  userId: string;
  sessionId: string;
}): Promise<boolean> {
  // Demo shared login: no visitor's token is ever kicked by another.
  if (demoConcurrentSessionsAllowed()) return true;
  return withTenant(args.tenantId, async (client) => {
    const { rows } = await client.query<{ held: boolean }>(
      `UPDATE user_active_sessions
          SET last_seen_at = now()
        WHERE user_id = $1 AND session_id = $2
          AND last_seen_at < now() - interval '1 minute'
        RETURNING true AS held`,
      [args.userId, args.sessionId],
    );
    if (rows.length > 0) return true;
    const check = await client.query(
      `SELECT 1 FROM user_active_sessions
        WHERE user_id = $1 AND session_id = $2`,
      [args.userId, args.sessionId],
    );
    return (check.rowCount ?? 0) > 0;
  });
}

/** Release on logout — only the holding session can release itself. */
export async function releaseActiveSession(args: {
  tenantId: string;
  userId: string;
  sessionId: string;
}): Promise<void> {
  // Demo shared login: one visitor's logout releases nothing.
  if (demoConcurrentSessionsAllowed()) return;
  await withTenant(args.tenantId, async (client) => {
    await client.query(
      `DELETE FROM user_active_sessions
        WHERE user_id = $1 AND session_id = $2`,
      [args.userId, args.sessionId],
    );
  });
}
