// ESM resolve hooks for the unit-test suite (Phase B/D3).
//
// Plain `node --test` cannot load the app's server modules: the
// code imports the tsconfig alias `@/lib/...` (which Node does not
// resolve) and `next/server` / `next/headers` (which plain Node
// cannot load). These hooks map those three cases and leave
// everything else alone:
//   * `@/lib/api`  -> ./lib/api.ts (tries `<path>.ts`, then
//     `<path>/index.ts`);
//   * `next/server` / `next/headers` -> minimal stubs under
//     ./test-stubs (the app only needs NextResponse.json and
//     cookies() to EXIST at import time; no test ever renders a
//     response or reads a session cookie — the stubs throw if
//     called, so a test can never silently pass on a stubbed
//     behaviour).
// `@asantech/db` and `jose` resolve for real from node_modules and
// are NOT stubbed.
//
// Run the suite as: npm test (apps/app/package.json) — the plain
// `node --test 'lib/*.test.ts'` command does NOT load these hooks
// and will fail on any test file that imports a *-store.ts module.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/server") {
    return {
      url: pathToFileURL(path.join(APP_ROOT, "test-stubs", "next-server.mjs"))
        .href,
      shortCircuit: true,
    };
  }
  if (specifier === "next/headers") {
    return {
      url: pathToFileURL(path.join(APP_ROOT, "test-stubs", "next-headers.mjs"))
        .href,
      shortCircuit: true,
    };
  }
  if (specifier.startsWith("@/")) {
    const rel = specifier.slice(2);
    const withExt = path.join(APP_ROOT, `${rel}.ts`);
    if (existsSync(withExt)) {
      return { url: pathToFileURL(withExt).href, shortCircuit: true };
    }
    const index = path.join(APP_ROOT, rel, "index.ts");
    if (existsSync(index)) {
      return { url: pathToFileURL(index).href, shortCircuit: true };
    }
  }
  // Relative extensionless imports (e.g. "./active-session-core"
  // from lib/active-session.ts) resolve to the .ts file, matching
  // the Next/tsconfig resolution the app builds with.
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL
  ) {
    const parentDir = path.dirname(fileURLToPath(context.parentURL));
    const withExt = path.join(parentDir, `${specifier}.ts`);
    if (existsSync(withExt)) {
      return { url: pathToFileURL(withExt).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
