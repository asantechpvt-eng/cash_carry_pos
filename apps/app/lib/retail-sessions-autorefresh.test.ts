// Sessions page auto-refresh (owner Dec 28, 2026) — ONLY the
// Counter History (Sessions) page refreshes itself, every 20
// seconds, silently: counters' sessions, sales, expected
// drawer, connected systems and the session history update
// without the owner pressing refresh. No popup, scroll
// position or focus may be disturbed; a tick that would
// disturb anything is skipped and the next tick lands the
// data. No other page auto-refreshes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SESSIONS_AUTO_REFRESH_MS,
  shouldAutoRefreshSessions,
} from "./retail-sessions-autorefresh.ts";

const dashboard = readFileSync(
  new URL("../app/retail/dashboard/DashboardApp.tsx", import.meta.url),
  "utf8",
);

test("tick decision: refresh only while the owner is simply looking", () => {
  assert.equal(SESSIONS_AUTO_REFRESH_MS, 20000);
  // Looking at the page (focus on body / a button): refresh.
  assert.equal(
    shouldAutoRefreshSessions({ documentHidden: false, popupOpen: false, activeElementTag: "BODY" }),
    true,
  );
  assert.equal(
    shouldAutoRefreshSessions({ documentHidden: false, popupOpen: false, activeElementTag: "BUTTON" }),
    true,
  );
  assert.equal(
    shouldAutoRefreshSessions({ documentHidden: false, popupOpen: false, activeElementTag: null }),
    true,
  );
  // Hidden tab: skip.
  assert.equal(
    shouldAutoRefreshSessions({ documentHidden: true, popupOpen: false, activeElementTag: "BODY" }),
    false,
  );
  // A popup is open on the page: skip — figures must not move
  // under the owner's eyes.
  assert.equal(
    shouldAutoRefreshSessions({ documentHidden: false, popupOpen: true, activeElementTag: "BODY" }),
    false,
  );
  // Typing in any field: skip — focus and text are sacred.
  for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) {
    assert.equal(
      shouldAutoRefreshSessions({ documentHidden: false, popupOpen: false, activeElementTag: tag }),
      false,
      `${tag} focus must skip the tick`,
    );
  }
});

test("DashboardApp wires the silent refresh ONLY in counter_history mode", () => {
  assert.match(dashboard, /from "@\/lib\/retail-sessions-autorefresh";/);
  // The mode gate is absolute — the overview dashboard never
  // gets the interval.
  assert.match(
    dashboard,
    /useEffect\(\(\) => \{\s*\n\s*if \(mode !== "counter_history"\) return;\s*\n\s*const timer = window\.setInterval\(\(\) => \{\s*\n\s*const active = document\.activeElement;\s*\n\s*if \(\s*\n\s*!shouldAutoRefreshSessions\(\{/,
  );
  assert.match(dashboard, /\}, SESSIONS_AUTO_REFRESH_MS\);/);
  assert.match(dashboard, /return \(\) => window\.clearInterval\(timer\);/);
  // The popups that guard the tick are the page's own states.
  assert.match(
    dashboard,
    /popupOpen: sessionOpenFor !== null \|\| disconnectTarget !== null,/,
  );
  // The silent path never touches the loading spinner: the
  // load core is shared, and only the manual load() sets
  // loading. (setLoading appears exactly in load + the state
  // declaration, never inside silentLoad.)
  const silentBody = dashboard.slice(dashboard.indexOf("const silentLoad"));
  const silentOwn = silentBody.slice(0, silentBody.indexOf("useEffect(() => {", 10));
  assert.ok(!/setLoading/.test(silentOwn), "silent refresh must not flash the spinner");
  // A failed silent tick keeps the last good data silently.
  assert.match(silentOwn, /if \(!dataRef\.current\) \{\s*\n\s*setError\(/);
  // The manual paths still work exactly as before.
  assert.match(dashboard, /useRetailRefresh\(\(\) => load\(\)\);/);
});
