// Tests for lib/retail-manual-profits.ts (Phase 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { manualProfitTotals, parseManualProfitInput } from "./retail-manual-profits.ts";

test("manual profits: a valid body parses to paisa", () => {
  const res = parseManualProfitInput({
    profitDate: "2026-11-08", source: "Side sale — counter", note: "cash", amount: "1250.50",
  });
  assert.ok(!("error" in res));
  if (!("error" in res)) {
    assert.deepEqual(res.input, {
      profit_date: "2026-11-08", source: "Side sale — counter", note: "cash", amount_paisa: 125050,
    });
  }
  const paisa = parseManualProfitInput({
    profitDate: "2026-11-08", source: "Adjustment", amountPaisa: 50000,
  });
  assert.ok(!("error" in paisa));
});

test("manual profits: bad input is a plain-English error, never a code", () => {
  assert.equal(
    (parseManualProfitInput({ profitDate: "2026-02-30", source: "x", amountPaisa: 100 }) as { error: string }).error,
    "Profit date must be a real date in YYYY-MM-DD format.",
  );
  assert.equal(
    (parseManualProfitInput({ profitDate: "2026-11-08", source: "  ", amountPaisa: 100 }) as { error: string }).error,
    "Source is required — say where this profit came from.",
  );
  assert.equal(
    (parseManualProfitInput({ profitDate: "2026-11-08", source: "x", amountPaisa: 0 }) as { error: string }).error,
    "Amount must be a positive rupee amount.",
  );
  assert.equal(
    (parseManualProfitInput({ profitDate: "2026-11-08", source: "x", amount: "12.345" }) as { error: string }).error,
    "Amount must be a positive rupee amount.",
  );
  assert.equal(
    (parseManualProfitInput(null) as { error: string }).error,
    "Send the profit date, source and amount.",
  );
});

test("manual profits: totals sum the list", () => {
  const records = [
    { id: "1", profit_date: "2026-11-01", source: "a", note: null, amount_paisa: 10000, created_by_name: null, created_at: "2026-11-01T00:00:00Z" },
    { id: "2", profit_date: "2026-11-02", source: "b", note: null, amount_paisa: 25050, created_by_name: null, created_at: "2026-11-02T00:00:00Z" },
  ];
  assert.deepEqual(manualProfitTotals(records), { count: 2, total_paisa: 35050 });
  assert.deepEqual(manualProfitTotals([]), { count: 0, total_paisa: 0 });
});
