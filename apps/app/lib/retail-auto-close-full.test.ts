// Auto Close full (owner Dec 31, 2026 — migration 267):
//   1. Default ON: no settings row / no value = ON; only the
//      owner's own explicit OFF in Settings stops the sweep.
//   2. A pending DAY auto-closes too (not only forgotten
//      shifts), at its own expected figure, tagged Auto closed,
//      and never comes back on the pending list.
//   3. Explicit OFF: nothing auto-closes.
// These tests drive the REAL store functions against a fake
// PoolClient (same harness shape as
// retail-shift-closing-first.test.ts) with the owner's figures:
// Counter 2, float Rs 5,000 + cash sale Rs 2,370 = expected
// Rs 7,370 (737000 paisa).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import {
  autoCloseForgottenShifts,
  fetchCashSession,
  forceSettleCashBucket,
} from "./retail-cash-counts-store.ts";
import {
  fetchShiftAutoCloseEnabled,
  resolveAutoCloseEnabled,
} from "./retail-shift-settings-store.ts";
import { autoClosePendingDays } from "./retail-pending-day-close-db.ts";
import {
  pendingDayAutoCloseBuckets,
  pendingDayCloses,
  pendingDaySettle,
  type PendingDayFigures,
} from "./retail-pending-day-close.ts";
import type { ShiftSettings } from "./retail-shift-time.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const D_STALE = "2026-12-24";
const D_NEW = "2026-12-25";
const SHIFT: ShiftSettings = {
  shift_start_time: "07:00",
  shift_end_time: "03:00",
};

type Row = Record<string, unknown>;

function karachiDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

test("resolveAutoCloseEnabled: only an explicit false is OFF", () => {
  assert.equal(resolveAutoCloseEnabled(undefined), true);
  assert.equal(resolveAutoCloseEnabled(null), true);
  assert.equal(resolveAutoCloseEnabled(true), true);
  assert.equal(resolveAutoCloseEnabled(false), false);
  // A non-boolean stored value is not a choice the owner made.
  assert.equal(resolveAutoCloseEnabled("false"), true);
  assert.equal(resolveAutoCloseEnabled(0), true);
});

test("fetchShiftAutoCloseEnabled: no settings row reads ON, explicit OFF reads OFF", async () => {
  const clientWith = (rows: Row[]) =>
    ({
      query: async (text: string) => {
        if (String(text).includes("retail_shift_auto_close_enabled")) {
          return { rows, rowCount: rows.length };
        }
        throw new Error("unexpected query");
      },
    }) as unknown as PoolClient;
  assert.equal(await fetchShiftAutoCloseEnabled(clientWith([])), true);
  assert.equal(
    await fetchShiftAutoCloseEnabled(
      clientWith([{ retail_shift_auto_close_enabled: null }]),
    ),
    true,
  );
  assert.equal(
    await fetchShiftAutoCloseEnabled(
      clientWith([{ retail_shift_auto_close_enabled: true }]),
    ),
    true,
  );
  assert.equal(
    await fetchShiftAutoCloseEnabled(
      clientWith([{ retail_shift_auto_close_enabled: false }]),
    ),
    false,
  );
  // A pre-267 database (column missing -> query throws) is ON.
  const broken = {
    query: async () => {
      throw new Error("column does not exist");
    },
  } as unknown as PoolClient;
  assert.equal(await fetchShiftAutoCloseEnabled(broken), true);
});

class FakeDb {
  // null = no tenant_settings row at all (the owner never chose).
  autoCloseSetting: boolean | null = null;
  counts: Row[] = [
    {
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
      auto_closed: false,
      note: null,
      created_at: "2026-12-24T02:00:00Z",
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
    if (s.includes("retail_shift_auto_close_enabled")) {
      return this.q(
        this.autoCloseSetting === null
          ? []
          : [{ retail_shift_auto_close_enabled: this.autoCloseSetting }],
      );
    }
    if (s.includes("FROM tenant_settings")) return this.q([]);
    // autoCloseForgottenShifts: still-open rows of past days.
    if (s.includes("counter_no FROM retail_cash_counts")) {
      const [today] = p as [string];
      const rows = this.counts
        .filter(
          (c) =>
            String(c.business_date) < today &&
            c.opened_at !== null &&
            c.counted_cash_paisa === null,
        )
        .sort((a, b) =>
          String(a.business_date).localeCompare(String(b.business_date)),
        )
        .map((c) => ({
          id: c.id,
          business_date: c.business_date,
          branch_id: c.branch_id,
          counter_no: c.counter_no,
        }));
      return this.q(rows);
    }
    // autoCloseForgottenShifts: the settle update.
    if (s.includes("UPDATE retail_cash_counts") && s.includes("auto_closed = true")) {
      const [id, counted, expected, variance, userId, note] = p as [
        string, number, number, number, string, string,
      ];
      const row = this.counts.find((c) => c.id === id);
      assert.ok(row, "auto-close target exists");
      if (row!.counted_cash_paisa !== null) return this.q([]);
      row!.counted_cash_paisa = counted;
      row!.expected_cash_paisa = expected;
      row!.variance_paisa = variance;
      row!.counted_by = userId;
      row!.next_float_paisa = counted;
      row!.closed_at = "2026-12-25T03:00:00Z";
      row!.auto_closed = true;
      if (row!.note === null) row!.note = note;
      return this.q([{ id: row!.id }]);
    }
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
      return this.q([]);
    }
    // fetchCashSession: the day's row (with opener name).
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
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 140)}`);
  }
}

test("(a) setting row na ho to bhooli shift auto close hoti hai — counted = expected, Auto tag, agli opening usi counted se", async () => {
  const db = new FakeDb(); // autoCloseSetting = null: no row at all
  const closed = await autoCloseForgottenShifts(db.asClient(), "tenant-1", {
    today: D_NEW,
    actorUserId: "user-1",
  });
  assert.equal(closed.length, 1);
  assert.equal(closed[0].business_date, D_STALE);
  assert.equal(closed[0].expected_paisa, 737000);
  assert.equal(closed[0].counted_paisa, 737000);
  const row = db.counts.find((c) => c.id === "count-stale")!;
  assert.equal(row.counted_cash_paisa, 737000);
  assert.equal(row.expected_cash_paisa, 737000);
  assert.equal(row.variance_paisa, 0);
  assert.equal(row.auto_closed, true);
  assert.equal(row.next_float_paisa, 737000);
  // The next session's suggested opening is the auto close's
  // counted figure — the same carry a manual close gives.
  const next = await fetchCashSession(db.asClient(), D_NEW, 2, MAIN);
  assert.equal(next.suggested_float_paisa, 737000);
});

test("(d) explicit OFF par kuch auto close nahi hota — shift bhi nahi, din bhi nahi", async () => {
  const db = new FakeDb();
  db.autoCloseSetting = false;
  const closed = await autoCloseForgottenShifts(db.asClient(), "tenant-1", {
    today: D_NEW,
    actorUserId: "user-1",
  });
  assert.deepEqual(closed, []);
  const row = db.counts.find((c) => c.id === "count-stale")!;
  assert.equal(row.counted_cash_paisa, null);
  assert.equal(row.auto_closed, false);

  // The full sweep also stops at the same gate: a client that
  // answers ONLY the settings query (OFF) and throws on
  // anything else proves no other query ever runs.
  const offOnly = {
    query: async (text: string) => {
      if (String(text).includes("retail_shift_auto_close_enabled")) {
        return {
          rows: [{ retail_shift_auto_close_enabled: false }],
          rowCount: 1,
        };
      }
      throw new Error("the sweep must not run when OFF");
    },
  } as unknown as PoolClient;
  const outcome = await autoClosePendingDays(offOnly, {
    tenantId: "tenant-1",
    userId: "user-1",
    shift: SHIFT,
    today: D_NEW,
  });
  assert.deepEqual(outcome.shifts, []);
  assert.deepEqual(outcome.days, []);
  assert.equal(outcome.buckets, 0);
});

// --- Pending DAY auto close -------------------------------------

class DayFakeDb {
  counts: Row[] = [];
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
    // forceSettleCashBucket: the bucket's latest row.
    if (
      s.includes("SELECT * FROM retail_cash_counts") &&
      s.includes("branch_id IS NOT DISTINCT FROM $3")
    ) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            c.counter_no === counterNo &&
            (c.branch_id ?? null) === (branchId ?? null),
        )
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return this.q(rows.slice(0, 1).map((r) => ({ ...r })));
    }
    // forceSettleCashBucket: fresh counted row for the bucket.
    if (s.includes("INSERT INTO retail_cash_counts")) {
      const [
        tenantId, branchId, counterNo, date, floatPaisa, counted,
        expected, variance, userId, note, , autoClosed, dayAutoClosed,
        openedBy,
      ] = p as [
        string, string | null, number, string, number, number,
        number, number, string, string, string, boolean, boolean,
        string | null,
      ];
      const row: Row = {
        id: `count-day-${this.counts.length}`,
        tenant_id: tenantId,
        branch_id: branchId,
        counter_no: counterNo,
        business_date: date,
        float_paisa: floatPaisa,
        counted_cash_paisa: counted,
        expected_cash_paisa: expected,
        variance_paisa: variance,
        counted_by: userId,
        opened_by: openedBy,
        closed_at: "2026-12-25T03:00:00Z",
        deposit_paisa: 0,
        next_float_paisa: counted,
        auto_closed: autoClosed,
        day_auto_closed: dayAutoClosed,
        note,
        created_at: "2026-12-25T03:00:00Z",
      };
      this.counts.push(row);
      return this.q([{ ...row }]);
    }
    throw new Error(`DayFakeDb: unexpected query: ${s.slice(0, 140)}`);
  }
}

test("(b) pending day auto close hota hai — saari shifts band, din pending — aur dobara pending list mein nahi aata", async () => {
  // The day's only shift was closed MANUALLY (counted row
  // exists for Counter 2), but Counter 1 sold that day without
  // ever opening a session — no counted row for its bucket, so
  // the DAY is still pending under pendingDaySettle.
  const selling = [{ branch_id: MAIN, counter_no: 1 }, { branch_id: MAIN, counter_no: 2 }];
  const countedBefore = [{ branch_id: MAIN, counter_no: 2 }];
  const before = pendingDaySettle({
    selling,
    counted: countedBefore,
    openSessions: [],
  });
  assert.equal(before.closed, false);
  assert.deepEqual(before.unsettled, [{ branch_id: MAIN, counter_no: 1 }]);

  const day: PendingDayFigures = {
    date: D_STALE,
    bills: 3,
    total_sale_paisa: 400000,
    cash_sale_paisa: 400000,
    expenses_paisa: 0,
    float_paisa: 100000,
    cash_expected_paisa: 500000,
    clear_buckets: [
      {
        counter_no: 1,
        branch_id: MAIN,
        count_id: null,
        expected_paisa: 500000,
        float_paisa: 100000,
      },
    ],
  };
  const plan = pendingDayAutoCloseBuckets(day, null);
  assert.equal(plan.noFallback, false);
  assert.equal(plan.buckets.length, 1);
  assert.equal(plan.buckets[0].expected_paisa, 500000);

  // The sweep writes exactly that bucket, tagged as a day
  // auto close, at its own expected figure.
  const db = new DayFakeDb();
  for (const bucket of plan.buckets) {
    await forceSettleCashBucket(db.asClient(), "tenant-1", "user-1", {
      businessDate: day.date,
      counterNo: bucket.counter_no,
      branchId: bucket.branch_id,
      expectedPaisa: bucket.expected_paisa,
      floatPaisa: bucket.float_paisa,
      note: "Auto closed — pending day.",
      countId: bucket.count_id,
      autoClosed: true,
      dayAutoClosed: true,
    });
  }
  assert.equal(db.counts.length, 1);
  const written = db.counts[0];
  assert.equal(written.counted_cash_paisa, 500000);
  assert.equal(written.expected_cash_paisa, 500000);
  assert.equal(written.variance_paisa, 0);
  assert.equal(written.auto_closed, true);
  assert.equal(written.day_auto_closed, true);
  assert.equal(written.next_float_paisa, 500000);

  // Now the day is closed under the same coverage rule the
  // pending list uses, and the list itself drops it.
  const after = pendingDaySettle({
    selling,
    counted: [
      ...countedBefore,
      { branch_id: MAIN, counter_no: 1 },
    ],
    openSessions: [],
  });
  assert.equal(after.closed, true);
  const list = pendingDayCloses({
    today: D_NEW,
    activity: [day],
    closedDates: [D_STALE],
  });
  assert.deepEqual(list, []);
});

test("migration 267 + sweep wiring pins — default true, day tag, triggers", () => {
  const mig = readFileSync(
    new URL("../../../infra/db/init/267_retail_auto_close_default_on.sql", import.meta.url),
    "utf8",
  );
  assert.match(mig, /ALTER COLUMN retail_shift_auto_close_enabled SET DEFAULT true/);
  assert.match(mig, /SET retail_shift_auto_close_enabled = true/);
  assert.match(mig, /day_auto_closed/);
  const pendingDb = readFileSync(
    new URL("./retail-pending-day-close-db.ts", import.meta.url),
    "utf8",
  );
  assert.match(pendingDb, /export async function autoClosePendingDays/);
  assert.match(pendingDb, /dayAutoClosed: true/);
  for (const rel of [
    "../app/api/retail/day-close/pending/route.ts",
    "../app/api/retail/day-close/session/route.ts",
    "../app/api/retail/dashboard/route.ts",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(src, /autoClosePendingDays\(client, \{/);
  }
  const settingsUi = readFileSync(
    new URL("../app/retail/settings/RetailSettingsApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(settingsUi, /useState\(true\)/);
  assert.match(settingsUi, /shift_auto_close_enabled !== false/);
});
