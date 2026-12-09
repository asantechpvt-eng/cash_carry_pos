// Regression tests for the retail Reports A-suite store
// (lib/retail-reports-a-suite-store.ts, Candela C6): the split-leg
// SQL must read the camelCase keys the sale store writes
// (paymentBankId / amountPaisa). Drive C6-5 caught the snake_case
// version (payment_bank_id / amount_paisa) silently dropping every
// split card leg from A-22/A-26 and A-27 — a Rs 180 card leg to
// C6 UBL was missing from both reports. The SQL text itself is
// asserted here because a fake client cannot run Postgres JSON
// extraction; the grouping of a correctly-shaped leg is covered by
// the lib tests.
// Run: node --test lib/retail-reports-a-suite-store.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fetchBankSummary,
  fetchCardBankLegs,
} from "./retail-reports-a-suite-store.ts";

// Minimal PoolClient stand-in: captures the SQL, returns no rows.
function capturingClient() {
  const seen: string[] = [];
  return {
    seen,
    query: async (sql: string) => {
      seen.push(sql);
      return { rows: [] };
    },
  };
}

test("A-22/A-26 store: split-leg SQL reads camelCase paymentBankId / amountPaisa", async () => {
  const client = capturingClient();
  await fetchCardBankLegs(client as never, "2026-11-01", "2026-11-22");
  const sql = client.seen.join("\n");
  assert.ok(sql.includes("leg->>'paymentBankId'"), "split legs must read paymentBankId");
  assert.ok(sql.includes("leg->>'amountPaisa'"), "split legs must read amountPaisa");
  assert.ok(!sql.includes("leg->>'payment_bank_id'"), "snake_case payment_bank_id reads NULL for every stored leg");
  assert.ok(!sql.includes("leg->>'amount_paisa'"), "snake_case amount_paisa reads NULL for every stored leg");
});

test("A-27 store: split-leg SQL reads camelCase paymentBankId / amountPaisa", async () => {
  const client = capturingClient();
  await fetchBankSummary(client as never, "2026-11-01", "2026-11-22");
  const sql = client.seen.join("\n");
  assert.ok(sql.includes("leg->>'paymentBankId'"), "split legs must read paymentBankId");
  assert.ok(sql.includes("leg->>'amountPaisa'"), "split legs must read amountPaisa");
  assert.ok(!sql.includes("leg->>'payment_bank_id'"), "snake_case payment_bank_id reads NULL for every stored leg");
  assert.ok(!sql.includes("leg->>'amount_paisa'"), "snake_case amount_paisa reads NULL for every stored leg");
});

test("card legs group under the Card Bank, never the transfer bank (owner Dec 9: card section said MEEZAN)", async () => {
  const client = capturingClient();
  await fetchCardBankLegs(client as never, "2026-12-09", "2026-12-09");
  await fetchBankSummary(client as never, "2026-12-09", "2026-12-09");
  const sql = client.seen.join("\n");
  // Card legs COALESCE to the tenant's is_card_bank account over
  // whatever bank was recorded (pre-218 card sales named MEEZAN,
  // reclassed legs named none) — the Card section only ever shows
  // the Card Bank. Bank-transfer legs keep their recorded bank.
  assert.ok(sql.includes("cb.is_card_bank = true"), "card legs must resolve to the Card Bank");
  assert.ok(sql.includes("s.payment_method = 'card'"), "single-method card legs normalised");
  assert.ok(sql.includes("leg->>'method' = 'card'"), "split card legs normalised");
});
