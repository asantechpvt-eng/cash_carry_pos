// Unit tests for owner-defined custom employee fields (migration 198):
// pure validators only — no database needed.
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCustomFieldCreate,
  parseCustomValues,
  validateCustomFieldValue,
  type CustomFieldDef,
} from "./payroll-custom-fields.ts";

const textField: CustomFieldDef = {
  id: "11111111-1111-1111-1111-111111111111",
  label: "Father name",
  field_type: "text",
  options: [],
  sort_order: 0,
};
const numberField: CustomFieldDef = {
  id: "22222222-2222-2222-2222-222222222222",
  label: "Advance limit",
  field_type: "number",
  options: [],
  sort_order: 1,
};
const dateField: CustomFieldDef = {
  id: "33333333-3333-3333-3333-333333333333",
  label: "Joining date",
  field_type: "date",
  options: [],
  sort_order: 2,
};
const selectField: CustomFieldDef = {
  id: "44444444-4444-4444-4444-444444444444",
  label: "Shift",
  field_type: "select",
  options: ["Morning", "Evening", "Night"],
  sort_order: 3,
};

test("create: text field with just a label passes", () => {
  const r = parseCustomFieldCreate({ label: "Father name", fieldType: "text" });
  assert.ok(!("error" in r) && r.label === "Father name" && r.fieldType === "text");
  assert.deepEqual(r.options, []);
});

test("create: select field needs options, dedupes them", () => {
  const r = parseCustomFieldCreate({
    label: "Shift",
    fieldType: "select",
    options: ["Morning", "Evening", "Morning"],
  });
  assert.ok(!("error" in r));
  assert.deepEqual(r.options, ["Morning", "Evening"]);
});

test("create: select field without options is refused", () => {
  const r = parseCustomFieldCreate({ label: "Shift", fieldType: "select", options: [] });
  assert.ok("error" in r);
});

test("create: bad type and over-long label are refused", () => {
  assert.ok("error" in parseCustomFieldCreate({ label: "X", fieldType: "rating" }));
  assert.ok("error" in parseCustomFieldCreate({ label: "x".repeat(61), fieldType: "text" }));
});

// validateCustomFieldValue returns string | { error } — the success side
// is a string, so `"error" in v` is a type error (in needs an object).
// Narrow with typeof first, like the other validators' tests do.
const isErr = (v: string | { error: string }): v is { error: string } =>
  typeof v !== "string";

test("value: number field refuses non-numbers, accepts negatives and decimals", () => {
  assert.ok(isErr(validateCustomFieldValue(numberField, "abc")));
  assert.equal(validateCustomFieldValue(numberField, "-1500.50"), "-1500.50");
  assert.equal(validateCustomFieldValue(numberField, "0"), "0");
});

test("value: date field needs YYYY-MM-DD", () => {
  assert.ok(isErr(validateCustomFieldValue(dateField, "08/12/2026")));
  assert.equal(validateCustomFieldValue(dateField, "2026-12-08"), "2026-12-08");
});

test("value: select field refuses values outside its options", () => {
  assert.ok(isErr(validateCustomFieldValue(selectField, "Afternoon")));
  assert.equal(validateCustomFieldValue(selectField, "Night"), "Night");
});

test("value: empty string always clears, over-long text is refused", () => {
  assert.equal(validateCustomFieldValue(textField, "  "), "");
  assert.equal(validateCustomFieldValue(textField, null), "");
  assert.ok(isErr(validateCustomFieldValue(textField, "x".repeat(501))));
});

test("parseCustomValues: maps ids to validated values, refuses unknown ids", () => {
  const fields = [textField, selectField];
  const ok = parseCustomValues(
    { [textField.id]: "Ahmed", [selectField.id]: "Morning" },
    fields,
  );
  assert.ok(!("error" in ok));
  assert.equal(ok[textField.id], "Ahmed");
  assert.equal(ok[selectField.id], "Morning");
  assert.ok("error" in parseCustomValues({ "99999999-9999-9999-9999-999999999999": "x" }, fields));
  assert.deepEqual(parseCustomValues(undefined, fields), {});
});
