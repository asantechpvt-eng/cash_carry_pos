// Previous shift closing first (owner Dec 25, 2026, WhatsApp
// video + same-day correction).
//
// Counter 2's night shift was opened with Rs 5,000 float and made
// Rs 2,370 net sales — Expected Drawer Rs 7,370 — but Shift Close
// was never pressed and the shift time (07:00-03:00) ran out. The
// next morning the new session opened at Rs 0: the old session had
// NO closing record, and the suggested float only reads rows WITH
// a count, so the Rs 7,370 sat stranded on the forgotten day.
//
// The owner's flow (correction — an earlier auto-close at the
// expected figure was built and REJECTED by the owner): NO
// auto-close, ever, and the system never fills in the counted
// figure. When the next shift is started, the previous shift's
// closing screen comes first: the cashier sees that day's
// figures, counts the cash, writes the counted amount himself,
// the closing saves, and only then can the new shift open — its
// opening float carried from that closing.
//
// (Owner Dec 31, 2026 — easy-method order, superseding the
// close-first block above) The new session NEVER waits for that
// closing any more: it opens right away, the forgotten shift
// stays pending on its own and closes whenever someone does it,
// and the counted figure is still always written by hand on a
// manual close. Auto Close exists only as the owner's own
// Settings option (default OFF, migration 266).
//
// These tests drive the REAL store functions against a fake
// PoolClient (same harness as retail-cash-counts-branch.test.ts)
// and pin, in the owner's exact figures (paisa):
//   2026-12-24 Counter 2: float 500000 + cash sales 237000
//     = expected 737000 (Rs 7,370).
//   The forgotten shift is REPORTED as a pending close with its
//     figures, and its row stays uncounted (nothing auto-filled).
//   openCashSession for 2026-12-25 is refused (409) while the
//     previous shift is unclosed.
//   After the cashier closes it himself — counted Rs 7,300, NOT
//     the expected figure — the pending list is empty, the new
//     session opens, and its suggested float is the closing's
//     kept cash (730000), never Rs 0 and never the expected.
//   A carried-float row (never opened), another counter's open
//     session and an already-closed row are never pending closes.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchCashSession,
  fetchPendingPreviousCloses,
  openCashSession,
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
    // fetchPendingPreviousCloses: still-open earlier sessions of
    // this counter on ANY branch bucket (Dec 29), with float.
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
    // openCashSession: open a carried-float row in place.
    if (s.includes("UPDATE retail_cash_counts") && s.includes("opening_denominations_paisa = $4")) {
      const row = this.counts.find((c) => c.id === p[0]);
      assert.ok(row, "carried row exists");
      if (row!.counted_cash_paisa === null && row!.opened_at === null) {
        row!.float_paisa = p[1];
        row!.opened_by = p[2];
        row!.opened_at = "2026-12-25T03:00:00Z";
        row!.note = null;
      }
      return this.q([{ ...row! }]);
    }
    // openCashSession: fresh insert.
    if (s.includes("INSERT INTO retail_cash_counts")) {
      const [, branchId, counterNo, date, floatPaisa, userId] = p as [
        string, string | null, number, string, number, string,
      ];
      this.counts.push({
        id: `count-new-${this.counts.length}`,
        tenant_id: "tenant-1",
        branch_id: branchId,
        counter_no: counterNo,
        business_date: date,
        float_paisa: floatPaisa,
        counted_cash_paisa: null,
        expected_cash_paisa: null,
        variance_paisa: null,
        deposit_paisa: 0,
        next_float_paisa: null,
        opened_by: userId,
        opened_at: "2026-12-25T03:00:00Z",
        closed_at: null,
        note: null,
        created_at: "2026-12-25T03:00:00Z",
      });
      return this.q([]);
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

test("forgotten shift is reported as a pending close with its figures — and nothing is auto-filled", async () => {
  const db = new FakeDb();
  db.counts = db.counts.filter((c) => c.id !== "count-old-closed");
  const pending = await fetchPendingPreviousCloses(db.asClient(), {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].business_date, D_STALE);
  assert.equal(pending[0].float_paisa, 500000);
  // "Cash you should have" for the forgotten day: 500000 + 237000.
  assert.equal(pending[0].expected_paisa, 737000);
  // NO auto-close: the row is still uncounted, exactly as the
  // cashier left it. The counted figure is his to write.
  const stale = db.counts.find((c) => c.id === "count-stale")!;
  assert.equal(stale.counted_cash_paisa, null);
  assert.equal(stale.closed_at, null);
  assert.equal(stale.note, null);
});

test("the new shift opens even while the previous shift is unclosed — the old shift stays pending on its own (owner Dec 31, 2026)", async () => {
  // (Owner Dec 31, 2026 — easy-method order) The Dec 25
  // close-first block is superseded: work never stalls. The new
  // session opens right away; the forgotten shift stays open and
  // uncounted, still reported as a pending close, and can be
  // closed at any time later. Hisaab cannot mix — every figure
  // is bound to its own session window.
  const db = new FakeDb();
  db.counts = db.counts.filter((c) => c.id !== "count-old-closed");
  const client = db.asClient();
  const res = await openCashSession(client, "tenant-1", "user-1", {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
    floatPaisa: 0,
    denominations: null,
  });
  assert.ok("session" in res, "opening succeeds beside the pending shift");
  if ("session" in res) {
    assert.equal(res.session.state, "open");
  }
  // The old shift is untouched: still open, still uncounted.
  const stale = db.counts.find((c) => c.id === "count-stale")!;
  assert.equal(stale.counted_cash_paisa, null);
  assert.equal(stale.closed_at, null);
  // …and it is still reported as a pending close for later.
  const pending = await fetchPendingPreviousCloses(client, {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].expected_paisa, 737000);
});

test("after the cashier closes the previous shift himself, the new shift opens with that closing's kept cash", async () => {
  const db = new FakeDb();
  db.counts = db.counts.filter((c) => c.id !== "count-old-closed");
  const client = db.asClient();
  // The cashier's own closing, exactly as the Shift Close route
  // saves it: HE counted Rs 7,300 — Rs 70 short of the expected
  // Rs 7,370 — no deposit, so Rs 7,300 is kept as the next float.
  // The system filled in nothing: counted is his figure.
  const stale = db.counts.find((c) => c.id === "count-stale")!;
  stale.counted_cash_paisa = 730000;
  stale.expected_cash_paisa = 737000;
  stale.variance_paisa = -7000;
  stale.deposit_paisa = 0;
  stale.next_float_paisa = 730000;
  stale.closed_at = "2026-12-25T03:05:00Z";

  const pending = await fetchPendingPreviousCloses(client, {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.equal(pending.length, 0);

  // The new morning suggests the closing's kept cash — not Rs 0,
  // and not the expected figure either.
  const before = await fetchCashSession(client, D_NEW, 2, MAIN);
  assert.equal(before.state, "not_open");
  assert.equal(before.suggested_float_paisa, 730000);

  const opened = await openCashSession(client, "tenant-1", "user-1", {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
    floatPaisa: 730000,
    denominations: null,
  });
  assert.ok("session" in opened, "opening succeeds after the closing");
  if ("session" in opened) {
    assert.equal(opened.session.state, "open");
    assert.equal(opened.session.float_paisa, 730000);
  }
});

test("pending closes never include other counters, carried-float rows or closed rows", async () => {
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
  const pending = await fetchPendingPreviousCloses(db.asClient(), {
    businessDate: D_NEW,
    counterNo: 2,
    branchId: MAIN,
  });
  assert.deepEqual(pending.map((c) => c.count_id), ["count-stale"]);
});
