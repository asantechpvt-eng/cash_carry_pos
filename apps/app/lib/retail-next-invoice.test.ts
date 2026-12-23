// Next invoice number on the till (owner Dec 22, 2026): the
// running invoice number shows beside the Customer button,
// Classic + Cards, owner and counter. It must be the EXACT
// next number for that branch+counter — the same MAX+1 the
// sale transaction assigns — refreshed after sale / hold /
// retrieve / return / session change, never guessed
// client-side, never another counter's number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import {
  nextInvoiceForScope,
  nextInvoiceLabel,
  parseNextInvoiceState,
} from "./retail-next-invoice.ts";
import { fetchNextRetailInvoiceNo } from "./retail-sale-store.ts";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

// --- The server read is the sale's own numbering expression ---

test("fetchNextRetailInvoiceNo reads MAX(invoice_no)+1 per tenant+branch+counter+series", async () => {
  const calls: { text: string; params: unknown[] }[] = [];
  // Two counters on Branch 1, one on Branch 2: each scope has
  // its own running number, exactly like the sale INSERT.
  // Series (owner Dec 24): live and offline number separately —
  // the default runtime series here is "live"; the offline
  // series has its own independent running numbers.
  const maxByScope = new Map<string, number>([
    ["t1|b1|1|live", 412],
    ["t1|b1|2|live", 87],
    ["t1|b2|1|live", 5],
    ["t1|b1|99|live", 0],
    ["t1|b1|1|offline", 40],
  ]);
  const client = {
    async query(text: string, params?: unknown[]) {
      calls.push({ text: String(text), params: params ?? [] });
      const key = (params ?? []).join("|");
      return {
        rows: [{ next_invoice_no: String((maxByScope.get(key) ?? 0) + 1) }],
      };
    },
  } as unknown as PoolClient;

  assert.equal(await fetchNextRetailInvoiceNo(client, "t1", "b1", 1), 413);
  assert.equal(await fetchNextRetailInvoiceNo(client, "t1", "b1", 2), 88);
  assert.equal(await fetchNextRetailInvoiceNo(client, "t1", "b2", 1), 6);
  // Owner till with no bills yet starts at 1, never 0.
  assert.equal(await fetchNextRetailInvoiceNo(client, "t1", "b1", 99), 1);
  // The offline series runs on its own numbers, never mixed
  // with the live series on the same counter.
  assert.equal(await fetchNextRetailInvoiceNo(client, "t1", "b1", 1, "offline"), 41);

  for (const call of calls) {
    assert.match(call.text, /COALESCE\(MAX\(invoice_no\),0\)\+1/);
    assert.match(
      call.text,
      /FROM retail_sales\s+WHERE tenant_id = \$1 AND branch_id = \$2 AND counter_no = \$3 AND invoice_series = \$4/,
    );
  }
  assert.deepEqual(calls[0].params, ["t1", "b1", 1, "live"]);
});

test("the read expression matches the sale INSERT assignment", () => {
  const store = read("./retail-sale-store.ts");
  // Sale assignment (under the per-counter advisory lock).
  assert.ok(
    store.includes(
      "ELSE COALESCE(MAX(invoice_no),0)+1 END FROM retail_sales WHERE tenant_id=$1 AND branch_id=$2 AND counter_no=$3 AND invoice_series=$42",
    ),
  );
  // The printed-number keep check is scoped to the same series:
  // an offline bill may only take a number free in the OFFLINE
  // series, never one from the live series (owner Dec 24).
  assert.ok(
    store.includes(
      "NOT EXISTS (SELECT 1 FROM retail_sales WHERE tenant_id=$1 AND branch_id=$2 AND counter_no=$3 AND invoice_series=$42 AND invoice_no=$41)",
    ),
  );
  assert.ok(
    store.includes("retail-invoice:${tenantId}:${branchId}:${input.counterNo}"),
  );
  // The till read is the same expression without the offline
  // printed-number branch: a fresh bill takes MAX+1.
  const fn = store.slice(
    store.indexOf("export async function fetchNextRetailInvoiceNo"),
    store.indexOf("export async function fetchCounterCatalog"),
  );
  assert.match(fn, /COALESCE\(MAX\(invoice_no\),0\)\+1 AS next_invoice_no/);
});

// --- Scope-tagged display: never another counter's number -----

test("parse + scope guard: only the on-screen branch+counter displays", () => {
  const state = parseNextInvoiceState({
    nextInvoiceNo: 413,
    nextInvoiceBranchId: "b1",
    nextInvoiceCounterNo: 1,
  });
  assert.deepEqual(state, {
    branchId: "b1",
    counterNo: 1,
    nextInvoiceNo: 413,
  });
  assert.equal(nextInvoiceForScope(state, "b1", 1), 413);
  // Counter 2 / Branch 2 / owner till never see Counter 1's number.
  assert.equal(nextInvoiceForScope(state, "b1", 2), null);
  assert.equal(nextInvoiceForScope(state, "b2", 1), null);
  assert.equal(nextInvoiceForScope(state, "b1", 99), null);
  assert.equal(nextInvoiceForScope(null, "b1", 1), null);
  assert.equal(nextInvoiceLabel(413), "Invoice # 413");
});

test("malformed or unscoped payloads display nothing, never a guess", () => {
  for (const bad of [
    null,
    undefined,
    {},
    { nextInvoiceNo: null, nextInvoiceBranchId: "b1", nextInvoiceCounterNo: 1 },
    { nextInvoiceNo: 0, nextInvoiceBranchId: "b1", nextInvoiceCounterNo: 1 },
    { nextInvoiceNo: 12.5, nextInvoiceBranchId: "b1", nextInvoiceCounterNo: 1 },
    { nextInvoiceNo: 12, nextInvoiceBranchId: "", nextInvoiceCounterNo: 1 },
    { nextInvoiceNo: 12, nextInvoiceBranchId: "b1", nextInvoiceCounterNo: null },
    { nextInvoiceNo: 12, nextInvoiceBranchId: "b1", nextInvoiceCounterNo: 100 },
  ]) {
    assert.equal(parseNextInvoiceState(bad), null);
  }
});

// --- Server surfaces -------------------------------------------

test("counter payload carries the scope-tagged next number for the user's own till", () => {
  const route = read("../app/api/retail/counter/route.ts");
  assert.ok(route.includes("fetchNextRetailInvoiceNo("));
  // Keyed by preview branch + the server till identity (the
  // stamp the sale puts on the bill), not the device counter.
  assert.match(
    route,
    /previewBranchId && tillCounterNo !== null\s*\?\s*await fetchNextRetailInvoiceNo\(\s*client,\s*session\.tenantId,\s*previewBranchId,\s*tillCounterNo,/,
  );
  assert.ok(route.includes("nextInvoiceBranchId: previewBranchId"));
  assert.ok(route.includes("nextInvoiceCounterNo: tillCounterNo"));
});

test("lean refresh endpoint mirrors counter gates and sale scope", () => {
  const route = read("../app/api/retail/counter/next-invoice/route.ts");
  assert.ok(route.includes('requireFeature(session, "retail_counter")'));
  assert.ok(route.includes('requireRetailModule(session, "counter")'));
  assert.ok(route.includes("requireAnyPermission(session, ["));
  // Counter = the signed-in user's till identity, branch =
  // page pick only when sellable from it (cross-branch refused).
  assert.ok(route.includes("ensureTillCounterNo("));
  assert.ok(route.includes("crossBranchSaleRefused({"));
  assert.ok(route.includes("fetchNextRetailInvoiceNo("));
  assert.ok(route.includes("nextInvoiceBranchId: branchId"));
  assert.ok(route.includes("nextInvoiceCounterNo: tillCounterNo"));
});

// --- Till wiring ------------------------------------------------

test("CounterApp refreshes after sale, hold, retrieve, return and session change", () => {
  const app = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(
    app.includes("/api/retail/counter/next-invoice?branchId="),
  );
  // Payload on load, scope-checked display, stale-response guard.
  assert.ok(app.includes("setNextInvoice(parseNextInvoiceState(data))"));
  assert.ok(app.includes("nextInvoiceForScope("));
  assert.ok(app.includes("nextInvoiceSeqRef"));
  // Sale (mixed/bill return rides the sale) + offline sync.
  const afterSale = app.slice(app.indexOf("const afterSale"));
  assert.ok(
    afterSale.slice(0, 900).includes("refreshNextInvoiceRef.current()"),
  );
  assert.ok(app.includes("Offline sales synced"));
  // Hold (server + local paths) and retrieve.
  const hold = app.slice(
    app.indexOf("const holdCurrent = async"),
    app.indexOf("const claimServerHold"),
  );
  assert.equal(
    hold.split("refreshNextInvoiceRef.current()").length - 1,
    2,
  );
  const resume = app.slice(
    app.indexOf("const resumeHeld"),
    app.indexOf("const discardHeld"),
  );
  assert.ok(resume.includes("refreshNextInvoiceRef.current()"));
  // Standalone returns (bill return + manual return) refresh
  // after their reload.
  assert.equal(
    app.split("A return re-reads the exact next").length - 1,
    2,
  );
  // Branch / counter / session change effect.
  assert.match(
    app,
    /\[branchResolved, branchId, myTillCounterNo, sessionState, refreshNextInvoice\]/,
  );
  // Never guessed from the last bill.
  assert.ok(!/invoice_no\s*\)?\s*\+\s*1/.test(app));
  assert.ok(!app.includes("nextInvoiceNo + 1"));
});

test("both views show plain Invoice # N beside Customer", () => {
  const app = read("../app/retail/counter/CounterApp.tsx");
  // Cards rail: beside the Customer heading.
  const cards = app.slice(app.indexOf("Customer picker (039)"));
  assert.ok(cards.slice(0, 1400).includes("nextInvoiceLabel(nextInvoiceNo)"));
  // Classic receives the same scope-checked value.
  assert.ok(app.includes("nextInvoiceNo={nextInvoiceNo}"));

  const classic = read("../app/retail/counter/ClassicCounterView.tsx");
  assert.ok(classic.includes("nextInvoiceNo?: number | null"));
  const row = classic.slice(
    classic.indexOf('text-muted">Customer/Member</span>'),
  );
  assert.ok(row.slice(0, 700).includes("nextInvoiceLabel(nextInvoiceNo)"));
  assert.ok(classic.includes("nextInvoiceNo !== null"));
});
