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

/** Normalize any raw value to a valid counter number: a positive
 *  integer, else the default 1. */
export function parseDeviceCounterNo(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_DEVICE_COUNTER_NO;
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
    input.requestedCounterNo != null &&
    input.requestedCounterNo >= 1
  ) {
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
  return input.requestedCounterNo != null && input.requestedCounterNo >= 1
    ? input.requestedCounterNo
    : 1;
}
