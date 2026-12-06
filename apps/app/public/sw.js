/* AsanTech POS service worker — v2: statics cache-first (as v1) PLUS
 * offline boot for the tenant app (the owner's requirement, 18 Oct
 * 2026: "wifi k sath sync rkhna data update hota rhy but jb wifi bnd
 * ho b chlta rhy pos hmara" — online everything is live; offline the
 * POS must keep running).
 *
 * BUILD-VERSIONED PAGES CACHE (21 Oct 2026): the app registers
 * this worker as /sw.js?v=<build id> (the build id is baked into
 * the client bundle at build time — next.config.ts: a git sha
 * where available, else a per-build stamp). The worker reads its
 * own script URL and names the PAGES cache after that build:
 * activation deletes every older build's pages cache, so once a
 * device has met a new deploy online, an offline reload can only
 * ever replay the CURRENT build's documents — a previous deploy's
 * shell is never served again. The STATIC cache stays shared
 * across builds (its URLs are content-hashed, so an entry can
 * never be the wrong content, and keeping it means every cached
 * document's chunks always resolve). With no ?v= (a registration
 * from before this change, or a direct fetch) the build id falls
 * back to "v1" — exactly the historical pages-cache name, so
 * existing devices migrate by simply registering the versioned
 * URL once.
 *
 * WHAT IT DOES
 *   1. Immutable statics (/_next/static/…, /icons/…): cache-first,
 *      exactly as v1. These URLs are content-hashed by Next, so a
 *      cached copy can never be the WRONG copy.
 *   2. Tenant-app NAVIGATIONS (document loads of the signed-in app):
 *      NETWORK-FIRST, with the last-good document per route kept in
 *      the pages cache as a FALLBACK ONLY. Online, the fresh network
 *      document always wins — this is what guarantees a deploy can
 *      never strand a till on a stale shell (the original v1 fear,
 *      preserved by construction). Only when the network does not
 *      answer at all does the worker replay the route's last-good
 *      document, so an offline refresh / close-and-reopen boots the
 *      app instead of Chrome's "You're offline" page. The app itself
 *      then runs from its own local data (till snapshot + outbox in
 *      localStorage — lib/outbox.ts, TillApp's snapshot) and queues
 *      sales until the connection returns. Documents reach the pages
 *      cache two ways: this worker records the ones it serves, and
 *      the running app seeds the same cache itself (lib/page-
 *      cache.ts) on mount and route changes — App Router soft
 *      navigations never produce a document the worker could
 *      record, and a soft-only session must not leave the cache
 *      empty.
 *
 * WHAT IT NEVER DOES
 *   - /api/…: never intercepted — auth, orders, sync behave exactly
 *     as with no worker. Offline selling does NOT depend on this
 *     worker's caches for data; the worker only rescues the LOAD.
 *   - Non-GET and cross-origin requests: passed through.
 *   - /store… (public storefront) and /platform… navigations: never
 *     recorded, never served from cache — a public ordering page
 *     must never replay a stale menu as if it were live, and the
 *     platform console keeps v1 behaviour exactly.
 *   - A document is never recorded under a route it did not render
 *     for: redirect chains record the FINAL document under its own
 *     path, and under the requested path ONLY when the final path is
 *     a real app page — never when it is /login (a dead session must
 *     not overwrite the till's last-good document with the login
 *     form) and never when the request path differs but the final
 *     document is the PIN pad (the pad belongs under /pin and "/").
 *
 * CACHE NAMES — read before bumping anything:
 *   STATIC_VERSION deliberately KEEPS the v1 name, shared by every
 *   build. Its entries are content-addressed (hashed URLs), so old
 *   entries are harmless, and the pages cache's documents reference
 *   chunk URLs that live here — deleting this cache on a worker
 *   update would strand the very documents the pages cache exists
 *   to serve.
 *   PAGES_VERSION carries the build id (above): activation deletes
 *   every asantech-* cache that is neither current name, which is
 *   what retires a previous deploy's documents.
 *
 * Registered ONLY by the tenant app shell, ONLY in production builds
 * (components/InstallPrompt.tsx). */

var BUILD_ID = "v1";
try {
  BUILD_ID =
    new URL(self.location.href).searchParams.get("v") || "v1";
} catch (e) {
  /* keep the legacy fallback */
}
var STATIC_VERSION = "asantech-static-v1";
var STATIC_PREFIXES = ["/_next/static/", "/icons/"];
var PAGES_VERSION = "asantech-pages-" + BUILD_ID;
var KNOWN_CACHES = [STATIC_VERSION, PAGES_VERSION];

// Routes whose navigations this worker never records or replays.
function isExcludedPath(pathname) {
  return (
    pathname.indexOf("/store") === 0 ||
    pathname.indexOf("/platform") === 0 ||
    pathname.indexOf("/api") === 0 ||
    /^\/feedback\/[^/]+$/.test(pathname) // public feedback form
  );
}

function pageKey(origin, pathname) {
  return origin + pathname;
}

// Record a successful navigation document in the pages cache.
// `requestUrl` is what the browser asked for; `response` is the
// (possibly redirected) network response — response.url is the final
// document's own URL.
function recordPage(requestUrl, response) {
  try {
    var reqPath = new URL(requestUrl).pathname;
    var finalUrl = response.url ? new URL(response.url) : new URL(requestUrl);
    var finalPath = finalUrl.pathname;
    if (isExcludedPath(finalPath)) return;
    var origin = finalUrl.origin;
    caches.open(PAGES_VERSION).then(function (cache) {
      // The final document under its OWN path — always truthful.
      cache.put(pageKey(origin, finalPath), response.clone());
      // The same document under the REQUESTED path is the offline
      // entry for redirect chains ("/" → the role's landing page).
      // Only when the final document is a real app page: /login would
      // mean the session died (never clobber a good page), /pin is
      // the unlock pad (it is served via its own key + the fallback
      // chain below, at its own URL).
      if (
        reqPath !== finalPath &&
        finalPath !== "/login" &&
        finalPath !== "/pin" &&
        !isExcludedPath(reqPath)
      ) {
        cache.put(pageKey(origin, reqPath), response.clone());
      }
    });
  } catch (e) {
    /* caching is an enhancement — a failure here must never surface */
  }
}

// Last-resort document when this device has never loaded the app
// online (nothing cached): a branded notice beats Chrome's error
// page, and it cannot loop (it is a plain static document).
function offlineNotice() {
  var html =
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<title>AsanTech POS — Offline</title></head>" +
    "<body style=\"margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;" +
    "background:#0b0f0d;color:#e7f0ea;font-family:system-ui,sans-serif;text-align:center;padding:24px\">" +
    "<main><div style=\"font-size:44px\">📴</div>" +
    "<h1 style=\"font-size:20px;margin:12px 0 6px\">You are offline</h1>" +
    "<p style=\"color:#9fb3a8;max-width:420px;line-height:1.5;margin:0 auto\">" +
    "This device has not loaded AsanTech POS while online yet, so there is no saved copy to open. " +
    "Connect to the internet once, sign in, and from then on the POS will keep working even when the internet drops.</p>" +
    "<p style=\"margin-top:16px\"><a href=\"/\" style=\"color:#34d399\">Try again</a></p></main></body></html>";
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

// A navigation the network could not answer: replay the route's
// last-good document. Failing that, walk the entry-point chain.
// Why a chain: for a signed-in user "/" ALWAYS resolves by server
// redirect to a role landing page (a cashier's "/" IS the till
// document), so a "/" entry of its own may never exist — its
// last-good document lives under the landing path. Serving that
// document at "/" is honest: it is exactly what "/" last resolved
// to on this device, and the shell's offline strip tells the user
// the state. The chain terminates ("/" never redirects to itself).
function navigationFallback(url) {
  return caches.open(PAGES_VERSION).then(function (cache) {
    return cache.match(pageKey(url.origin, url.pathname)).then(function (hit) {
      if (hit) return hit;
      if (url.pathname !== "/") {
        return anyEntryDocument(cache, url.origin).then(function (found) {
          if (found) {
            return Response.redirect(new URL("/", url.origin).href, 302);
          }
          return offlineNotice();
        });
      }
      return anyEntryDocument(cache, url.origin).then(function (found) {
        return found || offlineNotice();
      });
    });
  });
}

// The best entry document this device holds, in preference order:
// "/" itself, the till (the working surface, and the landing page
// of the staff roles who live offline), the PIN pad (a device whose
// last resolved state was locked), then any cached app document.
function anyEntryDocument(cache, origin) {
  var prefs = ["/", "/till", "/pin"];
  var i = 0;
  function next() {
    if (i >= prefs.length) {
      return cache.keys().then(function (keys) {
        for (var j = 0; j < keys.length; j++) {
          var p = new URL(keys[j].url).pathname;
          if (!isExcludedPath(p)) return cache.match(keys[j].url);
        }
        return null;
      });
    }
    var path = prefs[i++];
    return cache.match(pageKey(origin, path)).then(function (hit) {
      return hit || next();
    });
  }
  return next();
}

self.addEventListener("install", function () {
  // Take over promptly — safe because online navigations are
  // network-first: a new worker can never force stale content on a
  // connected till, and in-flight pages keep the JS they loaded.
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (k) {
              return k.indexOf("asantech-") === 0 && KNOWN_CACHES.indexOf(k) === -1;
            })
            .map(function (k) {
              return caches.delete(k);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;
  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  var isStatic = STATIC_PREFIXES.some(function (p) {
    return url.pathname.indexOf(p) === 0;
  });
  if (isStatic) {
    event.respondWith(
      caches
        .match(request)
        .then(function (hit) {
          // A chunk cached under a query-drifted URL (font/build
          // params) is still the right bytes — content-hashed names
          // make a search-insensitive hit safe.
          return hit || caches.match(request, { ignoreSearch: true });
        })
        .then(function (hit) {
          if (hit) return hit;
          return fetch(request).then(function (res) {
            if (res.ok) {
              var copy = res.clone();
              caches.open(STATIC_VERSION).then(function (cache) {
                cache.put(request, copy);
              });
            }
            return res;
          });
        })
        .catch(function () {
          // Offline with an uncached asset: answer with a plain
          // 504 instead of rejecting respondWith. A rejected
          // handler can escalate a single missing chunk into a
          // whole-document error page; a 504 fails just that asset
          // and the app shell still boots from what it has.
          return new Response("", {
            status: 504,
            statusText: "Offline — asset not cached",
          });
        }),
    );
    return;
  }

  // Navigations: network-first, pages-cache fallback (see header).
  // /api, RSC payloads and every other request stay untouched.
  if (request.mode === "navigate" && !isExcludedPath(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then(function (res) {
          if (res && res.ok) recordPage(request.url, res.clone());
          return res;
        })
        .catch(function () {
          return navigationFallback(url);
        }),
    );
  }
});
