// Unit tests for the Section Profit & Loss arithmetic (pure).
// Run: node --test lib/section-pl.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateProRata,
  buildSectionPlReport,
  type SectionPlOrderInput,
} from "./section-pl.ts";

const S1 = "sec-one";
const S2 = "sec-two";
const SECTIONS = [
  { id: S1, name: "Section One" },
  { id: S2, name: "Section Two" },
];

// ---------------------------------------------------------------------------
// allocateProRata — the money-splitting primitive
// ---------------------------------------------------------------------------

test("allocateProRata: exact split, no remainder", () => {
  assert.deepEqual(allocateProRata(1000, [1, 1, 2]), [250, 250, 500]);
});

test("allocateProRata: largest remainder takes the spare paisa", () => {
  const shares = allocateProRata(100, [1, 1, 1]);
  assert.equal(shares.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(shares, [34, 33, 33]); // earliest index wins the tie
});

test("allocateProRata: shares always sum to the total", () => {
  for (const [total, weights] of [
    [7, [3, 3, 3]],
    [99991, [123, 4567, 89, 1]],
    [1, [5, 5]],
    [123456, [0, 0, 7]],
  ] as const) {
    const shares = allocateProRata(total, weights);
    assert.equal(shares.reduce((a, b) => a + b, 0), total, `${total} over ${weights}`);
    shares.forEach((s, i) => {
      if (weights[i] === 0) assert.equal(s, 0, "zero weight earns nothing");
    });
  }
});

test("allocateProRata: zero total and empty weights", () => {
  assert.deepEqual(allocateProRata(0, [5, 5]), [0, 0]);
  assert.deepEqual(allocateProRata(500, []), []);
});

test("allocateProRata: all-zero weights place nothing (caller routes it)", () => {
  assert.deepEqual(allocateProRata(500, [0, 0]), [0, 0]);
});

test("allocateProRata: a negative total splits by magnitude, sign applied", () => {
  const shares = allocateProRata(-100, [1, 1, 1]);
  assert.equal(shares.reduce((a, b) => a + b, 0), -100);
  assert.deepEqual(shares, [-34, -33, -33]);
});

// ---------------------------------------------------------------------------
// buildSectionPlReport
// ---------------------------------------------------------------------------

function report(orders: SectionPlOrderInput[], stock: Map<string | null, number> = new Map()) {
  return buildSectionPlReport({
    sections: SECTIONS,
    stockSpendBySection: stock,
    orders,
  });
}

test("sales: lines earn their section; order discount spreads pro-rata", () => {
  // Order: S1 line 60000, S2 line 40000, order-level discount 10000
  // → shares 6000 / 4000 → revenue 54000 / 36000.
  const r = report([
    {
      count_sales: true,
      order_discount_paisa: 10000,
      order_revenue_paisa: 90000,
      other_cogs_paisa: 0,
      lines: [
        { net_paisa: 60000, section_id: S1 },
        { net_paisa: 40000, section_id: S2 },
      ],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.sales_paisa, 54000);
  assert.equal(byId.get(S2)!.sales_paisa, 36000);
  assert.equal(r.totals.sales_paisa, 90000);
});

test("sales: total ties to Σ(subtotal − discount) by construction", () => {
  // Line nets are (gross − line discount); the builder's Σ Sales
  // must equal Σ line nets − Σ order discounts, exactly.
  const orders: SectionPlOrderInput[] = [
    {
      count_sales: true, order_discount_paisa: 333, order_revenue_paisa: 29670, other_cogs_paisa: 0,
      lines: [
        { net_paisa: 10001, section_id: S1 },
        { net_paisa: 20002, section_id: null },
      ],
    },
    {
      count_sales: true, order_discount_paisa: 1, order_revenue_paisa: 4, other_cogs_paisa: 0,
      lines: [{ net_paisa: 5, section_id: S2 }],
    },
  ];
  const r = report(orders);
  assert.equal(r.totals.sales_paisa, 10001 + 20002 + 5 - 333 - 1);
});

test("unattributed: no-recipe lines collect, never spread", () => {
  const r = report([
    {
      count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 100000, other_cogs_paisa: 0,
      lines: [
        { net_paisa: 25000, section_id: S1 },
        { net_paisa: 75000, section_id: null },
      ],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(null)!.name, "No recipe — not in any section");
  assert.equal(byId.get(null)!.sales_paisa, 75000);
  assert.equal(byId.get(S1)!.sales_paisa, 25000);
  assert.equal(r.unattributed_sales_paisa, 75000);
  assert.equal(r.unattributed_percent, 75);
});

test("spend: stock value by ingredient section + Other shares by dish section", () => {
  // Stock usage: S1 ingredients 30000, no-section ingredients 5000.
  // Order Other net 1000 over S1 line 30000 and S2 line 10000 → 750/250.
  const stock = new Map<string | null, number>([[S1, 30000], [null, 5000]]);
  const r = report(
    [
      {
        count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 40000, other_cogs_paisa: 1000,
        lines: [
          { net_paisa: 30000, section_id: S1 },
          { net_paisa: 10000, section_id: S2 },
        ],
      },
    ],
    stock,
  );
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.spend_paisa, 30750);
  assert.equal(byId.get(S2)!.spend_paisa, 250);
  assert.equal(byId.get(null)!.spend_paisa, 5000);
  assert.equal(r.totals.spend_paisa, 30000 + 5000 + 1000);
});

test("spend: a refund-period reversal (negative Other, order not counted) still ties", () => {
  // The order was refunded: not a sale this period, but its Other
  // reversal lands here. No revenue, negative spend, totals intact.
  const r = report([
    {
      count_sales: false, order_discount_paisa: 0, order_revenue_paisa: 0, other_cogs_paisa: -800,
      lines: [{ net_paisa: 40000, section_id: S1 }],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.sales_paisa, 0);
  assert.equal(byId.get(S1)!.spend_paisa, -800);
  assert.equal(r.totals.spend_paisa, -800);
  assert.equal(r.totals.sales_paisa, 0);
});

test("spend: an Other amount on a zero-value order falls to unattributed", () => {
  const r = report([
    {
      count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 0, other_cogs_paisa: 700,
      lines: [{ net_paisa: 0, section_id: S1 }],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.spend_paisa, 0);
  assert.equal(byId.get(null)!.spend_paisa, 700);
  assert.equal(r.totals.spend_paisa, 700);
});

test("profit, margin and food-cost percent; zero-sales sections show nulls", () => {
  const stock = new Map<string | null, number>([[S1, 25000]]);
  const r = report(
    [
      {
        count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 100000, other_cogs_paisa: 0,
        lines: [{ net_paisa: 100000, section_id: S1 }],
      },
    ],
    stock,
  );
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.profit_paisa, 75000);
  assert.equal(byId.get(S1)!.margin_percent, 75);
  assert.equal(byId.get(S1)!.food_cost_percent, 25);
  // Section Two exists (structure) but sold nothing: percents null,
  // never NaN or a fake 0%.
  assert.equal(byId.get(S2)!.sales_paisa, 0);
  assert.equal(byId.get(S2)!.margin_percent, null);
  assert.equal(byId.get(S2)!.food_cost_percent, null);
  assert.equal(r.totals.margin_percent, 75);
});

test("rows sort by sales desc and the unattributed row rides along", () => {
  const r = report([
    {
      count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 600, other_cogs_paisa: 0,
      lines: [
        { net_paisa: 100, section_id: S1 },
        { net_paisa: 300, section_id: S2 },
        { net_paisa: 200, section_id: null },
      ],
    },
  ]);
  assert.deepEqual(
    r.rows.map((row) => row.section_id),
    [S2, null, S1],
  );
  assert.equal(r.unattributed_percent, 33.3);
});

test("sales: the identity case passes line values through unchanged", () => {
  // Awkward numbers on purpose: discount 333 over 10001/20002 →
  // shares 111/222 → post-discount 9890/19780, and the order's
  // revenue IS their sum — the revenue allocation must return the
  // post-discount values exactly, not a re-rounded neighbour.
  const r = report([
    {
      count_sales: true, order_discount_paisa: 333, order_revenue_paisa: 29670, other_cogs_paisa: 0,
      lines: [
        { net_paisa: 10001, section_id: S1 },
        { net_paisa: 20002, section_id: S2 },
      ],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.sales_paisa, 9890);
  assert.equal(byId.get(S2)!.sales_paisa, 19780);
});

test("sales: a tax-inclusive order scales to its booked (net) revenue", () => {
  // Staging-verified shape: lines carry the gross 38000, the stored
  // subtotal is 32203 (tax 5797 extracted). The section must earn
  // what Reports book — 32203 — not the gross.
  const r = report([
    {
      count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 32203, other_cogs_paisa: 0,
      lines: [{ net_paisa: 38000, section_id: S1 }],
    },
  ]);
  const byId = new Map(r.rows.map((row) => [row.section_id, row]));
  assert.equal(byId.get(S1)!.sales_paisa, 32203);
  assert.equal(r.totals.sales_paisa, 32203);
});

test("sales: a paid order with no lines lands its revenue in unattributed", () => {
  // A staging KKR fixture order (915001) has a subtotal and no
  // order_items at all: its revenue belongs to no section, and the
  // total must still tie to Reports.
  const r = report([
    {
      count_sales: true, order_discount_paisa: 0, order_revenue_paisa: 45050, other_cogs_paisa: 0,
      lines: [],
    },
  ]);
  assert.equal(r.unattributed_sales_paisa, 45050);
  assert.equal(r.totals.sales_paisa, 45050);
});

test("an empty period is all zeros with a 0% unattributed share", () => {
  const r = report([]);
  assert.equal(r.totals.sales_paisa, 0);
  assert.equal(r.totals.spend_paisa, 0);
  assert.equal(r.totals.margin_percent, null);
  assert.equal(r.unattributed_percent, 0);
  assert.equal(r.rows.length, 3); // two sections + unattributed
});
