// Unit tests for the karkhana custom fields (lib/bakery-custom-fields.ts,
// 163, Karkhana simplify, Nov 2026). Run:
// npm test lib/bakery-custom-fields.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyBakeryCustomFields,
  fetchBakeryCustomValues,
  normalizeBakeryCustomValue,
  parseBakeryCustomFields,
  parseBakeryCustomFieldsPayload,
  saveBakeryCustomValues,
  validateBakeryCustomFieldDef,
  type BakeryCustomFieldDef,
} from "./bakery-custom-fields.ts";

test("parse drops invalid definitions and never throws on junk", () => {
  const parsed = parseBakeryCustomFields({
    raw_material: [
      { key: "supplier", label: "Supplier", type: "text" },
      { key: "BAD KEY", label: "Nope", type: "text" },
      { key: "temp", label: "Temp", type: "number", unit: "°C" },
      { key: "supplier", label: "Duplicate", type: "text" },
      { key: "x", label: "", type: "text" },
    ],
    recipe: "not-a-list",
    production_order: [{ key: "shift", label: "Shift", type: "text" }],
  });
  assert.deepEqual(parsed.raw_material, [
    { key: "supplier", label: "Supplier", type: "text" },
    { key: "temp", label: "Temp", type: "number", unit: "°C" },
  ]);
  assert.deepEqual(parsed.recipe, []);
  assert.deepEqual(parsed.production_order, [
    { key: "shift", label: "Shift", type: "text" },
  ]);
  assert.deepEqual(parseBakeryCustomFields(null), emptyBakeryCustomFields());
  assert.deepEqual(parseBakeryCustomFields("junk"), emptyBakeryCustomFields());
});

test("field key must be lowercase snake_case", () => {
  assert.equal(validateBakeryCustomFieldDef({ key: "oven_temp", label: "Oven temp", type: "number", unit: "°C" }).error, undefined);
  assert.match(
    (validateBakeryCustomFieldDef({ key: "Oven Temp", label: "Oven temp", type: "number" }) as { error: string }).error,
    /lowercase/,
  );
  assert.match(
    (validateBakeryCustomFieldDef({ key: "ok", label: "", type: "text" }) as { error: string }).error,
    /label/,
  );
  assert.match(
    (validateBakeryCustomFieldDef({ key: "ok", label: "Ok", type: "date" }) as { error: string }).error,
    /text or number/,
  );
});

test("a payload with a duplicate key or too many fields is rejected", () => {
  const dup = parseBakeryCustomFieldsPayload({
    fields: {
      raw_material: [
        { key: "a", label: "A", type: "text" },
        { key: "a", label: "A again", type: "text" },
      ],
    },
  });
  assert.match((dup as { error: string }).error, /Duplicate field key/);
  const many = parseBakeryCustomFieldsPayload({
    fields: {
      recipe: Array.from({ length: 21 }, (_, i) => ({
        key: `f${i}`,
        label: `F ${i}`,
        type: "text",
      })),
    },
  });
  assert.match((many as { error: string }).error, /At most 20/);
});

test("number values must be numbers with up to 3 decimals; empty means no value", () => {
  const def: BakeryCustomFieldDef = { key: "temp", label: "Temp", type: "number", unit: "°C" };
  assert.deepEqual(normalizeBakeryCustomValue(def, "180"), { value: "180" });
  assert.deepEqual(normalizeBakeryCustomValue(def, ""), { value: "" });
  assert.deepEqual(normalizeBakeryCustomValue(def, null), { value: "" });
  assert.match(
    (normalizeBakeryCustomValue(def, "hot") as { error: string }).error,
    /must be a number/,
  );
  assert.match(
    (normalizeBakeryCustomValue(def, "1.2345") as { error: string }).error,
    /3 decimals/,
  );
  const text: BakeryCustomFieldDef = { key: "supplier", label: "Supplier", type: "text" };
  assert.deepEqual(normalizeBakeryCustomValue(text, "  Ali Traders "), { value: "Ali Traders" });
});

type QueryCall = { text: string; params: unknown[] };

function fakeClient(rows: Record<string, unknown>[][]) {
  const calls: QueryCall[] = [];
  let i = 0;
  return {
    calls,
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      return { rows: rows[i++] ?? [], rowCount: (rows[i - 1] ?? []).length };
    },
  };
}

test("saving values upserts non-empty ones, deletes empty ones, rejects unknown keys", async () => {
  const defs: BakeryCustomFieldDef[] = [
    { key: "supplier", label: "Supplier", type: "text" },
    { key: "temp", label: "Temp", type: "number", unit: "°C" },
  ];
  const client = fakeClient([[], []]);
  const err = await saveBakeryCustomValues(
    client as never,
    "tenant-1",
    "recipe",
    "recipe-1",
    { supplier: "Ali Traders", temp: "" },
    defs,
  );
  assert.equal(err, null);
  assert.equal(client.calls.length, 2);
  assert.match(client.calls[0].text, /INSERT INTO bakery_custom_values/);
  assert.deepEqual(client.calls[0].params.slice(3), ["supplier", "Ali Traders"]);
  assert.match(client.calls[1].text, /DELETE FROM bakery_custom_values/);
  assert.deepEqual(client.calls[1].params.slice(3), ["temp"]);

  const bad = await saveBakeryCustomValues(
    fakeClient([]) as never,
    "tenant-1",
    "recipe",
    "recipe-1",
    { nope: "x" },
    defs,
  );
  assert.match((bad as { error: string }).error, /Unknown field/);
  const badNum = await saveBakeryCustomValues(
    fakeClient([]) as never,
    "tenant-1",
    "recipe",
    "recipe-1",
    { temp: "hot" },
    defs,
  );
  assert.match((badNum as { error: string }).error, /must be a number/);
});

test("fetching values returns a plain key → text map", async () => {
  const client = fakeClient([
    [
      { field_key: "supplier", value_text: "Ali Traders" },
      { field_key: "temp", value_text: "180" },
    ],
  ]);
  const values = await fetchBakeryCustomValues(
    client as never,
    "tenant-1",
    "recipe",
    "recipe-1",
  );
  assert.deepEqual(values, { supplier: "Ali Traders", temp: "180" });
  assert.match(client.calls[0].text, /FROM bakery_custom_values/);
});
