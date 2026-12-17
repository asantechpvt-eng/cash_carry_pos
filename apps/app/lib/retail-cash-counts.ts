// Retail blind cash counts — pure logic (062, Wave 2 k3).
// No DB, no server imports. The expected cash for a counter/day is
// the opening float plus that counter's pure CASH sales for the day
// (the day-close definition in lib/retail-day-close.ts: split sales
// are excluded — 037 stores no per-method parts for a split).
// Variance = counted − expected; any non-zero variance is flagged.
import { parseRetailBranchParam } from "./retail-stock.ts";

export function computeExpectedCashPaisa(floatPaisa: number, cashSalesPaisa: number): number {
  return Math.max(floatPaisa, 0) + Math.max(cashSalesPaisa, 0);
}

export function computeCashVariancePaisa(countedPaisa: number, expectedPaisa: number): number {
  return countedPaisa - expectedPaisa;
}

/**
 * (Mixfix A5, Dec 17) Which opening float a cash-count submit
 * records. The session float is an opening fact: a close (or a
 * blind count) must not rewrite it to make the variance vanish —
 * only an owner/supervisor correction may. A blind float-only
 * submit must not touch an already-open session's float either
 * (it bypassed the last-close float lock); declaring the float
 * on a not-yet-opened carried row stays allowed. No existing row
 * = the submitted float is the opening declaration. Pure.
 */
export function resolveSubmitFloatPaisa(input: {
  submittedFloatPaisa: number;
  existingFloatPaisa: number | null;
  existingOpenedAt: string | null;
  countedCashPaisa: number | null;
  floatCorrectionAllowed?: boolean;
  preserveOpenFloat?: boolean;
}): number {
  const submitted = input.submittedFloatPaisa > 0 ? input.submittedFloatPaisa : 0;
  if (input.existingFloatPaisa === null) return submitted;
  if (input.countedCashPaisa !== null) {
    return input.floatCorrectionAllowed && submitted > 0
      ? submitted
      : input.existingFloatPaisa;
  }
  if (input.preserveOpenFloat && input.existingOpenedAt) {
    return input.existingFloatPaisa;
  }
  return submitted > 0 ? submitted : input.existingFloatPaisa;
}

export function isVarianceFlagged(variancePaisa: number | null | undefined): boolean {
  return variancePaisa !== null && variancePaisa !== undefined && variancePaisa !== 0;
}

// Cash Drawer Note (owner Dec 8 ~05:17): the drawer is counted by
// notes/coins — Pakistani denominations, in paisa. The breakdown is
// {"500000": 2, "100000": 5, ...} (denomination -> count) and its
// sum is the counted cash. Only these ten denominations exist in
// circulation; anything else is a client error, never silently
// folded into the total.
export const PK_DENOMINATIONS_PAISA: readonly number[] = [
  500000, // Rs 5,000 note
  100000, // Rs 1,000 note
  50000, // Rs 500 note
  10000, // Rs 100 note
  5000, // Rs 50 note
  2000, // Rs 20 note
  1000, // Rs 10 note
  500, // Rs 5 coin
  200, // Rs 2 coin
  100, // Rs 1 coin
];

/** Sum of a denomination breakdown, in paisa. */
export function denominationsTotalPaisa(
  denominations: Record<string, number>,
): number {
  let total = 0;
  for (const [denom, count] of Object.entries(denominations)) {
    total += Number(denom) * count;
  }
  return total;
}

const MAX_DENOMINATION_COUNT = 100000;

/**
 * Validate a denomination breakdown body value:
 *   { "500000": 2, "100000": 5, ... }
 * Every key must be a known denomination, every count a
 * non-negative whole number. An empty object is valid (total 0).
 */
export function parseDenominations(
  value: unknown,
): { denominations: Record<string, number> } | { error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { error: "denominations must be an object of denomination to count" };
  }
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(value as Record<string, unknown>)) {
    const denom = Number(key);
    if (!Number.isInteger(denom) || !PK_DENOMINATIONS_PAISA.includes(denom)) {
      return { error: `denominations has an unknown denomination: ${key}` };
    }
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > MAX_DENOMINATION_COUNT
    ) {
      return { error: `denominations count for ${key} must be a whole number between 0 and ${MAX_DENOMINATION_COUNT}` };
    }
    if (count > 0) out[String(denom)] = count;
  }
  return { denominations: out };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPaisa(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export interface CashCountInput {
  counter_no: number;
  business_date: string;
  branch_id: string | null;
  float_paisa: number;
  counted_cash_paisa: number | null;
  note: string | null;
  /** Denomination breakdown of the counted cash (Cash Drawer Note,
   *  200): {"500000": 2, ...}. Null when the count was typed as a
   *  plain total or is a float-only row. */
  denominations_paisa: Record<string, number> | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a cash-count submit body:
 *   { counterNo?, businessDate, floatPaisa?, countedCashPaisa?, note?,
 *     branchId?, denominations? }
 * countedCashPaisa may be omitted/null for a float-only record.
 * denominations (Cash Drawer Note, 200) is {"500000": 2, ...} and
 * may only ride a counted submit — and its sum must equal
 * countedCashPaisa exactly, so a typed total can never disagree
 * with the notes actually counted.
 */
export function parseCashCountBody(
  body: Record<string, unknown>,
): { input: CashCountInput } | { error: string } {
  const date = body.businessDate ?? body.business_date;
  if (typeof date !== "string" || !DATE_RE.test(date)) {
    return { error: "businessDate must be in YYYY-MM-DD format" };
  }
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) {
    return { error: "businessDate must be a valid date" };
  }
  let counterNo = 1;
  const rawCounter = body.counterNo ?? body.counter_no;
  if (rawCounter !== undefined && rawCounter !== null) {
    if (typeof rawCounter !== "number" || !Number.isInteger(rawCounter) || rawCounter < 1 || rawCounter > 99) {
      return { error: "Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99." };
    }
    counterNo = rawCounter;
  }
  let floatPaisa = 0;
  const rawFloat = body.floatPaisa ?? body.float_paisa;
  if (rawFloat !== undefined && rawFloat !== null) {
    if (!isPaisa(rawFloat)) return { error: "floatPaisa must be a non-negative whole amount in paisa" };
    floatPaisa = rawFloat;
  }
  let counted: number | null = null;
  const rawCounted = body.countedCashPaisa ?? body.counted_cash_paisa;
  if (rawCounted !== undefined && rawCounted !== null) {
    if (!isPaisa(rawCounted)) return { error: "countedCashPaisa must be a non-negative whole amount in paisa" };
    counted = rawCounted;
  }
  let branchId: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    if (typeof rawBranch !== "string" || !UUID_RE.test(rawBranch)) {
      return { error: "branchId must be a valid id" };
    }
    branchId = rawBranch;
  }
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null && body.note !== "") {
    if (typeof body.note !== "string" || body.note.length > 300) {
      return { error: "note must be text up to 300 characters" };
    }
    note = body.note;
  }
  let denominations: Record<string, number> | null = null;
  const rawDenoms = body.denominations ?? body.denominationsPaisa ?? body.denominations_paisa;
  if (rawDenoms !== undefined && rawDenoms !== null) {
    const parsedDenoms = parseDenominations(rawDenoms);
    if ("error" in parsedDenoms) return { error: parsedDenoms.error };
    if (counted === null) {
      return { error: "denominations need a counted cash amount — they cannot ride a float-only record" };
    }
    if (denominationsTotalPaisa(parsedDenoms.denominations) !== counted) {
      return { error: "denominations do not add up to the counted cash amount" };
    }
    denominations = parsedDenoms.denominations;
  }
  return {
    input: {
      counter_no: counterNo,
      business_date: date,
      branch_id: branchId,
      float_paisa: floatPaisa,
      counted_cash_paisa: counted,
      note,
      denominations_paisa: denominations,
    },
  };
}

/**
 * Parse the cash-counts GET `?branch=<id|all>` param (178, DoE Train B).
 * Delegates to the shared parseRetailBranchParam (lib/retail-stock.ts):
 * a malformed value is an error here, before any SQL runs — without
 * it the branch-existence query casts the value to uuid and Postgres
 * throws, surfacing as a 500. A well-formed but unknown id passes
 * validation; the route's branch-existence check still returns 400
 * "Unknown branch" for it, as before.
 */
export function parseCashCountsBranchParam(
  value: string | null,
): { branchId: string | null } | { error: string } {
  return parseRetailBranchParam(value);
}
