// Till identity per user (owner Dec 17, 2026): har user ki apni
// till — owner 99, Owner 2 98, supervisor 89..., Counter 1 user 1,
// Counter 2 user 2. Session/float/drawer/sales isi counter_no se
// alag hain; ek ka shift close doosre ko nahi rokta. Device par
// jo bhi counter save ho, user ki till identity jeet-ti hai.
import type { PoolClient } from "pg";

/** User ki till counter_no — pehli dafa assign kar ke save bhi
 *  kar deta hai (naye user ke liye). Null sirf tab jab role ki
 *  range bhar jaye (practically kabhi nahi). */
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
  if (row.till_counter_no !== null) return Number(row.till_counter_no);

  const role = row.role_name ?? "";
  let candidate: number | null = null;
  if (role === "owner" || role === "supervisor") {
    const top = role === "owner" ? 99 : 89;
    const used = await client.query<{ till_counter_no: number }>(
      `SELECT till_counter_no FROM users
        WHERE tenant_id = $1 AND till_counter_no BETWEEN $2 AND $3`,
      [tenantId, top - 9, top],
    );
    const taken = new Set(used.rows.map((r) => Number(r.till_counter_no)));
    for (let n = top; n > top - 10; n--) {
      if (!taken.has(n)) {
        candidate = n;
        break;
      }
    }
  } else {
    const match = `${row.email ?? ""} ${row.full_name ?? ""}`
      .toLowerCase()
      .match(/counter[^0-9]*([0-9]+)/);
    const parsed = match ? Number(match[1]) : null;
    if (parsed !== null && parsed >= 1 && parsed <= 79) {
      candidate = parsed;
    } else {
      const used = await client.query<{ till_counter_no: number }>(
        `SELECT till_counter_no FROM users
          WHERE tenant_id = $1 AND till_counter_no BETWEEN 1 AND 79`,
        [tenantId],
      );
      const taken = new Set(used.rows.map((r) => Number(r.till_counter_no)));
      for (let n = 1; n <= 79; n++) {
        if (!taken.has(n)) {
          candidate = n;
          break;
        }
      }
    }
  }
  if (candidate === null) return null;
  await client.query(
    `UPDATE users SET till_counter_no = $2 WHERE id = $1 AND till_counter_no IS NULL`,
    [userId, candidate],
  );
  return candidate;
}
