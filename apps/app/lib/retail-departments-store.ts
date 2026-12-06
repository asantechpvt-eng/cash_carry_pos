// DB access for departments (155) — shared by the
// /api/retail/departments routes and the counter / products pages
// that render department filter chips. Every query runs inside the
// caller's withTenant transaction, so RLS confines all reads/writes
// to the caller's tenant.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import type { DepartmentInput } from "@/lib/departments";

export interface DepartmentRow {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  name: string;
  code: string | null;
  manager_user_id: string | null;
  manager_name: string | null;
  is_active: boolean;
  /** Phase 4 (168): the counter this department owns as its own
   *  till, or null when the department is a reporting group only. */
  counter_no: number | null;
  /** 169: whether this department is a karkhana production section
   * (departments ARE the sections). */
  is_production_section: boolean;
  product_count: number;
  created_at: string;
  updated_at: string;
}

const DEPT_COLS = `d.id, d.branch_id, b.name AS branch_name, d.name, d.code,
  d.manager_user_id, u.full_name AS manager_name, d.is_active,
  d.counter_no, d.is_production_section, d.created_at, d.updated_at,
  (SELECT count(*)::int FROM products p WHERE p.department_id = d.id) AS product_count`;

const DEPT_FROM = `departments d
  LEFT JOIN branches b ON b.id = d.branch_id
  LEFT JOIN users u ON u.id = d.manager_user_id`;

function present(row: Record<string, unknown>): DepartmentRow {
  return {
    id: row.id as string,
    branch_id: (row.branch_id as string | null) ?? null,
    branch_name: (row.branch_name as string | null) ?? null,
    name: row.name as string,
    code: (row.code as string | null) ?? null,
    manager_user_id: (row.manager_user_id as string | null) ?? null,
    manager_name: (row.manager_name as string | null) ?? null,
    is_active: row.is_active === true,
    counter_no:
      row.counter_no === null || row.counter_no === undefined
        ? null
        : Number(row.counter_no),
    is_production_section: row.is_production_section !== false,
    product_count: Number(row.product_count ?? 0),
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

/** Every department, chain-wide first, then per branch, by name. */
export async function fetchDepartments(
  client: PoolClient,
): Promise<DepartmentRow[]> {
  const res = await client.query(
    `SELECT ${DEPT_COLS} FROM ${DEPT_FROM}
      ORDER BY d.branch_id NULLS FIRST, d.name`,
  );
  return res.rows.map(present);
}

export async function fetchDepartment(
  client: PoolClient,
  departmentId: string,
): Promise<DepartmentRow | null> {
  const res = await client.query(
    `SELECT ${DEPT_COLS} FROM ${DEPT_FROM} WHERE d.id = $1`,
    [departmentId],
  );
  if (res.rowCount === 0) return null;
  return present(res.rows[0]);
}

export type DepartmentOutcome =
  | { value: DepartmentRow }
  | { error: string; status: number; missing?: boolean };

/**
 * Phase 4 (168) counter conflict: a counter belongs to at most one
 * department per branch. A chain-wide department (branch_id NULL)
 * binds its counter at EVERY branch, so it conflicts with any other
 * department on that counter; a branch-specific department conflicts
 * with a chain-wide one on the same counter and with another
 * department of the same branch. The unique indexes in 164 are the
 * backstop — a race still surfaces as a 409 through the route's pg
 * error mapping, never a 500.
 */
async function checkCounterConflict(
  client: PoolClient,
  counterNo: number | null | undefined,
  branchId: string | null,
  excludeId?: string,
): Promise<{ error: string; status: number } | null> {
  if (counterNo === null || counterNo === undefined) return null;
  const clash = await client.query(
    `SELECT id, name, branch_id FROM departments
      WHERE counter_no = $1
        AND (branch_id IS NULL OR branch_id IS NOT DISTINCT FROM $2)
        AND ($3::uuid IS NULL OR id <> $3)
      ORDER BY branch_id NULLS LAST LIMIT 1`,
    [counterNo, branchId, excludeId ?? null],
  );
  if (clash.rowCount === 0) return null;
  const row = clash.rows[0];
  const scope =
    row.branch_id === null ? " (all branches)" : " at this branch";
  return {
    error: `Counter ${counterNo} already belongs to "${row.name as string}"${scope}. Pick a different counter number.`,
    status: 409,
  };
}

/**
 * Create a department. The (tenant_id, branch_id, name) UNIQUE in
 * 145 plus the chain-wide partial index are the backstops for the
 * pre-check below — a race still surfaces as a 409 through the
 * route's pg error mapping, never a 500.
 */
export async function createDepartment(
  client: PoolClient,
  session: SessionClaims,
  input: DepartmentInput,
): Promise<DepartmentOutcome> {
  if (input.branch_id) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [
      input.branch_id,
    ]);
    if (b.rowCount === 0) return { error: "Branch not found", status: 400 };
  }
  if (input.manager_user_id) {
    const m = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = true",
      [input.manager_user_id],
    );
    if (m.rowCount === 0) return { error: "Manager not found", status: 400 };
  }
  const dup = await client.query(
    `SELECT id FROM departments
      WHERE lower(name) = lower($1)
        AND branch_id IS NOT DISTINCT FROM $2`,
    [input.name, input.branch_id],
  );
  if (dup.rowCount) {
    return {
      error: `A department named "${input.name}" already exists${input.branch_id ? " for this branch" : ""}`,
      status: 409,
    };
  }
  const counterClash = await checkCounterConflict(
    client,
    input.counter_no,
    input.branch_id,
  );
  if (counterClash) return counterClash;
  const res = await client.query(
    `INSERT INTO departments (tenant_id, branch_id, name, code, manager_user_id, is_active, counter_no, is_production_section)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      session.tenantId,
      input.branch_id,
      input.name,
      input.code,
      input.manager_user_id,
      input.is_active,
      input.counter_no,
      input.is_production_section,
    ],
  );
  const id = res.rows[0].id as string;
  await audit(client, session, "retail.department.create", "department", id, {
    name: input.name,
    branch_id: input.branch_id,
  });
  return { value: (await fetchDepartment(client, id))! };
}

/** Update a department. Absent fields keep their values (the route
 *  passes parseDepartmentPatch's partial object). */
export async function updateDepartment(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  patch: Partial<DepartmentInput>,
): Promise<DepartmentOutcome> {
  const existing = await fetchDepartment(client, departmentId);
  if (!existing) return { error: "Department not found", status: 404, missing: true };
  if (patch.branch_id !== undefined && patch.branch_id !== null) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [
      patch.branch_id,
    ]);
    if (b.rowCount === 0) return { error: "Branch not found", status: 400 };
  }
  if (patch.manager_user_id !== undefined && patch.manager_user_id !== null) {
    const m = await client.query(
      "SELECT id FROM users WHERE id = $1 AND is_active = true",
      [patch.manager_user_id],
    );
    if (m.rowCount === 0) return { error: "Manager not found", status: 400 };
  }
  const nextName = patch.name ?? existing.name;
  const nextBranch = patch.branch_id !== undefined ? patch.branch_id : existing.branch_id;
  const dup = await client.query(
    `SELECT id FROM departments
      WHERE lower(name) = lower($1)
        AND branch_id IS NOT DISTINCT FROM $2
        AND id <> $3`,
    [nextName, nextBranch, departmentId],
  );
  if (dup.rowCount) {
    return {
      error: `A department named "${nextName}" already exists${nextBranch ? " for this branch" : ""}`,
      status: 409,
    };
  }
  const nextCounter =
    patch.counter_no !== undefined ? patch.counter_no : existing.counter_no;
  const counterClash = await checkCounterConflict(
    client,
    nextCounter,
    nextBranch,
    departmentId,
  );
  if (counterClash) return counterClash;
  await client.query(
    `UPDATE departments SET
       branch_id = $1, name = $2, code = $3, manager_user_id = $4,
       is_active = $5, counter_no = $6, is_production_section = $7, updated_at = now()
     WHERE id = $8`,
    [
      nextBranch,
      nextName,
      patch.code !== undefined ? patch.code : existing.code,
      patch.manager_user_id !== undefined
        ? patch.manager_user_id
        : existing.manager_user_id,
      patch.is_active !== undefined ? patch.is_active : existing.is_active,
      nextCounter,
      patch.is_production_section !== undefined
        ? patch.is_production_section
        : existing.is_production_section,
      departmentId,
    ],
  );
  await audit(client, session, "retail.department.update", "department", departmentId, {
    name: nextName,
  });
  return { value: (await fetchDepartment(client, departmentId))! };
}

/**
 * Delete a department. Products in it fall back to General
 * (products.department_id is ON DELETE SET NULL in 145) — but a
 * department that still HAS products is refused with a plain 409:
 * the owner reassigns or deletes those products first, so a delete
 * can never silently orphan a shelf of stock into General.
 */
export async function deleteDepartment(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
): Promise<{ deleted: true } | { error: string; status: number; missing?: boolean }> {
  const existing = await fetchDepartment(client, departmentId);
  if (!existing) return { error: "Department not found", status: 404, missing: true };
  if (existing.product_count > 0) {
    return {
      error: `Department "${existing.name}" still has ${existing.product_count} product(s). Move them to another department (or General) first.`,
      status: 409,
    };
  }
  await client.query("DELETE FROM departments WHERE id = $1", [departmentId]);
  await audit(client, session, "retail.department.delete", "department", departmentId, {
    name: existing.name,
  });
  return { deleted: true };
}
