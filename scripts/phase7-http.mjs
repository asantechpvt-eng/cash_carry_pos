// Phase 7 (Inventory, M10) HTTP tests against the STAGING app.
// Usage: tsx phase7-http.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000), P7_BRANCH_ID
//        (a fresh fixture branch for tenant A, created by the runner).
//
// The ledger story, end to end, with exact numbers:
//   ingredients  Bun pcs @4000p/pc, Chicken kg @2p/g, Milk l @1p/ml,
//                Mango Pulp l @3p/ml, Potato kg @1p/g
//   recipes      Zinger = 1 bun + 150g chicken; Lassi = 200ml milk +
//                60ml mango; Fries = 120g potato; Fries LARGE (variant
//                override) = 200g potato; Mystery item = NO recipe.
//   purchases    bun 20, chicken 5000, milk 3000, mango 1000, potato 4000
//   sale 1       the Rs 602 acceptance cart (Zinger + Lassi, Staff 12%)
//                -> bun 19, chicken 4850, milk 2800, mango 940
//   variant sale Fries Large x2 (Rs 728) -> potato 4000-400 = 3600
//   deal sale    Duo Deal x1 (Rs 609) -> bun 18, chicken 4700, potato 3480
//   mystery sale (Rs 138) -> NO deduction; order flagged inventory_unmapped
//   offline sale Zinger x1 via the real outbox + /api/till/sync (Rs 468)
//                -> bun 17, chicken 4550; replay -> duplicate, no re-deduct
//   wastage      chicken -50 (reason required) -> 4500
//   refund       sale 1 refunded -> reversals restore bun 18, chicken
//                4650, milk 3000, mango 1000
//   COGS         9120 paisa on gross 194300 = 4.69%
//   count        chicken counted 4550 vs expected 4650 -> variance
//                -100 g / -200 paisa; ledger then reads 4550
//   low stock    bun reorder 25 > stock 18 -> flagged (API + home badge)
//
// Prints PASS/FAIL lines plus RESULT key=value lines for the SQL suite.

import { readFileSync } from "node:fs";
import { computeBill } from "/billinglib/index.ts";
import { MemoryStorage, Outbox } from "/applib/outbox.ts";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const BRANCH_ID = process.env.P7_BRANCH_ID;
const file = process.argv[2];
if (!file || !BRANCH_ID) {
  console.error("usage: tsx phase7-http.mjs <STAGING_TEST_USERS.txt> (env P7_BRANCH_ID required)");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}

const TS = Date.now().toString(36);
let failures = 0;
function report(ok, label, evidence) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label} — ${evidence}`);
  if (!ok) failures++;
}

function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}
async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return cookieFrom(res);
}
async function call(cookie, method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
async function callText(cookie, path) {
  const res = await fetch(`${APP_BASE}${path}`, {
    headers: { ...(cookie ? { cookie } : {}) },
  });
  return { status: res.status, text: await res.text() };
}

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging tenants A/B");
  process.exit(1);
}

// ---- setup: billing config (mirrors the Phase 2 fixture) --------------------
await call(cookieA, "PUT", "/api/settings/general", { roundingRule: "nearest_rupee" });
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P7 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: `P7 Zinger ${TS}`, price: "380", taxProfileId: gstId,
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: `P7 Mango Lassi ${TS}`, price: "180", taxProfileId: gstId,
});
const fries = await call(cookieA, "POST", "/api/menu/items", {
  name: `P7 Fries ${TS}`, price: "250", taxProfileId: gstId,
  variants: [{ name: "Large", price: "300" }],
});
const mystery = await call(cookieA, "POST", "/api/menu/items", {
  name: `P7 Mystery ${TS}`, price: "100", taxProfileId: gstId,
});
const zingerId = zinger.data?.item?.id;
const lassiId = lassi.data?.item?.id;
const friesId = fries.data?.item?.id;
const friesLargeId = fries.data?.item?.variants?.[0]?.id;
const mysteryId = mystery.data?.item?.id;
const deal = await call(cookieA, "POST", "/api/menu/deals", {
  name: `P7 Duo Deal ${TS}`, price: "499",
  items: [
    { itemId: zingerId, qty: 1, slotLabel: "Main" },
    { itemId: friesId, qty: 1, slotLabel: "Side" },
  ],
});
const dealId = deal.data?.deal?.id;
const svcName = `P7 Service ${TS}`;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: svcName, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P7 Cash ${TS}`, type: "cash",
});
const cashId = cash.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", {
  name: `P7 Reason ${TS}`,
});
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P7 Staff Meal ${TS}`, type: "percent", valuePercent: 12,
  requiresApproval: false, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;
const setupOk = Boolean(gstId && zingerId && lassiId && friesId && friesLargeId && mysteryId && dealId && cashId && reasonId && staffRuleId);
report(setupOk, "0. setup: GST 18, Zinger/Lassi/Fries(+Large)/Mystery, Duo Deal, Rs 17 service, cash, Staff rule",
  `gst=${gst.status} fries=${fries.status} deal=${deal.status} rule=${staffRule.status}`);
if (!setupOk) process.exit(1);

// ---- ingredients -------------------------------------------------------------
async function addIngredient(name, unit, costPerUnitPaisa) {
  const r = await call(cookieA, "POST", "/api/inventory/ingredients", {
    name: `P7 ${name} ${TS}`, unit, costPerUnitPaisa, reorderLevel: 0,
  });
  return r.data?.ingredient;
}
const bun = await addIngredient("Bun", "pcs", 4000);
const chicken = await addIngredient("Chicken", "kg", 2);
const milk = await addIngredient("Milk", "l", 1);
const mango = await addIngredient("Mango Pulp", "l", 3);
const potato = await addIngredient("Potato", "kg", 1);
const ingOk = [bun, chicken, milk, mango, potato].every(Boolean) &&
  bun.base_unit === "pcs" && chicken.base_unit === "g" && milk.base_unit === "ml";
report(ingOk, "0b. ingredients created with base units pcs/g/ml (cost per ONE base unit)",
  `bun=${bun?.cost_per_unit_paisa}p/pc chicken=${chicken?.cost_per_unit_paisa}p/g mango=${mango?.cost_per_unit_paisa}p/ml`);
if (!ingOk) process.exit(1);

// ---- coverage BEFORE recipes: all four food items unmapped -------------------
const cov0 = (await call(cookieA, "GET", "/api/inventory/coverage")).data?.coverage;
report(
  cov0 && [zingerId, lassiId, friesId, mysteryId].every((id) => cov0.unmapped_items.some((u) => u.id === id)),
  "0c. coverage before recipes: Zinger/Lassi/Fries/Mystery all listed unmapped (nothing silent)",
  `mapped=${cov0?.mapped_items} total=${cov0?.total_items} pct=${cov0?.coverage_percent}`,
);

// ---- recipes ------------------------------------------------------------------
async function saveRecipe(itemId, variantId, lines) {
  return call(cookieA, "PUT", "/api/inventory/recipes", { itemId, variantId, lines });
}
const r1 = await saveRecipe(zingerId, null, [
  { ingredientId: bun.id, qtyPerUnit: 1 },
  { ingredientId: chicken.id, qtyPerUnit: 150 },
]);
const r2 = await saveRecipe(lassiId, null, [
  { ingredientId: milk.id, qtyPerUnit: 200 },
  { ingredientId: mango.id, qtyPerUnit: 60 },
]);
const r3 = await saveRecipe(friesId, null, [{ ingredientId: potato.id, qtyPerUnit: 120 }]);
const r4 = await saveRecipe(friesId, friesLargeId, [{ ingredientId: potato.id, qtyPerUnit: 200 }]);
report(
  [r1, r2, r3, r4].every((r) => r.status === 200) && r4.data?.recipe?.variant_id === friesLargeId,
  "0d. recipes saved: Zinger (bun+150g chicken), Lassi (200ml milk+60ml mango), Fries 120g, Fries Large OVERRIDE 200g",
  `statuses=${[r1, r2, r3, r4].map((r) => r.status).join(",")}`,
);
const badRecipe = await saveRecipe(zingerId, null, []);
report(badRecipe.status === 400, "0e. an empty recipe is refused (un-map via DELETE, never fake coverage)",
  `status=${badRecipe.status}`);

const cov1 = (await call(cookieA, "GET", "/api/inventory/coverage")).data?.coverage;
report(
  cov1 &&
  cov1.mapped_items - cov0.mapped_items === 3 &&
  cov1.variant_recipes - cov0.variant_recipes === 1 &&
  cov1.unmapped_items.some((u) => u.id === mysteryId) &&
  ![zingerId, lassiId, friesId].some((id) => cov1.unmapped_items.some((u) => u.id === id)) &&
  Math.abs(cov1.coverage_percent - Math.round((cov1.mapped_items / cov1.total_items) * 10000) / 100) < 0.001,
  "0f. coverage after recipes: +3 items mapped, +1 variant override, Mystery still honestly unmapped",
  `mapped=${cov0.mapped_items}->${cov1.mapped_items} pct=${cov1.coverage_percent}`,
);

// ---- purchases -----------------------------------------------------------------
async function purchase(ingredientId, qtyDelta) {
  return call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId, kind: "purchase", qtyDelta, note: "P7 opening stock",
  });
}
const purchases = [
  await purchase(bun.id, 20),
  await purchase(chicken.id, 5000),
  await purchase(milk.id, 3000),
  await purchase(mango.id, 1000),
  await purchase(potato.id, 4000),
];
report(purchases.every((p) => p.status === 201), "0g. purchases recorded (bun 20, chicken 5000, milk 3000, mango 1000, potato 4000)",
  `statuses=${purchases.map((p) => p.status).join(",")}`);

async function stockMap() {
  const r = await call(cookieA, "GET", `/api/inventory/stock?branchId=${BRANCH_ID}`);
  const map = {};
  for (const row of r.data?.stock ?? []) map[row.ingredient_id] = row;
  return { map, total: r.data?.total_value_paisa };
}
async function expectStock(label, expected) {
  const { map } = await stockMap();
  const got = {};
  for (const [id] of Object.entries(expected)) got[id] = map[id]?.stock_qty;
  const ok = Object.entries(expected).every(([id, q]) => map[id]?.stock_qty === q);
  report(ok, label, Object.entries(expected).map(([id, q]) => `${id.slice(0, 4)}=${map[id]?.stock_qty}/${q}`).join(" "));
  return map;
}
{
  const { total } = await stockMap();
  await expectStock("0h. stock == purchases exactly (ledger sum via API)", {
    [bun.id]: 20, [chicken.id]: 5000, [milk.id]: 3000, [mango.id]: 1000, [potato.id]: 4000,
  });
  // value: 20*4000 + 5000*2 + 3000*1 + 1000*3 + 4000*1 = 80000+10000+3000+3000+4000
  report(total === 100000, "0i. stock value at purchase = 100000 paisa (Rs 1,000)", `total=${total}`);
}

// ---- till session on the fixture branch ---------------------------------------
const sess = await call(cookieA, "POST", "/api/till/sessions", {
  branchId: BRANCH_ID, openingFloatPaisa: 50000,
});
const sessionId = sess.data?.session?.id;
report(sess.status === 201 && Boolean(sessionId), "0j. till session opened on the fixture branch", `status=${sess.status}`);
if (!sessionId) process.exit(1);

async function makeOrder(body) {
  return call(cookieA, "POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway", ...body,
  });
}
async function payExact(orderId, amountPaisa) {
  return call(cookieA, "POST", `/api/till/orders/${orderId}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa, tenderedPaisa: amountPaisa }],
  });
}

// ---- 1. unauthenticated ---------------------------------------------------------
{
  const a = await call(null, "GET", `/api/inventory/stock?branchId=${BRANCH_ID}`);
  const b = await call(null, "GET", "/api/inventory/low-stock");
  const c = await call(null, "GET", "/api/inventory/coverage");
  report([a, b, c].every((r) => r.status === 401), "1. unauthenticated inventory endpoints are 401",
    `stock=${a.status} low=${b.status} coverage=${c.status}`);
}

// ---- 2. SALE 1: the Rs 602 acceptance cart ---------------------------------------
let sale1Id = null;
{
  const r = await makeOrder({
    lines: [{ itemId: zingerId, qty: 1 }, { itemId: lassiId, qty: 1 }],
    discountRuleId: staffRuleId, expectedTotalPaisa: 60200,
  });
  sale1Id = r.data?.order?.id;
  const p = await call(cookieA, "POST", `/api/till/orders/${sale1Id}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: 60200, tenderedPaisa: 100000 }],
  });
  report(
    r.status === 201 && r.data?.order?.grand_total_paisa === 60200 &&
    p.status === 200 && p.data?.change_paisa === 39800 && p.data?.order?.status === "paid",
    "2. SALE 1: Rs 602 acceptance order paid, change 39800",
    `create=${r.status} pay=${p.status} change=${p.data?.change_paisa}`,
  );
  await expectStock("2b. stock dropped EXACTLY by the recipes (bun -1, chicken -150, milk -200, mango -60)", {
    [bun.id]: 19, [chicken.id]: 4850, [milk.id]: 2800, [mango.id]: 940, [potato.id]: 4000,
  });
  const detail = await call(cookieA, "GET", `/api/till/orders/${sale1Id}`);
  const unmapped = detail.data?.order?.inventory_unmapped;
  report(Array.isArray(unmapped) && unmapped.length === 0,
    "2c. sale 1 carries an EMPTY inventory_unmapped list (everything mapped)",
    `unmapped=${JSON.stringify(unmapped)}`);
}

// ---- 3. variant sale uses the OVERRIDE recipe --------------------------------------
{
  const r = await makeOrder({
    lines: [{ itemId: friesId, variantId: friesLargeId, qty: 2 }],
    expectedTotalPaisa: 72800,
  });
  const oid = r.data?.order?.id;
  const p = await payExact(oid, 72800);
  report(r.status === 201 && p.status === 200 && p.data?.order?.status === "paid",
    "3. Fries Large x2 paid (72800)", `create=${r.status} pay=${p.status} total=${r.data?.order?.grand_total_paisa}`);
  await expectStock("3b. potato dropped by the OVERRIDE recipe (200g x2 = 400, not base 120x2)", {
    [potato.id]: 3600,
  });
}

// ---- 4. deal sale deducts BOTH components -------------------------------------------
let dealOrderId = null;
{
  const r = await makeOrder({ lines: [{ dealId, qty: 1 }], expectedTotalPaisa: 60900 });
  dealOrderId = r.data?.order?.id;
  const p = await payExact(dealOrderId, 60900);
  report(r.status === 201 && p.status === 200, "4. Duo Deal x1 paid (60900)", `create=${r.status} pay=${p.status}`);
  await expectStock("4b. deal deducted both components' recipes (Zinger bun+chicken, Fries potato 120)", {
    [bun.id]: 18, [chicken.id]: 4700, [potato.id]: 3480,
  });
}

// ---- 5. unmapped item sale: flagged, nothing deducted ---------------------------------
let mysteryOrderId = null;
{
  const r = await makeOrder({ lines: [{ itemId: mysteryId, qty: 1 }], expectedTotalPaisa: 13800 });
  mysteryOrderId = r.data?.order?.id;
  const p = await payExact(mysteryOrderId, 13800);
  const detail = await call(cookieA, "GET", `/api/till/orders/${mysteryOrderId}`);
  const unmapped = detail.data?.order?.inventory_unmapped ?? [];
  report(
    p.status === 200 &&
    unmapped.length === 1 && unmapped[0].item_id === mysteryId,
    "5. Mystery sale paid; order FLAGGED inventory_unmapped with the item (visible, not silent)",
    `pay=${p.status} unmapped=${JSON.stringify(unmapped)}`,
  );
  await expectStock("5b. mystery sale deducted nothing", {
    [bun.id]: 18, [chicken.id]: 4700, [milk.id]: 2800, [mango.id]: 940, [potato.id]: 3480,
  });
}

// ---- 6. OFFLINE sale: the deduction hook fires on the sync path too --------------------
let offlineOrderId = null;
{
  const SERVICE = [{ name: svcName, chargeType: "fixed", valuePercent: null, valuePaisa: 1700 }];
  const line = {
    itemId: zingerId, dealId: null, variantId: null, name: `P7 Zinger ${TS}`,
    variantName: null, basePricePaisa: 38000, variantDeltaPaisa: 0, addons: [],
    qty: 1, taxRatePercent: "18", lineDiscountPaisa: 0,
  };
  const bill = computeBill({
    lines: [{
      name: line.name, qty: 1, basePricePaisa: 38000, variantDeltaPaisa: 0,
      addons: [], taxRatePercent: "18", lineDiscountPaisa: 0,
    }],
    discount: null, discountApprovalGranted: true,
    serviceCharges: SERVICE, rounding: "nearest_rupee",
    evaluatedAt: new Date().toISOString(),
  });
  const soldTotals = {
    subtotalPaisa: bill.subtotalPaisa,
    discountTotalPaisa: bill.lineDiscountTotalPaisa + bill.discountTotalPaisa,
    serviceTotalPaisa: bill.serviceTotalPaisa,
    taxTotalPaisa: bill.taxTotalPaisa,
    grandTotalPaisa: bill.grandTotalPaisa,
  };
  report(soldTotals.grandTotalPaisa === 46800, "6. offline engine total for one Zinger = 46800 (38000+1700+7146 -> nearest rupee)",
    `grand=${soldTotals.grandTotalPaisa}`);
  const op = {
    soldAt: new Date().toISOString(),
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    tableId: null, customerId: null, finalStatus: "paid", lines: [line],
    discount: null, discountRuleId: null, discountReasonId: null, approvalPin: null,
    serviceCharges: SERVICE, rounding: "nearest_rupee", soldTotals,
    payments: [{ paymentMethodId: cashId, name: `P7 Cash ${TS}`, type: "cash", amountPaisa: 46800, tenderedPaisa: 46800 }],
  };
  const outbox = new Outbox(new MemoryStorage());
  const queued = await outbox.enqueue(op);
  const transport = async (batch) => {
    const res = await fetch(`${APP_BASE}/api/till/sync`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ ops: batch }),
    });
    if (!res.ok) throw new Error(`sync HTTP ${res.status}`);
    return (await res.json()).results ?? [];
  };
  const s1 = await outbox.syncNow(transport);
  report(s1.created === 1 && s1.remaining === 0, "6b. offline Zinger synced (created=1)", JSON.stringify(s1));
  await expectStock("6c. the OFFLINE sale deducted too (bun -1, chicken -150) — hook lives in the shared finalize path", {
    [bun.id]: 17, [chicken.id]: 4550,
  });
  // Replay the identical op: sync dedupes, and even the hook itself is
  // idempotent — stock must not move a second time.
  const replay = new Outbox(new MemoryStorage());
  await replay.enqueueRaw(queued.op);
  const s2 = await replay.syncNow(transport);
  report(s2.duplicates === 1 && s2.created === 0, "6d. replayed op -> duplicate, not a second order", JSON.stringify(s2));
  await expectStock("6e. replay deducted nothing twice", { [bun.id]: 17, [chicken.id]: 4550 });
  const list = await call(cookieA, "GET", `/api/till/orders?sessionId=${sessionId}&limit=50`);
  const mine = (list.data?.orders ?? []).filter((o) => o.synced_from_offline === true);
  offlineOrderId = mine[0]?.id;
  report(mine.length === 1 && mine[0]?.grand_total_paisa === 46800,
    "6f. exactly one synced order in the session, at the sold total 46800",
    `synced=${mine.length} total=${mine[0]?.grand_total_paisa}`);
}

// ---- 7. void of an UNPAID order writes no movements --------------------------------------
let voidedOrderId = null;
{
  const r = await makeOrder({ lines: [{ itemId: zingerId, qty: 1 }] });
  voidedOrderId = r.data?.order?.id;
  const v = await call(cookieA, "POST", `/api/till/orders/${voidedOrderId}/void`, {
    reasonText: "P7 changed mind", approvalPin: cfg.A_PIN,
  });
  report(v.status === 200 && v.data?.order?.status === "voided",
    "7. unpaid Zinger order voided", `void=${v.status} status=${v.data?.order?.status}`);
  await expectStock("7b. unpaid void moved no stock (nothing was ever deducted)", {
    [bun.id]: 17, [chicken.id]: 4550,
  });
}

// ---- 8. manual movement guards -------------------------------------------------------------
{
  const sysKind = await call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId: chicken.id, kind: "deduction", qtyDelta: -10, note: "sneaky",
  });
  const noReason = await call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId: chicken.id, kind: "wastage", qtyDelta: -10,
  });
  const negPurchase = await call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId: chicken.id, kind: "purchase", qtyDelta: -10,
  });
  const posWastage = await call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId: chicken.id, kind: "wastage", qtyDelta: 10, note: "wrong sign",
  });
  report(
    [sysKind, noReason, negPurchase, posWastage].every((r) => r.status === 400),
    "8. guards: system kind via API 400, wastage without reason 400, negative purchase 400, positive wastage 400",
    `statuses=${[sysKind, noReason, negPurchase, posWastage].map((r) => r.status).join(",")}`,
  );
}

// ---- 9. wastage with a reason ------------------------------------------------------------------
{
  const w = await call(cookieA, "POST", "/api/inventory/movements", {
    branchId: BRANCH_ID, ingredientId: chicken.id, kind: "wastage", qtyDelta: -50, note: "Dropped tray",
  });
  report(w.status === 201 && w.data?.movement?.value_paisa === -100,
    "9. wastage -50g chicken recorded with reason, value -100 paisa (50 x 2p)",
    `status=${w.status} value=${w.data?.movement?.value_paisa}`);
  await expectStock("9b. chicken now 4500", { [chicken.id]: 4500 });
}

// ---- 10. REFUND of sale 1 reverses exactly -------------------------------------------------------
{
  const v = await call(cookieA, "POST", `/api/till/orders/${sale1Id}/void`, {
    reasonId, approvalPin: cfg.A_PIN,
  });
  report(v.status === 200 && v.data?.order?.status === "refunded",
    "10. sale 1 refunded with supervisor PIN", `void=${v.status} status=${v.data?.order?.status}`);
  await expectStock("10b. refund restored sale 1's ingredients exactly (bun +1, chicken +150, milk +200, mango +60)", {
    [bun.id]: 18, [chicken.id]: 4650, [milk.id]: 3000, [mango.id]: 1000, [potato.id]: 3480,
  });
}

// ---- 11. COGS: theoretical food cost vs Phase 4 gross sales -----------------------------------------
{
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  const r = await call(cookieA, "GET", `/api/inventory/cogs?from=${today}&to=${today}&branchId=${BRANCH_ID}`);
  const c = r.data?.cogs;
  // deductions: sale1 4680 + variant 400 + deal 4420 + offline 4300 = 13800
  // minus sale-1 refund reversal 4680 -> COGS 9120.
  // gross (paid only): 72800 + 60900 + 13800 + 46800 = 194300.
  report(
    c && c.cogs_paisa === 9120 && c.gross_sales_paisa === 194300 && Math.abs(c.food_cost_percent - 4.69) < 0.011,
    "11. COGS 9120 paisa on gross sales 194300 = food cost 4.69% (refunded sale excluded from both sides)",
    `cogs=${c?.cogs_paisa} gross=${c?.gross_sales_paisa} pct=${c?.food_cost_percent}`,
  );
}

// ---- 12. low stock --------------------------------------------------------------------------------------
{
  const put = await call(cookieA, "PUT", `/api/inventory/ingredients/${bun.id}`, { reorderLevel: 25 });
  const { map } = await stockMap();
  const low = await call(cookieA, "GET", `/api/inventory/low-stock?branchId=${BRANCH_ID}`);
  const bunLow = (low.data?.lowStock ?? []).some(
    (l) => l.ingredient_id === bun.id && l.branch_id === BRANCH_ID && l.stock_qty === 18,
  );
  report(
    put.status === 200 && map[bun.id]?.low_stock === true && map[chicken.id]?.low_stock === false && bunLow,
    "12. bun reorder 25 > stock 18 -> LOW on stock list + low-stock endpoint; chicken (reorder 0) not flagged",
    `put=${put.status} bunLow=${map[bun.id]?.low_stock} chickenLow=${map[chicken.id]?.low_stock} endpoint=${bunLow}`,
  );
  // Home-page badge: PIN-verify, then the home HTML must show a low badge.
  const pinRes = await fetch(`${APP_BASE}/api/auth/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: cookieA },
    body: JSON.stringify({ pin: cfg.A_PIN }),
  });
  const pinCookie = cookieFrom(pinRes) || cookieA;
  const home = await callText(pinCookie, "/");
  // React SSR splits "{n} low" into n + "<!-- -->" + " low" — match both.
  const m = home.text.match(/(\d+)(?:<!-- -->)? low</);
  report(
    home.status === 200 && home.text.includes('href="/inventory"') && m && Number(m[1]) >= 1,
    "12b. home page Inventory card carries the low-stock badge",
    `home=${home.status} badge=${m ? m[0] : "none"}`,
  );
}

// ---- 13. stock count -> variance ---------------------------------------------------------------------------
let countId = null;
{
  const open = await call(cookieA, "POST", "/api/inventory/counts", {
    branchId: BRANCH_ID, note: `P7 count ${TS}`,
  });
  countId = open.data?.count?.id;
  const dup = await call(cookieA, "POST", "/api/inventory/counts", { branchId: BRANCH_ID });
  report(
    open.status === 201 && Boolean(countId) && dup.status === 409 && dup.data?.code === "COUNT_ALREADY_OPEN",
    "13. count opened; a second open count is a 409 COUNT_ALREADY_OPEN (no stuck counts)",
    `open=${open.status} dup=${dup.status}/${dup.data?.code}`,
  );
  const put = await call(cookieA, "PUT", `/api/inventory/counts/${countId}`, {
    lines: [
      { ingredientId: bun.id, countedQty: 18 },
      { ingredientId: chicken.id, countedQty: 4550 }, // deliberate -100 vs expected 4650
      { ingredientId: milk.id, countedQty: 3000 },
      { ingredientId: mango.id, countedQty: 1000 },
      { ingredientId: potato.id, countedQty: 3480 },
    ],
  });
  const chickenLine = put.data?.lines?.find((l) => l.ingredient_id === chicken.id);
  report(
    put.status === 200 && chickenLine?.expected_qty === 4650 && chickenLine?.counted_qty === 4550,
    "13b. counted quantities saved; expected shown live from the ledger (chicken 4650)",
    `put=${put.status} expected=${chickenLine?.expected_qty} counted=${chickenLine?.counted_qty}`,
  );
  const closed = await call(cookieA, "POST", `/api/inventory/counts/${countId}/close`);
  const lines = closed.data?.lines ?? [];
  const byId = Object.fromEntries(lines.map((l) => [l.ingredient_id, l]));
  const othersZero = [bun.id, milk.id, mango.id, potato.id].every(
    (id) => byId[id]?.variance_qty === 0 && byId[id]?.variance_value_paisa === 0,
  );
  report(
    closed.status === 200 && closed.data?.count?.status === "closed" &&
    byId[chicken.id]?.variance_qty === -100 && byId[chicken.id]?.variance_value_paisa === -200 &&
    othersZero && closed.data?.total_variance_value_paisa === -200,
    "13c. VARIANCE: chicken -100 g / -200 paisa exactly; every other ingredient 0; total -200",
    `chicken=${byId[chicken.id]?.variance_qty}/${byId[chicken.id]?.variance_value_paisa} total=${closed.data?.total_variance_value_paisa}`,
  );
  await expectStock("13d. after close the ledger matches the shelf (chicken 4550)", {
    [chicken.id]: 4550, [bun.id]: 18,
  });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  const vs = await call(cookieA, "GET", `/api/inventory/variance?from=${today}&to=${today}&branchId=${BRANCH_ID}`);
  const vrow = (vs.data?.variance?.ingredients ?? []).find((v) => v.ingredient_id === chicken.id);
  report(
    vrow?.variance_qty === -100 && vrow?.variance_value_paisa === -200 &&
    vs.data?.variance?.total_variance_value_paisa === -200,
    "13e. period variance summary shows the same -100 g / -200 paisa",
    `row=${JSON.stringify(vrow)} total=${vs.data?.variance?.total_variance_value_paisa}`,
  );
  const again = await call(cookieA, "POST", `/api/inventory/counts/${countId}/close`);
  report(again.status === 400, "13f. closing an already-closed count is a 400 (frozen)", `status=${again.status}`);
}

// ---- 14. movements history filters ---------------------------------------------------------------------------
{
  const w = await call(cookieA, "GET",
    `/api/inventory/movements?branchId=${BRANCH_ID}&kind=wastage&ingredientId=${chicken.id}`);
  const rows = w.data?.movements ?? [];
  const deductions = await call(cookieA, "GET",
    `/api/inventory/movements?branchId=${BRANCH_ID}&kind=deduction&ingredientId=${chicken.id}`);
  const drows = deductions.data?.movements ?? [];
  report(
    rows.length === 1 && rows[0].qty_delta === -50 && rows[0].note === "Dropped tray" &&
    drows.length === 3 && drows.every((d) => d.kind === "deduction") &&
    drows.reduce((a, d) => a + d.qty_delta, 0) === -450,
    "14. history filters: the one wastage (-50, with reason); chicken deductions = 3 zinger sales x -150 = -450",
    `wastage=${rows.length} deductions=${drows.length} sum=${drows.reduce((a, d) => a + d.qty_delta, 0)}`,
  );
}

// ---- 15. tenant B isolation (API) ------------------------------------------------------------------------------
{
  const bIng = await call(cookieB, "GET", "/api/inventory/ingredients?includeInactive=true");
  const bSeesIng = (bIng.data?.ingredients ?? []).some((i) => i.id === bun.id);
  const bStock = await call(cookieB, "GET", `/api/inventory/stock?branchId=${BRANCH_ID}`);
  const bStockQty = (bStock.data?.stock ?? []).find((s) => s.ingredient_id === bun.id)?.stock_qty;
  const bCount = await call(cookieB, "GET", `/api/inventory/counts/${countId}`);
  const bMove = await call(cookieB, "GET", `/api/inventory/movements?branchId=${BRANCH_ID}`);
  const bRecipes = await call(cookieB, "GET", "/api/inventory/recipes");
  const bSeesRecipe = (bRecipes.data?.recipes ?? []).some((r) => r.menu_item_id === zingerId);
  report(
    !bSeesIng && (bStockQty === undefined || bStockQty === 0) && bCount.status === 404 &&
    (bMove.data?.movements ?? []).length === 0 && !bSeesRecipe,
    "15. tenant B sees none of A's inventory (ingredients, stock, count 404, movements, recipes)",
    `ing=${bSeesIng} stockQty=${bStockQty} count=${bCount.status} moves=${(bMove.data?.movements ?? []).length} recipe=${bSeesRecipe}`,
  );
}

// ---- RESULT lines for the SQL suite ----------------------------------------------------------------------------
console.log(`RESULT SALE1_ID=${sale1Id}`);
console.log(`RESULT DEAL_ORDER_ID=${dealOrderId}`);
console.log(`RESULT MYSTERY_ORDER_ID=${mysteryOrderId}`);
console.log(`RESULT MYSTERY_ITEM_ID=${mysteryId}`);
console.log(`RESULT OFFLINE_ORDER_ID=${offlineOrderId}`);
console.log(`RESULT VOIDED_ORDER_ID=${voidedOrderId}`);
console.log(`RESULT COUNT_ID=${countId}`);
console.log(`RESULT BUN_ID=${bun.id}`);
console.log(`RESULT CHICKEN_ID=${chicken.id}`);
console.log(`RESULT MILK_ID=${milk.id}`);
console.log(`RESULT MANGO_ID=${mango.id}`);
console.log(`RESULT POTATO_ID=${potato.id}`);
console.log(`RESULT FRIES_ID=${friesId}`);
console.log(`RESULT SESSION_ID=${sessionId}`);

if (failures > 0) {
  console.log(`== PHASE 7 HTTP: ${failures} FAILURE(S) ==`);
  process.exit(1);
}
console.log("== PHASE 7 HTTP: ALL PASSED ==");
