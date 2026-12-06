import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import { isUuid, readJson } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { isValidPinFormat } from "@/lib/pin";
import { fetchStaffRow, platformTenantExists } from "@/lib/platform-staff";

// POST /api/platform/tenants/[id]/staff/[userId] — one staff action:
//   { action: "deactivate" }                    soft-off: is_active=false.
//                                               Login refuses immediately
//                                               (auth_lookup returns only
//                                               active users); the row is
//                                               never deleted — orders and
//                                               audit history keep their
//                                               author. The tenant's LAST
//                                               active owner cannot be
//                                               deactivated (409).
//   { action: "reactivate" }                    is_active=true again.
//   { action: "reset_password", value: "<new>" } platform sets the new
//                                               password (bcrypt; the
//                                               value is never logged or
//                                               audited — only the fact).
//   { action: "reset_pin", value: "<4–6 digits>" } same for the PIN.
// Platform session ONLY; the user row is read and written inside the
// URL tenant's RLS context, so a userId from another tenant simply
// does not exist here (404). Every action is audited.

const ACTIONS = ["deactivate", "reactivate", "reset_password", "reset_pin"] as const;
type StaffAction = (typeof ACTIONS)[number];

function isStaffAction(value: unknown): value is StaffAction {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id, userId } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  if (!isUuid(userId)) {
    return NextResponse.json({ error: "Staff user not found" }, { status: 404 });
  }
  const body = await readJson(req);
  const action = body?.action;
  if (!isStaffAction(action)) {
    return NextResponse.json(
      { error: `Action must be one of: ${ACTIONS.join(", ")}` },
      { status: 400 },
    );
  }
  const value = typeof body?.value === "string" ? body.value : "";
  if (action === "reset_password" && value.length < 8) {
    return NextResponse.json(
      { error: "New password must be at least 8 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  if (action === "reset_pin" && !isValidPinFormat(value)) {
    return NextResponse.json(
      { error: "New PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  const newHash =
    action === "reset_password" || action === "reset_pin"
      ? await bcrypt.hash(value, 10)
      : null;

  const result = await withTenant(id, async (client) => {
    const target = await fetchStaffRow(client, userId);
    if (!target) return { missing: true as const, lastOwner: false as const };
    if (action === "deactivate") {
      if (target.role === "owner" && target.is_active) {
        const others = await client.query<{ n: string }>(
          `SELECT count(*) AS n FROM users u
             JOIN roles r ON r.id = u.role_id
            WHERE lower(r.name) = 'owner' AND u.is_active AND u.id <> $1`,
          [userId],
        );
        if (Number(others.rows[0]?.n ?? 0) === 0) {
          return { missing: false as const, lastOwner: true as const };
        }
      }
      await client.query(
        "UPDATE users SET is_active = false, updated_at = now() WHERE id = $1",
        [userId],
      );
    } else if (action === "reactivate") {
      await client.query(
        "UPDATE users SET is_active = true, updated_at = now() WHERE id = $1",
        [userId],
      );
    } else if (action === "reset_password") {
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               password_changed_at = now(), updated_at = now()`,
        [userId, id, newHash],
      );
    } else if (action === "reset_pin") {
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, pin_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE
           SET pin_hash = EXCLUDED.pin_hash,
               pin_changed_at = now(), updated_at = now()`,
        [userId, id, newHash],
      );
    }
    const staff = await fetchStaffRow(client, userId);
    return { missing: false as const, lastOwner: false as const, before: target, staff };
  });
  if (result.missing) {
    return NextResponse.json({ error: "Staff user not found" }, { status: 404 });
  }
  if (result.lastOwner) {
    return NextResponse.json(
      {
        error:
          "This is the restaurant's only active owner — create or reactivate another owner first",
        code: "LAST_OWNER",
      },
      { status: 409 },
    );
  }
  const auditAction = {
    deactivate: "platform.staff_deactivate",
    reactivate: "platform.staff_reactivate",
    reset_password: "platform.staff_password_reset",
    reset_pin: "platform.staff_pin_reset",
  }[action];
  await platformAudit(
    id,
    admin,
    auditAction,
    userId,
    {
      email: result.before.email,
      role: result.before.role,
      was_active: result.before.is_active,
    },
    "user",
  );
  return NextResponse.json({ ok: true, staff: result.staff });
}
