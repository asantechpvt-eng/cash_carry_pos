// Server page live refresh + pending-handling removal pins
// (owner Dec 31, 2026).
//
// 1. The Server page (Server status / Connected counters /
//    Session History) refreshes ITSELF: a 5-second interval,
//    an immediate refresh when the window/tab becomes visible
//    or focused again, and a visible "Live — updated <time>"
//    line, so the owner never reloads the page by hand and a
//    new session or a close shows up on its own.
// 2. The pending-shift/day handling is OUT of the software:
//    no pending list component, no pending endpoint, no
//    Settle / Clear-this-day / clear_stuck anywhere — Auto
//    Close (kept, asserted present) is what settles forgotten
//    days now.
// 3. The Shift Close panel opens on the CURRENT session's
//    fresh state: the day-close read hides a counter's counted
//    rows while its session is open again, and the steps card
//    drops a held close result when the loaded data holds no
//    close for the bucket — close → reopen → close lands
//    straight on "Write the counted cash here".
// Run: node --test --import ./test-loader.mjs lib/server-page-autorefresh.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

function read(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}
function exists(rel: string): boolean {
  return existsSync(new URL(rel, import.meta.url));
}

test("server page refreshes itself — 5s interval, visibility + focus, live stamp", () => {
  const src = read("../app/server/ServerApp.tsx");
  assert.match(src, /setInterval\(\(\) => void load\(\), 5000\)/);
  assert.match(src, /visibilitychange/);
  assert.match(src, /addEventListener\("focus", onFocus\)/);
  assert.match(src, /Live — updated/);
  assert.match(src, /fetch\("\/api\/server\/status"\)/);
  assert.match(src, /fetch\("\/api\/server\/sessions"\)/);
  // A failed tick never blanks good data.
  assert.match(src, /hasData\.current/);
});

test("pending handling is removed — no list, no endpoint, no settle/clear parts", () => {
  assert.equal(exists("../app/retail/day-close/PendingDayCloses.tsx"), false);
  assert.equal(exists("../app/api/retail/day-close/pending/route.ts"), false);

  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.doesNotMatch(easy, /PreviousShiftCloseStep/);
  assert.doesNotMatch(easy, /PendingPreviousCloseInfo/);
  assert.doesNotMatch(easy, /pending_previous_close/);
  assert.doesNotMatch(easy, /can_clear_stuck/);
  assert.doesNotMatch(easy, /targetCountId/);

  const dayClosePage = read("../app/retail/day-close/DayCloseApp.tsx");
  assert.doesNotMatch(dayClosePage, /PendingDayCloses/);
  const ownerPage = read("../app/retail/owner-day-close/OwnerDayCloseApp.tsx");
  assert.doesNotMatch(ownerPage, /PendingDayCloses/);

  const sessionRoute = read("../app/api/retail/day-close/session/route.ts");
  assert.doesNotMatch(sessionRoute, /clear_stuck/);
  assert.doesNotMatch(sessionRoute, /pending_previous_close/);
  assert.doesNotMatch(sessionRoute, /can_clear_stuck/);
  // …but the Auto Close sweep that replaces it still runs there.
  assert.match(sessionRoute, /autoClosePendingDays\(client, \{/);

  const db = read("./retail-pending-day-close-db.ts");
  assert.doesNotMatch(db, /clearAllPendingDays/);
  assert.doesNotMatch(db, /forceClearPendingDay/);
  assert.doesNotMatch(db, /ownerClearPendingDay/);
  assert.match(db, /export async function autoClosePendingDays/);
  assert.match(db, /export async function computePendingDays/);

  const store = read("./retail-cash-counts-store.ts");
  assert.doesNotMatch(store, /fetchPendingPreviousCloses/);
  assert.doesNotMatch(store, /forceClearStuckShift/);
  assert.doesNotMatch(store, /targetCountId/);
});

test("shift close panel opens fresh for the current session (close → reopen → close)", () => {
  // Server: a counter with an open session again shows NO
  // counted row in the day-close read.
  const dayCloseRoute = read("../app/api/retail/day-close/route.ts");
  assert.match(dayCloseRoute, /openBuckets && openBuckets\.size > 0\) continue;/);
  // Client: the steps card drops a held result when the loaded
  // data holds no close for the selected bucket.
  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.match(easy, /if \(!existingClose\) \{\s*setClosedNow\(null\);/);
});
