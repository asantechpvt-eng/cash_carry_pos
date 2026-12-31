// Stuck previous shift — root cause + owner's one-click clear
// (owner Dec 27, 2026, photo of the Session — Owner popup).
//
// The photo: "Close the previous shift first — Owner's shift of
// Sat, 19 Dec 2026 is still open", Opening float Rs 6,160, "Cash
// you should have" Rs 0 — and writing the counted cash and saving
// did NOT close it; the popup came back and the till stayed
// blocked. The owner wants (1) the pakka root cause, fixed so it
// cannot happen again, and (2) an option in HIS hands to clear
// such a stuck shift himself, in one click, with nothing in the
// way.
//
// Root cause (code-pinned here): pending was a ROW fact, but a
// close is a BUCKET save. fetchPendingPreviousCloses listed every
// opened-but-uncounted ROW, while submitCashCount updated the
// bucket's LATEST row (branch-exact lookup). Duplicate rows in a
// bucket (an offline-era duplicate, a branch-less legacy row
// beside a branch-stamped counted row) therefore looped forever:
// the save landed on the counted row, the stale row stayed
// uncounted, and the closing screen reappeared every day. The
// previous-shift step also never named WHICH row it was closing.
//
// Fixes pinned by these tests:
//   1. Pending is bucket-aware: a date+counter bucket that has
//      ANY counted row is closed — an uncounted duplicate beside
//      it is not a pending close and never blocks the till.
//   2. forceClearStuckShift (the owner's one-click clear) settles
//      the EXACT row on screen — plus branch-compatible duplicate
//      opened rows of the same bucket — at that day's own drawer
//      figure ("cash you should have"), variance 0, kept cash as
//      the next float, no journal hit; a negative expected day
//      settles at counted Rs 0 like the Dec 26 bulk clear-all.
//   3. An already-counted row answers success with
//      already_closed (owner Dec 31, 2026: close is idempotent,
//      "already closed" never blocks the work) and is never
//      rewritten; an unknown id 404s.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchPendingPreviousCloses,
  forceClearStuckShift,
} from "./retail-cash-counts-store.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const OTHER_BRANCH = "22222222-2222-4222-8222-222222222222";
const D_STUCK = "2026-12-19"; // the photo's Sat, 19 Dec 2026
const D_TODAY = "2026-12-27";

type Row = Record<string, unknown>;

function karachiDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function stuckRow(over: Partial<Row> = {}): Row {
  return {
    id: "count-stuck",
    tenant_id: "tenant-1",
    branch_id: MAIN,
    counter_no: 98,
    business_date: D_STUCK,
    float_paisa: 616000, // the photo's Opening float Rs 6,160
    counted_cash_paisa: null,
    expected_cash_paisa: null,
    variance_paisa: null,
    deposit_paisa: 0,
    deposit_bank_id: null,
    next_float_paisa: null,
    opened_by: "user-owner",
    opened_at: "2026-12-19T03:00:00Z",
    closed_at: null,
    note: null,
    created_at: "2026-12-19T03:00:00Z",
    ...over,
  };
}

class FakeDb {
  counts: Row[] = [];
  sales: Row[] = [];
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
    // fetchSessionBoundary (Dec 30; query reshaped with the
    // branch-pick fix): the counter's open rows for the day
    // (opened_at + branch_id) — the store picks its branch's
    // row itself.
    if (s.includes("SELECT opened_at, branch_id FROM retail_cash_counts")) {
      const [date, counterNo, origin] = p as [string, number, string];
      const rows = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            c.counter_no === counterNo &&
            ((c.origin as string | undefined) ?? "live") === origin &&
            c.counted_cash_paisa === null &&
            c.opened_at !== null,
        )
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map((c) => ({ opened_at: c.opened_at, branch_id: c.branch_id ?? null }));
      return this.q(rows);
    }
    if (s.includes("SELECT 1 FROM retail_cash_counts") && s.includes("created_at < $5")) {
      const [date, counterNo, branchId, origin, openedAt] = p as [string, number, string | null, string, string];
      const rows = this.counts.filter(
        (c) =>
          c.business_date === date &&
          c.counter_no === counterNo &&
          (c.branch_id ?? null) === (branchId ?? null) &&
          ((c.origin as string | undefined) ?? "live") === origin &&
          c.counted_cash_paisa !== null &&
          String(c.created_at) < String(openedAt),
      );
      return this.q(rows.length ? [{ "?column?": 1 }] : []);
    }

    // forceClearStuckShift: load the exact target row.
    if (s.includes("WHERE id = $1 AND opened_at IS NOT NULL")) {
      const rows = this.counts.filter(
        (c) => c.id === p[0] && c.opened_at !== null,
      );
      return this.q(rows.map((r) => ({ ...r })));
    }
    // forceClearStuckShift: settle one row at its own figure.
    if (s.includes("next_float_paisa = $2, closed_at = now()")) {
      const [id, counted, expected, variance, userId, note] = p as [
        string, number, number, number, string, string,
      ];
      const row = this.counts.find((c) => c.id === id);
      assert.ok(row, "settle target exists");
      if (row!.counted_cash_paisa !== null) return this.q([]);
      row!.counted_cash_paisa = counted;
      row!.expected_cash_paisa = expected;
      row!.variance_paisa = variance;
      row!.counted_by = userId;
      row!.deposit_paisa = 0;
      row!.deposit_bank_id = null;
      row!.next_float_paisa = counted;
      row!.closed_at = "2026-12-27T03:00:00Z";
      if (row!.note === null) row!.note = note;
      return this.q([{ ...row! }]);
    }
    // forceClearStuckShift: duplicate opened rows of the bucket
    // (checked BEFORE the pending handler — both queries carry
    // the same counted/opened fragments).
    if (s.includes("branch_id IS NOT DISTINCT FROM $4 OR branch_id IS NULL")) {
      const [date, counterNo, , branchId] = p as [string, number, string, string | null];
      const rows = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            c.counter_no === counterNo &&
            c.opened_at !== null &&
            c.counted_cash_paisa === null &&
            ((c.branch_id ?? null) === (branchId ?? null) || c.branch_id === null),
        )
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      return this.q(rows.map((r) => ({ id: r.id, branch_id: r.branch_id })));
    }
    // fetchPendingPreviousCloses: bucket-aware — a bucket with a
    // counted sibling is closed, duplicate or not.
    if (s.includes("s.opened_at IS NOT NULL AND s.counted_cash_paisa IS NULL")) {
      const [date, counterNo] = p as [string, number];
      const rows = this.counts
        .filter(
          (c) =>
            String(c.business_date) < date &&
            c.counter_no === counterNo &&
            c.opened_at !== null &&
            c.counted_cash_paisa === null,
        )
        .filter(
          (stale) =>
            !this.counts.some(
              (c) =>
                c.business_date === stale.business_date &&
                c.counter_no === stale.counter_no &&
                c.counted_cash_paisa !== null &&
                ((c.branch_id ?? null) === (stale.branch_id ?? null) ||
                  c.branch_id === null ||
                  stale.branch_id === null),
            ),
        )
        .sort((a, b) => String(a.business_date).localeCompare(String(b.business_date)));
      return this.q(
        rows.map((r) => ({
          id: r.id,
          business_date: r.business_date,
          branch_id: r.branch_id,
          float_paisa: r.float_paisa,
        })),
      );
    }
    // Drawer-expected sales query (embeds the returns subquery).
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
          cashier_user_id: "user-owner",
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
    // Drawer attribution pieces (no expenses / supplier / credit
    // activity in these scenarios).
    if (s.includes("FROM expenses e")) return this.q([]);
    if (s.includes("FROM supplier_transactions t")) return this.q([]);
    if (s.includes("FROM credit_transactions t")) return this.q([]);
    if (s.includes("opened_by IS NOT NULL")) return this.q([]);
    if (s.includes("SELECT DISTINCT cashier_user_id")) return this.q([]);
    if (s.includes("FROM retail_sale_returns")) return this.q([]);
    if (s.includes("FROM credit_transactions")) return this.q([{ received: 0 }]);
    if (s.includes("FROM supplier_transactions")) return this.q([{ paid: 0 }]);
    if (s.includes("FROM expenses WHERE")) return this.q([{ total: 0 }]);
    // Cash movements: receiving / owner out / safe drops /
    // deposits, summed per kind for that counter + shift date.
    if (s.includes("FROM retail_cash_movements")) {
      const [date, counterNo] = p as [string, number];
      const kind = s.includes("kind = 'receiving'")
        ? "receiving"
        : s.includes("kind = 'owner_cash_out'")
          ? "owner_cash_out"
          : s.includes("kind = 'safe_drop'")
            ? "safe_drop"
            : "bank_deposit";
      const total = this.movements
        .filter(
          (m) =>
            m.kind === kind &&
            m.counter_no === counterNo &&
            karachiDate(m.created_at as string) === date,
        )
        .reduce((sum, m) => sum + (m.amount_paisa as number), 0);
      return this.q([{ total, drops_paisa: total, deposits: total }]);
    }
    // Drawer float lookup.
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

test("owner's one-click clear settles the photo's stuck shift at its own figure — variance 0, kept cash carries", async () => {
  const db = new FakeDb();
  db.counts = [stuckRow()];
  const res = await forceClearStuckShift(db.asClient(), "tenant-1", "user-owner", "count-stuck");
  assert.ok("count" in res, "clear succeeds");
  if ("count" in res) {
    assert.equal(res.count.counted_cash_paisa, 616000);
    assert.equal(res.count.expected_cash_paisa, 616000);
    assert.equal(res.count.variance_paisa, 0);
    assert.equal(res.count.next_float_paisa, 616000);
    assert.deepEqual(res.cleared_count_ids, ["count-stuck"]);
  }
  const row = db.counts[0];
  assert.equal(row.counted_cash_paisa, 616000);
  assert.ok(row.closed_at !== null);
  assert.match(String(row.note), /Stuck shift cleared by the owner/);
  // And the day no longer shows as a pending previous close.
  const pending = await fetchPendingPreviousCloses(db.asClient(), {
    businessDate: D_TODAY,
    counterNo: 98,
    branchId: MAIN,
  });
  assert.equal(pending.length, 0);
});

test("root cause pinned: an uncounted duplicate beside a counted row is NOT a pending close any more", async () => {
  const db = new FakeDb();
  db.counts = [
    stuckRow(),
    // The same bucket's real closing, saved later the same day —
    // every normal save landed HERE (latest row), which is why
    // the stale row above stayed open forever before the fix.
    stuckRow({
      id: "count-counted",
      counted_cash_paisa: 616000,
      expected_cash_paisa: 616000,
      variance_paisa: 0,
      next_float_paisa: 616000,
      closed_at: "2026-12-19T20:00:00Z",
      created_at: "2026-12-19T20:00:00Z",
    }),
  ];
  const pending = await fetchPendingPreviousCloses(db.asClient(), {
    businessDate: D_TODAY,
    counterNo: 98,
    branchId: MAIN,
  });
  assert.equal(pending.length, 0);
});

test("one-click clear sweeps branch-less duplicates of the bucket — but never another branch's session", async () => {
  const db = new FakeDb();
  db.counts = [
    stuckRow(),
    stuckRow({ id: "count-dup-null", branch_id: null, created_at: "2026-12-19T03:05:00Z" }),
    stuckRow({ id: "count-other-branch", branch_id: OTHER_BRANCH, created_at: "2026-12-19T03:10:00Z" }),
  ];
  const res = await forceClearStuckShift(db.asClient(), "tenant-1", "user-owner", "count-stuck");
  assert.ok("count" in res);
  if ("count" in res) {
    assert.deepEqual(
      [...res.cleared_count_ids].sort(),
      ["count-dup-null", "count-stuck"],
    );
  }
  const other = db.counts.find((c) => c.id === "count-other-branch")!;
  assert.equal(other.counted_cash_paisa, null);
});

test("negative-expected stuck day settles at counted Rs 0 — the row closes, variance recorded, nothing blocks", async () => {
  const db = new FakeDb();
  db.counts = [stuckRow()];
  db.movements = [
    {
      kind: "owner_cash_out",
      counter_no: 98,
      amount_paisa: 700000, // Rs 7,000 out against a Rs 6,160 float
      created_at: "2026-12-19T10:00:00Z",
    },
  ];
  const res = await forceClearStuckShift(db.asClient(), "tenant-1", "user-owner", "count-stuck");
  assert.ok("count" in res);
  if ("count" in res) {
    assert.equal(res.count.expected_cash_paisa, -84000);
    assert.equal(res.count.counted_cash_paisa, 0);
    assert.equal(res.count.variance_paisa, 84000);
    assert.equal(res.count.next_float_paisa, 0);
  }
});

test("the clear never rewrites a real closing — a counted row answers already-closed (no error), unknown id 404s", async () => {
  const db = new FakeDb();
  db.counts = [
    stuckRow({
      id: "count-closed",
      counted_cash_paisa: 616000,
      expected_cash_paisa: 616000,
      variance_paisa: 0,
      closed_at: "2026-12-19T20:00:00Z",
    }),
  ];
  const closed = await forceClearStuckShift(db.asClient(), "tenant-1", "user-owner", "count-closed");
  assert.ok(!("error" in closed), "already closed is a finished state, not an error");
  if (!("error" in closed)) {
    assert.equal(closed.already_closed, true);
    assert.deepEqual(closed.cleared_count_ids, []);
  }
  const missing = await forceClearStuckShift(db.asClient(), "tenant-1", "user-owner", "count-nope");
  assert.ok("error" in missing && missing.status === 404);
  assert.equal(db.counts[0].counted_cash_paisa, 616000);
});
