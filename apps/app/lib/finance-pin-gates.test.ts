// @ts-nocheck — executed by Node's type-stripping test runner (same style
// as lib/finance-roles.test.ts); run with:
//   node --test lib/finance-pin-gates.test.ts
// (PIN_GATES_REPO_ROOT=<apps/app/app/api dir> to scan another checkout.)
//
// Pins the finance PIN gate (Full Audit v2 re-audit F1, Oct 2026): every
// requireRole call that gates on a finance-matrix list
// (ACCOUNTING_BOOKS_ROLES, ACCOUNTING_DASHBOARD_ROLES, PAYROLL_ROLES,
// OWNER_ONLY_ROLES — lib/finance-roles.ts) must carry { pin: true }, so a
// login-only session can never read expense figures or resolve drafts /
// edit templates. The test scans the route files on disk, so it also
// catches a future route that forgets the option. The five gates named
// in KNOWN_GATES are asserted individually, so renaming or moving one
// of those routes fails loudly instead of silently dropping out of the
// sweep.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FINANCE_LISTS = [
  "ACCOUNTING_BOOKS_ROLES",
  "ACCOUNTING_DASHBOARD_ROLES",
  "PAYROLL_ROLES",
  "OWNER_ONLY_ROLES",
] as const;

const FINANCE_DIRS = ["accounting", "expenses", "owner-dashboard", "payroll"];

// The five gates F1 found un-pinned (file relative to the api dir,
// handler, matrix list). Each must exist AND carry { pin: true }.
const KNOWN_GATES = [
  { file: "expenses/overview/route.ts", handler: "GET", list: "ACCOUNTING_BOOKS_ROLES" },
  { file: "expenses/templates/route.ts", handler: "GET", list: "ACCOUNTING_BOOKS_ROLES" },
  { file: "expenses/templates/route.ts", handler: "POST", list: "ACCOUNTING_DASHBOARD_ROLES" },
  { file: "expenses/drafts/route.ts", handler: "POST", list: "ACCOUNTING_DASHBOARD_ROLES" },
  { file: "expenses/templates/[id]/route.ts", handler: "PUT", list: "ACCOUNTING_DASHBOARD_ROLES" },
] as const;

function apiRoot(): string {
  if (process.env.PIN_GATES_REPO_ROOT) return process.env.PIN_GATES_REPO_ROOT;
  return join(dirname(fileURLToPath(import.meta.url)), "..", "app", "api");
}

function routeFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name === "route.ts") out.push(p);
    }
  };
  for (const d of FINANCE_DIRS) {
    const dir = join(root, d);
    if (existsSync(dir)) walk(dir);
  }
  return out;
}

// Every requireRole(session, <finance list>) call in one file's text.
// Returns the list name + whether { pin: true } follows it.
function financeGates(src: string): { list: string; pinned: boolean }[] {
  const re =
    /requireRole\(\s*session\s*,\s*(ACCOUNTING_BOOKS_ROLES|ACCOUNTING_DASHBOARD_ROLES|PAYROLL_ROLES|OWNER_ONLY_ROLES)\s*(,\s*\{\s*pin:\s*true\s*\})?\s*\)/g;
  const found: { list: string; pinned: boolean }[] = [];
  for (const m of src.matchAll(re)) {
    found.push({ list: m[1], pinned: Boolean(m[2]) });
  }
  return found;
}

test("every finance-matrix gate carries { pin: true } (re-audit F1)", () => {
  const root = apiRoot();
  const files = routeFiles(root);
  assert.ok(files.length > 0, `no finance route files found under ${root}`);
  const unpinned: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const g of financeGates(src)) {
      if (!g.pinned) unpinned.push(`${f} (${g.list})`);
    }
  }
  assert.deepEqual(unpinned, [], `finance gates without { pin: true }: ${unpinned.join(", ")}`);
});

test("the five F1 gates exist and are PIN-gated", () => {
  const root = apiRoot();
  for (const k of KNOWN_GATES) {
    const f = join(root, k.file);
    assert.ok(existsSync(f), `known-gate file missing: ${k.file}`);
    const src = readFileSync(f, "utf8");
    const gates = financeGates(src).filter((g) => g.list === k.list);
    assert.ok(gates.length > 0, `${k.file} (${k.handler}) has no ${k.list} gate at all`);
    assert.ok(
      gates.every((g) => g.pinned),
      `${k.file} (${k.handler}) ${k.list} gate is missing { pin: true }`,
    );
  }
});
