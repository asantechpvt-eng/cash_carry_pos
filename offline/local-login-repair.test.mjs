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
      if (/SELECT id, email, is_active.* FROM users/.test(sql)) {
        const user = users
          .filter((u) => [params[1], params[2]].includes(u.email))
          .sort((a, b) => (a.email === params[1] ? -1 : 1))[0];
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
      }
      if (/UPDATE users/.test(sql)) {
        const user = users.find((u) => u.id === params[0]);
        user.email = params[1]; user.full_name = params[2];
        user.role_id = params[3]; user.is_active = true;
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT password_hash FROM user_credentials/.test(sql)) {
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
