// Supervisor password verification for till approvals (voids, refunds,
// and discounts whose rule requires approval).
//
// The password is checked against user_credentials.password_hash of
// every ACTIVE user in the tenant whose role is owner or supervisor —
// the approval belongs to a *person*, and that person's id is what
// lands in orders.discount_approved_by / order_voids.approved_by.
// Runs inside withTenant(...), so RLS already restricts the rows to
// this tenant.
//
// This replaces the old supervisor-PIN check (lib/pin.ts): the PIN
// system was removed on Dec 31, 2026 (owner order) — username +
// password is the only credential, so approvals prove themselves with
// the approver's account password. The pin_hash column is no longer
// read or written anywhere (it stays in the schema; no destructive
// migration).
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";

export interface PasswordApprover {
  userId: string;
  fullName: string;
  roleName: string;
}

export async function verifySupervisorPassword(
  client: PoolClient,
  password: string,
): Promise<PasswordApprover | null> {
  if (typeof password !== "string" || password.length === 0) return null;
  const { rows } = await client.query<{
    id: string;
    full_name: string;
    role_name: string;
    password_hash: string;
  }>(
    `SELECT u.id, u.full_name, r.name AS role_name, c.password_hash
       FROM users u
       JOIN roles r ON r.id = u.role_id
       JOIN user_credentials c ON c.user_id = u.id
      WHERE u.is_active = true
        AND c.password_hash IS NOT NULL
        AND lower(r.name) IN ('owner', 'supervisor')`,
  );
  for (const row of rows) {
    if (await bcrypt.compare(password, row.password_hash)) {
      return {
        userId: row.id,
        fullName: row.full_name,
        roleName: row.role_name,
      };
    }
  }
  return null;
}

/**
 * Verify the CALLER's own account password (self-confirmation for
 * destructive actions such as Data Reset). Returns true only when the
 * password matches the session user's own credential row.
 */
export async function verifyOwnPassword(
  client: PoolClient,
  userId: string,
  password: string,
): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0) return false;
  const { rows } = await client.query<{ password_hash: string | null }>(
    "SELECT password_hash FROM user_credentials WHERE user_id = $1",
    [userId],
  );
  const hash = rows[0]?.password_hash;
  if (!hash) return false;
  return bcrypt.compare(password, hash);
}
