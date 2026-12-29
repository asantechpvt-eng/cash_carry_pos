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
// GET and POST share computePendingDays (lib/
// retail-pending-day-close-db.ts), so the clear settles
// exactly the days the banner shows, and the response reports
// the recomputed pending count afterwards.
//
// (Owner Dec 28, 2026 — the solid guarantee) The same POST
// also carries { forceClearDate }: the owner's special clear
// for ONE stuck day. It tries the normal close per bucket
// first and, on ANY refusal, writes the counted close
// directly (forceSettleCashBucket) with the reason kept — so
// no pending day can trap the shop. The pending window also
// reaches back to the earliest unclosed day, however old.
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
const dbSrc = readFileSync(
  join(here, "retail-pending-day-close-db.ts"),
  "utf8",
);
const storeSrc = readFileSync(
  join(here, "retail-cash-counts-store.ts"),
  "utf8",
);
const bannerSrc = readFileSync(
  join(here, "../app/retail/day-close/PendingDayCloses.tsx"),
  "utf8",
);

test("POST clear-all is owner-only and needs the explicit flag", () => {
  assert.match(routeSrc, /export async function POST/);
  assert.match(routeSrc, /requireRole\(session, \["owner"\]\)/);
  assert.match(routeSrc, /body\.clearAll !== true && !forceDate/);
});

test("clear settles every bucket through submitCashCount at its own expected", () => {
  assert.match(dbSrc, /day\.unsettled_counters/);
  assert.match(dbSrc, /fetchCounterDrawerExpected\(/);
  assert.match(
    dbSrc,
    /counted_cash_paisa: Math\.max\(settleExpected, 0\)/,
  );
  assert.match(routeSrc, /retail\.day_close\.pending_clear_all/);
  assert.match(routeSrc, /clearAllPendingDays\(client, \{/);
});

test("one failing bucket never blocks the rest: per-bucket SAVEPOINT + named failures (owner Dec 27)", () => {
  assert.match(dbSrc, /SAVEPOINT pending_clear_bucket/);
  assert.match(dbSrc, /ROLLBACK TO SAVEPOINT pending_clear_bucket/);
  assert.match(dbSrc, /failures\.push\(/);
  assert.match(dbSrc, /clearAllFailureReason/);
  assert.match(bannerSrc, /res\.failures/);
  assert.match(bannerSrc, /Could not clear: /);
});

test("activity-only day (no sale, no session) settles on the fallback till bucket with the DAY figure — never a silent skip (owner Dec 27)", () => {
  assert.match(dbSrc, /fallbackCounterNo/);
  assert.match(dbSrc, /ensureTillCounterNo\(/);
  assert.match(dbSrc, /fallbackDay\s*\n\s*\? day\.cash_expected_paisa/);
  assert.match(
    dbSrc,
    /cannot be settled automatically/,
  );
});

test("GET and POST share one pending computation; POST reports the recount", () => {
  assert.match(dbSrc, /export async function computePendingDays\(/);
  assert.match(routeSrc, /computePendingDays\(client, \{/);
  assert.match(dbSrc, /pending_count_after: after\.length/);
});

test("banner shows the clear-all button only when the page allows it", () => {
  assert.match(bannerSrc, /Clear all pending days/);
  assert.match(bannerSrc, /canClearAll/);
  assert.match(bannerSrc, /clearAll: true/);
});

test("force clear: owner-only per-day road that tries the normal close, then writes directly (owner Dec 28)", () => {
  assert.match(routeSrc, /forceClearDate/);
  assert.match(routeSrc, /forceClearPendingDay\(client, \{/);
  assert.match(routeSrc, /retail\.day_close\.pending_force_clear/);
  // Normal close first, per bucket, inside a savepoint...
  assert.match(dbSrc, /export async function forceClearPendingDay\(/);
  assert.match(dbSrc, /SAVEPOINT pending_force_bucket/);
  // ...and on refusal the direct write, with the reason kept.
  assert.match(dbSrc, /forceSettleCashBucket\(client, tenantId, userId, \{/);
  assert.match(dbSrc, /via: "force"/);
  assert.match(dbSrc, /via: "normal"/);
  // The verdict is recomputed — cleared only when really gone.
  assert.match(dbSrc, /stillPending/);
});

test("forceSettleCashBucket writes the close directly: no held-bills guard, no variance journal (owner Dec 28)", () => {
  const start = storeSrc.indexOf("export async function forceSettleCashBucket");
  assert.ok(start > 0);
  const body = storeSrc.slice(start, start + 6500);
  assert.match(body, /lockCashSessionBucket\(/);
  // Counted defaults to the expected figure (floored at 0);
  // the owner's own typed count replaces it when given
  // (owner Dec 29, 2026 — the one-popup clear from MAIN).
  assert.match(body, /input\.countedPaisa != null/);
  assert.match(body, /input\.expectedPaisa > 0/);
  assert.match(body, /counted - input\.expectedPaisa/);
  // A named row id settles THAT row, never the bucket's latest.
  assert.match(body, /input\.countId/);
  assert.doesNotMatch(body, /assertNoHeldBillsForShiftClose/);
  assert.doesNotMatch(body, /syncCashVarianceHit/);
  assert.match(body, /already_counted: true/);
});

test("pending window reaches the earliest unclosed day, however old (owner Dec 28)", () => {
  assert.match(dbSrc, /findPendingFloorDate\(client, \{ branchId, shift, today \}\)/);
  assert.match(dbSrc, /floorDate && floorDate < args\.from \? floorDate : args\.from/);
  // A still-open session makes its day pending on its own.
  assert.match(dbSrc, /a\.activity = true;\n    a\.openSessions\.push/);
});

test("pending coverage is scope-blind for activity-only days; settles never adopt a counted foreign row (owner Dec 28)", () => {
  // The list, clear-all and force-clear share one coverage
  // rule: a day with no selling buckets is closed by a counted
  // close for its date in ANY branch scope (the owner's 20/22
  // Dec days were closed on Branch 2 while the Branch-1 list
  // still showed them pending and force said "already
  // closed").
  assert.match(dbSrc, /countedAnyScope: countedAnyByDate\.get\(date\)/);
  assert.match(dbSrc, /countedAnyScope: a\.countedAny/);
  // And the settle write itself: the pending roads pass
  // noAdoptCountedBranch, so submitCashCount adopts only an
  // OPEN session's branch — never the foreign counted row it
  // used to rewrite while the day stayed pending.
  assert.match(dbSrc, /noAdoptCountedBranch: true/);
  assert.match(storeSrc, /resolveOpenSessionBranchId/);
  assert.match(storeSrc, /opts\?\.noAdoptCountedBranch/);
});

test("a failed clear names the blocking constraint, never a bare 'linked record' (owner Dec 28)", () => {
  // The reason carries the PG constraint name, and the raw
  // error is logged at both catch sites — a failure on real
  // data can be diagnosed, not guessed at.
  assert.match(dbSrc, /blocked by: \$\{constraint\}/);
  assert.match(dbSrc, /logClearFailure\("clear-all"/);
  assert.match(dbSrc, /logClearFailure\("force-clear normal close"/);
});

test("banner carries the per-day owner force clear (owner Dec 28)", () => {
  // The API road stays (route + db function); the banner's
  // button was folded into the one simple clear popup on
  // Dec 29, 2026 — see the next test.
  assert.match(routeSrc, /forceClearDate/);
  assert.match(dbSrc, /export async function forceClearPendingDay\(/);
  assert.match(bannerSrc, /canClearAll/);
});

test("banner carries the owner's ONE simple clear popup (owner Dec 29)", () => {
  // One road, not two: the popup takes the counted cash per
  // counter plus an optional reason and posts { clearDay } —
  // the server settles the stuck rows wherever they sit.
  assert.match(bannerSrc, /Clear this day \(owner\)/);
  assert.match(bannerSrc, /clearDay: clearDay\.date/);
  assert.match(bannerSrc, /counted_paisa/);
  assert.match(bannerSrc, /Reason \(optional\)/);
  assert.match(bannerSrc, /shift still open/);
  assert.match(routeSrc, /ownerClearPendingDay\(client, \{/);
  assert.match(routeSrc, /retail\.day_close\.pending_owner_clear/);
  assert.match(dbSrc, /export async function ownerClearPendingDay\(/);
});
