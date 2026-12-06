// Retail rail total de-duplication (Dec 1 2026, owner: "total
// wali value abhi bhi 3 jagah par hai" on a plain bill, then
// with a Rs 150 receipt discount Net Gross Total and NET TOTAL
// were the SAME number). Generalized rule: a totals line whose
// value equals the NET TOTAL (the next total down the chain)
// hides — Candela shows each figure once. Classic: Gross Total
// hides only on a plain bill (gross == net total AND no
// discount — with a discount it stays as the anchor); Net Gross
// Total renders only when it differs from BOTH Gross Total and
// NET TOTAL (adjustment / exclusive tax between them). Cards:
// Subtotal hides when it equals Total Amount with nothing
// between them. Presentation only — figures and payable maths
// untouched. Source assertions in the KKR style.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("rail dedup: Classic Gross Total hides only on a plain bill", () => {
  assert.ok(
    classic.includes(
      "const showGrossTotal = subtotal !== total || netGrossPaisa !== subtotal;",
    ),
    "Gross Total must show when it differs from NET TOTAL or a discount exists (netGross != subtotal)",
  );
  assert.ok(
    classic.includes("{showGrossTotal && ("),
    "the Gross Total row must render conditionally on showGrossTotal",
  );
  // The row itself is unchanged (label, value, pitch) — only wrapped.
  assert.ok(
    classic.includes('<dt className="shrink-0 text-faint">Gross Total</dt>'),
    "the Gross Total row markup must survive (the decongest pins read it)",
  );
});

test("rail dedup: Classic Net Gross Total differs from BOTH neighbours", () => {
  assert.ok(
    classic.includes(
      "const showNetGrossTotal =\n    netGrossPaisa !== subtotal && netGrossPaisa !== total;",
    ),
    "Net Gross Total must render only when it differs from Gross Total AND from NET TOTAL",
  );
  assert.ok(
    classic.includes("{showNetGrossTotal && ("),
    "the Net Gross Total row must render conditionally on showNetGrossTotal",
  );
  assert.ok(
    !classic.includes("{netGrossPaisa !== subtotal && ("),
    "the old Net Gross condition (differs from Gross only) must be gone",
  );
});

test("rail dedup: group-2 hairline follows the Net Gross row", () => {
  assert.ok(
    classic.includes('!showNetGrossTotal ? "border-t border-line" : ""'),
    "Adjustment must carry the group-2 hairline exactly when Net Gross Total hides",
  );
  assert.ok(
    !classic.includes('netGrossPaisa === subtotal ? "border-t border-line" : ""'),
    "the old hairline condition (keyed on netGross == subtotal) must be gone",
  );
});

test("rail dedup: Cards Subtotal hides when it equals Total Amount, plain bill only", () => {
  assert.ok(
    counterApp.includes("const showCardsSubtotal ="),
    "Cards must compute showCardsSubtotal",
  );
  for (const term of [
    "subtotal !== netPayable",
    "totalDiscountPaisa > 0",
    "schemeDiscountPaisa > 0",
    "schemeFreeValuePaisa > 0",
    "customerDiscountPaisa > 0",
    "couponDiscountPaisa > 0",
    "redeemPaisa > 0",
    "receiptAdjustmentPaisa !== 0",
    "returnTotalEstimate > 0",
  ]) {
    assert.ok(
      counterApp.includes(term),
      `showCardsSubtotal must keep Subtotal when ${term}`,
    );
  }
  assert.ok(
    counterApp.includes("{showCardsSubtotal && ("),
    "the Cards Subtotal row must render conditionally on showCardsSubtotal",
  );
  assert.ok(
    counterApp.includes('<dt className="text-muted">Subtotal</dt>'),
    "the Cards Subtotal row markup must survive",
  );
});

test("rail dedup: the payable figures themselves are untouched", () => {
  // NET TOTAL band + Cash/Checkout buttons still carry the total
  // (their job is "pay this") — only the duplicate rows hide.
  assert.ok(
    classic.includes("{formatPaisa(total)}"),
    "Classic NET TOTAL must still render the total",
  );
  assert.ok(
    counterApp.includes("{formatPaisa(netPayable)}"),
    "Cards Total Amount / Checkout must still render the net payable",
  );
});
