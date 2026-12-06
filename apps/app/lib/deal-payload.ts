// Shared parsing for deal request bodies (deal + its component items).
import { isUuid, optBool, optInt, optString, reqString } from "@/lib/api";
import { priceToPaisa } from "@/lib/money";

export interface DealItemInput {
  item_id: string;
  qty: number;
  slot_label: string | null;
  sort_order: number;
}

export interface DealInput {
  name: string;
  description: string | null;
  price_paisa: number;
  /** Schedule (schema 019). All optional: every field null / 'all'
   *  reproduces the pre-018 deal exactly (always valid, everywhere). */
  valid_from: string | null; // 'YYYY-MM-DD'
  valid_to: string | null; // 'YYYY-MM-DD'
  weekdays: number | null; // bitmask Mon=1 .. Sun=64
  time_from: string | null; // 'HH:MM'
  time_to: string | null; // 'HH:MM'
  applies_to: "all" | "till" | "storefront";
  is_active: boolean;
  sort_order: number;
  items: DealItemInput[];
}

// Weekday bit values in the manager's Mon-first order (schema 019).
const WEEKDAY_BIT_BY_PG_DOW = [64, 1, 2, 4, 8, 16, 32]; // index = PG dow 0=Sun..6=Sat

/** A date field: null/absent -> null, a real calendar date ->
 *  'YYYY-MM-DD', anything else -> undefined (invalid). A full ISO
 *  timestamp is tolerated: its written date part is taken. */
export function optDate(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  if (!m) return undefined;
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (
    dt.getUTCFullYear() !== +y ||
    dt.getUTCMonth() !== +mo - 1 ||
    dt.getUTCDate() !== +d
  ) {
    return undefined; // e.g. 2026-02-30 — not a real day
  }
  return `${y}-${mo}-${d}`;
}

/** A time-of-day field: null/absent -> null, 'HH:MM' (or 'HH:MM:SS',
 *  seconds dropped) -> 'HH:MM', anything else -> undefined. */
export function optTime(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return undefined;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(v.trim());
  if (!m) return undefined;
  return `${m[1]}:${m[2]}`;
}

export function parseDealBody(
  body: Record<string, unknown>,
): DealInput | { error: string } {
  const name = reqString(body.name, 160);
  if (!name) return { error: "Deal name is required" };
  const price = priceToPaisa(body);
  if (price === null) return { error: "Provide exactly one of price or pricePaisa" };
  const description = optString(body.description, 1000);
  if (description === undefined) return { error: "description must be a string" };

  // --- Schedule (019) -------------------------------------------------------
  const validFrom = optDate(body.validFrom);
  if (validFrom === undefined) return { error: "validFrom must be a date (YYYY-MM-DD)" };
  const validTo = optDate(body.validTo);
  if (validTo === undefined) return { error: "validTo must be a date (YYYY-MM-DD)" };
  if (validFrom && validTo && validTo < validFrom) {
    return { error: "validTo must be on or after validFrom" };
  }

  const timeFrom = optTime(body.timeFrom);
  if (timeFrom === undefined) return { error: "timeFrom must be a time of day (HH:MM)" };
  const timeTo = optTime(body.timeTo);
  if (timeTo === undefined) return { error: "timeTo must be a time of day (HH:MM)" };
  if (timeFrom && timeTo && timeTo <= timeFrom) {
    return { error: "timeTo must be after timeFrom (overnight windows are not supported)" };
  }

  // Weekdays: the 019 bitmask wins; the legacy validDays array
  // (Postgres dow 0=Sun..6=Sat) is still accepted and converted, so a
  // client built against the old payload keeps working.
  let weekdays: number | null = null;
  if (body.weekdays !== undefined && body.weekdays !== null) {
    if (
      typeof body.weekdays !== "number" ||
      !Number.isInteger(body.weekdays) ||
      body.weekdays < 1 ||
      body.weekdays > 127
    ) {
      return { error: "weekdays must be a bitmask between 1 and 127 (Mon=1 .. Sun=64)" };
    }
    weekdays = body.weekdays;
  } else if (body.validDays !== undefined && body.validDays !== null) {
    if (!Array.isArray(body.validDays)) return { error: "validDays must be an array of 0-6" };
    let mask = 0;
    for (const d of body.validDays) {
      if (typeof d !== "number" || !Number.isInteger(d) || d < 0 || d > 6) {
        return { error: "validDays entries must be integers 0 (Sun) to 6 (Sat)" };
      }
      mask |= WEEKDAY_BIT_BY_PG_DOW[d];
    }
    weekdays = mask === 0 ? null : mask;
  }

  let appliesTo: DealInput["applies_to"] = "all";
  if (body.appliesTo !== undefined && body.appliesTo !== null) {
    if (body.appliesTo !== "all" && body.appliesTo !== "till" && body.appliesTo !== "storefront") {
      return { error: "appliesTo must be \"all\", \"till\" or \"storefront\"" };
    }
    appliesTo = body.appliesTo;
  }

  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return { error: "sortOrder must be an integer" };

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { error: "A deal needs at least one item" };
  }
  const items: DealItemInput[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== "object") return { error: "Each deal item must be an object" };
    const it = raw as Record<string, unknown>;
    if (!isUuid(it.itemId)) return { error: "Each deal item needs a valid itemId" };
    const qty = optInt(it.qty, 1, 1, 99);
    if (qty === null) return { error: "Deal item qty must be 1-99" };
    const slot = optString(it.slotLabel, 60);
    if (slot === undefined) return { error: "slotLabel must be a string" };
    const s = optInt(it.sortOrder, items.length, -10000, 10000);
    if (s === null) return { error: "Deal item sortOrder must be an integer" };
    items.push({ item_id: it.itemId, qty, slot_label: slot, sort_order: s });
  }

  return {
    name,
    description,
    price_paisa: price,
    valid_from: validFrom,
    valid_to: validTo,
    weekdays,
    time_from: timeFrom,
    time_to: timeTo,
    applies_to: appliesTo,
    is_active: optBool(body.isActive) ?? true,
    sort_order: sortOrder,
    items,
  };
}
