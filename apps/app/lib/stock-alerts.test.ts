import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  groupSectionStockAlerts,
  sectionAlertDedupeSubject,
  type IngredientSection,
  type LowStockRowLike,
} from "./stock-alerts.ts";

const BBQ: IngredientSection = { sectionId: "sec-bbq", sectionName: "BBQ" };
const TANDOOR: IngredientSection = { sectionId: "sec-tan", sectionName: "Tandoor" };

const row = (id: string, qty: number | string): LowStockRowLike => ({
  ingredient_id: id,
  name: `Ing ${id}`,
  stock_qty: qty,
});

describe("groupSectionStockAlerts", () => {
  it("groups by section and splits out (qty <= 0) from low (qty > 0)", () => {
    const sectionOf = new Map([
      ["a", BBQ],
      ["b", BBQ],
      ["c", TANDOOR],
    ]);
    const groups = groupSectionStockAlerts(
      [row("a", 0), row("b", "250"), row("c", -5)],
      sectionOf,
    );
    assert.equal(groups.length, 2);
    assert.equal(groups[0].sectionId, "sec-bbq");
    assert.deepEqual(groups[0].out.map((r) => r.ingredient_id), ["a"]);
    assert.deepEqual(groups[0].low.map((r) => r.ingredient_id), ["b"]);
    assert.equal(groups[1].sectionId, "sec-tan");
    assert.deepEqual(groups[1].out.map((r) => r.ingredient_id), ["c"]);
    assert.deepEqual(groups[1].low, []);
  });

  it("skips ingredients with no section — they get the tenant-wide summary only", () => {
    const sectionOf = new Map([["a", BBQ]]);
    const groups = groupSectionStockAlerts([row("a", 10), row("zzz", 0)], sectionOf);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].low.map((r) => r.ingredient_id), ["a"]);
  });

  it("returns no groups when nothing is sectioned", () => {
    assert.deepEqual(groupSectionStockAlerts([row("a", 0)], new Map()), []);
    assert.deepEqual(groupSectionStockAlerts([], new Map([["a", BBQ]])), []);
  });

  it("keeps first-seen section order regardless of row interleaving", () => {
    const sectionOf = new Map([
      ["a", TANDOOR],
      ["b", BBQ],
      ["c", TANDOOR],
    ]);
    const groups = groupSectionStockAlerts([row("a", 1), row("b", 1), row("c", 1)], sectionOf);
    assert.deepEqual(groups.map((g) => g.sectionId), ["sec-tan", "sec-bbq"]);
    assert.deepEqual(groups[0].low.map((r) => r.ingredient_id), ["a", "c"]);
  });
});

describe("sectionAlertDedupeSubject", () => {
  it("scopes the trading-day subject per section", () => {
    assert.equal(
      sectionAlertDedupeSubject("2026-10-21", "sec-bbq"),
      "2026-10-21:section:sec-bbq",
    );
  });
});
