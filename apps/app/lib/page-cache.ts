// Page-side seeding of the service worker's pages cache.
//
// Why this exists: the service worker (public/sw.js) can only record
// a document it actually serves — a FULL navigation. But this app
// navigates softly (App Router) almost everywhere: a cashier can
// log in, unlock and work a whole first session without a single
// full document load past /login, leaving the pages cache empty
// and an offline reopen with nothing to boot from. So the running
// app itself keeps the cache warm: on mount and on every route
// change (while online) it fetches the current route's document
// once and stores it under the FINAL pathname — the same key the
// worker records under, with the same exclusions. The worker
// remains the only reader; this module only writes what a reload
// would have recorded anyway.
//
// The cache name MUST match PAGES_VERSION in public/sw.js: the
// worker names it "asantech-pages-<build id>", the build id riding
// its registration URL (?v=…). The seeder derives the same name
// from the registered worker's script URL; PAGES_CACHE_NAME is
// the legacy fallback for when no worker is registered yet (the
// worker itself falls back to the same "v1" id in that case).

export const PAGES_CACHE_NAME = "asantech-pages-v1";

/** Pages caches that belong to builds OTHER than `current` — the
 *  client-side mirror of the worker's activate purge (public/sw.js
 *  deletes every asantech-* cache that is neither the static cache
 *  nor its own build's pages cache). Pure, so it is unit-testable:
 *  only `asantech-pages-*` names are ever candidates, the current
 *  build's cache is kept, and the shared static cache is never
 *  touched. */
export function stalePagesCaches(names: string[], current: string): string[] {
  return names.filter(
    (n) => n.startsWith("asantech-pages-") && n !== current,
  );
}

/** Delete every other build's pages cache. Called when a new
 *  worker takes control (InstallPrompt's controllerchange hook):
 *  writes that raced the activation purge — the OLD worker
 *  recording the very navigation that discovered the update, an
 *  app seed whose network fetch landed after the purge — can
 *  resurrect the old build's cache and leave the new build's
 *  empty; pruning again once the transition has completed makes
 *  the cache set converge within the same visit instead of
 *  waiting for the next navigation. */
export async function pruneOtherPagesCaches(): Promise<void> {
  try {
    if (typeof window === "undefined" || !("caches" in window)) return;
    const current = await pagesCacheName();
    const names = await caches.keys();
    await Promise.all(
      stalePagesCaches(names, current).map((n) => caches.delete(n)),
    );
  } catch {
    // Best-effort only — a failed prune must never disturb the app.
  }
}

async function pagesCacheName(): Promise<string> {
  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      // Wait (briefly) for the registration to be READY: deriving
      // the name before the worker exists falls back to the legacy
      // cache — which the worker then PURGES on activate as an
      // unknown old-build cache, silently losing the seeded
      // document. `ready` resolves with the active registration.
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]).catch(() => null);
      // Prefer the NEWEST worker, not the active one: during a
      // deploy transition the incoming build's worker sits in
      // waiting/installing while the OLD build is still active, and
      // a document seeded under the old build's cache name is
      // purged the moment the new worker activates — the seed must
      // land in the incoming build's cache, the one that survives
      // activation. (Acceptance drill, Oct 2026: an online visit
      // that triggered the update could otherwise end with NO
      // pages cache at all until the next navigation re-seeded.)
      const worker =
        reg?.waiting ??
        reg?.installing ??
        reg?.active ??
        (await navigator.serviceWorker.getRegistration().catch(() => undefined))?.active ??
        navigator.serviceWorker.controller;
      const v = worker?.scriptURL
        ? new URL(worker.scriptURL).searchParams.get("v")
        : null;
      if (v) return `asantech-pages-${v}`;
    }
  } catch {
    /* fall through to the legacy name */
  }
  return PAGES_CACHE_NAME;
}

function isExcludedPath(pathname: string): boolean {
  if (pathname.startsWith("/api")) return true;
  if (pathname.startsWith("/store")) return true;
  if (pathname.startsWith("/platform")) return true;
  if (/^\/feedback\/[^/]+/.test(pathname)) return true;
  return false;
}

export async function cacheCurrentDocument(): Promise<void> {
  try {
    if (typeof window === "undefined" || !("caches" in window)) return;
    if (!navigator.onLine) return;
    if (isExcludedPath(window.location.pathname)) return;
    const res = await fetch(window.location.href, {
      credentials: "same-origin",
    });
    if (!res.ok) return;
    const finalPath = new URL(res.url).pathname;
    if (isExcludedPath(finalPath)) return;
    // Store a REBUILT response, never the live one. A page-side
    // fetch hands us the DECODED body while its headers still claim
    // "content-encoding: gzip" (and a chunked transfer) — putting
    // that pair into Cache Storage verbatim produces an entry the
    // browser then fails to deliver for a navigation (it tries to
    // gunzip an already-decoded body: net::ERR_FAILED — proven on
    // the local rig, profile without a prior reload). Rebuilding
    // from the decoded text with the transport headers stripped
    // keeps the stored entry internally consistent.
    const body = await res.text();
    const headers = new Headers(res.headers);
    headers.delete("content-encoding");
    headers.delete("transfer-encoding");
    headers.delete("connection");
    headers.delete("keep-alive");
    headers.delete("content-length");
    const clean = new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    const cache = await caches.open(await pagesCacheName());
    await cache.put(new URL(finalPath, window.location.origin).href, clean);
  } catch {
    // Best-effort only — a failed seed must never disturb the app.
  }
}
