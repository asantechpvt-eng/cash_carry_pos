import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  buildResumedHeldLines,
  heldResumeMissingIds,
  type HeldResumeLine,
  type HeldResumeProduct,
} from "./retail-held-resume";

// Held-bill resume (owner bug, Jan 2 2027): a held bill whose
// product sat outside the till's 240-product browse cache resumed
// with its lines DROPPED — and because resume claims (deletes)
// the server hold first, a single-line bill was lost for good.
// These tests pin the new rule: every held line comes back —
// repriced from the live catalog when the product resolves (a
// rate changed while held is honoured), at its Price override
// when one is set, and at its held price when the product is
// genuinely gone. The line count NEVER shrinks.

type Line = HeldResumeLine & { key: string; name: string };
type Product = HeldResumeProduct & { retail_price_paisa: number };

const line = (over: Partial<Line>): Line => ({
  key: "k",
  name: "Item",
  productId: "prod-a",
  unitId: null,
  qty: 1,
  unitPricePaisa: 10000,
  discountPercent: 0,
  priceOverridePaisa: null,
  ...over,
});
const product = (over: Partial<Product>): Product => ({
  id: "prod-a",
  units: [],
  retail_price_paisa: 10000,
  ...over,
});
// The counter's pricing stand-in: catalog price at the line qty.
const priceFor = (p: Product) => ({ unitPricePaisa: p.retail_price_paisa });

test("missing ids: only the products the cache lacks, once each", () => {
  const byId = new Map([["prod-a", product({})]]);
  const lines = [
    line({ productId: "prod-x" }),
    line({ productId: "prod-a" }),
    line({ productId: "prod-x" }),
    line({ productId: "prod-y" }),
  ];
  assert.deepEqual(heldResumeMissingIds(lines, byId), ["prod-x", "prod-y"]);
  assert.deepEqual(heldResumeMissingIds([line({})], byId), []);
});

test("scenario A: rate changed in Products while held — resume honours the NEW rate, bill intact", () => {
  // Held at the old rate Rs 500; the Products edit moved it to
  // Rs 550. The by-id fetch (heldResumeMissingIds' set) brought
  // the fresh product into the map before the claim.
  const held = line({
    productId: "prod-x",
    qty: 2,
    unitPricePaisa: 50000,
  });
  const byId = new Map([
    ["prod-x", product({ id: "prod-x", retail_price_paisa: 55000 })],
  ]);
  const { lines, keptAtHeldPrice } = buildResumedHeldLines(
    [held],
    byId,
    priceFor,
  );
  assert.equal(lines.length, 1, "the line must survive the resume");
  assert.equal(lines[0].unitPricePaisa, 55000, "the new catalog rate applies");
  assert.equal(lines[0].qty, 2);
  assert.equal(keptAtHeldPrice, 0);
  // Totals tie: 2 x Rs 550 = Rs 1,100.
  assert.equal(lines[0].qty * lines[0].unitPricePaisa, 110000);
});

test("scenario B: product outside the browse cache and the fetch finds nothing — line kept at its held price, bill NOT lost", () => {
  const held = line({
    productId: "prod-x",
    qty: 2,
    unitPricePaisa: 50000,
  });
  const { lines, keptAtHeldPrice } = buildResumedHeldLines(
    [held],
    new Map(),
    priceFor,
  );
  assert.equal(lines.length, 1, "a single-line bill must come back whole");
  assert.equal(lines[0].unitPricePaisa, 50000, "the held rate is kept exact");
  assert.equal(lines[0].qty, 2);
  assert.equal(keptAtHeldPrice, 1);
});

test("mixed bill: cached line repriced, missing line kept — totals tie, nothing dropped", () => {
  const a = line({ productId: "prod-a", qty: 1, unitPricePaisa: 9000 });
  const x = line({ productId: "prod-x", qty: 3, unitPricePaisa: 50000 });
  const byId = new Map([
    ["prod-a", product({ id: "prod-a", retail_price_paisa: 10000 })],
  ]);
  const { lines, keptAtHeldPrice } = buildResumedHeldLines([a, x], byId, priceFor);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].unitPricePaisa, 10000, "cached line repriced to catalog");
  assert.equal(lines[1].unitPricePaisa, 50000, "missing line kept at held price");
  assert.equal(keptAtHeldPrice, 1);
  const total = lines.reduce((s, l) => s + l.qty * l.unitPricePaisa, 0);
  assert.equal(total, 10000 + 3 * 50000);
});

test("price override survives — with the product present AND with it missing", () => {
  const held = line({
    productId: "prod-x",
    qty: 1,
    unitPricePaisa: 50000,
    priceOverridePaisa: 45000,
  });
  const present = buildResumedHeldLines(
    [held],
    new Map([["prod-x", product({ id: "prod-x", retail_price_paisa: 55000 })]]),
    priceFor,
  );
  assert.equal(present.lines[0].unitPricePaisa, 45000, "override wins over catalog");
  assert.equal(present.keptAtHeldPrice, 0);
  const missing = buildResumedHeldLines([held], new Map(), priceFor);
  assert.equal(missing.lines.length, 1, "an override line is never dropped");
  assert.equal(missing.lines[0].unitPricePaisa, 45000, "override wins over held price");
  assert.equal(missing.keptAtHeldPrice, 0);
});

test("the held unit resolves for pricing; a gone unit prices at the base unit", () => {
  const p = product({
    id: "prod-a",
    units: [{ id: "unit-pack" }],
    retail_price_paisa: 10000,
  });
  const seen: unknown[] = [];
  const spy = (prod: Product, unit: { id: string } | null) => {
    seen.push(unit);
    return { unitPricePaisa: prod.retail_price_paisa, isTierPrice: true };
  };
  const { lines } = buildResumedHeldLines(
    [line({ unitId: "unit-pack" }), line({ unitId: "unit-gone" })],
    new Map([["prod-a", p]]),
    spy,
  );
  assert.deepEqual(seen, [{ id: "unit-pack" }, null]);
  assert.equal(lines[0].isTierPrice, true);
});

test("legacy held lines (no discount / override fields) normalise like the old resume", () => {
  const legacy = {
    productId: "prod-a",
    unitId: null,
    qty: 1,
    unitPricePaisa: 9000,
  } as Line;
  const { lines } = buildResumedHeldLines(
    [legacy],
    new Map([["prod-a", product({})]]),
    priceFor,
  );
  assert.equal(lines[0].discountPercent, 0);
  assert.equal(lines[0].priceOverridePaisa, null);
});

// --- Wiring (source markers) ---------------------------------------
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const counterRoute = read("../app/api/retail/counter/route.ts");
const saleStore = read("./retail-sale-store.ts");

test("wiring: resume fetches missing products by id BEFORE the claim and never drops a line", () => {
  const resumeBlock = counterApp.slice(
    counterApp.indexOf("const resumeHeld"),
    counterApp.indexOf("const discardHeld"),
  );
  assert.ok(
    resumeBlock.includes("heldResumeMissingIds(bill.lines, liveById)"),
    "resume must compute the cache-missing products",
  );
  assert.ok(
    resumeBlock.includes('fetchCounterSlice("ids", missingIds.join(","))'),
    "resume must fetch the missing products from the server by id",
  );
  assert.ok(
    resumeBlock.indexOf('fetchCounterSlice("ids"') <
      resumeBlock.indexOf("await claimServerHold(bill.serverId)"),
    "the by-id fetch must land before the claim deletes the hold",
  );
  assert.ok(
    resumeBlock.includes("buildResumedHeldLines("),
    "the restore must go through the never-drop builder",
  );
  assert.ok(
    !resumeBlock.includes("dropped += 1"),
    "the drop path is gone — a resume never shrinks the bill",
  );
  assert.ok(
    resumeBlock.includes("kept at the held price"),
    "kept lines are reported plainly to the cashier",
  );
});

test("wiring: the counter route + catalog serve the by-id slice", () => {
  assert.ok(
    counterRoute.includes('params.get("ids")'),
    "the route must parse the ids param",
  );
  assert.ok(
    counterRoute.includes("ids: idsParam"),
    "the route must pass ids to the catalog fetch",
  );
  assert.ok(
    saleStore.includes("opts?.ids && opts.ids.length > 0"),
    "the catalog fetch must resolve products by id",
  );
  assert.ok(
    saleStore.includes("AND id = ANY($${values.length})"),
    "the by-id slice is one ANY() read",
  );
});
