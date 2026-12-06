// Phase 8 HTTP tests, part 3 — the Storefront (M12) end to end.
//
//   * tenant B creates a distinctive item (the leak probe) and keeps
//     its storefront OFF; tenant A enables its storefront on the
//     fixture branch.
//   * Public GET (no login): A's payload shows A's menu only — B's item
//     name absent; the server-rendered /store/test-a page likewise.
//   * Placement 1 (delivery) sends TAMPERED prices everywhere — the
//     server books the engine's exact figures (89000) anyway. The order
//     is on the board as online/pending with ZERO kitchen tickets.
//   * Placement 2 (pickup) is REJECTED -> terminal 'rejected', cannot
//     be paid, and Daily Sales does not move.
//   * Placement 1 is ACCEPTED -> tickets appear through the normal
//     path; it is paid at the till; a rider is assigned (Phase 6 flow);
//     Daily Sales grows by exactly its total.
//   * Same customer, phone written in another format -> matched, not
//     duplicated (and after that order is rejected, the customer's
//     order count drops back — rejected is not an order).
//   * min-order gate (400 MIN_ORDER_NOT_MET), accepting=false gate
//     (409 NOT_ACCEPTING + public page still shows the menu), and the
//     rate limit (429 on the 11th rapid placement attempt).
//
// Usage: node phase8-storefront.mjs <path-to-combined-test-users.txt>
// Env:   APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase8-storefront.mjs <combined-test-users.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const BRANCH_ID = cfg.P8_BRANCH_ID;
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
async function pub(method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
function tradingDay(offsetDays = 0) {
  const shifted = new Date(Date.now() - 4 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(shifted);
}
const TODAY = tradingDay(0);

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging users (A / B)");
  process.exit(1);
}

// ---- tenant B: a leak-probe item; B's menu ids for A come from part 1's names ----
const bItemName = `B Secret Item ${TS}`;
{
  const bCat = await call(cookieB, "POST", "/api/menu/categories", { name: `B Cat ${TS}` });
  const bItem = await call(cookieB, "POST", "/api/menu/items", {
    name: bItemName, price: "123", categoryId: bCat.data?.category?.id,
  });
  report(bItem.status === 201, "30. tenant B created its leak-probe item", `status=${bItem.status}`);
}
// A's fixture menu (created in part 1 of THIS run). Discovery must pin
// the current run's name suffix (env P8_RUN_TS, from part 1's
// ZINGER_NAME): a prefix match would pick an earlier run's items,
// whose categories route to that run's branch/stations — the exact
// mix-up that made a re-run see one fallback ticket instead of two.
const RUN_TS = process.env.P8_RUN_TS ?? "";
const aMenu = await call(cookieA, "GET", "/api/menu/items");
const aItems = aMenu.data?.items ?? [];
const zinger = aItems.find((i) => i.name === `P8 Zinger ${RUN_TS}`);
const lassi = aItems.find((i) => i.name === `P8 Lassi ${RUN_TS}`);
const cheeseGroup = zinger?.addon_group_ids?.length
  ? await call(cookieA, "GET", "/api/menu/addon-groups")
  : null;
const cheese = (cheeseGroup?.data?.addonGroups ?? [])
  .flatMap((g) => g.addons ?? [])
  .find((a) => a.name === `P8 Cheese ${RUN_TS}`);
// A fresh buyer phone per run, so the customer-match counts below are
// this run's alone (an earlier run's same-phone customer would carry
// its own paid order into total_orders).
const PHONE_LOCAL = `03${String(Date.now()).slice(-9)}`;
const PHONE_NORM = `92${PHONE_LOCAL.slice(1)}`;
const PHONE_INTL = `+92 ${PHONE_LOCAL.slice(1, 4)} ${PHONE_LOCAL.slice(4)}`;
report(Boolean(zinger && lassi && cheese), "31. A's fixture menu rediscovered (zinger, lassi, cheese addon)",
  `zinger=${Boolean(zinger)} lassi=${Boolean(lassi)} cheese=${Boolean(cheese)}`);
if (!zinger || !lassi || !cheese) process.exit(1);

// ---- settings: enable A's storefront on the fixture branch ------------------------
{
  const put = await call(cookieA, "PUT", "/api/settings/storefront", {
    enabled: true,
    acceptingOrders: true,
    headline: "P8 Test Kitchen",
    welcomeText: "Order ahead, skip the queue.",
    announcement: "Free delivery this weekend",
    bannerColor: "#7c2d12",
    minOrderPaisa: 0,
    branchId: BRANCH_ID,
  });
  const get = await call(cookieA, "GET", "/api/settings/storefront");
  report(put.status === 200 && get.data?.settings?.enabled === true && get.data?.settings?.branch_id === BRANCH_ID,
    "32. storefront settings saved (enabled, fixture branch) and read back",
    `put=${put.status} enabled=${get.data?.settings?.enabled}`);
}

// ---- public payload ------------------------------------------------------------------
let publicMenu;
{
  const r = await pub("GET", "/api/storefront/test-a");
  publicMenu = r.data;
  const names = (r.data?.menu?.items ?? []).map((i) => i.name);
  const raw = JSON.stringify(r.data);
  const ok = r.status === 200 &&
    r.data?.restaurant?.name === "Test Restaurant A" &&
    names.some((n) => n.startsWith("P8 Zinger")) &&
    !names.some((n) => n.includes("B Secret Item")) &&
    !raw.includes("cost") && !raw.includes("tenant_id") &&
    r.data?.settings?.accepting_orders === true &&
    r.data?.settings?.headline === "P8 Test Kitchen" &&
    r.data?.settings?.delivery_fee_paisa === 15000;
  report(ok, "33. public GET: A's menu only (B item absent), no cost/tenant fields, public settings + delivery fee",
    `status=${r.status} items=${names.length} headline=${r.data?.settings?.headline}`);
  const b = await pub("GET", "/api/storefront/test-b");
  const nope = await pub("GET", "/api/storefront/no-such-place");
  report(b.status === 404 && nope.status === 404,
    "34. B's (disabled) storefront and an unknown slug are both 404",
    `b=${b.status} unknown=${nope.status}`);
}
{
  const res = await fetch(`${APP_BASE}/store/test-a`);
  const html = await res.text();
  const ok = res.status === 200 && html.includes("P8 Test Kitchen") &&
    html.includes("P8 Zinger") && !html.includes("B Secret Item");
  report(ok, "35. server-rendered /store/test-a shows A's headline + menu, no B leak",
    `status=${res.status} headline=${html.includes("P8 Test Kitchen")}`);
}

// ---- placement helpers ------------------------------------------------------------------
async function boardOrder(orderNumber) {
  const r = await call(cookieA, "GET", `/api/orders/board?branchId=${BRANCH_ID}`);
  return (r.data?.orders ?? []).find((o) => o.order_number === orderNumber);
}
async function dailyGross() {
  const r = await call(cookieA, "GET", `/api/reports/daily-sales?branchId=${BRANCH_ID}&from=${TODAY}&to=${TODAY}`);
  return r.data?.days?.[0]?.totals?.gross_paisa ?? null;
}
const grossBase = await dailyGross();

// ---- placement 1: delivery with TAMPERED prices ------------------------------------------
let online1Id = null;
let online1Number = null;
{
  const r = await pub("POST", "/api/storefront/test-a/order", {
    customerName: "Online Buyer",
    phone: PHONE_LOCAL,
    fulfillment: "delivery",
    address: "House 1, P8 Street",
    note: "extra spicy",
    grandTotalPaisa: 100,
    expectedTotalPaisa: 100,
    lines: [
      { itemId: zinger.id, addons: [{ id: cheese.id, qty: 1, pricePaisa: 1 }], qty: 1, pricePaisa: 1 },
      { itemId: lassi.id, qty: 1, price: 0.01 },
    ],
  });
  const o = r.data?.order;
  online1Number = o?.order_number;
  const ok = r.status === 201 && typeof online1Number === "number" &&
    o?.status === "pending" && o?.grand_total_paisa === 89000 &&
    o?.delivery_fee_paisa === 15000 && !("id" in (o ?? {})) &&
    (o?.message ?? "").includes("will confirm");
  report(ok, "36. tampered delivery placement: 201, engine total 89000 (61000 items + 1700 service + 11300 tax + 15000 fee), no order id leaked",
    `status=${r.status} total=${o?.grand_total_paisa} number=${online1Number}`);
  const board = await boardOrder(online1Number);
  online1Id = board?.id ?? null;
  const detail = online1Id
    ? await call(cookieA, "GET", `/api/till/orders/${online1Id}`)
    : { data: {} };
  const okBoard = Boolean(board) && board?.source === "online" &&
    board?.online_status === "pending" && board?.status === "open" &&
    board?.kitchen?.state === "not_sent" &&
    (detail.data?.order?.tickets ?? [1]).length === 0 &&
    detail.data?.order?.customer?.phone === PHONE_LOCAL &&
    detail.data?.order?.online_note === "extra spicy";
  report(okBoard, "37. board: online order pending with badge data, kitchen 'not_sent', ZERO tickets, customer + note attached",
    `board=${Boolean(board)} tickets=${detail.data?.order?.tickets?.length} kitchen=${board?.kitchen?.state}`);
  if (!online1Id) process.exit(1);
}

// ---- placement 2: pickup, to be rejected ---------------------------------------------------
let online2Id = null;
let cashMethodId = null;
{
  const methods = await call(cookieA, "GET", "/api/settings/payment-methods");
  cashMethodId = (methods.data?.paymentMethods ?? []).find((m) => m.type === "cash")?.id;
  const r = await pub("POST", "/api/storefront/test-a/order", {
    customerName: "Reject Me",
    phone: "0300 9998877",
    fulfillment: "pickup",
    lines: [{ itemId: zinger.id, qty: 1 }],
  });
  const num = r.data?.order?.order_number;
  const board = await boardOrder(num);
  online2Id = board?.id ?? null;
  report(r.status === 201 && r.data?.order?.grand_total_paisa === 46800 && Boolean(online2Id),
    "38. pickup placement 2 booked at engine total 46800", `status=${r.status} total=${r.data?.order?.grand_total_paisa}`);
  const rej = await call(cookieA, "POST", `/api/orders/${online2Id}/reject`, { reason: "P8 test rejection" });
  const after = rej.data?.order;
  const payTry = await call(cookieA, "POST", `/api/till/orders/${online2Id}/pay`, {
    payments: [{ paymentMethodId: cashMethodId, amountPaisa: 46800, tenderedPaisa: 46800 }],
  });
  const grossAfter = await dailyGross();
  const ok = rej.status === 200 && after?.status === "rejected" &&
    after?.online_status === "rejected" &&
    after?.online_reject_reason === "P8 test rejection" &&
    (after?.tickets ?? []).length === 0 &&
    payTry.status === 400 && grossAfter === grossBase;
  report(ok, "39. reject: terminal 'rejected' with reason, no tickets, cannot be paid, Daily Sales unmoved",
    `reject=${rej.status} status=${after?.status} payTry=${payTry.status} gross=${grossAfter} base=${grossBase}`);
}

// ---- accept placement 1, pay at the till, assign a rider --------------------------------------
{
  const acc = await call(cookieA, "POST", `/api/orders/${online1Id}/accept`, {});
  const tickets = acc.data?.tickets ?? [];
  const okAcc = acc.status === 200 &&
    acc.data?.order?.online_status === "accepted" &&
    tickets.length === 2;
  report(okAcc, "40. accept: online_status=accepted and exactly 2 kitchen tickets created AT ACCEPTANCE (Grill + Bar)",
    `accept=${acc.status} tickets=${tickets.length} stations=${tickets.map((t) => t.station_name).join("/")}`);
  const payRes = await call(cookieA, "POST", `/api/till/orders/${online1Id}/pay`, {
    payments: [{ paymentMethodId: cashMethodId, amountPaisa: 89000, tenderedPaisa: 89000 }],
  });
  const grossAfter = await dailyGross();
  report(payRes.status === 200 && payRes.data?.order?.status === "paid" && grossAfter === grossBase + 89000,
    "41. accepted online order paid at the till (89000); Daily Sales grew by exactly its total",
    `pay=${payRes.status} gross=${grossAfter} expected=${grossBase + 89000}`);
  // The rider is THIS suite's own seeded user (scripts/phase8-seed.mjs)
  // — never a shared Phase 3/6 rider, whose suites delete + re-seed
  // their users and would be FK-blocked by this assignment.
  const riderId = cfg.P8_RIDER_ID;
  if (!riderId) {
    report(false, "42. rider assignment", "P8_RIDER_ID missing (phase8-seed did not run)");
  } else {
    const asg = await call(cookieA, "POST", `/api/till/orders/${online1Id}/rider`, { riderUserId: riderId });
    report(asg.status === 200 && asg.data?.order?.delivery_assignment?.rider_user_id === riderId,
      "42. Phase 6 delivery assignment applies to the accepted online order",
      `assign=${asg.status} rider=${asg.data?.order?.delivery_assignment?.rider_user_id === riderId}`);
  }
}

// ---- same customer, phone in another format ------------------------------------------------------
{
  const r = await pub("POST", "/api/storefront/test-a/order", {
    customerName: "Online Buyer",
    phone: PHONE_INTL,
    fulfillment: "pickup",
    lines: [{ itemId: lassi.id, qty: 1 }],
  });
  const num = r.data?.order?.order_number;
  const board = await boardOrder(num);
  const search = await call(cookieA, "GET", `/api/customers?q=${PHONE_LOCAL.slice(-7)}`);
  const matches = (search.data?.customers ?? []).filter(
    (c) => c.phone_normalized === PHONE_NORM,
  );
  const okPlaced = r.status === 201 && Boolean(board?.id);
  report(okPlaced && matches.length === 1 && matches[0].total_orders === 2,
    "43. phone in '+92…' format matched the SAME customer as the local format (one record, 2 orders: paid online + this open one)",
    `placed=${r.status} matches=${matches.length} total_orders=${matches[0]?.total_orders}`);
  const rej = await call(cookieA, "POST", `/api/orders/${board.id}/reject`, { reason: "P8 cleanup" });
  const after = await call(cookieA, "GET", `/api/customers?q=${PHONE_LOCAL.slice(-7)}`);
  const m2 = (after.data?.customers ?? []).find((c) => c.phone_normalized === PHONE_NORM);
  report(rej.status === 200 && m2?.total_orders === 1,
    "44. after rejecting that order, the customer's order count drops to 1 — a rejected order is not an order",
    `reject=${rej.status} total_orders=${m2?.total_orders}`);
}

// ---- gates: min order, accepting=false --------------------------------------------------------------
{
  await call(cookieA, "PUT", "/api/settings/storefront", { minOrderPaisa: 100000 });
  const r = await pub("POST", "/api/storefront/test-a/order", {
    customerName: "Small Order",
    phone: "0300 7776655",
    fulfillment: "pickup",
    lines: [{ itemId: zinger.id, qty: 1 }],
  });
  report(r.status === 400 && r.data?.code === "MIN_ORDER_NOT_MET",
    "45. min-order gate: items 38000 < minimum 100000 -> 400 MIN_ORDER_NOT_MET",
    `status=${r.status} code=${r.data?.code}`);
  await call(cookieA, "PUT", "/api/settings/storefront", { minOrderPaisa: 0, acceptingOrders: false });
  const pubGet = await pub("GET", "/api/storefront/test-a");
  const blocked = await pub("POST", "/api/storefront/test-a/order", {
    customerName: "Too Late",
    phone: "0300 7776655",
    fulfillment: "pickup",
    lines: [{ itemId: zinger.id, qty: 1 }],
  });
  report(pubGet.status === 200 && pubGet.data?.settings?.accepting_orders === false &&
    blocked.status === 409 && blocked.data?.code === "NOT_ACCEPTING",
    "46. accepting=false: menu still public with accepting_orders=false, placement blocked server-side 409 NOT_ACCEPTING",
    `get=${pubGet.status} accepting=${pubGet.data?.settings?.accepting_orders} post=${blocked.status} code=${blocked.data?.code}`);
  await call(cookieA, "PUT", "/api/settings/storefront", { acceptingOrders: true });
}

// ---- rate limit on B's slug (isolated counter key) -------------------------------------------------------
{
  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const r = await pub("POST", "/api/storefront/test-b/order", {
      customerName: "Spam",
      phone: "0300 0000000",
      fulfillment: "pickup",
      lines: [{ itemId: zinger.id, qty: 1 }],
    });
    statuses.push(r.status);
  }
  const firstTenOk = statuses.slice(0, 10).every((s) => s === 404);
  const limited = statuses.slice(10).some((s) => s === 429);
  report(firstTenOk && limited,
    "47. rate limit: first 10 rapid placements pass the guard (404 — B is disabled), the guard trips 429 within the next two",
    statuses.join(","));
}

// ---- isolation: B cannot touch A's online order ------------------------------------------------------------
{
  const bAccept = await call(cookieB, "POST", `/api/orders/${online1Id}/accept`, {});
  const bBoard = await call(cookieB, "GET", `/api/orders/board?branchId=${BRANCH_ID}`);
  const bDetail = await call(cookieB, "GET", `/api/till/orders/${online1Id}`);
  report(bAccept.status === 404 && (bBoard.data?.orders ?? []).length === 0 && bDetail.status === 404,
    "48. tenant isolation: B cannot accept A's order (404), sees an empty board for A's branch, cannot read the order (404)",
    `accept=${bAccept.status} board=${(bBoard.data?.orders ?? []).length} detail=${bDetail.status}`);
}

console.log(`RESULT ONLINE_ORDER_ID=${online1Id}`);
console.log(`RESULT ONLINE_ORDER_NUMBER=${online1Number}`);
console.log(`RESULT REJECTED_ORDER_ID=${online2Id}`);
console.log(`RESULT ONLINE_PHONE_NORM=${PHONE_NORM}`);
console.log(failures === 0 ? "== PHASE8 HTTP (part 3): ALL PASSED ==" : `== PHASE8 HTTP (part 3): ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
