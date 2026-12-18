// Same-name user guard (owner Dec 19, 2026): live wala aur
// offline wala hisaab alag, same name se kabhi user ban hi na
// sake. Every retail user-creation/rename path (login user,
// record-only staff, retail-family /api/staff, PATCH rename)
// checks here inside its transaction. The advisory lock is
// keyed by tenant + normalized name, so two simultaneous
// creates of "Counter 1" / "counter1" cannot both pass.
// Active + inactive (deactivated) row counts — branch se
// farq nahi, poori shop mein ek naam ek hi user. Soft-deleted
// row (email 'deleted-...', Users list se gayab) naam nahi
// rokta: delete ke baad wohi naam dobara ban sakta hai, purani
// history apni user_id/counter par alag rehti hai.

import { normalizeRetailUserName } from "@/lib/retail-users";

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export async function retailUserNameTaken(
  client: QueryClient,
  tenantId: string,
  name: string,
  excludeUserId: string | null = null,
): Promise<boolean> {
  const normalized = normalizeRetailUserName(name);
  if (!normalized) return false;
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `retail-user-name:${tenantId}:${normalized}`,
  ]);
  const res = await client.query(
    `SELECT id, full_name FROM users
      WHERE tenant_id = $1
        AND NOT (email LIKE 'deleted-%')
        AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [tenantId, excludeUserId],
  );
  return res.rows.some(
    (row) =>
      normalizeRetailUserName(String(row.full_name ?? "")) === normalized,
  );
}
