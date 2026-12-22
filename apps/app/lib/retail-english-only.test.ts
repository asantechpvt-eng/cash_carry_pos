// English only in Cash & Carry (owner Dec 15, 2026: "roman urdu
// na likhi ho kahi b"). Retail screens, slips and errors carry no
// Roman-Urdu words. Internal keys (udhaar/khata/godown kind) and
// comments are not UI text and stay. Demo Bakery (owner Dec 22,
// 2026) extends the same rule to every bakery screen: visible
// Karkhana/Karigar/godown became Production/Baker/store room
// (internal keys, routes and the "karigar" role key stay). This
// pins the visible strings
// the Dec 15 sweep fixed so they cannot come back.
// Run: node --test lib/retail-english-only.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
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
const BANNED = [
  /\bmaal\b/i, /\bgodowns\b/i, /"Godown"/, />Godown</, /\bkarkhana\b/i,
  /\bkarigar\b/i, /\bkarigars\b/i, /\bgodown\b/i,
  // Distinctive Roman-Urdu visible phrases (owner Dec 16: Main
  // computer connect screen English only, all screens + offline
  // launcher). Comments are stripped before scanning; internal
  // keys and the shop address are not visible UI sentences.
  /\bkarein\b/i, /\blikhein\b/i, /\bmaslan\b/i, /\btayyar\b/i,
  /\bdobara\b/i, /\bnahi\b/i, /\bmil gaya\b/i, /\bho raha\b/i,
  /\bho gaya\b/i, /\bkhud\b/i, /\blekin\b/i, /\bsaari\b/i,
  /\brahegi\b/i, /\bjayega\b/i, /\baayega\b/i, /\bchahye\b/i,
  /\blogin band\b/i, /\bDairy Wala\b/i, /\bhisaab\b/i,
];

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    // Build output / installed packages are not source screens
    // (Linux build leaves offline/desktop/dist + node_modules).
    if (name === "dist" || name === "node_modules" || name === ".next") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...collect(path));
    else if (/\.(tsx?|jsx?|cjs|mjs)$/.test(name) && !name.includes(".test.")) out.push(path);
  }
  return out;
}

function visibleSource(path: string) {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
}

test("retail UI strings carry no Roman Urdu (Dec 15 sweep)", () => {
  for (const rel of FILES) {
    const src = read(rel)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter(
        (l) =>
          !l.trim().startsWith("//") &&
          !l.includes('"godown"') &&
          !l.includes("'godown'") &&
          !l.includes("godown:"),
      )
      .join("\n");
    for (const banned of BANNED) {
      assert.ok(!banned.test(src), `${rel} still shows Roman Urdu: ${banned}`);
    }
  }
});

test("all retail screens and offline launcher screens are English only", () => {
  const roots = [
    join(here, "../app/retail"),
    join(here, "../app/bakery"),
    join(here, "../app/components"),
    join(here, "../app/login"),
    join(here, "../app/settings/sections"),
    join(here, "../../../offline/desktop"),
  ];
  const files = [
    ...roots.flatMap((root) => collect(root)),
    join(here, "../../../offline/launcher.mjs"),
  ];
  assert.ok(files.length > 100, `guard scanned only ${files.length} files`);
  for (const path of files) {
    // Internal keys/routes are not visible text: the
    // /bakery/karkhana URL, bakery_karkhana feature key, the
    // "karigar" role key, .karigars data fields, kind "godown".
    const src = visibleSource(path)
      .split("\n")
      .filter(
        (l) =>
          !l.includes("/bakery/karkhana") &&
          !l.includes("karkhana-date") &&
          !l.includes("bakery_karkhana") &&
          !l.includes('"karigar"') &&
          !l.includes(".karigars") &&
          !l.includes("karigars:") &&
          !l.includes("{ karigars") &&
          !l.includes("/karigars") &&
          !l.includes("karigar-performance") &&
          !l.includes('kind === "godown"') &&
          !l.includes("godown:") &&
          !l.includes('"godown"') &&
          !l.includes("'godown'"),
      )
      .join("\n");
    for (const banned of BANNED) {
      assert.ok(!banned.test(src), `${path} still shows Roman Urdu: ${banned}`);
    }
  }
  const main = readFileSync(join(here, "../../../offline/desktop/main.cjs"), "utf8");
  assert.ok(main.includes("Connecting to the main computer"));
  assert.ok(main.includes("Main computer not found automatically?"));
  assert.ok(main.includes("Connected to main computer"));
});

test("the English replacements are in place", () => {
  assert.ok(read("./retail-payment-slip.ts").includes("Bill total"));
  assert.ok(read("../app/retail/transfers/TransfersApp.tsx").includes('godown: "Warehouse"'));
  assert.ok(read("./retail-transfer.ts").includes("Store or Warehouse"));
  assert.ok(read("./retail-stock.ts").includes("Production output"));
});

test("retail Asan answers English only", () => {
  assert.ok(read("./ai/retail-facts.ts").includes('lang = "en";'));
  assert.ok(read("./ai/retail-guidance.ts").includes('const lang: GuideLang = "en";'));
  assert.ok(read("./ai/provider.ts").includes("Always answer in simple English only"));
});
