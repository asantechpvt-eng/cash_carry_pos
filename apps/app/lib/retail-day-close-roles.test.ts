// Pin: GET /api/retail/day-close must allow the cashier role.
// Dec 11, 2026: the counter's My Today + Shift Close popups fetch
// this endpoint, and a retail cashier opening either saw only
// "Not allowed for your role" (ROLES was owner/supervisor). The
// cashier still sees ONLY their own slice — resolveReportScope
// binds them to their own branch + own sales and every query in
// the route enforces it in SQL. The /retail/day-close PAGE nav
// for retail cashiers stays hidden (D2 pin in business-type.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const routeSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "app", "api", "retail", "day-close", "route.ts"),
  "utf8",
);

test("day-close GET roles include cashier (counter My Today / Shift Close)", () => {
  const m = routeSrc.match(/const ROLES = \[([^\]]+)\]/);
  assert.ok(m, "ROLES const not found in day-close route");
  assert.match(m[1], /"cashier"/, "ROLES must include cashier");
  assert.match(m[1], /"owner"/);
  assert.match(m[1], /"supervisor"/);
  // The cashier slice is enforced in SQL, not just in the gate.
  assert.match(routeSrc, /scope\.cashierUserId/, "route must scope by cashierUserId");
});
