// Sync server address (owner Dec 24, 2026: "sync wala link ham ny
// change krna h... hmary pas subdomain select krny ka b option ho...
// ham ny sync k liye subdomain pos.akcc.pk krni hai... offline mn
// option add kr do ta k jb ham subdomain set kr lyn to offline sy
// easily attach kr skyn... or cashcarry.asanaipos.com ye wali
// subdomain offline waly sy hta do").
//
// Before this change the offline app registered against ONE
// hardcoded address (https://cashcarry.asanaipos.com) baked into
// the desktop shell, and the server's register response returned
// that same hardcoded address — the shop could never move its
// sync to its own subdomain without a new build. Now:
//
//   - The owner types the sync server address in the header Sync
//     popup (for example "pos.akcc.pk"). This module is the ONE
//     place that normalizes and validates what was typed: bare
//     host, https:// URL, trailing slash and an explicit port all
//     land on the same canonical origin; anything else (a path, a
//     query, credentials, plain http to a public host, garbage) is
//     refused with a plain-English reason, so a typo can never
//     point the shop's data at a wrong or unsafe place.
//   - The chosen address is saved on the main computer only
//     (sync-server.json in the data folder) and is used for the
//     register call. Registration is what writes sync-config.json
//     ({ serverUrl, deviceToken }) — the sync worker keeps reading
//     ONLY that file, so nothing about the worker changed.
//   - Changing the address NEVER touches the live config by
//     itself: planSyncServerChange() below is the rule the shell
//     follows — the old serverUrl + device token stay active
//     until a fresh owner sign-in against the NEW address
//     succeeds. A failed or half-done change therefore cannot
//     strand unsynced bills, and data can never be pushed to a
//     server the owner did not successfully sign in to. The
//     pending outbox is never deleted on a server change; the
//     server dedupes by client UUID, so work queued under the old
//     address lands exactly once under the new one.
//
// Any address goes (owner Dec 24, 2026, later the same day):
// the owner reversed the retired-address rule — "domain koi bhi
// likh kar connect kar sakte hain, bas ek domain ek jagah hi
// connect ho sakti hai." So there is NO retired/blocked host
// list any more: cashcarry.asanaipos.com, pos.akcc.pk or any
// other valid address the owner types can connect. The only
// guard left is the server-side one-main-computer lock (a
// domain connects from ONE main computer only). A stored
// registration is therefore never moved aside or refused for
// its address — whatever address the owner saved is the one
// the app uses. The default sync server is still empty: no
// address is ever prefilled or fallen back to automatically.

const SYNC_SERVER_FILE = "sync-server.json";

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isValidHost(host) {
  if (!host || host.length > 253) return false;
  if (host === "localhost") return true;
  // IPv4 literal.
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split(".").every((n) => Number(n) >= 0 && Number(n) <= 255);
  }
  // A real subdomain/hostname needs at least one dot (pos.akcc.pk).
  if (!host.includes(".")) return false;
  return host.split(".").every((label) => HOST_LABEL.test(label));
}

/** Kept for callers that still ask: no sync address is retired
 *  any more (owner Dec 24, 2026 reversal) — every valid address
 *  may connect, guarded only by the one-main-computer lock. */
function isRetiredSyncServerUrl(_value) {
  return false;
}

/** Normalize what the owner typed into the canonical sync server
 *  origin. Returns { ok: true, serverUrl } or { ok: false, error }
 *  with a plain-English reason the popup can show as-is. */
function normalizeSyncServerUrl(input) {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, error: "Enter the sync server address first (for example pos.akcc.pk)." };
  }
  let raw = input.trim();
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "That sync server address does not look right. Check it and try again." };
  }
  const host = url.hostname.toLowerCase();
  const isLocal = host === "localhost" || host.startsWith("127.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    return { ok: false, error: "The sync server address must start with https:// — your shop data only travels over a secure connection." };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Remove the username and password from the sync server address." };
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    return { ok: false, error: "Enter only the server address (for example pos.akcc.pk) — no page name or extra text after it." };
  }
  if (!isValidHost(host)) {
    return { ok: false, error: "That sync server address does not look right. Check it and try again." };
  }
  const port = url.port && url.port !== "443" && !(url.protocol === "http:" && url.port === "80")
    ? `:${url.port}`
    : "";
  return { ok: true, serverUrl: `${url.protocol}//${host}${port}` };
}

/** Host part of a canonical serverUrl, for display ("pos.akcc.pk"). */
function syncServerHost(serverUrl) {
  if (typeof serverUrl !== "string" || !serverUrl) return null;
  try {
    return new URL(serverUrl).host;
  } catch {
    return null;
  }
}

/** The change rule the shell follows when the owner saves a sync
 *  server address:
 *  - no address yet        -> "register": sign in against it.
 *  - same address          -> "none": nothing to do.
 *  - a different address   -> "reregister": the CURRENT config
 *    stays fully active (keepConfigUntilRegistered) until a fresh
 *    owner sign-in against the new address succeeds; only then is
 *    sync-config.json rewritten. Unsynced work is never deleted. */
function planSyncServerChange({ currentUrl, nextUrl }) {
  if (!nextUrl) return { action: "none" };
  if (!currentUrl) return { action: "register", serverUrl: nextUrl };
  if (currentUrl === nextUrl) return { action: "none", serverUrl: nextUrl };
  return { action: "reregister", serverUrl: nextUrl, keepConfigUntilRegistered: true };
}

/** The serverUrl a successful register should store: the server's
 *  own reported origin when it is the SAME host the owner chose
 *  (normal case — the server answers on the address it was called
 *  through), otherwise the owner's chosen address. A response can
 *  never silently move sync to a different host. */
function pickRegisteredServerUrl({ chosenUrl, reportedUrl }) {
  if (reportedUrl && syncServerHost(reportedUrl) === syncServerHost(chosenUrl)) {
    const norm = normalizeSyncServerUrl(reportedUrl);
    if (norm.ok) return norm.serverUrl;
  }
  return chosenUrl;
}

/** Boot cleanup decision: nothing is ever retired now (owner
 *  Dec 24, 2026 reversal) — a stored registration keeps working
 *  on whatever address the owner saved. Kept so the shell's
 *  boot path stays a no-op instead of moving files aside. */
function planRetiredSyncCleanup({ configUrl, savedUrl }) {
  return { retireConfig: false, retireSaved: false };
}

/** Live first-sync check for the Sync popup (sync audit Dec 24,
 *  GAP-A1): the stored sync-status.json can be STALE — the owner
 *  registers on a NEW server while the status file still carries
 *  the OLD server's completed stamp, and the Upload First Time
 *  button would stay hidden until the next sync run rewrites
 *  the file. The shell therefore recomputes pending live: no
 *  completion stamp at all, or a stamp whose server origin
 *  differs from the currently CONFIGURED server's origin, means
 *  the first sync on THIS server is still pending — whatever
 *  the stale file's own firstSyncPending flag says. When the
 *  origins match, the stored flag stands. Mirrors the worker's
 *  firstSyncPendingForServer (offline/sync-categories.mjs). */
function firstSyncPendingLive({ fullImportCompletedAt, statusServerUrl, configuredServerUrl, statusFirstSyncPending }) {
  if (!fullImportCompletedAt) return true;
  const origin = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
      const u = new URL(raw.includes("://") ? raw : `https://${raw}`);
      return `${u.protocol}//${u.host}`.toLowerCase();
    } catch { return null; }
  };
  const a = origin(statusServerUrl);
  const b = origin(configuredServerUrl);
  if (a && b) return a !== b ? true : Boolean(statusFirstSyncPending);
  if (b && !a) return true;
  return Boolean(statusFirstSyncPending);
}

module.exports = {
  SYNC_SERVER_FILE,
  isRetiredSyncServerUrl,
  normalizeSyncServerUrl,
  syncServerHost,
  planSyncServerChange,
  pickRegisteredServerUrl,
  planRetiredSyncCleanup,
  firstSyncPendingLive,
};
