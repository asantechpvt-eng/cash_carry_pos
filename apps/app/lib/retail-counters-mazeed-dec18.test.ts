// Mazeed counters guard tests (owner Dec 18, 2026): jitne
// counter systems lagayein — Counter 3, 4, 5, ... — har ek ka
// session/opening/till/sale/expense/payment/drawer/My Today/
// Shift Close/Counter History hisaab bilkul alag, kabhi mix na
// ho, branch+counter qualified. Exact paisa figures throughout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { ensureTillCounterNo } from "./retail-till-identity-store.ts";
import {
  MAX_COUNTER_NO,
  counterNameWarning,
  isCounterSeatNo,
  parseDeviceCounterNo,
  pickTillCounterNo,
  preferredCounterNo,
  readDeviceCounterNo,
  tillCounterNoError,
  tillLabel,
  writeDeviceCounterNo,
} from "./retail-device-counter.ts";
import {
  drawerCounterKey,
  summarizeDrawerAttribution,
  type DrawerMoneyEntry,
} from "./retail-drawer-attribution.ts";
import {
  sessionDrawerExpectedPaisa,
  summarizeCounterHistory,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";
import { parseRetailSaleBody } from "./retail-sale.ts";
import { resolveCounterSession, resolveReportScope } from "./retail-counter-session.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

// --- Fake users table for ensureTillCounterNo -------------------
interface FakeUser {
  id: string;
  till: number | null;
  role: string;
  email?: string;
  name?: string;
}
class FakeUsers {
  users: FakeUser[];
  constructor(users: FakeUser[]) {
    this.users = users;
  }
  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    const me = this.users.find((u) => u.id === p[0]);
    if (s.includes("SELECT u.till_counter_no")) {
      return {
        rows: me
          ? [{ till_counter_no: me.till, role_name: me.role, email: me.email ?? null, full_name: me.name ?? null }]
          : [],
        rowCount: me ? 1 : 0,
      };
    }
    if (s.includes("SET till_counter_no = NULL")) {
      if (me && me.till === p[2]) me.till = null;
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("SELECT till_counter_no FROM users\n      WHERE tenant_id")) {
      const rows = this.users
        .filter((u) => u.till !== null && u.till >= (p[1] as number) && u.till <= (p[2] as number))
        .map((u) => ({ till_counter_no: u.till }));
      return { rows, rowCount: rows.length };
    }
    if (s.includes("SET till_counter_no = $3")) {
      const candidate = p[2] as number;
      const taken = this.users.some((u) => u.id !== p[0] && u.till === candidate);
      if (!me || me.till !== null || taken) return { rows: [], rowCount: 0 };
      me.till = candidate;
      return { rows: [{ till_counter_no: candidate }], rowCount: 1 };
    }
    if (s.includes("SELECT till_counter_no FROM users WHERE id")) {
      return { rows: [{ till_counter_no: me?.till ?? null }], rowCount: 1 };
    }
    throw new Error(`FakeUsers: unexpected query ${s.slice(0, 100)}`);
  }
}

const shopUsers = (): FakeUser[] => [
  { id: "owner", till: 99, role: "owner", name: "Waqas" },
  { id: "owner2", till: 98, role: "owner", name: "Owner 2" },
  { id: "sup", till: 89, role: "supervisor", name: "Supervisor" },
  { id: "c1", till: 1, role: "counter", email: "counter1@shop", name: "Counter 1" },
  { id: "c2", till: 2, role: "counter", email: "counter2@shop", name: "Counter 2" },
];

test("Counter 3, 4, 5 users get their own seats automatically, owner/supervisor unchanged", async () => {
  const db = new FakeUsers([
    ...shopUsers(),
    { id: "c3", till: null, role: "counter", email: "counter3@shop", name: "Counter 3" },
    { id: "c4", till: null, role: "counter", email: "counter4@shop", name: "Counter 4" },
    { id: "ali", till: null, role: "counter", email: "ali@shop", name: "Ali" },
  ]);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "c3"), 3);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "c4"), 4);
  // A person-named counter user takes the next free seat (5).
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "ali"), 5);
  // Existing tills exact as before.
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "owner"), 99);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "owner2"), 98);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "sup"), 89);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "c1"), 1);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "c2"), 2);
  assert.equal(tillLabel(3), "Counter 3");
  assert.equal(
    counterNameWarning({ name: "Counter 3", email: "counter3@shop", assignedCounterNo: 3 }),
    null,
  );
});

test("duplicate Counter 3 name never shares the seat — next free seat + plain warning", async () => {
  const db = new FakeUsers([
    ...shopUsers(),
    { id: "c3", till: 3, role: "counter", email: "counter3@shop", name: "Counter 3" },
    { id: "c3b", till: null, role: "counter", email: "counter3b@shop", name: "Counter 3" },
  ]);
  const assigned = await ensureTillCounterNo(db.asClient(), "t1", "c3b");
  assert.equal(assigned, 4);
  const warning = counterNameWarning({
    name: "Counter 3",
    email: "counter3b@shop",
    assignedCounterNo: assigned,
  });
  assert.ok(warning?.includes("Counter 3 already belongs to another user"));
  assert.ok(warning?.includes("given Counter 4"));
});

test("cap/reserved collision refused: Counter 79 is the last seat, 80/89/99 never a counter", async () => {
  assert.equal(MAX_COUNTER_NO, 79);
  assert.equal(isCounterSeatNo(79), true);
  assert.equal(isCounterSeatNo(80), false);
  assert.equal(isCounterSeatNo(89), false);
  assert.equal(isCounterSeatNo(99), false);
  assert.equal(preferredCounterNo("Counter 80"), 80);
  // Named Counter 80 / Counter 99: seat comes from 1..79 only,
  // with the reserved-range warning, never the supervisor/owner till.
  for (const name of ["Counter 80", "Counter 89", "Counter 99"]) {
    const db = new FakeUsers([
      ...shopUsers(),
      { id: "new", till: null, role: "counter", name },
    ]);
    const assigned = await ensureTillCounterNo(db.asClient(), "t1", "new");
    assert.equal(assigned, 3, name);
    const warning = counterNameWarning({ name, assignedCounterNo: assigned });
    assert.ok(warning?.includes("Counter numbers go up to 79"), name);
    assert.ok(warning?.includes("given Counter 3"), name);
  }
  // Counter 79 itself is a real seat.
  const db79 = new FakeUsers([
    ...shopUsers(),
    { id: "c79", till: null, role: "counter", name: "Counter 79" },
  ]);
  assert.equal(await ensureTillCounterNo(db79.asClient(), "t1", "c79"), 79);
  // Device number: 3..79 stick, reserved/made-up reset to 1.
  const storage = {
    map: new Map<string, string>(),
    getItem(k: string) { return this.map.get(k) ?? null; },
    setItem(k: string, v: string) { this.map.set(k, v); },
  };
  assert.equal(writeDeviceCounterNo(3, storage), 3);
  assert.equal(readDeviceCounterNo(storage), 3);
  assert.equal(writeDeviceCounterNo(79, storage), 79);
  for (const bad of [80, 89, 99, 100, 0, -3]) {
    assert.equal(parseDeviceCounterNo(bad), 1, String(bad));
  }
  // Requested till validation: 1..99 real, outside refused plain.
  assert.equal(tillCounterNoError(3), null);
  assert.equal(tillCounterNoError(99), null);
  assert.ok(tillCounterNoError(100)?.includes("between 1 and 99"));
  assert.ok(tillCounterNoError(0)?.includes("between 1 and 99"));
  assert.throws(
    () => pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 100, role: "owner", manageCounter: true }),
    /between 1 and 99/,
  );
  assert.equal(
    pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 3, role: "owner", manageCounter: true }),
    3,
  );
  assert.equal(
    pickTillCounterNo({ identityCounterNo: 3, requestedCounterNo: 1, role: "counter" }),
    3,
  );
});

test("Counter 3 drawer exact separate from Counter 1/2/Owner; Branch 1 Counter 3 vs Branch 2 Counter 3 separate", () => {
  const date = "2026-12-18";
  const entries: DrawerMoneyEntry[] = [
    // Branch 1 Counter 3: expense Rs 1,200 Cash-, supplier Rs 4,000
    // Cash-, customer receipt Rs 2,500 Cash+.
    { kind: "expense", amount_paisa: 120000, created_by: "c3", created_by_role: "counter", till_counter_no: 3, branch_id: "b1", business_date: date },
    { kind: "supplier_payment", amount_paisa: 400000, created_by: "c3", created_by_role: "counter", till_counter_no: 3, branch_id: "b1", business_date: date },
    { kind: "customer_receipt", amount_paisa: 250000, created_by: "c3", created_by_role: "counter", till_counter_no: 3, branch_id: "b1", business_date: date },
    // Branch 2 Counter 3 (same number, other branch): expense Rs 700.
    { kind: "expense", amount_paisa: 70000, created_by: "c3b2", created_by_role: "counter", till_counter_no: 3, branch_id: "b2", business_date: date },
    // Counter 1 expense Rs 500, Counter 2 receipt Rs 900, Owner
    // supplier Rs 10,000 — none may touch Counter 3.
    { kind: "expense", amount_paisa: 50000, created_by: "c1", created_by_role: "counter", till_counter_no: 1, branch_id: "b1", business_date: date },
    { kind: "customer_receipt", amount_paisa: 90000, created_by: "c2", created_by_role: "counter", till_counter_no: 2, branch_id: "b1", business_date: date },
    { kind: "supplier_payment", amount_paisa: 1000000, created_by: "owner", created_by_role: "owner", till_counter_no: 99, branch_id: "b1", business_date: date },
  ];
  const out = summarizeDrawerAttribution(entries, [], []);
  const b1c3 = out.countersByBranch.get(drawerCounterKey("b1", 3))!;
  assert.equal(b1c3.expenses_paisa, 120000);
  assert.equal(b1c3.supplier_payments_paisa, 400000);
  assert.equal(b1c3.customer_receipts_paisa, 250000);
  assert.equal(b1c3.net_paisa, 250000 - 120000 - 400000);
  const b2c3 = out.countersByBranch.get(drawerCounterKey("b2", 3))!;
  assert.equal(b2c3.expenses_paisa, 70000);
  assert.equal(b2c3.net_paisa, -70000);
  assert.equal(out.countersByBranch.get(drawerCounterKey("b1", 1))!.expenses_paisa, 50000);
  assert.equal(out.countersByBranch.get(drawerCounterKey("b1", 2))!.customer_receipts_paisa, 90000);
  assert.equal(out.countersByBranch.get(drawerCounterKey("b1", 99))!.supplier_payments_paisa, 1000000);
  assert.equal(out.unattributed.net_paisa, 0);
});

const histRow = (
  p: Partial<CounterSessionHistoryRow>,
): CounterSessionHistoryRow => ({
  id: "s1",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  business_date: "2026-12-18",
  status: "open",
  opened_by_name: "Counter 1",
  counted_by_name: null,
  opened_at: "2026-12-18T02:00:00Z",
  closed_at: null,
  opening_float_paisa: 0,
  bills: 0,
  net_sales_paisa: 0,
  cash_sales_paisa: 0,
  card_sales_paisa: 0,
  credit_sales_paisa: 0,
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
  expected_cash_paisa: null,
  counted_cash_paisa: null,
  variance_paisa: null,
  deposit_paisa: 0,
  next_float_paisa: null,
  expenses_paisa: 0,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  manual_return_refunds_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
  drawer_expected_paisa: 0,
  ...p,
});

test("Counter History dynamic: Counter 3/4 cards appear with exact own figures, branch-qualified", () => {
  const c3 = histRow({
    id: "s3",
    counter_no: 3,
    opened_by_name: "Counter 3",
    opening_float_paisa: 500000, // Rs 5,000 opening
    bills: 7,
    net_sales_paisa: 2100000,
    cash_sales_paisa: 1600000, // Rs 16,000 Cash+
    card_sales_paisa: 500000,
    expenses_paisa: 120000, // Rs 1,200 Cash-
    supplier_payments_paisa: 400000, // Rs 4,000 Cash-
    customer_receipts_paisa: 250000, // Rs 2,500 Cash+
    receiving_paisa: 100000,
    head_office_out_paisa: 300000,
  });
  // Drawer: 5,000 + 16,000 + 2,500 + 1,000 - 1,200 - 4,000 - 3,000
  assert.equal(sessionDrawerExpectedPaisa(c3), 1630000);
  const summary = summarizeCounterHistory(
    [
      histRow({ bills: 2, net_sales_paisa: 300000, cash_sales_paisa: 300000 }),
      histRow({ id: "s2", counter_no: 2, opened_by_name: "Counter 2", bills: 3, net_sales_paisa: 700000, cash_sales_paisa: 700000 }),
      { ...c3, drawer_expected_paisa: 1630000 },
      histRow({
        id: "s3b2",
        branch_id: "b2",
        branch_name: "Branch 2",
        counter_no: 3,
        opened_by_name: "Counter 3",
        bills: 1,
        net_sales_paisa: 90000,
        cash_sales_paisa: 90000,
        expenses_paisa: 70000,
      }),
      histRow({ id: "s99", counter_no: 99, opened_by_name: "Waqas", bills: 1, net_sales_paisa: 100000, cash_sales_paisa: 100000 }),
    ],
    // Till cards even before first session: a brand-new Counter 4
    // user (assigned at creation) shows a card with zero figures.
    [{ branch_id: "b1", branch_name: "Branch 1", counter_no: 4 }],
    "2026-12-18",
  );
  assert.equal(summary.length, 6);
  const b1c3 = summary.find((s) => s.branch_id === "b1" && s.counter_no === 3)!;
  assert.equal(b1c3.bills, 7);
  assert.equal(b1c3.net_sales_paisa, 2100000);
  assert.equal(b1c3.expenses_paisa, 120000);
  assert.equal(b1c3.supplier_payments_paisa, 400000);
  assert.equal(b1c3.customer_receipts_paisa, 250000);
  assert.equal(b1c3.open_sessions, 1);
  const b2c3 = summary.find((s) => s.branch_id === "b2" && s.counter_no === 3)!;
  assert.equal(b2c3.net_sales_paisa, 90000);
  assert.equal(b2c3.expenses_paisa, 70000);
  const c4 = summary.find((s) => s.counter_no === 4)!;
  assert.equal(c4.sessions, 0);
  assert.equal(c4.net_sales_paisa, 0);
  // Order: Owner first, then Counter 1, 2, 3, 4 (Branch 1).
  const b1Order = summary.filter((s) => s.branch_id === "b1").map((s) => s.counter_no);
  assert.deepEqual(b1Order, [99, 1, 2, 3, 4]);
});

test("sale/session/scope counter validation: Counter 3 accepted, 100 refused plain English", () => {
  const base = {
    items: [{ productId: "00000000-0000-4000-8000-000000000001", qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const ok = parseRetailSaleBody({ ...base, counterNo: 3 });
  assert.ok(!("error" in ok) && ok.counterNo === 3);
  const bad = parseRetailSaleBody({ ...base, counterNo: 100 });
  assert.ok("error" in bad && bad.error.includes("between 1 and 99"));
  const session = resolveCounterSession({
    businessType: "retail",
    userBranchId: "b1",
    userId: "c3",
    requestedCounterNo: 3,
    role: "counter",
    mainBranchId: "b1",
  });
  assert.ok("session" in session && session.session.counterNo === 3);
  const badSession = resolveCounterSession({
    businessType: "retail",
    userBranchId: "b1",
    userId: "c3",
    requestedCounterNo: 100,
    role: "counter",
    mainBranchId: "b1",
  });
  assert.ok("error" in badSession);
  const scope = resolveReportScope({
    role: "owner",
    businessType: "retail",
    userBranchId: null,
    userId: "owner",
    requestedCounterNo: 3,
    mainBranchId: "b1",
  });
  assert.ok("scope" in scope && scope.scope.counterNo === 3);
});

test("wiring: users assign till at creation, Users screen shows Till, device inputs capped", () => {
  const usersRoute = read("../app/api/retail/users/route.ts");
  assert.ok(usersRoute.includes("ensureTillCounterNo"));
  assert.ok(usersRoute.includes("counterNameWarning"));
  assert.ok(usersRoute.includes("u.till_counter_no"));
  const usersApp = read("../app/retail/users/UsersApp.tsx");
  assert.ok(usersApp.includes("tillLabel(u.till_counter_no)"));
  assert.ok(usersApp.includes("Counter 3"));
  const settings = read("../app/retail/settings/RetailSettingsApp.tsx");
  assert.ok(settings.includes("max={MAX_COUNTER_NO}"));
  assert.ok(settings.includes("3 on the third"));
  const counterApp = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(counterApp.includes("max={MAX_COUNTER_NO}"));
  // Invoice sequence is per branch+counter, so Counter 3 bills
  // number in their own sequence in each branch.
  const saleStore = read("./retail-sale-store.ts");
  assert.ok(saleStore.includes("retail-invoice:${tenantId}:${branchId}:${input.counterNo}"));
});

test("har account punching alag: Owner/Owner2/Supervisor/Counter 1-4 ek saath, hisaab mix nahi (owner Dec 19)", async () => {
  // Live users (imported seats) + naye Counter 3/4 — har account
  // apni seat par punch karta hai, device/request doosri seat
  // mange tab bhi counter user apni identity se bahar nahi jata.
  const db = new FakeUsers([
    ...shopUsers(),
    { id: "c3", till: null, role: "counter", email: "counter3@shop", name: "Counter 3" },
    { id: "c4", till: null, role: "counter", email: "counter4@shop", name: "Counter 4" },
  ]);
  const accounts = [
    { id: "owner", role: "owner", seat: 99, cash: 100000 },
    { id: "owner2", role: "owner", seat: 98, cash: 200000 },
    { id: "sup", role: "supervisor", seat: 89, cash: 300000 },
    { id: "c1", role: "counter", seat: 1, cash: 110000 },
    { id: "c2", role: "counter", seat: 2, cash: 220000 },
    { id: "c3", role: "counter", seat: 3, cash: 330000 },
    { id: "c4", role: "counter", seat: 4, cash: 440000 },
  ];
  for (const a of accounts) {
    const identity = await ensureTillCounterNo(db.asClient(), "t1", a.id);
    assert.equal(identity, a.seat, a.id);
    // Punching stamp: counter doosri seat mange to bhi apni seat.
    assert.equal(
      pickTillCounterNo({ identityCounterNo: identity, requestedCounterNo: 1, role: a.role }),
      a.seat,
      `${a.id} punching seat`,
    );
  }
  // Session/drawer hisaab: har account ki cash sale + expense sirf
  // usi ke drawer mein, total sab ka jod exact.
  const date = "2026-12-19";
  const entries: DrawerMoneyEntry[] = accounts.flatMap((a) => [
    { kind: "customer_receipt" as const, amount_paisa: a.cash, created_by: a.id, created_by_role: a.role, till_counter_no: a.seat, branch_id: "b1", business_date: date },
    { kind: "expense" as const, amount_paisa: a.seat * 1000, created_by: a.id, created_by_role: a.role, till_counter_no: a.seat, branch_id: "b1", business_date: date },
  ]);
  const out = summarizeDrawerAttribution(entries, [], []);
  let total = 0;
  for (const a of accounts) {
    const drawer = out.countersByBranch.get(drawerCounterKey("b1", a.seat))!;
    assert.equal(drawer.customer_receipts_paisa, a.cash, a.id);
    assert.equal(drawer.expenses_paisa, a.seat * 1000, a.id);
    assert.equal(drawer.net_paisa, a.cash - a.seat * 1000, a.id);
    total += drawer.net_paisa;
  }
  assert.equal(total, accounts.reduce((sum, a) => sum + a.cash - a.seat * 1000, 0));
  assert.equal(out.unattributed.net_paisa, 0);
  // Counter History cards bhi har seat alag, Counter 3/4 samet.
  const summary = summarizeCounterHistory(
    accounts.map((a) => histRow({
      id: `s-${a.id}`,
      business_date: date,
      counter_no: a.seat,
      opened_by_name: a.id,
      bills: 1,
      net_sales_paisa: a.cash,
      cash_sales_paisa: a.cash,
      expenses_paisa: a.seat * 1000,
    })),
    [],
    date,
  );
  assert.equal(summary.length, accounts.length);
  for (const a of accounts) {
    const card = summary.find((x) => x.counter_no === a.seat)!;
    assert.equal(card.net_sales_paisa, a.cash, a.id);
    assert.equal(card.expenses_paisa, a.seat * 1000, a.id);
    assert.equal(card.open_sessions, 1, a.id);
  }
});

test("Counter History card par naam + username ID likha aata hai: Owner 3 (owner3) (owner Dec 19)", () => {
  const summary = summarizeCounterHistory(
    [histRow({ id: "s97", counter_no: 97, opened_by_name: "Owner 3", bills: 2, net_sales_paisa: 500000, cash_sales_paisa: 500000 })],
    [{ branch_id: "b1", branch_name: "Branch 1", counter_no: 97, user_name: "Owner 3", username: "owner3", staff_code: "O003" }],
    "2026-12-18",
  );
  const owner3 = summary.find((x) => x.counter_no === 97)!;
  assert.equal(owner3.user_name, "Owner 3");
  assert.equal(owner3.username, "owner3");
  assert.equal(owner3.staff_code, "O003");
  assert.equal(owner3.net_sales_paisa, 500000);
  // Session na ho tab bhi card identity ke saath.
  const empty = summarizeCounterHistory([], [
    { branch_id: "b1", branch_name: "Branch 1", counter_no: 97, user_name: "Owner 3", username: "owner3" },
  ], "2026-12-18");
  assert.equal(empty[0].username, "owner3");
  // UI wiring: card/filter/session/Connected Systems identity label.
  const dash = read("../app/retail/dashboard/DashboardApp.tsx");
  assert.ok(dash.includes("userIdentityLabel(c.user_name, c.username)"));
  assert.ok(dash.includes("userIdentityLabel(system.accountName, system.accountUsername)"));
  assert.ok(dash.includes("accountUsername"));
});

test("Connected Systems poori list: Main Computer badge + Counter2 bina login Connected (owner Dec 19)", () => {
  const dash = read("../app/retail/dashboard/DashboardApp.tsx");
  assert.ok(dash.includes("Main Computer") || dash.includes("Main computer"));
  assert.ok(dash.includes("Main server"));
  // Connected status heartbeat par hai, login par nahi: bina
  // login Counter 2 Connected + Account Not signed in alag.
  assert.ok(dash.includes('statusCell("green", "Connected")'));
  assert.ok(dash.includes('statusCell("red", "Not signed in")'));
  const mig = read("../../../infra/db/init/251_plain_username_same_tenant.sql");
  assert.ok(mig.includes("count(DISTINCT tenant_id)"));
  assert.ok(mig.includes("@offline.local"));
});

test("Session ON popup gaib: card ON kahe to gate band, poll refresh (owner Dec 19 Counter2)", () => {
  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.ok(easy.includes("onAlreadyOpen"));
  assert.ok(easy.includes('res.session.state === "open"'));
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(counter.includes("onAlreadyOpen={(floatPaisa)"));
  assert.ok(counter.includes('state: "open", floatPaisa'));
  assert.ok(counter.includes("loadSessionRef.current()"));
});

test("Close ke baad Dashboard could not load nahi: Counter2 Shift Close par, permission card saaf (owner Dec 19)", () => {
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(counter.includes('myRole === "counter"'));
  assert.ok(counter.includes('"/retail/day-close"'));
  const dash = read("../app/retail/dashboard/DashboardApp.tsx");
  assert.ok(dash.includes("Dashboard is not allowed for this account"));
  assert.ok(dash.includes("Go to Sale"));
});
