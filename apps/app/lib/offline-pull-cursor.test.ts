import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Mix audit Dec 18, slice D: the pull cursor compared the delta
// timestamp as TEXT. Postgres trims trailing zeros in timestamptz
// text, so "10:00:00+05" sorts after "10:00:00.1+05" as text
// ('+' > '.') while it is earlier in time. A 1000-row page ending
// on an exact-second row skipped every later row in that second,
// and the next delta (since = snapshotAt) never brought them
// back — a product/price/customer edit could silently never
// reach the offline main computer. The delta column must compare
// as timestamptz; only PK columns compare as text.
test("pull cursor compares delta as timestamptz, never text", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const route = readFileSync(
    join(here, "..", "app", "api", "offline-sync", "pull", "route.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    route,
    /\[spec\.delta, \.\.\.spec\.pk\]\.map\(\(c\) => `\$\{c\}::text`\)/,
    "delta column must not be cast to text in the cursor comparison",
  );
  assert.match(route, /::timestamptz/);
  assert.match(route, /spec\.pk\.map\(\(c\) => `\$\{c\}::text`\)/);
});
