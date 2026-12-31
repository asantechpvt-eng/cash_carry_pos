// Server page data (owner Dec 31, 2026; migration 268) — read-only
// reads for the Server account's one screen. Everything here REUSES
// an existing source; nothing new is tracked:
//   * connected counters — user_active_sessions (migration 239),
//     the one-account-one-login presence registry: a counter is
//     "connected" only while its account's heartbeat is fresh
//     under the PRESENCE rule (PRESENCE_FRESH_MINUTES — minutes,
//     matched to the app's 60-second /api/me heartbeat), NOT the
//     30-minute login-takeover staleness rule. The 30-minute rule
//     once drove this flag and an account whose app had closed
//     showed green "Connected" for half an hour on a stale
//     last-seen (owner Dec 31, 2026 photo: owner shown connected,
//     last seen 7:27, while signed in nowhere).
//   * session history — retail_cash_counts, the same rows the
//     Counter History screen reads (lib/retail-counter-history.ts
//     family), newest first, no actions of any kind.

import type { PoolClient } from "pg";
import { isPresenceFresh } from "./active-session-core.ts";

export interface ConnectedCounterRow {
  user_id: string;
  full_name: string;
  username: string | null;
  device_label: string | null;
  source: string;
  signed_in_at: string;
  last_seen_at: string;
  connected: boolean;
}

/** Every account currently holding a login place in this tenant,
 *  except the Server account itself, freshest heartbeat first. */
export async function fetchConnectedCounters(
  client: PoolClient,
  serverUserId: string,
  now: Date = new Date(),
): Promise<ConnectedCounterRow[]> {
  const { rows } = await client.query<{
    user_id: string;
    full_name: string;
    username: string | null;
    device_label: string | null;
    source: string;
    signed_in_at: string;
    last_seen_at: string;
  }>(
    `SELECT s.user_id, u.full_name, u.email AS username,
            s.device_label, s.source,
            s.created_at AS signed_in_at, s.last_seen_at
       FROM user_active_sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.user_id <> $1
      ORDER BY s.last_seen_at DESC`,
    [serverUserId],
  );
  return rows.map((r) => ({
    ...r,
    connected: isPresenceFresh(new Date(r.last_seen_at).getTime(), now.getTime()),
  }));
}

export interface ServerSessionHistoryRow {
  id: string;
  branch_name: string | null;
  counter_no: number;
  origin: string;
  business_date: string;
  opened_by_name: string | null;
  opened_by_username: string | null;
  counted_by_name: string | null;
  float_paisa: number;
  counted_cash_paisa: number | null;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  opened_at: string | null;
  closed_at: string | null;
  auto_closed: boolean;
  status: "Open" | "Closed";
}

/** Session History, read-only: the last 30 days of
 *  retail_cash_counts (same columns the Counter History query
 *  reads), newest first, capped — a truncated read is flagged,
 *  never silent (the Counter History rule). */
export async function fetchServerSessionHistory(
  client: PoolClient,
  args: { days?: number; limit?: number } = {},
): Promise<{ sessions: ServerSessionHistoryRow[]; truncated: boolean }> {
  const days = args.days ?? 30;
  const limit = args.limit ?? 200;
  const { rows } = await client.query<{
    id: string;
    branch_name: string | null;
    counter_no: number;
    origin: string | null;
    business_date: string;
    opened_by_name: string | null;
    opened_by_username: string | null;
    counted_by_name: string | null;
    float_paisa: number;
    counted_cash_paisa: number | null;
    expected_cash_paisa: number | null;
    variance_paisa: number | null;
    opened_at: string | null;
    closed_at: string | null;
    auto_closed: boolean;
  }>(
    `SELECT c.id, b.name AS branch_name, c.counter_no, c.origin,
            c.business_date::text AS business_date,
            ou.full_name AS opened_by_name, ou.email AS opened_by_username,
            cu.full_name AS counted_by_name,
            c.float_paisa, c.counted_cash_paisa, c.expected_cash_paisa,
            c.variance_paisa, c.opened_at, c.closed_at, c.auto_closed
       FROM retail_cash_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users ou ON ou.id = c.opened_by
       LEFT JOIN users cu ON cu.id = c.counted_by
      WHERE c.business_date >= (CURRENT_DATE - $1::int)
      ORDER BY c.business_date DESC, b.name, c.counter_no, c.created_at DESC
      LIMIT $2`,
    [days, limit + 1],
  );
  const truncated = rows.length > limit;
  return {
    truncated,
    sessions: rows.slice(0, limit).map((r) => ({
      ...r,
      origin: r.origin ?? "live",
      status: r.closed_at ? "Closed" : "Open",
    })),
  };
}
