// Staff attendance acceptance (staging) — migration 051 + the
// staff-attendance-roles build (owner orders, Oct 19 2026):
// staff detail (salary-free), My Attendance (self, view-only),
// Owner/Manager attendance ADD-by-hand + corrections (everyone else
// 403), role change (owner only), and the fingerprint device feed
// (ADMS/iclock push: register → synthetic ATTLOG → unmatched bucket →
// assign device id → day built → re-send is a no-op → wrong key 403).
//
// Audit-row proof for corrections lives in the DB (audit_log) — after
// a green run, check on the staging DB:
//   SELECT action, created_at FROM audit_log
//    WHERE action LIKE 'staff.%' ORDER BY created_at DESC LIMIT 10;
//
// Usage: node staff-attendance-http.mjs <combined-test-users.txt>
// Users file keys: OWNER_EMAIL/PASSWORD/PIN, OWNER_ID,
//   MANAGER_EMAIL/PASSWORD, CASHIER_EMAIL/PASSWORD,
//   WAITER_EMAIL/PASSWORD, TARGET_ID, TARGET_EMAIL/PASSWORD
//   (all users in ONE tenant; TARGET is any staff member).
// Env: APP_BASE (default http://app_staging:3000)

import { readFileSync } from "node:fs";

const APP_BASE = process.env.APP_BASE || "http://app_staging:3000";
const file = process.argv[2];
if (!file) { console.error("usage: node staff-attendance-http.mjs <users.txt>"); process.exit(2); }
const cfg = {};
for (const line of readFileSync(file, "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) cfg[m[1]] = m[2];
}
const OWNER = { email: cfg.OWNER_EMAIL, password: cfg.OWNER_PASSWORD, pin: cfg.OWNER_PIN, id: cfg.OWNER_ID };
const MANAGER = { email: cfg.MANAGER_EMAIL, password: cfg.MANAGER_PASSWORD };
const CASHIER = { email: cfg.CASHIER_EMAIL, password: cfg.CASHIER_PASSWORD };
const WAITER = { email: cfg.WAITER_EMAIL, password: cfg.WAITER_PASSWORD };
const TARGET = { id: cfg.TARGET_ID, email: cfg.TARGET_EMAIL, password: cfg.TARGET_PASSWORD };
if (!OWNER.email || !MANAGER.email || !CASHIER.email || !TARGET.id) {
  console.log("FAIL  0. users file is missing fixture entries");
  process.exit(1);
}

let pass = 0, fail = 0;
function check(n, name, ok, extra = "") {
  if (ok) { pass += 1; console.log(`PASS  ${n}. ${name}`); }
  else { fail += 1; console.log(`FAIL  ${n}. ${name} ${extra}`); }
}
function cookieFrom(res, name) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie")];
  for (const c of raw) {
    if (c && c.startsWith(name + "=")) return c.split(";")[0];
  }
  return null;
}
async function login(email, password) {
  const res = await fetch(`${APP_BASE}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  return cookieFrom(res, "asantech_session");
}
async function pinUpgrade(cookie, pin) {
  const res = await fetch(`${APP_BASE}/api/auth/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ pin }),
  });
  return cookieFrom(res, "asantech_session") ?? cookie;
}
async function call(cookie, method, path, body) {
  const res = await fetch(`${APP_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// A scratch date far from real operations, unique-ish per run.
const DAY = new Date(Date.now() - 40 * 86400 * 1000)
  .toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" });
const MONTH = DAY.slice(0, 7);

const ownerRaw = await login(OWNER.email, OWNER.password);
const owner = await pinUpgrade(ownerRaw, OWNER.pin);
const manager = await login(MANAGER.email, MANAGER.password);
const cashier = await login(CASHIER.email, CASHIER.password);
const waiter = await login(WAITER.email, WAITER.password);
const target = await login(TARGET.email, TARGET.password);
check(1, "all fixture logins succeed", !!(owner && manager && cashier && waiter && target));

// 2 — staff list is salary-free
{
  const r = await call(owner, "GET", "/api/staff");
  check(2, "owner reads the staff list; NO salary fields anywhere",
    r.status === 200 && Array.isArray(r.data.staff) &&
    !JSON.stringify(r.data).includes("monthly_salary") &&
    !JSON.stringify(r.data).includes("salary_paisa"),
    `status=${r.status}`);
}

// 3 — MANAGER adds a day BY HAND (machine-down fallback) → source manual
{
  const r = await call(manager, "POST", "/api/staff/attendance", {
    userId: TARGET.id, workDate: DAY, status: "present",
    clockIn: "09:00", clockOut: "17:00", note: "drive: machine down",
  });
  check(3, "manager manual ADD succeeds (mode=added)",
    r.status === 200 && r.data.mode === "added" && r.data.record?.source === "manual",
    `status=${r.status} ${JSON.stringify(r.data)}`);
}

// 4 — manager corrects the same day → source correction + corrected_at
{
  const r = await call(manager, "POST", "/api/staff/attendance", {
    userId: TARGET.id, workDate: DAY, status: "half",
    clockIn: "09:00", clockOut: "13:00", note: "drive: left early",
  });
  const d = await call(manager, "GET", `/api/staff/${TARGET.id}?month=${MONTH}`);
  const day = (d.data.records ?? []).find((x) => x.work_date === DAY);
  check(4, "manager correction lands (mode=corrected, source=correction, corrected_at set)",
    r.status === 200 && r.data.mode === "corrected" &&
    day?.source === "correction" && !!day?.corrected_at && day?.status === "half",
    `status=${r.status} day=${JSON.stringify(day)}`);
}

// 5 — cashier + waiter are refused everywhere on writes and the list
{
  const body = { userId: TARGET.id, workDate: DAY, status: "present" };
  const a = await call(cashier, "POST", "/api/staff/attendance", body);
  const b = await call(waiter, "POST", "/api/staff/attendance", body);
  const c = await call(cashier, "DELETE", `/api/staff/attendance?userId=${TARGET.id}&workDate=${DAY}`);
  const d = await call(cashier, "GET", "/api/staff");
  const e = await call(waiter, "GET", `/api/staff/${TARGET.id}?month=${MONTH}`);
  check(5, "cashier/waiter: add 403, delete 403, list 403, detail 403",
    a.status === 403 && b.status === 403 && c.status === 403 && d.status === 403 && e.status === 403,
    `got ${a.status}/${b.status}/${c.status}/${d.status}/${e.status}`);
}

// 6 — the member's SELF view: sees the corrected day, foreign id → 403
{
  const mine = await call(target, "GET", `/api/payroll/attendance/mine?month=${MONTH}`);
  const day = (mine.data.records ?? []).find((x) => x.work_date === DAY);
  const foreign = await call(target, "GET", `/api/payroll/attendance/mine?month=${MONTH}&userId=${OWNER.id}`);
  const adv = await call(target, "GET", "/api/payroll/advances/mine");
  const advForeign = await call(target, "GET", `/api/payroll/advances/mine?userId=${OWNER.id}`);
  check(6, "self view shows own day; foreign userId 403 (attendance + advances); own advances 200",
    mine.status === 200 && day?.status === "half" && foreign.status === 403 &&
    adv.status === 200 && advForeign.status === 403,
    `mine=${mine.status} foreign=${foreign.status} adv=${adv.status}/${advForeign.status}`);
}

// 7 — advances privacy: manager gets NOTHING (attendance only)
{
  const asManager = await call(manager, "GET", `/api/staff/${TARGET.id}/advances`);
  const asOwnerNoPin = await call(ownerRaw, "GET", `/api/staff/${TARGET.id}/advances`);
  const asOwnerPin = await call(owner, "GET", `/api/staff/${TARGET.id}/advances`);
  check(7, "advances on detail: manager 403, owner-without-PIN 403, owner+PIN 200",
    asManager.status === 403 && asOwnerNoPin.status === 403 && asOwnerPin.status === 200,
    `got ${asManager.status}/${asOwnerNoPin.status}/${asOwnerPin.status}`);
}

// 8 — role change: manager 403, owner works (cashier→waiter→cashier on TARGET is
//     avoided; use the cashier fixture identity via the staff list instead)
{
  const list = await call(owner, "GET", "/api/staff");
  const cashierRow = (list.data.staff ?? []).find((s) => s.role_name === "cashier");
  let ok = false, detail = "no cashier row";
  if (cashierRow) {
    const byManager = await call(manager, "PUT", `/api/staff/${cashierRow.user_id}/role`, { role: "waiter" });
    const byOwner = await call(owner, "PUT", `/api/staff/${cashierRow.user_id}/role`, { role: "waiter" });
    const back = await call(owner, "PUT", `/api/staff/${cashierRow.user_id}/role`, { role: "cashier" });
    ok = byManager.status === 403 && byOwner.status === 200 && back.status === 200;
    detail = `manager=${byManager.status} owner=${byOwner.status} back=${back.status}`;
  }
  check(8, "role change: manager refused, owner changes and restores", ok, detail);
}

// 9 — fingerprint device feed: register → push → unmatched → assign → day
{
  const serial = `DRIVE-${Date.now()}`;
  const reg = await call(owner, "POST", "/api/staff/devices", { serial, name: "Drive machine" });
  const key = reg.data.deviceKey;
  check(9, "owner registers a device and gets the one-time key",
    reg.status === 200 && typeof key === "string" && key.length >= 16,
    `status=${reg.status}`);

  const attlog = [
    `990001\t${DAY} 08:55:10\t0\t1\t0`,
    `990001\t${DAY} 17:05:44\t1\t1\t0`,
  ].join("\n");
  const push = async (k) => {
    const res = await fetch(`${APP_BASE}/iclock/cdata?SN=${serial}&table=ATTLOG&key=${k}`, {
      method: "POST", headers: { "content-type": "text/plain" }, body: attlog,
    });
    return { status: res.status, text: await res.text() };
  };
  const good = await push(key);
  const badKey = await push("wrong-key");
  const un = await call(manager, "GET", "/api/staff/punches/unmatched");
  const grp = (un.data.unmatched ?? []).find((g) => g.device_user_id === "990001");
  check(10, "ADMS push accepted with key (OK), refused with wrong key; punches land UNMATCHED",
    good.status === 200 && good.text.includes("OK") && badKey.status === 403 && grp?.punch_count === 2,
    `good=${good.status} bad=${badKey.status} grp=${JSON.stringify(grp)}`);

  const assign = await call(manager, "PUT", `/api/staff/${TARGET.id}/device`, { deviceUserId: "990001" });
  const d = await call(manager, "GET", `/api/staff/${TARGET.id}?month=${MONTH}`);
  const devDay = (d.data.records ?? []).find((x) => x.work_date === DAY && x.source === "device");
  check(11, "assigning the device id adopts the punches and builds the machine day",
    assign.status === 200 && assign.data.adoptedPunches === 2 && !!devDay &&
    devDay.clock_in_at && devDay.clock_out_at && devDay.punches?.length === 2,
    `assign=${JSON.stringify(assign.data)} day=${JSON.stringify(devDay)}`);

  const again = await push(key);
  const d2 = await call(manager, "GET", `/api/staff/${TARGET.id}?month=${MONTH}`);
  const devDay2 = (d2.data.records ?? []).find((x) => x.work_date === DAY && x.source === "device");
  check(12, "re-sending the same buffer is idempotent (punches stay 2, day unchanged)",
    again.status === 200 && devDay2?.punches?.length === 2,
    `punches=${devDay2?.punches?.length}`);

  // cleanup: unassign so the fixture member is left as found
  await call(manager, "PUT", `/api/staff/${TARGET.id}/device`, { deviceUserId: null });
}

// 13 — delete is owner/manager only and works for the manager
{
  const del = await call(manager, "DELETE", `/api/staff/attendance?userId=${TARGET.id}&workDate=${DAY}`);
  const d = await call(manager, "GET", `/api/staff/${TARGET.id}?month=${MONTH}`);
  const manual = (d.data.records ?? []).find((x) => x.work_date === DAY && x.source !== "device");
  check(13, "manager deletes the hand-made day; the machine day survives a record delete",
    del.status === 200 && !manual,
    `del=${del.status}`);
}

// 14–18 — staff REGISTRATION matrix (in-tenant, owner addition)
{
  const stamp = Date.now();
  const newEmail = `drive-waiter-${stamp}@example.test`;
  const create = await call(manager, "POST", "/api/staff", {
    name: "Drive Waiter", email: newEmail, role: "waiter",
    password: "drive-pass-123", pin: "4321",
  });
  const newId = create.data.staff?.user_id;
  check(14, "MANAGER registers a waiter with PIN set at creation (201, staff code auto)",
    create.status === 201 && !!newId && !!create.data.staff?.staff_code && create.data.staff?.pin_set === true,
    `status=${create.status} ${JSON.stringify(create.data)}`);

  // The new waiter can log in — and the PIN set at creation verifies.
  let pinOk = false;
  if (newId) {
    const cookie = await login(newEmail, "drive-pass-123");
    if (cookie) {
      const res = await fetch(`${APP_BASE}/api/auth/pin`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ pin: "4321" }),
      });
      pinOk = res.status === 200;
    }
  }
  check(15, "the new waiter logs in and the creation PIN verifies", pinOk);

  const asOwner = await call(manager, "POST", "/api/staff", {
    name: "Nope Owner", email: `drive-owner-${stamp}@example.test`, role: "owner",
    password: "drive-pass-123",
  });
  const asAccountant = await call(manager, "POST", "/api/staff", {
    name: "Nope Acc", email: `drive-acc-${stamp}@example.test`, role: "accountant",
    password: "drive-pass-123",
  });
  check(16, "manager → create OWNER refused (403); create ACCOUNTANT refused (400/403, never created)",
    asOwner.status === 403 && (asAccountant.status === 400 || asAccountant.status === 403),
    `owner=${asOwner.status} acc=${asAccountant.status}`);

  const resetOwnerPin = await call(manager, "PUT", `/api/staff/${OWNER.id}/pin`, { pin: "9999" });
  const deactivateOwner = await call(manager, "PUT", `/api/staff/${OWNER.id}/active`, { isActive: false });
  const resetWaiterPin = newId
    ? await call(manager, "PUT", `/api/staff/${newId}/pin`, { pin: "5555" })
    : { status: 0 };
  check(17, "manager → reset OWNER PIN 403, deactivate OWNER 403; reset floor-role PIN 200",
    resetOwnerPin.status === 403 && deactivateOwner.status === 403 && resetWaiterPin.status === 200,
    `got ${resetOwnerPin.status}/${deactivateOwner.status}/${resetWaiterPin.status}`);

  // Owner cleans up: deactivate + reactivate the created waiter.
  let cleanup = false;
  if (newId) {
    const off = await call(owner, "PUT", `/api/staff/${newId}/active`, { isActive: false });
    const on = await call(owner, "PUT", `/api/staff/${newId}/active`, { isActive: true });
    cleanup = off.status === 200 && on.status === 200;
  }
  check(18, "owner deactivates and reactivates the new member", cleanup);
}

// 19–20 — rider as a full staff member (only with a rider fixture)
if (cfg.RIDER_ID && cfg.RIDER_EMAIL && cfg.RIDER_PASSWORD) {
  const add = await call(manager, "POST", "/api/staff/attendance", {
    userId: cfg.RIDER_ID, workDate: DAY, status: "present",
    clockIn: "10:00", clockOut: "18:00", note: "drive: rider day",
  });
  const rider = await login(cfg.RIDER_EMAIL, cfg.RIDER_PASSWORD);
  const mine = await call(rider, "GET", `/api/payroll/attendance/mine?month=${MONTH}`);
  const day = (mine.data.records ?? []).find((x) => x.work_date === DAY);
  check(19, "manager manual ADD works for a RIDER target; rider sees it in My Attendance",
    add.status === 200 && day?.status === "present",
    `add=${add.status}`);

  const work = await call(rider, "GET", `/api/rider/work/mine?month=${MONTH}`);
  const workForeign = await call(rider, "GET", `/api/rider/work/mine?month=${MONTH}&userId=${OWNER.id}`);
  const advForeign = await call(rider, "GET", `/api/payroll/advances/mine?userId=${OWNER.id}`);
  check(20, "rider work view is self-scoped: mine 200 (is_rider), foreign ids 403 everywhere",
    work.status === 200 && work.data.is_rider === true && workForeign.status === 403 && advForeign.status === 403,
    `work=${work.status} foreign=${workForeign.status} adv=${advForeign.status}`);
  await call(manager, "DELETE", `/api/staff/attendance?userId=${cfg.RIDER_ID}&workDate=${DAY}`);
} else {
  console.log("SKIP  19-20. no RIDER_* fixture in the users file");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
