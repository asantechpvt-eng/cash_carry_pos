// Head Office ledger direction (Dec 11, 2026 owner correction):
// paying TO Head Office is a deposit INTO Head Office — Received,
// balance UP. Receiving FROM Head Office is money OUT of
// Head Office — Paid Out, balance DOWN. The till pay was shown
// as Paid Out and the balance fell; that is the bug this pins.
// Figures mirror the owner's live photo: Received Rs 150,000
// (from Head Office) + Paid Out Rs 7,000 (to Head Office) showed
// Balance Rs 143,000 under the old rule; under the fixed rule
// the same rows read Received Rs 7,000, Paid Out Rs 150,000,
// Balance -Rs 143,000 (Head Office gave the shop a net 143,000).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchHOfficeAccounts,
  fetchHOfficeEntries,
} from "./retail-h-office-store.ts";

function fakeClient(routes: Array<{ match: (sql: string) => boolean; rows: unknown[] }>): PoolClient {
  return {
    query: async (sql: string) => {
      const route = routes.find((r) => r.match(sql));
      if (!route) throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
      return { rows: route.rows };
    },
  } as unknown as PoolClient;
}

test("accounts: owner_cash_out is Received, receiving is Paid Out", async () => {
  const client = fakeClient([
    {
      match: () => true,
      rows: [
        {
          id: "acc-1",
          name: "H-Office",
          phone: null,
          note: null,
          opening_balance_paisa: "0",
          received_paisa: "700000",
          paid_out_paisa: "15000000",
        },
      ],
    },
  ]);
  const [acc] = await fetchHOfficeAccounts(client, null);
  assert.equal(acc.received_paisa, 700000);
  assert.equal(acc.paid_out_paisa, 15000000);
  // 0 + 7,000 - 150,000 = -143,000: Head Office gave the shop a net 143,000.
  assert.equal(acc.balance_paisa, -14300000);
});

test("accounts: opening balance stays on the Received side", async () => {
  const client = fakeClient([
    {
      match: () => true,
      rows: [
        {
          id: "acc-2",
          name: "H-Office",
          phone: null,
          note: null,
          opening_balance_paisa: "500000",
          received_paisa: "200000",
          paid_out_paisa: "0",
        },
      ],
    },
  ]);
  const [acc] = await fetchHOfficeAccounts(client, null);
  assert.equal(acc.balance_paisa, 700000);
});

test("entries: an expense paid from Head Office is Paid Out, source Expense", async () => {
  const client = fakeClient([
    {
      match: (sql) => sql.includes("business_date < $2"),
      rows: [{ total: "0" }],
    },
    {
      // An expense before the range lowers the running total.
      match: (sql) => sql.includes("expense_date < $2"),
      rows: [{ total: "50000" }],
    },
    {
      match: (sql) => sql.includes("opening_balance_paisa FROM h_office_accounts"),
      rows: [{ opening_balance_paisa: "0" }],
    },
    {
      match: () => true,
      rows: [
        {
          id: "m-1",
          date: "2026-12-11",
          created_at: "2026-12-11T09:00:00.000Z",
          kind: "owner_cash_out",
          payment_method: "cash",
          amount_paisa: "700000",
          note: null,
          bank_name: null,
          branch_name: "Branch 1",
          recorded_by: "Cashier",
          head_name: null,
        },
        {
          id: "e-1",
          date: "2026-12-11",
          created_at: "2026-12-11T10:00:00.000Z",
          kind: "expense",
          payment_method: "h_office",
          amount_paisa: "150000",
          note: "Diesel for generator",
          bank_name: null,
          branch_name: "Branch 1",
          recorded_by: "Owner",
          head_name: "Diesel",
        },
        {
          id: "m-2",
          date: "2026-12-11",
          created_at: "2026-12-11T11:00:00.000Z",
          kind: "receiving",
          payment_method: "cash",
          amount_paisa: "200000",
          note: null,
          bank_name: null,
          branch_name: "Branch 1",
          recorded_by: "Owner",
          head_name: null,
        },
      ],
    },
  ]);
  const { entries, received_paisa, paid_out_paisa } = await fetchHOfficeEntries(
    client,
    "acc-1",
    "2026-12-11",
    "2026-12-11",
    null,
  );
  assert.equal(received_paisa, 700000);
  assert.equal(paid_out_paisa, 350000);
  // Running starts at -50,000 (the earlier expense), then
  // +700,000 till pay, -150,000 expense, -200,000 receiving.
  assert.equal(entries[0].balance_paisa, 650000);
  assert.equal(entries[1].type, "paid_out");
  assert.equal(entries[1].source, "Expense");
  assert.equal(entries[1].method, "h_office");
  assert.equal(entries[1].note, "Expense — Diesel (Diesel for generator)");
  assert.equal(entries[1].balance_paisa, 500000);
  assert.equal(entries[2].type, "paid_out");
  assert.equal(entries[2].balance_paisa, 300000);
});

test("entries: receiving is Paid Out, owner_cash_out is Received, running balance flips", async () => {
  const client = fakeClient([
    {
      match: (sql) => sql.includes("business_date < $2"),
      rows: [{ total: "0" }],
    },
    {
      match: (sql) => sql.includes("expense_date < $2"),
      rows: [{ total: "0" }],
    },
    {
      match: (sql) => sql.includes("opening_balance_paisa FROM h_office_accounts"),
      rows: [{ opening_balance_paisa: "0" }],
    },
    {
      match: () => true,
      rows: [
        {
          id: "m-1",
          date: "2026-12-11",
          created_at: "2026-12-11T09:00:00.000Z",
          kind: "receiving",
          payment_method: "cash",
          amount_paisa: "15000000",
          note: null,
          bank_name: null,
          branch_name: "Branch 1",
          recorded_by: "Owner",
        },
        {
          id: "m-2",
          date: "2026-12-11",
          created_at: "2026-12-11T10:00:00.000Z",
          kind: "owner_cash_out",
          payment_method: "cash",
          amount_paisa: "700000",
          note: null,
          bank_name: null,
          branch_name: "Branch 1",
          recorded_by: "Cashier",
        },
      ],
    },
  ]);
  const { entries, received_paisa, paid_out_paisa } = await fetchHOfficeEntries(
    client,
    "acc-1",
    "2026-12-11",
    "2026-12-11",
    null,
  );
  assert.equal(received_paisa, 700000);
  assert.equal(paid_out_paisa, 15000000);
  assert.equal(entries[0].type, "paid_out");
  assert.equal(entries[0].source, "Receiving");
  assert.equal(entries[0].balance_paisa, -15000000);
  assert.equal(entries[1].type, "received");
  assert.equal(entries[1].source, "Till");
  assert.equal(entries[1].balance_paisa, -14300000);
});
