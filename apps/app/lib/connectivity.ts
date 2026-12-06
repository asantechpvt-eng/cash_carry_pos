// lib/connectivity.ts — telling "the device is offline" apart from
// "the server did not answer", and retrying before declaring either.
//
// Owner order, 25 Oct 2026 (live KKR screenshot): the waiter page
// showed "You're offline" + "Reconnecting" + "No tables yet" while
// the device HAD internet. Root cause: one slow fetch — /api/me has
// a 4 s timeout, and during the VPS saturation the starved server
// answered slower than that — parked the whole shell on the offline
// strip, and the waiter page on its own error. A single failed fetch
// proves nothing by itself: it can be a slow server, a dropped
// packet, a half-dead link. So:
//
//   1. A probe retries (bounded, with backoff) before anything is
//      declared offline. Only sustained unreachability shows a
//      strip, and the shell's 15 s watchdog re-probes until the
//      server answers — the strip clears the moment connectivity is
//      proven, never by the clock alone.
//   2. When a strip IS shown, it says the true thing: "You're
//      offline" only when the browser itself reports offline;
//      "Can't reach the server" when the browser is online but the
//      server does not answer after retries. The device is never
//      blamed for the server's silence.

export type OfflineKind = "browser" | "server";

/** Which offline the strip should name. The browser's own
 *  `navigator.onLine` is the only witness for the DEVICE being
 *  offline; anything else is the server not answering. */
export function classifyUnreachable(browserOffline: boolean): OfflineKind {
  return browserOffline ? "browser" : "server";
}

export interface FetchRetryOptions {
  /** Total attempts including the first. Default 3. */
  attempts?: number;
  /** Per-attempt timeout in ms. Default 4000 (the /api/me bound). */
  timeoutMs?: number;
  /** Backoff between attempts, in ms, by attempt index (1-based,
   *  counting the retry being scheduled). Default 800 * attempt. */
  backoffMs?: (attempt: number) => number;
  /** Injectable sleep (tests). Default setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable fetch (tests). Default global fetch. */
  fetchFn?: typeof fetch;
  /** Optional caller signal: aborts every attempt at once. */
  signal?: AbortSignal;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Fetch with bounded retries and a per-attempt timeout. Retries
 *  only on thrown errors (network failure / timeout) — an HTTP
 *  response, even a 5xx, is returned for the caller to judge.
 *  Throws the last attempt's error when every attempt fails. */
export async function fetchWithRetries(
  input: string,
  init: RequestInit | undefined,
  opts: FetchRetryOptions = {},
): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? 3);
  const timeoutMs = opts.timeoutMs ?? 4000;
  const backoffMs = opts.backoffMs ?? ((attempt: number) => 800 * attempt);
  const sleep = opts.sleep ?? defaultSleep;
  const fetchFn = opts.fetchFn ?? fetch;
  let lastError: unknown = new Error("fetch failed");
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // Each attempt gets its own timeout. A caller signal aborts
    // every attempt at once via AbortSignal.any.
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal
      ? AbortSignal.any([opts.signal, timeoutSignal])
      : timeoutSignal;
    try {
      return await fetchFn(input, { ...init, signal });
    } catch (e) {
      lastError = e;
      if (attempt === attempts) break;
      await sleep(backoffMs(attempt));
    }
  }
  throw lastError;
}
