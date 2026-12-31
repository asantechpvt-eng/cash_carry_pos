// Unit tests for the shell width rule (lib/shell-layout.ts):
// the retail counter joins the till as a full-bleed work surface;
// EVERY other route keeps the capped, centred wrappers byte-for-byte.
// Run: node --test lib/shell-layout.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  isWideShellRoute,
  shellContentClass,
  shellHeaderClass,
  shellStripClass,
} from "./shell-layout.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

// The capped strings are the pre-fix AppShell strings, pinned
// byte-for-byte: any change here re-spaces every non-wide route.
const CAPPED_HEADER =
  "mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-3 sm:px-6 lg:px-8";
const CAPPED_STRIP =
  "mx-auto flex w-full max-w-[1600px] items-center gap-2.5 px-4 py-2.5 sm:px-6 lg:px-8";
const CAPPED_CONTENT =
  "rise mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8";
// The wide strings are the till's long-standing full-bleed strings.
const WIDE_HEADER = "flex w-full items-center gap-3 px-4 py-3 lg:px-5";
const WIDE_STRIP = "flex w-full items-center gap-2.5 px-4 py-2.5 lg:px-5";
const WIDE_CONTENT = "rise w-full px-4 pb-5 pt-4 lg:px-5";

test("wide routes: the till and ONLY the exact retail counter path", () => {
  assert.equal(isWideShellRoute("/till"), true);
  assert.equal(isWideShellRoute("/retail/counter"), true);
});

test("non-wide routes keep the cap: restaurant, Desi, platform, other retail", () => {
  for (const p of [
    "/",
    "/dashboard",
    "/orders",
    "/till/history",
    "/retail/products",
    "/retail/stock",
    "/retail/dashboard",
    "/retail/counter/display",
    "/retail/counter/",
    "/platform",
  ]) {
    assert.equal(isWideShellRoute(p), false, p);
  }
});

test("capped wrapper classes are byte-identical to the pre-fix strings", () => {
  assert.equal(shellHeaderClass(false), CAPPED_HEADER);
  assert.equal(shellStripClass(false), CAPPED_STRIP);
  assert.equal(shellContentClass(false), CAPPED_CONTENT);
});

test("wide wrapper classes are the till's full-bleed strings (no 1600 cap)", () => {
  assert.equal(shellHeaderClass(true), WIDE_HEADER);
  assert.equal(shellStripClass(true), WIDE_STRIP);
  assert.equal(shellContentClass(true), WIDE_CONTENT);
  for (const cls of [WIDE_HEADER, WIDE_STRIP, WIDE_CONTENT]) {
    assert.ok(!cls.includes("max-w-[1600px]"), cls);
    assert.ok(!cls.includes("mx-auto"), cls);
  }
});

test("retail-compact header (Nov 30): shorter bar + less space below, retail only", () => {
  assert.equal(
    shellHeaderClass(true, true),
    "flex w-full items-center gap-3 px-4 py-1.5 lg:px-5",
  );
  assert.equal(
    shellHeaderClass(false, true),
    "mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-1.5 sm:px-6 lg:px-8",
  );
  assert.equal(
    shellContentClass(true, true),
    "rise w-full px-4 pb-5 pt-2 lg:px-5",
  );
  assert.equal(
    shellContentClass(false, true),
    "rise mx-auto w-full max-w-[1600px] px-4 pb-6 pt-3 sm:px-6 lg:px-8",
  );
  // Defaults (restaurant/Desi/platform) stay byte-identical.
  assert.equal(shellHeaderClass(true), WIDE_HEADER);
  assert.equal(shellHeaderClass(false), CAPPED_HEADER);
  assert.equal(shellContentClass(true), WIDE_CONTENT);
  assert.equal(shellContentClass(false), CAPPED_CONTENT);
});

test("AppShell wires every wrapper through the shell-layout helpers", () => {
  const src = read("../app/components/AppShell.tsx");
  assert.ok(src.includes('from "@/lib/shell-layout"'), "import present");
  assert.ok(src.includes("isWideShellRoute(pathname)"), "wide flag derived");
  assert.ok(src.includes("shellHeaderClass(isWide, retailCompact)"), "header wired");
  assert.ok(
    src.includes("const retailCompact = isRetailFamilyBusinessType(me?.businessType);"),
    "compact header is retail-family only — restaurant surfaces untouched",
  );
  // The warning strips share the strip helper (the offline banner
  // strip was removed on the owner's Dec 18 order, and the PIN
  // confirm strip went with the PIN system on Dec 31, 2026).
  assert.equal(src.split("shellStripClass(isWide)").length - 1, 2);
  assert.ok(src.includes("shellContentClass(isWide, retailCompact)"), "content wired");
  // The capped strings must live ONLY in lib/shell-layout.ts now —
  // if one reappears inline in AppShell, a route may have been
  // hand-widened outside the rule.
  assert.ok(!src.includes("max-w-[1600px]"), "no inline cap left in AppShell");
  // The install banner flush behaviour stays till-only.
  assert.ok(src.includes("flush={isTill}"), "InstallPrompt flush unchanged");
});
