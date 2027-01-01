// Negative-stock punch-time decision (owner Dec 9 2026 ~08:38,
// WhatsApp: "Order punch krty wkt agr stock 0 to jasy nimbus pr
// popup ata h yes or no ka … k agr yr item add krna h negative
// m jay ga yes krny sy item list m add ho jay ga").
//
// One decision, at punch time, per add — unified with the
// existing "Sell without stock" tenant mode
// (retail_negative_stock_mode, live Dec 8 b088571):
//   block (toggle OFF) — the add is refused with a clear
//     message; there is no Yes path at the counter, and the
//     server refuses the sale the same way.
//   allow (toggle ON) / warn — a Yes/No popup asks before the
//     item lands: Yes adds it (stock goes negative on sale),
//     No adds nothing. The completion-time warn confirm no
//     longer double-asks for a shortfall the cashier already
//     approved at punch time (punchApprovalsCover below); it
//     still asks for anything never approved (grid qty edits,
//     resumed held bills, stock that moved since the catalog
//     loaded — the server 409 path is untouched).
//
// The rule: an add is short when the bill's total base qty for
// the product AFTER this add exceeds the branch on-hand the
// catalog holds — so a 0-stock first add asks, a re-scan that
// grows the line past stock asks again, and an add within
// stock never asks. Milli-unit exact, like stockShortfalls.

import type { NegativeStockMode } from "./retail-counter-settings.ts";

export type NegativeStockAddAction = "add" | "ask" | "refuse";

export interface NegativeStockAddDecision {
  action: NegativeStockAddAction;
  /** Bill base qty for the product after this add (3dp). */
  required: number;
  /** Branch on-hand from the catalog (3dp, may be negative). */
  available: number;
  /** required − available when short, else 0 (3dp). */
  shortfall: number;
}

export function negativeStockAddDecision(input: {
  mode: NegativeStockMode;
  stockQty: number;
  /** Base qty of this product already on the bill. */
  alreadyInBillBaseQty: number;
  /** Base qty this add brings (qty × unit factor). */
  addBaseQty: number;
  /** (269, owner Jan 1 2027) The owner's Settings switch for the
   *  Yes/No popup. Default OFF — absent means NO popup: the add
   *  lands directly and the stock goes negative, no popup
   *  anywhere. Only an explicit ON (true) makes a short add ask.
   *  Block mode is not a popup and still refuses either way. */
  popupEnabled?: boolean;
}): NegativeStockAddDecision {
  const requiredMilli =
    Math.round(input.alreadyInBillBaseQty * 1000) +
    Math.round(input.addBaseQty * 1000);
  const availableMilli = Math.round(input.stockQty * 1000);
  const shortfallMilli = requiredMilli - availableMilli;
  const base = {
    required: requiredMilli / 1000,
    available: availableMilli / 1000,
    shortfall: shortfallMilli > 0 ? shortfallMilli / 1000 : 0,
  };
  // A non-positive add (return line, qty clear) never asks and
  // is never refused — it takes nothing from stock.
  if (input.addBaseQty <= 0 || shortfallMilli <= 0) {
    return { action: "add", ...base };
  }
  if (input.mode === "block") {
    return { action: "refuse", ...base };
  }
  // Popup OFF (the owner's default, Jan 1 2027) — or no setting
  // loaded: the add lands directly, exactly as a Yes answer
  // would — without the question. Only an explicit ON asks.
  if (input.popupEnabled !== true) {
    return { action: "add", ...base };
  }
  return { action: "ask", ...base };
}

/**
 * True when every completion-time shortfall was already
 * approved at punch time at a required qty at least as large —
 * the warn-mode completion popup then stays silent (one
 * decision, not two) and the confirmation flag rides the sale
 * body exactly as the popup's "Sell anyway" set it.
 */
export function punchApprovalsCover(
  approvals: ReadonlyMap<string, number>,
  shortfalls: readonly { productId: string; required: number }[],
): boolean {
  return shortfalls.every((s) => {
    const approved = approvals.get(s.productId);
    return (
      approved !== undefined &&
      Math.round(approved * 1000) >= Math.round(s.required * 1000)
    );
  });
}
