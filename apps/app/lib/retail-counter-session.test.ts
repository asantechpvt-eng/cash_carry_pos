// Unit tests for the counter-session + report scoping rules
// (lib/retail-counter-session.ts, Phase B/D2): a cashier's session
// is bound to their (branch, counter, cashier) triple and can never
// reach another branch; only the owner sees all branches and the
// consolidated total. Run: node --test lib/retail-counter-session.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveCounterSession,
  resolveReportScope,
} from "./retail-counter-session.ts";

const ALI = "11111111-1111-4111-8111-111111111111";
const MAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NORTH = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("a branch cashier's session is bound to their own branch and counter", () => {
  const r = resolveCounterSession({
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
    requestedCounterNo: 2,
  });
  assert.ok("session" in r);
  assert.equal(r.session.branchId, MAIN);
  assert.equal(r.session.counterNo, 2);
  assert.equal(r.session.cashierUserId, ALI);
});

test("the counter defaults to 1 when none is picked", () => {
  const r = resolveCounterSession({
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
  });
  assert.ok("session" in r);
  assert.equal(r.session.counterNo, 1);
});

test("a branch cashier cannot work another branch's counter", () => {
  const r = resolveCounterSession({
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
    requestedBranchId: NORTH,
    requestedCounterNo: 1,
  });
  assert.ok("error" in r);
  assert.match(r.error, /only sell stock from their own branch/);
});

test("the owner with no branch may pick any branch", () => {
  const r = resolveCounterSession({
    businessType: "department_store",
    userBranchId: null,
    userId: ALI,
    requestedBranchId: NORTH,
    requestedCounterNo: 3,
    role: "owner",
  });
  assert.ok("session" in r);
  assert.equal(r.session.branchId, NORTH);
  assert.equal(r.session.counterNo, 3);
});

test("an invalid counter number is an error, never a silent default", () => {
  for (const bad of [0, -1, 1.5, "two", "0"]) {
    const r = resolveCounterSession({
      businessType: "department_store",
      userBranchId: MAIN,
      userId: ALI,
      requestedCounterNo: bad,
    });
    assert.ok("error" in r, String(bad));
    assert.match(r.error, /Counter number must be a whole number/);
  }
});

test("retail is branch-bound too (Dec 8, 2026 — owner order: Cash & Carry runs two branches)", () => {
  const r = resolveCounterSession({
    businessType: "retail",
    userBranchId: MAIN,
    userId: ALI,
    requestedBranchId: NORTH,
    role: "cashier",
  });
  assert.ok("error" in r);
  assert.match(r.error, /only sell stock from their own branch/);
});

// (Dec 8, 2026) Head-office roles are never branch-bound, even
// when their user row carries a branch_id — the live owner row
// does, and the owner must be able to work Branch 2.
test("an owner with a branch on their user row may still work the other branch", () => {
  const r = resolveCounterSession({
    businessType: "retail",
    userBranchId: MAIN,
    userId: ALI,
    requestedBranchId: NORTH,
    role: "owner",
  });
  assert.ok("session" in r);
  assert.equal(r.session.branchId, NORTH);
  // Branch lock (owner Dec 8 ~14:46): the supervisor is bound to
  // their own branch like a cashier — only the owner may switch.
  const supervisor = resolveCounterSession({
    businessType: "retail",
    userBranchId: MAIN,
    userId: ALI,
    requestedBranchId: NORTH,
    role: "supervisor",
  });
  assert.ok("error" in supervisor);
  assert.match(supervisor.error, /own branch/);
});

test("report scope: a cashier sees only their own branch and their own sales", () => {
  const r = resolveReportScope({
    role: "cashier",
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
  });
  assert.ok("scope" in r);
  assert.equal(r.scope.branchId, MAIN);
  assert.equal(r.scope.cashierUserId, ALI);
  assert.equal(r.scope.counterNo, null);
  assert.equal(r.scope.cashierScoped, true);
});

test("report scope: a cashier asking for another branch is refused", () => {
  const r = resolveReportScope({
    role: "cashier",
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
    requestedBranchId: NORTH,
  });
  assert.ok("error" in r);
  assert.match(r.error, /only the owner can switch branches/i);
});

test("report scope: a cashier may narrow to one of their own counters", () => {
  const r = resolveReportScope({
    role: "cashier",
    businessType: "department_store",
    userBranchId: MAIN,
    userId: ALI,
    requestedCounterNo: 2,
  });
  assert.ok("scope" in r);
  assert.equal(r.scope.branchId, MAIN);
  assert.equal(r.scope.counterNo, 2);
  assert.equal(r.scope.cashierUserId, ALI);
});

test("report scope: only the owner sees all branches and the consolidated total", () => {
  for (const role of ["owner", "Owner"]) {
    const r = resolveReportScope({
      role,
      businessType: "department_store",
      userBranchId: null,
      userId: ALI,
    });
    assert.ok("scope" in r, role);
    assert.equal(r.scope.branchId, null);
    assert.equal(r.scope.cashierUserId, null);
    assert.equal(r.scope.counterNo, null);
    assert.equal(r.scope.cashierScoped, false);
  }
});

test("report scope: the owner may narrow to one branch or counter", () => {
  const r = resolveReportScope({
    role: "owner",
    businessType: "department_store",
    userBranchId: null,
    userId: ALI,
    requestedBranchId: NORTH,
    requestedCounterNo: 1,
  });
  assert.ok("scope" in r);
  assert.equal(r.scope.branchId, NORTH);
  assert.equal(r.scope.counterNo, 1);
  assert.equal(r.scope.cashierUserId, null);
});

test("report scope: other roles are refused, and a bad counter is an error", () => {
  const r = resolveReportScope({
    role: "waiter",
    businessType: "department_store",
    userBranchId: null,
    userId: ALI,
  });
  assert.ok("error" in r);
  const bad = resolveReportScope({
    role: "owner",
    businessType: "department_store",
    userBranchId: null,
    userId: ALI,
    requestedCounterNo: 0,
  });
  assert.ok("error" in bad);
});

test("report scope: a branch-less cashier is scoped by their own sales only", () => {
  const r = resolveReportScope({
    role: "cashier",
    businessType: "bakery",
    userBranchId: null,
    userId: ALI,
  });
  assert.ok("scope" in r);
  assert.equal(r.scope.branchId, null);
  assert.equal(r.scope.cashierUserId, ALI);
  assert.equal(r.scope.cashierScoped, true);
});

test("report scope: accountant is branch-bound like supervisor (B6)", () => {
  const r = resolveReportScope({
    role: "accountant",
    businessType: "retail",
    userBranchId: NORTH,
    mainBranchId: NORTH,
    userId: ALI,
  });
  assert.ok("scope" in r);
  assert.equal(r.scope.branchId, NORTH);
  assert.equal(r.scope.cashierUserId, null);
  assert.equal(r.scope.cashierScoped, false);
  assert.equal(r.scope.branchLocked, true);
  const all = resolveReportScope({
    role: "accountant",
    businessType: "retail",
    userBranchId: NORTH,
    mainBranchId: NORTH,
    userId: ALI,
    requestedAll: true,
  });
  assert.ok("error" in all);
});
