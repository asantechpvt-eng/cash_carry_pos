// Unit tests for the purchase supplier suggestion matching
// (lib/retail-supplier-search.ts, owner Dec 24, 2026).
// Run: node --test lib/retail-supplier-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  supplierSuggestions,
  supplierSuggestionWords,
} from "./retail-supplier-search.ts";

const SUPPLIERS = [
  { id: "1", name: "Altaf Traders", phone: "0300 1112223", address: "Main Bazaar" },
  { id: "2", name: "Altaf & Sons", phone: null, address: null },
  { id: "3", name: "Jawad Trader", phone: "0321 9998877", address: "Chona wala Road" },
  { id: "4", name: "Metro Cash & Carry", phone: "042 35770000", address: null },
];

test("typed name shows the matching suppliers (owner photo: 'altaf')", () => {
  const out = supplierSuggestions(SUPPLIERS, "altaf");
  assert.deepEqual(out.map((s) => s.id), ["2", "1"]);
});

test("single word matches by substring anywhere in the name", () => {
  const out = supplierSuggestions(SUPPLIERS, "trad");
  assert.deepEqual(out.map((s) => s.id), ["1", "3"]);
});

test("several words match in any order across name and address", () => {
  const out = supplierSuggestions(SUPPLIERS, "road jawad");
  assert.deepEqual(out.map((s) => s.id), ["3"]);
});

test("phone digits find the supplier", () => {
  const out = supplierSuggestions(SUPPLIERS, "9998877");
  assert.deepEqual(out.map((s) => s.id), ["3"]);
});

test("empty query lists suppliers from the top, capped at the limit", () => {
  const out = supplierSuggestions(SUPPLIERS, "", 2);
  assert.equal(out.length, 2);
  const all = supplierSuggestions(SUPPLIERS, "   ");
  assert.equal(all.length, SUPPLIERS.length);
});

test("no match gives an empty list", () => {
  assert.deepEqual(supplierSuggestions(SUPPLIERS, "zzz"), []);
});

test("words helper trims and lower-cases", () => {
  assert.deepEqual(supplierSuggestionWords("  Altaf   Traders "), ["altaf", "traders"]);
  assert.deepEqual(supplierSuggestionWords(""), []);
});
