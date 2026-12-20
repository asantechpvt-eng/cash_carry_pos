// F8 press cycle (owner Dec 20, 2026 13:28 PKT): first F8 =
// selected item profit, second F8 = all cart items profit
// together, further presses cycle selected/all. Supersedes the
// Settings toggle + default of the same day. Figures use the
// existing locked helpers; no formula changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextF8ProfitMode } from "./retail-f8-profit-cycle.ts";
import {
  grossProfitEstimatePaisa,
  selectedLineProfitPaisa,
} from "./retail-dashboard.ts";

test("press sequence: hidden -> selected -> all -> selected -> all", () => {
  let mode = nextF8ProfitMode("hidden");
  assert.equal(mode, "selected");
  mode = nextF8ProfitMode(mode);
  assert.equal(mode, "all");
  mode = nextF8ProfitMode(mode);
  assert.equal(mode, "selected");
  mode = nextF8ProfitMode(mode);
  assert.equal(mode, "all");
});

test("exact figures: selected item vs all cart items (owner Dec 19 photo bill)", () => {
  const selected = selectedLineProfitPaisa({
    netTotalPaisa: 80000, qty: 1, factorToBase: 1, costPaisa: 60000,
  });
  assert.equal(selected, 20000);
  const all = grossProfitEstimatePaisa(134900, [
    { base_qty: 1, cost_paisa: 60000 },
    { base_qty: 1, cost_paisa: 60000 },
  ]);
  assert.equal(all, 14900);
});

test("exact figures: qty + nested factor + adjustment", () => {
  const all = grossProfitEstimatePaisa(122000, [
    { base_qty: 1, cost_paisa: 60000 },
    { base_qty: 3, cost_paisa: 10000 },
  ]);
  assert.equal(all, 32000);
  const selected = selectedLineProfitPaisa({
    netTotalPaisa: 80000, qty: 2, factorToBase: 0.5, costPaisa: 60000,
  });
  assert.equal(selected, 20000);
});

test("wiring: both tills cycle, Settings toggle gone, counter gate kept", () => {
  const counter = readFileSync(
    new URL("../app/retail/counter/CounterApp.tsx", import.meta.url), "utf8");
  assert.match(counter, /setRailProfitMode\(\(m\) => nextF8ProfitMode\(m\)\)/);
  assert.match(counter, /railProfitMode === "all" \? billProfitPaisa : cardsSelectedProfitPaisa/);
  assert.match(counter, /railProfitMode=\{railProfitMode\}/);
  assert.match(counter, /if \(canViewMarginRef\.current\) \{ setRailProfitMode/);
  assert.doesNotMatch(counter, /retail_f8_all_items_profit_enabled/);
  const classic = readFileSync(
    new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url), "utf8");
  assert.match(classic, /railProfitMode === "all" \? billProfitPaisa : selectedProfitPaisa/);
  assert.doesNotMatch(classic, /f8AllItemsProfit/);
  const settings = readFileSync(
    new URL("../app/retail/settings/RetailSettingsApp.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(settings, /F8 shows profit of all bill items/);
  const route = readFileSync(
    new URL("../app/api/retail/settings/counter/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(route, /retail_f8_all_items_profit_enabled/);
});
