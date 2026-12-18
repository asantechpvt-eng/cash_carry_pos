// Till identity per user (owner Dec 17, 2026): every user has a
// separate till — owner 99, Owner 2 98, supervisor 89..., Counter 1
// user 1, Counter 2 user 2. Session/float/drawer/sales stay separate;
// closing one till never stops another. The signed-in user's till
// identity always wins over a counter saved on the device.
//
// Counter seats are 1..79 (Counter 1, 2, 3, ... as many systems
// as the shop adds), Supervisor tills 80..89, Owner tills
// 90..99 — a new counter user automatically gets the next free
// seat, or the seat their name asks for when it is free, with
// no code change per counter (owner Dec 18, 2026).
import type { PoolClient } from "pg";
import { preferredCounterNo } from "./retail-device-counter.ts";

/** Offline seed logins (login.txt accounts) and the ONE till each
 *  one is. The live import brings the same people again as live
 *  users holding seats 99/1/2, and archiveTillConflicts nulls the
 *  seed row's till — the seed login then silently took the next
 *  free seat, so "Counter 1" login opened a "Counter 3" session
 *  (owner photo Dec 19, 2026). A seed login is the same counter
 *  as its live twin, never a new counter: it always resolves to
 *  its own seat (assigned when free, shared bucket when the live
 *  twin holds it), and a wrong stored seat is cleared, never
 *  kept. Old rows already stamped with the wrong counter stay
 *  as history — nothing is rewritten or deleted. */
export const OFFLINE_SEED_TILL: Record<string, number> = {
  "owner@offline.local": 99,
  "counter@offline.local": 1,
  "counter2@offline.local": 2,
};

/** Return the user's till counter number, assigning and saving the
 *  first free identity on first use. A name such as Counter 1 is a
 *  preference only: if another user already owns that identity, this
 *  user gets the next free number so records can never mix. */
export async function ensureTillCounterNo(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<number | null> {
  const me = await client.query<{
    till_counter_no: number | null;
    role_name: string | null;
    email: string | null;
    full_name: string | null;
  }>(
    `SELECT u.till_counter_no, lower(r.name) AS role_name, u.email, u.full_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1 AND u.tenant_id = $2`,
    [userId, tenantId],
  );
  const row = me.rows[0];
  if (!row) return null;

  const role = row.role_name ?? "";
  // (Mixfix A3, Dec 17) Only till roles own a till identity:
  // owner 90-99, supervisor 80-89, counter/cashier 1-79. Every
  // other role (accountant, purchaser, salesman, ...) is
  // UNATTRIBUTED — before this they were handed a counter seat
  // 1-79, so an accountant's supplier payment charged Counter
  // 1's drawer. A stale identity left from a previous till role
  // is cleared so no read can attribute through it.
  const range =
    role === "owner"
      ? { min: 90, max: 99, descending: true }
      : role === "supervisor"
        ? { min: 80, max: 89, descending: true }
        : role === "counter" || role === "cashier"
          ? { min: 1, max: 79, descending: false }
          : null;
  if (range === null) {
    if (row.till_counter_no !== null) {
      await client.query(
        `UPDATE users SET till_counter_no = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND till_counter_no = $3`,
        [userId, tenantId, Number(row.till_counter_no)],
      );
    }
    return null;
  }

  const seedTill = OFFLINE_SEED_TILL[(row.email ?? "").toLowerCase()];
  if (seedTill !== undefined && seedTill >= range.min && seedTill <= range.max) {
    const current =
      row.till_counter_no === null ? null : Number(row.till_counter_no);
    if (current === seedTill) return seedTill;
    if (current !== null) {
      // Wrong seat stamped by the old next-free assignment
      // (Counter 1 login holding Counter 3): clear it so no
      // screen or report calls this login another counter.
      await client.query(
        `UPDATE users SET till_counter_no = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND till_counter_no = $3`,
        [userId, tenantId, current],
      );
    }
    const holder = await client.query<{ id: string }>(
      `SELECT id FROM users
        WHERE tenant_id = $1 AND till_counter_no = $2 AND id <> $3
        LIMIT 1`,
      [tenantId, seedTill, userId],
    );
    if (!holder.rows[0]) {
      await client.query(
        `UPDATE users SET till_counter_no = $3, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND till_counter_no IS NULL`,
        [userId, tenantId, seedTill],
      );
    }
    // Seat held by the live twin: same counter, same bucket —
    // session, drawer, sales and sync all land on this counter,
    // never on a silently invented next counter.
    return seedTill;
  }

  if (row.till_counter_no !== null) {
    const current = Number(row.till_counter_no);
    if (current >= range.min && current <= range.max) return current;
    // Role changed since the identity was assigned (mix audit
    // Dec 17): a promoted counter user kept till 1 and punched
    // into the real Counter 1 hisaab; a demoted owner kept 99.
    // Clear the out-of-range identity and assign a fresh one in
    // the new role's range. Guarded on the old value so a
    // concurrent reassignment is never clobbered.
    await client.query(
      `UPDATE users SET till_counter_no = NULL, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND till_counter_no = $3`,
      [userId, tenantId, current],
    );
  }
  const used = await client.query<{ till_counter_no: number }>(
    `SELECT till_counter_no FROM users
      WHERE tenant_id = $1 AND till_counter_no BETWEEN $2 AND $3`,
    [tenantId, range.min, range.max],
  );
  const taken = new Set(used.rows.map((r) => Number(r.till_counter_no)));
  const candidates: number[] = [];

  if (range.min === 1) {
    const parsed = preferredCounterNo(row.full_name, row.email);
    if (parsed !== null && parsed >= 1 && parsed <= 79 && !taken.has(parsed)) {
      candidates.push(parsed);
    }
  }
  if (range.descending) {
    for (let n = range.max; n >= range.min; n--) {
      if (!taken.has(n) && !candidates.includes(n)) candidates.push(n);
    }
  } else {
    for (let n = range.min; n <= range.max; n++) {
      if (!taken.has(n) && !candidates.includes(n)) candidates.push(n);
    }
  }

  for (const candidate of candidates) {
    // Guarded update: two simultaneous first logins cannot claim the
    // same identity. The unique index from migration 246 is the final
    // database guard; this NOT EXISTS check avoids aborting the
    // caller's transaction on the normal race path.
    const updated = await client.query<{ till_counter_no: number }>(
      `UPDATE users u SET till_counter_no = $3, updated_at = now()
        WHERE u.id = $1
          AND u.tenant_id = $2
          AND u.till_counter_no IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM users taken
             WHERE taken.tenant_id = $2
               AND taken.till_counter_no = $3
               AND taken.id <> $1
          )
        RETURNING u.till_counter_no`,
      [userId, tenantId, candidate],
    );
    if (updated.rows[0]) return Number(updated.rows[0].till_counter_no);

    const again = await client.query<{ till_counter_no: number | null }>(
      `SELECT till_counter_no FROM users WHERE id = $1 AND tenant_id = $2`,
      [userId, tenantId],
    );
    const current = again.rows[0]?.till_counter_no;
    if (current !== null && current !== undefined) {
      // (Mixfix A10) Revalidate the race winner's identity
      // against THIS role's range — a concurrent role change /
      // reassignment could have stamped an out-of-range till,
      // and returning it unchecked punches into another drawer.
      const n = Number(current);
      if (n >= range.min && n <= range.max) return n;
      await client.query(
        `UPDATE users SET till_counter_no = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND till_counter_no = $3`,
        [userId, tenantId, n],
      );
      // Cleared: keep trying the remaining candidates.
    }
  }
  // Range exhausted (or every candidate raced away): null, and
  // pickTillCounterNo fails loud for till roles instead of
  // falling back to the device counter (mixfix A10).
  return null;
}
