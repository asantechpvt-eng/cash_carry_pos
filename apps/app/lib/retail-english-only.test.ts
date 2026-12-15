// English only in Cash & Carry (owner Dec 15, 2026: "roman urdu
// na likhi ho kahi b"). Retail screens, slips and errors carry no
// Roman-Urdu words. Internal keys (udhaar/khata/godown kind) and
// comments are not UI text and stay; the bakery-only Karigar role
// name stays for bakery tenants. This pins the visible strings
// the Dec 15 sweep fixed so they cannot come back.
// Run: node --test lib/retail-english-only.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

const FILES = [
  "./retail-payment-slip.ts",
  "./retail-stock.ts",
  "./retail-transfer.ts",
  "../app/retail/stock/matrix/StockMatrixApp.tsx",
  "../app/retail/transfers/TransfersApp.tsx",
  "../app/retail/day-close/DayCloseApp.tsx",
  "../app/retail/roles/RolesApp.tsx",
  "../app/retail/users/UsersApp.tsx",
];

// Visible Roman-Urdu words the sweep removed (word-boundary,
// case-insensitive). "godown" as a kind value is internal; the
// visible label is Warehouse, so only the capitalised label and
// the plural in sentences are banned here.
const BANNED = [/\bmaal\b/i, /\bgodowns\b/i, /"Godown"/, />Godown</, /\bkarkhana\b/i];

test("retail UI strings carry no Roman Urdu (Dec 15 sweep)", () => {
  for (const rel of FILES) {
    const src = read(rel)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    for (const banned of BANNED) {
      assert.ok(!banned.test(src), `${rel} still shows Roman Urdu: ${banned}`);
    }
  }
});

test("the English replacements are in place", () => {
  assert.ok(read("./retail-payment-slip.ts").includes("Bill total"));
  assert.ok(read("../app/retail/transfers/TransfersApp.tsx").includes('godown: "Warehouse"'));
  assert.ok(read("./retail-transfer.ts").includes("Store or Warehouse"));
  assert.ok(read("./retail-stock.ts").includes("Production output"));
});
