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

export function isVarianceFlagged(variancePaisa: number | null | undefined): boolean {
  return variancePaisa !== null && variancePaisa !== undefined && variancePaisa !== 0;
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
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a cash-count submit body:
 *   { counterNo?, businessDate, floatPaisa?, countedCashPaisa?, note?,
 *     branchId? }
 * countedCashPaisa may be omitted/null for a float-only record.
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
    if (typeof rawCounter !== "number" || !Number.isInteger(rawCounter) || rawCounter < 1 || rawCounter > 999) {
      return { error: "counterNo must be a whole number between 1 and 999" };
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
  return {
    input: {
      counter_no: counterNo,
      business_date: date,
      branch_id: branchId,
      float_paisa: floatPaisa,
      counted_cash_paisa: counted,
      note,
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
