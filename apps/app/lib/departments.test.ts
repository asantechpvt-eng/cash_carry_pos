// Unit tests for the department parsers (lib/departments.ts, 145,
// Phase B/D1, spec §3.2). Departments are a reporting +
// counter-organisation dimension, not separate tills; products with
// no department show under "General".
// Run: node --test lib/departments.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GENERAL_DEPARTMENT_NAME,
  asUuid,
  parseDepartmentBody,
  parseDepartmentPatch,
} from "./departments.ts";

const UUID_A = "11111111-1111-1111-1111-111111111111";
const UUID_B = "22222222-2222-2222-2222-222222222222";

test("the General bucket is the products-with-no-department bucket", () => {
  assert.equal(GENERAL_DEPARTMENT_NAME, "General");
});

test("asUuid accepts a UUID and rejects everything else", () => {
  assert.equal(asUuid(UUID_A), UUID_A);
  assert.equal(asUuid(UUID_A.toUpperCase()), UUID_A.toUpperCase());
  assert.equal(asUuid("not-a-uuid"), null);
  assert.equal(asUuid(""), null);
  assert.equal(asUuid(123), null);
  assert.equal(asUuid(null), null);
  assert.equal(asUuid(undefined), null);
});

test("a full department body parses: chain-wide by default, manager optional", () => {
  const parsed = parseDepartmentBody({
    name: "  Grocery  ",
    code: "GROC",
    branchId: UUID_A,
    managerUserId: UUID_B,
    isActive: true,
  });
  assert.ok(!("error" in parsed), JSON.stringify(parsed));
  assert.deepEqual(parsed, {
    name: "Grocery",
    code: "GROC",
    branch_id: UUID_A,
    manager_user_id: UUID_B,
    is_active: true,
    counter_no: null,
    is_production_section: true,
  });
});

test("a minimal department body parses to chain-wide, no manager, active", () => {
  const parsed = parseDepartmentBody({ name: "Bakery" });
  assert.ok(!("error" in parsed), JSON.stringify(parsed));
  assert.deepEqual(parsed, {
    name: "Bakery",
    code: null,
    branch_id: null,
    manager_user_id: null,
    is_active: true,
    counter_no: null,
    is_production_section: true,
  });
});

test("an empty branchId / managerUserId means chain-wide / no manager", () => {
  const parsed = parseDepartmentBody({
    name: "Garments",
    branchId: "",
    managerUserId: "",
  });
  assert.ok(!("error" in parsed), JSON.stringify(parsed));
  assert.equal(parsed.branch_id, null);
  assert.equal(parsed.manager_user_id, null);
});

test("parseDepartmentBody refuses a missing name and bad ids", () => {
  for (const body of [{}, { name: "" }, { name: "   " }, { name: 42 }]) {
    const parsed = parseDepartmentBody(body);
    assert.ok("error" in parsed, JSON.stringify(body));
    assert.match(parsed.error, /name is required/i);
  }
  const badBranch = parseDepartmentBody({ name: "Grocery", branchId: "abc" });
  assert.ok("error" in badBranch);
  assert.match(badBranch.error, /branchId/);
  const badManager = parseDepartmentBody({
    name: "Grocery",
    managerUserId: "abc",
  });
  assert.ok("error" in badManager);
  assert.match(badManager.error, /managerUserId/);
  const badActive = parseDepartmentBody({ name: "Grocery", isActive: "yes" });
  assert.ok("error" in badActive);
  assert.match(badActive.error, /boolean/);
  const badCode = parseDepartmentBody({ name: "Grocery", code: 42 });
  assert.ok("error" in badCode);
  assert.match(badCode.error, /code/);
});

test("parseDepartmentPatch: absent means keep, explicit null clears", () => {
  const empty = parseDepartmentPatch({});
  assert.ok(!("error" in empty), JSON.stringify(empty));
  assert.deepEqual(empty, {});
  const patch = parseDepartmentPatch({
    name: "  Fresh  ",
    branchId: null,
    managerUserId: "",
    isActive: false,
  });
  assert.ok(!("error" in patch), JSON.stringify(patch));
  assert.deepEqual(patch, {
    name: "Fresh",
    branch_id: null,
    manager_user_id: null,
    is_active: false,
  });
  // An explicit null manager clears the manager too (the ?? bug:
  // null must survive as null, not become undefined).
  const clearManager = parseDepartmentPatch({ managerUserId: null });
  assert.ok(!("error" in clearManager), JSON.stringify(clearManager));
  assert.deepEqual(clearManager, { manager_user_id: null });
});

test("parseDepartmentPatch refuses bad values", () => {
  const badName = parseDepartmentPatch({ name: "  " });
  assert.ok("error" in badName);
  const badBranch = parseDepartmentPatch({ branchId: "not-a-uuid" });
  assert.ok("error" in badBranch);
  assert.match(badBranch.error, /branchId/);
  const badActive = parseDepartmentPatch({ isActive: 1 });
  assert.ok("error" in badActive);
  assert.match(badActive.error, /boolean/);
});

test("Phase 4 (168): counterNo parses as the department's own till; bad values refuse; null clears it", () => {
  const withCounter = parseDepartmentBody({ name: "Grocery", counterNo: 2 });
  assert.ok(!("error" in withCounter), JSON.stringify(withCounter));
  assert.equal(withCounter.counter_no, 2);
  for (const bad of [0, -1, 1.5, "abc"]) {
    const parsed = parseDepartmentBody({ name: "Grocery", counterNo: bad });
    assert.ok("error" in parsed, JSON.stringify(bad));
    assert.match(parsed.error, /counterNo/);
  }
  const patch = parseDepartmentPatch({ counterNo: 3 });
  assert.ok(!("error" in patch), JSON.stringify(patch));
  assert.deepEqual(patch, { counter_no: 3 });
  const clear = parseDepartmentPatch({ counterNo: null });
  assert.ok(!("error" in clear), JSON.stringify(clear));
  assert.deepEqual(clear, { counter_no: null });
  const badPatch = parseDepartmentPatch({ counterNo: 0 });
  assert.ok("error" in badPatch);
  assert.match(badPatch.error, /counterNo/);
});
