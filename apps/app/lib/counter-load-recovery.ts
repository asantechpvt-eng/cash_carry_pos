// Counter screen load recovery (owner Dec 18-19, 2026).
//
// The counter till loads GET /api/retail/counter from the main
// computer. Three failure shapes, three different recoveries —
// mixing them up is what stranded a counter on a dead screen:
//
//   * network failure / 5xx — the main computer is restarting or
//     momentarily unreachable. Retry a few times by itself; the
//     cashier should never have to press anything for a blip.
//   * 401 "Not signed in" — the login session on THIS origin is
//     not valid (main computer IP changed so the host-only cookie
//     did not travel, the account was claimed on another system,
//     logout / force logout). Retrying the same load can never
//     fix it: the only recovery is Sign in again. Never offer
//     Go to Dashboard here — the dashboard needs the same dead
//     session and bounces straight back.
//   * any other error — show the server's plain message with the
//     normal Go to Dashboard / Back / Retry on Branch 1 exits.
//
// Pure decisions here (unit-tested); CounterApp owns fetch/state.

/** Automatic retries after the first failed load (network / 5xx). */
export const COUNTER_LOAD_MAX_RETRIES = 3;
/** Wait between automatic load retries. */
export const COUNTER_LOAD_RETRY_DELAY_MS = 1500;

export const COUNTER_MAIN_UNREACHABLE_MESSAGE =
  "The main computer could not be reached. Check it is on, then retry.";
export const COUNTER_LOAD_FAILED_MESSAGE =
  "The retail counter could not be loaded.";

/** Should this failed load retry by itself? `status` is null for a
 *  network failure (fetch threw — main unreachable). Only network
 *  failures and 5xx retry; 401/403/4xx are answers, not blips, and
 *  retrying them would just delay the real recovery. */
export function shouldRetryCounterLoad(args: {
  status: number | null;
  attempt: number;
}): boolean {
  if (args.attempt >= COUNTER_LOAD_MAX_RETRIES) return false;
  return args.status === null || args.status >= 500;
}

/** Fatal message for a load that will not retry. The server's own
 *  plain-English error wins when it sent one (e.g. "Not signed
 *  in"); otherwise the fixed fallback for the failure shape. */
export function counterLoadFatalMessage(args: {
  status: number | null;
  serverError?: unknown;
}): string {
  if (typeof args.serverError === "string" && args.serverError.trim()) {
    return args.serverError;
  }
  return args.status === null
    ? COUNTER_MAIN_UNREACHABLE_MESSAGE
    : COUNTER_LOAD_FAILED_MESSAGE;
}

/** Is this fatal a dead login session? Then the primary action is
 *  Sign in again (/login), never Go to Dashboard. */
export function isCounterSessionFatal(fatal: string | null | undefined): boolean {
  return typeof fatal === "string" && /not signed in|session/i.test(fatal);
}

export type CounterLoadPrimaryAction = "sign-in-again" | "go-to-dashboard";

export function counterLoadPrimaryAction(
  fatal: string | null | undefined,
): CounterLoadPrimaryAction {
  return isCounterSessionFatal(fatal) ? "sign-in-again" : "go-to-dashboard";
}
