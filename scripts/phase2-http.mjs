// Phase 2 (POS Till) HTTP tests against the STAGING app.
// Usage: node phase2-http.mjs <path-to-STAGING_TEST_USERS.txt>
// Env:   APP_BASE (default http://app_staging:3000 — the compose network)
//
// The centrepiece is assertion 4: the Rs 602 acceptance sale, reproduced
// end-to-end through the real APIs — Zinger Rs 380 + Mango Lassi Rs 180,
// Staff Meal 12% discount, Rs 17 service, GST 18% -> total Rs 602,
// change from Rs 1,000 = Rs 398, exactly, in integer paisa.
//
// Prints PASS/FAIL lines plus RESULT key=value lines the shell wrapper
// uses for the SQL assertions.

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) {
  console.error("usage: node phase2-http.mjs <STAGING_TEST_USERS.txt>");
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

const cookieA = await login(cfg.A_EMAIL, cfg.A_PASSWORD);
const cookieB = await login(cfg.B_EMAIL, cfg.B_PASSWORD);
if (!cookieA || !cookieB) {
  console.log("FAIL  0. could not log in staging tenants A/B");
  process.exit(1);
}
const WRONG_PIN = cfg.A_PIN === "0000" ? "9999" : "0000";

// ---- setup (tenant A): tax, items, service, methods, rules ------------------
const branchesA = await call(cookieA, "GET", "/api/branches");
const branchId = branchesA.data?.branches?.[0]?.id;

await call(cookieA, "PUT", "/api/settings/general", {
  roundingRule: "nearest_rupee",
  receiptHeader: "P2 Test Header",
  receiptFooter: "P2 Thank You",
});
// Rerun safety: remove any service charges left by earlier runs.
{
  const existing = await call(cookieA, "GET", "/api/settings/service-charges");
  for (const c of existing.data?.serviceCharges ?? []) {
    await call(cookieA, "DELETE", `/api/settings/service-charges/${c.id}`);
  }
}
const gst = await call(cookieA, "POST", "/api/settings/tax-profiles", {
  name: `P2 GST ${TS}`, ratePercent: 18, isDefault: true,
});
const gstId = gst.data?.taxProfile?.id;
const zinger = await call(cookieA, "POST", "/api/menu/items", {
  name: `P2 Zinger ${TS}`, price: "380", taxProfileId: gstId,
});
const lassi = await call(cookieA, "POST", "/api/menu/items", {
  name: `P2 Mango Lassi ${TS}`, price: "180", taxProfileId: gstId,
});
const zingerId = zinger.data?.item?.id;
const lassiId = lassi.data?.item?.id;
await call(cookieA, "POST", "/api/settings/service-charges", {
  name: `P2 Service ${TS}`, type: "fixed", valuePaisa: 1700, appliesTo: "all",
});
const cash = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P2 Cash ${TS}`, type: "cash",
});
const card = await call(cookieA, "POST", "/api/settings/payment-methods", {
  name: `P2 Card ${TS}`, type: "card",
});
const cashId = cash.data?.paymentMethod?.id;
const cardId = card.data?.paymentMethod?.id;
const reason = await call(cookieA, "POST", "/api/menu/discount-reasons", {
  name: `P2 Staff Meal Reason ${TS}`,
});
const reasonId = reason.data?.reason?.id;
const staffRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P2 Staff Meal ${TS}`, type: "percent", valuePercent: 12,
  requiresApproval: false, reasonId,
});
const staffRuleId = staffRule.data?.rule?.id;
const approvalRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
  name: `P2 Manager Special ${TS}`, type: "percent", valuePercent: 20,
  requiresApproval: true, reasonId,
});
const approvalRuleId = approvalRule.data?.rule?.id;
const setupOk = Boolean(branchId && gstId && zingerId && lassiId && cashId && cardId && reasonId && staffRuleId && approvalRuleId);
report(setupOk, "0. setup: GST 18 default, Zinger 380, Lassi 180, Service Rs 17 fixed, Cash/Card, Staff Meal rule", `gst=${gst.status} zinger=${zinger.status} rule=${staffRule.status}`);
if (!setupOk) process.exit(1);

const cart = [
  { itemId: zingerId, qty: 1 },
  { itemId: lassiId, qty: 1 },
];

// ---- 1. unauthenticated -> 401 ----------------------------------------------
{
  const r = await call(null, "GET", "/api/till/orders");
  report(r.status === 401, "1. unauthenticated /api/till/orders is 401", `status=${r.status}`);
}

// ---- 2/3. session open + duplicate open is a named 409 -----------------------
let sessionId = null;
{
  let open = await call(cookieA, "POST", "/api/till/sessions", {
    branchId, openingFloatPaisa: 50000,
  });
  if (open.status === 409 && open.data?.session?.id) {
    // A leftover session from an aborted run: close it blind at expected.
    const oldId = open.data.session.id;
    const detail = await call(cookieA, "GET", `/api/till/sessions/${oldId}`);
    const expected = detail.data?.summary?.expected_paisa ?? 0;
    await call(cookieA, "POST", `/api/till/sessions/${oldId}/close`, { blindCountPaisa: expected });
    open = await call(cookieA, "POST", "/api/till/sessions", {
      branchId, openingFloatPaisa: 50000,
    });
  }
  sessionId = open.data?.session?.id;
  report(open.status === 201 && open.data?.session?.status === "open",
    "2. till session opens with Rs 500 float", `status=${open.status}`);
  const dup = await call(cookieA, "POST", "/api/till/sessions", {
    branchId, openingFloatPaisa: 100,
  });
  report(dup.status === 409 && dup.data?.code === "SESSION_ALREADY_OPEN",
    "3. second open session is a 409 that names the problem", `status=${dup.status} code=${dup.data?.code}`);
}

// ---- 4. THE ACCEPTANCE SALE ---------------------------------------------------
let acceptanceId = null;
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discountRuleId: staffRuleId, expectedTotalPaisa: 60200,
  });
  const o = r.data?.order;
  acceptanceId = o?.id;
  const ok =
    r.status === 201 &&
    o?.subtotal_paisa === 56000 &&
    o?.discount_total_paisa === 6700 &&
    o?.service_total_paisa === 1700 &&
    o?.tax_total_paisa === 9200 &&
    o?.grand_total_paisa === 60200 &&
    Number.isInteger(o?.order_number) && o.order_number >= 1 &&
    o?.status === "open";
  report(ok, "4. ACCEPTANCE: 56000 - 6700 + 1700 + 9200 = 60200 paisa (Rs 602)",
    `status=${r.status} sub=${o?.subtotal_paisa} disc=${o?.discount_total_paisa} svc=${o?.service_total_paisa} tax=${o?.tax_total_paisa} total=${o?.grand_total_paisa} num=${o?.order_number}`);
  console.log(`RESULT ACCEPTANCE_ORDER_ID=${acceptanceId}`);
  console.log(`RESULT SESSION_ID=${sessionId}`);
}

// ---- 5. client total mismatch is rejected, never silently accepted ------------
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, expectedTotalPaisa: 1,
  });
  report(r.status === 400 && r.data?.code === "TOTAL_MISMATCH",
    "5. wrong client-sent total -> 400 TOTAL_MISMATCH", `status=${r.status} code=${r.data?.code}`);
}

// ---- 6. pay the acceptance order: cash 100000 -> change 39800, status paid -----
{
  const r = await call(cookieA, "POST", `/api/till/orders/${acceptanceId}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: 60200, tenderedPaisa: 100000 }],
  });
  const o = r.data?.order;
  const ok =
    r.status === 200 &&
    r.data?.change_paisa === 39800 &&
    o?.status === "paid" &&
    o?.payments?.[0]?.change_paisa === 39800 &&
    o?.payments?.[0]?.amount_paisa === 60200;
  report(ok, "6. cash Rs 1,000 paid -> change Rs 398 (39800 paisa), status 'paid'",
    `status=${r.status} change=${r.data?.change_paisa} orderStatus=${o?.status}`);
}

// ---- 7. receipt: one truth, PAID label, config names ---------------------------
{
  const r = await call(cookieA, "GET", `/api/till/orders/${acceptanceId}/receipt`);
  const rc = r.data?.receipt;
  const ok =
    r.status === 200 &&
    rc?.status_label === "PAID" &&
    rc?.grand_total_paisa === 60200 &&
    rc?.change_paisa === 39800 &&
    rc?.discount?.amount_paisa === 6700 &&
    rc?.service_charges?.[0]?.amount_paisa === 1700 &&
    rc?.tax_breakdown?.[0]?.tax_paisa === 9200 &&
    rc?.header === "P2 Test Header";
  report(ok, "7. receipt matches the till exactly (PAID, change, header, breakdown)",
    `status=${r.status} label=${rc?.status_label} total=${rc?.grand_total_paisa} change=${rc?.change_paisa}`);
}

// ---- 8. discount approval gate: 402 without PIN, 401 wrong PIN, applies with PIN
let approvalOrderId = null;
{
  const noPin = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discountRuleId: approvalRuleId,
  });
  const wrongPin = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discountRuleId: approvalRuleId, approvalPin: WRONG_PIN,
  });
  const okPin = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discountRuleId: approvalRuleId, approvalPin: cfg.A_PIN,
  });
  const o = okPin.data?.order;
  approvalOrderId = o?.id;
  const ok =
    noPin.status === 402 && noPin.data?.code === "APPROVAL_REQUIRED" &&
    wrongPin.status === 401 &&
    okPin.status === 201 &&
    o?.discount_total_paisa === 11200 &&
    o?.grand_total_paisa === 54900 &&
    Boolean(o?.discount_approved_by);
  report(ok, "8. approval discount: no PIN -> 402 APPROVAL_REQUIRED, wrong PIN -> 401, supervisor PIN applies it (total 54900)",
    `noPin=${noPin.status}/${noPin.data?.code} wrongPin=${wrongPin.status} okPin=${okPin.status} total=${o?.grand_total_paisa}`);
  const pay = await call(cookieA, "POST", `/api/till/orders/${approvalOrderId}/pay`, {
    payments: [{ paymentMethodId: cashId, amountPaisa: 54900, tenderedPaisa: 54900 }],
  });
  report(pay.status === 200 && pay.data?.order?.status === "paid",
    "8b. approval order pays clean", `status=${pay.status}`);
}

// ---- 9. hold / resume round-trip ------------------------------------------------
let heldId = null;
{
  const created = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: zingerId, qty: 1 }], status: "held",
  });
  heldId = created.data?.order?.id;
  const list = await call(cookieA, "GET", `/api/till/orders?branchId=${branchId}&status=held`);
  const inList = (list.data?.orders ?? []).some((o) => o.id === heldId);
  const resumed = await call(cookieA, "POST", `/api/till/orders/${heldId}/resume`);
  const held = await call(cookieA, "POST", `/api/till/orders/${heldId}/hold`);
  const resumed2 = await call(cookieA, "POST", `/api/till/orders/${heldId}/resume`);
  const ok =
    created.status === 201 && created.data?.order?.status === "held" &&
    created.data?.order?.grand_total_paisa === 46800 &&
    inList &&
    resumed.data?.order?.status === "open" &&
    held.data?.order?.status === "held" &&
    resumed2.data?.order?.status === "open";
  report(ok, "9. hold -> listed -> resume -> hold -> resume (single-zinger total 46800)",
    `created=${created.status} inList=${inList} resume=${resumed.data?.order?.status} hold=${held.data?.order?.status}`);
}

// ---- 10. KOT round increments -----------------------------------------------------
{
  const r = await call(cookieA, "POST", `/api/till/orders/${heldId}/kot`, {});
  const detail = await call(cookieA, "GET", `/api/till/orders/${heldId}`);
  const ok =
    r.status === 200 && r.data?.round === 2 &&
    detail.data?.order?.items?.[0]?.kot_round === 2;
  report(ok, "10. KOT fires round 2 on the order's lines", `status=${r.status} round=${r.data?.round} lineRound=${detail.data?.order?.items?.[0]?.kot_round}`);
}

// ---- 11. split payment on the resumed order ---------------------------------------
{
  const r = await call(cookieA, "POST", `/api/till/orders/${heldId}/pay`, {
    payments: [
      { paymentMethodId: cardId, amountPaisa: 20000, tenderedPaisa: 20000 },
      { paymentMethodId: cashId, amountPaisa: 26800, tenderedPaisa: 30000 },
    ],
  });
  const ok =
    r.status === 200 &&
    r.data?.change_paisa === 3200 &&
    r.data?.order?.status === "paid" &&
    (r.data?.order?.payments ?? []).length === 2;
  report(ok, "11. split pay card 200 + cash 268 (tendered 300) -> change 3200, paid",
    `status=${r.status} change=${r.data?.change_paisa} payments=${r.data?.order?.payments?.length}`);
}

// ---- 12. refund gate: wrong PIN 401, supervisor PIN refunds -------------------------
{
  const wrong = await call(cookieA, "POST", `/api/till/orders/${acceptanceId}/void`, {
    reasonText: "P2 test refund", approvalPin: WRONG_PIN,
  });
  const right = await call(cookieA, "POST", `/api/till/orders/${acceptanceId}/void`, {
    reasonId, approvalPin: cfg.A_PIN,
  });
  const ok =
    wrong.status === 401 &&
    right.status === 200 &&
    right.data?.order?.status === "refunded";
  report(ok, "12. refund: wrong PIN -> 401; supervisor PIN -> status 'refunded'",
    `wrong=${wrong.status} right=${right.status} status=${right.data?.order?.status}`);
}

// ---- 13. void of an unpaid order ------------------------------------------------------
{
  const created = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: lassiId, qty: 1 }],
  });
  const oid = created.data?.order?.id;
  const noReason = await call(cookieA, "POST", `/api/till/orders/${oid}/void`, {
    approvalPin: cfg.A_PIN,
  });
  const voided = await call(cookieA, "POST", `/api/till/orders/${oid}/void`, {
    reasonText: "Customer left", approvalPin: cfg.A_PIN,
  });
  const ok =
    noReason.status === 400 &&
    voided.status === 200 &&
    voided.data?.order?.status === "voided";
  report(ok, "13. void: reason is mandatory (400 without); with reason + PIN -> 'voided'",
    `noReason=${noReason.status} voided=${voided.status}/${voided.data?.order?.status}`);
}

// ---- 14. discount without a reason is refused -------------------------------------------
{
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discount: { type: "percent", valuePercent: 10 },
  });
  report(r.status === 400 && r.data?.code === "DISCOUNT_REASON_REQUIRED",
    "14. manual discount with no reason -> 400 DISCOUNT_REASON_REQUIRED",
    `status=${r.status} code=${r.data?.code}`);
}

// ---- 15. min-bill rule rejects with the reason, before any approval ----------------------
{
  const bigRule = await call(cookieA, "POST", "/api/menu/discount-rules", {
    name: `P2 Min Bill ${TS}`, type: "percent", valuePercent: 10,
    minBill: "999999", reasonId,
  });
  const r = await call(cookieA, "POST", "/api/till/orders", {
    branchId, tillSessionId: sessionId, type: "takeaway",
    lines: cart, discountRuleId: bigRule.data?.rule?.id,
  });
  report(r.status === 400 && r.data?.code === "MIN_BILL_NOT_MET",
    "15. min-bill not met -> 400 MIN_BILL_NOT_MET (explained, not silent)",
    `status=${r.status} code=${r.data?.code}`);
}

// ---- 16. tenant B sees none of it ---------------------------------------------------------
{
  const listB = await call(cookieB, "GET", "/api/till/orders");
  const sees = (listB.data?.orders ?? []).some((o) => o.id === acceptanceId || o.id === approvalOrderId);
  const detailB = await call(cookieB, "GET", `/api/till/orders/${acceptanceId}`);
  const receiptB = await call(cookieB, "GET", `/api/till/orders/${acceptanceId}/receipt`);
  const ok = !sees && detailB.status === 404 && receiptB.status === 404;
  report(ok, "16. tenant B: A's orders invisible, detail + receipt are 404",
    `sees=${sees} detail=${detailB.status} receipt=${receiptB.status}`);
}

// ---- 17. printer settings storage ------------------------------------------------------------
{
  const putRes = await call(cookieA, "PUT", "/api/settings/printers", {
    branchId, invoicePrinter: "P2 Invoice Printer", kotPrinter: "P2 KOT Printer",
    kdsRouting: { grill: "KOT1" },
  });
  const getRes = await call(cookieA, "GET", `/api/settings/printers?branchId=${branchId}`);
  const ok =
    putRes.status === 200 &&
    getRes.data?.printers?.invoice_printer === "P2 Invoice Printer" &&
    getRes.data?.printers?.kot_printer === "P2 KOT Printer";
  report(ok, "17. printer routing saves per branch and reads back",
    `put=${putRes.status} invoice=${getRes.data?.printers?.invoice_printer}`);
}

// ---- 18. session summary + blind close ---------------------------------------------------------
{
  const detail = await call(cookieA, "GET", `/api/till/sessions/${sessionId}`);
  const s = detail.data?.summary;
  // Paid now: approval order (cash 54900) + split order (cash part 26800).
  // The acceptance order was refunded, so its cash is out of expected.
  const summaryOk =
    s?.paid_orders === 2 &&
    s?.gross_paisa === 101700 &&
    s?.cash_paisa === 81700 &&
    s?.expected_paisa === 131700 &&
    s?.refunds_paisa === 60200;
  report(summaryOk, "18. session summary: 2 paid, cash 81700, expected = float + cash = 131700",
    `paid=${s?.paid_orders} gross=${s?.gross_paisa} cash=${s?.cash_paisa} expected=${s?.expected_paisa} refunds=${s?.refunds_paisa}`);
  const close = await call(cookieA, "POST", `/api/till/sessions/${sessionId}/close`, {
    blindCountPaisa: 131000,
  });
  const cs = close.data?.session;
  const ok =
    close.status === 200 &&
    cs?.status === "closed" &&
    cs?.expected_paisa === 131700 &&
    cs?.blind_count_paisa === 131000 &&
    cs?.variance_paisa === -700;
  report(ok, "18b. blind close records variance -700 and never blocks",
    `status=${close.status} variance=${cs?.variance_paisa}`);
}

console.log(failures === 0 ? "== PHASE2 HTTP: ALL PASSED ==" : `== PHASE2 HTTP: ${failures} FAILED ==`);
process.exit(failures ? 1 : 0);
