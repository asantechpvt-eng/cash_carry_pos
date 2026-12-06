// Warehouse (Train 36A) — the store room on one screen: stock,
// direct purchases, wastage, physical counts, suppliers and the
// period stock report. This module is the PURE half (client-safe):
// role list, the count-variance flag rule and the fold that turns
// Train 31's stock in/out breakdown into the warehouse period
// report's lines. The server half (queries + the gate) lives in
// lib/warehouse-server.ts; every figure originates from the
// existing inventory machinery (lib/inventory.ts fetchStockLevels /
// stockInOutReport, lib/inventory-extras.ts PO + GRN store) — the
// warehouse never computes a second version of any number.

import type { InOutBreakdownEntry } from "./stock-in-out.ts";

/** Who works the warehouse: the owner (sees everything), the
 *  supervisor (manages inventory day to day — the same pair the
 *  inventory APIs have always allowed) and the PURCHASER (071),
 *  whose job the buying is. Fail-closed everywhere else: the nav
 *  renders the entry only for these roles and every /api/warehouse
 *  route enforces the same list server-side. */
export const WAREHOUSE_ROLES = ["owner", "supervisor", "purchaser"] as const;

// ---------------------------------------------------------------------------
// Stock-count variance flag — the "look twice before you save" rule.
// A counted line is flagged when its variance is LARGE by either
// measure:
//   * money: |variance value| >= Rs 500 (50,000 paisa), or
//   * quantity: |variance qty| > 10% of the expected qty (only when
//     something was expected — a from-zero variance is a receipt
//     question, not a counting slip).
// The flag is presentation only: saving and closing behave exactly
// as the count machinery always has; the flag exists so a typo
// (an extra zero) is seen BEFORE it posts to the ledger.
// ---------------------------------------------------------------------------
export const VARIANCE_FLAG_VALUE_PAISA = 50_000;
export const VARIANCE_FLAG_QTY_FRACTION = 0.1;

export interface VarianceVerdict {
  variance_qty: number;
  variance_value_paisa: number;
  flagged: boolean;
  /** Why it flagged: "value", "qty", both, or null. */
  reasons: ("value" | "qty")[];
}

const q3 = (n: number) => Math.round(n * 1000) / 1000;

export function countVariance(
  expectedQty: number,
  countedQty: number,
  unitCostPaisa: number,
): VarianceVerdict {
  const varianceQty = q3(countedQty - expectedQty);
  const varianceValue = Math.round(Math.abs(varianceQty) * unitCostPaisa);
  const signedValue = varianceQty < 0 ? -varianceValue : varianceValue;
  const reasons: ("value" | "qty")[] = [];
  if (varianceValue >= VARIANCE_FLAG_VALUE_PAISA) reasons.push("value");
  if (
    expectedQty > 0 &&
    Math.abs(varianceQty) > expectedQty * VARIANCE_FLAG_QTY_FRACTION
  ) {
    reasons.push("qty");
  }
  return {
    variance_qty: varianceQty,
    variance_value_paisa: signedValue,
    flagged: reasons.length > 0,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// The warehouse period report fold.
//
// Input: the breakdown of Train 31's stockInOutReport for the SAME
// period + branch (lib/stock-in-out.ts aggregateInOut) — absolute
// values per side/bucket. Output: the report's named lines. The
// two sign-split buckets (adjustment + count_variance, presented by
// Train 31 jointly as "Adjustments & counts" on whichever side each
// movement's sign put it) fold here into ONE signed net line, so
// the report reads:
//
//   Closing = Opening + Purchases + Returns + Transfers in
//             + Production in − Usage − Wastage − Transfers out
//             − Production out ± Adjustments & counts (net)
//             + Other in − Other out   (unnamed kinds, normally 0)
//
// and the identity Closing − Opening === (total in − total out of
// the same summary) holds exactly, because every bucket lands in
// exactly one line, once.
// ---------------------------------------------------------------------------
export interface WarehouseReportLines {
  purchases_paisa: number;
  returns_paisa: number;
  transfers_in_paisa: number;
  production_in_paisa: number;
  usage_paisa: number;
  wastage_paisa: number;
  transfers_out_paisa: number;
  production_out_paisa: number;
  /** Signed net of the adjustment + count_variance kinds. */
  adjustments_net_paisa: number;
  /** Any kind Train 31's breakdown could not name ("Other"). */
  other_in_paisa: number;
  other_out_paisa: number;
  total_in_paisa: number;
  total_out_paisa: number;
  net_paisa: number;
}

export function foldWarehouseReport(
  breakdown: InOutBreakdownEntry[],
  totals: { in_value_paisa: number; out_value_paisa: number },
): WarehouseReportLines {
  const at = (side: "in" | "out", label: string): number =>
    breakdown.find((b) => b.side === side && b.label === label)?.value_paisa ?? 0;
  const adjIn = at("in", "Adjustments & counts");
  const adjOut = at("out", "Adjustments & counts");
  return {
    purchases_paisa: at("in", "Purchases"),
    returns_paisa: at("in", "Returns"),
    transfers_in_paisa: at("in", "Transfers in"),
    production_in_paisa: at("in", "Production output"),
    usage_paisa: at("out", "Sales"),
    wastage_paisa: at("out", "Wastage"),
    transfers_out_paisa: at("out", "Transfers out"),
    production_out_paisa: at("out", "Production use"),
    adjustments_net_paisa: adjIn - adjOut,
    // An unlisted kind lands in Train 31's "Other" bucket; it keeps
    // its own line here so no value is ever silently re-labelled
    // (and the identity below still holds: every bucket lands in
    // exactly one line).
    other_in_paisa: at("in", "Other"),
    other_out_paisa: at("out", "Other"),
    total_in_paisa: totals.in_value_paisa,
    total_out_paisa: totals.out_value_paisa,
    net_paisa: totals.in_value_paisa - totals.out_value_paisa,
  };
}
