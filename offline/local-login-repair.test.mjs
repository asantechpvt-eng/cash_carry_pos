// Local login preservation tests (owner Dec 16): import ->
// logout -> Waqas login must work; existing broken install
// (deactivated + archived role/email) self-heals; imported live
// owner credential mapping untouched; healthy changed password
// never reverted.
import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { healLocalLogins, parseLoginFile } from "./local-login-repair.mjs";

const LOGIN_TXT = [
  "Alkareem Cash and Carry offline login (this PC only — do not share)",
  "Waqas (Owner): owner@offline.local / WaqasPass7! / PIN 4321",
  "Counter 1: counter@offline.local / CounterPass7! / PIN 1234",
  "Counter 2: counter2@offline.local / Counter2Pass7! / PIN 5678",
].join("\n");

function fakeDb({ users, roles, credentials }) {
  return {
    users, roles, credentials,
    async query(sql, params = []) {
      if (/SELECT id FROM roles/.test(sql)) {
        const role = roles.find((r) => r.name === params[1]);
        return { rows: role ? [{ id: role.id }] : [], rowCount: role ? 1 : 0 };
      }
      if (/UPDATE roles SET name/.test(sql)) {
        const role = roles.find((r) => r.name === params[2]);
        if (!role) return { rows: [], rowCount: 0 };
        role.name = params[1];
        return { rows: [{ id: role.id }], rowCount: 1 };
      }
      if (/INSERT INTO roles/.test(sql)) {
        const role = { id: `role-${params[1]}`, name: params[1] };
        roles.push(role);
        return { rows: [{ id: role.id }], rowCount: 1 };
      }
      if (/till_counter_no = \$3/.test(sql) && /NOT LIKE/.test(sql)) {
        const dup = users.find((u) => u.id !== params[1] && u.is_active && u.till_counter_no === params[2] && !u.email.endsWith("@offline.local"));
        return { rows: dup ? [dup] : [], rowCount: dup ? 1 : 0 };
      }
      if (/UPDATE retail_cash_counts/.test(sql) || /UPDATE retail_sales/.test(sql)) {
        (this.moves ??= []).push({ sql: sql.includes("retail_cash_counts") ? "session" : "sales", params });
        return { rows: [], rowCount: 1 };
      }
      if (/SET is_active = false, till_counter_no = NULL/.test(sql)) {
        const user = users.find((u) => u.id === params[0]);
        user.is_active = false; user.till_counter_no = null; user.email = params[1];
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT id, email, is_active.* FROM users/.test(sql)) {
        const user = users
          .filter((u) => [params[1], params[2]].includes(u.email))
          .sort((a, b) => (a.email === params[1] ? -1 : 1))[0];
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      if (/split_part/.test(sql)) {
        const user = users.find(
          (u) => u.email === params[1] || u.email.split("@")[0] === params[2],
        );
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      if (/UPDATE users SET role_id/.test(sql)) {
        const user = users.find((u) => u.id === params[0]);
        user.role_id = params[1]; user.is_active = true;
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE users/.test(sql)) {
        const user = users.find((u) => u.id === params[0]);
        user.email = params[1]; user.full_name = params[2];
        user.role_id = params[3]; user.is_active = true;
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT id, full_name, email FROM users/.test(sql)) {
        const rows = users.filter((u) => u.id !== params[1] && u.is_active);
        return { rows, rowCount: rows.length };
      }
      if (/SELECT password_hash(, pin_hash)? FROM user_credentials/.test(sql)) {
        const cred = credentials.get(params[0]);
        return { rows: cred ? [cred] : [], rowCount: cred ? 1 : 0 };
      }
      if (/INSERT INTO user_credentials/.test(sql)) {
        credentials.set(params[0], { password_hash: params[2], pin_hash: params[3] });
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE user_credentials/.test(sql)) {
        credentials.set(params[0], { password_hash: params[1], pin_hash: params[2] });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

async function canLogin(db, email, password) {
  const user = db.users.find((u) => u.email === email && u.is_active);
  if (!user) return false;
  const cred = db.credentials.get(user.id);
  return !!cred && bcrypt.compareSync(password, cred.password_hash);
}

test("parseLoginFile reads the three local logins", () => {
  const parsed = parseLoginFile(LOGIN_TXT);
  assert.equal(parsed.get("owner@offline.local").pin, "4321");
  assert.equal(parsed.size, 3);
});

test("broken install self-heals: Waqas login works after heal", async () => {
  // State after the old import: deactivated, archived email+role,
  // credential hash no longer matches login.txt.
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner+offline-demo@offline.local", full_name: "Waqas", role_id: "r-arch", is_active: false },
      { id: "u-c1", email: "counter@offline.local", full_name: "Counter 1", role_id: "r-arch2", is_active: false },
      { id: "u-live", email: "usman@example.com", full_name: "Live Owner", role_id: "r-live", is_active: true },
    ],
    roles: [
      { id: "r-arch", name: "offline-demo-owner" },
      { id: "r-arch2", name: "offline-demo-counter" },
      { id: "r-live", name: "owner" },
    ],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("something-else", 4), pin_hash: "x" }],
      ["u-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4), pin_hash: "x" }],
      ["u-live", { password_hash: bcrypt.hashSync("LivePass7!", 4), pin_hash: "x" }],
    ]),
  });
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), false);
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  // import -> logout -> Waqas login + imported owner login both work
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), true);
  assert.equal(await canLogin(db, "counter@offline.local", "CounterPass7!"), true);
  assert.equal(await canLogin(db, "usman@example.com", "LivePass7!"), true);
  const waqas = db.users.find((u) => u.id === "u-owner");
  assert.equal(db.roles.find((r) => r.id === waqas.role_id).name, "owner");
});

test("healthy changed password is never reverted", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: true },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("MyNewPass9!", 4), pin_hash: "x" }],
    ]),
  });
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await canLogin(db, "owner@offline.local", "MyNewPass9!"), true);
});

test("missing credential row restored from login.txt", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: false },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map(),
  });
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), true);
});

test("duplicate Counter 1 retires, hisaab alag move nahi hota (owner Dec 19)", async () => {
  // Seed local Counter 1 got seat 3 after live import brought
  // live Counter 1 (seat 1) + Counter 2 (seat 2): session opened
  // on Counter 3 under a Counter 1 name.
  const db = fakeDb({
    users: [
      { id: "u-local-c1", email: "counter@offline.local", full_name: "Counter 1", role_id: "r-counter", is_active: true, till_counter_no: 3 },
      { id: "u-live-c1", email: "counter1@alkareemcashandcarry.local", full_name: "Counter 1", role_id: "r-counter", is_active: true, till_counter_no: 1 },
      { id: "u-live-c2", email: "counter2@alkareemcashandcarry.local", full_name: "Counter 2", role_id: "r-counter", is_active: true, till_counter_no: 2 },
    ],
    roles: [{ id: "r-counter", name: "counter" }],
    credentials: new Map([
      ["u-local-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4), pin_hash: "pin-local" }],
      ["u-live-c1", { password_hash: bcrypt.hashSync("LiveCounterPass7!", 4), pin_hash: "pin-live" }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.ok(healed.some((h) => h.includes("duplicate-retired-hisaab-separate")));
  const local = db.users.find((u) => u.id === "u-local-c1");
  const live = db.users.find((u) => u.id === "u-live-c1");
  // One Counter 1 account, seat 1; local duplicate off, seat freed.
  assert.equal(local.is_active, false);
  assert.equal(local.till_counter_no, null);
  assert.equal(live.is_active, true);
  assert.equal(live.till_counter_no, 1);
  // Shop password keeps working, now on the seat-1 account.
  assert.equal(await canLogin(db, "counter1@alkareemcashandcarry.local", "CounterPass7!"), true);
  assert.equal(db.credentials.get("u-live-c1").pin_hash, "pin-local");
  // Live/offline hisaab alag (owner Dec 19): open session,
  // punched sales, invoice, drawer history MOVE nahi hotay.
  assert.deepEqual(db.moves ?? [], []);
  // Second heal (next start) does not reactivate the duplicate.
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(db.users.find((u) => u.id === "u-local-c1").is_active, false);
  assert.equal(await canLogin(db, "counter1@alkareemcashandcarry.local", "CounterPass7!"), true);
});

test("Counter2 login: live Counter 2 seat match na ho tab bhi local password live par, duplicate band (owner Dec 19)", async () => {
  const db = fakeDb({
    users: [
      { id: "u-local-c2", email: "counter2@offline.local", full_name: "Counter 2", role_id: "r-counter", is_active: true, till_counter_no: 5 },
      { id: "u-live-c2", email: "counter2@alkareemcashandcarry.local", full_name: "Counter 2", role_id: "r-counter", is_active: true, till_counter_no: null },
    ],
    roles: [{ id: "r-counter", name: "counter" }],
    credentials: new Map([
      ["u-local-c2", { password_hash: bcrypt.hashSync("Counter2Pass7!", 4), pin_hash: "pin-c2-local" }],
      ["u-live-c2", { password_hash: bcrypt.hashSync("UnknownLivePass7!", 4), pin_hash: "pin-c2-live" }],
    ]),
  });
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  const local = db.users.find((u) => u.id === "u-local-c2");
  assert.equal(local.is_active, false);
  assert.equal(local.till_counter_no, null);
  // Plain counter2 ab ek active account, shop password chalta hai.
  assert.equal(await canLogin(db, "counter2@alkareemcashandcarry.local", "Counter2Pass7!"), true);
  assert.equal(db.credentials.get("u-live-c2").pin_hash, "pin-c2-local");
  assert.deepEqual(db.moves ?? [], []);
});

test("PIN alag faisla: password match ho lekin PIN mukhtalif ho to sirf PIN live owner par copy hota hai (owner Dec 28)", async () => {
  // Owner Dec 28 wala asal waqia: heal ne password sambhala,
  // PIN purana reh gaya aur owner PIN step par atka. Live waqas
  // row par password file wala hi hai, PIN file se mukhtalif.
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: true },
      { id: "u-live-waqas", email: "waqas", full_name: "Waqas", role_id: "r-owner", is_active: true, till_counter_no: 99 },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("WaqasPass7!", 4), pin_hash: bcrypt.hashSync("4321", 4) }],
      ["u-live-waqas", { password_hash: bcrypt.hashSync("WaqasPass7!", 4), pin_hash: bcrypt.hashSync("9999", 4) }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  const liveCred = db.credentials.get("u-live-waqas");
  // Password hash bilkul nahi badla (wohi object value), PIN file wala ho gaya.
  assert.equal(await bcrypt.compare("WaqasPass7!", liveCred.password_hash), true);
  assert.equal(await bcrypt.compare("4321", liveCred.pin_hash), true);
  assert.equal(await bcrypt.compare("9999", liveCred.pin_hash), false);
  // Local owner retire hua aur login-name notice marker bana.
  assert.equal(db.users.find((u) => u.id === "u-owner").is_active, false);
  assert.ok(healed.some((h) => h === "notice:login-name:waqas"));
});

test("login.txt owner authority: recovery wala owner (seed email nahi) import ke baad bhi active rehta hai, duplicate retire (owner Dec 28)", async () => {
  const RECOVERY_TXT = [
    "Alkareem Cash and Carry offline login (this PC only — do not share)",
    "Waqas (Owner): shopowner / OwnerPass9! / PIN 7777",
    "Counter 1: counter@offline.local / CounterPass7! / PIN 1234",
    "Counter 2: counter2@offline.local / Counter2Pass7! / PIN 5678",
  ].join("\n");
  const db = fakeDb({
    users: [
      // Import ne recovery owner ko retire kar diya, live Waqas active hai.
      { id: "u-rec", email: "shopowner", full_name: "Waqas", role_id: "r-owner", is_active: false },
      { id: "u-live-waqas", email: "waqas", full_name: "Waqas", role_id: "r-owner", is_active: true, till_counter_no: 99 },
      { id: "u-c1", email: "counter@offline.local", full_name: "Counter 1", role_id: "r-counter", is_active: true },
      { id: "u-c2", email: "counter2@offline.local", full_name: "Counter 2", role_id: "r-counter", is_active: true },
    ],
    roles: [
      { id: "r-owner", name: "owner" },
      { id: "r-counter", name: "counter" },
    ],
    credentials: new Map([
      ["u-rec", { password_hash: bcrypt.hashSync("OwnerPass9!", 4), pin_hash: bcrypt.hashSync("7777", 4) }],
      ["u-live-waqas", { password_hash: bcrypt.hashSync("LivePass7!", 4), pin_hash: bcrypt.hashSync("9999", 4) }],
      ["u-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4), pin_hash: "x" }],
      ["u-c2", { password_hash: bcrypt.hashSync("Counter2Pass7!", 4), pin_hash: "x" }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", RECOVERY_TXT);
  // Authority owner wapas active, file ke password/PIN se login chalta hai.
  assert.equal(db.users.find((u) => u.id === "u-rec").is_active, true);
  assert.equal(await canLogin(db, "shopowner", "OwnerPass9!"), true);
  assert.equal(await bcrypt.compare("7777", db.credentials.get("u-rec").pin_hash), true);
  // Imported duplicate is computer par retire; counters mehfooz.
  assert.equal(db.users.find((u) => u.id === "u-live-waqas").is_active, false);
  assert.equal(db.users.find((u) => u.id === "u-c1").is_active, true);
  assert.ok(healed.includes("owner:authority-active"));
});
