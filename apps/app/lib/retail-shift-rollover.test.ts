// Shift-end rollover (owner Dec 25, 2026, WhatsApp video).
//
// Counter 2's night shift was opened with Rs 5,000 float and made
// Rs 2,370 net sales — Expected Drawer Rs 7,370 — but Shift Close
// was never pressed and the shift time (07:00-03:00) ran out. The
// next morning the new session opened at Rs 0: the old session had
// NO closing record, and the suggested float only reads rows WITH
// a count, so the Rs 7,370 sat stranded on the forgotten day.
//
// Owner's rule: the old shift must get its closing record FIRST,
// then the next opening comes from that closing — never 0.
//
// These tests drive the REAL store functions against a fake
// PoolClient (same harness as retail-cash-counts-branch.test.ts)
// and pin, in the owner's exact figures (paisa):
//   2026-12-24 Counter 2: float 500000 + cash sales 237000
//     = expected 737000 (Rs 7,370).
//   Before rollover: 2026-12-25 suggested float is null (the bug —
//     the route then falls back to the shop default, Rs 0).
//   After rollover: the 12-24 row is counted at 737000, variance 0,
//     next float 737000, and 2026-12-25 suggests exactly 737000.
//   A carried-float row (never opened) and an already-closed row
//     are never touched; a second rollover is a no-op.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchCashSession,
  rolloverStaleCashSessions,
} from "./retail-cash-counts-store.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const D_OLD = "2026-12-23";
const D_STALE = "2026-12-24";
const D_NEW = "2026-12-25";

type Row = Record<string, unknown>;

function karachiDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

class FakeDb {
  counts: Row[] = [
    {
      // Already closed two days ago — must stay untouched.
      id: "count-old-closed",
      tenant_id: "tenant-1",
      branch_id: MAIN,
      counter_no: 2,
      business_date: D_OLD,
      float_paisa: 400000,
      counted_cash_paisa: 410000,
      expected_cash_paisa: 410000,
      variance_paisa: 0,
      deposit_paisa: 0,
      next_float_paisa: 410000,
      opened_by: "user-1",
      opened_at: "2026-12-23T02:00:00Z",
      closed_at: "2026-12-23T20:00:00Z",
      note: null,
      created_at: "2026-12-23T02:00:00Z",
    },
    {
      // The forgotten night shift: opened Rs 5,000, never closed.
      id: "count-stale",
      tenant_id: "tenant-1",
      branch_id: MAIN,
      counter_no: 2,
      business_date: D_STALE,
      float_paisa: 500000,
      counted_cash_paisa: null,
      expected_cash_paisa: null,
      variance_paisa: null,
      deposit_paisa: 0,
      next_float_paisa: null,
      opened_by: "user-1",
      opened_at: "2026-12-24T02:00:00Z",
      closed_at: null,
      note: null,
      created_at: "2026-12-24T02:00:00Z",
    },
    {
      // Another counter's open session — never this bucket's job.
      id: "count-other-counter",
      tenant_id: "tenant-1",
      branch_id: MAIN,
      counter_no: 1,
      business_date: D_STALE,
      float_paisa: 100000,
      counted_cash_paisa: null,
      expected_cash_paisa: null,
      variance_paisa: null,
      deposit_paisa: 0,
      next_float_paisa: null,
      opened_by: "user-1",
      opened_at: "2026-12-24T02:00:00Z",
      closed_at: null,
      note: null,
      created_at: "2026-12-24T02:05:00Z",
    },
  ];
  sales: Row[] = [
    {
      status: "completed",
      payment_method: "cash",
      counter_no: 2,
      branch_id: MAIN,
      created_at: "2026-12-24T15:00:00+05:00",
      total_paisa: 237000,
      amount_received_paisa: 237000,
    },
  ];
  movements: Row[] = [];

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    if (s.includes("pg_advisory_xact_lock")) return this.q([]);
    if (s.includes("FROM tenant_settings")) return this.q([]);
    // Rollover: still-open earlier sessions of this bucket.
    if (s.includes("opened_at IS NOT NULL AND counted_cash_paisa IS NULL")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.counts
        .filter(
          (c) =>
            String(c.business_date) < date &&
            c.counter_no === counterNo &&
            ((c.branch_id ?? null) === (branchId ?? null) || c.branch_id === null) &&
            c.opened_at !== null &&
            c.counted_cash_paisa === null,
        )
        .sort((a, b) => String(a.business_date).localeCompare(String(b.business_date)));
      return this.q(rows.map((r) => ({ id: r.id, business_date: r.business_date, branch_id: r.branch_id })));
    }
    // Rollover: the auto-close update (variance is pinned to 0 in
    // the SQL itself — no count was taken, no hit is posted).
    if (s.includes("UPDATE retail_cash_counts") && s.includes("variance_paisa = 0")) {
      const row = this.counts.find((c) => c.id === p[0]);
      assert.ok(row, "auto-closed row exists");
      if (row!.counted_cash_paisa === null && row!.opened_at !== null) {
        row!.counted_cash_paisa = p[1];
        row!.expected_cash_paisa = p[1];
        row!.variance_paisa = 0;
        row!.deposit_paisa = 0;
        row!.next_float_paisa = p[2];
        row!.counted_by = p[3];
        row!.closed_at = "2026-12-25T03:00:00Z";
        row!.note =
          "Auto-closed at shift end — Shift Close was not done; closed at the expected drawer figure, no cash count taken.";
      }
      return this.q([{ ...row! }]);
    }
    // fetchCashSession: today's row (with opener name). Matched
    // on opened_by_name — a bare "LEFT JOIN users" would also
    // catch the drawer sales query's returns subquery.
    if (s.includes("AS opened_by_name")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const found = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            c.counter_no === counterNo &&
            ((c.branch_id ?? null) === (branchId ?? null) || c.branch_id === null),
        )
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return this.q(found.slice(0, 1).map((r) => ({ ...r, opened_by_name: "Waqas" })));
    }
    // fetchCashSession: previous close carry.
    if (s.includes("business_date <") && s.includes("counted_cash_paisa IS NOT NULL")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const found = this.counts
        .filter(
          (c) =>
            String(c.business_date) < date &&
            c.counter_no === counterNo &&
            (c.branch_id ?? null) === (branchId ?? null) &&
            c.counted_cash_paisa !== null,
        )
        .sort((a, b) => String(b.business_date).localeCompare(String(a.business_date)));
      return this.q(
        found.slice(0, 1).map((r) => ({
          next_float_paisa: r.next_float_paisa,
          counted_cash_paisa: r.counted_cash_paisa,
          deposit_paisa: r.deposit_paisa,
        })),
      );
    }
    // Drawer-expected sales query FIRST: its SQL embeds a
    // retail_sale_returns subquery (refund-elsewhere), so the
    // returns handler below must not see it.
    if (s.includes("FROM retail_sales s")) {
      const [date, counterNo, branchId] = p as [string, number, string | undefined];
      const rows = this.sales
        .filter(
          (sale) =>
            sale.counter_no === counterNo &&
            (branchId === undefined || sale.branch_id === branchId) &&
            karachiDate(sale.created_at as string) === date,
        )
        .map((sale) => ({
          branch_id: sale.branch_id,
          counter_no: sale.counter_no,
          cashier_user_id: "user-1",
          status: sale.status,
          payment_method: sale.payment_method,
          payment_status: "paid",
          subtotal_paisa: sale.total_paisa,
          discount_paisa: 0,
          total_paisa: sale.total_paisa,
          amount_received_paisa: sale.amount_received_paisa ?? sale.total_paisa,
          returned_paisa: 0,
          returned_refund_paisa: 0,
          returned_credit_paisa: 0,
          returned_gross_paisa: 0,
          returned_discount_paisa: 0,
          return_offset_paisa: 0,
          split_legs: null,
        }));
      return this.q(rows);
    }
    // Drawer-expected pieces (same answers as the branch suite).
    if (s.includes("FROM expenses e")) return this.q([]);
    if (s.includes("FROM supplier_transactions t")) return this.q([]);
    if (s.includes("FROM credit_transactions t")) return this.q([]);
    if (s.includes("opened_by IS NOT NULL")) return this.q([]);
    if (s.includes("SELECT DISTINCT cashier_user_id")) return this.q([]);
    if (s.includes("FROM retail_sale_returns")) return this.q([]);
    if (s.includes("FROM credit_transactions")) return this.q([{ received: 0 }]);
    if (s.includes("FROM supplier_transactions")) return this.q([{ paid: 0 }]);
    if (s.includes("FROM expenses WHERE")) return this.q([{ total: 0 }]);
    if (s.includes("kind = 'bank_deposit'")) return this.q([{ deposits: 0 }]);
    if (s.includes("FROM retail_cash_movements")) return this.q([{ total: 0, drops_paisa: 0 }]);
    if (s.includes("SELECT float_paisa FROM retail_cash_counts")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.counts.filter(
        (c) =>
          c.business_date === date &&
          c.counter_no === counterNo &&
          (c.branch_id ?? null) === (branchId ?? null),
      );
      return this.q(rows.length ? [{ float_paisa: rows[rows.length - 1].float_paisa }] : []);
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 120)}`);
  }
}

test("forgotten shift: no closing record means the next opening suggests nothing (the Rs 0 bug)", async () => {
  const db = new FakeDb();
  const session = await fetchCashSession(db.asClient(), D_NEW, 2, MAIN);
  assert.equal(session.state, "not_open");
  // No counted row after the already-closed 12-23 close IS in
  // range... the latest counted row before 12-25 is the 12-23
  // close (next float 410000) — but the STALE 12-24 session sits
  // between: pin the real-world case by removing the old close.
  db.counts = db.counts.filter((c) => c.id !== "count-old-closed");
  const fresh = await fetchCashSession(db.asClient(), D_NEW, 2, MAIN);
  assert.equal(fresh.suggested_float_paisa, null);
});

test("rollover closes the forgotten shift at its expected drawer and the next opening carries Rs 7,370", async () => {
  const db = new FakeDb();
  db.counts = db.counts.filter((c) => c.id !== "count-old-closed");
  const client = db.asClient();
  const closed = await rolloverStaleCashSessions(client, "tenant-1", "user-1", {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.equal(closed.length, 1);
  assert.equal(closed[0].business_date, D_STALE);
  assert.equal(closed[0].expected_paisa, 737000);
  assert.equal(closed[0].next_float_paisa, 737000);
  const stale = db.counts.find((c) => c.id === "count-stale")!;
  assert.equal(stale.counted_cash_paisa, 737000);
  assert.equal(stale.expected_cash_paisa, 737000);
  assert.equal(stale.variance_paisa, 0);
  assert.equal(stale.deposit_paisa, 0);
  assert.equal(stale.next_float_paisa, 737000);
  assert.match(String(stale.note), /Auto-closed at shift end/);
  // The next morning now suggests the closing's kept cash.
  const session = await fetchCashSession(client, D_NEW, 2, MAIN);
  assert.equal(session.suggested_float_paisa, 737000);
  // Idempotent: nothing left to roll over.
  const again = await rolloverStaleCashSessions(client, "tenant-1", "user-1", {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.equal(again.length, 0);
});

test("rollover never touches other counters, carried-float rows or closed rows", async () => {
  const db = new FakeDb();
  db.counts.push({
    // A carried-float row waiting to be opened (never a session).
    id: "count-carried",
    tenant_id: "tenant-1",
    branch_id: MAIN,
    counter_no: 2,
    business_date: D_STALE,
    float_paisa: 99900,
    counted_cash_paisa: null,
    expected_cash_paisa: null,
    variance_paisa: null,
    deposit_paisa: 0,
    next_float_paisa: null,
    opened_by: null,
    opened_at: null,
    closed_at: null,
    note: "Opening float carried from Shift Close",
    created_at: "2026-12-24T20:00:00Z",
  });
  const closed = await rolloverStaleCashSessions(db.asClient(), "tenant-1", "user-1", {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.deepEqual(closed.map((c) => c.count_id), ["count-stale"]);
  const other = db.counts.find((c) => c.id === "count-other-counter")!;
  assert.equal(other.counted_cash_paisa, null);
  const carried = db.counts.find((c) => c.id === "count-carried")!;
  assert.equal(carried.counted_cash_paisa, null);
  const old = db.counts.find((c) => c.id === "count-old-closed")!;
  assert.equal(old.counted_cash_paisa, 410000);
});

