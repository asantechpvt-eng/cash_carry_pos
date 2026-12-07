// Unit tests for the Retail Customers directory shaping
// (lib/retail-customers-page.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-customers-page.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachCustomerOutstanding,
  filterCustomers,
  karachiDateOf,
  summarizeCustomerDirectory,
  type RetailCustomerProfile,
  type RetailCreditCustomer,
} from "./retail-customers-page.ts";

function profile(over: Partial<RetailCustomerProfile>): RetailCustomerProfile {
  return {
    id: "cus-1",
    name: "Ahmed Khan",
    phone: "0300 1112223",
    phone2: null,
    email: null,
    address: "Main Bazaar",
    notes: null,
    credit_limit_paisa: 5000000,
    customer_type: "regular",
    date_of_birth: null,
    ...over,
  };
}

test("attachCustomerOutstanding maps by id, defaulting to zero", () => {
  const credit: RetailCreditCustomer[] = [
    { id: "cus-1", outstanding_paisa: 125000, over_limit: false },
    { id: "cus-99", outstanding_paisa: 1, over_limit: false },
  ];
  const rows = attachCustomerOutstanding(
    [profile({}), profile({ id: "cus-2", name: "Bilal" })],
    credit,
  );
  assert.equal(rows[0].outstanding_paisa, 125000);
  assert.equal(rows[0].over_limit, false);
  assert.equal(rows[1].outstanding_paisa, 0);
  assert.equal(rows[1].over_limit, false);
  // A credit row with no profile never invents a customer.
  assert.equal(rows.length, 2);
});

test("filterCustomers matches name, phone, email and address", () => {
  const rows = attachCustomerOutstanding(
    [
      profile({}),
      profile({ id: "cus-2", name: "Bilal Ahmed", phone: "0321 9998887", email: "b@example.com", address: "Station Road" }),
    ],
    [],
  );
  assert.equal(filterCustomers(rows, "bilal").length, 1);
  assert.equal(filterCustomers(rows, "0321").length, 1);
  assert.equal(filterCustomers(rows, "station").length, 1);
  assert.equal(filterCustomers(rows, "").length, 2);
});

test("karachiDateOf reads the Karachi calendar date, not UTC", () => {
  // 20:00 UTC on Nov 30 is 01:00 on Dec 1 in Karachi.
  assert.equal(karachiDateOf("2026-11-30T20:00:00Z"), "2026-12-01");
  assert.equal(karachiDateOf("2026-12-01T10:00:00+05:00"), "2026-12-01");
  assert.equal(karachiDateOf(new Date("2026-12-07T00:30:00Z")), "2026-12-07");
  assert.equal(karachiDateOf("not a date"), "");
});

test("filterCustomers filters by type, balance and added-on date", () => {
  const rows = attachCustomerOutstanding(
    [
      profile({ customer_type_id: "type-10", created_at: "2026-12-01T10:00:00+05:00" }),
      profile({
        id: "cus-2",
        name: "Bilal Ahmed",
        phone: "0321 9998887",
        email: "b@example.com",
        address: "Station Road",
        customer_type_id: "type-20",
        created_at: "2026-11-15T10:00:00+05:00",
      }),
      profile({
        id: "cus-3",
        name: "Sara",
        phone: "0333 0000000",
        customer_type_id: "type-10",
        created_at: "2026-12-05T10:00:00+05:00",
      }),
    ],
    [
      { id: "cus-1", outstanding_paisa: 125000, over_limit: true },
      { id: "cus-3", outstanding_paisa: 5000, over_limit: false },
    ],
  );
  assert.equal(filterCustomers(rows, "", undefined, { typeId: "type-10" }).length, 2);
  assert.equal(filterCustomers(rows, "", undefined, { typeId: "type-20" }).length, 1);
  assert.equal(filterCustomers(rows, "", undefined, { balance: "owing" }).length, 2);
  assert.equal(filterCustomers(rows, "", undefined, { balance: "settled" }).length, 1);
  assert.equal(filterCustomers(rows, "", undefined, { balance: "over_limit" }).length, 1);
  assert.equal(filterCustomers(rows, "", undefined, { from: "2026-12-01" }).length, 2);
  assert.equal(filterCustomers(rows, "", undefined, { to: "2026-11-30" }).length, 1);
  assert.equal(
    filterCustomers(rows, "", undefined, { from: "2026-12-01", to: "2026-12-31" }).length,
    2,
  );
  // Filters combine: owing + type-10 is Ahmed and Sara.
  assert.equal(
    filterCustomers(rows, "", undefined, { typeId: "type-10", balance: "owing" }).length,
    2,
  );
  assert.equal(
    filterCustomers(rows, "sara", undefined, { balance: "owing" }).length,
    1,
  );
  // Old positional calls still work.
  assert.equal(filterCustomers(rows, "bilal").length, 1);
  assert.equal(filterCustomers(rows, "").length, 3);
});

test("summarizeCustomerDirectory totals outstanding and limits", () => {
  const rows = attachCustomerOutstanding(
    [
      profile({ credit_limit_paisa: 5000000 }),
      profile({ id: "cus-2", name: "Bilal", credit_limit_paisa: 0 }),
    ],
    [{ id: "cus-1", outstanding_paisa: 125000, over_limit: false }],
  );
  const totals = summarizeCustomerDirectory(rows);
  assert.equal(totals.customers, 2);
  assert.equal(totals.with_outstanding, 1);
  assert.equal(totals.total_outstanding_paisa, 125000);
  assert.equal(totals.total_credit_limit_paisa, 5000000);
});
