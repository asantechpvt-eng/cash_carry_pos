// Retail user management parsers (owner order, Dec 3 2026) — the
// pure body-shaping behind POST/PATCH /api/retail/users. The role
// picker is retail-only: restaurant roles (kitchen, waiter, rider,
// section_staff) must never parse as a retail user role.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canRetailActorCreateRole,
  canRetailActorManageMember,
  normalizeRetailUserName,
  parseRetailUserCreate,
  parseRetailUserUpdate,
  retailUserNameTakenError,
} from "./retail-users.ts";

test("create: a clean counter body parses with trimmed/lowercased fields", () => {
  const parsed = parseRetailUserCreate({
    name: "  Ali Raza ",
    email: " Ali@Example.COM ",
    phone: " 0300 1234567 ",
    role: "counter",
    password: "secret123",
    pin: "1234",
    branchId: "11111111-1111-1111-1111-111111111111",
  });
  assert.deepEqual(parsed, {
    name: "Ali Raza",
    email: "ali@example.com",
    phone: "0300 1234567",
    role: "counter",
    password: "secret123",
    pin: "1234",
    branchId: "11111111-1111-1111-1111-111111111111",
    recordOnly: false,
  });
});

test("create: empty pin/phone/branch become null", () => {
  const parsed = parseRetailUserCreate({
    name: "Sara",
    email: "sara@example.com",
    role: "salesman",
    password: "secret123",
    pin: "",
  });
  assert.deepEqual(parsed, {
    name: "Sara",
    email: "sara@example.com",
    phone: null,
    role: "salesman",
    password: "secret123",
    pin: null,
    branchId: null,
    recordOnly: false,
  });
});

test("create: record-only needs just a name — no email, role or password", () => {
  const parsed = parseRetailUserCreate({ name: "  Bilal Ahmed ", phone: "0300", recordOnly: true });
  assert.deepEqual(parsed, {
    name: "Bilal Ahmed",
    email: "",
    phone: "0300",
    role: null,
    password: "",
    pin: null,
    branchId: null,
    recordOnly: true,
  });
  // Even a garbage email/role is ignored when record-only is ticked.
  assert.ok(
    !("error" in parseRetailUserCreate({ name: "X", email: "not-an-email", role: "bogus", recordOnly: true })),
  );
  assert.ok("error" in parseRetailUserCreate({ recordOnly: true }));
});

test("create: every retail role parses", () => {
  for (const role of [
    "owner",
    "supervisor",
    "counter",
    "salesman",
    "stock_keeper",
    "karigar",
    "accountant",
    "purchaser",
  ]) {
    const parsed = parseRetailUserCreate({
      name: "X",
      email: "x@example.com",
      role,
      password: "secret123",
    });
    assert.ok(!("error" in parsed), `role ${role} should parse`);
  }
});

test("create: restaurant roles are refused", () => {
  for (const role of ["kitchen", "waiter", "rider", "section_staff", "admin", "cashier", ""]) {
    const parsed = parseRetailUserCreate({
      name: "X",
      email: "x@example.com",
      role,
      password: "secret123",
    });
    assert.ok("error" in parsed, `role ${role} must be refused`);
  }
});

test("create: missing name or bad email is refused", () => {
  assert.ok(
    "error" in
      parseRetailUserCreate({ email: "x@example.com", role: "counter", password: "secret123" }),
  );
  assert.ok(
    "error" in
      parseRetailUserCreate({ name: "X", email: "bad name!", role: "counter", password: "secret123" }),
  );
  assert.ok("error" in parseRetailUserCreate(null));
  assert.ok("error" in parseRetailUserCreate(undefined));
});

test("update: name + phone parse; empty phone is null", () => {
  assert.deepEqual(parseRetailUserUpdate({ name: " New Name ", phone: "" }), {
    name: "New Name",
    phone: null,
    email: null,
  });
  assert.ok("error" in parseRetailUserUpdate({ phone: "0300" }));
  assert.ok("error" in parseRetailUserUpdate(null));
});

test("retail staff matrix (Dec 5, 2026): manager creates every role except owner", () => {
  for (const role of ["supervisor", "counter", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"]) {
    assert.equal(canRetailActorCreateRole("supervisor", role), true, role);
    assert.equal(canRetailActorCreateRole("owner", role), true, role);
  }
  assert.equal(canRetailActorCreateRole("supervisor", "owner"), false);
  assert.equal(canRetailActorCreateRole("owner", "owner"), true);
  // Restaurant roles and bogus roles never parse as retail creations.
  for (const role of ["waiter", "kitchen", "rider", "section_staff", "bogus"]) {
    assert.equal(canRetailActorCreateRole("owner", role), false, role);
    assert.equal(canRetailActorCreateRole("supervisor", role), false, role);
  }
  // Nobody below owner/supervisor registers staff.
  for (const actor of ["counter", "accountant", "salesman", null, undefined]) {
    assert.equal(canRetailActorCreateRole(actor, "counter"), false, String(actor));
  }
});

test("retail staff matrix (Dec 5, 2026): manager manages everyone except the owner account", () => {
  for (const target of ["supervisor", "counter", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"]) {
    assert.equal(canRetailActorManageMember("supervisor", target), true, target);
    assert.equal(canRetailActorManageMember("owner", target), true, target);
  }
  assert.equal(canRetailActorManageMember("supervisor", "owner"), false);
  assert.equal(canRetailActorManageMember("owner", "owner"), true);
  assert.equal(canRetailActorManageMember("supervisor", null), false);
  for (const actor of ["counter", "accountant", null, undefined]) {
    assert.equal(canRetailActorManageMember(actor, "counter"), false, String(actor));
  }
});

test("create: plain username without @ is accepted, lowercased (owner Dec 15)", () => {
  const parsed = parseRetailUserCreate({ name: "Counter 1", email: " Counter1 ", role: "counter", password: "abcd" });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) assert.equal(parsed.email, "counter1");
  const upd = parseRetailUserUpdate({ name: "Counter 1", email: "Counter2" });
  assert.ok(!("error" in upd));
  if (!("error" in upd)) assert.equal(upd.email, "counter2");
  assert.ok("error" in parseRetailUserUpdate({ name: "X", email: "bad name!" }));
});

test("same name kabhi dobara nahi: Counter 1 ki har spelling ek naam (owner Dec 19)", () => {
  for (const variant of ["Counter 1", "counter1", "Counter-1", "  COUNTER   1 ", "counter_1"]) {
    assert.equal(normalizeRetailUserName(variant), "counter 1", variant);
  }
  assert.equal(normalizeRetailUserName("Ali  Ahmed"), "ali ahmed");
  assert.notEqual(normalizeRetailUserName("Counter 1"), normalizeRetailUserName("Counter 2"));
  assert.match(retailUserNameTakenError("Counter 1"), /already exists/);
});
