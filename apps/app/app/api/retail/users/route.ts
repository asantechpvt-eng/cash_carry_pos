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
  sessionRole,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { isValidPinFormat } from "@/lib/pin";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchMyPermissions,
  requirePermission,
  storeUserPermissions,
} from "@/lib/retail-permissions";
import {
  effectivePermissions,
  parsePermissionTicks,
  validatePermissionGrant,
  type UserPermissionRow,
} from "@/lib/retail-permissions-core";
import {
  isRetailMatrixRoleAllowedForBusinessType,
  RETAIL_MATRIX_ROLE_LABELS,
  retailMatrixRolesForBusinessType,
} from "@/lib/retail-roles-core";
import {
  canRetailActorCreateRole,
  parseRetailUserCreate,
  retailUserNameTakenError,
} from "@/lib/retail-users";
import { retailUserNameTaken } from "@/lib/retail-user-name-store";
import { ATTENDANCE_MANAGER_ROLES } from "@/lib/staff-attendance";
import { getTenantBusinessType } from "@/lib/features";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  branchLockRefused,
  fetchActorBranchLock,
} from "@/lib/branch-stock";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import {
  counterNameWarning,
  tillLabel,
} from "@/lib/retail-device-counter";

// /api/retail/users — owner user management for retail tenants
// (owner order, Dec 3 2026: "user add krny ka option b ho khud owner
// k pas role k hisb sy"). The retail twin of the staff registration
// family (/api/staff): same mechanics (bcrypt password + PIN into
// user_credentials, find-or-create role row, staff code by DB
// trigger, duplicate email a loud 409, audit-logged), retail-scoped:
// only retail-family roles, gated by retail_catalog + the "users"
// module + the retail staff matrix (owner any retail role; the
// manager/supervisor every retail role except owner — Dec 5, 2026
// complete-access order, lib/retail-users). Passwords and PINs are
// SET ONLY — never returned, never logged.

async function gates(session: SessionClaims) {
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "users");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ATTENDANCE_MANAGER_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "users_manage");
  if (permDenied) return permDenied;
  return null;
}

/** The session tenant's business type (no-bakery sweep) — the
 *  karigar role exists only for a bakery tenant. */
async function tenantBusinessType(session: SessionClaims) {
  return withTenant(session.tenantId, (client) =>
    getTenantBusinessType(client, session.tenantId),
  );
}

// GET /api/retail/users — the tenant's users for the Users screen:
// identity + role + branch + active + whether a PIN is set (never
// the PIN or password, hashed or otherwise). Also returns the
// branches for the add form and the roles THIS actor may create.
export async function GET() {
  const session = await requireSession();
  const actorRole = session ? await sessionRole(session) : null;
  if (!session) return unauthorized();
  const denied = await gates(session);
  if (denied) return denied;

  const data = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT u.id AS user_id, u.full_name, u.email, u.phone,
              u.staff_code, u.is_active, u.branch_id, u.till_counter_no,
              r.name AS role_name, b.name AS branch_name,
              (c.pin_hash IS NOT NULL) AS has_pin,
              (s.user_id IS NOT NULL
                 AND s.last_seen_at > now() - interval '30 minutes')
                AS logged_in,
              s.source AS session_source,
              u.created_at
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN branches b ON b.id = u.branch_id
         LEFT JOIN user_credentials c ON c.user_id = u.id
         LEFT JOIN user_active_sessions s ON s.user_id = u.id
        -- Record-only staff (owner Dec 8, 2026: email NULL + role NULL)
        -- are payroll records, not login accounts — they never appear
        -- on the Users screen; they live under Payroll & HR.
        WHERE NOT (u.email IS NULL AND u.role_id IS NULL)
          -- Deleted user list/matrix se gayab (owner Dec 19:
          -- deleted Counter/Owner Inactive ban kar reh jata tha,
          -- delete nahi lagta tha). Soft-delete marker email
          -- 'deleted-<stamp>-...' hai; history row DB mein rehti
          -- hai, sirf Users screen par nahi dikhti. Deactivate
          -- kiya hua (Inactive) user dikhta rahega, Reactivate ke saath.
          AND NOT (u.email LIKE 'deleted-%')
        ORDER BY u.is_active DESC, u.full_name`,
    );
    const branches = await client.query(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY created_at",
    );
    // Branch lock (owner Dec 8, 2026): a non-owner only ever sees
    // their own branch in the add form — new staff they add belong
    // to that branch. The owner sees every branch.
    let visibleBranches = branches.rows;
    if (actorRole !== "owner") {
      const lock = await fetchActorBranchLock(
        client, session.tenantId, session.userId, actorRole);
      visibleBranches = branches.rows.filter((b) => b.id === lock.boundBranchId);
    }
    // No-bakery sweep: the karigar role exists only for a bakery
    // tenant, so a retail / department-store tenant never sees it
    // in the add form either.
    const businessType = await getTenantBusinessType(client, session.tenantId);
    // Per-user ticks (Dec 9): effective set + whether ticks were
    // ever saved (custom) or the user is on role access as before.
    const permRes = await client.query(
      `SELECT user_id, permission, allowed FROM retail_user_permissions`,
    );
    const rowsByUser = new Map<string, UserPermissionRow[]>();
    for (const r of permRes.rows as {
      user_id: string;
      permission: string;
      allowed: boolean;
    }[]) {
      const list = rowsByUser.get(r.user_id) ?? [];
      list.push({ permission: r.permission, allowed: r.allowed });
      rowsByUser.set(r.user_id, list);
    }
    const users = (res.rows as Record<string, unknown>[]).map((u) => {
      const rows = rowsByUser.get(u.user_id as string) ?? [];
      return {
        ...u,
        permissions: effectivePermissions(u.role_name as string | null, rows),
        permissions_custom: rows.length > 0,
      };
    });
    return { users, branches: visibleBranches, businessType };
  });
  return NextResponse.json({
    users: data.users,
    branches: data.branches,
    myRole: actorRole,
    myUserId: session.userId,
    myPermissions: await fetchMyPermissions(session),
    // Roles THIS actor may register (retail staff matrix): the owner
    // every retail role; the supervisor every retail role except owner.
    creatableRoles: retailMatrixRolesForBusinessType(data.businessType).filter((r) =>
      canRetailActorCreateRole(actorRole, r),
    ).map((r) => ({ role: r, label: RETAIL_MATRIX_ROLE_LABELS[r] })),
  });
}

// POST /api/retail/users — add a user (owner any retail role;
// supervisor every retail role except owner). Login is the email,
// exactly like every other account on the platform.
export async function POST(req: Request) {
  // Demo (owner Dec 21): demo1 is a proper owner with full
  // access — no demo-mode block here or anywhere tenant-side;
  // the nightly reset restores the fresh demo.
  const session = await requireSession();
  const actorRole = session ? await sessionRole(session) : null;
  if (!session) return unauthorized();
  const denied = await gates(session);
  if (denied) return denied;

  const body = await readJson(req);
  const parsed = parseRetailUserCreate(body);
  if ("error" in parsed) return badRequest(parsed.error);

  // Record-only (owner order Dec 8, 2026): "Create login account?"
  // unticked — no email, no role, no password, no PIN, no credentials
  // row, so this person can never log in. The users row is only the
  // identity payroll keys off (attendance, sheets, advances all join
  // user_id). Staff code uses the X series — the trigger's role
  // prefixes (O/S/C/…) never apply here because there is no role —
  // and the trigger keeps a pre-set code, so the X number is computed
  // in the same transaction.
  if (parsed.recordOnly) {
    if (parsed.branchId !== null && !isUuid(parsed.branchId)) {
      return badRequest("branchId is invalid");
    }
    // Branch lock (owner Dec 8, 2026): same rule as a login account —
    // a non-owner can only place staff in their own branch.
    if (actorRole !== "owner") {
      const lock = await withTenant(session.tenantId, (client) =>
        fetchActorBranchLock(client, session.tenantId, session.userId, actorRole));
      const refused = branchLockRefused(lock, parsed.branchId);
      if (refused) return forbidden(refused);
    }
    try {
      const result = await withTenant(session.tenantId, async (client) => {
        // Same name kabhi dobara nahi (owner Dec 19) — record-only bhi.
        if (await retailUserNameTaken(client, session.tenantId, parsed.name)) {
          return { nameConflict: true as const };
        }
        let branch = parsed.branchId;
        if (branch) {
          const b = await client.query(
            "SELECT id FROM branches WHERE id = $1 AND is_active = true",
            [branch],
          );
          if (b.rowCount === 0) return { badBranch: true as const };
        } else if (actorRole !== "owner") {
          const lock = await fetchActorBranchLock(
            client, session.tenantId, session.userId, actorRole);
          branch = lock.boundBranchId;
        } else {
          const b = await client.query(
            "SELECT id FROM branches ORDER BY created_at ASC LIMIT 1",
          );
          branch = b.rows[0]?.id ?? null;
        }
        const next = await client.query<{ next_n: string }>(
          `SELECT coalesce(max(substring(staff_code from 2)::integer), 0) + 1 AS next_n
             FROM users WHERE tenant_id = $1 AND staff_code ~ '^X[0-9]+$'`,
          [session.tenantId],
        );
        const staffCode = `X${String(next.rows[0].next_n).padStart(3, "0")}`;
        const userRes = await client.query<{ id: string; staff_code: string | null }>(
          `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, phone, is_active, staff_code)
           VALUES ($1, $2, NULL, $3, NULL, $4, false, $5) RETURNING id, staff_code`,
          [session.tenantId, branch, parsed.name, parsed.phone, staffCode],
        );
        const userId = userRes.rows[0].id;
        await audit(client, session, "staff.create_record_only", "users", userId, {
          name: parsed.name,
          record_only: true,
          surface: "retail_users",
        });
        return {
          user: {
            user_id: userId,
            full_name: parsed.name,
            email: null,
            role_name: null,
            staff_code: userRes.rows[0].staff_code,
            pin_set: false,
          },
        };
      });
      if ("nameConflict" in result && result.nameConflict) {
        return NextResponse.json(
          { error: retailUserNameTakenError(parsed.name), code: "NAME_TAKEN" },
          { status: 409 },
        );
      }
      if ("badBranch" in result && result.badBranch) return badRequest("Branch not found");
      return NextResponse.json(
        { user: result.user, user_id: result.user.user_id },
        { status: 201 },
      );
    } catch (err) {
      const mapped = pgErrorResponse(err);
      if (mapped) return mapped;
      throw err;
    }
  }

  if (!parsed.role || !canRetailActorCreateRole(actorRole, parsed.role)) {
    return forbidden(
      actorRole === "supervisor" && parsed.role === "owner"
        ? "Managers cannot add an owner account"
        : "You cannot add users with this role",
    );
  }
  // No-bakery sweep: the karigar role exists only for a bakery
  // tenant — a direct call must not create one for retail.
  if (
    !isRetailMatrixRoleAllowedForBusinessType(
      parsed.role,
      await tenantBusinessType(session),
    )
  ) {
    return forbidden("The Karigar role is only available for bakery tenants");
  }
  if (parsed.password.length < 4) {
    return NextResponse.json(
      { error: "Password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  if (parsed.pin !== null && !isValidPinFormat(parsed.pin)) {
    return NextResponse.json(
      { error: "PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  if (parsed.branchId !== null && !isUuid(parsed.branchId)) {
    return badRequest("branchId is invalid");
  }
  // Branch lock: a non-owner adding staff can only place them in
  // their own branch (absent = their branch, enforced below).
  if (actorRole !== "owner") {
    const lock = await withTenant(session.tenantId, (client) =>
      fetchActorBranchLock(client, session.tenantId, session.userId, actorRole));
    const refused = branchLockRefused(lock, parsed.branchId);
    if (refused) return forbidden(refused);
  }

  // Per-user ticks (Dec 9): optional — the Users screen sends the
  // role preset as edited by the owner. Absent = role access as
  // before (no rows), so older callers keep today's behaviour.
  let ticks: string[] | null = null;
  if (body && body.permissions !== undefined) {
    const parsedTicks = parsePermissionTicks(body.permissions);
    if ("error" in parsedTicks) return badRequest(parsedTicks.error);
    const grantError = validatePermissionGrant({
      actorRole: actorRole,
      actorEffective: await fetchMyPermissions(session),
      targetRole: parsed.role,
      ticks: parsedTicks.ticks,
    });
    if (grantError) return forbidden(grantError.error);
    ticks = parsedTicks.ticks;
  }

  const passwordHash = await bcrypt.hash(parsed.password, 10);
  const pinHash = parsed.pin ? await bcrypt.hash(parsed.pin, 10) : null;

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      // Same name kabhi dobara nahi (owner Dec 19): live par bhi,
      // offline main par bhi — ek naam, ek user, hisaab alag.
      if (await retailUserNameTaken(client, session.tenantId, parsed.name)) {
        return { nameConflict: true as const };
      }
      const dupe = await client.query(
        "SELECT id FROM users WHERE email IS NOT NULL AND (lower(email) = lower($1) OR lower(split_part(email, '@', 1)) = lower(split_part($1, '@', 1))) LIMIT 1",
        [parsed.email],
      );
      if (dupe.rowCount && dupe.rowCount > 0) return { conflict: true as const };
      let branch = parsed.branchId;
      if (branch) {
        const b = await client.query(
          "SELECT id FROM branches WHERE id = $1 AND is_active = true",
          [branch],
        );
        if (b.rowCount === 0) return { badBranch: true as const };
      } else if (actorRole !== "owner") {
        const lock = await fetchActorBranchLock(
          client, session.tenantId, session.userId, actorRole);
        branch = lock.boundBranchId;
      } else {
        const b = await client.query(
          "SELECT id FROM branches ORDER BY created_at ASC LIMIT 1",
        );
        branch = b.rows[0]?.id ?? null;
      }
      const roleRes = await client.query<{ id: string }>(
        `INSERT INTO roles (tenant_id, name, permissions)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [session.tenantId, parsed.role, parsed.role === "owner" ? { all: true } : {}],
      );
      const userRes = await client.query<{ id: string; staff_code: string | null }>(
        `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, phone)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, staff_code`,
        [session.tenantId, branch, roleRes.rows[0].id, parsed.name, parsed.email, parsed.phone],
      );
      const userId = userRes.rows[0].id;
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
         VALUES ($1, $2, $3, $4)`,
        [userId, session.tenantId, passwordHash, pinHash],
      );
      if (ticks !== null) {
        await storeUserPermissions(client, session.tenantId, userId, ticks);
      }
      // Till identity at once (owner Dec 18): a new Counter 3, 4,
      // ... user gets their own seat now — not at first login —
      // so Counter History shows their card and the owner can
      // see exactly which counter this user is. A name asking
      // for a seat someone already holds gets the next free
      // seat plus a plain warning, never a shared drawer.
      const tillCounterNo = await ensureTillCounterNo(
        client,
        session.tenantId,
        userId,
      );
      const tillWarning = counterNameWarning({
        name: parsed.name,
        email: parsed.email,
        assignedCounterNo: tillCounterNo,
      });
      await audit(client, session, "staff.create", "users", userId, {
        name: parsed.name,
        email: parsed.email,
        role: parsed.role,
        pin_set: parsed.pin !== null,
        created_by_role: actorRole,
        till_counter_no: tillCounterNo,
        ...(ticks !== null ? { permissions: ticks } : {}),
        surface: "retail_users",
      });
      return {
        conflict: false as const,
        user: {
          user_id: userId,
          full_name: parsed.name,
          email: parsed.email,
          role_name: parsed.role,
          staff_code: userRes.rows[0].staff_code,
          pin_set: parsed.pin !== null,
          till_counter_no: tillCounterNo,
          till_label:
            tillCounterNo === null ? null : tillLabel(tillCounterNo),
          till_warning: tillWarning,
        },
      };
    });
    if ("nameConflict" in result && result.nameConflict) {
      return NextResponse.json(
        { error: retailUserNameTakenError(parsed.name), code: "NAME_TAKEN" },
        { status: 409 },
      );
    }
    if ("conflict" in result && result.conflict) {
      return NextResponse.json(
        {
          error: `A user with login email "${parsed.email}" already exists in this shop`,
          code: "EMAIL_TAKEN",
        },
        { status: 409 },
      );
    }
    if ("badBranch" in result && result.badBranch) return badRequest("Branch not found");
    return NextResponse.json(
      { user: result.user, user_id: result.user.user_id },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
