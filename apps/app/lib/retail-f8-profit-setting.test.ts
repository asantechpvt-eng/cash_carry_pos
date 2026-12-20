// Tests for the F8 profit scope setting (253/254, owner Dec 20, 2026):
// Settings owner ON/OFF — ON (default) F8 = profit of ALL bill
// items together, explicit OFF F8 = selected item profit.
// Figures use the existing
// locked helpers (selectedLineProfitPaisa / grossProfitEstimatePaisa);
// no formula changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseRetailCounterPatch,
  resolveRetailCounterSettings,
} from "./retail-counter-settings.ts";
import {
  grossProfitEstimatePaisa,
  selectedLineProfitPaisa,
} from "./retail-dashboard.ts";

test("default ON = all bill items; NULL reads ON; explicit saved OFF stays OFF", () => {
  assert.equal(
    resolveRetailCounterSettings(null).retail_f8_all_items_profit_enabled,
    true,
  );
  assert.equal(
    resolveRetailCounterSettings({ retail_f8_all_items_profit_enabled: null })
      .retail_f8_all_items_profit_enabled,
    true,
  );
  assert.equal(
    resolveRetailCounterSettings({ retail_f8_all_items_profit_enabled: true })
      .retail_f8_all_items_profit_enabled,
    true,
  );
  assert.equal(
    resolveRetailCounterSettings({ retail_f8_all_items_profit_enabled: false })
      .retail_f8_all_items_profit_enabled,
    false,
  );
});

test("patch parser accepts snake + camel, rejects bad values", () => {
  const ok = parseRetailCounterPatch({ retailF8AllItemsProfitEnabled: true });
  assert.ok("patch" in ok);
  if ("patch" in ok) {
    assert.equal(ok.patch.retail_f8_all_items_profit_enabled, true);
  }
  const ok2 = parseRetailCounterPatch({
    retail_f8_all_items_profit_enabled: false,
  });
  assert.ok("patch" in ok2);
  if ("patch" in ok2) {
    assert.equal(ok2.patch.retail_f8_all_items_profit_enabled, false);
  }
  assert.ok(
    "error" in parseRetailCounterPatch({ retailF8AllItemsProfitEnabled: "on" }),
  );
});

test("exact figures: selected item vs all bill items (owner Dec 19 photo bill)", () => {
  // Line 1: Rs 1,000 - Rs 200 line discount = Rs 800, cost Rs 600.
  // Line 2 (wholesale): Rs 750, cost Rs 600. Receipt Disc Rs 201.
  // Selected (line 1) profit = 800 - 600 = Rs 200.
  const selected = selectedLineProfitPaisa({
    netTotalPaisa: 80000,
    qty: 1,
    factorToBase: 1,
    costPaisa: 60000,
  });
  assert.equal(selected, 20000);
  // All items: net total Rs 1,349 - costs Rs 1,200 = Rs 149.
  const all = grossProfitEstimatePaisa(134900, [
    { base_qty: 1, cost_paisa: 60000 },
    { base_qty: 1, cost_paisa: 60000 },
  ]);
  assert.equal(all, 14900);
});

test("exact figures: qty + nested factor + adjustment in bill profit", () => {
  // 2 x nested child (factor 0.5, cost Rs 600/base) sold Rs 400 each
  // = Rs 800; 3 x item cost Rs 100 sold Rs 150 = Rs 450.
  // Receipt discount Rs 50, adjustment +Rs 20 => total Rs 1,220.
  // Costs: 2*0.5*600 + 3*100 = 600 + 300 = Rs 900. Profit Rs 320.
  const all = grossProfitEstimatePaisa(122000, [
    { base_qty: 1, cost_paisa: 60000 },
    { base_qty: 3, cost_paisa: 10000 },
  ]);
  assert.equal(all, 32000);
  // Selected nested line: Rs 800 - 2*0.5*600 = Rs 200.
  const selected = selectedLineProfitPaisa({
    netTotalPaisa: 80000,
    qty: 2,
    factorToBase: 0.5,
    costPaisa: 60000,
  });
  assert.equal(selected, 20000);
});

test("wiring pins: migration 254 default ON, owner-only 403, Settings label, both tills switch figure", () => {
  const mig = readFileSync(
    new URL(
      "../../../infra/db/init/254_retail_f8_default_all_items.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(
    mig,
    /ALTER COLUMN retail_f8_all_items_profit_enabled DROP NOT NULL/,
    "migration 254 makes unset (NULL) possible",
  );
  assert.match(
    mig,
    /ALTER COLUMN retail_f8_all_items_profit_enabled SET DEFAULT true/,
    "migration 254 defaults F8 scope ON",
  );
  assert.match(
    mig,
    /SET retail_f8_all_items_profit_enabled = NULL/,
    "migration 254 turns the old 253 default rows into unset = ON",
  );
  const route = readFileSync(
    new URL("../app/api/retail/settings/counter/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /Only the owner can change the F8 profit setting\./);
  assert.match(route, /status: 403/);
  const settings = readFileSync(
    new URL("../app/retail/settings/RetailSettingsApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(settings, /F8 shows profit of all bill items \(owner only\)/);
  assert.match(settings, /When on \(the default\)/);
  const classic = readFileSync(
    new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    classic,
    /f8AllItemsProfit \? billProfitPaisa : selectedProfitPaisa/,
    "Classic F8 figure switches with the setting",
  );
  const cards = readFileSync(
    new URL("../app/retail/counter/CounterApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    cards,
    /retail_f8_all_items_profit_enabled \? billProfitPaisa : cardsSelectedProfitPaisa/,
    "Cards F8 figure switches with the setting",
  );
  assert.match(
    cards,
    /f8AllItemsProfit=\{counterSettings\.retail_f8_all_items_profit_enabled\}/,
    "Classic receives the setting from counter settings",
  );
});
