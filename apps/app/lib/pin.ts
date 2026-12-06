// Supervisor PIN verification for till approvals (voids, refunds, and
// discounts whose rule requires approval).
//
// The PIN is checked against user_credentials.pin_hash of every ACTIVE
// user in the tenant whose role is owner or supervisor — the approval
// belongs to a *person*, and that person's id is what lands in
// orders.discount_approved_by / order_voids.approved_by. Runs inside
// withTenant(...), so RLS already restricts the rows to this tenant.
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";

export interface PinApprover {
  userId: string;
  fullName: string;
  roleName: string;
}

const PIN_RE = /^\d{4,6}$/;

export function isValidPinFormat(pin: unknown): pin is string {
  return typeof pin === "string" && PIN_RE.test(pin);
}

export async function verifySupervisorPin(
  client: PoolClient,
  pin: string,
): Promise<PinApprover | null> {
  if (!isValidPinFormat(pin)) return null;
  const { rows } = await client.query<{
    id: string;
    full_name: string;
    role_name: string;
    pin_hash: string;
  }>(
    `SELECT u.id, u.full_name, r.name AS role_name, c.pin_hash
       FROM users u
       JOIN roles r ON r.id = u.role_id
       JOIN user_credentials c ON c.user_id = u.id
      WHERE u.is_active = true
        AND c.pin_hash IS NOT NULL
        AND lower(r.name) IN ('owner', 'supervisor')`,
  );
  for (const row of rows) {
    if (await bcrypt.compare(pin, row.pin_hash)) {
      return {
        userId: row.id,
        fullName: row.full_name,
        roleName: row.role_name,
      };
    }
  }
  return null;
}
