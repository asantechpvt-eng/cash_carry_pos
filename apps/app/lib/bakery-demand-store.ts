// ============================================================================
// Bakery demand store — departments-as-sections (169, Nov 2026)
// ============================================================================
// Departments ARE the sections (owner decision 10 Nov 17:24): a
// karigar is assigned to ONE department, raises demands for that
// department, and the demand is issued from karkhana raw stock —
// never a purchase, never a receive. Demand workflow: pending →
// approved → issued, or pending → rejected (reason required). Nobody
// decides their own demand; the approver trims quantities first; an
// approved demand is issued exactly once, all-or-nothing (a short
// line refuses the whole issue, and the shortfall is re-demanded in
// one tap when the setting allows). All functions run inside the
// caller's withTenant transaction. Every error is a plain sentence.
// ============================================================================

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { isDemoMode } from "@/lib/demo-mode";
import { fetchKarkhanaLocation } from "@/lib/bakery-locations";
import {
  fetchIngredientFefoCost,
} from "@/lib/bakery-store";
import {
  departmentBalance,
  fetchDepartmentBalances,
  issueToDepartment,
  type DepartmentBalanceRow,
} from "@/lib/bakery-section-stock-store";
import {
  canDecideDemand,
  canIssueDemand,
  demandLineShortfall,
  isOwnDemand,
  resolveBakeryDemandSettings,
  type BakeryDemandDecisionInput,
  type BakeryDemandInput,
  type BakeryDemandSettings,
  type BakeryDemandStatus,
  type BakeryDemandTemplateInput,
  type BakeryDemandUrgency,
} from "@/lib/bakery-demands";

export type DemandOutcome<T> =
  | { value: T }
  | { error: string; status: number; code?: string; missing?: boolean };

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fmtQty(qty: number, unit?: string | null): string {
  const text = String(Math.round(qty * 1000) / 1000);
  return unit ? `${text} ${unit}` : text;
}

/** The demand settings row (tenant_settings, migration 169) —
 * the approval mode, the auto-approve limit, the shortfall
 * re-demand toggle and karigar stock visibility. */
export async function fetchDemandSettings(
  client: PoolClient,
  tenantId: string,
): Promise<BakeryDemandSettings> {
  const row = await client.query(
    `SELECT bakery_demand_approval_mode, bakery_demand_auto_approve_limit_paisa,
            bakery_demand_shortfall_redemand, bakery_section_stock_visible_to_karigar
       FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveBakeryDemandSettings(row.rows[0] ?? null);
}

// ---------------------------------------------------------------------------
// Sections — departments as production teams
// ---------------------------------------------------------------------------

export interface SectionKarigarRow {
  id: string;
  name: string;
}

export interface DepartmentSectionRow {
  id: string;
  name: string;
  code: string | null;
  branchId: string | null;
  branchName: string | null;
  managerName: string | null;
  isActive: boolean;
  isProductionSection: boolean;
  karigars: SectionKarigarRow[];
  recipeCount: number;
  stockValuePaisa: number;
  openDemandCount: number;
}

export async function fetchSections(
  client: PoolClient,
  tenantId: string,
  opts?: { productionOnly?: boolean },
): Promise<DepartmentSectionRow[]> {
  const params: unknown[] = [tenantId];
  let extra = "";
  if (opts?.productionOnly) {
    extra = " AND d.is_production_section = true";
  }
  const rows = await client.query<{
    id: string;
    name: string;
    code: string | null;
    branch_id: string | null;
    branch_name: string | null;
    manager_name: string | null;
    is_active: boolean;
    is_production_section: boolean;
  }>(
    `SELECT d.id, d.name, d.code, d.branch_id, b.name AS branch_name,
            m.full_name AS manager_name, d.is_active, d.is_production_section
       FROM departments d
       LEFT JOIN branches b ON b.id = d.branch_id
       LEFT JOIN users m ON m.id = d.manager_user_id
      WHERE d.tenant_id = $1${extra}
      ORDER BY d.name`,
    params,
  );
  const out: DepartmentSectionRow[] = [];
  for (const row of rows.rows) {
    const karigars = await client.query<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM users
        WHERE tenant_id = $1 AND bakery_department_id = $2 AND is_active = true
        ORDER BY full_name`,
      [tenantId, row.id],
    );
    const recipes = await client.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM bakery_recipes
        WHERE tenant_id = $1 AND department_id = $2 AND is_active = true`,
      [tenantId, row.id],
    );
    const balances = await fetchDepartmentBalances(client, tenantId, row.id);
    const stockValuePaisa = balances.reduce((s, b) => s + b.stockValuePaisa, 0);
    const demands = await client.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM bakery_demands
        WHERE tenant_id = $1 AND department_id = $2 AND status IN ('pending', 'approved')`,
      [tenantId, row.id],
    );
    out.push({
      id: row.id,
      name: row.name,
      code: row.code,
      branchId: row.branch_id,
      branchName: row.branch_name,
      managerName: row.manager_name,
      isActive: row.is_active,
      isProductionSection: row.is_production_section,
      karigars: karigars.rows.map((k) => ({ id: k.id, name: k.full_name })),
      recipeCount: num(recipes.rows[0]?.n),
      stockValuePaisa,
      openDemandCount: num(demands.rows[0]?.n),
    });
  }
  return out;
}

export interface KarigarUserRow {
  id: string;
  name: string;
  email: string | null;
  departmentId: string | null;
  departmentName: string | null;
}

/** The department the signed-in user is assigned to (their section),
 * or null when they have none. The routes use it to scope a karigar
 * to their own department — never another's. */
export async function fetchOwnDepartmentId(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<string | null> {
  const row = await client.query<{ bakery_department_id: string | null }>(
    "SELECT bakery_department_id FROM users WHERE id = $1 AND tenant_id = $2",
    [userId, tenantId],
  );
  return row.rows[0]?.bakery_department_id ?? null;
}

/** Karigar-role users in the tenant, with their assigned department. */
export async function fetchKarigarUsers(
  client: PoolClient,
  tenantId: string,
): Promise<KarigarUserRow[]> {
  const rows = await client.query<{
    id: string;
    full_name: string;
    email: string | null;
    bakery_department_id: string | null;
    department_name: string | null;
  }>(
    `SELECT u.id, u.full_name, u.email, u.bakery_department_id,
            d.name AS department_name
       FROM users u
       JOIN roles r ON r.id = u.role_id AND r.name = 'karigar'
       LEFT JOIN departments d ON d.id = u.bakery_department_id
      WHERE u.tenant_id = $1 AND u.is_active = true
      ORDER BY u.full_name`,
    [tenantId],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    name: row.full_name,
    email: row.email,
    departmentId: row.bakery_department_id,
    departmentName: row.department_name,
  }));
}

export async function assignKarigar(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  userId: string,
): Promise<DemandOutcome<{ userId: string; departmentId: string }>> {
  const dept = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = $1 AND tenant_id = $2",
    [departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  const user = await client.query<{
    id: string;
    full_name: string;
    role_name: string | null;
  }>(
    `SELECT u.id, u.full_name, r.name AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1 AND u.tenant_id = $2 AND u.is_active = true`,
    [userId, session.tenantId],
  );
  if (user.rowCount === 0)
    return { error: "Staff member not found", status: 404, missing: true };
  if (user.rows[0].role_name !== "karigar")
    return { error: `${user.rows[0].full_name} is not a karigar — only karigars are assigned to a department`, status: 400 };
  await client.query(
    "UPDATE users SET bakery_department_id = $1 WHERE id = $2",
    [departmentId, userId],
  );
  await audit(client, session, "bakery.section.assign_karigar", "department", departmentId, {
    user: user.rows[0].full_name,
    department: dept.rows[0].name,
  });
  return { value: { userId, departmentId } };
}

export async function unassignKarigar(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  userId: string,
): Promise<DemandOutcome<{ userId: string }>> {
  const current = await client.query<{ bakery_department_id: string | null; full_name: string }>(
    `SELECT bakery_department_id, full_name FROM users
      WHERE id = $1 AND tenant_id = $2`,
    [userId, session.tenantId],
  );
  if (current.rowCount === 0)
    return { error: "Staff member not found", status: 404, missing: true };
  if (current.rows[0].bakery_department_id !== departmentId)
    return { error: `${current.rows[0].full_name} is not assigned to this department`, status: 400 };
  await client.query(
    "UPDATE users SET bakery_department_id = NULL WHERE id = $1",
    [userId],
  );
  await audit(client, session, "bakery.section.unassign_karigar", "department", departmentId, {
    user: current.rows[0].full_name,
  });
  return { value: { userId } };
}

export async function setDepartmentProductionSection(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  isProductionSection: boolean,
): Promise<DemandOutcome<{ departmentId: string; isProductionSection: boolean }>> {
  const dept = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = $1 AND tenant_id = $2",
    [departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  await client.query(
    "UPDATE departments SET is_production_section = $1, updated_at = now() WHERE id = $2",
    [isProductionSection, departmentId],
  );
  await audit(
    client,
    session,
    "bakery.section.production_flag",
    "department",
    departmentId,
    { department: dept.rows[0].name, isProductionSection },
  );
  return { value: { departmentId, isProductionSection } };
}

// ---------------------------------------------------------------------------
// Demands
// ---------------------------------------------------------------------------

export interface DemandLineRow {
  id: string;
  rawMaterialProductId: string;
  rawMaterialName: string;
  unit: string;
  qtyRequested: number;
  qtyApproved: number | null;
  qtyIssued: number | null;
  urgency: BakeryDemandUrgency;
}

export interface DemandRow {
  id: string;
  departmentId: string;
  departmentName: string;
  requestedBy: string | null;
  requestedByName: string | null;
  status: BakeryDemandStatus;
  note: string | null;
  rejectReason: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  issuedByName: string | null;
  issuedAt: string | null;
  parentDemandId: string | null;
  autoApproved: boolean;
  totalValuePaisa: number;
  createdAt: string;
  updatedAt: string;
  lines: DemandLineRow[];
}

const DEMAND_HEAD_COLS = `d.id, d.department_id, dep.name AS department_name,
  d.requested_by, req.full_name AS requested_by_name, d.status, d.note,
  d.reject_reason, dec.full_name AS decided_by_name, d.decided_at,
  iss.full_name AS issued_by_name, d.issued_at, d.parent_demand_id,
  d.auto_approved, d.created_at, d.updated_at`;

const DEMAND_HEAD_FROM = `bakery_demands d
  JOIN departments dep ON dep.id = d.department_id
  LEFT JOIN users req ON req.id = d.requested_by
  LEFT JOIN users dec ON dec.id = d.decided_by
  LEFT JOIN users iss ON iss.id = d.issued_by`;

async function fetchDemandLines(
  client: PoolClient,
  tenantId: string,
  demandId: string,
): Promise<DemandLineRow[]> {
  const rows = await client.query<{
    id: string;
    raw_material_product_id: string;
    raw_material_name: string;
    unit: string;
    qty_requested: string;
    qty_approved: string | null;
    qty_issued: string | null;
    urgency: string;
  }>(
    `SELECT l.id, l.raw_material_product_id, p.name AS raw_material_name,
            p.base_unit AS unit, l.qty_requested::text AS qty_requested,
            l.qty_approved::text AS qty_approved,
            l.qty_issued::text AS qty_issued, l.urgency
       FROM bakery_demand_lines l
       JOIN products p ON p.id = l.raw_material_product_id
      WHERE l.tenant_id = $1 AND l.demand_id = $2
      ORDER BY p.name`,
    [tenantId, demandId],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    rawMaterialProductId: row.raw_material_product_id,
    rawMaterialName: row.raw_material_name,
    unit: row.unit || "",
    qtyRequested: num(row.qty_requested),
    qtyApproved: row.qty_approved === null ? null : num(row.qty_approved),
    qtyIssued: row.qty_issued === null ? null : num(row.qty_issued),
    urgency: row.urgency as BakeryDemandUrgency,
  }));
}

async function demandTotalValue(
  client: PoolClient,
  tenantId: string,
  demandId: string,
): Promise<number> {
  const rows = await client.query<{ total: string }>(
    `SELECT COALESCE(SUM(l.qty_requested * COALESCE(p.cost_paisa, 0)), 0)::text AS total
       FROM bakery_demand_lines l
       JOIN products p ON p.id = l.raw_material_product_id
      WHERE l.tenant_id = $1 AND l.demand_id = $2`,
    [tenantId, demandId],
  );
  return Math.round(num(rows.rows[0]?.total));
}

function toDemandRow(
  row: Record<string, unknown>,
  lines: DemandLineRow[],
  totalValuePaisa: number,
): DemandRow {
  return {
    id: row.id as string,
    departmentId: row.department_id as string,
    departmentName: row.department_name as string,
    requestedBy: (row.requested_by as string | null) ?? null,
    requestedByName: (row.requested_by_name as string | null) ?? null,
    status: row.status as BakeryDemandStatus,
    note: (row.note as string | null) ?? null,
    rejectReason: (row.reject_reason as string | null) ?? null,
    decidedByName: (row.decided_by_name as string | null) ?? null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    issuedByName: (row.issued_by_name as string | null) ?? null,
    issuedAt: row.issued_at ? String(row.issued_at) : null,
    parentDemandId: (row.parent_demand_id as string | null) ?? null,
    autoApproved: Boolean(row.auto_approved),
    totalValuePaisa,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lines,
  };
}

export async function fetchDemands(
  client: PoolClient,
  tenantId: string,
  opts?: {
    departmentId?: string;
    status?: string;
    requestedBy?: string;
    limit?: number;
  },
): Promise<DemandRow[]> {
  const params: unknown[] = [tenantId];
  const where: string[] = ["d.tenant_id = $1"];
  if (opts?.departmentId) {
    params.push(opts.departmentId);
    where.push(`d.department_id = $${params.length}`);
  }
  if (opts?.status) {
    params.push(opts.status);
    where.push(`d.status = $${params.length}`);
  }
  if (opts?.requestedBy) {
    params.push(opts.requestedBy);
    where.push(`d.requested_by = $${params.length}`);
  }
  const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
  params.push(limit);
  const rows = await client.query(
    `SELECT ${DEMAND_HEAD_COLS} FROM ${DEMAND_HEAD_FROM}
      WHERE ${where.join(" AND ")}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT $${params.length}`,
    params,
  );
  const out: DemandRow[] = [];
  for (const row of rows.rows) {
    const lines = await fetchDemandLines(client, tenantId, row.id as string);
    out.push(toDemandRow(row, lines, await demandTotalValue(client, tenantId, row.id as string)));
  }
  return out;
}

export async function fetchDemand(
  client: PoolClient,
  tenantId: string,
  demandId: string,
): Promise<DemandRow | null> {
  const rows = await client.query(
    `SELECT ${DEMAND_HEAD_COLS} FROM ${DEMAND_HEAD_FROM}
      WHERE d.tenant_id = $1 AND d.id = $2`,
    [tenantId, demandId],
  );
  if (rows.rowCount === 0) return null;
  const lines = await fetchDemandLines(client, tenantId, demandId);
  return toDemandRow(rows.rows[0], lines, await demandTotalValue(client, tenantId, demandId));
}

/** A karigar raises only for the department they are assigned to.
 * The owner / supervisor may raise for any production department. */
async function karigarDepartmentCheck(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
): Promise<string | null> {
  if (session.role !== "karigar") return null;
  const row = await client.query<{ bakery_department_id: string | null }>(
    "SELECT bakery_department_id FROM users WHERE id = $1 AND tenant_id = $2",
    [session.userId, session.tenantId],
  );
  const assigned = row.rows[0]?.bakery_department_id ?? null;
  if (assigned === null)
    return "You are not assigned to a department yet — ask the owner to assign you to one first";
  if (assigned !== departmentId)
    return "You can only raise a demand for your own department";
  return null;
}

async function validateDemandLines(
  client: PoolClient,
  tenantId: string,
  lines: Array<{ rawMaterialProductId: string; qtyRequested: number }>,
): Promise<string | null> {
  for (const line of lines) {
    const row = await client.query<{ name: string; is_sellable: boolean; is_active: boolean }>(
      "SELECT name, is_sellable, is_active FROM products WHERE id = $1 AND tenant_id = $2",
      [line.rawMaterialProductId, tenantId],
    );
    if (row.rowCount === 0) return "One raw material in this demand no longer exists";
    const product = row.rows[0];
    if (product.is_sellable !== false)
      return `${product.name} is a sellable product, not a raw material — demands are for raw materials only`;
    if (product.is_active !== true)
      return `${product.name} is inactive — activate it before demanding it`;
  }
  return null;
}

export async function createDemand(
  client: PoolClient,
  session: SessionClaims,
  input: BakeryDemandInput,
): Promise<DemandOutcome<DemandRow>> {
  const dept = await client.query<{ id: string; name: string; is_active: boolean; is_production_section: boolean }>(
    "SELECT id, name, is_active, is_production_section FROM departments WHERE id = $1 AND tenant_id = $2",
    [input.departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  if (dept.rows[0].is_active !== true)
    return { error: `${dept.rows[0].name} is inactive`, status: 400 };
  if (dept.rows[0].is_production_section !== true)
    return { error: `${dept.rows[0].name} is not a production department — demands are for production sections only`, status: 400 };
  const scopeError = await karigarDepartmentCheck(client, session, input.departmentId);
  if (scopeError) return { error: scopeError, status: 403 };
  const lineError = await validateDemandLines(client, session.tenantId, input.lines);
  if (lineError) return { error: lineError, status: 400 };

  // Auto-approve: the owner's rule — a small demand (FEFO value at
  // or under the limit) is approved by the system, never by a person
  // approving their own request.
  const settingsRow = await client.query(
    `SELECT bakery_demand_approval_mode, bakery_demand_auto_approve_limit_paisa,
            bakery_demand_shortfall_redemand, bakery_section_stock_visible_to_karigar
       FROM tenant_settings WHERE tenant_id = $1`,
    [session.tenantId],
  );
  const settings = resolveBakeryDemandSettings(settingsRow.rows[0]);
  let autoApproved = false;
  if (settings.approvalMode === "auto_under_limit" && settings.autoApproveLimitPaisa !== null) {
    const karkhana = await fetchKarkhanaLocation(client, session.tenantId);
    let valuePaisa = 0;
    for (const line of input.lines) {
      const unitCost =
        (await fetchIngredientFefoCost(client, line.rawMaterialProductId, karkhana?.id ?? null)) ?? 0;
      valuePaisa += Math.round(line.qtyRequested * unitCost);
    }
    if (valuePaisa <= settings.autoApproveLimitPaisa) autoApproved = true;
  }

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO bakery_demands
       (tenant_id, department_id, requested_by, status, note, auto_approved,
        decided_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $6 THEN now() ELSE NULL END, now())
     RETURNING id`,
    [
      session.tenantId,
      input.departmentId,
      session.userId,
      autoApproved ? "approved" : "pending",
      input.note ?? null,
      autoApproved,
    ],
  );
  const demandId = inserted.rows[0].id;
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO bakery_demand_lines
         (tenant_id, demand_id, raw_material_product_id, qty_requested, urgency, unit)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        session.tenantId,
        demandId,
        line.rawMaterialProductId,
        line.qtyRequested,
        line.urgency,
        line.unit ?? "",
      ],
    );
  }
  await audit(client, session, "bakery.demand.create", "demand", demandId, {
    department: dept.rows[0].name,
    lines: input.lines.length,
    autoApproved,
  });
  const created = await fetchDemand(client, session.tenantId, demandId);
  return { value: created! };
}

export async function decideDemand(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
  decision: BakeryDemandDecisionInput,
): Promise<DemandOutcome<DemandRow>> {
  const demand = await fetchDemand(client, session.tenantId, demandId);
  if (!demand) return { error: "Demand not found", status: 404, missing: true };
  if (!canDecideDemand(demand.status))
    return { error: `This demand is already ${demand.status} — a decided demand cannot be decided again`, status: 400 };
  if (!isDemoMode() && isOwnDemand(demand.requestedBy, session.userId))
    return { error: "You cannot decide your own demand — another person must approve or reject it", status: 403 };
  if (decision.rejectReason !== undefined) {
    await client.query(
      `UPDATE bakery_demands
          SET status = 'rejected', reject_reason = $2, decided_by = $3,
              decided_at = now(), updated_at = now()
        WHERE id = $1`,
      [demandId, decision.rejectReason, session.userId],
    );
    await audit(client, session, "bakery.demand.reject", "demand", demandId, {
      reason: decision.rejectReason,
    });
  } else {
    // The approver TRIMS quantities: an approved quantity may never
    // exceed what was requested, and a line the approver leaves out
    // is approved as zero (cut from the demand).
    const approved = new Map(
      decision.approvedLines.map((l) => [l.rawMaterialProductId, l.qtyApproved]),
    );
    for (const line of demand.lines) {
      const qtyApproved = approved.get(line.rawMaterialProductId) ?? 0;
      if (qtyApproved > line.qtyRequested)
        return {
          error: `Approved quantity for ${line.rawMaterialName} (${fmtQty(qtyApproved, line.unit)}) is more than requested (${fmtQty(line.qtyRequested, line.unit)}) — approval can only trim, never raise`,
          status: 400,
        };
    }
    for (const line of demand.lines) {
      const qtyApproved = approved.get(line.rawMaterialProductId) ?? 0;
      await client.query(
        `UPDATE bakery_demand_lines SET qty_approved = $2, updated_at = now()
          WHERE id = $1`,
        [line.id, qtyApproved],
      );
    }
    await client.query(
      `UPDATE bakery_demands
          SET status = 'approved', decided_by = $2, decided_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [demandId, session.userId],
    );
    await audit(client, session, "bakery.demand.approve", "demand", demandId, {
      lines: decision.approvedLines.length,
    });
  }
  return { value: (await fetchDemand(client, session.tenantId, demandId))! };
}

export async function issueDemand(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
): Promise<DemandOutcome<DemandRow>> {
  const demand = await fetchDemand(client, session.tenantId, demandId);
  if (!demand) return { error: "Demand not found", status: 404, missing: true };
  if (!canIssueDemand(demand.status))
    return { error: `This demand is ${demand.status} — only an approved demand can be issued`, status: 400 };
  if (!isDemoMode() && isOwnDemand(demand.requestedBy, session.userId))
    return { error: "You cannot issue your own demand — Production issues it to you", status: 403 };
  const karkhana = await fetchKarkhanaLocation(client, session.tenantId);
  if (!karkhana)
    return { error: "No production store is set up — add a store room location first", status: 400 };
  // ALL-OR-NOTHING: check every line's karkhana stock BEFORE issuing
  // any of them, so a short line never leaves a half-issued demand.
  for (const line of demand.lines) {
    const qtyApproved = line.qtyApproved ?? 0;
    if (qtyApproved <= 0) continue;
    const onHand = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(qty_on_hand), 0)::text AS total
         FROM stock_batches
        WHERE product_id = $1 AND location_id = $2 AND qty_on_hand > 0`,
      [line.rawMaterialProductId, karkhana.id],
    );
    if (num(onHand.rows[0]?.total) < qtyApproved) {
      return {
        error: `Not enough ${line.rawMaterialName} in the Production store — ${fmtQty(num(onHand.rows[0]?.total), line.unit)} on hand, ${fmtQty(qtyApproved, line.unit)} approved. Nothing was issued; ask for a smaller quantity or add stock first.`,
        status: 400,
        code: "SECTION_STOCK_SHORT",
      };
    }
  }
  for (const line of demand.lines) {
    const qtyApproved = line.qtyApproved ?? 0;
    if (qtyApproved <= 0) {
      await client.query(
        "UPDATE bakery_demand_lines SET qty_issued = 0, updated_at = now() WHERE id = $1",
        [line.id],
      );
      continue;
    }
    const issued = await issueToDepartment(
      client,
      session,
      demand.departmentId,
      line.rawMaterialProductId,
      qtyApproved,
      { refType: "demand", refId: demandId },
    );
    if ("error" in issued) return { error: issued.error, status: issued.status, code: issued.code };
    const issuedQty = issued.value.reduce((s, a) => s + a.qty, 0);
    await client.query(
      "UPDATE bakery_demand_lines SET qty_issued = $2, updated_at = now() WHERE id = $1",
      [line.id, issuedQty],
    );
  }
  await client.query(
    `UPDATE bakery_demands
        SET status = 'issued', issued_by = $2, issued_at = now(), updated_at = now()
      WHERE id = $1`,
    [demandId, session.userId],
  );
  await audit(client, session, "bakery.demand.issue", "demand", demandId, {
    department: demand.departmentName,
  });
  return { value: (await fetchDemand(client, session.tenantId, demandId))! };
}

export async function redemandShortfall(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
): Promise<DemandOutcome<DemandRow>> {
  const source = await fetchDemand(client, session.tenantId, demandId);
  if (!source) return { error: "Demand not found", status: 404, missing: true };
  if (source.status !== "issued")
    return { error: "Only an issued demand can have a shortfall re-demanded", status: 400 };
  const settingsRow = await client.query(
    "SELECT bakery_demand_shortfall_redemand FROM tenant_settings WHERE tenant_id = $1",
    [session.tenantId],
  );
  const settings = resolveBakeryDemandSettings(settingsRow.rows[0]);
  if (!settings.shortfallRedemand)
    return { error: "Shortfall re-demand is switched off in Bakery Settings", status: 400 };
  const short = source.lines
    .map((line) => ({
      rawMaterialProductId: line.rawMaterialProductId,
      qtyRequested: demandLineShortfall({
        rawMaterialProductId: line.rawMaterialProductId,
        qtyApproved: line.qtyApproved,
        qtyIssued: line.qtyIssued,
      }),
      urgency: line.urgency,
    }))
    .filter((line) => line.qtyRequested > 0);
  if (short.length === 0)
    return { error: "Nothing is short — everything approved was issued", status: 400 };
  const scopeError = await karigarDepartmentCheck(client, session, source.departmentId);
  if (scopeError) return { error: scopeError, status: 403 };
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO bakery_demands
       (tenant_id, department_id, requested_by, status, note, parent_demand_id)
     VALUES ($1,$2,$3,'pending',$4,$5)
     RETURNING id`,
    [
      session.tenantId,
      source.departmentId,
      session.userId,
      `Shortfall from demand ${source.id.slice(0, 8)}`,
      source.id,
    ],
  );
  const newId = inserted.rows[0].id;
  for (const line of short) {
    await client.query(
      `INSERT INTO bakery_demand_lines
         (tenant_id, demand_id, raw_material_product_id, qty_requested, urgency, unit)
       VALUES ($1,$2,$3,$4,$5,'')`,
      [session.tenantId, newId, line.rawMaterialProductId, line.qtyRequested, line.urgency],
    );
  }
  await audit(client, session, "bakery.demand.redemand", "demand", newId, {
    parent: source.id,
    lines: short.length,
  });
  return { value: (await fetchDemand(client, session.tenantId, newId))! };
}

// ---------------------------------------------------------------------------
// Demand templates
// ---------------------------------------------------------------------------

export interface DemandTemplateRow {
  id: string;
  departmentId: string;
  departmentName: string;
  name: string;
  createdByName: string | null;
  createdAt: string;
  lines: Array<{
    id: string;
    rawMaterialProductId: string;
    rawMaterialName: string;
    unit: string;
    qty: number;
    urgency: BakeryDemandUrgency;
  }>;
}

export async function fetchDemandTemplates(
  client: PoolClient,
  tenantId: string,
  departmentId?: string,
): Promise<DemandTemplateRow[]> {
  const params: unknown[] = [tenantId];
  let extra = "";
  if (departmentId) {
    params.push(departmentId);
    extra = ` AND t.department_id = $${params.length}`;
  }
  const rows = await client.query<{
    id: string;
    department_id: string;
    department_name: string;
    name: string;
    created_by_name: string | null;
    created_at: string;
  }>(
    `SELECT t.id, t.department_id, d.name AS department_name, t.name,
            u.full_name AS created_by_name, t.created_at
       FROM bakery_demand_templates t
       JOIN departments d ON d.id = t.department_id
       LEFT JOIN users u ON u.id = t.created_by
      WHERE t.tenant_id = $1${extra}
      ORDER BY d.name, t.name`,
    params,
  );
  const out: DemandTemplateRow[] = [];
  for (const row of rows.rows) {
    const lines = await client.query<{
      id: string;
      raw_material_product_id: string;
      raw_material_name: string;
      unit: string;
      qty: string;
      urgency: string;
    }>(
      `SELECT l.id, l.raw_material_product_id, p.name AS raw_material_name,
              p.base_unit AS unit, l.qty::text AS qty, l.urgency
         FROM bakery_demand_template_lines l
         JOIN products p ON p.id = l.raw_material_product_id
        WHERE l.tenant_id = $1 AND l.template_id = $2
        ORDER BY p.name`,
      [tenantId, row.id],
    );
    out.push({
      id: row.id,
      departmentId: row.department_id,
      departmentName: row.department_name,
      name: row.name,
      createdByName: row.created_by_name,
      createdAt: String(row.created_at),
      lines: lines.rows.map((l) => ({
        id: l.id,
        rawMaterialProductId: l.raw_material_product_id,
        rawMaterialName: l.raw_material_name,
        unit: l.unit || "",
        qty: num(l.qty),
        urgency: l.urgency as BakeryDemandUrgency,
      })),
    });
  }
  return out;
}

export async function createDemandTemplate(
  client: PoolClient,
  session: SessionClaims,
  input: BakeryDemandTemplateInput,
): Promise<DemandOutcome<DemandTemplateRow>> {
  const dept = await client.query<{ id: string; name: string; is_production_section: boolean }>(
    "SELECT id, name, is_production_section FROM departments WHERE id = $1 AND tenant_id = $2",
    [input.departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  if (dept.rows[0].is_production_section !== true)
    return { error: `${dept.rows[0].name} is not a production department`, status: 400 };
  const lineError = await validateDemandLines(
    client,
    session.tenantId,
    input.lines.map((l) => ({ rawMaterialProductId: l.rawMaterialProductId, qtyRequested: l.qty })),
  );
  if (lineError) return { error: lineError, status: 400 };
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO bakery_demand_templates (tenant_id, department_id, name, created_by)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, department_id, name) DO NOTHING
     RETURNING id`,
    [session.tenantId, input.departmentId, input.name, session.userId],
  );
  if (inserted.rowCount === 0)
    return { error: `A template named "${input.name}" already exists for ${dept.rows[0].name}`, status: 409 };
  const templateId = inserted.rows[0].id;
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO bakery_demand_template_lines
         (tenant_id, template_id, raw_material_product_id, qty, urgency)
       VALUES ($1,$2,$3,$4,$5)`,
      [session.tenantId, templateId, line.rawMaterialProductId, line.qty, line.urgency],
    );
  }
  await audit(client, session, "bakery.demand_template.create", "demand_template", templateId, {
    name: input.name,
    department: dept.rows[0].name,
  });
  const created = (await fetchDemandTemplates(client, session.tenantId, input.departmentId)).find(
    (t) => t.id === templateId,
  );
  return { value: created! };
}

export async function deleteDemandTemplate(
  client: PoolClient,
  session: SessionClaims,
  templateId: string,
): Promise<DemandOutcome<{ templateId: string }>> {
  const row = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM bakery_demand_templates WHERE id = $1 AND tenant_id = $2",
    [templateId, session.tenantId],
  );
  if (row.rowCount === 0)
    return { error: "Template not found", status: 404, missing: true };
  await client.query("DELETE FROM bakery_demand_templates WHERE id = $1", [templateId]);
  await audit(client, session, "bakery.demand_template.delete", "demand_template", templateId, {
    name: row.rows[0].name,
  });
  return { value: { templateId } };
}

export async function applyDemandTemplate(
  client: PoolClient,
  session: SessionClaims,
  templateId: string,
): Promise<DemandOutcome<DemandRow>> {
  const templates = await fetchDemandTemplates(client, session.tenantId);
  const template = templates.find((t) => t.id === templateId);
  if (!template) return { error: "Template not found", status: 404, missing: true };
  if (template.lines.length === 0)
    return { error: `Template "${template.name}" has no lines left — the raw materials were removed`, status: 400 };
  return createDemand(client, session, {
    departmentId: template.departmentId,
    note: `From template: ${template.name}`,
    lines: template.lines.map((l) => ({
      rawMaterialProductId: l.rawMaterialProductId,
      qtyRequested: l.qty,
      urgency: l.urgency,
    })),
  });
}

// ---------------------------------------------------------------------------
// My section — the karigar's own department
// ---------------------------------------------------------------------------

export interface MySectionSnapshot {
  departmentId: string;
  departmentName: string;
  balances: DepartmentBalanceRow[];
  runningLow: Array<{ productId: string; productName: string; unit: string; balanceQty: number; lowStockAlert: number }>;
  openDemands: DemandRow[];
  inProgressOrders: Array<{
    id: string;
    recipeName: string;
    status: string;
    plannedQty: number;
    startedByName: string | null;
  }>;
}

export async function fetchMySection(
  client: PoolClient,
  session: SessionClaims,
): Promise<DemandOutcome<MySectionSnapshot>> {
  const me = await client.query<{ bakery_department_id: string | null }>(
    "SELECT bakery_department_id FROM users WHERE id = $1 AND tenant_id = $2",
    [session.userId, session.tenantId],
  );
  const departmentId = me.rows[0]?.bakery_department_id ?? null;
  if (!departmentId)
    return { error: "You are not assigned to a department yet — ask the owner to assign you to one first", status: 400 };
  const dept = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = $1 AND tenant_id = $2",
    [departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Your assigned department no longer exists — ask the owner to assign you again", status: 400 };
  const balances = await fetchDepartmentBalances(client, session.tenantId, departmentId);
  const runningLow: MySectionSnapshot["runningLow"] = [];
  for (const balance of balances) {
    const alert = await client.query<{ low_stock_alert: number | null }>(
      "SELECT low_stock_alert FROM products WHERE id = $1",
      [balance.productId],
    );
    const threshold = alert.rows[0]?.low_stock_alert;
    if (threshold !== null && threshold !== undefined && balance.balanceQty <= threshold) {
      runningLow.push({
        productId: balance.productId,
        productName: balance.productName,
        unit: balance.unit,
        balanceQty: balance.balanceQty,
        lowStockAlert: threshold,
      });
    }
  }
  const openDemands = (await fetchDemands(client, session.tenantId, { departmentId })).filter(
    (d) => d.status === "pending" || d.status === "approved",
  );
  const orders = await client.query<{
    id: string;
    recipe_name: string;
    status: string;
    planned_qty: string;
    started_by_name: string | null;
  }>(
    `SELECT o.id, r.name AS recipe_name, o.status, o.planned_qty::text AS planned_qty,
            u.full_name AS started_by_name
       FROM bakery_production_orders o
       JOIN bakery_recipes r ON r.id = o.recipe_id
       LEFT JOIN users u ON u.id = o.produced_by
      WHERE o.tenant_id = $1 AND o.department_id = $2 AND o.status = 'in_progress'
      ORDER BY o.created_at DESC`,
    [session.tenantId, departmentId],
  );
  return {
    value: {
      departmentId,
      departmentName: dept.rows[0].name,
      balances,
      runningLow,
      openDemands,
      inProgressOrders: orders.rows.map((o) => ({
        id: o.id,
        recipeName: o.recipe_name,
        status: o.status,
        plannedQty: num(o.planned_qty),
        startedByName: o.started_by_name,
      })),
    },
  };
}
