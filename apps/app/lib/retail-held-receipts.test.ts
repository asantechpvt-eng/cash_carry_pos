// Server-shared receipt holding (Candela final, 179) — node --test.
// The store functions only use client.query, so the tests run them
// against a small in-memory fake instead of a database: cap-409,
// create/list/delete round-trip with the full C5 bill payload,
// tenant isolation, and the client merge (server + pending-local,
// cap math) as pure functions.
// Run: node --test lib/retail-held-receipts.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import {
  HELD_RECEIPT_CAP,
  canHoldMore,
  countHeldReceipts,
  createHeldReceipt,
  deleteHeldReceipt,
  listHeldReceipts,
  mergeHeldEntries,
  parseHeldBill,
  splitKnownServerHolds,
  type KnownServerHold,
  type ServerHeldReceipt,
} from "./retail-held-receipts.ts";

const TENANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_TENANT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

interface StoredHold {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  held_by: string | null;
  device_key: string | null;
  bill: Record<string, unknown>;
  created_at: string;
}

let seq = 0;

class FakeClient {
  holds: StoredHold[] = [];
  inserts = 0;
  locks = 0;
  // (252) Owner held-bill close-block setting per tenant;
  // absent = no settings row (reads OFF since 255: close allowed).
  blockCloseSetting = new Map<string, boolean | null>();

  async query(sql: string, params: unknown[] = []) {
    if (sql.includes("pg_advisory_xact_lock")) {
      this.locks += 1;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM tenant_settings")) {
      if (!this.blockCloseSetting.has(params[0] as string)) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [
          {
            retail_block_close_with_held_bills: this.blockCloseSetting.get(
              params[0] as string,
            ),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes("count(*)")) {
      const n = this.holds.filter((h) => h.tenant_id === params[0]).length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO retail_held_receipts")) {
      // (181) ON CONFLICT (tenant_id, bill_id) DO NOTHING: a retry
      // of a hold that already exists inserts nothing and returns
      // no rows — the store re-reads and returns the existing row.
      const bill = JSON.parse(params[4] as string) as Record<string, unknown>;
      const clash = this.holds.some(
        (h) => h.tenant_id === params[0] && h.bill.id === bill.id,
      );
      if (clash) return { rows: [], rowCount: 0 };
      this.inserts += 1;
      const hold: StoredHold = {
        id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
        tenant_id: params[0] as string,
        branch_id: params[1] as string | null,
        held_by: params[2] as string | null,
        device_key: params[3] as string | null,
        bill,
        created_at: new Date(Date.now() + seq * 1000).toISOString(),
      };
      this.holds.push(hold);
      return {
        rows: [
          {
            id: hold.id,
            bill: hold.bill,
            held_by: hold.held_by,
            device_key: hold.device_key,
            created_at: hold.created_at,
          },
        ],
        rowCount: 1,
      };
    }
    // DELETE must be checked before the list branch: the DELETE
    // statement also contains "FROM retail_held_receipts".
    // (181) RETURNING id: the deleted row comes back, like the
    // real DELETE ... RETURNING the claim relies on.
    if (sql.includes("DELETE FROM retail_held_receipts")) {
      const deleted = this.holds.filter(
        (h) => h.tenant_id === params[0] && h.id === params[1],
      );
      this.holds = this.holds.filter(
        (h) => !(h.tenant_id === params[0] && h.id === params[1]),
      );
      return {
        rows: deleted.map((h) => ({ id: h.id })),
        rowCount: deleted.length,
      };
    }
    if (sql.includes("FROM retail_held_receipts")) {
      // (181) The dedup lookup filters by bill_id too.
      const rows = this.holds
        .filter((h) => h.tenant_id === params[0])
        .filter((h) => !sql.includes("bill_id") || h.bill.id === params[1])
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .map((h) => ({
          id: h.id,
          bill: h.bill,
          held_by: h.held_by,
          device_key: h.device_key,
          created_at: h.created_at,
        }));
      return { rows, rowCount: rows.length };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  }
}

const fake = () => new FakeClient() as unknown as PoolClient;

/** A full HeldBill — every C5 field a resume must get back. */
function fullBill(id = "bill-1"): Record<string, unknown> {
  return {
    id,
    savedAt: "2026-11-24T10:00:00.000Z",
    lines: [
      {
        productId: "11111111-1111-4111-8111-111111111111",
        name: "Sugar 1kg",
        unitName: "Pkt",
        baseUnit: "Pkt",
        unitPricePaisa: 14500,
        qty: 2,
        discountPercent: 5,
        priceOverridePaisa: null,
      },
      {
        productId: "22222222-2222-4222-8222-222222222222",
        name: "Rice 5kg",
        unitName: "Bag",
        baseUnit: "Bag",
        unitPricePaisa: 36000,
        qty: 1,
        discountPercent: 0,
        priceOverridePaisa: 35000,
      },
    ],
    discountInput: "100",
    discountMode: "rupees",
    counterNo: 2,
    customer: { id: "c1", name: "Ahmed", phone: "03001234567" },
    rateMode: "wholesale",
    tender: "card",
    paymentStatus: "partial",
    givenRupees: "500",
    salespersonId: "sp-1",
    salesperson: "Bilal",
    paymentBankId: "bank-1",
    additionalNote: "Deliver after 5pm",
    receiptAdjustmentInput: "-10",
    receiptAdjustmentNote: "Round off",
    receiptType: "duplicate",
    receiptCopies: 3,
    printStickers: true,
    couponCode: "WELCOME10",
  };
}

test("parse: coupon code rides the hold; an over-long code is capped at 40 (190)", () => {
  const withCoupon = parseHeldBill({ ...fullBill(), couponCode: "EID50" });
  assert.ok("bill" in withCoupon);
  assert.equal(withCoupon.bill.couponCode, "EID50");
  const tooLong = parseHeldBill({ ...fullBill(), couponCode: "X".repeat(41) });
  assert.ok("bill" in tooLong);
  assert.equal(String(tooLong.bill.couponCode).length, 40);
  const none = parseHeldBill({ ...fullBill(), couponCode: null });
  assert.ok("bill" in none);
  assert.equal(none.bill.couponCode, undefined);
});

test("parse: a full C5 bill round-trips every field", () => {
  const parsed = parseHeldBill(fullBill());
  assert.ok("bill" in parsed);
  assert.deepEqual(parsed.bill, fullBill());
});

test("parse: an old bill without the C5 fields gets the same defaults as readHeld", () => {
  const parsed = parseHeldBill({
    id: "old-1",
    lines: [{ productId: "p1", qty: 1, unitPricePaisa: 100 }],
  });
  assert.ok("bill" in parsed);
  assert.equal(parsed.bill.discountInput, "");
  assert.equal(parsed.bill.discountMode, "rupees");
  assert.equal(parsed.bill.counterNo, 1);
  assert.equal(parsed.bill.customer, null);
  // (Nov 30: Auto removed.) No rateMode + no customer = Retail,
  // the toggle's default.
  assert.equal(parsed.bill.rateMode, "retail");
  assert.equal(parsed.bill.tender, "cash");
  assert.equal(parsed.bill.paymentStatus, "paid");
  assert.equal(parsed.bill.receiptType, "primary");
  assert.equal(parsed.bill.receiptCopies, undefined);
  assert.deepEqual(parsed.bill.lines, [
    { productId: "p1", qty: 1, unitPricePaisa: 100, discountPercent: 0, priceOverridePaisa: null },
  ]);
});

test("parse: a legacy auto rate resolves from the bill's customer (Nov 30 Auto removal)", () => {
  const lines = [{ productId: "p1", qty: 1, unitPricePaisa: 100 }];
  // Legacy "auto" + wholesale customer -> wholesale (what Auto
  // resolved to).
  const wholesale = parseHeldBill({
    id: "legacy-1",
    lines,
    rateMode: "auto",
    customer: { id: "c1", name: "Bilal", phone: "0300", customer_type: "wholesale" },
  });
  assert.ok("bill" in wholesale);
  assert.equal(wholesale.bill.rateMode, "wholesale");
  // Legacy "auto" + retail customer (or none) -> retail.
  const retail = parseHeldBill({
    id: "legacy-2",
    lines,
    rateMode: "auto",
    customer: { id: "c2", name: "Ahmed", phone: "0300", customer_type: "retail" },
  });
  assert.ok("bill" in retail);
  assert.equal(retail.bill.rateMode, "retail");
  // An explicit pin always wins over the customer.
  const pinned = parseHeldBill({
    id: "legacy-3",
    lines,
    rateMode: "retail",
    customer: { id: "c1", name: "Bilal", phone: "0300", customer_type: "wholesale" },
  });
  assert.ok("bill" in pinned);
  assert.equal(pinned.bill.rateMode, "retail");
});

test("parse: empty lines, a line without a product, qty 0 and a negative price are refused", () => {
  assert.deepEqual(parseHeldBill({ id: "x", lines: [] }), {
    error: "A held bill needs at least one line",
  });
  assert.deepEqual(parseHeldBill({ id: "x", lines: [{ qty: 1, unitPricePaisa: 1 }] }), {
    error: "Each held line needs a product",
  });
  assert.deepEqual(
    parseHeldBill({ id: "x", lines: [{ productId: "p", qty: 0, unitPricePaisa: 1 }] }),
    { error: "Each held line needs a quantity other than 0" },
  );
  assert.deepEqual(
    parseHeldBill({ id: "x", lines: [{ productId: "p", qty: 1, unitPricePaisa: -5 }] }),
    { error: "Each held line needs a price in paisa" },
  );
  assert.deepEqual(parseHeldBill(null), { error: "bill must be an object" });
  assert.deepEqual(parseHeldBill({ lines: [{ productId: "p", qty: 1, unitPricePaisa: 1 }] }), {
    error: "bill id is required",
  });
});

test("create + list: round-trip keeps the full bill, newest first", async () => {
  const client = fake();
  const first = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in first);
  assert.equal(first.hold.deviceKey, "counter-a");
  assert.deepEqual(first.hold.bill, fullBill("bill-1"));
  const second = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-b",
    bill: fullBill("bill-2"),
  });
  assert.ok("hold" in second);
  const listed = await listHeldReceipts(client, TENANT);
  assert.equal(listed.length, 2);
  // Newest first — bill-2 was held after bill-1.
  assert.deepEqual(listed[0].bill, fullBill("bill-2"));
  assert.deepEqual(listed[1].bill, fullBill("bill-1"));
  assert.equal(await countHeldReceipts(client, TENANT), 2);
});

test("cap: the sixth hold is a 409 with a plain message and nothing is inserted (cap 5, Nov 30)", async () => {
  const client = fake();
  for (const id of ["bill-1", "bill-2", "bill-3", "bill-4", "bill-5"]) {
    const out = await createHeldReceipt(client, {
      tenantId: TENANT,
      branchId: null,
      heldBy: USER,
      deviceKey: "counter-a",
      bill: fullBill(id),
    });
    assert.ok("hold" in out);
  }
  const sixth = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-b",
    bill: fullBill("bill-6"),
  });
  assert.deepEqual(sixth, {
    error: "Only 5 bills can be held at a time — resume or discard one first.",
    status: 409,
  });
  assert.equal((client as unknown as FakeClient).inserts, 5);
  // Every create, including the refused sixth, takes the tenant
  // lock before counting, so concurrent counters cannot both pass.
  assert.equal((client as unknown as FakeClient).locks, 6);
  assert.equal(await countHeldReceipts(client, TENANT), 5);
  assert.equal(HELD_RECEIPT_CAP, 5); // owner Nov 30: 5 (was Candela's 2)
});

test("dedup (181): a second create with the same bill id returns the existing row, no second row", async () => {
  const client = fake();
  const first = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in first);
  // The retry: same bill id, as if the first POST's response was
  // lost mid-flight and syncHolds pushed the pending local hold.
  const retry = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in retry);
  assert.equal(retry.hold.id, first.hold.id);
  assert.equal(retry.existing, true);
  assert.equal(await countHeldReceipts(client, TENANT), 1);
  assert.equal((client as unknown as FakeClient).inserts, 1);
});

test("dedup (181): the retry does not 409 when the server is already full", async () => {
  const client = fake();
  for (const id of ["bill-1", "bill-2"]) {
    const out = await createHeldReceipt(client, {
      tenantId: TENANT,
      branchId: null,
      heldBy: USER,
      deviceKey: "counter-a",
      bill: fullBill(id),
    });
    assert.ok("hold" in out);
  }
  // bill-1's retry must return its row, not 409: the row it is
  // retrying is the one filling the slot.
  const retry = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in retry);
  assert.equal(retry.existing, true);
  assert.equal(await countHeldReceipts(client, TENANT), 2);
});

test("dedup (181): the same bill id on another tenant is a different hold", async () => {
  const client = fake();
  const first = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in first);
  // Same bill id, different tenant: the (tenant_id, bill_id) key
  // keeps them apart — no cross-tenant dedup, no leak.
  const other = await createHeldReceipt(client, {
    tenantId: OTHER_TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-b",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in other);
  assert.notEqual(other.hold.id, first.hold.id);
  assert.equal(other.existing, undefined);
  assert.equal(await countHeldReceipts(client, TENANT), 1);
  assert.equal(await countHeldReceipts(client, OTHER_TENANT), 1);
});

test("delete: own tenant's hold deletes; another tenant's id deletes nothing (404 upstream)", async () => {
  const client = fake();
  const created = await createHeldReceipt(client, {
    tenantId: TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-a",
    bill: fullBill("bill-1"),
  });
  assert.ok("hold" in created);
  // Another tenant asking to delete this tenant's hold: nothing happens.
  assert.equal(await deleteHeldReceipt(client, OTHER_TENANT, created.hold.id), false);
  assert.equal(await countHeldReceipts(client, TENANT), 1);
  // The owning tenant deletes it.
  assert.equal(await deleteHeldReceipt(client, TENANT, created.hold.id), true);
  assert.equal(await countHeldReceipts(client, TENANT), 0);
  // Deleting again is a no-op (already gone).
  assert.equal(await deleteHeldReceipt(client, TENANT, created.hold.id), false);
  // And a tenant never sees another tenant's holds in its list.
  assert.deepEqual(await listHeldReceipts(client, OTHER_TENANT), []);
});

function serverHold(bill: Record<string, unknown>, id = `srv-${bill.id as string}`): ServerHeldReceipt {
  return {
    id,
    bill,
    heldBy: USER,
    deviceKey: "counter-a",
    createdAt: "2026-11-24T10:00:00.000Z",
  };
}

test("merge: server holds first, then pending local holds; a pushed local hold is not shown twice", () => {
  const server = [serverHold(fullBill("bill-1")), serverHold(fullBill("bill-2"))];
  const local = [
    { id: "bill-2", savedAt: "2026-11-24T09:00:00.000Z" }, // push already landed
    { id: "bill-3", savedAt: "2026-11-24T09:30:00.000Z" }, // still pending
  ];
  const merged = mergeHeldEntries(server, local);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].serverId, "srv-bill-1");
  assert.equal(merged[0].pendingSync, false);
  assert.equal(merged[1].serverId, "srv-bill-2");
  assert.equal(merged[2].bill.id, "bill-3");
  assert.equal(merged[2].serverId, null);
  assert.equal(merged[2].pendingSync, true);
});

test("merge: a known-server hold missing from the GET list survives, newest first", () => {
  // The drive case (run 2): the hold was POSTed while the mount-time
  // sync's GET was still in flight, so the GET snapshot predates it.
  // The strip must keep showing [1/2] instead of dropping to [0/2].
  const server: ServerHeldReceipt[] = [];
  const known = [serverHold(fullBill("bill-9"), "srv-bill-9")];
  const merged = mergeHeldEntries(server, [], known);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].bill.id, "bill-9");
  assert.equal(merged[0].serverId, "srv-bill-9");
  assert.equal(merged[0].pendingSync, false);
});

test("merge: a known-server hold already in the GET list is not duplicated; a discarded hold stays absent", () => {
  const server = [serverHold(fullBill("bill-1"))];
  const known = [serverHold(fullBill("bill-1"), "srv-bill-1")];
  const merged = mergeHeldEntries(server, [], known);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].serverId, "srv-bill-1");
  // A hold the strip no longer knows (resumed/discarded) is absent.
  const merged2 = mergeHeldEntries(server, [], []);
  assert.equal(merged2.length, 1);
  assert.equal(merged2[0].bill.id, "bill-1");
});

test("merge: an empty server list leaves the local holds untouched; cap math counts server + pending", () => {
  const merged = mergeHeldEntries([], [{ id: "bill-1", savedAt: "" }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].pendingSync, true);
  assert.equal(canHoldMore(0), true);
  assert.equal(canHoldMore(4), true);
  assert.equal(canHoldMore(5), false);
  assert.equal(canHoldMore(6), false);
});

function knownHold(billId: string, createdAtMs: number): KnownServerHold {
  return {
    receipt: serverHold(fullBill(billId), `srv-${billId}`),
    createdAtMs,
  };
}

test("split: a hold created after the GET was sent is forced in; one created before it and absent is pruned", () => {
  // The drive case (runs 2-3): the mount GET was sent at t=1000 and
  // was still in flight when the hold POST returned at t=1500, so
  // the snapshot predates the hold — it must be forced into the
  // strip, or the strip drops to [0/2] while the server row exists.
  const getSentAtMs = 1000;
  const known = [
    knownHold("bill-new", 1500),
    knownHold("bill-gone", 500),
  ];
  const { kept, force } = splitKnownServerHolds(known, [], getSentAtMs);
  assert.equal(force.length, 1);
  assert.equal((force[0].bill as { id: string }).id, "bill-new");
  // bill-gone was created before the GET was sent and is still
  // absent: another counter resumed/discarded it — prune it, never
  // resurrect it (a resurrected hold could be sold twice).
  assert.equal(kept.length, 1);
  assert.equal((kept[0].receipt.bill as { id: string }).id, "bill-new");
});

test("split: a hold already in the GET list is kept but not forced; an empty known list forces nothing", () => {
  const getSentAtMs = 1000;
  const server = [serverHold(fullBill("bill-1"))];
  const { kept, force } = splitKnownServerHolds(
    [knownHold("bill-1", 500)],
    server,
    getSentAtMs,
  );
  assert.equal(kept.length, 1);
  assert.equal(force.length, 0);
  const empty = splitKnownServerHolds([], server, getSentAtMs);
  assert.equal(empty.kept.length, 0);
  assert.equal(empty.force.length, 0);
});

// --- Client wiring (source markers, KKR style) ---------------------
// The browser behaviour itself (two devices, offline queue) needs a
// live drive; these markers pin the wiring that makes it possible:
// holdCurrent posts server-first, syncHolds runs on load + online,
// resume/discard delete the server row, and the Candela labels are
// unchanged.
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const holdsRoute = read("../app/api/retail/counter/holds/route.ts");
const holdsDeleteRoute = read("../app/api/retail/counter/holds/[id]/route.ts");

test("client: holdCurrent tries the server first, falls back to a pending-sync local hold", () => {
  const holdBlock = counterApp.slice(
    counterApp.indexOf("const holdCurrent"),
    counterApp.indexOf("const resumeHeld"),
  );
  assert.ok(
    holdBlock.includes('fetch("/api/retail/counter/holds", {'),
    "holdCurrent must POST the hold to the server first",
  );
  assert.ok(
    holdBlock.includes("pendingSync: true"),
    "the offline fallback must mark the local hold pending-sync",
  );
  assert.ok(
    holdBlock.includes("res.status === 409"),
    "a full server must refuse plainly (409) instead of growing the strip",
  );
  assert.ok(
    holdBlock.includes("res.status === 201"),
    "a 201 must land the hold as a server entry, not a local one",
  );
  assert.ok(
    holdBlock.includes("res.status === 200"),
    "a 200 is a deduped retry (181) — the existing row counts as held, exactly like a 201",
  );
});

test("client: server holds sync on load and on the online event; pending locals are pushed cap-aware", () => {
  assert.ok(
    counterApp.includes('window.addEventListener("online", onOnline)'),
    "coming back online must re-sync the holds",
  );
  assert.ok(
    counterApp.includes("canHoldMore(server.length + pushedIds.size)"),
    "the push must stop when the server is already full",
  );
  assert.ok(
    counterApp.includes("mergeHeldEntries("),
    "the strip must merge server holds with pending local holds",
  );
});

test("client: known-server holds come from a synchronously-updated ref, never the render-lagged heldRef", () => {
  // e2d261de read heldRef for known-server — but heldRef only
  // updates on render, so a merge running between a hold's POST
  // and the next render read it stale and dropped the just-made
  // hold to [0/2] (drive runs 2-3). The merge must read
  // serverHeldRef, updated in the same block as setHeld.
  assert.ok(
    counterApp.includes("serverHeldRef"),
    "the counter must track its own server holds in a sync ref",
  );
  assert.ok(
    counterApp.includes("splitKnownServerHolds("),
    "the sync merge must split known-server holds by GET send time",
  );
  const holdBlock = counterApp.slice(
    counterApp.indexOf("const holdCurrent"),
    counterApp.indexOf("const resumeHeld"),
  );
  assert.ok(
    holdBlock.includes("serverHeldRef.current = ["),
    "holdCurrent must record the 201 hold in the sync ref at once",
  );
  assert.ok(
    !counterApp.includes("heldRef.current\n      .filter((b) => b.serverId)"),
    "the merge must no longer derive known-server from heldRef",
  );
  for (const name of ["const resumeHeld", "const discardHeld"]) {
    const block = counterApp.slice(
      counterApp.indexOf(name),
      counterApp.indexOf(name) + 4000,
    );
    assert.ok(
      block.includes("serverHeldRef.current = serverHeldRef.current.filter("),
      `${name} must remove the hold from the sync ref at once (no resurrection)`,
    );
  }
});

test("client (181): resume/discard claim the server hold atomically — a hold already gone elsewhere is never restored", () => {
  // The DELETE is the claim: resume/discard must call
  // claimServerHold BEFORE restoring, and resume must show the
  // plain "already resumed on another counter" notice on the gone
  // path instead of restoring a dead hold (two counters must never
  // resume the same held bill).
  assert.ok(
    counterApp.includes("const claimServerHold"),
    "the atomic claim helper must exist",
  );
  const claimBlock = counterApp.slice(
    counterApp.indexOf("const claimServerHold"),
    counterApp.indexOf("const resumeHeld"),
  );
  assert.ok(
    claimBlock.includes('method: "DELETE"'),
    "the claim must DELETE the server row",
  );
  assert.ok(
    claimBlock.includes("res.status === 404"),
    "a 404 on the claim means the hold is already gone",
  );
  const resumeBlock = counterApp.slice(
    counterApp.indexOf("const resumeHeld"),
    counterApp.indexOf("const discardHeld"),
  );
  assert.ok(
    resumeBlock.includes("await claimServerHold(bill.serverId)"),
    "resume must claim the server hold before restoring it",
  );
  assert.ok(
    resumeBlock.indexOf("await claimServerHold(bill.serverId)") <
      resumeBlock.indexOf("setLines(repriced)"),
    "the claim must come before the restore — never restore first and delete after",
  );
  assert.ok(
    resumeBlock.includes("already resumed on another counter"),
    "the gone path must say so plainly and never restore the bill",
  );
  assert.ok(
    !resumeBlock.includes("void fetch(`/api/retail/counter/holds/"),
    "resume must not fire-and-forget a second DELETE — the claim already deleted the row",
  );
  const discardBlock = counterApp.slice(
    counterApp.indexOf("const discardHeld"),
    counterApp.indexOf("const billBody"),
  );
  assert.ok(
    discardBlock.includes("await claimServerHold(bill.serverId)"),
    "discard must claim the server hold too",
  );
  assert.ok(
    !discardBlock.includes("void fetch(`/api/retail/counter/holds/"),
    "discard must not fire-and-forget a second DELETE either",
  );
  assert.ok(
    counterApp.includes("bills.filter((b) => !b.serverId)"),
    "writeHeld must persist only local holds — never a server hold",
  );
});

test("client: labels — Holding [n / 5], Hold, Retrieve (Nov 30 owner order)", () => {
  // (Naming sweep) The old "Tr. Pending" / "Tr. Retrieve" labels
  // are gone: Candela's function bar says Hold / Retrieve, and the
  // strip count carries spaces, [0 / 2].
  assert.ok(classic.includes(">Holding<") || classic.includes("\"Holding\""), "the short strip label");
  assert.ok(classic.includes("[{held.length} / 5]"), "the [n / 5] count stays");
  assert.ok(
    !classic.includes("Tr. Pending"),
    "the old Tr. Pending label is gone — Candela says Hold",
  );
  assert.ok(
    !classic.includes("Tr. Retrieve"),
    "the old Tr. Retrieve label is gone — Candela says Retrieve",
  );
});

test("api: holds routes gate like the counter route and enforce the cap server-side", () => {
  for (const src of [holdsRoute, holdsDeleteRoute]) {
    assert.ok(
      src.includes('requireFeature(session, "retail_counter")'),
      "holds routes must use the counter feature gate, like the counter route",
    );
    assert.ok(
      src.includes('requireRetailModule(session, "counter")'),
      "holds routes must use the counter module gate",
    );
  }
  assert.ok(
    holdsRoute.includes("HELD_RECEIPT_CAP") || holdsRoute.includes("createHeldReceipt"),
    "POST must go through the store that enforces the cap",
  );
  assert.ok(
    holdsDeleteRoute.includes("deleteHeldReceipt"),
    "DELETE must go through the tenant-scoped store delete",
  );
  // pgErrorResponse returns null for unmapped errors — returning it
  // directly widens the handler's return type to include null, and
  // Next 16's generated route validator (RouteHandlerConfig) fails
  // the production build with TS2344. Map-or-rethrow, like the
  // salespersons route.
  for (const src of [holdsRoute, holdsDeleteRoute]) {
    assert.ok(
      !src.includes("return pgErrorResponse(err);"),
      "a holds handler must never return pgErrorResponse directly (null widens the route type)",
    );
    assert.ok(
      src.includes("if (mapped) return mapped;"),
      "a holds handler must map-or-rethrow pg errors",
    );
  }
});

// --- Shift Close block (owner Dec 19, 2026) ----------------------
// "Koi bhi bill pending mein para ho to shift close na ho sake":
// 2 held bills pending -> close refused 409 with the count;
// clear them (resume/discard deletes the rows) -> close allowed.
// The guard sits in submitCashCount, the one chokepoint the easy
// close, blind close, pending-day settle and drawer note share.
import {
  HeldBillsPendingError,
  assertNoHeldBillsForShiftClose,
  heldBillsShiftCloseMessage,
} from "./retail-held-receipts.ts";

test("shift close: 2 pending held bills block with count; cleared bills let it close", async () => {
  const client = fake() as unknown as FakeClient;
  // Owner switched the block ON in Settings (default is OFF, 255).
  client.blockCloseSetting.set(TENANT, true);
  for (const id of ["bill-1", "bill-2"]) {
    const out = await createHeldReceipt(client, {
      tenantId: TENANT,
      branchId: null,
      heldBy: USER,
      deviceKey: "counter-a",
      bill: fullBill(id),
    });
    assert.ok("hold" in out);
  }
  await assert.rejects(
    assertNoHeldBillsForShiftClose(client, TENANT),
    (err: unknown) => {
      assert.ok(err instanceof HeldBillsPendingError);
      assert.equal(err.status, 409);
      assert.equal(err.heldBillsPending, 2);
      assert.equal(
        err.message,
        "2 held bills are still pending. Clear them first (Alt+T — resume or discard), then close the shift.",
      );
      assert.deepEqual(err.payload, {
        error: err.message,
        held_bills_pending: 2,
      });
      return true;
    },
  );
  // Blocked close never deletes the held bills.
  assert.equal(await countHeldReceipts(client, TENANT), 2);
  // Cashier clears both (resume/discard claim deletes the rows).
  for (const hold of await listHeldReceipts(client, TENANT)) {
    assert.equal(await deleteHeldReceipt(client, TENANT, hold.id), true);
  }
  await assertNoHeldBillsForShiftClose(client, TENANT);
  // Another tenant's pending bill never blocks this shop.
  const other = await createHeldReceipt(client, {
    tenantId: OTHER_TENANT,
    branchId: null,
    heldBy: USER,
    deviceKey: "counter-b",
    bill: fullBill("bill-other"),
  });
  assert.ok("hold" in other);
  await assertNoHeldBillsForShiftClose(client, TENANT);
  assert.equal(
    heldBillsShiftCloseMessage(1),
    "1 held bill is still pending. Clear it first (Alt+T — resume or discard), then close the shift.",
  );
});

test("owner setting OFF: close allowed with 2 pending, holds stay safe; ON again blocks", async () => {
  const client = fake() as unknown as FakeClient;
  const pool = client as unknown as PoolClient;
  for (const id of ["bill-1", "bill-2"]) {
    const out = await createHeldReceipt(pool, {
      tenantId: TENANT,
      branchId: null,
      heldBy: USER,
      deviceKey: "counter-a",
      bill: fullBill(id),
    });
    assert.ok("hold" in out);
  }
  // Default (no settings row) allows the close (255); holds stay.
  await assertNoHeldBillsForShiftClose(pool, TENANT);
  assert.equal(await countHeldReceipts(pool, TENANT), 2);
  // NULL (never set) also allows.
  client.blockCloseSetting.set(TENANT, null);
  await assertNoHeldBillsForShiftClose(pool, TENANT);
  assert.equal(await countHeldReceipts(pool, TENANT), 2);
  // Owner turns the block OFF: close allowed, holds untouched.
  client.blockCloseSetting.set(TENANT, false);
  await assertNoHeldBillsForShiftClose(pool, TENANT);
  assert.equal(await countHeldReceipts(pool, TENANT), 2);
  assert.equal((await listHeldReceipts(pool, TENANT)).length, 2);
  // Another tenant turning it OFF never unblocks this shop.
  client.blockCloseSetting.set(TENANT, true);
  client.blockCloseSetting.set(OTHER_TENANT, false);
  await assert.rejects(
    assertNoHeldBillsForShiftClose(pool, TENANT),
    (err: unknown) =>
      err instanceof HeldBillsPendingError && err.heldBillsPending === 2,
  );
  // Clear the holds, close allowed again with the block ON.
  for (const hold of await listHeldReceipts(pool, TENANT)) {
    assert.equal(await deleteHeldReceipt(pool, TENANT, hold.id), true);
  }
  await assertNoHeldBillsForShiftClose(pool, TENANT);
});

test("shift close wiring: guard at the submitCashCount chokepoint, both routes 409, UI banner + Alt+T", () => {
  const store = read("./retail-cash-counts-store.ts");
  assert.ok(
    store.includes("await assertNoHeldBillsForShiftClose(client, tenantId)"),
    "counted submit (the shift close) must run the held-bills guard",
  );
  assert.ok(
    store.includes("if (input.counted_cash_paisa !== null)"),
    "float-only session open must stay allowed — only a counted close blocks",
  );
  for (const route of [
    "../app/api/retail/day-close/close/route.ts",
    "../app/api/retail/day-close/cash-counts/route.ts",
  ]) {
    const src = read(route);
    assert.ok(
      src.includes("err instanceof HeldBillsPendingError"),
      `${route} must answer the guard as a plain 409, never a 500`,
    );
  }
  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.ok(easy.includes("HeldBillsBlockBanner"), "Shift Close screen shows the pending count up front");
  assert.ok(easy.includes("Open held bills (Alt+T)"), "direct Alt+T path from the close popup");
  assert.ok(
    easy.includes("disabled={busy || heldBlocking}"),
    "Shift Close / counted submit buttons stay disabled while the block is ON and bills are pending",
  );
  assert.ok(
    easy.includes("block_close_with_held_bills"),
    "close screens read the owner setting, never block an allowed close",
  );
  assert.ok(
    easy.includes("will stay pending after this close"),
    "setting OFF shows plainly that held bills stay pending and safe",
  );
  const settingsUi = read("../app/retail/settings/RetailSettingsApp.tsx");
  assert.ok(
    settingsUi.includes("Block Shift/Day Close with pending held bills (owner only)"),
    "Settings toggle with the plain English name",
  );
  const cashRoute = read("../app/api/retail/settings/cash/route.ts");
  assert.ok(
    cashRoute.includes("Only the owner can change the held bill close setting."),
    "counter/supervisor direct API change is refused 403",
  );
  const migration = read(
    "../../../infra/db/init/255_retail_hold_close_allow_default.sql",
  );
  assert.ok(
    migration.includes("SET DEFAULT false"),
    "migration 255 defaults the block OFF (close allowed)",
  );
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(
    counter.includes("heldBillsPending={held.length}"),
    "till popup counts server + device-local holds",
  );
});
