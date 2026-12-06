// Discounted-items detail tests (190, Candela completion T7 —
// Candela J23): gross derivation and the totals tie-out.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { summarizeDiscountedItems } from "@/lib/retail-discounted-items";

describe("summarizeDiscountedItems (190, Candela J23)", () => {
  it("derives gross = net + discount and ties the totals", () => {
    const report = summarizeDiscountedItems([
      {
        sale_id: "s1",
        sale_date: "2026-12-01",
        cashier_name: "Bilal",
        product_name: "Sugar",
        unit_name: null,
        qty: 2,
        unit_price_paisa: 14500,
        discount_paisa: 1000,
        line_total_paisa: 28000,
      },
      {
        sale_id: "s1",
        sale_date: "2026-12-01",
        cashier_name: "Bilal",
        product_name: "Tea",
        unit_name: "Box",
        qty: 1,
        unit_price_paisa: 50000,
        discount_paisa: 2500,
        line_total_paisa: 47500,
      },
      {
        sale_id: "s2",
        sale_date: "2026-12-01",
        cashier_name: null,
        product_name: "Rice",
        unit_name: null,
        qty: 1,
        unit_price_paisa: 30000,
        discount_paisa: 500,
        line_total_paisa: 29500,
      },
    ]);
    assert.equal(report.rows.length, 3);
    assert.equal(report.rows[0].gross_paisa, 29000);
    assert.equal(report.rows[2].cashier_name, "—");
    assert.deepEqual(report.totals, {
      lines: 3,
      bills: 2,
      qty: 4,
      gross_paisa: 109000,
      discount_paisa: 4000,
      net_paisa: 105000,
    });
  });

  it("empty input is an empty report, not an error", () => {
    const report = summarizeDiscountedItems([]);
    assert.deepEqual(report.rows, []);
    assert.equal(report.totals.lines, 0);
    assert.equal(report.totals.discount_paisa, 0);
  });
});
