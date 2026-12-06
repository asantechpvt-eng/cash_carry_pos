// Sales by Salesperson (188, Candela completion T5 — Candela
// C-11/C-12 equivalent): the combined rule — a line belongs to
// its own salesperson (SP Code) when it has one, else to the
// bill's salesperson, else to "No salesperson". node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  summarizeSalespersonSales,
  type SalespersonSaleLineInput,
} from "./retail-salesperson-report.ts";

const SP1 = "11111111-1111-4111-8111-111111111111";
const SP2 = "22222222-2222-4222-8222-222222222222";

function line(over: Partial<SalespersonSaleLineInput>): SalespersonSaleLineInput {
  return {
    sale_id: "sale-1",
    line_salesperson_id: null,
    line_salesperson_name: null,
    line_salesperson_code: null,
    bill_salesperson_id: null,
    bill_salesperson_name: null,
    bill_salesperson_code: null,
    qty: 1,
    line_total_paisa: 10000,
    discount_paisa: 0,
    ...over,
  };
}

test("bill-level only (item-wise off): every line follows the bill", () => {
  const s = summarizeSalespersonSales([
    line({ bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", bill_salesperson_code: "SP1", qty: 2, line_total_paisa: 29000 }),
    line({ bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", bill_salesperson_code: "SP1", qty: 1, line_total_paisa: 15000, discount_paisa: 1000 }),
    line({ sale_id: "sale-2", bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", bill_salesperson_code: "SP1", qty: 3, line_total_paisa: 30000 }),
  ]);
  assert.equal(s.salespersons.length, 1);
  const r = s.salespersons[0];
  assert.equal(r.salesperson_name, "Bilal");
  assert.equal(r.salesperson_code, "SP1");
  assert.equal(r.bills, 2);
  assert.equal(r.lines, 3);
  assert.equal(r.qty, 6);
  assert.equal(r.gross_paisa, 75000); // net + discount
  assert.equal(r.discount_paisa, 1000);
  assert.equal(r.net_paisa, 74000);
  assert.deepEqual(s.totals, {
    salespersons: 1, bills: 2, lines: 3, qty: 6,
    gross_paisa: 75000, discount_paisa: 1000, net_paisa: 74000,
  });
});

test("item-wise: a line's own SP wins over the bill's SP; a split bill counts in both rows", () => {
  const s = summarizeSalespersonSales([
    // Bill SP = SP1; line 2 carries SP2 of its own.
    line({ bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", bill_salesperson_code: "SP1", line_total_paisa: 10000 }),
    line({ bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", bill_salesperson_code: "SP1", line_salesperson_id: SP2, line_salesperson_name: "Ahmed", line_salesperson_code: "SP2", line_total_paisa: 20000 }),
  ]);
  assert.equal(s.salespersons.length, 2);
  const ahmed = s.salespersons.find((r) => r.salesperson_id === SP2)!;
  const bilal = s.salespersons.find((r) => r.salesperson_id === SP1)!;
  assert.equal(ahmed.net_paisa, 20000);
  assert.equal(ahmed.bills, 1);
  assert.equal(bilal.net_paisa, 10000);
  assert.equal(bilal.bills, 1);
  // Distinct bills in the range = 1, even though the rows sum to 2.
  assert.equal(s.totals.bills, 1);
  assert.equal(s.totals.net_paisa, 30000);
});

test("no salesperson anywhere: one No salesperson row, sorted last", () => {
  const s = summarizeSalespersonSales([
    line({ line_total_paisa: 50000 }), // unattributed, biggest net
    line({ sale_id: "sale-2", bill_salesperson_id: SP1, bill_salesperson_name: "Bilal", line_total_paisa: 10000 }),
  ]);
  assert.equal(s.salespersons.length, 2);
  assert.equal(s.salespersons[0].salesperson_name, "Bilal");
  const none = s.salespersons[1];
  assert.equal(none.is_none, true);
  assert.equal(none.salesperson_name, "No salesperson");
  assert.equal(none.salesperson_code, null);
  assert.equal(none.net_paisa, 50000);
  assert.equal(s.totals.net_paisa, 60000);
});

test("line SP without a code keeps the name; unknown names stay honest", () => {
  const s = summarizeSalespersonSales([
    line({ line_salesperson_id: SP2, line_salesperson_name: "Ahmed", line_salesperson_code: null, line_total_paisa: 7000 }),
    line({ sale_id: "sale-2", bill_salesperson_id: SP1, bill_salesperson_name: null, line_total_paisa: 3000 }),
  ]);
  const ahmed = s.salespersons.find((r) => r.salesperson_id === SP2)!;
  assert.equal(ahmed.salesperson_name, "Ahmed");
  assert.equal(ahmed.salesperson_code, null);
  const unknown = s.salespersons.find((r) => r.salesperson_id === SP1)!;
  assert.equal(unknown.salesperson_name, "Unknown salesperson");
});

test("empty range: no rows, zero totals", () => {
  const s = summarizeSalespersonSales([]);
  assert.deepEqual(s.salespersons, []);
  assert.deepEqual(s.totals, {
    salespersons: 0, bills: 0, lines: 0, qty: 0,
    gross_paisa: 0, discount_paisa: 0, net_paisa: 0,
  });
});
