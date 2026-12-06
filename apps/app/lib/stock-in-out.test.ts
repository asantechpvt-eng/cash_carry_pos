// Unit tests for the Stock in & out aggregation helpers
// (lib/stock-in-out.ts). Run: node --test lib/stock-in-out.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateInOut,
  formatBreakdownLine,
  movementSide,
  type InOutMovementGroup,
} from "./stock-in-out.ts";

function group(
  ingredient: string,
  kind: string,
  qty_delta: number,
  value_paisa: number,
  unit = "g",
): InOutMovementGroup {
  return {
    ingredient_id: ingredient,
    ingredient_name: ingredient,
    unit,
    kind,
    qty_delta,
    value_paisa,
  };
}

/* ---- movementSide: the kind → side mapping ---- */

test("canonical In kinds classify as in", () => {
  for (const kind of ["purchase", "reversal", "transfer_in", "production_in"]) {
    assert.equal(movementSide(kind, 100), "in", kind);
  }
});

test("canonical Out kinds classify as out", () => {
  for (const kind of ["deduction", "wastage", "transfer_out", "production_out"]) {
    assert.equal(movementSide(kind, -100), "out", kind);
  }
});

test("adjustment and count_variance split by their own sign", () => {
  assert.equal(movementSide("adjustment", 50), "in");
  assert.equal(movementSide("adjustment", -50), "out");
  assert.equal(movementSide("count_variance", 25), "in");
  assert.equal(movementSide("count_variance", -25), "out");
});

test("unlisted kinds fall back to sign; zero belongs to neither side", () => {
  assert.equal(movementSide("some_future_kind", 10), "in");
  assert.equal(movementSide("some_future_kind", -10), "out");
  assert.equal(movementSide("purchase", 0), null);
  assert.equal(movementSide("adjustment", 0), null);
});

test("a sign contradicting the kind wins, so nothing double-counts", () => {
  // No writer emits these, but the fold must stay exact if one ever did.
  assert.equal(movementSide("purchase", -100), "out");
  assert.equal(movementSide("deduction", 100), "in");
});

/* ---- aggregateInOut: a mixed ledger across four ingredients ---- */

const LEDGER: InOutMovementGroup[] = [
  group("Chicken", "purchase", 10000, 640000, "kg"),
  group("Chicken", "deduction", -2500, -160000, "kg"),
  group("Chicken", "reversal", 500, 32000, "kg"),
  group("Chicken", "wastage", -250, -16000, "kg"),
  group("Oil", "purchase", 5000, 250000, "l"),
  group("Oil", "transfer_out", -1000, -50000, "l"),
  group("Oil", "transfer_in", 2000, 100000, "l"),
  group("Salt", "adjustment", 100, 500),
  group("Salt", "count_variance", -40, -200),
  group("Salt", "production_out", -60, -300),
  group("Flour", "production_in", 4000, 120000, "kg"),
  group("Flour", "deduction", -1500, -45000, "kg"),
];

test("per-ingredient in / out / net folds every kind once", () => {
  const { rows } = aggregateInOut(LEDGER);
  const byId = new Map(rows.map((r) => [r.ingredient_id, r]));
  // The refund reversal is an In (stock came back), never an Out.
  assert.deepEqual(
    (({ in_qty, in_value_paisa, out_qty, out_value_paisa, net_qty, net_value_paisa }) =>
      ({ in_qty, in_value_paisa, out_qty, out_value_paisa, net_qty, net_value_paisa }))(
      byId.get("Chicken")!,
    ),
    {
      in_qty: 10500, in_value_paisa: 672000,
      out_qty: 2750, out_value_paisa: 176000,
      net_qty: 7750, net_value_paisa: 496000,
    },
  );
  // Transfer legs land on their own sides.
  assert.equal(byId.get("Oil")!.in_qty, 7000);
  assert.equal(byId.get("Oil")!.out_qty, 1000);
  assert.equal(byId.get("Oil")!.net_qty, 6000);
  // Sign-split kinds: the +adjustment is In, the −count_variance and
  // production input are Out; Salt nets to exactly zero yet still
  // shows, because it moved.
  assert.equal(byId.get("Salt")!.in_qty, 100);
  assert.equal(byId.get("Salt")!.out_qty, 100);
  assert.equal(byId.get("Salt")!.net_qty, 0);
  // Production output is an In.
  assert.equal(byId.get("Flour")!.in_qty, 4000);
  assert.equal(byId.get("Flour")!.net_value_paisa, 75000);
});

test("rows sort by total movement value descending", () => {
  const { rows } = aggregateInOut(LEDGER);
  assert.deepEqual(
    rows.map((r) => r.ingredient_id),
    ["Chicken", "Oil", "Flour", "Salt"],
  );
});

test("tie-out: Σ net qty equals Σ qty_delta over the raw ledger", () => {
  const { rows } = aggregateInOut(LEDGER);
  const rawQty = LEDGER.reduce((s, g) => s + g.qty_delta, 0);
  assert.equal(rows.reduce((s, r) => s + r.net_qty, 0), rawQty);
  for (const r of rows) {
    const raw = LEDGER.filter((g) => g.ingredient_id === r.ingredient_id)
      .reduce((s, g) => s + g.qty_delta, 0);
    assert.equal(r.net_qty, raw, r.ingredient_id);
  }
});

test("tie-out: totals in − out equals Σ signed value_paisa", () => {
  const { totals } = aggregateInOut(LEDGER);
  const rawValue = LEDGER.reduce((s, g) => s + g.value_paisa, 0);
  assert.equal(totals.in_value_paisa, 1142500);
  assert.equal(totals.out_value_paisa, 271500);
  assert.equal(totals.in_value_paisa - totals.out_value_paisa, rawValue);
  assert.equal(totals.net_value_paisa, rawValue);
  assert.equal(totals.ingredient_lines, 4);
});

test("breakdown buckets carry where each side came from", () => {
  const { breakdown, totals } = aggregateInOut(LEDGER);
  const find = (side: string, label: string) =>
    breakdown.find((b) => b.side === side && b.label === label)?.value_paisa;
  assert.equal(find("in", "Purchases"), 890000);
  assert.equal(find("in", "Returns"), 32000);
  assert.equal(find("in", "Transfers in"), 100000);
  assert.equal(find("in", "Production output"), 120000);
  assert.equal(find("in", "Adjustments & counts"), 500);
  assert.equal(find("out", "Sales"), 205000);
  assert.equal(find("out", "Wastage"), 16000);
  assert.equal(find("out", "Transfers out"), 50000);
  assert.equal(find("out", "Production use"), 300);
  assert.equal(find("out", "Adjustments & counts"), 200);
  // The buckets sum back to the side totals — nothing is lost.
  assert.equal(
    breakdown.filter((b) => b.side === "in").reduce((s, b) => s + b.value_paisa, 0),
    totals.in_value_paisa,
  );
  assert.equal(
    breakdown.filter((b) => b.side === "out").reduce((s, b) => s + b.value_paisa, 0),
    totals.out_value_paisa,
  );
});

test("fractional quantities fold exactly at 3dp", () => {
  const { rows } = aggregateInOut([
    group("Milk", "purchase", 100.25, 5000, "l"),
    group("Milk", "deduction", -250.5, -12500, "l"),
  ]);
  assert.equal(rows[0].in_qty, 100.25);
  assert.equal(rows[0].out_qty, 250.5);
  assert.equal(rows[0].net_qty, -150.25);
});

test("zero-only and empty inputs produce an empty summary", () => {
  const zero = aggregateInOut([group("Ghost", "adjustment", 0, 0)]);
  assert.deepEqual(zero.rows, []);
  assert.equal(zero.totals.in_value_paisa, 0);
  const empty = aggregateInOut([]);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.breakdown, []);
  assert.equal(empty.totals.ingredient_lines, 0);
});

test("input groups are not mutated", () => {
  const input = LEDGER.map((g) => ({ ...g }));
  const snapshot = JSON.stringify(input);
  aggregateInOut(input);
  assert.equal(JSON.stringify(input), snapshot);
});

/* ---- formatBreakdownLine ---- */

test("breakdown line reads In first, then Out, money formatted by the caller", () => {
  const { breakdown } = aggregateInOut(LEDGER);
  const line = formatBreakdownLine(breakdown, (p) => `Rs ${p}`);
  assert.equal(
    line,
    "In: Purchases Rs 890000 · Returns Rs 32000 · Transfers in Rs 100000 · " +
      "Production output Rs 120000 · Adjustments & counts Rs 500 — " +
      "Out: Sales Rs 205000 · Wastage Rs 16000 · Transfers out Rs 50000 · " +
      "Production use Rs 300 · Adjustments & counts Rs 200",
  );
});

test("breakdown line is empty when nothing moved, one-sided when only one side moved", () => {
  assert.equal(formatBreakdownLine([], (p) => `Rs ${p}`), "");
  const { breakdown } = aggregateInOut([group("Rice", "purchase", 1000, 40000, "kg")]);
  assert.equal(formatBreakdownLine(breakdown, (p) => `Rs ${p}`), "In: Purchases Rs 40000");
});
