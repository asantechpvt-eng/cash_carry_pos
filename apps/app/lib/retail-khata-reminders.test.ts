// Tests for lib/retail-khata-reminders.ts (owner Dec 8, 2026:
// Udhaar reminders — due date = oldest unpaid FIFO lot + due days).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  buildKhataReminderRows,
  DEFAULT_KHATA_DUE_DAYS,
  filterReminderRows,
  oldestUnpaidLotDate,
  parseDueDays,
  reminderStatusFor,
} from "./retail-khata-reminders.ts";

const sale = (amount: number, at: string) => ({
  kind: amount > 0 ? "credit_sale" : "payment",
  amount_paisa: amount,
  created_at: at,
});

test("addDays: calendar addition across month and year boundaries", () => {
  assert.equal(addDays("2026-12-01", 30), "2026-12-31");
  assert.equal(addDays("2026-12-20", 30), "2027-01-19");
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2026-12-08", 0), "2026-12-08");
});

test("oldestUnpaidLotDate: oldest surviving lot wins; payments settle oldest first", () => {
  // Two sales, first one fully paid, second partly paid.
  const entries = [
    sale(100000, "2026-11-01T10:00:00+05:00"),
    sale(50000, "2026-11-20T10:00:00+05:00"),
    sale(-100000, "2026-11-25T10:00:00+05:00"),
  ];
  assert.equal(oldestUnpaidLotDate(entries), "2026-11-20");
});

test("oldestUnpaidLotDate: null when everything is settled or overpaid", () => {
  assert.equal(
    oldestUnpaidLotDate([
      sale(100000, "2026-11-01T10:00:00+05:00"),
      sale(-100000, "2026-11-02T10:00:00+05:00"),
    ]),
    null,
  );
  assert.equal(
    oldestUnpaidLotDate([sale(100000, "2026-11-01T10:00:00+05:00"), sale(-150000, "2026-11-02T10:00:00+05:00")]),
    null,
  );
  assert.equal(oldestUnpaidLotDate([]), null);
});

test("oldestUnpaidLotDate: opening balances count as lots from their own date", () => {
  assert.equal(
    oldestUnpaidLotDate([
      { kind: "opening", amount_paisa: 250000, created_at: "2026-10-05T12:00:00+05:00" },
      sale(-50000, "2026-10-06T12:00:00+05:00"),
    ]),
    "2026-10-05",
  );
});

test("reminderStatusFor: overdue / today / soon / upcoming boundaries", () => {
  assert.equal(reminderStatusFor(-1), "overdue");
  assert.equal(reminderStatusFor(-90), "overdue");
  assert.equal(reminderStatusFor(0), "due_today");
  assert.equal(reminderStatusFor(1), "due_soon");
  assert.equal(reminderStatusFor(7), "due_soon");
  assert.equal(reminderStatusFor(8), "upcoming");
});

test("buildKhataReminderRows: due date = oldest lot + due days; overdue sorts first", () => {
  const rows = buildKhataReminderRows({
    today: "2026-12-08",
    dueDays: DEFAULT_KHATA_DUE_DAYS,
    customers: [
      {
        id: "c-upcoming",
        name: "New Buyer",
        phone: "03001110001",
        outstanding_paisa: 500000,
        oldest_unpaid_at: "2026-12-05",
        last_reminded_at: null,
      },
      {
        id: "c-overdue",
        name: "Old Buyer",
        phone: "03001110002",
        outstanding_paisa: 1254000,
        oldest_unpaid_at: "2026-10-20",
        last_reminded_at: "2026-12-01T09:00:00+05:00",
      },
      {
        id: "c-settled",
        name: "Settled Buyer",
        phone: "03001110003",
        outstanding_paisa: 0,
        oldest_unpaid_at: null,
        last_reminded_at: null,
      },
    ],
  });
  // Settled customer never appears.
  assert.equal(rows.length, 2);
  // Overdue first: 2026-10-20 + 30 = 2026-11-19, 19 days overdue.
  assert.equal(rows[0].customer_id, "c-overdue");
  assert.equal(rows[0].due_date, "2026-11-19");
  assert.equal(rows[0].days_until_due, -19);
  assert.equal(rows[0].status, "overdue");
  assert.equal(rows[0].overdue, true);
  assert.equal(rows[0].last_reminded_at, "2026-12-01T09:00:00+05:00");
  // Upcoming: 2026-12-05 + 30 = 2027-01-04, 27 days out.
  assert.equal(rows[1].customer_id, "c-upcoming");
  assert.equal(rows[1].due_date, "2027-01-04");
  assert.equal(rows[1].days_until_due, 27);
  assert.equal(rows[1].status, "upcoming");
});

test("buildKhataReminderRows: due today and due soon, custom due days", () => {
  const rows = buildKhataReminderRows({
    today: "2026-12-08",
    dueDays: 7,
    customers: [
      {
        id: "c-today",
        name: "Due Today",
        phone: "03001110004",
        outstanding_paisa: 10000,
        oldest_unpaid_at: "2026-12-01",
        last_reminded_at: null,
      },
      {
        id: "c-soon",
        name: "Due Soon",
        phone: "03001110005",
        outstanding_paisa: 20000,
        oldest_unpaid_at: "2026-12-05",
        last_reminded_at: null,
      },
    ],
  });
  assert.equal(rows[0].status, "due_today");
  assert.equal(rows[0].days_until_due, 0);
  assert.equal(rows[1].status, "due_soon");
  assert.equal(rows[1].days_until_due, 4);
});

test("filterReminderRows: status + name/phone search", () => {
  const rows = buildKhataReminderRows({
    today: "2026-12-08",
    dueDays: 30,
    customers: [
      {
        id: "c1",
        name: "Bilal Super Store",
        phone: "03001110001",
        outstanding_paisa: 863000,
        oldest_unpaid_at: "2026-10-01",
        last_reminded_at: null,
      },
      {
        id: "c2",
        name: "Ahmed Traders",
        phone: "03002220002",
        outstanding_paisa: 50000,
        oldest_unpaid_at: "2026-12-05",
        last_reminded_at: null,
      },
    ],
  });
  assert.equal(filterReminderRows(rows, "overdue", "").length, 1);
  assert.equal(filterReminderRows(rows, "all", "bilal").length, 1);
  assert.equal(filterReminderRows(rows, "all", "0300222").length, 1);
  assert.equal(filterReminderRows(rows, "overdue", "ahmed").length, 0);
  assert.equal(filterReminderRows(rows, "all", "").length, 2);
});

test("parseDueDays: integer 1–365 only", () => {
  assert.equal(parseDueDays({ dueDays: 30 }), 30);
  assert.equal(parseDueDays({ due_days: 1 }), 1);
  assert.equal(parseDueDays({ dueDays: 365 }), 365);
  assert.equal(parseDueDays({ dueDays: 0 }), null);
  assert.equal(parseDueDays({ dueDays: 366 }), null);
  assert.equal(parseDueDays({ dueDays: -5 }), null);
  assert.equal(parseDueDays({ dueDays: 7.5 }), null);
  assert.equal(parseDueDays({ dueDays: "30" }), null);
  assert.equal(parseDueDays({}), null);
});
