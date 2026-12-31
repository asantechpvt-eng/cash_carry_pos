// Per-device counter number (owner Dec 3 ~01:11: "counter number b
// dynamic hon agr 2 system pr set kryn to ak 1 or 2nd 2 likhay ay").
//
// The counter number belongs to the SYSTEM (this browser/device), not
// to the tenant: system 1 shows "Counter 1", system 2 shows
// "Counter 2". It lives in localStorage under one key, is shown in
// both counter headers (Classic + Cards), scopes the catalog load for
// a department till, rides held bills, and is stamped on every sale
// (retail_sales.counter_no — the column already exists, no migration).
//
// Set from: Settings -> Counter Behaviour -> "Counter number on this
// system", and the Cards toolbar's Counter No. input (the original
// setter). Both write through these helpers so the key never drifts.
// Client-safe (no server imports); storage is injectable for tests.

export const RETAIL_DEVICE_COUNTER_KEY = "asantech.retail.counter-no.v1";

export const DEFAULT_DEVICE_COUNTER_NO = 1;

/** Counter seats (owner Dec 18, 2026): as many counter systems as
 *  the shop adds — Counter 1, 2, 3, 4, ... — each with its own
 *  session, opening, till, sale, expense, drawer and history.
 *  Counter seats are 1..79. Numbers 80..89 belong to Supervisor
 *  tills and 90..99 to Owner tills, so a counter can never take
 *  one of those numbers and mix into their hisaab. */
export const MAX_COUNTER_NO = 79;
export const MAX_TILL_COUNTER_NO = 99;

export function isCounterSeatNo(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_COUNTER_NO
  );
}

/** Any real till: a counter seat, a Supervisor till or an Owner
 *  till. Anything outside 1..99 is not a till in this shop. */
export function isTillCounterNo(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_TILL_COUNTER_NO
  );
}

/** Plain-English refusal for a counter/till number outside the
 *  real range, or null when the number is a real till. */
export function tillCounterNoError(value: unknown): string | null {
  return isTillCounterNo(value)
    ? null
    : "Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.";
}

/** Normalize any raw value to a valid counter-seat number for
 *  THIS system: 1..79, else the default 1. A stored 80..99 was
 *  a Supervisor/Owner number, never a counter seat — the signed
 *  -in user's till identity still wins on every money surface,
 *  so resetting the device number to 1 mixes nothing. */
export function parseDeviceCounterNo(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return isCounterSeatNo(n) ? n : DEFAULT_DEVICE_COUNTER_NO;
}

/** The counter number a name/login asks for ("Counter 3",
 *  "counter3@..."), or null when it asks for none. Two digits
 *  only, exactly like till assignment has always read it. */
export function preferredCounterNo(
  name: string | null | undefined,
  email?: string | null | undefined,
): number | null {
  const match = `${email ?? ""} ${name ?? ""}`
    .toLowerCase()
    .match(/counter[^0-9]*([0-9]{1,2})(?![0-9])/);
  return match ? Number(match[1]) : null;
}

/** Warning when a new counter user asked for one number but was
 *  given another (that seat already belongs to someone, or the
 *  number is a Supervisor/Owner number). Null when the name and
 *  the assigned till agree, so the owner is never left guessing
 *  which Counter a screen means. */
export function counterNameWarning(input: {
  name: string | null | undefined;
  email?: string | null | undefined;
  assignedCounterNo: number | null | undefined;
}): string | null {
  const preferred = preferredCounterNo(input.name, input.email);
  if (preferred === null || input.assignedCounterNo == null) return null;
  if (preferred === input.assignedCounterNo) return null;
  if (preferred > MAX_COUNTER_NO) {
    return `Counter numbers go up to ${MAX_COUNTER_NO}. Numbers 80 to 89 are Supervisor tills and 90 to 99 are Owner tills, so this user was given ${tillLabel(input.assignedCounterNo)} instead of Counter ${preferred}.`;
  }
  return `Counter ${preferred} already belongs to another user, so this user was given ${tillLabel(input.assignedCounterNo)}. Every counter keeps its own separate accounts — rename this user to ${tillLabel(input.assignedCounterNo)} to avoid confusion.`;
}

/** Name/seat mismatch (owner Dec 19, 2026: Counter 1 login,
 *  session opened on Counter 3): the login name asks for one
 *  counter seat but the till identity is another. Returns the
 *  plain-English refusal, or null when name and seat agree (or
 *  the name asks for no seat). A session must never open on a
 *  different counter than the signed-in name — hisaab mix. */
export function counterSeatMismatch(input: {
  name: string | null | undefined;
  email?: string | null | undefined;
  identityCounterNo: number | null | undefined;
}): string | null {
  const preferred = preferredCounterNo(input.name, input.email);
  if (preferred === null || preferred > MAX_COUNTER_NO) return null;
  if (input.identityCounterNo == null) return null;
  if (preferred === input.identityCounterNo) return null;
  return `You are signed in as Counter ${preferred}, but your till is set to ${tillLabel(input.identityCounterNo)}. The session was not opened, so the accounts do not mix. Ask the owner to fix your counter in Users, then sign in again.`;
}

/** Machine/login mismatch (owner Dec 31, 2026): a session must
 *  always land in the RIGHT counter bucket. When a counter-seat
 *  user (Counter 2) signs in on a machine whose own counter
 *  number is a different seat (Counter 1), opening the session
 *  would punch this machine's work into the other counter's
 *  bucket — two machines writing one bucket, hisaab mixed. The
 *  open is refused plainly instead, naming both numbers: the
 *  person signs in with THIS system's counter login, or the
 *  owner corrects the system's counter number in Settings.
 *  Owner/Supervisor tills (80..99) are not machine seats and
 *  are never blocked; an explicit manage action (owner settling
 *  another counter) is never blocked either. Returns the
 *  refusal text, or null when machine and login agree. */
export function deviceCounterMismatch(input: {
  deviceCounterNo: number | null | undefined;
  identityCounterNo: number | null | undefined;
  role: string | null | undefined;
  manageCounter?: boolean;
}): string | null {
  if (input.manageCounter === true) return null;
  const role = (input.role ?? "").toLowerCase();
  if (role !== "cashier" && role !== "counter") return null;
  if (!isCounterSeatNo(input.deviceCounterNo)) return null;
  if (!isCounterSeatNo(input.identityCounterNo)) return null;
  if (input.deviceCounterNo === input.identityCounterNo) return null;
  return `This system is ${tillLabel(input.deviceCounterNo)}, but you are signed in as ${tillLabel(input.identityCounterNo)}. The session was not opened, so the two counters' accounts do not mix. Sign in with this system's own counter login, or ask the owner to set this system's counter number in Settings → Counter Behaviour.`;
}

type CounterStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): CounterStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** This system's counter number (1 when never set / unreadable). */
export function readDeviceCounterNo(storage: CounterStorage | null = defaultStorage()): number {
  try {
    return parseDeviceCounterNo(storage?.getItem(RETAIL_DEVICE_COUNTER_KEY));
  } catch {
    return DEFAULT_DEVICE_COUNTER_NO;
  }
}

/** Persist this system's counter number; returns the normalized value
 *  actually stored. */
export function writeDeviceCounterNo(
  value: unknown,
  storage: CounterStorage | null = defaultStorage(),
): number {
  const n = parseDeviceCounterNo(value);
  try {
    storage?.setItem(RETAIL_DEVICE_COUNTER_KEY, String(n));
  } catch {
    /* ignore — the in-memory value still applies for this session */
  }
  return n;
}

/** (Owner Dec 17, 2026) Main owner till ki apni alag session hai:
 *  owner shift close kare to Counter 1/2 na ruke, counter close
 *  kare to owner na ruke. Owner till ka reserved counter_no 99
 *  hai — session, float, drawer, sales, invoice sequence sab
 *  Counter 1/2 se alag. Screen par naam "Owner" aata hai, 99 nahi. */
export const OWNER_TILL_COUNTER_NO = 99;

export function isOwnerTillCounterNo(counterNo: number): boolean {
  return counterNo === OWNER_TILL_COUNTER_NO;
}

/** Till ka screen naam: 99 = Owner, baqi Counter N. */
export function tillLabel(counterNo: number | null | undefined): string {
  if (counterNo == null) return "Counter";
  if (counterNo >= 90 && counterNo <= 99) {
    return counterNo === 99 ? "Owner" : `Owner ${100 - counterNo}`;
  }
  if (counterNo >= 80 && counterNo <= 89) {
    return counterNo === 89 ? "Supervisor" : `Supervisor ${90 - counterNo}`;
  }
  return `Counter ${counterNo}`;
}

/** (Owner Dec 17, 2026) Har surface par user ki till identity
 *  jeet-ti hai: main owner ka session/sale/My Today/expense kabhi
 *  Counter 1 me nahi jata, chahe device par Counter 1 save ho.
 *  Sirf explicit management action (owner/supervisor doosre
 *  counter ko select kar ke close/settle kare) requested counter
 *  use karta hai — manage flag ke baghair kabhi nahi. */
/** The till identity range a role may own (mixfix A3/A10):
 *  owner 90-99, supervisor 80-89, counter/cashier 1-79. Any
 *  other role owns NO till — its entries are unattributed. */
export function tillRangeForRole(
  role: string | null | undefined,
): { min: number; max: number } | null {
  switch ((role ?? "").toLowerCase()) {
    case "owner":
      return { min: 90, max: 99 };
    case "supervisor":
      return { min: 80, max: 89 };
    case "counter":
    case "cashier":
      return { min: 1, max: 79 };
    default:
      return null;
  }
}

export function pickTillCounterNo(input: {
  identityCounterNo: number | null | undefined;
  requestedCounterNo: number | null | undefined;
  role: string | null | undefined;
  manageCounter?: boolean;
}): number {
  const role = (input.role ?? "").toLowerCase();
  if (
    input.manageCounter === true &&
    (role === "owner" || role === "supervisor") &&
    input.requestedCounterNo != null
  ) {
    // Managing another till is explicit, but the target must be
    // a real till (Counter 1..79, Supervisor 80..89, Owner
    // 90..99) — never a made-up number with its own drawer.
    const error = tillCounterNoError(input.requestedCounterNo);
    if (error) throw new Error(error);
    return input.requestedCounterNo;
  }
  const range = tillRangeForRole(role);
  if (
    input.identityCounterNo != null &&
    input.identityCounterNo >= 1 &&
    // A known non-till role owns no drawer (mixfix A3): a stale
    // identity stamp is ignored, never punched into.
    !(range === null && role !== "")
  ) {
    // (Mixfix A10) An identity outside the role's range is a
    // stale stamp from a previous role — never punch into that
    // drawer. Fail loud so the identity gets reassigned instead
    // of silently mixing hisaab.
    if (
      range !== null &&
      (input.identityCounterNo < range.min ||
        input.identityCounterNo > range.max)
    ) {
      throw new Error(
        `Till identity ${input.identityCounterNo} does not belong to the ${role} role — sign in again so a correct till is assigned.`,
      );
    }
    return input.identityCounterNo;
  }
  if (range !== null) {
    // (Mixfix A10) A till role with NO identity means its range
    // is exhausted. Falling back to the device/requested counter
    // silently punched this user into another counter's drawer —
    // fail loud instead.
    throw new Error(
      `No free till number is left for the ${role} role — ask the owner to free a till identity in Users.`,
    );
  }
  // Non-till role (accountant etc.): no own drawer; the
  // requested counter is the explicit target being managed.
  if (input.requestedCounterNo != null) {
    const error = tillCounterNoError(input.requestedCounterNo);
    if (error) throw new Error(error);
    return input.requestedCounterNo;
  }
  return 1;
}
