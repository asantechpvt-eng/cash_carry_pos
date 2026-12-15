// Pill/badge contrast guard (owner Dec 15, 2026: "Bank Transfer"
// pill invisible in light mode — pale violet-200 text on a pale
// tint, because globals.css had no light override for it).
// Rule: every pale status text tone (text-*-100/200/300) used in
// the app must have a darkening light-mode override in
// globals.css, so pills stay readable in both themes.
// Exempt: text-emerald-100 (sits on the dark green Day Close hero
// card in both themes) and text-zinc-300 (paired with an explicit
// dark: variant at its only use site).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const APP_DIR = join(import.meta.dirname, "..", "app");
const EXEMPT = new Set(["text-emerald-100", "text-emerald-100/90", "text-zinc-300"]);

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

test("every pale status text tone has a light-mode override", () => {
  const css = readFileSync(join(APP_DIR, "globals.css"), "utf8");
  const overridden = new Set(
    [...css.matchAll(/html\[data-theme="light"\] \.(text-[a-z]+-\d+(?:\\\/\d+)?)/g)].map(
      (m) => m[1].replace("\\/", "/"),
    ),
  );
  const used = new Map<string, string>();
  for (const file of tsxFiles(APP_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\btext-[a-z]+-(?:100|200|300)(?:\/\d+)?\b/g)) {
      if (!used.has(m[0])) used.set(m[0], file);
    }
  }
  // CashFlowBadge lives in lib/, outside app/.
  const badge = readFileSync(
    join(import.meta.dirname, "CashFlowBadge.tsx"),
    "utf8",
  );
  for (const m of badge.matchAll(/\btext-[a-z]+-(?:100|200|300)(?:\/\d+)?\b/g)) {
    if (!used.has(m[0])) used.set(m[0], "lib/CashFlowBadge.tsx");
  }
  const missing = [...used.entries()]
    .filter(([cls]) => !EXEMPT.has(cls) && !overridden.has(cls))
    .map(([cls, file]) => `${cls} (${file})`);
  assert.deepEqual(
    missing,
    [],
    `pale text tones without a light-mode override in globals.css: ${missing.join(", ")}`,
  );
});

test("payment method badge tones are all covered", () => {
  const css = readFileSync(join(APP_DIR, "globals.css"), "utf8");
  for (const cls of [
    "text-sky-200",
    "text-violet-200",
    "text-emerald-200",
    "text-amber-200",
    "text-rose-200",
  ]) {
    assert.match(
      css,
      new RegExp(`html\\[data-theme="light"\\] \\.${cls}[\\s,{]`),
      `${cls} needs a light-mode override`,
    );
  }
});
