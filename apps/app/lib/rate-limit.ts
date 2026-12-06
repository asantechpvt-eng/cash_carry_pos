// Tiny in-process rate limiter for the PUBLIC storefront surface.
//
// Threat model (Phase 8, M12): the storefront endpoints are the only
// unauthenticated surface in the system. The realistic abuse is a
// script spraying fake orders at a restaurant (menu scraping is not a
// concern — a menu is public by design — and prices are never taken
// from the client, so there is nothing to tamper INTO the database;
// the worst outcome is junk pending orders on the merchant board,
// which the merchant rejects in one tap and which never touch sales
// figures). This limiter caps order placement per (storefront, client
// IP): RATE_LIMIT_MAX attempts per RATE_LIMIT_WINDOW_MS. It is a
// per-process counter — the app runs as a single container, so the
// counter is authoritative for the deployment; if the app ever scales
// to multiple replicas this must move to a shared store, and the
// behaviour contract (429 + code RATE_LIMITED) stays the same.

const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 10;

const buckets = new Map<string, number[]>();

/** Record an attempt; returns true when the caller is within the limit. */
export function rateLimitAllow(key: string): boolean {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  hits.push(now);
  buckets.set(key, hits);
  // Opportunistic cleanup so a long-lived process does not grow the map
  // with one-off IPs forever.
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (v.every((t) => now - t >= WINDOW_MS)) buckets.delete(k);
    }
  }
  return hits.length <= MAX_ATTEMPTS;
}

export const RATE_LIMIT = { windowMs: WINDOW_MS, maxAttempts: MAX_ATTEMPTS };

/** Client IP from the proxy headers (Caddy sets X-Forwarded-For); the
 *  socket address is not visible to the app behind the proxy. Falls
 *  back to a shared bucket key rather than no limiting at all. */
export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
