// Phase 3 (KDS + Boards + Customers) HTTP tests against the STAGING app.
// Usage: node phase3-http.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000 — the compose network)
//        The users file additionally carries RIDER_ID (seeded by the
//        shell wrapper) for the rider-assignment assertions.
//
// The NOSH failures under test:
//   * a till order MUST reach the kitchen — tickets are asserted in the
//     create response, per station, for every line, incl. the unrouted
//     category falling back to the default station;
//   * a back-office customer MUST be findable at the till by phone in
//     any format (03xx / +92… / 923xx / partial) — asserted via the same
//     /api/customers search the till picker uses.

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase3-http.mjs <STAGING_TEST_USERS.txt>");
  process.exit(2);
}
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}

const TS = Date.now().toString(36);
// Per-run unique phone numbers (the suite must stay green on re-runs —
// fixed numbers collide with the previous run's customers, which is the
// dedupe doing its job).
const NOW = String(Date.now());
const PHONE1_LOCAL = `03${NOW.slice(-9)}`; // 03xxxxxxxxx
const PHONE1_NORM = `92${PHONE1_LOCAL.slice(1)}`;
const PHONE2_LOCAL = `032${NOW.slice(-8)}`;
const PHONE2_NORM = `92${PHONE2_LOCAL.slice(1)}`;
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

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging tenants A/B");
  process.exit(1);
}
const me = await call(cookieA, "GET", "/api/me");
const myUserId = me.data?.user?.id;

// ---- setup: stations, categories, routing, items, session, method ---------
const branchesA = await call(cookieA, "GET", "/api/branches");
const branchId = branchesA.data?.branches?.[0]?.id;

const grill = await call(cookieA, "POST", "/api/kds/stations", {
  branchId, name: `P3 Grill ${TS}`,
});
const bar = await call(cookieA, "POST", "/api/kds/stations", {
  branchId, name: `P3 Bar ${TS}`,
});
const pass = await call(cookieA, "POST", "/api/kds/stations", {
  branchId, name: `P3 Pass ${TS}`, isDefault: true,
});
const grillId = grill.data?.station?.id;
const barId = bar.data?.station?.id;
const passId = pass.data?.station?.id;

const catMains = await call(cookieA, "POST", "/api/menu/categories", { name: `P3 Mains ${TS}` });
const catDrinks = await call(cookieA, "POST", "/api/menu/categories", { name: `P3 Drinks ${TS}` });
const catMisc = await call(cookieA, "POST", "/api/menu/categories", { name: `P3 Misc ${TS}` });
const mainsId = catMains.data?.category?.id;
const drinksId = catDrinks.data?.category?.id;
const miscId = catMisc.data?.category?.id;

await call(cookieA, "PUT", "/api/kds/routing", { branchId, categoryId: mainsId, stationId: grillId });
await call(cookieA, "PUT", "/api/kds/routing", { branchId, categoryId: drinksId, stationId: barId });
// misc deliberately unrouted -> must fall back to the default station.

const itemMains = await call(cookieA, "POST", "/api/menu/items", {
  name: `P3 Steak ${TS}`, price: "1500", categoryId: mainsId,
});
const itemDrinks = await call(cookieA, "POST", "/api/menu/items", {
  name: `P3 Mint Cooler ${TS}`, price: "250", categoryId: drinksId,
});
const itemMisc = await call(cookieA, "POST", "/api/menu/items", {
  name: `P3 Fries ${TS}`, price: "300", categoryId: miscId,
});
const steakId = itemMains.data?.item?.id;
const coolerId = itemDrinks.data?.item?.id;
const friesId = itemMisc.data?.item?.id;

const cash = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P3 Cash ${TS}`, type: "cash",
});
const cashId = cash.data?.paymentMethod?.id;

const setupOk = Boolean(branchId && grillId && barId && passId && mainsId && drinksId && miscId && steakId && coolerId && friesId && cashId);
report(setupOk, "0. setup: 3 stations (Pass = default), 3 categories, routing for 2, items, cash method",
  `grill=${grill.status} bar=${bar.status} pass=${pass.status} steak=${itemMains.status}`);
if (!setupOk) process.exit(1);

let sessionId = null;
{
  let open = await call(cookieA, "POST", "/api/till/sessions", {
    branchId, openingFloatPaisa: 10000,
  });
  if (open.status === 409 && open.data?.session?.id) {
    const oldId = open.data.session.id;
    const detail = await call(cookieA, "GET", `/api/till/sessions/${oldId}`);
    const expected = detail.data?.summary?.expected_paisa ?? 0;
    await call(cookieA, "POST", `/api/till/sessions/${oldId}/close`, { blindCountPaisa: expected });
    open = await call(cookieA, "POST", "/api/till/sessions", {
      branchId, openingFloatPaisa: 10000,
    });
  }
  sessionId = open.data?.session?.id;
  report(open.status === 201 && Boolean(sessionId), "0b. till session open", `status=${open.status}`);
  if (!sessionId) process.exit(1);
}

// ---- 1. unauthenticated -------------------------------------------------------
{
  const a = await call(null, "GET", "/api/kds/tickets");
  const b = await call(null, "GET", "/api/customers");
  const c = await call(null, "GET", "/api/orders/board");
  report(a.status === 401 && b.status === 401 && c.status === 401,
    "1. unauthenticated kds/customers/board are 401", `kds=${a.status} cust=${b.status} board=${c.status}`);
}

// ---- 2. stations + routing read back -------------------------------------------
{
  const st = await call(cookieA, "GET", `/api/kds/stations?branchId=${branchId}`);
  const mine = (st.data?.stations ?? []).filter((s) => [grillId, barId, passId].includes(s.id));
  const rt = await call(cookieA, "GET", `/api/kds/routing?branchId=${branchId}`);
  const rows = rt.data?.routing ?? [];
  const ok =
    mine.length === 3 &&
    mine.find((s) => s.id === passId)?.is_default === true &&
    rows.find((r) => r.category_id === mainsId)?.station_id === grillId &&
    rows.find((r) => r.category_id === drinksId)?.station_id === barId &&
    rows.find((r) => r.category_id === miscId)?.station_id === null;
  report(ok, "2. stations list + routing read back (misc unrouted = null)", `stations=${mine.length}`);
}

// ---- 3-5. customers: create, dedupe, find-by-any-format -------------------------
let customerId = null;
{
  const created = await call(cookieA, "POST", "/api/customers", {
    name: `P3 Ahmad ${TS}`,
    phone: `${PHONE1_LOCAL.slice(0, 4)} ${PHONE1_LOCAL.slice(4)}`,
    address: "Blue Area, Islamabad",
  });
  customerId = created.data?.customer?.id;
  const okCreate =
    created.status === 201 &&
    created.data?.customer?.phone_normalized === PHONE1_NORM;
  report(okCreate, "3. back-office customer created; phone normalized to country format",
    `status=${created.status} normalized=${created.data?.customer?.phone_normalized} expected=${PHONE1_NORM}`);

  const dup = await call(cookieA, "POST", "/api/customers", {
    name: `P3 Ahmad Clone ${TS}`, phone: `+${PHONE1_NORM}`,
  });
  report(dup.status === 409 && dup.data?.code === "CUSTOMER_PHONE_EXISTS" && dup.data?.customer?.id === customerId,
    "4. duplicate phone in another format -> 409 naming the existing record",
    `status=${dup.status} code=${dup.data?.code}`);

  const byLocal = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(PHONE1_LOCAL)}`);
  const byIntl = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(`+${PHONE1_NORM}`)}`);
  const byBare = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(PHONE1_NORM)}`);
  const byPartial = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(PHONE1_LOCAL.slice(-7))}`);
  const byName = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(`Ahmad ${TS}`)}`);
  const found = (r) => (r.data?.customers ?? []).some((c) => c.id === customerId);
  const ok = found(byLocal) && found(byIntl) && found(byBare) && found(byPartial) && found(byName);
  report(ok, "5. till-style lookup finds the customer by 03xx, +92, 923, partial digits AND name",
    `local=${found(byLocal)} intl=${found(byIntl)} bare=${found(byBare)} partial=${found(byPartial)} name=${found(byName)}`);
}

// ---- 6. the order: tickets for EVERY line, correct stations ----------------------
let orderId = null;
let tickets = [];
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "dine_in", customerId,
    lines: [
      { itemId: steakId, qty: 1 },
      { itemId: coolerId, qty: 2 },
      { itemId: friesId, qty: 1 },
    ],
  });
  const o = r.data?.order;
  orderId = o?.id;
  tickets = r.data?.tickets ?? [];
  const byStation = new Map(tickets.map((t) => [t.station_id, t]));
  const itemRows = tickets.reduce((n, t) => n + (t.items?.length ?? 0), 0);
  const ok =
    r.status === 201 &&
    o?.customer_id === customerId &&
    o?.customer?.id === customerId &&
    tickets.length === 3 &&
    byStation.has(grillId) && byStation.has(barId) && byStation.has(passId) &&
    tickets.every((t) => t.status === "new" && t.kot_round === 1);
  report(ok, "6. order create returns 3 tickets (Grill + Bar + default Pass for the unrouted line), all 'new'",
    `status=${r.status} tickets=${tickets.length} stations=${[...byStation.keys()].length} itemRows=${itemRows}`);
  console.log(`RESULT ORDER_ID=${orderId}`);
  console.log(`RESULT CUSTOMER_ID=${customerId}`);
}

// ---- 7. KDS board API shows the tickets with lines --------------------------------
{
  const r = await call(cookieA, "GET", `/api/kds/tickets?branchId=${branchId}`);
  const mine = (r.data?.tickets ?? []).filter((t) => t.order_id === orderId);
  const steakTicket = mine.find((t) => t.station_id === grillId);
  const ok =
    mine.length === 3 &&
    steakTicket?.items?.[0]?.name_snapshot?.includes("Steak") &&
    mine.every((t) => t.stale === false);
  report(ok, "7. KDS feed lists all 3 tickets with line snapshots, none stale",
    `tickets=${mine.length} steak=${steakTicket?.items?.[0]?.name_snapshot}`);
}

// ---- 8. acknowledge: who + when, and the board SEES it ------------------------------
{
  const grillTicket = tickets.find((t) => t.station_id === grillId);
  const ack = await call(cookieA, "POST", `/api/kds/tickets/${grillTicket.id}/acknowledge`);
  const t = ack.data?.ticket;
  const board = await call(cookieA, "GET", `/api/orders/board?branchId=${branchId}`);
  const bo = (board.data?.orders ?? []).find((o) => o.id === orderId);
  const ok =
    ack.status === 200 &&
    t?.status === "acknowledged" &&
    t?.acknowledged_by === myUserId &&
    Boolean(t?.acknowledged_at) &&
    bo?.kitchen?.state === "in_kitchen" &&
    bo?.kitchen?.acknowledged === true &&
    bo?.customer_name?.includes("Ahmad");
  report(ok, "8. acknowledge stamps user+time; board shows in_kitchen + acknowledged + customer",
    `ack=${ack.status} by=${t?.acknowledged_by === myUserId} boardState=${bo?.kitchen?.state} boardAck=${bo?.kitchen?.acknowledged}`);
}

// ---- 9. transitions: invalid jump refused, full flow works ---------------------------
{
  const barTicket = tickets.find((t) => t.station_id === barId);
  const passTicket = tickets.find((t) => t.station_id === passId);
  const badServe = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/serve`);
  const ack = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/acknowledge`);
  const start = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/start`);
  const ready = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/ready`);
  const serve = await call(cookieA, "POST", `/api/kds/tickets/${barTicket.id}/serve`);
  const ackPass = await call(cookieA, "POST", `/api/kds/tickets/${passTicket.id}/acknowledge`);
  const readyPass = await call(cookieA, "POST", `/api/kds/tickets/${passTicket.id}/ready`);
  const ok =
    badServe.status === 400 && badServe.data?.code === "INVALID_TICKET_TRANSITION" &&
    ack.data?.ticket?.status === "acknowledged" &&
    start.data?.ticket?.status === "preparing" &&
    ready.data?.ticket?.status === "ready" && Boolean(ready.data?.ticket?.ready_at) &&
    serve.data?.ticket?.status === "served" && Boolean(serve.data?.ticket?.served_at) &&
    readyPass.data?.ticket?.status === "ready";
  report(ok, "9. serve-from-new refused (400, named); ack->start->ready->serve flow stamps each step",
    `badServe=${badServe.status} start=${start.data?.ticket?.status} ready=${ready.data?.ticket?.status} serve=${serve.data?.ticket?.status}`);
}

// ---- 10. recart guard: acknowledged order cannot be rewritten --------------------------
{
  const r = await call(cookieA, "PUT", `/api/till/orders/${orderId}`, {
    lines: [{ itemId: friesId, qty: 1 }],
  });
  report(r.status === 400 && r.data?.code === "KITCHEN_IN_PROGRESS",
    "10. editing an acknowledged order -> 400 KITCHEN_IN_PROGRESS", `status=${r.status} code=${r.data?.code}`);
}

// ---- 11. KOT round 2 creates round-2 tickets ---------------------------------------------
{
  const r = await call(cookieA, "POST", `/api/till/orders/${orderId}/kot`, {});
  const t2 = r.data?.tickets ?? [];
  const ok =
    r.status === 200 && r.data?.round === 2 &&
    t2.length === 3 && t2.every((t) => t.kot_round === 2 && t.status === "new");
  report(ok, "11. KOT round 2 creates a fresh set of 3 round-2 tickets", `round=${r.data?.round} tickets=${t2.length}`);
}

// ---- 12. pay + board truth ------------------------------------------------------------------
{
  const detail = await call(cookieA, "GET", `/api/till/orders/${orderId}`);
  const total = detail.data?.order?.grand_total_paisa;
  const pay = await call(cookieA, "POST", `/api/till/orders/${orderId}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: total, tenderedPaisa: total }],
  });
  const board = await call(cookieA, "GET", `/api/orders/board?branchId=${branchId}`);
  const bo = (board.data?.orders ?? []).find((o) => o.id === orderId);
  const ok =
    pay.status === 200 && pay.data?.order?.status === "paid" &&
    bo?.status === "paid" && bo?.grand_total_paisa === total;
  report(ok, "12. pay settles; board shows paid with the engine total",
    `pay=${pay.status} boardStatus=${bo?.status} total=${total}`);
  console.log(`RESULT ORDER_TOTAL_PAISA=${total}`);
  console.log(`RESULT ORDER_NUMBER=${detail.data?.order?.order_number}`);
  console.log(`RESULT TRADING_DAY=${detail.data?.order?.trading_day}`);
}

// ---- 13. rider assignment ---------------------------------------------------------------------
{
  const riders = await call(cookieA, "GET", "/api/users/riders");
  const rider = (riders.data?.riders ?? []).find((r) => r.id === cfg.RIDER_ID);
  const assign = await call(cookieA, "POST", `/api/till/orders/${orderId}/rider`, {
    riderUserId: cfg.RIDER_ID,
  });
  const notRider = await call(cookieA, "POST", `/api/till/orders/${orderId}/rider`, {
    riderUserId: myUserId,
  });
  const board = await call(cookieA, "GET", `/api/orders/board?branchId=${branchId}`);
  const bo = (board.data?.orders ?? []).find((o) => o.id === orderId);
  const ok =
    Boolean(rider) &&
    assign.status === 200 && assign.data?.order?.rider_user_id === cfg.RIDER_ID &&
    notRider.status === 400 &&
    bo?.rider_name === rider?.full_name;
  report(ok, "13. rider list + assign works; non-rider user refused (400); board shows rider name",
    `riderFound=${Boolean(rider)} assign=${assign.status} notRider=${notRider.status} boardRider=${bo?.rider_name}`);
}

// ---- 14. merge: orders move, one record survives -------------------------------------------------
let customer2Id = null;
{
  const c2 = await call(cookieA, "POST", "/api/customers", {
    name: `P3 Ahmad Dup ${TS}`,
    phone: `${PHONE2_LOCAL.slice(0, 4)} ${PHONE2_LOCAL.slice(4)}`,
  });
  customer2Id = c2.data?.customer?.id;
  const o2 = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway", customerId: customer2Id,
    lines: [{ itemId: friesId, qty: 1 }],
  });
  const merged = await call(cookieA, "POST", `/api/customers/${customer2Id}/merge`, {
    intoId: customerId,
  });
  const winner = await call(cookieA, "GET", `/api/customers/${customerId}`);
  const loser = await call(cookieA, "GET", `/api/customers/${customer2Id}`);
  const loserSearch = await call(cookieA, "GET", `/api/customers?q=${encodeURIComponent(PHONE2_NORM)}`);
  const loserVisible = (loserSearch.data?.customers ?? []).some((c) => c.id === customer2Id);
  const reuse = await call(cookieA, "POST", "/api/customers", {
    name: `P3 Reused Number ${TS}`, phone: PHONE2_LOCAL,
  });
  const ok =
    c2.status === 201 && o2.status === 201 &&
    merged.status === 200 && (merged.data?.orders_moved ?? 0) >= 1 &&
    winner.data?.customer?.total_orders === 2 &&
    loser.data?.customer?.merged_into_id === customerId &&
    !loserVisible &&
    reuse.status === 201;
  report(ok, "14. merge moves orders (winner total_orders=2), loser retired + unsearchable, its phone reusable",
    `moved=${merged.data?.orders_moved} winnerOrders=${winner.data?.customer?.total_orders} loserVisible=${loserVisible} reuse=${reuse.status}`);
  console.log(`RESULT CUSTOMER2_ID=${customer2Id}`);
}

// ---- 15. history + CSV export equal the engine figures ----------------------------------------------
{
  const day = (await call(cookieA, "GET", `/api/till/orders/${orderId}`)).data?.order?.trading_day;
  const dayStr = String(day).slice(0, 10);
  const hist = await call(cookieA, "GET", `/api/orders/history?from=${dayStr}&to=${dayStr}&branchId=${branchId}&limit=1000`);
  const row = (hist.data?.orders ?? []).find((o) => o.id === orderId);
  const detail = await call(cookieA, "GET", `/api/till/orders/${orderId}`);
  const total = detail.data?.order?.grand_total_paisa;
  const res = await fetch(`${APP_BASE}/api/orders/history/export?from=${dayStr}&to=${dayStr}&branchId=${branchId}`, {
    headers: { cookie: cookieA },
  });
  const csv = await res.text();
  const orderNumber = detail.data?.order?.order_number;
  const line = csv.split("\n").find((l) => l.startsWith(`${orderNumber},`));
  const cols = line?.split(",") ?? [];
  const expectedTotal = `${Math.trunc(total / 100)}.${String(total % 100).padStart(2, "0")}`;
  const ok =
    Boolean(row) &&
    res.status === 200 &&
    Boolean(line) &&
    cols[10] === expectedTotal &&
    cols[12] === "paid" &&
    (cols[11] ?? "").includes("P3 Cash");
  report(ok, "15. history lists the order; CSV export row matches engine total + status + method",
    `hist=${Boolean(row)} csvTotal=${cols[10]} expected=${expectedTotal} status=${cols[12]} methods=${cols[11]}`);
}

// ---- 16. stale-order setup (the wrapper backdates it, phase3-stale.mjs judges) -------------------------
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: friesId, qty: 1 }],
  });
  const t = (r.data?.tickets ?? [])[0];
  report(r.status === 201 && Boolean(t?.id), "16. stale-candidate order created (ticket handed to wrapper)",
    `ticket=${t?.id}`);
  console.log(`RESULT STALE_TICKET_ID=${t?.id}`);
  console.log(`RESULT STALE_ORDER_ID=${r.data?.order?.id}`);
}

// ---- 17. tenant B sees none of it ----------------------------------------------------------------------
{
  const ticketsB = await call(cookieB, "GET", "/api/kds/tickets");
  const seesTicket = (ticketsB.data?.tickets ?? []).some((t) => t.order_id === orderId);
  const custB = await call(cookieB, "GET", `/api/customers?q=${encodeURIComponent(PHONE1_LOCAL)}`);
  const boardB = await call(cookieB, "GET", "/api/orders/board");
  const seesOrder = (boardB.data?.orders ?? []).some((o) => o.id === orderId);
  const ackB = await call(cookieB, "POST", `/api/kds/tickets/${tickets[0].id}/acknowledge`);
  const ok = !seesTicket && (custB.data?.customers ?? []).length === 0 && !seesOrder && ackB.status === 404;
  report(ok, "17. tenant B: no tickets, no customer, no board order; ack attempt is 404",
    `seesTicket=${seesTicket} cust=${(custB.data?.customers ?? []).length} seesOrder=${seesOrder} ackB=${ackB.status}`);
}

// ---- cleanup: close the session ---------------------------------------------------------------------------
{
  const detail = await call(cookieA, "GET", `/api/till/sessions/${sessionId}`);
  const expected = detail.data?.summary?.expected_paisa ?? 0;
  const close = await call(cookieA, "POST", `/api/till/sessions/${sessionId}/close`, {
    blindCountPaisa: expected,
  });
  report(close.status === 200, "18. session closes clean", `status=${close.status}`);
}

console.log(failures === 0 ? "== PHASE3 HTTP: ALL PASSED ==" : `== PHASE3 HTTP: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
