import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import { isUuid, readJson } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { isValidPinFormat } from "@/lib/pin";
import {
  fetchStaffRow,
  listStaff,
  platformTenantExists,
} from "@/lib/platform-staff";
import { STAFF_ROLES, isStaffRole } from "@/lib/staff-roles";

// Platform staff management — AsanTech sets up and manages EVERY
// restaurant's staff from the platform (owner requirement): the
// restaurant never has to create its own logins. Platform session
// ONLY (a tenant token has no platform scope and is rejected at the
// door), every action audited into the affected tenant's audit_log.
//
// GET  /api/platform/tenants/[id]/staff — the tenant's staff list:
//      id, name, email, role, is_active, pin_set (boolean — hashes
//      are never selected), created_at.
// POST /api/platform/tenants/[id]/staff — create one staff account:
//      { name, email, role, password, pin? }. The role row is
//      find-or-created inside the tenant (the same seed pattern the
//      hand-provisioned test staff used); email is unique per tenant
//      (uq_users_tenant_email) and a case-insensitive duplicate is a
//      loud 409 BEFORE any write. Deactivation lives on the
//      [userId] route; login itself refuses inactive users because
//      auth_lookup() only returns is_active rows.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const staff = await listStaff(id);
  return NextResponse.json({ staff });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const body = await readJson(req);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const role = body?.role;
  const password = typeof body?.password === "string" ? body.password : "";
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!name || name.length > 160) {
    return NextResponse.json(
      { error: "Staff name is required" },
      { status: 400 },
    );
  }
  if (!EMAIL_RE.test(email)) {
    return NextResponse.json(
      { error: "Staff email is invalid" },
      { status: 400 },
    );
  }
  if (!isStaffRole(role)) {
    return NextResponse.json(
      {
        error: `Role must be one of: ${STAFF_ROLES.join(", ")}`,
        code: "ROLE_INVALID",
      },
      { status: 400 },
    );
  }
  if (password.length < 8) {
    return NextResponse.json(
      { error: "Password must be at least 8 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  if (pin && !isValidPinFormat(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const pinHash = pin ? await bcrypt.hash(pin, 10) : null;

  const result = await withTenant(id, async (client) => {
    const dupe = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
      [email],
    );
    if (dupe.rows.length > 0) {
      return { conflict: true as const };
    }
    const roleRes = await client.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, name, permissions)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [id, role, role === "owner" ? { all: true } : {}],
    );
    const branchRes = await client.query<{ id: string }>(
      "SELECT id FROM branches ORDER BY created_at ASC LIMIT 1",
    );
    const userRes = await client.query<{ id: string }>(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, branchRes.rows[0]?.id ?? null, roleRes.rows[0].id, name, email],
    );
    const userId = userRes.rows[0].id;
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)`,
      [userId, id, passwordHash, pinHash],
    );
    const staff = await fetchStaffRow(client, userId);
    return { conflict: false as const, staff };
  });
  if (result.conflict) {
    return NextResponse.json(
      {
        error: `A staff account with email "${email}" already exists in this restaurant`,
        code: "EMAIL_TAKEN",
      },
      { status: 409 },
    );
  }
  await platformAudit(
    id,
    admin,
    "platform.staff_create",
    result.staff?.id ?? null,
    { name, email, role, pin_set: Boolean(pinHash) },
    "user",
  );
  return NextResponse.json({ staff: result.staff }, { status: 201 });
}
