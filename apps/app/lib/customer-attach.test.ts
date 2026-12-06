// Unit tests for the kitchen-sealed order's customer-only test
// (lib/customer-attach.ts): when the kitchen has acknowledged an
// order, a cart PUT may still proceed IF the submitted cart is the
// stored cart in every content- and money-bearing respect — then
// only the customer column is written. Every test below varies
// exactly one fact from an identical pair; the identical pair must
// pass, every variation must refuse. The customer itself is not
// part of the facts: it is the one thing allowed to differ.
// Run: node --test lib/customer-attach.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachLineSignature,
  canonicalJson,
  customerOnlyDiff,
  preparedLineShapes,
  storedLineShapes,
  type AttachLineShape,
  type CustomerOnlyFacts,
} from "./customer-attach.ts";

const ITEM = "11111111-1111-4111-8111-111111111111";
const ITEM2 = "22222222-2222-4222-8222-222222222222";
const VARIANT = "33333333-3333-4333-8333-333333333333";
const ADDON = "44444444-4444-4444-8444-444444444444";
const RULE = "55555555-5555-4555-8555-555555555555";
const REASON = "66666666-6666-4666-8666-666666666666";
const TABLE = "77777777-7777-4777-8777-777777777777";
const TABLE2 = "88888888-8888-4888-8888-888888888888";
const CAMPAIGN = "99999999-9999-4999-8999-999999999999";

function karahiLine(over: Partial<AttachLineShape> = {}): AttachLineShape {
  return {
    itemId: ITEM,
    dealId: null,
    variantId: VARIANT,
    qty: 1,
    unitPricePaisa: 145000,
    lineDiscountPaisa: 0,
    lineTotalPaisa: 145000,
    taxRatePercent: 0,
    taxPaisa: 0,
    freeLineName: null,
    addons: [{ id: ADDON, qty: 1, pricePaisa: 5000, dealComponent: false }],
    ...over,
  };
}

function raitaLine(over: Partial<AttachLineShape> = {}): AttachLineShape {
  return {
    itemId: ITEM2,
    dealId: null,
    variantId: null,
    qty: 2,
    unitPricePaisa: 15000,
    lineDiscountPaisa: 0,
    lineTotalPaisa: 30000,
    taxRatePercent: 0,
    taxPaisa: 0,
    freeLineName: null,
    addons: [],
    ...over,
  };
}

function baseFacts(): CustomerOnlyFacts {
  const lines = [karahiLine(), raitaLine()];
  const totals = {
    subtotalPaisa: 175000,
    discountTotalPaisa: 0,
    serviceTotalPaisa: 14000,
    taxTotalPaisa: 0,
    grandTotalPaisa: 189000,
    deliveryFeePaisa: 0,
  };
  const discount = { ruleId: null, reasonId: null, source: null };
  const overrides = { servicePercent: null, taxPercent: null };
  const fields = {
    tableId: TABLE,
    guests: 4,
    contextJson: "null",
    deliveryAddress: null,
    deliveryZoneId: null,
  };
  return {
    submittedLines: structuredClone(lines),
    storedLines: structuredClone(lines),
    submittedTotals: { ...totals },
    storedTotals: { ...totals },
    submittedDiscount: { ...discount },
    storedDiscount: { ...discount },
    submittedOverrides: { ...overrides },
    storedOverrides: { ...overrides },
    submittedFields: { ...fields },
    storedFields: { ...fields },
    submittedCampaigns: [],
    storedCampaigns: [],
  };
}

test("identical cart facts pass — the write may proceed as customer-only", () => {
  assert.deepEqual(customerOnlyDiff(baseFacts()), { ok: true });
});

test("line order does not matter (the Desi panel saves newest-first)", () => {
  const facts = baseFacts();
  facts.submittedLines.reverse();
  assert.deepEqual(customerOnlyDiff(facts), { ok: true });
});

test("a quantity change under the seal is refused", () => {
  const facts = baseFacts();
  facts.submittedLines[0].qty = 2;
  facts.submittedLines[0].lineTotalPaisa = 290000;
  assert.equal(customerOnlyDiff(facts).ok, false);
});

test("a unit price change under the seal is refused", () => {
  const facts = baseFacts();
  facts.submittedLines[1].unitPricePaisa = 14000;
  assert.equal(customerOnlyDiff(facts).ok, false);
});

test("an added or removed line under the seal is refused", () => {
  const added = baseFacts();
  added.submittedLines.push(raitaLine({ qty: 1, lineTotalPaisa: 15000 }));
  assert.equal(customerOnlyDiff(added).ok, false);
  const removed = baseFacts();
  removed.submittedLines.pop();
  assert.equal(customerOnlyDiff(removed).ok, false);
});

test("a variant swap under the seal is refused", () => {
  const facts = baseFacts();
  facts.submittedLines[0].variantId = null;
  assert.equal(customerOnlyDiff(facts).ok, false);
});

test("an addon change under the seal is refused", () => {
  const more = baseFacts();
  more.submittedLines[0].addons[0].qty = 2;
  assert.equal(customerOnlyDiff(more).ok, false);
  const dropped = baseFacts();
  dropped.submittedLines[0].addons = [];
  assert.equal(customerOnlyDiff(dropped).ok, false);
});

test("a line discount change under the seal is refused", () => {
  const facts = baseFacts();
  facts.submittedLines[0].lineDiscountPaisa = 10000;
  facts.submittedLines[0].lineTotalPaisa = 135000;
  assert.equal(customerOnlyDiff(facts).ok, false);
});

test("a free line's name is its identity — renaming it is refused", () => {
  const free: AttachLineShape = {
    itemId: null,
    dealId: null,
    variantId: null,
    qty: 1,
    unitPricePaisa: 50000,
    lineDiscountPaisa: 0,
    lineTotalPaisa: 50000,
    taxRatePercent: 0,
    taxPaisa: 0,
    freeLineName: "Guest special",
    addons: [],
  };
  const facts = baseFacts();
  facts.storedLines = [free];
  facts.submittedLines = [{ ...free, freeLineName: "Guest special — free" }];
  assert.equal(customerOnlyDiff(facts).ok, false);
});

test("any totals change under the seal is refused", () => {
  for (const key of [
    "subtotalPaisa",
    "discountTotalPaisa",
    "serviceTotalPaisa",
    "taxTotalPaisa",
    "grandTotalPaisa",
    "deliveryFeePaisa",
  ] as const) {
    const facts = baseFacts();
    facts.submittedTotals[key] += 100;
    assert.equal(customerOnlyDiff(facts).ok, false, key);
  }
});

test("a discount identity change under the seal is refused", () => {
  const ruled = baseFacts();
  ruled.storedDiscount = { ruleId: RULE, reasonId: REASON, source: "rule" };
  ruled.submittedDiscount = { ruleId: null, reasonId: null, source: null };
  assert.equal(customerOnlyDiff(ruled).ok, false);
  const reReasoned = baseFacts();
  reReasoned.storedDiscount = { ruleId: RULE, reasonId: REASON, source: "rule" };
  reReasoned.submittedDiscount = { ruleId: RULE, reasonId: RULE, source: "rule" };
  assert.equal(customerOnlyDiff(reReasoned).ok, false);
  const sameRule = baseFacts();
  sameRule.storedDiscount = { ruleId: RULE, reasonId: REASON, source: "rule" };
  sameRule.submittedDiscount = { ruleId: RULE, reasonId: REASON, source: "rule" };
  assert.deepEqual(customerOnlyDiff(sameRule), { ok: true });
});

test("a percent override change under the seal is refused; an equal one passes", () => {
  const changed = baseFacts();
  changed.storedOverrides = { servicePercent: 8, taxPercent: null };
  changed.submittedOverrides = { servicePercent: 10, taxPercent: null };
  assert.equal(customerOnlyDiff(changed).ok, false);
  const dropped = baseFacts();
  dropped.storedOverrides = { servicePercent: 8, taxPercent: null };
  dropped.submittedOverrides = { servicePercent: null, taxPercent: null };
  assert.equal(customerOnlyDiff(dropped).ok, false);
  const same = baseFacts();
  same.storedOverrides = { servicePercent: 8, taxPercent: 5 };
  same.submittedOverrides = { servicePercent: 8, taxPercent: 5 };
  assert.deepEqual(customerOnlyDiff(same), { ok: true });
});

test("a campaign change under the seal is refused; zero-amount entries are noise", () => {
  const changed = baseFacts();
  changed.storedCampaigns = [{ campaignId: CAMPAIGN, amountPaisa: 5000 }];
  changed.submittedCampaigns = [{ campaignId: CAMPAIGN, amountPaisa: 4000 }];
  assert.equal(customerOnlyDiff(changed).ok, false);
  const gone = baseFacts();
  gone.storedCampaigns = [{ campaignId: CAMPAIGN, amountPaisa: 5000 }];
  assert.equal(customerOnlyDiff(gone).ok, false);
  const zeroNoise = baseFacts();
  zeroNoise.submittedCampaigns = [{ campaignId: CAMPAIGN, amountPaisa: 0 }];
  assert.deepEqual(customerOnlyDiff(zeroNoise), { ok: true });
});

test("a table, guests, context or delivery change under the seal is refused", () => {
  const table = baseFacts();
  table.submittedFields.tableId = TABLE2;
  assert.equal(customerOnlyDiff(table).ok, false);
  const guests = baseFacts();
  guests.submittedFields.guests = 6;
  assert.equal(customerOnlyDiff(guests).ok, false);
  const context = baseFacts();
  context.submittedFields.contextJson = canonicalJson({ pickup_note: "fast" });
  assert.equal(customerOnlyDiff(context).ok, false);
  const zone = baseFacts();
  zone.submittedFields.deliveryZoneId = CAMPAIGN;
  assert.equal(customerOnlyDiff(zone).ok, false);
});

test("canonicalJson compares by content, not key order", () => {
  assert.equal(
    canonicalJson({ a: 1, b: { c: 2, d: [3, { e: 4, f: 5 }] } }),
    canonicalJson({ b: { d: [3, { f: 5, e: 4 }], c: 2 }, a: 1 }),
  );
  assert.equal(canonicalJson(null), "null");
  assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
});

test("adapters: a menu rename alone does not change the line signature", () => {
  // The stored snapshot carries the OLD name; the engine re-prices
  // under the NEW name. Item lines key on the item id, so the two
  // shapes — and therefore the signatures — stay identical.
  const stored = storedLineShapes([
    {
      item_id: ITEM,
      deal_id: null,
      variant_id: VARIANT,
      name_snapshot: "Chicken Karahi (old name)",
      qty: 1,
      unit_price_paisa: 145000,
      line_discount_paisa: 0,
      line_total_paisa: 145000,
      tax_rate_percent: "0",
      tax_paisa: 0,
      addons: [
        { id: ADDON, name: "Extra raita", price_paisa: 5000, qty: 1 },
      ],
    },
  ]);
  const prepared = preparedLineShapes({
    bill: {
      lines: [
        {
          name: "Chicken Karahi (new name)",
          qty: 1,
          unitPricePaisa: 145000,
          lineDiscountPaisa: 0,
          netPaisa: 145000,
          taxRatePercent: 0,
          taxPaisa: 0,
        },
      ],
    },
    lineMeta: [
      {
        item_id: ITEM,
        deal_id: null,
        variant_id: VARIANT,
        variant_name: "Full",
        kot_round: 2,
        addons: [
          { id: ADDON, name: "Extra raita", price_paisa: 5000, qty: 1 },
        ],
      },
    ],
  } as never);
  assert.equal(attachLineSignature(prepared), attachLineSignature(stored));
});
