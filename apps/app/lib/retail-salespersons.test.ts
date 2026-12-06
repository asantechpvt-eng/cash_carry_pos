// Salesperson master parsing (Candela C5, 173; SP Code 188) —
// node --test. Run: node --test lib/retail-salespersons.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSalespersonCode,
  parseSalespersonCreate,
  parseSalespersonUpdate,
} from "./retail-salespersons.ts";

test("create: trims the name, empty phone becomes null", () => {
  assert.deepEqual(parseSalespersonCreate({ name: "  Ahmed  ", phone: "  " }), {
    name: "Ahmed",
    code: null,
    phone: null,
  });
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed" }), {
    name: "Ahmed",
    code: null,
    phone: null,
  });
  assert.deepEqual(
    parseSalespersonCreate({ name: "Ahmed", phone: "0300-1234567" }),
    { name: "Ahmed", code: null, phone: "0300-1234567" },
  );
});

test("create: SP Code (188) trims, blank becomes null, over-long refused", () => {
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed", code: " SP1 " }), {
    name: "Ahmed",
    code: "SP1",
    phone: null,
  });
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed", code: "  " }), {
    name: "Ahmed",
    code: null,
    phone: null,
  });
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed", code: "X".repeat(21) }), {
    error: "code must be at most 20 characters",
  });
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed", code: 7 }), {
    error: "code must be a string",
  });
  assert.deepEqual(parseSalespersonCode(undefined), { code: null });
  assert.deepEqual(parseSalespersonCode(null), { code: null });
});

test("create: blank / over-long name and non-string phone are refused", () => {
  assert.deepEqual(parseSalespersonCreate({ name: "   " }), {
    error: "Salesperson name is required",
  });
  assert.deepEqual(parseSalespersonCreate({}), {
    error: "Salesperson name is required",
  });
  assert.deepEqual(parseSalespersonCreate({ name: "A".repeat(121) }), {
    error: "Salesperson name must be at most 120 characters",
  });
  assert.deepEqual(parseSalespersonCreate({ name: "Ahmed", phone: 123 }), {
    error: "phone must be a string",
  });
});

test("update: id required, at least one field, blank name refused", () => {
  assert.deepEqual(parseSalespersonUpdate({}), {
    error: "Salesperson id is required",
  });
  assert.deepEqual(parseSalespersonUpdate({ id: "x" }), {
    error: "Nothing to update",
  });
  assert.deepEqual(parseSalespersonUpdate({ id: "x", name: "  " }), {
    error: "Salesperson name is required",
  });
  assert.deepEqual(
    parseSalespersonUpdate({ id: "x", name: "Bilal", is_active: false }),
    { id: "x", name: "Bilal", is_active: false },
  );
});

test("update: SP Code (188) sets and clears like the phone", () => {
  assert.deepEqual(parseSalespersonUpdate({ id: "x", code: "SP2" }), {
    id: "x",
    code: "SP2",
  });
  assert.deepEqual(parseSalespersonUpdate({ id: "x", code: "" }), {
    id: "x",
    code: null,
  });
  assert.deepEqual(parseSalespersonUpdate({ id: "x", code: "X".repeat(21) }), {
    error: "code must be at most 20 characters",
  });
});
