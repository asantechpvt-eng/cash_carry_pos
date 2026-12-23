// Sync audit Dec 24 pins — GAP-C1 + GAP-C2 (HIGH):
//  C1: drawer expected / drawer-cap sales figures count ONLY
//      this runtime's invoice series. The other runtime's bills
//      land in this database through sync; counting them would
//      double-count sales across the two till sessions and
//      inflate the drawer cap with the other drawer's cash.
//  C2: createRetailSale's requireOpenSession gate reads ONLY
//      this runtime's cash-count bucket (origin), exactly like
//      fetchCashSession — a synced closed bucket from the other
//      runtime must never block this runtime's punching, and a
//      synced open bucket must never unblock a closed one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import {
  fetchCounterCashSalesPaisa,
  fetchCounterDrawerExpected,
  invoiceSeriesForRuntime,
} from "./retail-cash-counts-store.ts";
import { cashCountOriginForRuntime } from "./retail-sale-store.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

function withOffline<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.OFFLINE_VERSION;
  process.env.OFFLINE_VERSION = "1.1.155";
  return fn().finally(() => {
    if (prev === undefined) delete process.env.OFFLINE_VERSION;
    else process.env.OFFLINE_VERSION = prev;
  });
}

test("runtime series/origin follow OFFLINE_VERSION", async () => {
  assert.equal(invoiceSeriesForRuntime(), "live");
  assert.equal(cashCountOriginForRuntime(), "live");
  await withOffline(async () => {
    assert.equal(invoiceSeriesForRuntime(), "offline");
    assert.equal(cashCountOriginForRuntime(), "offline");
  });
});

// Sales fixtures: same counter/day/branch, one bill per series
// plus a split bill per series. created_at midday UTC = same
// Karachi calendar day.
const SALES = [
  { status: "completed", payment_method: "cash", counter_no: 1, branch_id: "b1", invoice_series: "live", total_paisa: 10000, amount_received_paisa: 10000, created_at: "2026-12-24T10:00:00Z", split_legs: null },
  { status: "completed", payment_method: "cash", counter_no: 1, branch_id: "b1", invoice_series: "offline", total_paisa: 7000, amount_received_paisa: 7000, created_at: "2026-12-24T10:00:00Z", split_legs: null },
  { status: "completed", payment_method: "split", counter_no: 1, branch_id: "b1", invoice_series: "live", total_paisa: 5000, amount_received_paisa: 5000, created_at: "2026-12-24T10:00:00Z", split_legs: [{ method: "cash", amountPaisa: 2000 }] },
  { status: "completed", payment_method: "split", counter_no: 1, branch_id: "b1", invoice_series: "offline", total_paisa: 9000, amount_received_paisa: 9000, created_at: "2026-12-24T10:00:00Z", split_legs: [{ method: "cash", amountPaisa: 4000 }] },
];

function cashSalesClient(calls: { text: string; params: unknown[] }[]) {
  return {
    async query(text: string, params?: unknown[]) {
      const s = String(text);
      const p = params ?? [];
      calls.push({ text: s, params: p });
      if (s.includes("FROM tenant_settings")) return { rows: [], rowCount: 0 };
      // The series is always the LAST parameter of both sales
      // queries — the fake honours it exactly like Postgres
      // would, so a missing filter fails this test by figure.
      const series = p[p.length - 1];
      assert.ok(series === "live" || series === "offline", `series param missing, got ${String(series)}`);
      assert.match(s, /invoice_series = \$\d+/);
      if (s.includes("split_cash_paisa")) {
        let sum = 0;
        for (const sale of SALES) {
          if (sale.payment_method !== "split" || sale.invoice_series !== series) continue;
          for (const leg of sale.split_legs ?? []) if (leg.method === "cash") sum += leg.amountPaisa;
        }
        return { rows: [{ split_cash_paisa: sum }], rowCount: 1 };
      }
      if (s.includes("cash_paisa")) {
        let sum = 0;
        for (const sale of SALES) {
          if (sale.payment_method !== "cash" || sale.invoice_series !== series) continue;
          sum += Math.min(sale.amount_received_paisa, sale.total_paisa);
        }
        return { rows: [{ cash_paisa: sum }], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${s.slice(0, 80)}`);
    },
  } as unknown as PoolClient;
}

test("GAP-C1: fetchCounterCashSalesPaisa counts only this runtime's series (branch + no-branch)", async () => {
  const calls: { text: string; params: unknown[] }[] = [];
  const client = cashSalesClient(calls);
  // Live runtime: 10000 cash + 2000 split leg — the offline
  // series' 7000 + 4000 must NOT enter this drawer.
  assert.equal(await fetchCounterCashSalesPaisa(client, "2026-12-24", 1, "b1"), 12000);
  assert.equal(await fetchCounterCashSalesPaisa(client, "2026-12-24", 1), 12000);
  await withOffline(async () => {
    assert.equal(await fetchCounterCashSalesPaisa(client, "2026-12-24", 1, "b1"), 11000);
    assert.equal(await fetchCounterCashSalesPaisa(client, "2026-12-24", 1), 11000);
  });
});

test("GAP-C1: fetchCounterDrawerExpected sales query is series-scoped", async () => {
  const seen: { text: string; params: unknown[] }[] = [];
  const zero = { total: 0, received: 0, paid: 0, deposits: 0, drops_paisa: 0 };
  const client = {
    async query(text: string, params?: unknown[]) {
      const s = String(text);
      const p = params ?? [];
      seen.push({ text: s, params: p });
      if (s.includes("FROM tenant_settings")) return { rows: [], rowCount: 0 };
      if (s.includes("s.split_legs")) {
        // Drawer-expected sales query: return only the rows of
        // the requested series (the last param), like Postgres.
        const series = p[p.length - 1];
        assert.ok(series === "live" || series === "offline");
        const rows = SALES.filter((x) => x.invoice_series === series).map((x) => ({
          branch_id: x.branch_id, counter_no: x.counter_no, cashier_user_id: "u1",
          status: x.status, payment_method: x.payment_method, payment_status: null,
          subtotal_paisa: x.total_paisa, discount_paisa: 0, total_paisa: x.total_paisa,
          amount_received_paisa: x.amount_received_paisa,
          returned_paisa: 0, returned_refund_paisa: 0, returned_refund_elsewhere_paisa: 0,
          void_refund_elsewhere_paisa: 0, returned_credit_paisa: 0, returned_gross_paisa: 0,
          returned_discount_paisa: 0, return_offset_paisa: 0, split_legs: x.split_legs,
        }));
        return { rows, rowCount: rows.length };
      }
      if (s.includes("SELECT float_paisa FROM retail_cash_counts")) return { rows: [], rowCount: 0 };
      if (s.includes("COALESCE(SUM")) return { rows: [zero], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;
  const live = await fetchCounterDrawerExpected(client, "2026-12-24", 1, "b1");
  assert.equal(live.cash_sale_paisa, 12000);
  const salesCall = seen.find((c) => c.text.includes("s.split_legs"));
  assert.ok(salesCall);
  assert.match(salesCall.text, /s\.invoice_series = \$\d+/);
  assert.equal(salesCall.params[salesCall.params.length - 1], "live");
  await withOffline(async () => {
    const off = await fetchCounterDrawerExpected(client, "2026-12-24", 1, "b1");
    assert.equal(off.cash_sale_paisa, 11000);
  });
});

test("GAP-C2: sale session gate is origin-scoped in source (same shape as fetchCashSession)", () => {
  const store = read("./retail-sale-store.ts");
  const gate = store.slice(store.indexOf("if (opts?.requireOpenSession)"));
  const gateQuery = gate.slice(0, gate.indexOf("LIMIT 1") + 300);
  assert.match(gateQuery, /FROM retail_cash_counts/);
  assert.match(gateQuery, /AND origin = \$4/);
  assert.ok(
    gateQuery.includes("cashCountOriginForRuntime()"),
    "gate must pass this runtime's origin",
  );
  const counts = read("./retail-cash-counts-store.ts");
  // fetchCashSession — the definition the gate now matches.
  assert.match(counts, /c\.origin = \$4/);
});
