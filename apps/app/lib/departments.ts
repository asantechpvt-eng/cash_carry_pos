// Departments (145, Phase B/D1, spec §3.2) — pure parsing +
// validation for the /api/retail/departments routes. No DB — so
// lib/departments.test.ts can cover it directly.
//
// A department is a reporting + counter-organisation dimension,
// NOT a separate till by default: name (required), code (short
// label, optional), branch_id (NULL = chain-wide, otherwise the
// branch it belongs to), manager_user_id (NULL = no manager
// assigned), is_active. Products with no department show under
// "General". Phase 4 (168): when the owner switches department
// tills ON, counter_no binds a department to its own counter —
// that counter then sells only this department's products.

/** A UUID value, or null when it is not one. */
export function asUuid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  )
    ? value
    : null;
}

function reqString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function optString(value: unknown, max = 200): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

export interface DepartmentInput {
  name: string;
  code: string | null;
  branch_id: string | null;
  manager_user_id: string | null;
  is_active: boolean;
  /** 169: whether this department is a karkhana production section
   * (default true — a department is both a shop group and a
   * production team; the owner switches OFF a packaged-goods
   * department such as General Store). */
  is_production_section: boolean;
  /** Phase 4 (168): the counter this department owns as its own
   *  till (null = no own till — the department stays a reporting
   *  group only). A counter belongs to at most one department per
   *  branch; a chain-wide department binds its counter at every
   *  branch. */
  counter_no: number | null;
}

/** A counter number: a positive whole number, or null when absent. */
function asCounterNo(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 1) return undefined;
  return n;
}

/** Parse a POST /api/retail/departments body:
 *    { name, code?, branchId?, managerUserId?, isActive? }
 *  branchId / managerUserId must be UUIDs when given; an empty
 *  string clears them (chain-wide / no manager). */
export function parseDepartmentBody(
  body: Record<string, unknown>,
): DepartmentInput | { error: string } {
  const name = reqString(body.name, 200);
  if (!name) return { error: "Department name is required" };
  const code = optString(body.code ?? body.code, 40);
  if (code === undefined) return { error: "code must be a string" };
  const rawBranch = body.branchId ?? body.branch_id;
  let branch_id: string | null = null;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    branch_id = asUuid(rawBranch);
    if (!branch_id) return { error: "branchId must be a valid id" };
  }
  const rawManager = body.managerUserId ?? body.manager_user_id;
  let manager_user_id: string | null = null;
  if (rawManager !== undefined && rawManager !== null && rawManager !== "") {
    manager_user_id = asUuid(rawManager);
    if (!manager_user_id) return { error: "managerUserId must be a valid id" };
  }
  let is_active = true;
  if (body.isActive !== undefined && body.isActive !== null) {
    if (typeof body.isActive !== "boolean")
      return { error: "isActive must be a boolean" };
    is_active = body.isActive;
  }
  const counter_no = asCounterNo(body.counterNo ?? body.counter_no);
  if (counter_no === undefined)
    return { error: "counterNo must be a positive whole number" };
  let is_production_section = true;
  const rawProd = body.isProductionSection ?? body.is_production_section;
  if (rawProd !== undefined && rawProd !== null) {
    if (typeof rawProd !== "boolean")
      return { error: "isProductionSection must be a boolean" };
    is_production_section = rawProd;
  }
  return { name, code, branch_id, manager_user_id, is_active, counter_no, is_production_section };
}

/**
 * Parse a PATCH body: every field is optional and absent means
 * "keep". A field explicitly set to null clears it (code, branch,
 * manager); is_active must be a boolean when present.
 */
export function parseDepartmentPatch(
  body: Record<string, unknown>,
): Partial<DepartmentInput> | { error: string } {
  const patch: Partial<DepartmentInput> = {};
  if (body.name !== undefined) {
    const name = reqString(body.name, 200);
    if (!name) return { error: "Department name is required" };
    patch.name = name;
  }
  if (body.code !== undefined) {
    const code = optString(body.code, 40);
    if (code === undefined) return { error: "code must be a string" };
    patch.code = code;
  }
  if (body.branchId !== undefined || body.branch_id !== undefined) {
    // NOTE: no ?? here — an explicit null must stay null (clear
    // the branch); ?? would turn it into undefined and the UUID
    // check below would wrongly refuse it.
    const raw = body.branchId !== undefined ? body.branchId : body.branch_id;
    if (raw === null || raw === "") {
      patch.branch_id = null;
    } else {
      const id = asUuid(raw);
      if (!id) return { error: "branchId must be a valid id" };
      patch.branch_id = id;
    }
  }
  if (body.managerUserId !== undefined || body.manager_user_id !== undefined) {
    const raw =
      body.managerUserId !== undefined ? body.managerUserId : body.manager_user_id;
    if (raw === null || raw === "") {
      patch.manager_user_id = null;
    } else {
      const id = asUuid(raw);
      if (!id) return { error: "managerUserId must be a valid id" };
      patch.manager_user_id = id;
    }
  }
  if (body.isActive !== undefined && body.isActive !== null) {
    if (typeof body.isActive !== "boolean")
      return { error: "isActive must be a boolean" };
    patch.is_active = body.isActive;
  }
  if (body.counterNo !== undefined || body.counter_no !== undefined) {
    // NOTE: no ?? here — an explicit null must stay null (clear
    // the till); ?? would turn it into undefined and the counter
    // check below would wrongly refuse it.
    const raw = body.counterNo !== undefined ? body.counterNo : body.counter_no;
    const counter_no = asCounterNo(raw);
    if (counter_no === undefined)
      return { error: "counterNo must be a positive whole number" };
    patch.counter_no = counter_no;
  }
  if (body.isProductionSection !== undefined || body.is_production_section !== undefined) {
    const raw =
      body.isProductionSection !== undefined
        ? body.isProductionSection
        : body.is_production_section;
    if (typeof raw !== "boolean")
      return { error: "isProductionSection must be a boolean" };
    patch.is_production_section = raw;
  }
  return patch;
}

/** The "General" bucket: products with no department. The counter
 *  and products list render it as a chip/row of its own, so a shop
 *  that never creates a department sees one group, not zero. */
export const GENERAL_DEPARTMENT_ID = null;
export const GENERAL_DEPARTMENT_NAME = "General";
