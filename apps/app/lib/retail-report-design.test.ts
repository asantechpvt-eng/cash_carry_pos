// Shared report design system — pure helper tests (Dec 12, 2026).
// Green/red money sense: in/plus green, out/minus red with sign,
// zero neutral. The minus sign comes from formatPaisa ("-Rs 75",
// plain hyphen — a unicode minus did not render in the till font).
// The .tsx components cannot load in this harness (Node type
// stripping has no .tsx support here), so they are source-pinned
// below, the established component-pin pattern.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moneyClsFor } from "./retail-report-design.ts";

test("moneyClsFor auto: positive green, negative red, zero neutral", () => {
  assert.match(moneyClsFor(100), /text-emerald-600/);
  assert.match(moneyClsFor(-100), /text-red-500/);
  assert.match(moneyClsFor(0), /text-muted/);
  assert.doesNotMatch(moneyClsFor(0), /red|emerald/);
});

test("moneyClsFor out: a positive stored value is still money out (red)", () => {
  assert.match(moneyClsFor(5000, "out"), /text-red-500/);
  assert.match(moneyClsFor(0, "out"), /text-muted/);
});

test("moneyClsFor in: positive green, negative (reversal) red", () => {
  assert.match(moneyClsFor(5000, "in"), /text-emerald-600/);
  assert.match(moneyClsFor(-5000, "in"), /text-red-500/);
});

test("moneyClsFor plain: no colour at all", () => {
  assert.equal(moneyClsFor(-5000, "plain"), "text-ink2");
});

test("ReportMoney component pins: exact formatPaisa figure, colour from moneyClsFor", () => {
  const src = readFileSync(new URL("./retail-report-design-components.tsx", import.meta.url), "utf8");
  assert.match(src, /formatPaisa\(paisa\)/);
  assert.match(src, /moneyClsFor\(paisa, mode\)/);
  assert.doesNotMatch(src, /Math\.abs|toFixed/);
});

test("ReportHeaderBand pins: dark green band, white title, code chip, meta line", () => {
  const src = readFileSync(new URL("./retail-report-design-components.tsx", import.meta.url), "utf8");
  assert.match(src, /from-emerald-900 via-emerald-800 to-emerald-700/);
  assert.match(src, /text-white/);
  assert.match(src, /join\(" · "\)/);
});
