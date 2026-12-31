// Bakery production orders — pure rules (149, Phase B/D4, spec §4.3).
// No DB, no server imports, so the unit suite can pin them directly.
//
//   * Status machine: draft → in_progress → completed | cancelled.
//     Cancel is allowed from draft or in_progress (nothing was
//     deducted yet); a completed order is never edited, started,
//     completed or cancelled again — a correction is a new
//     adjustment with a reason.
//   * Wastage is finished units lost in production, in the same unit
//     as the yield: total baked = actual_yield + wastage, and the raw
//     consumed scales to the total baked. The finished batch is
//     created at actual + wastage and the wastage is written out
//     through the adjustment ledger, so the batch on hand is exactly
//     the actual yield.
//   * Short raw stock refuses with 400 RAW_SHORT naming the exact
//     ingredient (the POOL_SHORT precedent) — a plain message, never
//     a raw code on screen. A supervisor password overrides the refusal
//     at START (the shortfall must be covered by a GRN before the
//     order can complete); completion never overrides a shortfall,
//     because it cannot deduct stock that is not there.
//   * Over-yield (actual > planned) needs a supervisor password unless
//     the actor is owner/supervisor — the credit-limit override
//     pattern (lib/approver.ts).

import { isValidQty, roundQty } from "./retail-sale.ts";

export const PRODUCTION_STATUSES = [
  "draft",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type ProductionStatus = (typeof PRODUCTION_STATUSES)[number];

export type ProductionAction = "start" | "complete" | "cancel";

/** The state machine, as a pure rule: which actions leave a status. */
export function canProductionAction(
  status: string,
  action: ProductionAction,
): boolean {
  if (status === "draft") return action === "start" || action === "cancel";
  if (status === "in_progress") return action === "complete" || action === "cancel";
  return false;
}

/** Plain refusal for an action the status does not allow. */
export function productionActionRefusal(
  orderNo: string,
  status: string,
  action: ProductionAction,
): string {
  const verb =
    action === "start" ? "started" : action === "complete" ? "completed" : "cancelled";
  if (status === "completed") {
    return `Production order ${orderNo} is already completed and can never be changed — record a correction as a new adjustment with a reason`;
  }
  if (status === "cancelled") {
    return `Production order ${orderNo} is cancelled and cannot be ${verb}`;
  }
  return `Production order ${orderNo} cannot be ${verb} from its current status`;
}

/** The RAW_SHORT error: code + plain message naming the ingredient. */
export function rawShortError(args: {
  ingredientName: string;
  availableQty: number;
  requiredQty: number;
  unit?: string;
}): { error: string; status: number; code: "RAW_SHORT" } {
  const unit = args.unit ? ` ${args.unit}` : "";
  return {
    error:
      `Not enough ${args.ingredientName} in the Karkhana — available ` +
      `${args.availableQty}${unit}, required ${args.requiredQty}${unit}. ` +
      `Receive more stock first, or start with a supervisor password approval.`,
    status: 400,
    code: "RAW_SHORT",
  };
}

/** Finished-goods expiry: production date + shelf life (null = no auto-expiry). */
export function productionExpiryDate(
  productionDate: Date,
  shelfLifeDays: number | null,
): string | null {
  if (shelfLifeDays === null || shelfLifeDays === undefined) return null;
  const d = new Date(
    Date.UTC(
      productionDate.getUTCFullYear(),
      productionDate.getUTCMonth(),
      productionDate.getUTCDate() + shelfLifeDays,
    ),
  );
  return d.toISOString().slice(0, 10);
}

/** Actual raw cost per sellable unit, integer paisa (null when no yield). */
export function productionUnitCostPaisa(
  totalCostPaisa: number,
  actualYieldQty: number,
): number | null {
  if (actualYieldQty <= 0) return null;
  return Math.round(totalCostPaisa / actualYieldQty);
}

/** Over-yield: the karigar made more than planned. */
export function isOverYield(actualYieldQty: number, plannedQty: number): boolean {
  return actualYieldQty > plannedQty;
}

/** Total baked (sellable + wasted) — the quantity the raw scales to. */
export function totalProducedQty(actualYieldQty: number, wastageQty: number): number {
  return roundQty(actualYieldQty + wastageQty);
}

export interface ProductionCreateInput {
  recipeId: string;
  plannedQty: number;
  plannedDate: string | null;
  producedBy: string | null;
  /** The department (section) this order is made in (169). Undefined
   * = the store takes it from the recipe; null = no department. */
  departmentId?: string | null;
}

export type ParsedProductionBody =
  | { order: ProductionCreateInput }
  | { error: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ProductionPatchInput {
  plannedQty?: number;
  recipeId?: string;
  producedBy?: string | null;
  /** The department (section) this order is made in (169). Null =
   * no department (the legacy godown path, open to every production
   * role). Draft orders only. */
  departmentId?: string | null;
}

export type ParsedProductionPatchBody =
  | { patch: ProductionPatchInput }
  | { error: string };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a production-order edit body (Karkhana simplify, Nov 2026).
 * At least one field must be present. The store enforces the rest:
 * recipe changes only on draft orders, completed/cancelled orders
 * never change.
 */
export function parseProductionPatchBody(
  body: Record<string, unknown>,
): ParsedProductionPatchBody {
  const patch: ProductionPatchInput = {};
  if (body.plannedQty !== undefined || body.planned_qty !== undefined) {
    const q = body.plannedQty ?? body.planned_qty;
    if (!isValidQty(q)) {
      return { error: "Planned quantity must be greater than zero" };
    }
    patch.plannedQty = q as number;
  }
  if (body.recipeId !== undefined || body.recipe_id !== undefined) {
    const r = body.recipeId ?? body.recipe_id;
    if (typeof r !== "string" || !UUID_RE.test(r)) {
      return { error: "recipeId must be a valid id" };
    }
    patch.recipeId = r;
  }
  if (body.producedBy !== undefined || body.produced_by !== undefined) {
    // Explicit null clears the karigar — do not use ?? here (null ?? x would
    // swallow the null and turn it into undefined).
    const p =
      body.producedBy !== undefined ? body.producedBy : body.produced_by;
    if (p !== null && (typeof p !== "string" || !UUID_RE.test(p))) {
      return { error: "producedBy must be a valid id" };
    }
    patch.producedBy = p as string | null;
  }
  if (body.departmentId !== undefined || body.department_id !== undefined) {
    const d =
      body.departmentId !== undefined ? body.departmentId : body.department_id;
    if (d === null) patch.departmentId = null;
    else if (typeof d === "string" && UUID_RE.test(d)) patch.departmentId = d;
    else return { error: "Department must be a valid department or empty" };
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Nothing to update — change quantity, recipe, karigar or department" };
  }
  return { patch };
}

/** Parse a production-order create body. */
export function parseProductionBody(
  body: Record<string, unknown>,
): ParsedProductionBody {
  const recipeId =
    typeof body.recipeId === "string"
      ? body.recipeId
      : typeof body.recipe_id === "string"
        ? body.recipe_id
        : null;
  if (!recipeId) return { error: "A production order needs a recipe" };
  const plannedQty = body.plannedQty ?? body.planned_qty;
  if (!isValidQty(plannedQty)) {
    return { error: "Planned quantity must be greater than zero" };
  }
  const plannedDate =
    typeof body.plannedDate === "string"
      ? body.plannedDate
      : typeof body.planned_date === "string"
        ? body.planned_date
        : null;
  if (plannedDate !== null && !DATE_RE.test(plannedDate)) {
    return { error: "Planned date must be YYYY-MM-DD" };
  }
  const producedBy =
    typeof body.producedBy === "string"
      ? body.producedBy
      : typeof body.produced_by === "string"
        ? body.produced_by
        : null;
  // Department (169): a valid id, or null for "no department".
  // Absent = the store takes it from the recipe.
  // NOTE: no ?? here — an explicit null must stay null.
  let departmentId: string | null | undefined;
  const rawDept =
    body.departmentId !== undefined ? body.departmentId : body.department_id;
  if (rawDept !== undefined) {
    if (rawDept === null) departmentId = null;
    else if (typeof rawDept === "string" && UUID_RE.test(rawDept)) departmentId = rawDept;
    else return { error: "Department must be a valid department or empty" };
  }
  return {
    order: {
      recipeId,
      plannedQty: plannedQty as number,
      plannedDate,
      producedBy,
      departmentId,
    },
  };
}

export interface ProductionCompleteInput {
  actualYieldQty: number;
  wastageQty: number;
  wastageReason: string | null;
  approvalPassword: string | null;
}

export type ParsedCompleteBody =
  | { complete: ProductionCompleteInput }
  | { error: string };

/** Parse a complete body: actual yield required, wastage optional. */
export function parseCompleteBody(
  body: Record<string, unknown>,
): ParsedCompleteBody {
  const actual = body.actualYieldQty ?? body.actual_yield_qty;
  if (!isValidQty(actual)) {
    return { error: "Actual yield must be greater than zero" };
  }
  const wastage = body.wastageQty ?? body.wastage_qty ?? 0;
  if (
    typeof wastage !== "number" ||
    !Number.isFinite(wastage) ||
    wastage < 0 ||
    Math.abs(wastage * 1000 - Math.round(wastage * 1000)) > 1e-6
  ) {
    return { error: "Wastage must be zero or more" };
  }
  const reason =
    typeof body.wastageReason === "string"
      ? body.wastageReason.trim() || null
      : typeof body.wastage_reason === "string"
        ? body.wastage_reason.trim() || null
        : null;
  if ((wastage as number) > 0 && !reason) {
    return { error: "Wastage needs a reason" };
  }
  return {
    complete: {
      actualYieldQty: actual as number,
      wastageQty: wastage as number,
      wastageReason: reason,
      approvalPassword:
        typeof body.approvalPassword === "string"
          ? body.approvalPassword
          : typeof body.approval_pin === "string"
            ? body.approval_pin
            : null,
    },
  };
}
