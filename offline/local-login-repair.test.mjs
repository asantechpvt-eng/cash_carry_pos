// Local login preservation tests (owner Dec 16): import ->
// logout -> Waqas login must work; existing broken install
// (deactivated + archived role/email) self-heals; imported live
// owner credential mapping untouched; healthy changed password
// never reverted.
//
// PIN system removed (owner Dec 31, 2026): login.txt lines are
// "Label: identifier / password" only. Legacy files that still
// carry a trailing PIN segment have it IGNORED by the parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { healLocalLogins, parseLoginFile, parseLoginFileEntries } from "./local-login-repair.mjs";

const LOGIN_TXT = [
  "Alkareem Cash and Carry offline login (this PC only — do not share)",
  "Waqas (Owner): owner@offline.local / WaqasPass7!",
  "Counter 1: counter@offline.local / CounterPass7!",
  "Counter 2: counter2@offline.local / Counter2Pass7!",
].join("\n");

const LEGACY_LOGIN_TXT = [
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
      if (/WHERE tenant_id = \$1 AND is_active = true/.test(sql)) {
        const rows = users.filter((u) => u.is_active);
        return { rows, rowCount: rows.length };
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
      if (/SELECT password_hash FROM user_credentials/.test(sql)) {
        const cred = credentials.get(params[0]);
        return { rows: cred ? [cred] : [], rowCount: cred ? 1 : 0 };
      }
      if (/INSERT INTO user_credentials/.test(sql)) {
        credentials.set(params[0], { password_hash: params[2] });
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE user_credentials/.test(sql)) {
        const cred = credentials.get(params[0]);
        if (cred) cred.password_hash = params[1];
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

test("parseLoginFile reads the three local logins (password only, no PIN)", () => {
  const parsed = parseLoginFile(LOGIN_TXT);
  assert.equal(parsed.get("owner@offline.local").password, "WaqasPass7!");
  assert.equal("pin" in parsed.get("owner@offline.local"), false);
  assert.equal(parsed.size, 3);
});

test("legacy login.txt: trailing PIN segment is ignored, password stays exact", () => {
  const parsed = parseLoginFile(LEGACY_LOGIN_TXT);
  assert.equal(parsed.size, 3);
  assert.equal(parsed.get("owner@offline.local").password, "WaqasPass7!");
  assert.equal(parsed.get("counter@offline.local").password, "CounterPass7!");
  assert.equal("pin" in parsed.get("counter2@offline.local"), false);
});

test("broken install self-heals: Waqas login works after heal", async () => {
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
      ["u-owner", { password_hash: bcrypt.hashSync("something-else", 4) }],
      ["u-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4) }],
      ["u-live", { password_hash: bcrypt.hashSync("LivePass7!", 4) }],
    ]),
  });
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), false);
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), true);
  assert.equal(await canLogin(db, "counter@offline.local", "CounterPass7!"), true);
  assert.equal(await canLogin(db, "usman@example.com", "LivePass7!"), true);
  const waqas = db.users.find((u) => u.id === "u-owner");
  assert.equal(db.roles.find((r) => r.id === waqas.role_id).name, "owner");
});

test("legacy file bhi heal karta hai: PIN segment wala login.txt password hi lagata hai", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: false },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("something-else", 4) }],
    ]),
  });
  await healLocalLogins(db, "tenant-1", LEGACY_LOGIN_TXT);
  assert.equal(await canLogin(db, "owner@offline.local", "WaqasPass7!"), true);
});

test("healthy changed password is never reverted", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: true },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("MyNewPass9!", 4) }],
    ]),
  });
  const before = db.credentials.get("u-owner").password_hash;
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await canLogin(db, "owner@offline.local", "MyNewPass9!"), true);
  // Healthy account: credential bilkul nahi chheri gayi.
  assert.equal(db.credentials.get("u-owner").password_hash, before);
  assert.ok(!healed.some((h) => h.includes("password-restored")));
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
  const db = fakeDb({
    users: [
      { id: "u-local-c1", email: "counter@offline.local", full_name: "Counter 1", role_id: "r-counter", is_active: true, till_counter_no: 3 },
      { id: "u-live-c1", email: "counter1@alkareemcashandcarry.local", full_name: "Counter 1", role_id: "r-counter", is_active: true, till_counter_no: 1 },
      { id: "u-live-c2", email: "counter2@alkareemcashandcarry.local", full_name: "Counter 2", role_id: "r-counter", is_active: true, till_counter_no: 2 },
    ],
    roles: [{ id: "r-counter", name: "counter" }],
    credentials: new Map([
      ["u-local-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4) }],
      ["u-live-c1", { password_hash: bcrypt.hashSync("LiveCounterPass7!", 4) }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.ok(healed.some((h) => h.includes("duplicate-retired-hisaab-separate")));
  const local = db.users.find((u) => u.id === "u-local-c1");
  const live = db.users.find((u) => u.id === "u-live-c1");
  assert.equal(local.is_active, false);
  assert.equal(local.till_counter_no, null);
  assert.equal(live.is_active, true);
  assert.equal(live.till_counter_no, 1);
  assert.equal(await canLogin(db, "counter1@alkareemcashandcarry.local", "CounterPass7!"), true);
  assert.deepEqual(db.moves ?? [], []);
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
      ["u-local-c2", { password_hash: bcrypt.hashSync("Counter2Pass7!", 4) }],
      ["u-live-c2", { password_hash: bcrypt.hashSync("UnknownLivePass7!", 4) }],
    ]),
  });
  await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  const local = db.users.find((u) => u.id === "u-local-c2");
  assert.equal(local.is_active, false);
  assert.equal(local.till_counter_no, null);
  assert.equal(await canLogin(db, "counter2@alkareemcashandcarry.local", "Counter2Pass7!"), true);
  assert.deepEqual(db.moves ?? [], []);
});

test("live owner par file password chalta hai; local owner retire + login-name notice (owner Dec 28)", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: true },
      { id: "u-live-waqas", email: "waqas", full_name: "Waqas", role_id: "r-owner", is_active: true, till_counter_no: 99 },
    ],
    roles: [{ id: "r-owner", name: "owner" }],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("WaqasPass7!", 4) }],
      ["u-live-waqas", { password_hash: bcrypt.hashSync("WaqasPass7!", 4) }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await bcrypt.compare("WaqasPass7!", db.credentials.get("u-live-waqas").password_hash), true);
  assert.equal(db.users.find((u) => u.id === "u-owner").is_active, false);
  assert.ok(healed.some((h) => h === "notice:login-name:waqas"));
});

test("login.txt owner authority: recovery wala owner (seed email nahi) import ke baad bhi active rehta hai, duplicate retire (owner Dec 28)", async () => {
  const RECOVERY_TXT = [
    "Alkareem Cash and Carry offline login (this PC only — do not share)",
    "Waqas (Owner): shopowner / OwnerPass9!",
    "Counter 1: counter@offline.local / CounterPass7!",
    "Counter 2: counter2@offline.local / Counter2Pass7!",
  ].join("\n");
  const db = fakeDb({
    users: [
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
      ["u-rec", { password_hash: bcrypt.hashSync("OwnerPass9!", 4) }],
      ["u-live-waqas", { password_hash: bcrypt.hashSync("LivePass7!", 4) }],
      ["u-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4) }],
      ["u-c2", { password_hash: bcrypt.hashSync("Counter2Pass7!", 4) }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", RECOVERY_TXT);
  assert.equal(db.users.find((u) => u.id === "u-rec").is_active, true);
  assert.equal(await canLogin(db, "shopowner", "OwnerPass9!"), true);
  assert.equal(db.users.find((u) => u.id === "u-live-waqas").is_active, false);
  assert.equal(db.users.find((u) => u.id === "u-c1").is_active, true);
  assert.ok(healed.includes("owner:authority-active"));
});

test("tolerant parse: haath se likhi line (mukhtalif spacing, legacy PIN segment) bhi parhi jati hai (owner Dec 31)", () => {
  const entries = parseLoginFileEntries([
    "Waqas (Owner): owner@offline.local / WaqasPass7! / 4321",
    "Counter 1: counter@offline.local|CounterPass7!|PIN: 1234",
    "Counter 2: counter2@offline.local  /  Counter2Pass7!",
    "koi prose line baghair colon ke",
    "Note: ye entry nahi hai",
  ].join("\n"));
  assert.equal(entries.length, 3);
  assert.equal(entries[0].identifier, "owner@offline.local");
  assert.equal(entries[0].password, "WaqasPass7!");
  assert.equal("pin" in entries[0], false);
  assert.equal(entries[1].password, "CounterPass7!");
  assert.equal(entries[2].password, "Counter2Pass7!");
});

test("seed owner retired: file ka password ACTIVE owner (waqas) par lagta hai, seed row par nahi (owner Dec 31 diagnosis)", async () => {
  const db = fakeDb({
    users: [
      { id: "u-owner", email: "owner@offline.local", full_name: "Waqas", role_id: "r-owner", is_active: false },
      { id: "u-live-waqas", email: "waqas", full_name: "Waqas", role_id: "r-owner", is_active: true, till_counter_no: 99 },
      { id: "u-c1", email: "counter@offline.local", full_name: "Counter 1", role_id: "r-counter", is_active: true },
      { id: "u-c2", email: "counter2@offline.local", full_name: "Counter 2", role_id: "r-counter", is_active: true },
    ],
    roles: [
      { id: "r-owner", name: "owner" },
      { id: "r-counter", name: "counter" },
    ],
    credentials: new Map([
      ["u-owner", { password_hash: bcrypt.hashSync("OldSeedPass7!", 4) }],
      ["u-live-waqas", { password_hash: bcrypt.hashSync("LivePass7!", 4) }],
      ["u-c1", { password_hash: bcrypt.hashSync("CounterPass7!", 4) }],
      ["u-c2", { password_hash: bcrypt.hashSync("Counter2Pass7!", 4) }],
    ]),
  });
  const healed = await healLocalLogins(db, "tenant-1", LOGIN_TXT);
  assert.equal(await canLogin(db, "waqas", "WaqasPass7!"), true);
  assert.ok(healed.some((h) => h === "owner-authority:active-owner:waqas"));
  // Seed row ki credential nahi badli.
  assert.equal(await bcrypt.compare("OldSeedPass7!", db.credentials.get("u-owner").password_hash), true);
});
