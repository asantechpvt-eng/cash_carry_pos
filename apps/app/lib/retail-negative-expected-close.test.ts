// Pin: a day whose expected cash is NEGATIVE must still close
// (owner Dec 26, 2026, photo: Shift Close — Sun, 13 Dec).
//
// The popup showed "Cash you should have: −Rs 49,500" — more
// cash had gone out of that drawer (supplier payments /
// expenses / owner out) than the day's float + sales brought
// in. The cashier typed counted Rs 0 and pressed Shift Close;
// the server answered only "A value is outside its allowed
// range" and the shift never closed.
//
// Root cause: migration 062 put CHECK (expected_cash_paisa
// >= 0) on retail_cash_counts. Expected cash is a computed
// figure, and every close path (easy close, blind count,
// drawer note, pending-day settle, previous-shift step,
// offline sync apply) writes it through submitCashCount — so
// the negative snapshot died on SQLSTATE 23514 (mapped by
// lib/pg-errors.ts to that message), the day stayed pending,
// and oldest-first settling blocked every later day behind it.
//
// Fix: migration 263 drops ONLY that constraint. The
// cashier-entered amounts (counted / float / deposit /
// next_float) are physical cash and keep their >= 0 guards.
// Variance keeps its locked definition, counted − expected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeCashVariancePaisa } from "./retail-cash-counts.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(
  join(here, "../../../infra/db/init/263_retail_cash_counts_negative_expected.sql"),
  "utf8",
);
const storeSrc = readFileSync(join(here, "retail-cash-counts-store.ts"), "utf8");

test("migration 263 drops only the expected-cash >= 0 check", () => {
  assert.match(
    migration,
    /DROP CONSTRAINT IF EXISTS retail_cash_counts_expected_cash_paisa_check/,
  );
  // The physical-cash guards must stay: never drop these.
  for (const kept of [
    "retail_cash_counts_counted_cash_paisa_check",
    "retail_cash_counts_float_paisa_check",
    "retail_cash_counts_deposit_paisa_check",
    "retail_cash_counts_next_float_paisa_check",
  ]) {
    assert.doesNotMatch(migration, new RegExp(`DROP CONSTRAINT[^;]*${kept}`));
  }
  assert.match(migration, /VALUES \(263,/);
});

test("owner's Sun 13 Dec figures: counted 0 vs expected −Rs 49,500", () => {
  // Variance is the locked formula (counted − expected): the
  // drawer held Rs 49,500 MORE than the negative figure said
  // it should — a +Rs 49,500 variance, hit like any other day.
  assert.equal(computeCashVariancePaisa(0, -4950000), 4950000);
  // A normal day is untouched by the change.
  assert.equal(computeCashVariancePaisa(6793500, 6793500), 0);
  assert.equal(computeCashVariancePaisa(100000, 150000), -50000);
});

test("submitCashCount writes the expected figure unclamped", () => {
  // The snapshot goes to the row exactly as computed — no
  // Math.max(0, …) clamp may creep in to "fix" the negative:
  // clamping would store a false expected and a false
  // variance, and the hisaab would silently stop tying.
  assert.match(storeSrc, /expected_cash_paisa = \$4, variance_paisa = \$5/);
  assert.doesNotMatch(storeSrc, /Math\.max\([^)]*expected/);
  assert.match(storeSrc, /expected = expectedOverridePaisa;/);
  assert.match(
    storeSrc,
    /expected = drawer\.expected_paisa \+ \(floatPaisa - drawer\.float_paisa\);/,
  );
});
