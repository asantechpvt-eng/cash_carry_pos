// Section inventory + stock demands — the SERVER half (069).
// The pure rules (lifecycle, scoping, grouping, attribution) live in
// lib/section-inventory.ts and are unit-tested; this module is the
// database shape of those rules. Every function runs inside the
// caller's withTenant transaction, so RLS confines every read and
// write to the session's tenant.
//
// Receiving a demand writes through the ONE existing purchase path
// (recordManualMovement, kind 'purchase') — the same movement shape
// and audit row as a manual stock purchase, so the ledger, the COGS
// reports and the low-stock sweep all see demand stock exactly like
// any other purchase. There is no second stock engine.

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  baseUnitOf,
  fetchStockLevels,
  fetchUsageLast7d,
  qtyNum,
  recordManualMovement,
} from "@/lib/inventory";
import { daysOfStock } from "@/lib/days-of-stock";
import { milliPaisaToBasePaisa } from "@/lib/inventory-custom";
import { tradingDayOf } from "@/lib/reports";
import {
  notifyStockDemandDecided,
  notifyStockDemandNew,
  notifyStockDemandReceived,
} from "@/lib/notifications";
import {
  DEFAULT_SECTION_NAMES,
  canDecideDemand,
  demandStatusAfter,
  describeAdjustmentChanges,
  groupLinesByVendor,
  lineShortfall,
  planDemandAdjustment,
  redemandBlockedByFollowup,
  redemandShortfallLines,
  suggestDemandLines,
  summarizeIngredientUsage,
  summarizeSectionConsumption,
  usagePeriodDates,
  type AdjustmentLineInput,
  type DemandAction,
  type DemandLineInput,
  type DemandStatus,
  type SectionConsumption,
  type UsagePeriod,
  type VendorGroup,
} from "@/lib/section-inventory";

/* ------------------------------ sections ----------------------------- */

export interface SectionRow {
  id: string;
  name: string;
  is_active: boolean;
  sort_order: number;
  ingredient_count: number;
  staff_count: number;
}

/** Seed the eight default sections the first time a tenant's
 *  section list is read while it is completely empty. Only ever
 *  inserts when the tenant has NO section rows at all, so an owner
 *  who renamed or replaced the defaults never sees them resurrect. */
export async function ensureDefaultSections(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const existing = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM inventory_sections",
  );
  if ((existing.rows[0]?.n ?? 0) > 0) return;
  for (const [i, name] of DEFAULT_SECTION_NAMES.entries()) {
    await client.query(
      `INSERT INTO inventory_sections (tenant_id, name, sort_order)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, name) DO NOTHING`,
      [tenantId, name, i],
    );
  }
}

export async function fetchSections(
  client: PoolClient,
  includeInactive: boolean,
): Promise<SectionRow[]> {
  const res = await client.query(
    `SELECT s.id, s.name, s.is_active, s.sort_order,
            (SELECT count(*)::int FROM ingredients i
              WHERE i.section_id = s.id AND i.is_active = true) AS ingredient_count,
            (SELECT count(*)::int FROM users u
              WHERE u.section_id = s.id AND u.is_active = true) AS staff_count
       FROM inventory_sections s
      ${includeInactive ? "" : "WHERE s.is_active = true"}
      ORDER BY s.sort_order, s.name`,
  );
  return res.rows as SectionRow[];
}

export async function fetchSection(
  client: PoolClient,
  sectionId: string,
): Promise<{ id: string; name: string; is_active: boolean } | null> {
  const res = await client.query(
    "SELECT id, name, is_active FROM inventory_sections WHERE id = $1",
    [sectionId],
  );
  return res.rows[0] ?? null;
}

/** The caller's own section assignment + branch (users row). */
export async function fetchUserAssignment(
  client: PoolClient,
  userId: string,
): Promise<{ section_id: string | null; branch_id: string | null }> {
  const res = await client.query(
    "SELECT section_id, branch_id FROM users WHERE id = $1",
    [userId],
  );
  return {
    section_id: res.rows[0]?.section_id ?? null,
    branch_id: res.rows[0]?.branch_id ?? null,
  };
}

/** The branch a demand's stock lands in: the requester's branch,
 *  else the tenant's first active branch. */
export async function resolveBranchId(
  client: PoolClient,
  preferred: string | null,
): Promise<string | null> {
  if (preferred) {
    const ok = await client.query(
      "SELECT 1 FROM branches WHERE id = $1 AND is_active = true",
      [preferred],
    );
    if (ok.rowCount) return preferred;
  }
  const res = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
  );
  return res.rows[0]?.id ?? null;
}

/* --------------------------- section stock --------------------------- */

export interface SectionStockItem {
  ingredient_id: string;
  name: string;
  /** Optional Urdu name (079, gap G13) — My Section is a
   *  staff-facing surface, so it shows under the English name. */
  name_ur: string | null;
  unit: string;
  base_unit: string;
  stock_qty: number;
  reorder_level: number;
  low_stock: boolean;
  suggested_qty: number | null;
  suggested_urgency: "running_low" | "finished" | null;
  /** Train 43 (G16): last-7-days deducted quantity at this branch
   *  and the days-of-stock forecast from it (null = no recent use,
   *  nothing to forecast from). Quantities only — no money, like
   *  everything else on this surface. */
  usage_last_7d_qty: number;
  days_of_stock: number | null;
}

/** One section's ingredients with live stock for one branch, plus a
 *  one-tap demand suggestion for anything at/below reorder level. */
export async function fetchSectionStock(
  client: PoolClient,
  branchId: string,
  sectionId: string,
): Promise<SectionStockItem[]> {
  const levels = await fetchStockLevels(client, branchId);
  const sectionRes = await client.query<{ id: string; name_ur: string | null }>(
    "SELECT id, name_ur FROM ingredients WHERE section_id = $1 AND is_active = true",
    [sectionId],
  );
  const urduById = new Map(sectionRes.rows.map((r) => [r.id, r.name_ur ?? null]));
  const inSection = new Set(sectionRes.rows.map((r) => r.id));
  const moved = await client.query<{ ingredient_id: string }>(
    "SELECT DISTINCT ingredient_id FROM stock_movements WHERE branch_id = $1",
    [branchId],
  );
  const movedSet = new Set(moved.rows.map((r) => r.ingredient_id));
  const mine = levels.filter((l) => inSection.has(l.ingredient_id));
  const suggestions = new Map(
    suggestDemandLines(
      mine.map((l) => ({ ...l, has_movements: movedSet.has(l.ingredient_id) })),
    ).map((s) => [s.ingredient_id, s]),
  );
  const usage = await fetchUsageLast7d(
    client,
    branchId,
    mine.map((l) => l.ingredient_id),
  );
  return mine
    .map((l) => {
      const used7d = usage.get(l.ingredient_id) ?? 0;
      return {
        ingredient_id: l.ingredient_id,
        name: l.name,
        name_ur: urduById.get(l.ingredient_id) ?? null,
        unit: l.unit,
        base_unit: baseUnitOf(l.unit),
        stock_qty: l.stock_qty,
        reorder_level: l.reorder_level,
        low_stock: l.low_stock,
        suggested_qty: suggestions.get(l.ingredient_id)?.suggested_qty ?? null,
        suggested_urgency: suggestions.get(l.ingredient_id)?.urgency ?? null,
        usage_last_7d_qty: used7d,
        days_of_stock: daysOfStock(l.stock_qty, used7d),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------------------------- section usage -------------------------- */

export interface SectionUsageLine {
  ingredient_id: string;
  used_qty: number;
}

/** How much stock ONE section has USED in a period (the My Section
 *  Usage view): net consumed quantity per tagged ingredient, for one
 *  branch, over the period's trading days. Attribution is the shared
 *  pure rule (summarizeIngredientUsage over consumedContribution) —
 *  the very same computation the owner's section consumption report
 *  aggregates, so the member's screen and the owner's report can
 *  never disagree. Only ingredients tagged to THIS section are read;
 *  untagged ingredients belong to no section. */
export async function fetchSectionUsage(
  client: PoolClient,
  args: { branchId: string; sectionId: string; period: UsagePeriod },
): Promise<{ period: UsagePeriod; from: string; to: string; usage: SectionUsageLine[] }> {
  const { from, to } = usagePeriodDates(args.period, new Date());
  const taggedRes = await client.query<{ id: string }>(
    "SELECT id FROM ingredients WHERE section_id = $1 AND is_active = true",
    [args.sectionId],
  );
  const tagged = new Set(taggedRes.rows.map((r) => r.id));
  if (tagged.size === 0) return { period: args.period, from, to, usage: [] };
  const day = tradingDayOf("m.created_at");
  const res = await client.query(
    `SELECT m.ingredient_id, m.kind,
            COALESCE(SUM(m.qty_delta), 0) AS qty_delta
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
      WHERE i.section_id = $1 AND m.branch_id = $2
        AND ${day} >= $3::date AND ${day} <= $4::date
      GROUP BY m.ingredient_id, m.kind`,
    [args.sectionId, args.branchId, from, to],
  );
  const usage = summarizeIngredientUsage(
    res.rows.map((r) => ({
      ingredient_id: r.ingredient_id,
      kind: r.kind,
      qty_delta: qtyNum(r.qty_delta),
    })),
    tagged,
  );
  return {
    period: args.period,
    from,
    to,
    usage: [...usage.entries()].map(([ingredient_id, used_qty]) => ({
      ingredient_id,
      used_qty,
    })),
  };
}

/* ------------------------------ demands ------------------------------ */

export interface DemandLineView {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  base_unit: string;
  qty_requested: number;
  /** Adjust & Approve (078): the FINAL approved qty when the
   *  demand was adjusted; null when never adjusted. 0 = the
   *  approver removed this line. qty_requested is never
   *  overwritten — the original ask stays in the record. */
  qty_approved: number | null;
  /** The quantity everything downstream works with:
   *  COALESCE(qty_approved, qty_requested). */
  qty_final: number;
  /** True when the approver removed this line (qty_approved = 0):
   *  it stays visible in the demand record but never reaches the
   *  purchase list or the receive form. */
  removed: boolean;
  urgency: string;
  qty_received: number | null;
  /** Re-demand shortfall (081): final qty minus what arrived on
   *  a received demand (0 before receipt / when fully received /
   *  on a removed line) — the quantity the one-tap re-demand
   *  would ask for. A quantity, never money. */
  qty_shortfall: number;
  unit_cost_paisa: number | null;
  ingredient_cost_paisa: number;
  /** The ingredient's exact standing rate (070) — the receive form
   *  (Train 39) prefills its cost from this, in Rs per kg, never
   *  from the rounded shadow above. */
  ingredient_cost_milli_paisa: number;
  /** The pack the ingredient is bought in (054), when set — the
   *  receive form's quantity switcher offers it. */
  purchase_unit_label: string | null;
  purchase_unit_qty: number | null;
  supplier_id: string | null;
  supplier_name: string | null;
}

export interface DemandView {
  id: string;
  branch_id: string;
  branch_name: string | null;
  section_id: string;
  section_name: string;
  requested_by: string | null;
  requested_by_name: string | null;
  status: DemandStatus;
  note: string | null;
  reject_reason: string | null;
  decided_by_name: string | null;
  received_by_name: string | null;
  /** Adjust & Approve (078): the adjustment header — who trimmed
   *  the demand, when, and the note they left the requester. All
   *  null/false on a demand that was approved plainly. */
  adjusted: boolean;
  adjusted_by_name: string | null;
  adjusted_at: string | null;
  adjust_note: string | null;
  /** Re-demand (081): when THIS demand is itself a re-demand of
   *  a partly received demand, the original's id; null on an
   *  ordinary demand. */
  source_demand_id: string | null;
  /** The live follow-up re-demand raised from THIS demand (081),
   *  when one exists and was not rejected — the screens show
   *  "shortfall already re-demanded" instead of offering the tap
   *  twice. Null when no live follow-up exists. */
  redemand_followup: {
    id: string;
    status: DemandStatus;
    created_at: string;
  } | null;
  created_at: string;
  lines: DemandLineView[];
}

const DEMAND_HEAD_SQL = `
  SELECT d.id, d.branch_id, b.name AS branch_name,
         d.section_id, s.name AS section_name,
         d.requested_by, ru.full_name AS requested_by_name,
         d.status, d.note, d.reject_reason,
         du.full_name AS decided_by_name,
         eu.full_name AS received_by_name,
         au.full_name AS adjusted_by_name,
         d.adjusted_at, d.adjust_note,
         d.source_demand_id,
         d.created_at
    FROM stock_demands d
    JOIN inventory_sections s ON s.id = d.section_id
    LEFT JOIN branches b ON b.id = d.branch_id
    LEFT JOIN users ru ON ru.id = d.requested_by
    LEFT JOIN users du ON du.id = d.decided_by
    LEFT JOIN users eu ON eu.id = d.received_by
    LEFT JOIN users au ON au.id = d.adjusted_by`;

async function demandLines(
  client: PoolClient,
  demandId: string,
): Promise<DemandLineView[]> {
  const res = await client.query(
    `SELECT l.id, l.ingredient_id, i.name AS ingredient_name, i.unit,
            l.qty_requested, l.qty_approved, l.urgency, l.qty_received, l.unit_cost_paisa,
            i.cost_per_unit_paisa AS ingredient_cost_paisa,
            i.cost_rate_milli_paisa AS ingredient_cost_milli_paisa,
            i.purchase_unit_label, i.purchase_unit_qty,
            i.supplier_id, sup.name AS supplier_name
       FROM stock_demand_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
       LEFT JOIN suppliers sup ON sup.id = i.supplier_id
      WHERE l.demand_id = $1
      ORDER BY i.name`,
    [demandId],
  );
  return res.rows.map((r) => {
    const qtyApproved =
      r.qty_approved === null || r.qty_approved === undefined
        ? null
        : qtyNum(r.qty_approved);
    const qtyRequested = qtyNum(r.qty_requested);
    const qtyFinal = qtyApproved ?? qtyRequested;
    const qtyReceived = r.qty_received === null ? null : qtyNum(r.qty_received);
    const removed = qtyApproved === 0;
    return {
    id: r.id,
    ingredient_id: r.ingredient_id,
    ingredient_name: r.ingredient_name,
    unit: r.unit,
    base_unit: baseUnitOf(r.unit),
    qty_requested: qtyRequested,
    qty_approved: qtyApproved,
    qty_final: qtyFinal,
    removed,
    urgency: r.urgency,
    qty_received: qtyReceived,
    qty_shortfall: lineShortfall({
      qty_final: qtyFinal,
      qty_received: qtyReceived,
      removed,
    }),
    unit_cost_paisa: r.unit_cost_paisa,
    ingredient_cost_paisa: r.ingredient_cost_paisa,
    ingredient_cost_milli_paisa: Number(r.ingredient_cost_milli_paisa ?? 0),
    purchase_unit_label: r.purchase_unit_label ?? null,
    purchase_unit_qty:
      r.purchase_unit_qty === null || r.purchase_unit_qty === undefined
        ? null
        : Number(r.purchase_unit_qty),
    supplier_id: r.supplier_id,
    supplier_name: r.supplier_name,
    };
  });
}

function presentDemand(
  head: Record<string, unknown>,
  lines: DemandLineView[],
  followup: DemandView["redemand_followup"] = null,
): DemandView {
  return {
    id: String(head.id),
    branch_id: String(head.branch_id),
    branch_name: (head.branch_name as string) ?? null,
    section_id: String(head.section_id),
    section_name: String(head.section_name),
    requested_by: (head.requested_by as string) ?? null,
    requested_by_name: (head.requested_by_name as string) ?? null,
    status: head.status as DemandStatus,
    note: (head.note as string) ?? null,
    reject_reason: (head.reject_reason as string) ?? null,
    decided_by_name: (head.decided_by_name as string) ?? null,
    received_by_name: (head.received_by_name as string) ?? null,
    adjusted: head.adjusted_by_name != null || head.adjusted_at != null,
    adjusted_by_name: (head.adjusted_by_name as string) ?? null,
    adjusted_at: head.adjusted_at ? String(head.adjusted_at) : null,
    adjust_note: (head.adjust_note as string) ?? null,
    source_demand_id: (head.source_demand_id as string) ?? null,
    redemand_followup: followup,
    created_at: String(head.created_at),
    lines,
  };
}

/** The live re-demand follow-ups for a set of demands (081): the
 *  LATEST non-rejected demand raised from each source. A rejected
 *  follow-up is invisible here by design — it bought nothing, so
 *  the shortfall may be re-demanded again. */
async function fetchRedemandFollowups(
  client: PoolClient,
  demandIds: string[],
): Promise<Map<string, DemandView["redemand_followup"]>> {
  const out = new Map<string, DemandView["redemand_followup"]>();
  if (demandIds.length === 0) return out;
  const res = await client.query(
    `SELECT id, source_demand_id, status, created_at
       FROM stock_demands
      WHERE source_demand_id = ANY($1::uuid[]) AND status <> 'rejected'
      ORDER BY created_at DESC`,
    [demandIds],
  );
  for (const r of res.rows) {
    const key = String(r.source_demand_id);
    if (!out.has(key)) {
      out.set(key, {
        id: String(r.id),
        status: r.status as DemandStatus,
        created_at: String(r.created_at),
      });
    }
  }
  return out;
}

export async function fetchDemand(
  client: PoolClient,
  demandId: string,
): Promise<DemandView | null> {
  const head = await client.query(
    `${DEMAND_HEAD_SQL} WHERE d.id = $1`,
    [demandId],
  );
  if (!head.rows[0]) return null;
  const followups = await fetchRedemandFollowups(client, [demandId]);
  return presentDemand(
    head.rows[0],
    await demandLines(client, demandId),
    followups.get(demandId) ?? null,
  );
}

export async function listDemands(
  client: PoolClient,
  opts: { status?: DemandStatus | null; sectionId?: string | null; limit?: number },
): Promise<DemandView[]> {
  const values: unknown[] = [];
  const parts: string[] = [];
  if (opts.status) {
    values.push(opts.status);
    parts.push(`d.status = $${values.length}`);
  }
  if (opts.sectionId) {
    values.push(opts.sectionId);
    parts.push(`d.section_id = $${values.length}`);
  }
  const heads = await client.query(
    `${DEMAND_HEAD_SQL}
      ${parts.length ? `WHERE ${parts.join(" AND ")}` : ""}
      ORDER BY d.created_at DESC
      LIMIT ${Math.min(Math.max(opts.limit ?? 100, 1), 200)}`,
    values,
  );
  const followups = await fetchRedemandFollowups(
    client,
    heads.rows.map((h) => String(h.id)),
  );
  const out: DemandView[] = [];
  for (const h of heads.rows) {
    out.push(
      presentDemand(
        h,
        await demandLines(client, String(h.id)),
        followups.get(String(h.id)) ?? null,
      ),
    );
  }
  return out;
}

/** "Atta 20 kg, Chicken 5 kg" — the notification's one-line summary.
 *  Quantities are the FINAL approved ones (078) and lines the
 *  approver removed never appear — the summary describes what is
 *  actually being bought / was brought in. */
export function demandSummary(lines: DemandLineView[]): string {
  const live = lines.filter((l) => !l.removed);
  const parts = live
    .slice(0, 2)
    .map((l) => `${l.ingredient_name} ${l.qty_final} ${l.base_unit}`);
  if (live.length > 2) parts.push(`+${live.length - 2} more`);
  return parts.join(", ");
}

export async function createDemand(
  client: PoolClient,
  session: SessionClaims,
  args: {
    sectionId: string;
    branchId: string;
    lines: DemandLineInput[];
    note: string | null;
    /** Re-demand (081): the partly received demand this one
     *  re-asks the shortfall of. Null/absent for ordinary
     *  demands — the column and the audit detail stay untouched. */
    sourceDemandId?: string | null;
    /** Offline queue (migration 086): the device-minted idempotency
     *  key for a demand composed offline. Null/absent for online
     *  demands. The route dedupes on it before calling here. */
    clientRef?: string | null;
  },
): Promise<DemandView> {
  const head = await client.query(
    `INSERT INTO stock_demands (tenant_id, branch_id, section_id, requested_by, note, source_demand_id, client_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      session.tenantId,
      args.branchId,
      args.sectionId,
      session.userId,
      args.note,
      args.sourceDemandId ?? null,
      args.clientRef ?? null,
    ],
  );
  const demandId = String(head.rows[0].id);
  for (const line of args.lines) {
    await client.query(
      `INSERT INTO stock_demand_lines
         (tenant_id, demand_id, ingredient_id, qty_requested, urgency)
       VALUES ($1, $2, $3, $4, $5)`,
      [session.tenantId, demandId, line.ingredient_id, line.qty, line.urgency],
    );
  }
  await audit(client, session, "inventory.demand_create", "stock_demand", demandId, {
    section_id: args.sectionId,
    branch_id: args.branchId,
    lines: args.lines.length,
    ...(args.sourceDemandId
      ? { source_demand_id: args.sourceDemandId, redemand: true }
      : {}),
  });
  const demand = await fetchDemand(client, demandId);
  if (demand) {
    await notifyStockDemandNew(client, session.tenantId, {
      demandId,
      sectionName: demand.section_name,
      requestedBy: session.userId,
      lineCount: demand.lines.length,
      summary: demandSummary(demand.lines),
    });
  }
  return demand as DemandView;
}

export type DemandActionResult =
  | { ok: true; demand: DemandView }
  | {
      ok: false;
      error: "not_found" | "illegal_transition" | "own_demand" | "reason_required";
    };

/** Approve or reject a pending demand. The lifecycle + the
 *  not-your-own-demand rule are enforced here, ahead of the write. */
export async function decideDemand(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
  action: "approve" | "reject",
  reason: string | null,
): Promise<DemandActionResult> {
  const head = await client.query<{
    status: DemandStatus; requested_by: string | null; section_id: string;
  }>(
    "SELECT status, requested_by, section_id FROM stock_demands WHERE id = $1 FOR UPDATE",
    [demandId],
  );
  const row = head.rows[0];
  if (!row) return { ok: false, error: "not_found" };
  const next = demandStatusAfter(row.status, action);
  if (!next) return { ok: false, error: "illegal_transition" };
  if (!canDecideDemand(session.userId, row.requested_by)) {
    return { ok: false, error: "own_demand" };
  }
  if (action === "reject" && !reason) {
    return { ok: false, error: "reason_required" };
  }
  await client.query(
    `UPDATE stock_demands
        SET status = $2, reject_reason = $3, decided_by = $4,
            decided_at = now(), updated_at = now()
      WHERE id = $1`,
    [demandId, next, action === "reject" ? reason : null, session.userId],
  );
  await audit(client, session, `inventory.demand_${action}`, "stock_demand", demandId, {
    ...(action === "reject" ? { reason } : {}),
  });
  const demand = await fetchDemand(client, demandId);
  if (demand) {
    await notifyStockDemandDecided(client, session.tenantId, {
      demandId,
      sectionName: demand.section_name,
      requestedBy: demand.requested_by,
      outcome: action === "approve" ? "approved" : "rejected",
      rejectReason: action === "reject" ? reason : null,
      actorId: session.userId,
    });
  }
  return { ok: true, demand: demand as DemandView };
}

export type AdjustDemandResult =
  | { ok: true; demand: DemandView; adjusted: boolean }
  | {
      ok: false;
      error:
        | "not_found"
        | "illegal_transition"
        | "own_demand"
        | "unknown_line"
        | "all_lines_removed";
    };

/** Adjust & Approve (078): the owner / accountant trims a PENDING
 *  demand's quantities (and may remove lines), leaves an optional
 *  note, and approves the result in one step. The original
 *  qty_requested is never overwritten — the finals land in
 *  qty_approved (removed lines get 0), the header carries
 *  adjusted_by / adjusted_at / adjust_note, and the requester is
 *  told exactly what changed. When the approver changed NOTHING
 *  the plan says so and this is a plain approval through
 *  decideDemand — no adjustment record is manufactured. Pending
 *  only: an already-decided demand refuses plainly
 *  (illegal_transition). The role gate (owner + accountant) lives
 *  in the route; the own-demand guard is enforced here like every
 *  other decide action. */
export async function adjustAndApproveDemand(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
  submitted: AdjustmentLineInput[],
  note: string | null,
): Promise<AdjustDemandResult> {
  const head = await client.query<{
    status: DemandStatus; requested_by: string | null;
  }>(
    "SELECT status, requested_by FROM stock_demands WHERE id = $1 FOR UPDATE",
    [demandId],
  );
  const row = head.rows[0];
  if (!row) return { ok: false, error: "not_found" };
  if (row.status !== "pending") {
    return { ok: false, error: "illegal_transition" };
  }
  if (!canDecideDemand(session.userId, row.requested_by)) {
    return { ok: false, error: "own_demand" };
  }
  const lines = await demandLines(client, demandId);
  const plan = planDemandAdjustment(
    lines.map((l) => ({
      id: l.id,
      ingredient_name: l.ingredient_name,
      unit: l.unit,
      qty_requested: l.qty_requested,
    })),
    submitted,
  );
  if (!plan.ok) return { ok: false, error: plan.error };
  if (!plan.changed) {
    const plain = await decideDemand(client, session, demandId, "approve", null);
    if (!plain.ok) {
      // Unreachable in this flow (pending + not-own were checked
      // above; approve never needs a reason) — folded so the
      // error union stays the adjust one.
      return {
        ok: false,
        error: plain.error === "reason_required" ? "illegal_transition" : plain.error,
      };
    }
    return { ok: true, demand: plain.demand, adjusted: false };
  }
  for (const f of plan.finals) {
    await client.query(
      `UPDATE stock_demand_lines
          SET qty_approved = $2, updated_at = now()
        WHERE id = $1`,
      [f.line_id, f.qty],
    );
  }
  await client.query(
    `UPDATE stock_demands
        SET status = 'approved', reject_reason = NULL,
            decided_by = $2, decided_at = now(),
            adjusted_by = $2, adjusted_at = now(), adjust_note = $3,
            updated_at = now()
      WHERE id = $1`,
    [demandId, session.userId, note],
  );
  const changesText = describeAdjustmentChanges(plan.changes);
  await audit(client, session, "inventory.demand_adjust_approve", "stock_demand", demandId, {
    changes: plan.changes.map((c) => ({
      ingredient: c.ingredient_name,
      asked: c.original_qty,
      final: c.final_qty,
      removed: c.removed,
    })),
    note,
  });
  const demand = await fetchDemand(client, demandId);
  if (demand) {
    const actor = await client.query<{ role: string | null }>(
      `SELECT lower(r.name) AS role
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    await notifyStockDemandDecided(client, session.tenantId, {
      demandId,
      sectionName: demand.section_name,
      requestedBy: demand.requested_by,
      outcome: "approved",
      actorId: session.userId,
      adjustment: {
        actorLabel: actor.rows[0]?.role === "accountant" ? "Accountant" : "Owner",
        changesText,
        note,
      },
    });
  }
  return { ok: true, demand: demand as DemandView, adjusted: true };
}

/** Receive an approved demand: per line, the confirmed received qty
 *  (0 = did not arrive) and an optional unit cost (default = the
 *  ingredient's stored cost). Every positive line writes ONE
 *  purchase movement through the existing path, into the demand's
 *  branch; the demand then closes as received exactly once. */
export async function receiveDemand(
  client: PoolClient,
  session: SessionClaims,
  demandId: string,
  received: Map<
    string,
    {
      qty: number;
      unitCostPaisa: number | null;
      /** Exact typed cost at milli-paisa precision (Train 39) —
       *  takes precedence over unitCostPaisa when present, for the
       *  same reason 070 exists: Rs 495/kg is not an integer
       *  number of paisa per gram. */
      costRateMilliPaisa?: number | null;
    }
  >,
): Promise<
  | { ok: true; demand: DemandView; totalValuePaisa: number; movements: number }
  | { ok: false; error: "not_found" | "illegal_transition" | "own_demand" | "unknown_line" }
> {
  const head = await client.query<{
    status: DemandStatus; requested_by: string | null;
    branch_id: string; section_id: string;
  }>(
    "SELECT status, requested_by, branch_id, section_id FROM stock_demands WHERE id = $1 FOR UPDATE",
    [demandId],
  );
  const row = head.rows[0];
  if (!row) return { ok: false, error: "not_found" };
  if (!demandStatusAfter(row.status, "receive")) {
    return { ok: false, error: "illegal_transition" };
  }
  if (!canDecideDemand(session.userId, row.requested_by)) {
    return { ok: false, error: "own_demand" };
  }
  const section = await fetchSection(client, row.section_id);
  const lines = await demandLines(client, demandId);
  for (const key of received.keys()) {
    if (!lines.some((l) => l.id === key)) {
      return { ok: false, error: "unknown_line" };
    }
  }
  let totalValuePaisa = 0;
  let movements = 0;
  for (const line of lines) {
    // Receiving compares against the FINAL approved quantities
    // (078): an unsubmitted line defaults to qty_final, never the
    // original ask — no phantom shortfall on a trimmed demand. A
    // line the approver REMOVED is closed at 0 whatever the
    // payload claims: it was never bought.
    const got = line.removed
      ? { qty: 0, unitCostPaisa: null, costRateMilliPaisa: null }
      : (received.get(line.id) ?? {
          qty: line.qty_final,
          unitCostPaisa: null,
        });
    const milli = got.costRateMilliPaisa ?? null;
    // The line row keeps the integer-paisa shadow of whatever cost
    // priced the receipt (a milli cost shadows to round(milli/1000),
    // the same rule the ingredient's own rate column follows).
    const cost =
      milli !== null
        ? milliPaisaToBasePaisa(milli)
        : (got.unitCostPaisa ?? line.ingredient_cost_paisa);
    await client.query(
      `UPDATE stock_demand_lines
          SET qty_received = $2, unit_cost_paisa = $3, updated_at = now()
        WHERE id = $1`,
      [line.id, got.qty, cost],
    );
    if (got.qty > 0) {
      const movement = await recordManualMovement(client, session, {
        branchId: row.branch_id,
        ingredientId: line.ingredient_id,
        kind: "purchase",
        qtyDelta: got.qty,
        // No typed cost → pass NO explicit cost, so the movement is
        // valued from the ingredient's exact milli-paisa rate (070)
        // rather than the rounded cost_per_unit_paisa shadow the old
        // default forced through as an explicit price.
        unitCostPaisa: milli !== null ? undefined : (got.unitCostPaisa ?? undefined),
        costRateMilliPaisa: milli ?? undefined,
        note: `Stock demand received — ${section?.name ?? "Section"}`,
      });
      if (movement) {
        movements++;
        // The demand total is the movements' own summed value, so it
        // always ties to the ledger — exact on the milli path and
        // identical to receivedValuePaisa on the explicit path.
        totalValuePaisa += Number(movement.value_paisa);
      }
    }
  }
  await client.query(
    `UPDATE stock_demands
        SET status = 'received', received_by = $2, received_at = now(),
            updated_at = now()
      WHERE id = $1`,
    [demandId, session.userId],
  );
  await audit(client, session, "inventory.demand_receive", "stock_demand", demandId, {
    movements,
    total_value_paisa: totalValuePaisa,
  });
  const demand = await fetchDemand(client, demandId);
  if (demand) {
    await notifyStockDemandDecided(client, session.tenantId, {
      demandId,
      sectionName: demand.section_name,
      requestedBy: demand.requested_by,
      outcome: "received",
    });
    // A receive BY the purchaser (071) also tells owner +
    // supervisor the goods arrived — they approved the spend and
    // were not the hands that brought it in. A manager's own
    // receive needs no echo.
    const actor = await client.query<{ role: string | null; full_name: string }>(
      `SELECT lower(r.name) AS role, u.full_name
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    if (actor.rows[0]?.role === "purchaser") {
      await notifyStockDemandReceived(client, session.tenantId, {
        demandId,
        sectionName: demand.section_name,
        summary: demandSummary(demand.lines),
        receivedById: session.userId,
        receivedByName: actor.rows[0].full_name,
      });
    }
  }
  return { ok: true, demand: demand as DemandView, totalValuePaisa, movements };
}

/** The purchase list: every line of every APPROVED demand, grouped
 *  by the ingredient's usual vendor ("No vendor" last). Quantities
 *  are the FINAL approved ones (078); a line the approver removed
 *  never reaches the list, and a trimmed line carries its original
 *  ask + the adjuster's name so the purchaser sees the change. */
export async function fetchPurchaseList(
  client: PoolClient,
): Promise<VendorGroup[]> {
  const res = await client.query(
    `SELECT l.ingredient_id, i.name AS ingredient_name, i.unit,
            l.qty_requested,
            COALESCE(l.qty_approved, l.qty_requested) AS qty_final,
            l.urgency,
            s.name AS section_name,
            au.full_name AS adjusted_by_name,
            i.supplier_id AS vendor_id, sup.name AS vendor_name
       FROM stock_demands d
       JOIN stock_demand_lines l ON l.demand_id = d.id
       JOIN ingredients i ON i.id = l.ingredient_id
       JOIN inventory_sections s ON s.id = d.section_id
       LEFT JOIN suppliers sup ON sup.id = i.supplier_id
       LEFT JOIN users au ON au.id = d.adjusted_by
      WHERE d.status = 'approved'
        AND (l.qty_approved IS NULL OR l.qty_approved > 0)
      ORDER BY i.name`,
  );
  return groupLinesByVendor(
    res.rows.map((r) => {
      const asked = qtyNum(r.qty_requested);
      const final = qtyNum(r.qty_final);
      const trimmed = r.adjusted_by_name != null && final !== asked;
      return {
        ingredient_id: r.ingredient_id,
        ingredient_name: r.ingredient_name,
        qty: final,
        unit: r.unit,
        urgency: r.urgency,
        section_name: r.section_name,
        qty_asked: trimmed ? asked : null,
        adjusted_by_name: trimmed ? r.adjusted_by_name : null,
        vendor_id: r.vendor_id,
        vendor_name: r.vendor_name,
      };
    }),
  );
}

/* ------------------------- demand templates (081) --------------------- */

export interface DemandTemplateLineView {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  /** Urdu name (079) — the staff-facing forms show it under the
   *  English name, so a template's lines carry it too. A label,
   *  never a figure. */
  name_ur: string | null;
  unit: string;
  base_unit: string;
  /** False when the ingredient was deactivated after the
   *  template was saved — the apply step leaves it out and
   *  says so, rather than failing the whole demand. */
  ingredient_active: boolean;
  /** The usual quantity, base units — a template carries
   *  quantities and urgencies ONLY, never a cost. */
  qty: number;
  urgency: string;
}

export interface DemandTemplateView {
  id: string;
  section_id: string;
  section_name: string;
  name: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  lines: DemandTemplateLineView[];
}

async function templateLines(
  client: PoolClient,
  templateId: string,
): Promise<DemandTemplateLineView[]> {
  const res = await client.query(
    `SELECT l.id, l.ingredient_id, i.name AS ingredient_name, i.name_ur,
            i.unit, i.is_active, l.qty, l.urgency
       FROM demand_template_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.template_id = $1
      ORDER BY i.name`,
    [templateId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    ingredient_id: r.ingredient_id,
    ingredient_name: r.ingredient_name,
    name_ur: (r.name_ur as string | null) ?? null,
    unit: r.unit,
    base_unit: baseUnitOf(r.unit),
    ingredient_active: r.is_active === true,
    qty: qtyNum(r.qty),
    urgency: r.urgency,
  }));
}

function presentTemplate(
  head: Record<string, unknown>,
  lines: DemandTemplateLineView[],
): DemandTemplateView {
  return {
    id: String(head.id),
    section_id: String(head.section_id),
    section_name: String(head.section_name),
    name: String(head.name),
    created_by: (head.created_by as string) ?? null,
    created_by_name: (head.created_by_name as string) ?? null,
    created_at: String(head.created_at),
    lines,
  };
}

const TEMPLATE_HEAD_SQL = `
  SELECT t.id, t.section_id, s.name AS section_name, t.name,
         t.created_by, cu.full_name AS created_by_name, t.created_at
    FROM demand_templates t
    JOIN inventory_sections s ON s.id = t.section_id
    LEFT JOIN users cu ON cu.id = t.created_by`;

export async function fetchDemandTemplate(
  client: PoolClient,
  templateId: string,
): Promise<DemandTemplateView | null> {
  const head = await client.query(`${TEMPLATE_HEAD_SQL} WHERE t.id = $1`, [
    templateId,
  ]);
  if (!head.rows[0]) return null;
  return presentTemplate(head.rows[0], await templateLines(client, templateId));
}

export async function listDemandTemplates(
  client: PoolClient,
  opts: { sectionId?: string | null },
): Promise<DemandTemplateView[]> {
  const heads = await client.query(
    `${TEMPLATE_HEAD_SQL}
      ${opts.sectionId ? "WHERE t.section_id = $1" : ""}
      ORDER BY s.name, t.name`,
    opts.sectionId ? [opts.sectionId] : [],
  );
  const out: DemandTemplateView[] = [];
  for (const h of heads.rows) {
    out.push(presentTemplate(h, await templateLines(client, String(h.id))));
  }
  return out;
}

/** Save a section's standing order as a template (081). The
 *  route resolves the section (a member's template is always
 *  their own section's) and validates the ingredients; this
 *  writes the head + lines and the audit row. Name uniqueness
 *  per section is the table's index — the route pre-checks it
 *  for a plain-English refusal. */
export async function createDemandTemplate(
  client: PoolClient,
  session: SessionClaims,
  args: { sectionId: string; name: string; lines: DemandLineInput[] },
): Promise<DemandTemplateView> {
  const head = await client.query(
    `INSERT INTO demand_templates (tenant_id, section_id, name, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [session.tenantId, args.sectionId, args.name, session.userId],
  );
  const templateId = String(head.rows[0].id);
  for (const line of args.lines) {
    await client.query(
      `INSERT INTO demand_template_lines
         (tenant_id, template_id, ingredient_id, qty, urgency)
       VALUES ($1, $2, $3, $4, $5)`,
      [session.tenantId, templateId, line.ingredient_id, line.qty, line.urgency],
    );
  }
  await audit(client, session, "inventory.demand_template_create", "demand_template", templateId, {
    section_id: args.sectionId,
    name: args.name,
    lines: args.lines.length,
  });
  return (await fetchDemandTemplate(client, templateId)) as DemandTemplateView;
}

/** Delete a template (081): the template and its lines go; any
 *  demand already raised from it is untouched (templates are a
 *  form prefill, never a record a demand depends on). */
export async function deleteDemandTemplate(
  client: PoolClient,
  session: SessionClaims,
  templateId: string,
): Promise<boolean> {
  const res = await client.query(
    "DELETE FROM demand_templates WHERE id = $1",
    [templateId],
  );
  if (!res.rowCount) return false;
  await audit(client, session, "inventory.demand_template_delete", "demand_template", templateId, {});
  return true;
}

/* ------------------------- re-demand shortfall (081) ------------------ */

export type RedemandResult =
  | { ok: true; demand: DemandView }
  | {
      ok: false;
      error:
        | "not_found"
        | "not_received"
        | "no_shortfall"
        | "already_redemanded";
    };

/** One tap on a partly received demand: raise a FRESH demand for
 *  exactly the quantities that never arrived (081). The new
 *  demand inherits the original's section AND branch (the
 *  shortfall belongs to that section's shelf), is requested by
 *  the caller — so the own-demand rule bars them from deciding
 *  or receiving it, like any demand they raise — and points back
 *  at the original via source_demand_id. The original demand row
 *  is never modified. The permission rule (canRedemandDemand)
 *  lives in the route; the integrity rules live here, under a
 *  FOR UPDATE lock on the original so two taps cannot race two
 *  follow-ups into existence:
 *    - the original must be RECEIVED (pending/approved demands
 *      have no shortfall yet; a rejected one never will);
 *    - a live follow-up (pending / approved / received) blocks
 *      a second one — a rejected follow-up does not;
 *    - the shortfall itself comes from the pure rule
 *      (redemandShortfallLines over FINAL quantities). */
export async function redemandDemand(
  client: PoolClient,
  session: SessionClaims,
  sourceDemandId: string,
  extraNote: string | null,
): Promise<RedemandResult> {
  const head = await client.query<{
    status: DemandStatus;
    section_id: string;
    branch_id: string;
    created_at: string;
  }>(
    "SELECT status, section_id, branch_id, created_at FROM stock_demands WHERE id = $1 FOR UPDATE",
    [sourceDemandId],
  );
  const row = head.rows[0];
  if (!row) return { ok: false, error: "not_found" };
  if (row.status !== "received") return { ok: false, error: "not_received" };
  const children = await client.query<{ status: DemandStatus }>(
    "SELECT status FROM stock_demands WHERE source_demand_id = $1",
    [sourceDemandId],
  );
  if (children.rows.some((c) => redemandBlockedByFollowup(c.status))) {
    return { ok: false, error: "already_redemanded" };
  }
  const lines = await demandLines(client, sourceDemandId);
  const shortfall = redemandShortfallLines(lines);
  if (shortfall.length === 0) return { ok: false, error: "no_shortfall" };
  const section = await fetchSection(client, row.section_id);
  const dateText = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Karachi",
  }).format(new Date(row.created_at));
  const autoNote =
    `Shortfall from the ${section?.name ?? "section"} demand of ${dateText}` +
    " — the rest arrived, this part did not.";
  const demand = await createDemand(client, session, {
    sectionId: row.section_id,
    branchId: row.branch_id,
    lines: shortfall,
    note: extraNote ? `${autoNote} ${extraNote}` : autoNote,
    sourceDemandId,
  });
  return { ok: true, demand };
}

/* ------------------------- consumption report ------------------------ */

/** Per-section received vs consumed for a period, attributed by the
 *  ingredient's home-section tag. Period semantics match the rest of
 *  inventory reporting: trading days (the Karachi calendar date) on the
 *  movement's own created_at; no dates = the current trading day. */
export async function sectionConsumptionReport(
  client: PoolClient,
  f: { from: string | null; to: string | null; branchId: string | null },
): Promise<{ sections: SectionConsumption[]; from: string | null; to: string | null }> {
  const values: unknown[] = [];
  const day = tradingDayOf("m.created_at");
  const parts: string[] = [];
  if (f.from) {
    values.push(f.from);
    parts.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    parts.push(`${day} <= $${values.length}::date`);
  }
  if (!f.from && !f.to) {
    parts.push(
      `${day} = (now() AT TIME ZONE 'Asia/Karachi')::date`,
    );
  }
  if (f.branchId) {
    values.push(f.branchId);
    parts.push(`m.branch_id = $${values.length}`);
  }
  const res = await client.query(
    `SELECT s.name AS section_name, m.kind,
            COALESCE(SUM(m.qty_delta), 0) AS qty_delta,
            COALESCE(SUM(m.value_paisa), 0)::int AS value_paisa
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
       LEFT JOIN inventory_sections s ON s.id = i.section_id
      WHERE ${parts.join(" AND ")}
      GROUP BY s.name, m.kind`,
    values,
  );
  return {
    sections: summarizeSectionConsumption(
      res.rows.map((r) => ({
        section_name: r.section_name,
        kind: r.kind,
        qty_delta: qtyNum(r.qty_delta),
        value_paisa: r.value_paisa,
      })),
    ),
    from: f.from,
    to: f.to,
  };
}
