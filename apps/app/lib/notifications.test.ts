// Notification system tests — run: node --test lib/notifications.test.ts
// (from apps/app). The pure half (lib/notification-kinds.ts) is tested
// directly; the fan-out writer (lib/notifications.ts) is tested
// against a fake PoolClient that emulates the notifications table's
// one load-bearing behaviour — the dedupe unique partial index
// (ON CONFLICT DO NOTHING) — and records every statement, so the
// savepoint discipline is asserted, not assumed. Real-Postgres
// behaviour is exercised on staging (see the finisher checklist).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dedupeKeyFor,
  defaultPrefs,
  isNotificationKind,
  mergePrefs,
  pickRecipientIds,
  prefFor,
  soundForKind,
  tradingDayOf,
  validatePrefsInput,
  voiceForKind,
  NOTIFICATION_KINDS,
  NOTIFICATION_KIND_META,
  RETAIL_NOTIFICATION_KINDS,
  notificationKindsForBusinessType,
} from "./notification-kinds.ts";
import {
  createNotifications,
  notifyAdvanceRequested,
  notifyBillRequested,
  notifyLeaveRequested,
  notifyOrderPaid,
  notifyOrderPreparing,
  notifyOrderServed,
  notifyOrderVoided,
  notifyRoles,
  notifyStockDemandDecided,
  notifyStockDemandNew,
  notifyStockDemandReceived,
} from "./notifications.ts";

/* ------------------------- recipient picking ------------------------ */

const USERS = [
  { id: "u-owner", role: "owner" },
  { id: "u-owner2", role: "Owner" },
  { id: "u-cash", role: "cashier" },
  { id: "u-kitchen", role: "kitchen" },
  { id: "u-cash", role: "cashier" }, // duplicate row must not double-send
];

test("pickRecipientIds: role match is case-insensitive and deduped", () => {
  assert.deepEqual(pickRecipientIds(USERS, ["cashier", "owner"]), [
    "u-owner",
    "u-owner2",
    "u-cash",
  ]);
  assert.deepEqual(pickRecipientIds(USERS, ["kitchen"]), ["u-kitchen"]);
  assert.deepEqual(pickRecipientIds(USERS, ["rider"]), []);
});

test("pickRecipientIds: the acting user is never a recipient", () => {
  assert.deepEqual(pickRecipientIds(USERS, ["owner"], "u-owner"), ["u-owner2"]);
  assert.deepEqual(pickRecipientIds(USERS, ["owner"], null), [
    "u-owner",
    "u-owner2",
  ]);
});

/* ------------------------------- prefs ------------------------------ */

test("mergePrefs: absent or garbage stored prefs mean all-on", () => {
  for (const bad of [null, undefined, 42, "x", [], { kinds: "nope" }]) {
    const p = mergePrefs(bad);
    assert.equal(p.muted, false);
    assert.deepEqual(prefFor(p, "online_order"), { toast: true, sound: true });
  }
});

test("mergePrefs: stored overrides survive, malformed kinds degrade", () => {
  const p = mergePrefs({
    muted: true,
    kinds: {
      online_order: { toast: false, sound: true },
      kds_new: { sound: "loud" }, // non-boolean degrades to default-on
      bogus_kind: { toast: false },
    },
  });
  assert.equal(p.muted, true);
  assert.deepEqual(p.kinds.online_order, { toast: false, sound: true });
  assert.deepEqual(p.kinds.kds_new, { toast: true, sound: true });
  assert.equal(p.kinds.bogus_kind, undefined);
});

test("prefFor: master mute silences sound only, never the popup/record", () => {
  const p = mergePrefs({ muted: true, kinds: {} });
  assert.deepEqual(prefFor(p, "theft_flag"), { toast: true, sound: false });
  const q = mergePrefs({ kinds: { order_ready: { toast: true, sound: false } } });
  assert.deepEqual(prefFor(q, "order_ready"), { toast: true, sound: false });
  assert.deepEqual(prefFor(q, "kds_new"), { toast: true, sound: true });
});

test("validatePrefsInput: accepts full and partial documents", () => {
  assert.deepEqual(validatePrefsInput({}), { muted: false, kinds: {} });
  assert.deepEqual(
    validatePrefsInput({ muted: true, kinds: { low_stock: { sound: false } } }),
    { muted: true, kinds: { low_stock: { toast: true, sound: false } } },
  );
});

test("validatePrefsInput: rejects anything malformed", () => {
  for (const bad of [
    null,
    [],
    "x",
    { muted: "yes" },
    { kinds: [] },
    { kinds: { nope: { toast: true } } },
    { kinds: { low_stock: { toast: 1 } } },
    { kinds: { low_stock: { vibrate: true } } },
    { extra: true },
  ]) {
    assert.equal(validatePrefsInput(bad), null, JSON.stringify(bad));
  }
});

/* --------------------------- dedupe + sounds ------------------------ */

test("dedupeKeyFor: kind-scoped, stable", () => {
  assert.equal(dedupeKeyFor("low_stock", "2026-10-16"), "low_stock:2026-10-16");
  assert.equal(
    dedupeKeyFor("theft_flag", "u-1:2026-10-16"),
    "theft_flag:u-1:2026-10-16",
  );
});

test("soundForKind: every kind maps to its planned category", () => {
  const expect: Record<string, string> = {
    online_order: "chime",
    kds_new: "chime",
    order_preparing: "blip",
    order_ready: "ding",
    order_served: "ding",
    order_paid: "chime",
    bill_requested: "chime",
    staff_self_order_pending: "chime",
    rider_update: "blip",
    reservation_new: "blip",
    reservation_soon: "blip",
    feedback_new: "blip",
    order_voided: "warn",
    order_refunded: "warn",
    leave_requested: "blip",
    advance_requested: "blip",
    staff_self_order_pending: "chime",
    staff_self_order_decided: "ding",
    owner_khata_charged: "warn",
    stock_demand_new: "chime",
    stock_demand_decided: "ding",
    low_stock: "warn",
    stock_out: "warn",
    expiring_soon: "warn",
    session_variance: "warn",
    theft_flag: "warn",
    subscription_expiring: "warn",
  };
  assert.deepEqual(Object.keys(expect).sort(), [...NOTIFICATION_KINDS].sort());
  for (const kind of NOTIFICATION_KINDS) {
    assert.equal(soundForKind(kind), expect[kind], kind);
  }
});

test("voiceForKind: exactly the major events are spoken (voice layer data)", () => {
  // The set the owner named for spoken announcements (Oct 2026):
  // order paid first of all, plus new online order, self-order
  // pending, bill requested, void/refund, low stock. Everything
  // else stays beep-only — by DATA, not by hard-coding.
  const spoken = NOTIFICATION_KINDS.filter((k) => voiceForKind(k)).sort();
  assert.deepEqual(spoken, [
    "bill_requested",
    "expiring_soon",
    "low_stock",
    "online_order",
    "order_paid",
    "order_refunded",
    "order_voided",
    "staff_self_order_pending",
  ]);
});

test("tradingDayOf: the midnight Asia/Karachi boundary (calendar day)", () => {
  // Owner decision Oct 21, 2026: the trading day IS the Karachi
  // calendar date — "jo date, wohi din" (the 04:00 rule is retired).
  // 18:59:59 UTC Oct 20 = 23:59:59 Karachi Oct 20 — still Oct 20.
  assert.equal(tradingDayOf(new Date("2026-10-20T18:59:59Z")), "2026-10-20");
  // 19:00 UTC Oct 20 = 00:00 Karachi Oct 21 — the new day starts.
  assert.equal(tradingDayOf(new Date("2026-10-20T19:00:00Z")), "2026-10-21");
  // THE OWNER'S CASE: 21:41 UTC Oct 20 = 02:41 Karachi Oct 21 — the
  // order belongs to Oct 21 (under the retired 04:00 rule it was
  // booked to Oct 20, which is what confused him).
  assert.equal(tradingDayOf(new Date("2026-10-20T21:41:00Z")), "2026-10-21");
  // 22:30 UTC Oct 16 = 03:30 Karachi Oct 17 — Oct 17, plainly.
  assert.equal(tradingDayOf(new Date("2026-10-16T22:30:00Z")), "2026-10-17");
  // Midday Karachi is unambiguous.
  assert.equal(tradingDayOf(new Date("2026-10-16T10:00:00Z")), "2026-10-16");
  // Timezone invariance: the instant 2026-10-20T21:41:00Z is Oct 20
  // evening in New York and Oct 21 in Kiritimati — the answer is the
  // KARACHI date either way, because the helper reads Karachi parts.
  assert.equal(tradingDayOf(new Date("2026-10-20T21:41:00Z")), "2026-10-21");
});

/* ------------------------------ fan-out ----------------------------- */

interface FakeCall {
  sql: string;
  params: unknown[];
}

/** Emulates: SAVEPOINT bookkeeping, the users-by-role read, and the
 *  notifications INSERT with its dedupe conflict behaviour. */
function fakeClient(opts?: {
  failInsert?: boolean;
  users?: { id: string; role: string }[];
}) {
  const calls: FakeCall[] = [];
  const existingDedupe = new Set<string>();
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.startsWith("SAVEPOINT") || sql.startsWith("RELEASE") || sql.startsWith("ROLLBACK")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM users u")) {
        const rows = opts?.users ?? [
          { id: "u-owner", role: "owner" },
          { id: "u-cash", role: "cashier" },
          { id: "u-kitchen", role: "kitchen" },
        ];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("SELECT full_name FROM users")) {
        return { rows: [{ full_name: "Ayesha Khan" }], rowCount: 1 };
      }
      if (sql.includes("FROM orders o")) {
        // orderAudience: a waiter-created order on the cashier's
        // till session.
        return {
          rows: [
            {
              created_by: "u-waiter",
              ctx_waiter: null,
              session_cashier: "u-cash",
              creator_role: "waiter",
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO notifications")) {
        if (opts?.failInsert) throw new Error("boom");
        assert.match(sql, /ON CONFLICT \(tenant_id, user_id, dedupe_key\)/);
        assert.match(sql, /DO NOTHING/);
        const [tenantId, , , , , , dedupeKey] = params as string[];
        const userIds = params.slice(7) as string[];
        const created: { user_id: string }[] = [];
        for (const uid of userIds) {
          if (dedupeKey) {
            const key = `${tenantId}|${uid}|${dedupeKey}`;
            if (existingDedupe.has(key)) continue;
            existingDedupe.add(key);
          }
          created.push({ user_id: uid });
        }
        return { rows: created, rowCount: created.length };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
  return { client, calls };
}

const SPEC = {
  kind: "online_order" as const,
  title: "New online order #7",
  body: "b",
  href: "/orders?order=o-1",
  payload: { order_id: "o-1" },
};

test("createNotifications: one row per recipient, savepoint-wrapped", async () => {
  const { client, calls } = fakeClient();
  const created = await createNotifications(
    client as never,
    "t-1",
    SPEC,
    ["u-cash", "u-owner", "u-cash"],
  );
  assert.deepEqual(created.sort(), ["u-cash", "u-owner"]);
  assert.equal(calls[0].sql.startsWith("SAVEPOINT"), true);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.ok(insert);
  // dedupe key param is NULL for event producers.
  assert.equal(insert.params[6], null);
  // payload carries the ids.
  assert.deepEqual(JSON.parse(insert.params[5] as string), { order_id: "o-1" });
});

test("createNotifications: dedupe subject conflicts insert nobody twice", async () => {
  const { client } = fakeClient();
  const spec = { ...SPEC, kind: "low_stock" as const, dedupeSubject: "2026-10-16" };
  const first = await createNotifications(client as never, "t-1", spec, ["u-owner"]);
  const second = await createNotifications(client as never, "t-1", spec, ["u-owner"]);
  assert.deepEqual(first, ["u-owner"]);
  assert.deepEqual(second, []);
});

test("createNotifications: an insert failure is swallowed + rolled back", async () => {
  const { client, calls } = fakeClient({ failInsert: true });
  const created = await createNotifications(client as never, "t-1", SPEC, ["u-owner"]);
  assert.deepEqual(created, []);
  assert.equal(
    calls.some((c) => c.sql.startsWith("ROLLBACK TO SAVEPOINT")),
    true,
  );
});

test("createNotifications: no recipients, no statements", async () => {
  const { client, calls } = fakeClient();
  assert.deepEqual(await createNotifications(client as never, "t-1", SPEC, []), []);
  assert.equal(calls.length, 0);
});

test("notifyRoles: resolves roles, excludes the actor", async () => {
  const { client, calls } = fakeClient();
  const created = await notifyRoles(
    client as never,
    "t-1",
    ["cashier", "owner"],
    SPEC,
    "u-cash",
  );
  assert.deepEqual(created, ["u-owner"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.deepEqual(insert?.params.slice(7), ["u-owner"]);
});

/* --------------------- lifecycle producers ------------------------ */

test("notifyOrderPreparing: cashier role + the order's waiter, actor out, deduped per order", async () => {
  const { client, calls } = fakeClient();
  const args = { orderId: "o-1", orderNumber: 7, actorUserId: "u-kitchen" };
  const first = await notifyOrderPreparing(client as never, "t-1", args);
  assert.deepEqual(first.sort(), ["u-cash", "u-waiter"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "order_preparing");
  assert.equal(insert?.params[6], "order_preparing:o-1");
  // A repeated transition attempt inserts nobody twice.
  const second = await notifyOrderPreparing(client as never, "t-1", args);
  assert.deepEqual(second, []);
});

test("notifyOrderServed: the serving waiter is the actor and drops out", async () => {
  const { client, calls } = fakeClient();
  const created = await notifyOrderServed(client as never, "t-1", {
    orderId: "o-1",
    orderNumber: 7,
    actorUserId: "u-waiter",
  });
  assert.deepEqual(created, ["u-cash"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "order_served");
  assert.equal(insert?.params[6], "order_served:o-1");
});

test("notifyOrderVoided: owner only, actor excluded, void + refund kinds", async () => {
  const { client, calls } = fakeClient();
  const created = await notifyOrderVoided(client as never, "t-1", {
    orderId: "o-1",
    orderNumber: 7,
    voidKind: "void",
    amountPaisa: 38000,
    actorUserId: "u-cash",
  });
  assert.deepEqual(created, ["u-owner"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "order_voided");
  assert.equal(insert?.params[6], "order_voided:o-1");

  const { client: client2, calls: calls2 } = fakeClient();
  const created2 = await notifyOrderVoided(client2 as never, "t-1", {
    orderId: "o-2",
    orderNumber: 8,
    voidKind: "refund",
    amountPaisa: 56000,
    actorUserId: "u-owner", // the owner refunding alerts nobody
  });
  assert.deepEqual(created2, []);
  assert.equal(
    calls2.some((c) => c.sql.includes("INSERT INTO notifications")),
    false,
  );
});

/* ------------------- sound-pass producers (Oct 2026) --------------- */

/** A fake with a supervisor on the roster (the shared fake above
 *  predates the order_paid routing) + a throw-everything mode for
 *  the sabotage tests. Emulates the same three reads + the dedupe
 *  insert as fakeClient. */
function fakeClientV2(opts?: { throwAlways?: boolean }) {
  const calls: FakeCall[] = [];
  const existingDedupe = new Set<string>();
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (opts?.throwAlways) throw new Error("sabotaged");
      if (
        sql.startsWith("SAVEPOINT") ||
        sql.startsWith("RELEASE") ||
        sql.startsWith("ROLLBACK")
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM users u")) {
        return {
          rows: [
            { id: "u-owner", role: "owner" },
            { id: "u-sup", role: "supervisor" },
            { id: "u-cash", role: "cashier" },
            { id: "u-kitchen", role: "kitchen" },
          ],
          rowCount: 4,
        };
      }
      if (sql.includes("FROM orders o")) {
        return {
          rows: [
            {
              created_by: "u-waiter",
              ctx_waiter: "u-waiter",
              session_cashier: "u-cash",
              creator_role: "waiter",
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO notifications")) {
        const [tenantId, , , , , , dedupeKey] = params as string[];
        const userIds = params.slice(7) as string[];
        const created: { user_id: string }[] = [];
        for (const uid of userIds) {
          if (dedupeKey) {
            const key = `${tenantId}|${uid}|${dedupeKey}`;
            if (existingDedupe.has(key)) continue;
            existingDedupe.add(key);
          }
          created.push({ user_id: uid });
        }
        return { rows: created, rowCount: created.length };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
  return { client, calls };
}

test("order_paid: sound is on by default; a per-kind mute silences sound only", () => {
  const p = mergePrefs({});
  assert.deepEqual(prefFor(p, "order_paid"), { toast: true, sound: true });
  const muted = mergePrefs({ kinds: { order_paid: { sound: false } } });
  assert.deepEqual(prefFor(muted, "order_paid"), { toast: true, sound: false });
  // The kind is a valid prefs key (the /account list is catalogue-driven).
  assert.deepEqual(validatePrefsInput({ kinds: { order_paid: { sound: false } } }), {
    muted: false,
    kinds: { order_paid: { toast: true, sound: false } },
  });
  assert.deepEqual(validatePrefsInput({ kinds: { bill_requested: {} } }), {
    muted: false,
    kinds: { bill_requested: { toast: true, sound: true } },
  });
  assert.deepEqual(
    validatePrefsInput({ kinds: { staff_self_order_pending: { toast: false } } }),
    {
      muted: false,
      kinds: { staff_self_order_pending: { toast: false, sound: true } },
    },
  );
});

test("notifyOrderPaid: owner + supervisor hear it; the paying cashier does not", async () => {
  const { client, calls } = fakeClientV2();
  const created = await notifyOrderPaid(client as never, "t-1", {
    orderId: "o-1",
    orderNumber: 7,
    amountPaisa: 543200,
    actorUserId: "u-cash",
  });
  assert.deepEqual(created.sort(), ["u-owner", "u-sup"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "order_paid");
  assert.match(insert?.params[2] as string, /Order #7 paid/);
  assert.match(insert?.params[3] as string, /Rs 5,432/);
  // An event, not a state: no dedupe key — every payment rings.
  assert.equal(insert?.params[6], null);
  assert.deepEqual(JSON.parse(insert?.params[5] as string), {
    order_id: "o-1",
    order_number: 7,
    amount_paisa: 543200,
    offline: false,
  });
});

test("notifyOrderPaid: an owner paying their own order alerts the supervisor only", async () => {
  const { client } = fakeClientV2();
  const created = await notifyOrderPaid(client as never, "t-1", {
    orderId: "o-1",
    orderNumber: 7,
    amountPaisa: 100,
    actorUserId: "u-owner",
  });
  assert.deepEqual(created, ["u-sup"]);
});

test("notifyOrderPaid: offline sales say so in the body", async () => {
  const { client, calls } = fakeClientV2();
  await notifyOrderPaid(client as never, "t-1", {
    orderId: "o-9",
    orderNumber: 9,
    amountPaisa: 25000,
    actorUserId: "u-cash",
    offline: true,
  });
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.match(insert?.params[3] as string, /offline sale/i);
  assert.equal(JSON.parse(insert?.params[5] as string).offline, true);
});

test("notifyBillRequested: the order's session cashier is rung, deduped per order", async () => {
  const { client, calls } = fakeClientV2();
  const args = { orderId: "o-1", orderNumber: 7, actorUserId: "u-waiter" };
  const first = await notifyBillRequested(client as never, "t-1", args);
  assert.deepEqual(first, ["u-cash"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "bill_requested");
  assert.equal(insert?.params[6], "bill_requested:o-1");
  // Toggling the request off and on again never re-rings.
  const second = await notifyBillRequested(client as never, "t-1", args);
  assert.deepEqual(second, []);
});

test("sabotage: a broken notification path never throws into the payment", async () => {
  const { client } = fakeClientV2({ throwAlways: true });
  // The exact guarantee the pay route relies on: the producer
  // resolves [] instead of rejecting, so the sale proceeds.
  assert.deepEqual(
    await notifyOrderPaid(client as never, "t-1", {
      orderId: "o-1",
      orderNumber: 7,
      amountPaisa: 100,
      actorUserId: "u-cash",
    }),
    [],
  );
  assert.deepEqual(
    await notifyBillRequested(client as never, "t-1", {
      orderId: "o-1",
      orderNumber: 7,
      actorUserId: "u-waiter",
    }),
    [],
  );
});

test("notifyLeaveRequested: owner + supervisor learn who asked, requester excluded", async () => {
  // Oct 25 2026: the supervisor may decide a leave too (085), so
  // both deciders hear about it; the bell links to Staff, the one
  // queue both can open.
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyLeaveRequested(client as never, "t-1", {
    leaveId: "l-1",
    userId: "u-waiter",
    fromDate: "2026-10-20",
    toDate: "2026-10-22",
  });
  assert.deepEqual(created.sort(), ["u-owner", "u-supervisor"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "leave_requested");
  assert.match(insert?.params[2] as string, /Ayesha Khan/);
  assert.equal(insert?.params[4], "/staff");
  // Event producer: no dedupe key.
  assert.equal(insert?.params[6], null);
});

test("notifyAdvanceRequested: owner + accountant hear it, supervisor does not (money)", async () => {
  // My Requests (085): money is decided by the finance pair only —
  // the supervisor never approves an advance, so he is never told.
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyAdvanceRequested(client as never, "t-1", {
    requestId: "a-1",
    userId: "u-kitchen",
    amountPaisa: 500000,
  });
  assert.deepEqual(created.sort(), ["u-accountant", "u-owner"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "advance_requested");
  assert.match(insert?.params[2] as string, /Ayesha Khan/);
  assert.equal(insert?.params[4], "/payroll");
  assert.equal(insert?.params[6], null);
});

/* -------------------- stock demand producers ---------------------- */

const DEMAND_USERS = [
  { id: "u-owner", role: "owner" },
  { id: "u-supervisor", role: "supervisor" },
  { id: "u-purchaser", role: "purchaser" },
  { id: "u-accountant", role: "accountant" },
  { id: "u-kitchen", role: "kitchen" },
];

test("notifyStockDemandNew: owner, supervisor, purchaser AND accountant (078) hear a new demand; the requester does not", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandNew(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    requestedBy: "u-kitchen",
    lineCount: 2,
    summary: "Atta 20 kg",
  });
  assert.deepEqual(created.sort(), ["u-accountant", "u-owner", "u-purchaser", "u-supervisor"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "stock_demand_new");
  assert.equal(insert?.params[4], "/demands");
});

test("notifyStockDemandDecided (approved): the requester and the purchaser are told — each at their own screen", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandDecided(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    requestedBy: "u-kitchen",
    outcome: "approved",
    actorId: "u-owner",
  });
  // The producer returns the requester's rows, as before.
  assert.deepEqual(created, ["u-kitchen"]);
  const inserts = calls.filter((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(inserts.length, 2);
  const toPurchaser = inserts.find((c) =>
    (c.params.slice(7) as string[]).includes("u-purchaser"),
  );
  assert.ok(toPurchaser);
  assert.equal(toPurchaser.params[1], "stock_demand_decided");
  assert.equal(toPurchaser.params[4], "/demands");
  const toRequester = inserts.find((c) =>
    (c.params.slice(7) as string[]).includes("u-kitchen"),
  );
  assert.equal(toRequester?.params[4], "/my-section");
});

test("notifyStockDemandDecided (approved): a purchaser who raised the demand is not double-told as buyer", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandDecided(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    requestedBy: "u-purchaser",
    outcome: "approved",
    actorId: "u-owner",
  });
  assert.deepEqual(created, ["u-purchaser"]);
  const inserts = calls.filter((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0]?.params[4], "/my-section");
});

test("notifyStockDemandDecided (adjusted approval, 078): the requester is told exactly what changed, plus the note", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandDecided(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    requestedBy: "u-kitchen",
    outcome: "approved",
    actorId: "u-owner",
    adjustment: {
      actorLabel: "Owner",
      changesText: "Chicken Boneless 10 kg → 8 kg · Cooking Oil — removed (asked 5 l)",
      note: "abhi itna kafi hai",
    },
  });
  assert.deepEqual(created, ["u-kitchen"]);
  const inserts = calls.filter((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(inserts.length, 2);
  const toRequester = inserts.find((c) =>
    (c.params.slice(7) as string[]).includes("u-kitchen"),
  );
  assert.match(toRequester?.params[2] as string, /approved with changes/);
  assert.match(toRequester?.params[3] as string, /Owner changed your demand/);
  assert.match(toRequester?.params[3] as string, /Chicken Boneless 10 kg → 8 kg/);
  assert.match(toRequester?.params[3] as string, /Cooking Oil — removed/);
  assert.match(toRequester?.params[3] as string, /abhi itna kafi hai/);
  // The purchaser copy stays the standard "ready to buy" one — his
  // purchase list carries the asked marks.
  const toPurchaser = inserts.find((c) =>
    (c.params.slice(7) as string[]).includes("u-purchaser"),
  );
  assert.match(toPurchaser?.params[3] as string, /ready to buy/);
});

test("notifyStockDemandDecided (rejected): purchasers are NOT told — there is nothing to buy", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandDecided(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    requestedBy: "u-kitchen",
    outcome: "rejected",
    rejectReason: "Already ordered yesterday",
    actorId: "u-owner",
  });
  assert.deepEqual(created, ["u-kitchen"]);
  const inserts = calls.filter((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(inserts.length, 1);
});

test("notifyStockDemandReceived: owner + supervisor hear the purchaser brought the goods in", async () => {
  const { client, calls } = fakeClient({ users: DEMAND_USERS });
  const created = await notifyStockDemandReceived(client as never, "t-1", {
    demandId: "d-1",
    sectionName: "Tandoor",
    summary: "Atta 20 kg",
    receivedById: "u-purchaser",
    receivedByName: "Bilal Ahmed",
  });
  assert.deepEqual(created.sort(), ["u-owner", "u-supervisor"]);
  const insert = calls.find((c) => c.sql.includes("INSERT INTO notifications"));
  assert.equal(insert?.params[1], "stock_demand_decided");
  assert.equal(insert?.params[4], "/demands");
  assert.match(insert?.params[3] as string, /Bilal Ahmed/);
});

/* ------------- retail prefs list (audit fix, Dec 6 2026) ------------- */

test("retail-family tenants see only retail-relevant kinds on the prefs list", () => {
  for (const type of ["retail", "bakery", "department_store"]) {
    assert.deepEqual(
      notificationKindsForBusinessType(type),
      RETAIL_NOTIFICATION_KINDS,
      type,
    );
  }
  // No restaurant-lifecycle kind may leak into the retail list.
  for (const kind of [
    "online_order",
    "kds_new",
    "order_preparing",
    "order_ready",
    "order_served",
    "order_paid",
    "bill_requested",
    "staff_self_order_pending",
    "staff_self_order_decided",
    "rider_update",
    "reservation_new",
    "reservation_soon",
    "feedback_new",
    "order_voided",
    "order_refunded",
    "owner_khata_charged",
    "stock_demand_new",
    "stock_demand_decided",
  ] as const) {
    assert.ok(
      !(RETAIL_NOTIFICATION_KINDS as readonly string[]).includes(kind),
      kind,
    );
  }
  // Every retail kind is a real kind with simple-English copy.
  for (const kind of RETAIL_NOTIFICATION_KINDS) {
    assert.ok(NOTIFICATION_KINDS.includes(kind), kind);
    assert.ok(!/khata/i.test(NOTIFICATION_KIND_META[kind].label), kind);
  }
});

test("explicit restaurant / desi keep the full kind list; unknown gets the retail set", () => {
  for (const type of ["restaurant", "desi_restaurant"]) {
    assert.deepEqual(
      notificationKindsForBusinessType(type),
      NOTIFICATION_KINDS,
      String(type),
    );
  }
  // Owner Dec 18, 2026: a counter whose /api/me had not answered
  // (business type unknown) saw kitchen-ticket kinds on the Cash &
  // Carry account page. Unknown names no restaurant lifecycle.
  for (const type of [null, undefined, "bogus"]) {
    assert.deepEqual(
      notificationKindsForBusinessType(type),
      RETAIL_NOTIFICATION_KINDS,
      String(type),
    );
  }
});

/* ------------- expiring_soon (Dec 8 2026, owner expiry alerts) ------------- */

test("expiring_soon: a real kind, retail-visible, toast + sound on by default", () => {
  assert.ok(isNotificationKind("expiring_soon"));
  assert.ok(
    (RETAIL_NOTIFICATION_KINDS as readonly string[]).includes("expiring_soon"),
  );
  assert.equal(NOTIFICATION_KIND_META.expiring_soon.label, "Items expiring soon");
  assert.equal(NOTIFICATION_KIND_META.expiring_soon.tone, "amber");
  assert.equal(soundForKind("expiring_soon"), "warn");
  // Absent from stored prefs = toast + sound on (the owner hears
  // the alert the first day it exists, with no setup).
  assert.deepEqual(prefFor(defaultPrefs(), "expiring_soon"), {
    toast: true,
    sound: true,
  });
});
