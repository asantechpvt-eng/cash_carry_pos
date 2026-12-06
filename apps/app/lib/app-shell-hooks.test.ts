// Unit tests: AppShell calls every hook unconditionally (Rules of
// Hooks) — a hook below the `if (bare) return` early return broke
// the first load after login+PIN with minified React error #310
// ("Rendered more hooks than during the previous render", Oct 25,
// 2026): on /login and /pin the shell returns bare, skipping the
// hooks below the return; navigating to a shelled page then rendered
// MORE hooks than the previous render and React threw. AppShell is
// the last top-level declaration in its file, so everything after
// the return line is inside AppShell — if a new component is ever
// added after it, scope this scan to AppShell's body instead.
// Run: node --test lib/app-shell-hooks.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "../app/components/AppShell.tsx"), "utf8");
const lines = src.split("\n");

const BARE_RETURN = `if (bare) return <>{children}</>;`;
const returnIdx = lines.findIndex((l) => l.includes(BARE_RETURN));
assert.notEqual(returnIdx, -1, "bare early return not found in AppShell.tsx");

const HOOK_CALL =
  /\buse(State|Effect|Ref|Callback|Memo|Context|Reducer|Id|Transition|DeferredValue|SyncExternalStore|ImperativeHandle|LayoutEffect|InsertionEffect)\s*\(/;

test("no hook is called after AppShell's bare early return", () => {
  const offenders = lines
    .slice(returnIdx + 1)
    .map((line, i) => ({ line: line.trim(), no: returnIdx + 2 + i }))
    .filter(({ line }) => HOOK_CALL.test(line) && !line.startsWith("//"));
  assert.deepEqual(
    offenders,
    [],
    "hooks below the bare early return would re-introduce React #310",
  );
});

test("the header-date hooks sit above the bare early return", () => {
  const todayIdx = lines.findIndex((l) =>
    l.includes("const [today, setToday]"),
  );
  assert.notEqual(todayIdx, -1, "today state not found in AppShell.tsx");
  assert.ok(
    todayIdx < returnIdx,
    "today hooks must run before the bare early return",
  );
});
