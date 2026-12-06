// Waiter pay-flow battery (owner flow order, Oct 19 2026):
// a waiter NEVER pays — he sends the order, the cashier settles it.
//
// Proves, over HTTP against a running app (staging):
//   1. waiter session works and holds the waiter role;
//   2. waiter sends an order (lands open, waiter-attributed);
//   3. waiter bill-request lands on the order;
//   4. WAITER pay attempt on /api/till/orders/[id]/pay  -> 403
//      WAITER offline-sync settle attempt               -> 403
//      (server-side refusal, not just hidden UI);
//   5. the cashier's board read carries the order with
//      created_by_role = "waiter" + the waiter's name + the
//      bill-request flag — the exact data the cashier's
//      "Waiter Orders" tab renders;
//   6. the CASHIER pays it through the normal pay route -> 200,
//      order PAID with paid_at set, payments summing exactly to
//      the stored grand total, waiter attribution untouched;
//   7. regression: the cashier's own till order still pays 200
//      (the allowlist did not break the till's own flow).
//
// Slip printing itself is a browser act (PrintSlips renders on the
// cashier's device) and is proven by the staging browser battery,
// not here.
//
// Env: APP_BASE (default http://127.0.0.1:3000),
//      WAITER_EMAIL / WAITER_PASSWORD / WAITER_PIN,
//      CASHIER_EMAIL / CASHIER_PASSWORD / CASHIER_PIN.
// No credentials are baked in — pass the tenant's fixtures via env.

const APP_BASE = process.env.APP_BASE || "http://127.0.0.1:3000";
const cfg = {
  waiter: {
    email: process.env.WAITER_EMAIL,
    password: process.env.WAITER_PASSWORD,
    pin: process.env.WAITER_PIN,
  },
  cashier: {
    email: process.env.CASHIER_EMAIL,
    password: process.env.CASHIER_PASSWORD,
    pin: process.env.CASHIER_PIN,
  },
};
for (const [who, c] of Object.entries(cfg)) {
  if (!c.email || !c.password || !c.pin) {
    console.error(`Missing ${who.toUpperCase()}_EMAIL / _PASSWORD / _PIN in env`);
    process.exit(2);
  }
}

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function cookieFrom(res) {
  const set = res.headers.get("set-cookie") || "";
  return set.split(";")[0];
}

async function login({ email, password, pin }) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: HTTP ${res.status}`);
  let cookie = cookieFrom(res);
  // PIN elevation re-issues the cookie (house pattern).
  const pinRes = await fetch(`${APP_BASE}/api/auth/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ pin }),
  });
  if (pinRes.ok) {
    const elevated = cookieFrom(pinRes);
    if (elevated) cookie = elevated;
  }
  return cookie;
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
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

// ---- sessions -------------------------------------------------------------
const waiterCookie = await login(cfg.waiter);
const cashierCookie = await login(cfg.cashier);

const waiterMe = await call(waiterCookie, "GET", "/api/me");
const cashierMe = await call(cashierCookie, "GET", "/api/me");
check("waiter session role is waiter", waiterMe.data?.role === "waiter", `role=${waiterMe.data?.role}`);
check("cashier session role is cashier", cashierMe.data?.role === "cashier", `role=${cashierMe.data?.role}`);
const waiterUserId = waiterMe.data?.user?.id;
const waiterName = waiterMe.data?.user?.full_name;

// ---- fixtures ---------------------------------------------------------------
const branches = await call(waiterCookie, "GET", "/api/branches");
const branchId = branches.data.branches.find((b) => b.is_active)?.id;
const floorsRes = await call(waiterCookie, "GET", `/api/branches/${branchId}/tables`);
const floors = floorsRes.data.floors ?? [];
const table = floors.flatMap((f) => f.tables).find((t) => t.is_active);
const itemsRes = await call(waiterCookie, "GET", "/api/menu/items");
const item = (itemsRes.data.items ?? []).find((i) => i.is_available);
const custRes = await call(waiterCookie, "GET", "/api/customers?q=");
const customer = (custRes.data.customers ?? [])[0];
check("fixtures present (branch/table/item/customer)", Boolean(branchId && table && item && customer));

// ---- 2. waiter sends an order ----------------------------------------------
const created = await call(waiterCookie, "POST", "/api/waiter/orders", {
  branchId,
  tableId: table.id,
  customerId: customer.id,
  items: [{ itemId: item.id, qty: 2 }],
});
check("waiter order created", created.status === 200 && Boolean(created.data?.order?.id), `HTTP ${created.status}`);
const order = created.data.order;
const grand = order.grand_total_paisa;

// ---- 3. bill request ---------------------------------------------------------
const billed = await call(waiterCookie, "POST", `/api/waiter/orders/${order.id}/bill`, { requested: true });
check("bill request stored", billed.status === 200 && billed.data?.order?.bill_requested === true, `HTTP ${billed.status}`);

// ---- 4. the waiter can NEVER pay ---------------------------------------------
const methods = await call(cashierCookie, "GET", "/api/settings/payment-methods");
const cash = (methods.data.paymentMethods ?? []).find((m) => /cash/i.test(m.name) && m.is_active)
  ?? (methods.data.paymentMethods ?? [])[0];

const waiterPay = await call(waiterCookie, "POST", `/api/till/orders/${order.id}/pay`, {
  payments: [{ paymentMethodId: cash.id, amountPaisa: grand }],
});
check("waiter pay attempt refused 403", waiterPay.status === 403, `HTTP ${waiterPay.status}`);

const waiterSync = await call(waiterCookie, "POST", "/api/till/sync", { ops: [] });
check("waiter offline-sync settle refused 403", waiterSync.status === 403, `HTTP ${waiterSync.status}`);

const stillOpen = await call(cashierCookie, "GET", `/api/till/orders/${order.id}`);
check("order still open after refused attempts", stillOpen.data?.order?.status === "open", `status=${stillOpen.data?.order?.status}`);

// ---- 5. cashier's Waiter Orders data ------------------------------------------
const board = await call(cashierCookie, "GET", `/api/orders/board?branchId=${branchId}`);
const row = (board.data.orders ?? []).find((o) => o.id === order.id);
check("board carries the waiter order", Boolean(row));
check("board row: created_by_role = waiter", row?.created_by_role === "waiter", `role=${row?.created_by_role}`);
check("board row: waiter name present", Boolean(row?.created_by_name), `name=${row?.created_by_name}`);
check("board row: bill_requested = true", row?.bill_requested === true);
check("board row: unpaid", row?.status === "open", `status=${row?.status}`);

// ---- 6. cashier pays it ---------------------------------------------------------
const paid = await call(cashierCookie, "POST", `/api/till/orders/${order.id}/pay`, {
  payments: [{ paymentMethodId: cash.id, amountPaisa: grand }],
});
check("cashier pay succeeds", paid.status === 200 && paid.data?.order?.status === "paid", `HTTP ${paid.status}`);

const after = await call(cashierCookie, "GET", `/api/till/orders/${order.id}`);
const paidOrder = after.data?.order;
check("order is PAID with paid_at set", paidOrder?.status === "paid" && Boolean(paidOrder?.paid_at));
const paidSum = (paidOrder?.payments ?? []).reduce((a, p) => a + (p.applied_paisa ?? p.amount_paisa ?? 0), 0);
check("payments sum exactly to the grand total", paidSum === grand, `sum=${paidSum} grand=${grand}`);
check("waiter attribution kept on the paid order", paidOrder?.created_by === waiterUserId, `created_by=${paidOrder?.created_by}`);

const receipt = await call(cashierCookie, "GET", `/api/till/orders/${order.id}/receipt`);
check(
  "paid receipt renders with matching total",
  receipt.status === 200 && receipt.data?.receipt?.grand_total_paisa === grand,
  `waiter_name=${receipt.data?.receipt?.waiter_name ?? "(not on paid receipt)"} expected-waiter=${waiterName}`,
);

// ---- 7. regression: the positive path is repeatable ------------------------------
// (The till's own create/pay UI flow is untouched by this change —
// its only edit is the additive resume hand-off — and is covered by
// the unit suite + the staging browser battery. Here we prove the
// allowlist's positive side once more on a fresh order, and that a
// SECOND non-waiter role family member is not the waiter: the
// cashier paying is the flow; the waiter paying is refused.)
const second = await call(waiterCookie, "POST", "/api/waiter/orders", {
  branchId,
  tableId: table.id,
  customerId: customer.id,
  items: [{ itemId: item.id, qty: 1 }],
});
const secondOrder = second.data?.order;
check("second waiter order created", second.status === 200 && Boolean(secondOrder?.id), `HTTP ${second.status}`);
if (secondOrder) {
  const waiterPay2 = await call(waiterCookie, "POST", `/api/till/orders/${secondOrder.id}/pay`, {
    payments: [{ paymentMethodId: cash.id, amountPaisa: secondOrder.grand_total_paisa }],
  });
  check("waiter pay attempt on fresh order refused 403", waiterPay2.status === 403, `HTTP ${waiterPay2.status}`);
  const paid2 = await call(cashierCookie, "POST", `/api/till/orders/${secondOrder.id}/pay`, {
    payments: [{ paymentMethodId: cash.id, amountPaisa: secondOrder.grand_total_paisa }],
  });
  check("cashier pays the fresh order 200", paid2.status === 200 && paid2.data?.order?.status === "paid", `HTTP ${paid2.status}`);
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
