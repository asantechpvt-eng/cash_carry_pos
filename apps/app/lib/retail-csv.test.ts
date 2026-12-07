// Tests for lib/retail-csv.ts (Wave 2 h6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCsv, csvEscape, isRetailExportKind, paisaToRupeesText } from "./retail-csv.ts";

test("csvEscape quotes fields containing commas, quotes or newlines", () => {
  assert.equal(csvEscape("plain"), "plain");
  assert.equal(csvEscape("a,b"), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape("line\nbreak"), '"line\nbreak"');
  assert.equal(csvEscape(null), "");
  assert.equal(csvEscape(42), "42");
});

test("buildCsv joins with CRLF and a trailing CRLF", () => {
  const csv = buildCsv(["Name", "Amount (Rs)"], [["Rice, Basmati", "1250.50"], ["Oil", "300.00"]]);
  assert.equal(csv, 'Name,Amount (Rs)\r\n"Rice, Basmati",1250.50\r\nOil,300.00\r\n');
});

test("paisaToRupeesText and export kinds", () => {
  assert.equal(paisaToRupeesText(125050), "1250.50");
  assert.equal(paisaToRupeesText(0), "0.00");
  assert.equal(isRetailExportKind("stock-health"), true);
  assert.equal(isRetailExportKind("pdf"), false);
});

test("custom report builder export kinds (owner Dec 7, 2026)", () => {
  assert.equal(isRetailExportKind("all-items"), true);
  assert.equal(isRetailExportKind("customers"), true);
  assert.equal(isRetailExportKind("suppliers"), true);
});
