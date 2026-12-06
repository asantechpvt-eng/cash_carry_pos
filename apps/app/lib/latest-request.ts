/**
 * Latest-request gate — the customer picker's search race guard.
 *
 * The till's customer search fires one request per keystroke. Without
 * a guard, a SLOW earlier response can resolve AFTER a newer one and
 * overwrite the dropdown with results for a query the cashier has
 * already typed past (or resurrect results after the field was
 * cleared). The gate hands each request a token; only the holder of
 * the newest token may apply its result. `invalidate()` retires every
 * in-flight token at once (the field dropped below the search length
 * or was cleared — nothing in flight may apply any more).
 */
export interface LatestGate {
  /** Start a request; returns its token. Older tokens stop being latest. */
  begin: () => number;
  /** True iff this token is still the newest begun (and not invalidated). */
  isLatest: (token: number) => boolean;
  /** Retire all in-flight tokens (their results must be dropped). */
  invalidate: () => void;
}

export function createLatestGate(): LatestGate {
  let current = 0;
  return {
    begin: () => ++current,
    isLatest: (token) => token === current,
    invalidate: () => {
      current++;
    },
  };
}
