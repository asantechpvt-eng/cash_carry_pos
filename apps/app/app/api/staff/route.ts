import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { isValidPinFormat } from "@/lib/pin";
import {
  STAFF_ROLES,
  isStaffRole,
  staffRolesForBusinessType,
} from "@/lib/staff-roles";
import { tenantBusinessType } from "@/lib/features";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import {
  ATTENDANCE_MANAGER_ROLES,
  canCreateStaffWithRole,
} from "@/lib/staff-attendance";
import { retailUserNameTakenError } from "@/lib/retail-users";
import { retailUserNameTaken } from "@/lib/retail-user-name-store";

// GET /api/staff — the tenant's staff list for the Staff section
// (owner + manager/supervisor). Deliberately SALARY-FREE: monthly
// salary, basis and commission live only behind Payroll & HR's
// owner-only + PIN gate and are never returned here — the manager
// runs attendance, not pay. What this returns: identity (name, role,
// staff code, branch, contact), HR basics that are not pay (designation,
// join date, employment status) and the fingerprint enrolment id.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const data = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT u.id AS user_id, u.full_name, u.email, u.phone,
              u.staff_code, u.is_active, u.branch_id,
              r.name AS role_name, b.name AS branch_name,
              u.section_id, s.name AS section_name,
              p.designation, p.join_date::text AS join_date,
              COALESCE(p.employment_status, 'active') AS employment_status,
              p.device_user_id
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN branches b ON b.id = u.branch_id
         LEFT JOIN inventory_sections s ON s.id = u.section_id
         LEFT JOIN employee_profiles p ON p.user_id = u.id
        ORDER BY u.full_name`,
    );
    const branches = await client.query(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY created_at",
    );
    return { staff: res.rows, branches: branches.rows };
  });
  // Business-type dimension (owner Dec 5, 2026 — no restaurant
  // mention or mixing in the Cash & Carry POS): a retail-family
  // tenant's role picker never offers the restaurant-floor roles
  // (kitchen / waiter); restaurant tenants are unchanged.
  const businessType = await tenantBusinessType(session.tenantId);
  return NextResponse.json({
    staff: data.staff,
    branches: data.branches,
    myRole: session.role,
    // Roles THIS actor may register (matrix in lib/staff-attendance):
    // the owner sees every canonical role — accountant appears here
    // automatically once that role joins the canonical list.
    creatableRoles: staffRolesForBusinessType(businessType).filter((r) =>
      canCreateStaffWithRole(session.role, r, STAFF_ROLES),
    ),
  });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /api/staff — register a NEW staff member in-tenant (owner
// addition, Oct 19 2026). The day-to-day twin of the platform-level
// setup: same mechanics (bcrypt password + PIN into
// user_credentials, find-or-create role row, staff code assigned by
// the existing DB trigger, duplicate email a loud 409), gated by the
// registration matrix — the manager registers floor roles only
// (cashier/waiter/kitchen/rider), the owner any canonical role.
// The new member's PIN is SET here at creation (and resettable via
// PUT /api/staff/[userId]/pin) — set-only, never displayed back.
// Audit: staff.create.
//
// Section Staff (076): the role is meaningless without its section
// binding, so creating one REQUIRES a sectionId naming an ACTIVE
// section of this tenant — refused (400) otherwise, and the user
// row is born with section_id set. Other roles ignore sectionId
// here (their assignment flows through PUT /api/staff/[id]/section
// exactly as before).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ATTENDANCE_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const body = await readJson(req);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() || null : null;
  const role = body?.role;
  const password = typeof body?.password === "string" ? body.password : "";
  const pin = typeof body?.pin === "string" && body.pin !== "" ? body.pin : null;
  const branchId = typeof body?.branchId === "string" ? body.branchId : null;
  const sectionId = typeof body?.sectionId === "string" ? body.sectionId : null;

  if (!name || name.length > 160) return badRequest("Staff name is required");
  if (!EMAIL_RE.test(email)) return badRequest("Staff email is invalid");
  if (!isStaffRole(role)) {
    return NextResponse.json(
      { error: `Role must be one of: ${STAFF_ROLES.join(", ")}`, code: "ROLE_INVALID" },
      { status: 400 },
    );
  }
  // Business-type dimension (owner Dec 5, 2026): the restaurant-
  // floor roles (kitchen / waiter) cannot be created in a retail-
  // family tenant at all — the picker never offers them (GET
  // above), and a hand-crafted POST is refused the same way.
  const businessType = await tenantBusinessType(session.tenantId);
  const retailFamily = isRetailFamilyBusinessType(businessType);
  if (!staffRolesForBusinessType(businessType).includes(role)) {
    return forbidden("That role is not available in this shop");
  }
  if (!canCreateStaffWithRole(session.role, role, STAFF_ROLES)) {
    return forbidden(
      session.role === "supervisor"
        ? retailFamily
          ? "Managers can only add cashier, rider, purchaser and Section Staff"
          : "Managers can only add cashier, waiter, kitchen and rider staff"
        : "You cannot add staff with this role",
    );
  }
  if (password.length < 4) {
    return NextResponse.json(
      { error: "Password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  if (pin !== null && !isValidPinFormat(pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (role === "section_staff") {
    if (sectionId === null) {
      return NextResponse.json(
        {
          error:
            "Section Staff must belong to a section — pick the member's section",
          code: "SECTION_REQUIRED",
        },
        { status: 400 },
      );
    }
    if (!isUuid(sectionId)) return badRequest("sectionId is invalid");
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const pinHash = pin ? await bcrypt.hash(pin, 10) : null;

  const result = await withTenant(session.tenantId, async (client) => {
    // Cash & Carry (retail family) mein same name kabhi dobara
    // nahi (owner Dec 19) — ye doosra creation rasta bhi band.
    // Restaurant tenant ka behaviour nahi chhera.
    if (retailFamily && await retailUserNameTaken(client, session.tenantId, name)) {
      return { nameConflict: true as const };
    }
    const dupe = await client.query(
      "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
      [email],
    );
    if (dupe.rowCount && dupe.rowCount > 0) return { conflict: true as const };
    let branch = branchId;
    if (branch) {
      const b = await client.query("SELECT id FROM branches WHERE id = $1 AND is_active = true", [branch]);
      if (b.rowCount === 0) return { badBranch: true as const };
    } else {
      const b = await client.query("SELECT id FROM branches ORDER BY created_at ASC LIMIT 1");
      branch = b.rows[0]?.id ?? null;
    }
    let sectionName: string | null = null;
    if (role === "section_staff") {
      const sec = await client.query<{ name: string }>(
        "SELECT name FROM inventory_sections WHERE id = $1 AND is_active = true",
        [sectionId],
      );
      if (sec.rowCount === 0) return { badSection: true as const };
      sectionName = sec.rows[0].name;
    }
    const roleRes = await client.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, name, permissions)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [session.tenantId, role, role === "owner" ? { all: true } : {}],
    );
    const userRes = await client.query<{ id: string; staff_code: string | null }>(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, phone, section_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, staff_code`,
      [
        session.tenantId,
        branch,
        roleRes.rows[0].id,
        name,
        email,
        phone,
        role === "section_staff" ? sectionId : null,
      ],
    );
    const userId = userRes.rows[0].id;
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)`,
      [userId, session.tenantId, passwordHash, pinHash],
    );
    await audit(client, session, "staff.create", "users", userId, {
      name, email, role, pin_set: pin !== null, created_by_role: session.role,
      ...(role === "section_staff" ? { section_id: sectionId } : {}),
    });
    return {
      conflict: false as const,
      staff: {
        user_id: userId,
        full_name: name,
        email,
        role_name: role,
        staff_code: userRes.rows[0].staff_code,
        pin_set: pin !== null,
        section_id: role === "section_staff" ? sectionId : null,
        section_name: sectionName,
      },
    };
  });
  if ("nameConflict" in result && result.nameConflict) {
    return NextResponse.json(
      { error: retailUserNameTakenError(name), code: "NAME_TAKEN" },
      { status: 409 },
    );
  }
  if ("conflict" in result && result.conflict) {
    return NextResponse.json(
      { error: `A staff account with email "${email}" already exists in this ${retailFamily ? "shop" : "restaurant"}`, code: "EMAIL_TAKEN" },
      { status: 409 },
    );
  }
  if ("badBranch" in result && result.badBranch) return badRequest("Branch not found");
  if ("badSection" in result && result.badSection) {
    return badRequest("That section does not exist or is not active");
  }
  // user_id is ALSO returned at the top level (mirroring staff.user_id,
  // the same key GET /api/staff rows carry): API consumers naming a
  // staff member — e.g. POST /api/till/self-orders' staffUserId — read
  // the created member's id from here. Reading it off the outer object
  // used to yield undefined, and a self order created with the id lost
  // that way silently fell back to stamping the caller instead.
  return NextResponse.json(
    { staff: result.staff, user_id: result.staff.user_id },
    { status: 201 },
  );
}
