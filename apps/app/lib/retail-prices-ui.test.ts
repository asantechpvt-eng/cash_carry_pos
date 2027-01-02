// Unit tests for the Product Price screen logic
// (lib/retail-prices-ui.ts): the Default Discount field, the
// cost + margin % maths, the raise / lower by % maths, round-
// figure rounding, the below-cost warning, the bulk plan and the
// inline row edit. Plus source pins for the page itself: the
// one-click Update (no review step anywhere), the Rs 0 quick
// filter wiring and the bulk route's discount write going through
// the Product form's own scheme sync.
// Run: node --test lib/retail-prices-ui.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildBulkUpdate,
  buildBulkUpdates,
  buildRowUpdate,
  chunkUpdates,
  discountFieldState,
  formatDefaultDiscount,
  isBelowCost,
  parseChangeField,
  parseDiscountField,
  parseMarginField,
  plannedRetailPaisa,
  priceAfterPercentChange,
  priceFromMargin,
  roundPriceToStep,
  type BulkPlan,
  type BulkPlanProduct,
} from "./retail-prices-ui.ts";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "./retail-schemes.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const P1: BulkPlanProduct = {
  id: "11111111-1111-4111-8111-111111111111",
  cost_paisa: 13166,
  retail_price_paisa: 17000,
  wholesale_price_paisa: 16000,
};
const P2: BulkPlanProduct = {
  id: "22222222-2222-4222-8222-222222222222",
  cost_paisa: 10000,
  retail_price_paisa: 10000,
  wholesale_price_paisa: 9000,
};

const EMPTY_PLAN: BulkPlan = {
  method: "fixed",
  retailPricePaisa: null,
  wholesalePricePaisa: null,
  retailMarginPercent: null,
  wholesaleMarginPercent: null,
  changePercent: null,
  changeRetail: true,
  changeWholesale: true,
  rounding: 0,
  discount: null,
};

// ---------------------------------------------------------------------------
// Default Discount field — blank keeps, a typed value sets, 0 removes.
// ---------------------------------------------------------------------------

test("discount field: blank keeps the standing discount", () => {
  assert.deepEqual(parseDiscountField("flat", ""), { value: null, clear: false });
  assert.deepEqual(parseDiscountField("percent", "   "), {
    value: null,
    clear: false,
  });
});

test("discount field: flat rupees and percent parse to scheme units", () => {
  assert.deepEqual(parseDiscountField("flat", "5"), {
    value: { type: "flat_off", amountPaisa: 500 },
    clear: false,
  });
  assert.deepEqual(parseDiscountField("flat", "5.50"), {
    value: { type: "flat_off", amountPaisa: 550 },
    clear: false,
  });
  assert.deepEqual(parseDiscountField("percent", "10"), {
    value: { type: "percent_off", percent: 10 },
    clear: false,
  });
  assert.deepEqual(parseDiscountField("percent", "10.125"), {
    value: { type: "percent_off", percent: 10.125 },
    clear: false,
  });
});

test("discount field: zero removes the standing discount (owner Jan 2, 2027)", () => {
  for (const [type, raw] of [
    ["flat", "0"],
    ["flat", "0.00"],
    ["percent", "0"],
    ["percent", "0.00"],
  ] as const) {
    assert.deepEqual(parseDiscountField(type, raw), {
      value: null,
      clear: true,
    });
  }
});

test("discount field: junk, negatives and over-100 percent are errors", () => {
  for (const [type, raw] of [
    ["flat", "abc"],
    ["flat", "-5"],
    ["percent", "-5"],
    ["percent", "150"],
    ["percent", "100.0001"],
    ["percent", "abc"],
  ] as const) {
    const parsed = parseDiscountField(type, raw);
    assert.ok("error" in parsed, `${type} "${raw}" must be an error`);
  }
});

test("discount display: Rs off / % off / None, and the row editor's opening state", () => {
  assert.equal(formatDefaultDiscount(null), "None");
  assert.equal(formatDefaultDiscount(undefined), "None");
  assert.equal(
    formatDefaultDiscount({ type: "flat_off", amountPaisa: 500 }),
    "Rs 5 off",
  );
  assert.equal(
    formatDefaultDiscount({ type: "percent_off", percent: 10 }),
    "10% off",
  );
  assert.deepEqual(
    discountFieldState({ type: "flat_off", amount_paisa: 550 }),
    { type: "flat", raw: "5.50" },
  );
  assert.deepEqual(
    discountFieldState({ type: "percent_off", percent: 10 }),
    { type: "percent", raw: "10" },
  );
  assert.deepEqual(discountFieldState(null), { type: "flat", raw: "" });
});

// ---------------------------------------------------------------------------
// Margin / percent / rounding maths — exact figures.
// ---------------------------------------------------------------------------

test("margin: price = cost + margin %, exact to the paisa", () => {
  assert.equal(priceFromMargin(13166, 20), 15799); // 131.66 × 1.20 = 157.992 → 157.99
  assert.equal(priceFromMargin(10000, 10), 11000);
  assert.equal(priceFromMargin(10000, 0), 10000);
  assert.equal(priceFromMargin(10000, -10), 9000);
  assert.equal(priceFromMargin(9999, 12.5), 11249); // 99.99 × 1.125 = 112.48875 → 112.49
  assert.equal(priceFromMargin(0, 50), 0);
});

test("percent change: signed, exact to the paisa", () => {
  assert.equal(priceAfterPercentChange(10000, 5), 10500);
  assert.equal(priceAfterPercentChange(10000, -10), 9000);
  assert.equal(priceAfterPercentChange(15799, 5), 16589); // 157.99 × 1.05 = 165.8895 → 165.89
  assert.equal(priceAfterPercentChange(0, 5), 0);
  assert.equal(priceAfterPercentChange(10000, 0), 10000);
});

test("rounding: nearest Rs 5 / Rs 10, half up", () => {
  assert.equal(roundPriceToStep(15799, 5), 16000); // 157.99 is nearer 160 than 155
  assert.equal(roundPriceToStep(15799, 10), 16000);
  assert.equal(roundPriceToStep(15249, 5), 15000);
  assert.equal(roundPriceToStep(15249, 10), 15000);
  assert.equal(roundPriceToStep(15250, 5), 15500); // exactly between 150 and 155 → up
  assert.equal(roundPriceToStep(15250, 10), 15000);
  assert.equal(roundPriceToStep(15500, 10), 16000); // exactly between 150 and 160 → up
  assert.equal(roundPriceToStep(15000, 5), 15000);
  assert.equal(roundPriceToStep(0, 10), 0);
});

test("margin / change fields: blank keeps, bad values are errors", () => {
  assert.deepEqual(parseMarginField(""), { value: null });
  assert.deepEqual(parseMarginField("20"), { value: 20 });
  assert.deepEqual(parseMarginField("-99.99"), { value: -99.99 });
  assert.ok("error" in parseMarginField("-100"));
  assert.ok("error" in parseMarginField("12.345"));
  assert.ok("error" in parseMarginField("abc"));

  assert.deepEqual(parseChangeField(""), { value: null });
  assert.deepEqual(parseChangeField("-10"), { value: -10 });
  assert.deepEqual(parseChangeField("5"), { value: 5 });
  assert.ok("error" in parseChangeField("0"));
  assert.ok("error" in parseChangeField("-100"));
  assert.ok("error" in parseChangeField("1.005"));
});

// ---------------------------------------------------------------------------
// Below-cost warning.
// ---------------------------------------------------------------------------

test("below cost: under cost warns; Rs 0 is not set, equal is fine", () => {
  assert.equal(isBelowCost(9000, 10000), true);
  assert.equal(isBelowCost(9999, 10000), true);
  assert.equal(isBelowCost(10000, 10000), false);
  assert.equal(isBelowCost(11000, 10000), false);
  assert.equal(isBelowCost(0, 10000), false);
  assert.equal(isBelowCost(5000, 0), false);
});

// ---------------------------------------------------------------------------
// The bulk plan → update bodies.
// ---------------------------------------------------------------------------

test("plan: fixed prices ride only when typed; a discount-only plan is valid", () => {
  const retailOnly: BulkPlan = { ...EMPTY_PLAN, retailPricePaisa: 8000 };
  assert.deepEqual(buildBulkUpdate(P1, retailOnly), {
    productId: P1.id,
    retailPricePaisa: 8000,
  });
  const discountOnly: BulkPlan = {
    ...EMPTY_PLAN,
    discount: { type: "percent_off", percent: 10 },
  };
  assert.deepEqual(buildBulkUpdate(P1, discountOnly), {
    productId: P1.id,
    defaultDiscount: { type: "percent_off", percent: 10 },
  });
  assert.equal(buildBulkUpdate(P1, EMPTY_PLAN), null);
  assert.deepEqual(buildBulkUpdates([P1, P2], EMPTY_PLAN), []);
});

test("plan: a 0 in the discount field clears — the body carries an explicit null", () => {
  const clearOnly: BulkPlan = { ...EMPTY_PLAN, discount: "clear" };
  const body = buildBulkUpdate(P1, clearOnly);
  assert.ok(body !== null, "a clear-only plan is a real update");
  assert.ok("defaultDiscount" in body, "the clear key rides the body");
  assert.equal(body.defaultDiscount, null);
  const clearWithPrice: BulkPlan = {
    ...EMPTY_PLAN,
    retailPricePaisa: 18000,
    discount: "clear",
  };
  assert.deepEqual(buildBulkUpdate(P1, clearWithPrice), {
    productId: P1.id,
    retailPricePaisa: 18000,
    defaultDiscount: null,
  });
});

test("plan: one margin works out from each product's own cost", () => {
  const plan: BulkPlan = {
    ...EMPTY_PLAN,
    method: "margin",
    retailMarginPercent: 20,
  };
  const updates = buildBulkUpdates([P1, P2], plan);
  assert.deepEqual(updates, [
    { productId: P1.id, retailPricePaisa: 15799 },
    { productId: P2.id, retailPricePaisa: 12000 },
  ]);
});

test("plan: percent change touches only the ticked prices; rounding applies to calculated prices", () => {
  const retailOnly: BulkPlan = {
    ...EMPTY_PLAN,
    method: "percent",
    changePercent: 5,
    changeRetail: true,
    changeWholesale: false,
  };
  assert.deepEqual(buildBulkUpdate(P1, retailOnly), {
    productId: P1.id,
    retailPricePaisa: 17850, // 170.00 × 1.05
  });
  const rounded: BulkPlan = {
    ...EMPTY_PLAN,
    method: "margin",
    retailMarginPercent: 20,
    rounding: 5,
  };
  assert.deepEqual(buildBulkUpdate(P1, rounded), {
    productId: P1.id,
    retailPricePaisa: 16000, // 157.99 → nearest Rs 5 = 160
  });
  const fixedNeverRounded: BulkPlan = {
    ...EMPTY_PLAN,
    retailPricePaisa: 15799,
    rounding: 10,
  };
  assert.deepEqual(buildBulkUpdate(P1, fixedNeverRounded), {
    productId: P1.id,
    retailPricePaisa: 15799,
  });
});

test("plan: the planned retail feeds the below-cost warning before the click", () => {
  const cheap: BulkPlan = { ...EMPTY_PLAN, retailPricePaisa: 9000 };
  assert.equal(plannedRetailPaisa(P2, cheap), 9000);
  assert.equal(isBelowCost(plannedRetailPaisa(P2, cheap), P2.cost_paisa), true);
  assert.equal(plannedRetailPaisa(P2, EMPTY_PLAN), P2.retail_price_paisa);
});

test("updates chunk at the API's 200 cap", () => {
  const items = Array.from({ length: 450 }, (_, i) => i);
  const chunks = chunkUpdates(items);
  assert.deepEqual(chunks.map((c) => c.length), [200, 200, 50]);
  assert.deepEqual(chunkUpdates([]), []);
});

// ---------------------------------------------------------------------------
// Inline row edit — one product. Enter walks Retail → Wholesale →
// Default Discount and saves only on the last field (or Save).
// ---------------------------------------------------------------------------

const ROW = {
  ...P1,
  default_discount: { type: "percent_off", percent: 10 } as const,
};

test("row edit: typed prices ride; an untouched discount stays out of the update", () => {
  const built = buildRowUpdate(ROW, {
    retailRaw: "180.00",
    wholesaleRaw: "160.00",
    discountType: "percent",
    discountRaw: "10",
  });
  assert.deepEqual(built, {
    update: {
      productId: P1.id,
      retailPricePaisa: 18000,
      wholesalePricePaisa: 16000,
    },
  });
});

test("row edit: a changed discount rides; a cleared field keeps the standing one", () => {
  const changed = buildRowUpdate(ROW, {
    retailRaw: "170.00",
    wholesaleRaw: "160.00",
    discountType: "flat",
    discountRaw: "5",
  });
  assert.deepEqual(changed, {
    update: {
      productId: P1.id,
      retailPricePaisa: 17000,
      wholesalePricePaisa: 16000,
      defaultDiscount: { type: "flat_off", amountPaisa: 500 },
    },
  });
  const cleared = buildRowUpdate(ROW, {
    retailRaw: "170.00",
    wholesaleRaw: "160.00",
    discountType: "flat",
    discountRaw: "",
  });
  assert.deepEqual(cleared, {
    update: {
      productId: P1.id,
      retailPricePaisa: 17000,
      wholesalePricePaisa: 16000,
    },
  });
});

test("row edit: 0 in the discount field removes the standing discount", () => {
  for (const [discountType, discountRaw] of [
    ["percent", "0"],
    ["flat", "0"],
    ["flat", "0.00"],
  ] as const) {
    const built = buildRowUpdate(ROW, {
      retailRaw: "170.00",
      wholesaleRaw: "160.00",
      discountType,
      discountRaw,
    });
    assert.deepEqual(built, {
      update: {
        productId: P1.id,
        retailPricePaisa: 17000,
        wholesalePricePaisa: 16000,
        defaultDiscount: null,
      },
    });
  }
  // No standing discount + 0: nothing to remove, the key stays out.
  const bare = buildRowUpdate(
    { ...P1, default_discount: null },
    {
      retailRaw: "170.00",
      wholesaleRaw: "160.00",
      discountType: "flat",
      discountRaw: "0",
    },
  );
  assert.deepEqual(bare, {
    update: {
      productId: P1.id,
      retailPricePaisa: 17000,
      wholesalePricePaisa: 16000,
    },
  });
});

test("cleared discount: the bill net is the full retail again", () => {
  // ROW stands at retail Rs 170 with a 10% default discount: the
  // unit net is Rs 153 while the discount stands, and the full
  // Rs 170 once the field's 0 has removed it (the till reads the
  // same resolved value the catalog payload carries).
  const standing = defaultDiscountValueFromPayload(ROW.default_discount);
  assert.equal(netUnitPriceAfterDefaultDiscount(17000, standing), 15300);
  assert.equal(netUnitPriceAfterDefaultDiscount(17000, null), 17000);
});

test("row edit: invalid prices and discounts are errors, nothing is built", () => {
  for (const input of [
    { retailRaw: "abc", wholesaleRaw: "160", discountType: "flat", discountRaw: "" },
    { retailRaw: "", wholesaleRaw: "160", discountType: "flat", discountRaw: "" },
    { retailRaw: "170", wholesaleRaw: "x", discountType: "flat", discountRaw: "" },
    { retailRaw: "170", wholesaleRaw: "160", discountType: "percent", discountRaw: "150" },
  ] as const) {
    const built = buildRowUpdate(ROW, input);
    assert.ok("error" in built, JSON.stringify(input));
  }
});

// ---------------------------------------------------------------------------
// Source pins — the page the owner asked for.
// ---------------------------------------------------------------------------

test("page pins: one-click Update, no review step, every new control present", () => {
  const src = read("../app/retail/prices/PricesApp.tsx");
  assert.ok(
    !src.includes("Preview"),
    "the word Preview must not appear on the Product Price page",
  );
  assert.ok(src.includes("Update prices"), "the form's button is Update prices");
  assert.ok(src.includes('onClick={() => void onUpdate()}'));
  assert.ok(src.includes("Cost + margin %") && src.includes("Raise / lower by %"));
  assert.ok(src.includes("New default discount"));
  assert.ok(
    src.includes("enter 0 to remove the discount"),
    "the discount field's hint states the 0-removes rule",
  );
  assert.ok(src.includes("Nearest Rs 5") && src.includes("Nearest Rs 10"));
  assert.ok(src.includes("Price not set (Rs 0)"), "the Rs 0 quick filter chip");
  assert.ok(src.includes('price_not_set: "1"'), "the filter rides every list fetch");
  assert.ok(src.includes("Below cost"), "the below-cost row mark");
  assert.ok(src.includes("— current"), "the selected product's current values line");
  assert.ok(
    src.includes("updates: [built.update]"),
    "a row save posts exactly one product's update",
  );
  assert.ok(src.includes("chunkUpdates(updates)"), "bulk applies in API-sized chunks");
});

test("row Enter flow pins: Enter walks the fields, saves only on the last field", () => {
  const src = read("../app/retail/prices/PricesApp.tsx");
  assert.ok(
    src.includes("wholesaleRef.current?.focus()"),
    "Retail Enter moves focus to the Wholesale field",
  );
  assert.ok(
    src.includes("discountRef.current?.focus()"),
    "Wholesale Enter moves focus to the Default Discount field",
  );
  // Exactly one Enter handler in the file may save: the discount
  // field's. The Save button calls save() through onClick, which is
  // a different source shape and does not match this count.
  assert.equal(
    src.split("void save();").length - 1,
    1,
    "only the last field's Enter saves the row",
  );
});

test("server pins: the Rs 0 filter and the discount write use the standing paths", () => {
  const list = read("../app/api/retail/products/route.ts");
  assert.ok(list.includes('sp.get("price_not_set") === "1"'));
  assert.ok(list.includes("retail_price_paisa = 0"));
  const bulk = read("../app/api/retail/prices/bulk/route.ts");
  assert.ok(
    bulk.includes("syncProductDefaultDiscount"),
    "the discount write is the Product form's own scheme sync — no second storage",
  );
  assert.ok(bulk.includes("fetchProductDefaultDiscountScheme"));
  assert.ok(
    bulk.includes("discountTouched"),
    "a clear write still reports default_discount (null) in the result",
  );
});
