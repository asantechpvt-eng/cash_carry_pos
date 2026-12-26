// Pin: one-click clear of ALL pending days (owner Dec 26,
// 2026: "Ap sari shifty clear kro" — the pending days were
// pre-go-live testing days; one-by-one oldest-first settling
// was the only road, and the negative-expected day could not
// settle at all). POST /api/retail/day-close/pending with
// { clearAll: true } closes every unsettled bucket of every
// pending day in ONE transaction through submitCashCount —
// the same chokepoint the Shift Close popup uses — at
// counted = the bucket's own expected figure (variance 0),
// a negative-expected bucket counting Rs 0. Owner role only.
// GET and POST share computePendingDays, so the clear settles
// exactly the days the banner shows, and the response reports
// the recomputed pending count afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const routeSrc = readFileSync(
  join(here, "../app/api/retail/day-close/pending/route.ts"),
  "utf8",
);
const bannerSrc = readFileSync(
  join(here, "../app/retail/day-close/PendingDayCloses.tsx"),
  "utf8",
);

test("POST clear-all is owner-only and needs the explicit flag", () => {
  assert.match(routeSrc, /export async function POST/);
  assert.match(routeSrc, /requireRole\(session, \["owner"\]\)/);
  assert.match(routeSrc, /body\.clearAll !== true/);
});

test("clear settles every bucket through submitCashCount at its own expected", () => {
  assert.match(routeSrc, /day\.unsettled_counters/);
  assert.match(routeSrc, /fetchCounterDrawerExpected\(/);
  assert.match(
    routeSrc,
    /counted_cash_paisa: Math\.max\(drawer\.expected_paisa, 0\)/,
  );
  assert.match(routeSrc, /drawer\.expected_paisa,\s*\n\s*null,\s*\n\s*\)/);
  assert.match(routeSrc, /retail\.day_close\.pending_clear_all/);
});

test("GET and POST share one pending computation; POST reports the recount", () => {
  assert.match(routeSrc, /async function computePendingDays\(/);
  assert.equal(routeSrc.match(/computePendingDays\(client, \{/g)?.length, 3);
  assert.match(routeSrc, /pending_count_after: after\.length/);
});

test("banner shows the clear-all button only when the page allows it", () => {
  assert.match(bannerSrc, /Clear all pending days/);
  assert.match(bannerSrc, /canClearAll/);
  assert.match(bannerSrc, /clearAll: true/);
});
