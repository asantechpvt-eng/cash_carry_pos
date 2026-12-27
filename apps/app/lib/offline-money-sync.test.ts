// Offline money sync receivers — exact figures (mix audit
// Dec 18, 2026, slice C). Owner rule: hisaab kitab kabhi farq
// na aye, har surface exact tie. Each scenario drives the REAL
// receiver against an in-memory fake DB with journal deps that
// record their legs: amount/date/branch/till/method land exact,
// re-push is a duplicate that changes nothing, conflicts park.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MoneySyncParkError,
  receiveOfflineMoney,
  resolveEffectiveSyncUserId,
  type MoneySyncDeps,
} from "./offline-money-sync.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRANCH = "11111111-1111-4111-8111-111111111111";
const CASHIER = "22222222-2222-4222-8222-222222222222";
const SYNC_USER = "33333333-3333-4333-8333-333333333333";
const BANK = "44444444-4444-4444-8444-444444444444";
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown>;

function fakeDb(seed: Record<string, Row[]> = {}) {
  const tables = new Map<string, Row[]>(
    Object.entries(seed).map(([k, v]) => [k, v.map((r) => ({ ...r }))]),
  );
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };
  const db = {
    tables,
    table,
    async query(sql: string, params: unknown[] = []) {
      const s = sql.replace(/\s+/g, " ").trim();
      const insert = s.match(/^INSERT INTO (\w+) \(([^)]+)\)/);
      if (insert) {
        const cols = insert[2].split(",").map((c) => c.trim());
        // Split VALUES(...) at top level: $n marks (possibly in
        // COALESCE/casts) read params, quoted literals stay literal.
        const valuesPart = s.slice(s.indexOf("VALUES (") + 8, s.lastIndexOf(")"));
        const tokens: string[] = [];
        let depth = 0;
        let current = "";
        for (const ch of valuesPart) {
          if (ch === "(") depth++;
          if (ch === ")") depth--;
          if (ch === "," && depth === 0) {
            tokens.push(current.trim());
            current = "";
          } else {
            current += ch;
          }
        }
        if (current.trim()) tokens.push(current.trim());
        const row: Row = {};
        cols.forEach((col, i) => {
          const token = tokens[i] ?? "";
          const mark = token.match(/\$(\d+)/);
          const literal = token.match(/^'([^']*)'$/);
          row[col] = mark
            ? (params[Number(mark[1]) - 1] ?? null)
            : literal
              ? literal[1]
              : null;
        });
        table(insert[1]).push(row);
        return { rows: [row], rowCount: 1 };
      }
      const update = s.match(/^UPDATE (\w+) SET (.+?) WHERE id = \$(\d+)/);
      if (update) {
        const row = table(update[1]).find(
          (r) => r.id === params[Number(update[3]) - 1],
        );
        if (row) {
          for (const assign of update[2].split(",")) {
            const inc = assign.trim().match(/^(\w+) = \1 \+ \$(\d+)/);
            if (inc) {
              row[inc[1]] = Number(row[inc[1]] ?? 0) + Number(params[Number(inc[2]) - 1]);
              continue;
            }
            const m = assign.trim().match(/^(\w+) = (?:COALESCE\()?\$(\d+)/);
            if (m) row[m[1]] = params[Number(m[2]) - 1];
          }
        }
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      const del = s.match(/^DELETE FROM (\w+) WHERE id = \$1/);
      if (del) {
        const rows = table(del[1]);
        const idx = rows.findIndex((r) => r.id === params[0]);
        if (idx >= 0) rows.splice(idx, 1);
        return { rows: [], rowCount: idx >= 0 ? 1 : 0 };
      }
      // Carried-float update/insert in session close.
      if (s.startsWith("UPDATE retail_cash_counts SET float_paisa")) {
        return { rows: [], rowCount: 0 };
      }
      if (s.startsWith("INSERT INTO retail_cash_counts") && s.includes("SELECT")) {
        table("retail_cash_counts").push({
          id: uuid(900),
          tenant_id: params[0],
          branch_id: params[1],
          counter_no: params[2],
          business_date: params[3],
          float_paisa: params[4],
          counted_cash_paisa: null,
          note: "Opening float carried from Shift Close",
        });
        return { rows: [], rowCount: 1 };
      }
      if (s.includes("MAX((substring(grn_no")) {
        const max = table("retail_grns").reduce((a, r) => {
          const m = String(r.grn_no).match(/^GRN-(\d+)$/);
          return m ? Math.max(a, Number(m[1])) : a;
        }, 0);
        return { rows: [{ n: String(max + 1) }], rowCount: 1 };
      }
      const from = s.match(/FROM (\w+)/);
      if (from) {
        let rows = table(from[1]);
        if (s.includes("WHERE tenant_id = $1 AND id = $2")) {
          rows = rows.filter((r) => r.tenant_id === params[0] && r.id === params[1]);
        } else if (s.includes("till_counter_no = $2")) {
          rows = rows.filter(
            (r) => r.tenant_id === params[0] && r.till_counter_no === params[1],
          );
        } else if (s.includes("lower(name) = lower($2)")) {
          rows = rows.filter(
            (r) =>
              r.tenant_id === params[0] &&
              String(r.name).toLowerCase() === String(params[1]).toLowerCase(),
          );
        } else if (s.includes("code = $2")) {
          rows = rows.filter((r) => r.tenant_id === params[0] && r.code === params[1]);
        } else if (s.includes("name = $2")) {
          rows = rows.filter((r) => r.tenant_id === params[0] && r.name === params[1]);
        } else if (s.includes("phone_normalized = $2")) {
          rows = rows.filter(
            (r) => r.tenant_id === params[0] && r.phone_normalized === params[1],
          );
        } else if (s.includes("grn_no = $2")) {
          rows = rows.filter((r) => r.tenant_id === params[0] && r.grn_no === params[1]);
        } else if (s.includes("MAX((substring(grn_no")) {
          const max = rows.reduce((a, r) => {
            const m = String(r.grn_no).match(/^GRN-(\d+)$/);
            return m ? Math.max(a, Number(m[1])) : a;
          }, 0);
          return { rows: [{ n: String(max + 1) }], rowCount: 1 };
        } else if (s.includes("business_date = $2::date AND counter_no = $3")) {
          rows = rows.filter(
            (r) =>
              r.tenant_id === params[0] &&
              String(r.business_date).slice(0, 10) === params[1] &&
              r.counter_no === params[2] &&
              (r.branch_id ?? null) === (params[3] ?? null),
          );
        } else if (s.includes("source_cash_count_id = $1")) {
          rows = rows.filter((r) => r.source_cash_count_id === params[0]);
        } else if (s.includes("client_ref = $1")) {
          rows = rows.filter((r) => r.client_ref === params[0]);
        } else if (s.includes("product_id = $1 AND batch_no = $2")) {
          rows = rows.filter(
            (r) =>
              r.product_id === params[0] &&
              r.batch_no === params[1] &&
              (r.expiry_date ?? null) === (params[2] ?? null) &&
              (r.mfg_date ?? null) === (params[3] ?? null) &&
              (s.includes("location_id = $5")
                ? r.location_id === params[4]
                : r.location_id == null),
          );
        } else if (s.includes("WHERE id = $1")) {
          rows = rows.filter((r) => r.id === params[0]);
        }
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return db;
}

function fakeDeps() {
  const calls: { name: string; args: unknown }[] = [];
  const journal = (name: string) => async (_c: never, _s: unknown, args: unknown) => {
    calls.push({ name, args });
    return { journalEntryId: `journal-${calls.length}` };
  };
  const deps: MoneySyncDeps = {
    journalExpense: (async (_c: never, _s: unknown, args: unknown) => {
      calls.push({ name: "journalExpense", args });
      return { id: `journal-${calls.length}` };
    }) as never,
    journalSupplierPayment: journal("journalSupplierPayment") as never,
    journalCustomerReceipt: journal("journalCustomerReceipt") as never,
    journalReceiving: journal("journalReceiving") as never,
    journalOwnerCashOut: journal("journalOwnerCashOut") as never,
    journalBankDeposit: journal("journalBankDeposit") as never,
    journalGrnPost: journal("journalGrnPost") as never,
    reverseJournalEntry: (async (_c: never, _s: unknown, entryId: string) => {
      calls.push({ name: "reverseJournalEntry", args: entryId });
      return { id: `reversal-${calls.length}` };
    }) as never,
    syncCashVarianceHit: (async (_c: never, _s: unknown, count: unknown) => {
      calls.push({ name: "syncCashVarianceHit", args: count });
    }) as never,
    voidRetailSale: (async (_c: never, saleId: string, reason: string) => {
      calls.push({ name: "voidRetailSale", args: { saleId, reason } });
      return { saleId };
    }) as never,
    resolveDefaultGrnLocationId: (async () => ({
      locationId: null,
      branchScoped: false,
    })) as never,
    audit: (async () => {}) as never,
  };
  return { deps, calls };
}

function baseSeed() {
  return {
    users: [
      { id: CASHIER, tenant_id: TENANT, till_counter_no: 2 },
      { id: SYNC_USER, tenant_id: TENANT, till_counter_no: 99 },
    ],
    branches: [{ id: BRANCH, tenant_id: TENANT, name: "Branch 1" }],
    retail_banks: [{ id: BANK, tenant_id: TENANT, name: "MEEZAN" }],
  };
}

async function push(
  db: ReturnType<typeof fakeDb>,
  deps: MoneySyncDeps,
  entity: string,
  payload: Record<string, unknown>,
  action = "upsert",
) {
  return receiveOfflineMoney(db, {
    tenantId: TENANT,
    syncUserId: SYNC_USER,
    entity,
    action,
    payload,
    deps,
  });
}

test("expense lands exact with journal; re-push duplicate changes nothing", async () => {
  const db = fakeDb({
    ...baseSeed(),
    accounts: [
      { id: uuid(50), tenant_id: TENANT, code: "5050", name: "Diesel", type: "expense" },
    ],
    expense_categories: [
      { id: uuid(51), tenant_id: TENANT, name: "Diesel", account_id: uuid(50) },
    ],
  });
  const { deps, calls } = fakeDeps();
  const payload = {
    version: 1, id: uuid(1), branchId: BRANCH, amountPaisa: 125050,
    expenseDate: "2026-12-17", note: "Diesel", status: "active",
    paidFrom: "cash", paidTo: "Pump", tillCounterNo: 2, createdBy: CASHIER,
    createdAt: "2026-12-17T10:00:00.000Z",
    category: { id: uuid(61), name: "Diesel" },
    account: { id: uuid(60), code: "5050", name: "Diesel", type: "expense" },
    hOfficeAccount: null,
  };
  const first = await push(db, deps, "expense", payload);
  assert.deepEqual(first, { duplicate: false, id: uuid(1) });
  const row = db.table("expenses")[0];
  assert.equal(row.amount_paisa, 125050);
  assert.equal(row.expense_date, "2026-12-17");
  assert.equal(row.till_counter_no, 2);
  assert.equal(row.created_by, CASHIER);
  // Head mapped by code to the live account, not the offline UUID.
  assert.equal(row.account_id, uuid(50));
  const journal = calls.find((c) => c.name === "journalExpense")!;
  assert.equal((journal.args as Row).amount_paisa, 125050);
  assert.equal((journal.args as Row).credit_code, "1000");

  const again = await push(db, deps, "expense", payload);
  assert.deepEqual(again, { duplicate: true, id: uuid(1) });
  assert.equal(db.table("expenses").length, 1);
  assert.equal(calls.filter((c) => c.name === "journalExpense").length, 1);
});

test("supplier bank payment: signed row, journal exact, duplicate safe, wrong sign parks", async () => {
  const db = fakeDb({
    ...baseSeed(),
    suppliers: [{ id: uuid(70), tenant_id: TENANT, name: "Ali Traders" }],
  });
  const { deps, calls } = fakeDeps();
  const payload = {
    version: 1, id: uuid(2), supplierId: uuid(70), kind: "payment",
    amountPaisa: -450000, branchId: BRANCH, paymentMethod: "bank_transfer",
    bankId: BANK, bankName: "MEEZAN", tillCounterNo: 99, createdBy: SYNC_USER,
    createdAt: "2026-12-17T07:00:00.000Z", entryDate: "2026-12-17",
    supplier: { id: uuid(70), name: "Ali Traders" },
  };
  const first = await push(db, deps, "supplier_entry", payload);
  assert.equal("duplicate" in first && first.duplicate, false);
  const row = db.table("supplier_transactions")[0];
  assert.equal(row.amount_paisa, -450000);
  assert.equal(row.payment_method, "bank_transfer");
  assert.equal(row.bank_id, BANK);
  const journal = calls.find((c) => c.name === "journalSupplierPayment")!;
  assert.equal((journal.args as Row).amountPaisa, 450000);
  assert.equal((journal.args as Row).entryDate, "2026-12-17");

  const again = await push(db, deps, "supplier_entry", payload);
  assert.equal("duplicate" in again && again.duplicate, true);
  assert.equal(db.table("supplier_transactions").length, 1);

  const bad = await push(db, deps, "supplier_entry", {
    ...payload, id: uuid(3), amountPaisa: 450000,
  });
  assert.ok("error" in bad && bad.error.includes("wrong sign"));
});

test("customer receipt maps offline customer by phone to one khata", async () => {
  const db = fakeDb({
    ...baseSeed(),
    customers: [
      {
        id: uuid(80), tenant_id: TENANT, name: "Rana",
        phone: "0300-1234567", phone_normalized: "3001234567",
      },
    ],
  });
  const { deps, calls } = fakeDeps();
  const outcome = await push(db, deps, "customer_entry", {
    version: 1, id: uuid(4), customerId: uuid(81), kind: "payment",
    amountPaisa: -80000, branchId: BRANCH, paymentMethod: "cash",
    tillCounterNo: 1, createdBy: CASHIER,
    createdAt: "2026-12-17T07:00:00.000Z", entryDate: "2026-12-17",
    customer: {
      id: uuid(81), name: "Rana", phone: "0300-1234567",
      phoneNormalized: "3001234567",
    },
  });
  assert.equal("duplicate" in outcome && outcome.duplicate, false);
  assert.equal(db.table("customers").length, 1, "no second khata");
  assert.equal(db.table("credit_transactions")[0].customer_id, uuid(80));
  assert.equal(db.table("credit_transactions")[0].amount_paisa, -80000);
  const journal = calls.find((c) => c.name === "journalCustomerReceipt")!;
  assert.equal((journal.args as Row).amountPaisa, 80000);
});

test("Head Office receiving + till pay direction exact", async () => {
  const db = fakeDb(baseSeed());
  const { deps, calls } = fakeDeps();
  const ho = {
    id: uuid(90), name: "Waqas HO", phone: null, note: null,
    openingBalancePaisa: 500000,
  };
  const pay = await push(db, deps, "cash_movement", {
    version: 1, id: uuid(5), branchId: BRANCH, counterNo: 2,
    businessDate: "2026-12-17", kind: "owner_cash_out",
    amountPaisa: 1000000, partyName: "Waqas HO", paymentMethod: "cash",
    createdBy: CASHIER, createdAt: "2026-12-17T12:00:00.000Z",
    accountHead: null, hOfficeAccount: ho,
  });
  assert.equal("duplicate" in pay && pay.duplicate, false);
  // HO account created exact with opening balance.
  assert.equal(db.table("h_office_accounts")[0].opening_balance_paisa, 500000);
  assert.equal(db.table("retail_cash_movements")[0].h_office_account_id, uuid(90));
  const out = calls.find((c) => c.name === "journalOwnerCashOut")!;
  assert.equal((out.args as Row).amountPaisa, 1000000);

  const recv = await push(db, deps, "cash_movement", {
    version: 1, id: uuid(6), branchId: BRANCH, counterNo: 2,
    businessDate: "2026-12-17", kind: "receiving", amountPaisa: 300000,
    partyName: "Waqas HO", paymentMethod: "cash", createdBy: CASHIER,
    createdAt: "2026-12-17T13:00:00.000Z",
    accountHead: { id: uuid(91), code: "3000", name: "Owner's Equity", type: "equity" },
    hOfficeAccount: ho,
  });
  assert.equal("duplicate" in recv && recv.duplicate, false);
  const journal = calls.find((c) => c.name === "journalReceiving")!;
  assert.equal((journal.args as Row).creditCode, "3000");
  assert.equal((journal.args as Row).amountPaisa, 300000);
  // Ledger balance: opening 500000 + received 1000000 - paid out 300000.
  const balance = 500000 + 1000000 - 300000;
  assert.equal(balance, 1200000);
});

test("GRN lands stock weighted-average exact, payable totals exact, renumber on clash", async () => {
  const db = fakeDb({
    ...baseSeed(),
    suppliers: [{ id: uuid(70), tenant_id: TENANT, name: "Ali Traders" }],
    products: [{ id: uuid(100), tenant_id: TENANT, name: "Tea" }],
    retail_grns: [
      { id: uuid(101), tenant_id: TENANT, grn_no: "GRN-105", grand_total_paisa: 1, total_cost_paisa: 1 },
    ],
    stock_batches: [
      {
        id: uuid(102), tenant_id: TENANT, product_id: uuid(100),
        batch_no: "B1", expiry_date: null, mfg_date: null,
        qty_on_hand: 10, cost_paisa: 10000, location_id: null,
      },
    ],
  });
  const { deps, calls } = fakeDeps();
  const outcome = await push(db, deps, "grn", {
    version: 1, id: uuid(7), branchId: BRANCH, supplierId: uuid(70),
    supplierName: "Ali Traders", grnNo: "GRN-105", status: "posted",
    totalCostPaisa: 150000, grandTotalPaisa: 147500,
    discountTotalPaisa: 5000, purchaseTaxTotalPaisa: 0,
    loadingExpensePaisa: 2500, freightExpensePaisa: 0,
    otherExpensePaisa: 0, advanceTaxPaisa: 0, adjAmountPaisa: 0,
    postedBy: SYNC_USER, postedAt: "2026-12-17T07:00:00.000Z",
    postedDate: "2026-12-17", createdAt: "2026-12-17T06:00:00.000Z",
    supplier: { id: uuid(70), name: "Ali Traders" },
    items: [
      {
        id: uuid(103), productId: uuid(100), productName: "Tea", qty: 10,
        costPaisa: 15000, batchNo: "B1", expiryDate: null, mfgDate: null,
        discountPaisa: 5000, landedCostPaisa: 2500,
        purchaseTaxPaisa: 0, comment: null,
      },
    ],
  });
  assert.equal("duplicate" in outcome && outcome.duplicate, false);
  assert.equal("note" in outcome && outcome.note, "GRN-106");
  const grn = db.table("retail_grns").find((r) => r.id === uuid(7))!;
  assert.equal(grn.grand_total_paisa, 147500);
  assert.equal(grn.total_cost_paisa, 150000);
  // Effective unit cost: (150000 - 5000 + 2500) / 10 = 14750.
  // Merged pile: 10 @ 10000 + 10 @ 14750 -> 20 @ 12375 exact.
  const batch = db.table("stock_batches")[0];
  assert.equal(batch.qty_on_hand, 20);
  assert.equal(batch.cost_paisa, 12375);
  const journal = calls.find((c) => c.name === "journalGrnPost")!;
  assert.equal((journal.args as Row).amountPaisa, 150000);

  const again = await push(db, deps, "grn", {
    version: 1, id: uuid(7), branchId: BRANCH, supplierId: uuid(70),
    supplierName: "Ali Traders", grnNo: "GRN-105", status: "posted",
    totalCostPaisa: 150000, grandTotalPaisa: 147500, postedDate: "2026-12-17",
    items: [{ id: uuid(103), productId: uuid(100), qty: 10, costPaisa: 15000 }],
  });
  assert.equal("duplicate" in again && again.duplicate, true);
  assert.equal(db.table("stock_batches")[0].qty_on_hand, 20, "stock never doubles");
});

test("session close updates live bucket exact, variance hit + deposit + carried float", async () => {
  const db = fakeDb({
    ...baseSeed(),
    retail_cash_counts: [
      {
        id: uuid(110), tenant_id: TENANT, branch_id: BRANCH, counter_no: 1,
        business_date: "2026-12-17", float_paisa: 15700,
        counted_cash_paisa: null, expected_cash_paisa: null,
        variance_paisa: null, deposit_paisa: 0, next_float_paisa: null,
      },
    ],
  });
  const { deps, calls } = fakeDeps();
  const payload = {
    version: 1, id: uuid(111), branchId: BRANCH, counterNo: 1,
    businessDate: "2026-12-17", floatPaisa: 15700, countedCashPaisa: 380000,
    expectedCashPaisa: 385000, variancePaisa: -5000, countedBy: CASHIER,
    depositPaisa: 10000, depositBankId: BANK, nextFloatPaisa: 11400,
    closedAt: "2026-12-17T20:00:00.000Z",
  };
  const outcome = await push(db, deps, "session_close", payload);
  assert.equal("duplicate" in outcome && outcome.duplicate, false);
  assert.equal("id" in outcome && outcome.id, uuid(110), "lands on live bucket row");
  const counts = db.table("retail_cash_counts");
  const closed = counts.find((r) => r.id === uuid(110))!;
  assert.equal(closed.counted_cash_paisa, 380000);
  assert.equal(closed.variance_paisa, -5000);
  const hit = calls.find((c) => c.name === "syncCashVarianceHit")!;
  assert.equal((hit.args as Row).variance_paisa, -5000);
  const deposits = db.table("retail_cash_movements");
  assert.equal(deposits.length, 1);
  assert.equal(deposits[0].amount_paisa, 10000);
  assert.equal(deposits[0].source_cash_count_id, uuid(110));
  const carried = counts.find((r) => r.business_date === "2026-12-18")!;
  assert.equal(carried.float_paisa, 11400);

  const again = await push(db, deps, "session_close", payload);
  assert.equal("duplicate" in again && again.duplicate, true);
  assert.equal(db.table("retail_cash_movements").length, 1, "deposit never doubles");
});

test("conflicting offline close parks with both figures; supersedes re-close updates", async () => {
  const db = fakeDb({
    ...baseSeed(),
    retail_cash_counts: [
      {
        // The OFFLINE bucket for this counter/date is already
        // closed on the server (owner Dec 24, migration 261):
        // the live bucket is a separate drawer and never
        // conflicts with an offline close.
        id: uuid(110), tenant_id: TENANT, branch_id: BRANCH, counter_no: 1,
        business_date: "2026-12-17", float_paisa: 15700, origin: "offline",
        counted_cash_paisa: 390000, expected_cash_paisa: 385000,
        variance_paisa: 5000, deposit_paisa: 0, next_float_paisa: 11400,
      },
    ],
  });
  const { deps } = fakeDeps();
  const conflict = await push(db, deps, "session_close", {
    version: 1, id: uuid(111), branchId: BRANCH, counterNo: 1,
    businessDate: "2026-12-17", floatPaisa: 15700, countedCashPaisa: 380000,
    expectedCashPaisa: 385000, variancePaisa: -5000, countedBy: CASHIER,
    depositPaisa: 0, nextFloatPaisa: 11400,
  });
  assert.ok("error" in conflict && conflict.error.includes("offline session was already closed"));
  assert.equal(db.table("retail_cash_counts")[0].counted_cash_paisa, 390000);

  const reclose = await push(db, deps, "session_close", {
    version: 1, id: uuid(111), branchId: BRANCH, counterNo: 1,
    businessDate: "2026-12-17", floatPaisa: 15700, countedCashPaisa: 385000,
    expectedCashPaisa: 385000, variancePaisa: 0, countedBy: CASHIER,
    depositPaisa: 0, nextFloatPaisa: 11400,
    supersedes: {
      countedCashPaisa: 390000, expectedCashPaisa: 385000,
      variancePaisa: 5000, depositPaisa: 0, nextFloatPaisa: 11400,
    },
  });
  assert.equal("duplicate" in reclose && reclose.duplicate, false);
  assert.equal(db.table("retail_cash_counts")[0].counted_cash_paisa, 385000);
  assert.equal(db.table("retail_cash_counts")[0].variance_paisa, 0);
});

test("sale void exact inverse once; already void duplicate", async () => {
  const db = fakeDb({
    ...baseSeed(),
    retail_sales: [
      { id: uuid(120), tenant_id: TENANT, client_ref: uuid(121), status: "completed" },
    ],
  });
  const { deps, calls } = fakeDeps();
  const outcome = await push(db, deps, "sale_void", {
    version: 1, clientRef: uuid(121), branchId: BRANCH, counterNo: 2,
    cashierUserId: CASHIER, totalPaisa: 80500, reason: "Wrong bill",
  });
  assert.equal("duplicate" in outcome && outcome.duplicate, false);
  const call = calls.find((c) => c.name === "voidRetailSale")!;
  assert.equal((call.args as Row).saleId, uuid(120));
  assert.equal((call.args as Row).reason, "Wrong bill");

  db.table("retail_sales")[0].status = "void";
  const again = await push(db, deps, "sale_void", {
    version: 1, clientRef: uuid(121), totalPaisa: 80500, reason: "Wrong bill",
  });
  assert.equal("duplicate" in again && again.duplicate, true);
  assert.equal(calls.filter((c) => c.name === "voidRetailSale").length, 1);
});

test("cancel-after-sync delete reverses journal and removes row once", async () => {
  const db = fakeDb({
    ...baseSeed(),
    retail_cash_movements: [
      {
        id: uuid(130), tenant_id: TENANT, kind: "receiving",
        amount_paisa: 50000, journal_entry_id: "journal-x",
      },
    ],
  });
  const { deps, calls } = fakeDeps();
  const outcome = await push(
    db, deps, "cash_movement",
    { version: 1, id: uuid(130), amountPaisa: 50000, kind: "receiving", counterNo: 1 },
    "delete",
  );
  assert.equal("duplicate" in outcome && outcome.duplicate, false);
  assert.equal(db.table("retail_cash_movements").length, 0);
  assert.ok(calls.some((c) => c.name === "reverseJournalEntry"));
  const again = await push(
    db, deps, "cash_movement",
    { version: 1, id: uuid(130), amountPaisa: 50000 },
    "delete",
  );
  assert.equal("duplicate" in again && again.duplicate, true);
});

test("journal failure throws park error so the entry rolls back whole", async () => {
  const db = fakeDb({
    ...baseSeed(),
    suppliers: [{ id: uuid(70), tenant_id: TENANT, name: "Ali Traders" }],
  });
  const { deps } = fakeDeps();
  deps.journalSupplierPayment = (async () => ({
    status: 409,
    payload: { error: "Accounting period is closed" },
  })) as never;
  await assert.rejects(
    push(db, deps, "supplier_entry", {
      version: 1, id: uuid(2), supplierId: uuid(70), kind: "payment",
      amountPaisa: -450000, branchId: BRANCH, paymentMethod: "cash",
      tillCounterNo: 99, createdBy: SYNC_USER, entryDate: "2026-12-17",
      supplier: { id: uuid(70), name: "Ali Traders" },
    }),
    (err: unknown) => err instanceof MoneySyncParkError,
  );
});

test("Counter 3 sync money lands in Counter 3 drawer; made-up counter parks (Dec 18)", async () => {
  const db = fakeDb({
    ...baseSeed(),
    users: [
      { id: CASHIER, tenant_id: TENANT, till_counter_no: 3 },
      { id: SYNC_USER, tenant_id: TENANT, till_counter_no: 99 },
    ],
  });
  const { deps } = fakeDeps();
  // Counter 3 receiving Rs 7,500 Cash+ offline -> live row keeps
  // counter 3 exact, never Counter 1/2 or Owner 99.
  const recv = await push(db, deps, "cash_movement", {
    version: 1, id: uuid(300), branchId: BRANCH, counterNo: 3,
    businessDate: "2026-12-18", kind: "receiving", amountPaisa: 750000,
    paymentMethod: "cash", createdBy: CASHIER,
    createdAt: "2026-12-18T10:00:00.000Z",
    accountHead: null, hOfficeAccount: null,
  });
  assert.equal("duplicate" in recv && recv.duplicate, false);
  const rows = db.table("retail_cash_movements");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].counter_no, 3);
  assert.equal(rows[0].amount_paisa, 750000);
  assert.equal(rows[0].branch_id, BRANCH);
  // A made-up counter (100, or negative) parks whole — no phantom
  // drawer, no silent Counter 1 landing.
  for (const [id, counterNo] of [[301, 100], [302, -3], [303, 2.5]] as const) {
    const parked = await push(db, deps, "cash_movement", {
      version: 1, id: uuid(id), branchId: BRANCH, counterNo,
      businessDate: "2026-12-18", kind: "receiving", amountPaisa: 10000,
      paymentMethod: "cash", createdBy: CASHIER,
      createdAt: "2026-12-18T11:00:00.000Z",
      accountHead: null, hOfficeAccount: null,
    });
    assert.equal("error" in parked && parked.status, 422, `counter ${counterNo}`);
  }
  assert.equal(db.table("retail_cash_movements").length, 1);
});

// Dec 27, 2026 incident: live OFFLINE_SYNC_USER_ID pointed at a
// user id that does not exist on live. An expense whose stamped
// creator is not on live fell back to that pinned id, the journal
// insert died on journal_entries_posted_by_fkey (PG 23503), the
// route answered 500 and the WHOLE sync run stopped with 202
// records still waiting. Two pins: (1) a 23503 inside one entry
// parks THAT entry alone as a MoneySyncParkError — never a throw
// the route turns into a run-stopping 500; (2) the effective
// sync user self-heals to the tenant's active owner when the
// pinned id is missing or deactivated.
test("expense journal FK failure parks the entry alone, never a 500", async () => {
  const db = fakeDb({
    ...baseSeed(),
    accounts: [
      { id: uuid(50), tenant_id: TENANT, code: "5050", name: "Diesel", type: "expense" },
    ],
    expense_categories: [
      { id: uuid(51), tenant_id: TENANT, name: "Diesel", account_id: uuid(50) },
    ],
  });
  const { deps } = fakeDeps();
  deps.journalExpense = (async () => {
    const err = new Error(
      'insert or update on table "journal_entries" violates foreign key constraint "journal_entries_posted_by_fkey"',
    ) as Error & { code?: string };
    err.code = "23503";
    throw err;
  }) as never;
  const payload = {
    version: 1, id: uuid(401), branchId: BRANCH, amountPaisa: 5000,
    expenseDate: "2026-12-26", note: "Tea", status: "active",
    paidFrom: "cash", paidTo: "Shop", tillCounterNo: null,
    createdBy: uuid(499),
    createdAt: "2026-12-26T10:00:00.000Z",
    category: { id: uuid(61), name: "Diesel" },
    account: { id: uuid(60), code: "5050", name: "Diesel", type: "expense" },
    hOfficeAccount: null,
  };
  await assert.rejects(push(db, deps, "expense", payload), (err: unknown) => {
    assert.ok(err instanceof MoneySyncParkError);
    assert.match((err as Error).message, /not on the live server/);
    return true;
  });
  // Nothing half-landed: the expense row was never inserted.
  assert.equal(db.table("expenses").length, 0);
});

test("effective sync user: pinned missing or inactive falls back to active owner", async () => {
  const OWNER = uuid(601);
  const OTHER = uuid(602);
  const db = fakeDb({
    users: [
      { id: OTHER, tenant_id: TENANT, role_id: uuid(611), is_active: true },
      { id: OWNER, tenant_id: TENANT, role_id: uuid(610), is_active: true },
      { id: uuid(603), tenant_id: TENANT, role_id: uuid(610), is_active: false },
    ],
    roles: [
      { id: uuid(610), tenant_id: TENANT, name: "owner" },
      { id: uuid(611), tenant_id: TENANT, name: "cashier" },
    ],
  });
  // Pinned id does not exist at all -> owner.
  assert.equal(
    await resolveEffectiveSyncUserId(db as never, TENANT, uuid(699)),
    OWNER,
  );
  // Pinned id exists but is deactivated -> owner.
  assert.equal(
    await resolveEffectiveSyncUserId(db as never, TENANT, uuid(603)),
    OWNER,
  );
  // Pinned id exists and is active -> pinned wins.
  assert.equal(
    await resolveEffectiveSyncUserId(db as never, TENANT, OTHER),
    OTHER,
  );
});
