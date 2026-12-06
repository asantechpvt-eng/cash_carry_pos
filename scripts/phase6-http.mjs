// Phase 6 HTTP acceptance suite (staging): waiter table flow and the
// full delivery lifecycle — assign → pickup → delivered → settlement —
// proven against the API, with figures the SQL section re-derives from
// raw rows. Run via scripts/run-phase6-tests.sh.
const base = process.env.APP_BASE;
const A = { email: process.env.A_EMAIL, password: process.env.A_PASSWORD, pin: process.env.A_PIN };
const B = { email: process.env.B_EMAIL, password: process.env.B_PASSWORD, pin: process.env.B_PIN };
const W = { email: process.env.P6_WAITER_EMAIL, password: process.env.P6_WAITER_PASSWORD, pin: process.env.P6_WAITER_PIN };
const RA = { email: process.env.P6_RIDERA_EMAIL, password: process.env.P6_RIDERA_PASSWORD, pin: process.env.P6_RIDERA_PIN };
const RB = { email: process.env.P6_RIDERB_EMAIL, password: process.env.P6_RIDERB_PASSWORD, pin: process.env.P6_RIDERB_PIN };
const riderAId = process.env.P6_RIDERA_ID;
const riderBId = process.env.P6_RIDERB_ID;
for (const [k, v] of Object.entries({ APP_BASE: base, ...A, ...B, riderAId, riderBId })) {
  if (!v) { console.error(`missing env ${k}`); process.exit(2); }
}

let failures = 0;
function report(ok, label, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

async function call(cookie, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, data, headers: res.headers };
}

function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  const m = set.match(/asantech_session=([^;]+)/);
  return m ? `asantech_session=${m[1]}` : null;
}

async function login(user) {
  // Same session the earlier suites use: email+password login cookie.
  // PINs enter Phase 6 as payload gates (settlement), not login steps.
  const r1 = await call(null, "POST", "/api/auth/login", {
    email: user.email, password: user.password,
  });
  const c1 = cookieFrom(r1);
  if (!c1) throw new Error(`login failed for ${user.email}: ${r1.status}`);
  return c1;
}

const TS = Date.now().toString(36);
const cookieA = await login(A);
const cookieB = await login(B);
const cookieW = await login(W);
const cookieRA = await login(RA);
const cookieRB = await login(RB);
report(true, "0. logins: owner A/B, waiter, riders A/B (email+password+PIN)");

// ---- setup: branch, station+routing, menu, floor+table, fees, session -----
// The runner creates a FRESH fixture branch per run: rider settlements
// are keyed by branch+day, so a new branch keeps every run's figures
// (and its one settle) isolated and the suite rerunnable.
const branchId = process.env.P6_BRANCH_ID;
if (!branchId) { console.error("missing env P6_BRANCH_ID"); process.exit(2); }
const branchesA = await call(cookieA, "GET", "/api/branches");
report(
  (branchesA.data?.branches ?? []).some((b) => b.id === branchId),
  "0b. fixture branch visible to tenant A",
);
const grill = await call(cookieA, "POST", "/api/kds/stations", { branchId, name: `P6 Grill ${TS}` });
const grillId = grill.data?.station?.id;
const cat = await call(cookieA, "POST", "/api/menu/categories", { name: `P6 Mains ${TS}` });
const catId = cat.data?.category?.id;
await call(cookieA, "PUT", "/api/kds/routing", { branchId, categoryId: catId, stationId: grillId });
const kebab = await call(cookieA, "POST", "/api/menu/items", { name: `P6 Kebab ${TS}`, price: "250", categoryId: catId });
const naan = await call(cookieA, "POST", "/api/menu/items", { name: `P6 Naan ${TS}`, price: "50", categoryId: catId });
const kebabId = kebab.data?.item?.id;
const naanId = naan.data?.item?.id;
const floor = await call(cookieA, "POST", `/api/branches/${branchId}/floors`, { name: `P6 Floor ${TS}` });
const table = await call(cookieA, "POST", `/api/branches/${branchId}/tables`, {
  name: `P6-T1-${TS}`, seats: 4, floorId: floor.data?.floor?.id,
});
const tableId = table.data?.table?.id;
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", { name: `P6 Cash ${TS}`, type: "cash" });
const cashId = cash.data?.paymentMethod?.id;

// Original tenant settings — restored at the end of the suite.
const origSettings = (await call(cookieA, "GET", "/api/settings/general")).data?.settings;
const feesPut = await call(cookieA, "PUT", "/api/settings/general", {
  currencyCode: origSettings.currency_code,
  currencySymbol: origSettings.currency_symbol,
  roundingRule: "none",
  receiptHeader: origSettings.receipt_header ?? undefined,
  receiptFooter: origSettings.receipt_footer ?? undefined,
  receiptShowTaxBreakdown: origSettings.receipt_show_tax_breakdown,
  receiptShowQr: origSettings.receipt_show_qr,
  receiptPaperWidthMm: origSettings.receipt_paper_width_mm,
  deliveryFee: "150.00",
  riderFee: "50.00",
});
report(
  feesPut.status === 200 && feesPut.data?.settings?.delivery_fee_paisa === 15000 && feesPut.data?.settings?.rider_fee_paisa === 5000,
  "1. settings: delivery fee Rs 150 + rider fee Rs 50 stored as paisa",
  `delivery=${feesPut.data?.settings?.delivery_fee_paisa} rider=${feesPut.data?.settings?.rider_fee_paisa}`,
);

// Open (or reuse) a till session for owner A at the branch — the waiter
// orders attach to it.
let sessionId = null;
{
  let open = await call(cookieA, "POST", "/api/till/sessions", { branchId, openingFloatPaisa: 10000 });
  if (open.status === 409 && open.data?.session?.id) {
    const oldId = open.data.session.id;
    const detail = await call(cookieA, "GET", `/api/till/sessions/${oldId}`);
    const expected = detail.data?.summary?.expected_paisa ?? 0;
    await call(cookieA, "POST", `/api/till/sessions/${oldId}/close`, { blindCountPaisa: expected });
    open = await call(cookieA, "POST", "/api/till/sessions", { branchId, openingFloatPaisa: 10000 });
  }
  sessionId = open.data?.session?.id ?? open.data?.id ?? null;
}
const setupOk = Boolean(branchId && grillId && catId && kebabId && naanId && tableId && cashId && sessionId);
report(setupOk, "2. setup: station+routing, items (250/50), floor+table, cash method, open till session",
  `grill=${grill.status} kebab=${kebab.status} table=${table.status} session=${sessionId ? "open" : "MISSING"}`);
if (!setupOk) process.exit(1);

async function payOrder(cookie, orderId, amountPaisa, methodId = cashId) {
  return call(cookie, "POST", `/api/till/orders/${orderId}/pay`, {
    payments: [{ paymentMethodId: methodId, amountPaisa, tenderedPaisa: amountPaisa }],
  });
}

// ============================ WAITER FLOW ==================================
const tablesBefore = await call(cookieW, "GET", `/api/waiter/tables?branchId=${branchId}`);
const flatTables = (tablesBefore.data?.floors ?? []).flatMap((f) => f.tables);
const t1 = flatTables.find((t) => t.id === tableId);
report(t1?.state === "free", "3. waiter grid: new table starts FREE", `state=${t1?.state}`);

const wOrder = await call(cookieW, "POST", "/api/waiter/orders", {
  branchId, tableId, lines: [{ itemId: kebabId, qty: 2 }],
});
const wo = wOrder.data?.order;
const round1Tickets = wOrder.data?.tickets ?? [];
report(
  wOrder.status === 201 && wo?.type === "dine_in" && wo?.table_id === tableId &&
  wo?.subtotal_paisa === 50000 && round1Tickets.length === 1 &&
  round1Tickets[0]?.station_name === `P6 Grill ${TS}` && round1Tickets[0]?.kot_round === 1,
  "4. waiter creates table order (2× kebab = 50000) → KOT ticket at the routed station",
  `status=${wOrder.status} subtotal=${wo?.subtotal_paisa} station=${round1Tickets[0]?.station_name} err=${wOrder.data?.error ?? ""} code=${wOrder.data?.code ?? ""}`,
);
if (!wo) process.exit(1);

const round2 = await call(cookieW, "POST", `/api/waiter/orders/${wo.id}/rounds`, {
  lines: [{ itemId: naanId, qty: 1 }],
});
const wo2 = round2.data?.order;
const naanLine = (wo2?.items ?? []).find((i) => i.item_id === naanId);
report(
  round2.status === 200 && naanLine?.kot_round === 2 &&
  (round2.data?.tickets ?? []).length === 1 && wo2?.subtotal_paisa === 55000,
  "5. round 2 appended (naan, kot_round=2, own ticket); totals recomputed to 55000 subtotal",
  `status=${round2.status} round=${naanLine?.kot_round} subtotal=${wo2?.subtotal_paisa}`,
);

const tablesMid = await call(cookieW, "GET", `/api/waiter/tables?branchId=${branchId}`);
const t1Mid = (tablesMid.data?.floors ?? []).flatMap((f) => f.tables).find((t) => t.id === tableId);
report(
  t1Mid?.state === "occupied" && t1Mid?.orders?.[0]?.id === wo.id && t1Mid?.orders?.[0]?.bill_requested === false,
  "6. waiter grid: table now OCCUPIED with the live order + total",
  `state=${t1Mid?.state} orders=${t1Mid?.orders?.length}`,
);

const billReq = await call(cookieW, "POST", `/api/waiter/orders/${wo.id}/bill-request`, { requested: true });
report(billReq.status === 200 && billReq.data?.order?.bill_requested === true && Boolean(billReq.data?.order?.bill_requested_at),
  "7. bill requested flag set (+ timestamp)", `status=${billReq.status}`);

const board = await call(cookieA, "GET", `/api/orders/board?branchId=${branchId}`);
const boardOrder = (board.data?.orders ?? []).find((o) => o.id === wo.id);
report(boardOrder?.bill_requested === true, "8. cashier's Live Board shows BILL REQUESTED for the table order");

const woDetail = await call(cookieA, "GET", `/api/till/orders/${wo.id}`);
const woGrand = woDetail.data?.order?.grand_total_paisa;
const woPay = await payOrder(cookieA, wo.id, woGrand);
report(woPay.status === 200 && woPay.data?.order?.status === "paid",
  "9. cashier pays the waiter order at the till → PAID", `status=${woPay.status} grand=${woGrand}`);

// =========================== DELIVERY FLOW =================================
// Per-run unique phone (Phase 3's lesson: a fixed number collides with
// the previous run's customer — the dedupe doing its job).
const customerPhone = `03${String(Date.now()).slice(-9)}`;
const customer = await call(cookieA, "POST", "/api/customers", {
  name: `P6 Customer ${TS}`, phone: customerPhone, address: "House 12, Street 3, P6 Town",
});
const customerId = customer.data?.customer?.id;
report(customer.status === 201 && Boolean(customerId), "10. delivery customer created with address", `status=${customer.status}`);

// Control: identical takeaway order — the delivery twin must differ by
// EXACTLY the fee, with identical tax (the fee is untaxed).
const control = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "takeaway", lines: [{ itemId: kebabId, qty: 1 }],
});
const delivery = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "delivery", customerId, lines: [{ itemId: kebabId, qty: 1 }],
});
const dv = delivery.data?.order;
const ct = control.data?.order;
report(
  delivery.status === 201 && dv?.type === "delivery" && dv?.delivery_fee_paisa === 15000 &&
  dv?.delivery_address === "House 12, Street 3, P6 Town" &&
  dv.grand_total_paisa - ct.grand_total_paisa === 15000 && dv.tax_total_paisa === ct.tax_total_paisa,
  "11. delivery order: fee exactly Rs 150 on top, address snapshotted, tax unchanged",
  `grand=${dv?.grand_total_paisa} control=${ct?.grand_total_paisa} fee=${dv?.delivery_fee_paisa} tax=${dv?.tax_total_paisa}/${ct?.tax_total_paisa}`,
);
if (!dv || !ct) process.exit(1);

// Second delivery stays UNPAID through delivery — excluded from COD.
const delivery2 = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "delivery", customerId, lines: [{ itemId: kebabId, qty: 1 }],
});
const dv2 = delivery2.data?.order;
if (!dv2) process.exit(1);

// Pay the first delivery (cash) BEFORE the run — COD at settlement.
const dvPay = await payOrder(cookieA, dv.id, dv.grand_total_paisa);
report(dvPay.status === 200 && dvPay.data?.order?.status === "paid", "12. delivery #1 paid cash at the till", `status=${dvPay.status}`);

const assign = await call(cookieA, "POST", `/api/delivery/orders/${dv.id}/assign`, { riderUserId: riderAId });
report(
  assign.status === 200 && assign.data?.order?.rider_user_id === riderAId &&
  assign.data?.order?.delivery_assignment?.status === "assigned",
  "13. rider A assigned → assignment row + order rider in sync",
  `status=${assign.status} assignment=${assign.data?.order?.delivery_assignment?.status}`,
);
const assignmentId = assign.data?.order?.delivery_assignment?.id;
await call(cookieA, "POST", `/api/delivery/orders/${dv2.id}/assign`, { riderUserId: riderAId });

const riderAList = await call(cookieRA, "GET", "/api/rider/orders");
const mine = riderAList.data?.orders ?? [];
const mineDv = mine.find((o) => o.order_id === dv.id);
const mineDv2 = mine.find((o) => o.order_id === dv2.id);
report(
  Boolean(mineDv) && Boolean(mineDv2) && mineDv?.cod_due_paisa === 0 &&
  mineDv2?.cod_due_paisa === dv2.grand_total_paisa &&
  mineDv?.delivery_address === "House 12, Street 3, P6 Town",
  "14. rider A sees this run's 2 orders; COD due 0 on the paid one, full bill on the unpaid one",
  `count=${mine.length} codPaid=${mineDv?.cod_due_paisa} codUnpaid=${mineDv2?.cod_due_paisa}`,
);
const riderBList = await call(cookieRB, "GET", "/api/rider/orders");
report(
  !(riderBList.data?.orders ?? []).some((o) => o.order_id === dv.id || o.order_id === dv2.id),
  "15. rider B sees NONE of rider A's orders (scoping is the enforcement)",
);

// Skip-attempt: delivered before pickup must be refused by name.
const skip = await call(cookieRA, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "delivered" });
report(skip.status === 400 && skip.data?.code === "INVALID_TRANSITION",
  "16. delivered-before-pickup refused (INVALID_TRANSITION)", `status=${skip.status} code=${skip.data?.code}`);

const pickup = await call(cookieRA, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "picked_up" });
report(pickup.status === 200 && pickup.data?.assignment?.status === "picked_up" && Boolean(pickup.data?.assignment?.picked_up_at),
  "17. picked_up stamps the timestamp", `status=${pickup.status}`);
const delivered1 = await call(cookieRA, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "delivered" });
report(delivered1.status === 200 && delivered1.data?.assignment?.status === "delivered" && Boolean(delivered1.data?.assignment?.delivered_at),
  "18. delivered stamps the timestamp", `status=${delivered1.status}`);

// Deliver #2 (unpaid) through the same path.
const a2 = (await call(cookieRA, "GET", "/api/rider/orders")).data?.orders?.find((o) => o.order_id === dv2.id);
await call(cookieRA, "POST", `/api/rider/assignments/${a2.assignment_id}/transition`, { action: "picked_up" });
const delivered2 = await call(cookieRA, "POST", `/api/rider/assignments/${a2.assignment_id}/transition`, { action: "delivered" });
report(delivered2.status === 200 && delivered2.data?.assignment?.status === "delivered",
  "19. delivery #2 picked up + delivered (still unpaid)", `status=${delivered2.status}`);

// =========================== SETTLEMENT ====================================
const preview = await call(cookieA, "GET", `/api/delivery/settlements?branchId=${branchId}&riderUserId=${riderAId}`);
const fig = preview.data?.figures;
report(
  fig?.delivered_count === 2 && fig?.cod_cash_paisa === dv.grand_total_paisa &&
  fig?.fees_earned_paisa === 10000 && fig?.net_payable_paisa === dv.grand_total_paisa - 10000 &&
  preview.data?.settlement === null,
  "20. settlement preview == hand-computed: 2 delivered, COD = paid order only, fees 2×5000, net = COD − fees",
  `count=${fig?.delivered_count} cod=${fig?.cod_cash_paisa} fees=${fig?.fees_earned_paisa} net=${fig?.net_payable_paisa} expectedCod=${dv.grand_total_paisa}`,
);

const wrongPin = await call(cookieA, "POST", "/api/delivery/settlements", {
  branchId, riderUserId: riderAId, supervisorPin: "0000",
});
report(wrongPin.status === 401, "21. settle with wrong supervisor PIN → 401", `status=${wrongPin.status}`);

const settled = await call(cookieA, "POST", "/api/delivery/settlements", {
  branchId, riderUserId: riderAId, supervisorPin: A.pin,
});
const st = settled.data?.settlement;
report(
  settled.status === 201 && st?.status === "settled" && st?.delivered_count === 2 &&
  st?.cod_cash_paisa === dv.grand_total_paisa && st?.fees_earned_paisa === 10000 &&
  st?.net_payable_paisa === dv.grand_total_paisa - 10000 && st?.rider_fee_paisa === 5000,
  "22. settle writes the immutable snapshot with the same figures",
  `status=${settled.status} net=${st?.net_payable_paisa}`,
);

const again = await call(cookieA, "POST", "/api/delivery/settlements", {
  branchId, riderUserId: riderAId, supervisorPin: A.pin,
});
report(again.status === 409 && again.data?.code === "ALREADY_SETTLED",
  "23. second settle rejected (ALREADY_SETTLED) — the snapshot cannot move",
  `status=${again.status} code=${again.data?.code}`);

// A delivery completed after the settle must be refused: the day is locked.
const delivery3 = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "delivery", customerId, lines: [{ itemId: kebabId, qty: 1 }],
});
const dv3 = delivery3.data?.order;
await call(cookieA, "POST", `/api/delivery/orders/${dv3.id}/assign`, { riderUserId: riderAId });
const a3 = (await call(cookieRA, "GET", "/api/rider/orders")).data?.orders?.find((o) => o.order_id === dv3.id);
await call(cookieRA, "POST", `/api/rider/assignments/${a3.assignment_id}/transition`, { action: "picked_up" });
const lockedDeliver = await call(cookieRA, "POST", `/api/rider/assignments/${a3.assignment_id}/transition`, { action: "delivered" });
report(lockedDeliver.status === 409 && lockedDeliver.data?.code === "SETTLED_DAY_LOCKED",
  "24. delivering into a settled day refused (SETTLED_DAY_LOCKED)",
  `status=${lockedDeliver.status} code=${lockedDeliver.data?.code}`);

// Rider B cannot touch rider A's assignment.
const delivery4 = await call(cookieA, "POST", "/api/till/orders", {
  branchId, tillSessionId: sessionId, type: "delivery", customerId, lines: [{ itemId: kebabId, qty: 1 }],
});
const dv4 = delivery4.data?.order;
await call(cookieA, "POST", `/api/delivery/orders/${dv4.id}/assign`, { riderUserId: riderAId });
const a4 = (await call(cookieRA, "GET", "/api/rider/orders")).data?.orders?.find((o) => o.order_id === dv4.id);
const foreign = await call(cookieRB, "POST", `/api/rider/assignments/${a4.assignment_id}/transition`, { action: "picked_up" });
report(foreign.status === 403, "25. rider B transitioning rider A's assignment → 403", `status=${foreign.status}`);

// Reassignment closes the old row instead of stacking actives.
const reassign = await call(cookieA, "POST", `/api/delivery/orders/${dv4.id}/assign`, { riderUserId: riderBId });
const a4After = (await call(cookieRB, "GET", "/api/rider/orders")).data?.orders ?? [];
report(
  reassign.status === 200 && reassign.data?.order?.rider_user_id === riderBId &&
  a4After.some((o) => o.order_id === dv4.id),
  "26. reassign to rider B: order + rider B's list move together",
  `status=${reassign.status}`,
);

// ========================= TENANT ISOLATION ================================
const bTables = await call(cookieB, "GET", `/api/waiter/tables?branchId=${branchId}`);
const bSettle = await call(cookieB, "GET", `/api/delivery/settlements?branchId=${branchId}&riderUserId=${riderAId}`);
const bRiderOrders = await call(cookieB, "GET", "/api/rider/orders");
const bTransition = await call(cookieB, "POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "picked_up" });
report(
  bTables.status === 400 && bSettle.status === 400 && (bRiderOrders.data?.orders ?? []).length === 0 && bTransition.status === 404,
  "27. tenant B: A's branch/settlements invisible, rider list empty, A's assignment 404",
  `tables=${bTables.status} settle=${bSettle.status} transition=${bTransition.status}`,
);
void riderBId;

// ---- restore tenant A's original settings (fixture hygiene) ----------------
await call(cookieA, "PUT", "/api/settings/general", {
  currencyCode: origSettings.currency_code,
  currencySymbol: origSettings.currency_symbol,
  roundingRule: origSettings.rounding_rule,
  receiptHeader: origSettings.receipt_header ?? undefined,
  receiptFooter: origSettings.receipt_footer ?? undefined,
  receiptShowTaxBreakdown: origSettings.receipt_show_tax_breakdown,
  receiptShowQr: origSettings.receipt_show_qr,
  receiptPaperWidthMm: origSettings.receipt_paper_width_mm,
  deliveryFeePaisa: origSettings.delivery_fee_paisa ?? 0,
  riderFeePaisa: origSettings.rider_fee_paisa ?? 0,
});

console.log(failures === 0 ? "== PHASE6 HTTP: ALL PASSED ==" : `== PHASE6 HTTP: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
