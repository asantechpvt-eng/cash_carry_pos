// Grep guard (owner's final order, Dec 31, 2026): the PIN system
// is REMOVED — sign-in and every approval are username + password
// only. This test scans the ACTIVE code of apps/app (app + lib,
// test files excluded) and offline/*.mjs (test files excluded)
// and fails if any PIN pad, PIN field, PIN API or PIN credential
// code comes back.
//
// Exempt by design:
//   * comments and history notes (stripped before scanning);
//   * lib/backup.ts keeps "pin_hash" inside CREDENTIAL_KEYS — a
//     defensive denylist that strips credential keys out of
//     backup files; it never reads or writes a PIN;
//   * the AI brief metadata field pinRequired / pin_required —
//     inert, always false since the removal, kept only because
//     brief consumers still read the shape (see lib/ai/actions.ts);
//   * the offline marker filename pin-simple-197.done — history
//     only; the seed writes the marker and never touches PINs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(appRoot, "..", "..");

const PATTERNS: { name: string; re: RegExp }[] = [
  { name: "old PIN API route", re: /\/api\/auth\/pin\b/ },
  { name: "old PIN page route", re: /["'(]\/pin["')]/ },
  { name: "pin_hash credential column in code", re: /\bpin_hash\b/ },
  { name: "pinVerified session claim", re: /\bpinVerified\b/ },
  { name: "pin_set flag", re: /\bpin_set\b/ },
  { name: "has_pin flag", re: /\bhas_pin\b/ },
  { name: "approvalPin field", re: /\bapprovalPin\b/ },
  { name: "supervisorPin field", re: /\bsupervisorPin\b/ },
  { name: "verifySupervisorPin", re: /\bverifySupervisorPin\b/ },
  { name: "verifyOwnPin", re: /\bverifyOwnPin\b/ },
  { name: "isValidPinFormat", re: /\bisValidPinFormat\b/ },
  { name: "local PIN verifier module", re: /\blocal-pin\b/ },
  { name: "PIN pad component", re: /\bPinPad\b|\bpinpad\b/i },
  { name: "simplified PIN apply (v1.1.197)", re: /\bSIMPLIFIED_LOCAL_PINS\b|\bapplySimplifiedPins\b|\brewriteLoginFilePins\b/ },
  { name: "staff PIN reset action", re: /\breset_pin\b|\bstaff\.pin_reset\b/ },
  { name: "PIN form field", re: /(label|placeholder)\s*=\s*\{?\s*["'`][^"'`]*\bPIN\b/ },
];

const FILE_EXEMPTIONS: Record<string, string[]> = {
  // Defensive credential denylist only (see header).
  "lib/backup.ts": ["pin_hash credential column in code"],
};

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

function collect(dir: string, exts: string[], out: string[]) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      collect(full, exts, out);
    } else if (
      exts.some((e) => name.endsWith(e)) &&
      !name.includes(".test.")
    ) {
      out.push(full);
    }
  }
}

// (Owner Dec 31, 2026 — live drive) The dashboard banner still
// read "your session is unlocked with PIN" after the removal:
// JSX prose is not a label/placeholder, so the patterns above
// missed it. On the surfaces a shop user actually reads — the
// dashboard, every retail screen, the platform audit labels and
// the retail assistant's replies — the WORD itself must never
// appear in active code (comments/history stripped, as above).
const VISIBLE_TEXT_FILES: string[] = ["app/page.tsx"];
const VISIBLE_TEXT_DIRS: string[] = ["app/retail"];
const VISIBLE_TEXT_EXTRA: string[] = [
  "app/platform/platform-shared.tsx",
  "lib/ai/retail-facts.ts",
];

test("no PIN word in visible text on shop-facing surfaces", () => {
  const files: string[] = [];
  for (const rel of [...VISIBLE_TEXT_FILES, ...VISIBLE_TEXT_EXTRA]) {
    files.push(join(appRoot, rel));
  }
  for (const rel of VISIBLE_TEXT_DIRS) {
    collect(join(appRoot, rel), [".ts", ".tsx"], files);
  }
  const violations: string[] = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).replaceAll("\\", "/");
    const code = stripComments(readFileSync(file, "utf8"));
    const m = code.match(/\bPIN\b/);
    if (m) violations.push(`${rel}: visible PIN word (${m[0]})`);
  }
  assert.deepEqual(violations, []);
});

test("no active PIN-system code remains in apps/app or offline", () => {
  const files: string[] = [];
  collect(join(appRoot, "app"), [".ts", ".tsx"], files);
  collect(join(appRoot, "lib"), [".ts", ".tsx"], files);
  collect(join(repoRoot, "offline"), [".mjs"], files);

  const violations: string[] = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).replaceAll("\\", "/");
    const relInApp = relative(appRoot, file).replaceAll("\\", "/");
    const code = stripComments(readFileSync(file, "utf8"));
    for (const { name, re } of PATTERNS) {
      if (FILE_EXEMPTIONS[relInApp]?.includes(name)) continue;
      const m = code.match(re);
      if (m) {
        violations.push(`${rel}: ${name} (${m[0]})`);
      }
    }
  }
  assert.deepEqual(violations, []);
});
