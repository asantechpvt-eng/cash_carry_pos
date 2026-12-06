// Retail rail premium redesign (Dec 2 2026, owner: "side cart abe
// b achaa ni lg raha" on the live rail-dedup build). The Classic
// rail + Cards totals block get one measured rhythm, ONE
// right-aligned figure column, and no floating fragments:
//   - read-only zero rows hide (Classic Customer Discount when 0,
//     Sales Tax when 0) — input rows (Receipt Disc, Adjustment)
//     always stay;
//   - the computed "−Rs X" discount figures sit in a reserved
//     figure-column slot styled like every other figure ("−Rs X"
//     emerald, "Rs 0" faint) instead of floating small green text
//     beside the inputs — inputs never jump;
//   - the Adjustment row's floating "Rs" label is gone (the input
//     IS the figure);
//   - the Classic totals block closes with a hairline under
//     Balance; Cards rows hold a min-h-[32px] rhythm with group
//     hairlines.
// Presentation only — the dedup rule, F8 band, figures and payable
// maths are untouched (pinned separately). Source assertions in
// the KKR style.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("rail premium: Classic Customer Discount hides when zero", () => {
  assert.ok(
    classic.includes("{customerDiscPaisa > 0 && ("),
    "the Customer Discount row must render only when the customer's discount took money off",
  );
  assert.ok(
    !classic.includes(
      "{customerDiscPaisa > 0\n                  ? `−${formatPaisa(customerDiscPaisa)}`\n                  : formatPaisa(0)}",
    ),
    "the old always-render Rs 0 fallback must be gone",
  );
});

test("rail premium: Classic Sales Tax hides when zero", () => {
  assert.ok(
    classic.includes("{gstPaisa > 0 && ("),
    "the Sales Tax row must render only when tax actually applies",
  );
  // The row itself (label + figure) survives inside the condition.
  assert.ok(
    classic.includes('{gstLabel ?? "Sales Tax"}') &&
      classic.includes("{formatPaisa(gstPaisa)}"),
    "the Sales Tax label + figure must survive (inclusive-GST line included)",
  );
});

test("rail premium: Classic discount figures sit in the figure column", () => {
  // Receipt Disc + Coupon each carry the reserved figure slot.
  const slots = classic.match(/min-w-\[64px\]/g) ?? [];
  assert.ok(
    slots.length >= 2,
    `Receipt Disc + Coupon must each reserve a figure-column slot, found ${slots.length}`,
  );
  assert.ok(
    classic.includes(
      'discountPaisa > 0 ? "text-emerald-300" : "text-faint"',
    ),
    "the Receipt Disc figure is emerald when a discount exists, faint Rs 0 when not",
  );
  assert.ok(
    classic.includes(
      'couponDiscountPaisa > 0 ? "text-emerald-300" : "text-faint"',
    ),
    "the Coupon figure follows the same slot rule",
  );
  // The old floating small-green fragments are gone.
  assert.ok(
    !classic.includes("text-[11px] font-semibold text-emerald-300"),
    "no floating 11px discount fragment may remain in the Classic rail",
  );
});

test("rail premium: Classic Adjustment has no floating Rs label", () => {
  assert.ok(
    !classic.includes('<span className="text-xs text-faint">Rs</span>'),
    "the floating Rs label left of the Adjustment input must be gone",
  );
  // The input itself is untouched (the figure of its row).
  assert.ok(
    classic.includes("h-8 w-[80px]") &&
      classic.includes(
        'aria-label="Receipt adjustment in rupees (negative lowers the total)"',
      ),
    "the Adjustment input must survive as the row's figure",
  );
});

test("rail premium: Classic totals block closes under Balance", () => {
  const i = classic.indexOf('>Balance</dt>');
  assert.ok(i > -1, "the Balance row must exist");
  const rowStart = classic.lastIndexOf('<div className="flex', i);
  const row = classic.slice(rowStart, i);
  assert.ok(
    row.includes("border-b border-line"),
    "Balance must carry the closing hairline so the block reads finished above the pay row (Dec 2 spacing redesign: the pay row now sits directly below it)",
  );
});

test("rail premium: Cards totals hold one rhythm + figure column", () => {
  const rows = counterApp.match(/min-h-\[32px\]/g) ?? [];
  assert.ok(
    rows.length >= 10,
    `Cards totals rows must hold the 32px rhythm, found ${rows.length}`,
  );
  const slots = counterApp.match(/min-w-\[64px\]/g) ?? [];
  assert.ok(
    slots.length >= 2,
    `Cards Discount + Coupon must each reserve a figure-column slot, found ${slots.length}`,
  );
  assert.ok(
    !counterApp.includes("tnum text-xs font-semibold text-emerald-300"),
    "no floating discount fragment may remain in the Cards totals",
  );
  // Group hairlines: Discount opens the discounts group; a
  // standalone hairline opens the tax/returns group only when
  // one of its rows renders.
  assert.ok(
    counterApp.includes(
      'className="flex min-h-[32px] items-center justify-between gap-2 border-t border-line py-[3px]">\n              <dt className="text-muted">\n                Discount',
    ),
    "the Cards Discount row must open its group with a hairline (Dec 2 spacing redesign: py-[3px] gives the ~42px input air inside the 32px rhythm)",
  );
  assert.ok(
    counterApp.includes('<div className="border-t border-line" />'),
    "the tax/returns group must open with a hairline (rendered only with its rows)",
  );
});

test("rail premium: the dedup + payable figures are untouched", () => {
  assert.ok(
    classic.includes(
      "const showGrossTotal = subtotal !== total || netGrossPaisa !== subtotal;",
    ) &&
      classic.includes(
        "const showNetGrossTotal =\n    netGrossPaisa !== subtotal && netGrossPaisa !== total;",
      ),
    "the Classic dedup conditions must survive the redesign",
  );
  assert.ok(
    counterApp.includes("const showCardsSubtotal =") &&
      counterApp.includes("{showCardsSubtotal && ("),
    "the Cards dedup condition must survive the redesign",
  );
  assert.ok(
    classic.includes("{formatPaisa(total)}") &&
      counterApp.includes("{formatPaisa(netPayable)}"),
    "NET TOTAL / Total Amount must still render the payable",
  );
});
