// Bake plan / tomorrow's bake sheet — pure rules (164, Bakery P1,
// research A8). Client-safe (no server imports).
//
// The suggestion is one day's cover, in plain words:
//   average sold per day over the lookback days − finished goods
//   already on hand = how many to bake tomorrow.
// A recipe that sold nothing in the lookback still appears with a
// suggestion of 0 (so the owner can type a quantity if a regular
// wants it), and a line whose raw stock cannot cover the suggestion
// is flagged raw-short with the short ingredient's name — the plan
// never silently promises what the karkhana cannot bake.

import { isValidQty, roundQty } from "./retail-sale.ts";

export interface BakePlanSuggestionInput {
  recipeId: string;
  finishedProductId: string;
  /** Units sold in the lookback window (base units). */
  soldQty: number;
  /** Finished units on hand (Main Store + Karkhana). */
  onHandQty: number;
  /** Raw stock check for the suggested quantity: the first short
   *  ingredient's name, or null when the suggestion is covered. */
  shortIngredientName: string | null;
}

export interface BakePlanSuggestion {
  recipeId: string;
  finishedProductId: string;
  avgDailyQty: number;
  onHandQty: number;
  suggestedQty: number;
  rawShort: boolean;
  rawShortNote: string | null;
}

export type BakePlanStatus = "draft" | "applied" | "cancelled";

export const BAKE_PLAN_STATUSES: readonly BakePlanStatus[] = [
  "draft",
  "applied",
  "cancelled",
];

/**
 * One line's suggestion: average daily sales over the lookback
 * minus what is already on the shelf, floored at zero. The average
 * is rounded to 3 decimals (quantities are numeric(14,3)); the
 * suggestion is a whole finished unit — a bakery bakes whole loaves
 * and whole cakes, never 0.4 of one — so it rounds UP.
 */
export function suggestBakeQty(
  soldQty: number,
  lookbackDays: number,
  onHandQty: number,
): { avgDailyQty: number; suggestedQty: number } {
  const days = lookbackDays > 0 ? lookbackDays : 1;
  const avgDailyQty = roundQty(Math.max(soldQty, 0) / days);
  const suggestedQty = Math.max(0, Math.ceil(avgDailyQty - Math.max(onHandQty, 0)));
  return { avgDailyQty, suggestedQty };
}

/** Suggest every line of a bake plan from sales + on-hand stock. */
export function suggestBakePlan(
  inputs: readonly BakePlanSuggestionInput[],
  lookbackDays: number,
): BakePlanSuggestion[] {
  return inputs.map((input) => {
    const { avgDailyQty, suggestedQty } = suggestBakeQty(
      input.soldQty,
      lookbackDays,
      input.onHandQty,
    );
    return {
      recipeId: input.recipeId,
      finishedProductId: input.finishedProductId,
      avgDailyQty,
      onHandQty: Math.max(input.onHandQty, 0),
      suggestedQty,
      rawShort: input.shortIngredientName !== null && suggestedQty > 0,
      rawShortNote:
        input.shortIngredientName !== null && suggestedQty > 0
          ? `Not enough ${input.shortIngredientName} in the Production store for ${suggestedQty} — receive more stock first, or lower the planned quantity`
          : null,
    };
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface BakePlanLineInput {
  recipeId: string;
  plannedQty: number;
}

export interface BakePlanCreateInput {
  planDate: string;
  lines: BakePlanLineInput[];
}

export type ParsedBakePlanBody =
  | { plan: BakePlanCreateInput }
  | { error: string };

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

/**
 * Parse a bake-plan create body: { planDate: "YYYY-MM-DD", lines:
 * [{ recipeId, plannedQty }] }. Lines with plannedQty 0 are allowed
 * (the owner keeps the suggestion visible but bakes none of it);
 * the store skips them when creating production orders.
 */
export function parseBakePlanBody(
  body: Record<string, unknown>,
): ParsedBakePlanBody {
  const planDate =
    typeof body.planDate === "string"
      ? body.planDate
      : typeof body.plan_date === "string"
        ? body.plan_date
        : null;
  if (!planDate || !DATE_RE.test(planDate)) {
    return { error: "planDate must be a date in YYYY-MM-DD format" };
  }
  const d = new Date(`${planDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== planDate) {
    return { error: "planDate must be a valid date" };
  }
  if (!Array.isArray(body.lines) || body.lines.length === 0) {
    return { error: "A bake plan needs at least one recipe line" };
  }
  if (body.lines.length > 200) {
    return { error: "A bake plan cannot have more than 200 lines" };
  }
  const seen = new Set<string>();
  const lines: BakePlanLineInput[] = [];
  for (const raw of body.lines) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "Each bake plan line must be an object" };
    }
    const line = raw as Record<string, unknown>;
    const recipeId =
      typeof line.recipeId === "string"
        ? line.recipeId
        : typeof line.recipe_id === "string"
          ? line.recipe_id
          : null;
    if (!recipeId || !isUuid(recipeId)) {
      return { error: "Each bake plan line needs a valid recipe" };
    }
    if (seen.has(recipeId)) {
      return { error: "A bake plan lists each recipe only once" };
    }
    seen.add(recipeId);
    const plannedQty = line.plannedQty ?? line.planned_qty;
    if (
      typeof plannedQty !== "number" ||
      !Number.isFinite(plannedQty) ||
      plannedQty < 0 ||
      Math.round(plannedQty * 1000) !== plannedQty * 1000
    ) {
      return { error: "Each planned quantity must be zero or more, with at most 3 decimal places" };
    }
    lines.push({ recipeId, plannedQty });
  }
  return { plan: { planDate, lines } };
}

/** A draft plan can be re-planned or applied; an applied or
 *  cancelled plan never moves again. */
export function canBakePlanAction(
  status: string,
  action: "apply" | "cancel",
): boolean {
  if (status !== "draft") return false;
  return action === "apply" || action === "cancel";
}

export function bakePlanActionRefusal(
  planDate: string,
  status: string,
  action: "apply" | "cancel",
): string {
  const verb = action === "apply" ? "applied" : "cancelled";
  if (status === "applied") {
    return `The bake plan for ${planDate} is already applied and can never be changed — make a new plan for another day`;
  }
  if (status === "cancelled") {
    return `The bake plan for ${planDate} is cancelled and cannot be ${verb}`;
  }
  return `The bake plan for ${planDate} cannot be ${verb} while it is ${status}`;
}

/** How many production orders one tap creates: lines with a
 *  planned quantity above zero. */
export function bakePlanApplyCount(
  lines: readonly { plannedQty: number }[],
): number {
  return lines.filter((l) => l.plannedQty > 0).length;
}

/** Parse the suggestion query: ?date=YYYY-MM-DD (defaults to
 *  tomorrow in the caller's timezone — the store passes the date). */
export function parseBakePlanSuggestQuery(
  planDate: string | null,
): { planDate: string } | { error: string } {
  if (!planDate) return { error: "date is required (YYYY-MM-DD)" };
  if (!DATE_RE.test(planDate)) {
    return { error: "date must be a date in YYYY-MM-DD format" };
  }
  const d = new Date(`${planDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== planDate) {
    return { error: "date must be a valid date" };
  }
  return { planDate };
}

/** A suggestion is only meaningful when the lookback is sane. */
export function isValidLookbackDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 30
  );
}

/** Re-export for callers that scale a suggestion: planned quantity
 *  must be a valid quantity (at most 3 decimals, above zero when the
 *  order is created). */
export function isValidPlannedQty(value: unknown): boolean {
  return isValidQty(value);
}
