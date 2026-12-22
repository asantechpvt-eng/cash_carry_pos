// Shift roster / duty schedule (166, Phase 3 People/Shop) — pure
// rules for staff_roster: who works which station, when.
//
// The easy-use rule is one shift per person per day: a day has one
// start and one end. The DB enforces it with UNIQUE
// (tenant_id, user_id, work_date); this module validates the shape
// before the insert so a bad form is a plain 400, never a 500.

export type RosterStation = "counter" | "karkhana" | "shop" | "delivery" | "office";

export const ROSTER_STATIONS: readonly { key: RosterStation; label: string }[] = [
  { key: "counter", label: "Counter" },
  { key: "karkhana", label: "Production" },
  { key: "shop", label: "Shop floor" },
  { key: "delivery", label: "Delivery" },
  { key: "office", label: "Office" },
];

export function rosterStationLabel(station: string): string {
  return ROSTER_STATIONS.find((s) => s.key === station)?.label ?? station;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RosterEntryInput {
  userId: string;
  workDate: string;
  startTime: string;
  endTime: string;
  station: RosterStation;
  notes: string | null;
}

export function isValidRosterDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Validate a roster-create body. Returns the cleaned input or a
 * plain-word error — never a raw database message.
 */
export function parseRosterBody(
  body: unknown,
): { ok: true; entry: RosterEntryInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Choose a staff member, a date and shift times." };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.userId !== "string" || !UUID_RE.test(b.userId)) {
    return { ok: false, error: "Choose a staff member for this shift." };
  }
  if (!isValidRosterDate(b.workDate)) {
    return { ok: false, error: "Choose a valid date for this shift." };
  }
  if (typeof b.startTime !== "string" || !TIME_RE.test(b.startTime)) {
    return { ok: false, error: "Shift start must be a 24-hour time like 09:00." };
  }
  if (typeof b.endTime !== "string" || !TIME_RE.test(b.endTime)) {
    return { ok: false, error: "Shift end must be a 24-hour time like 17:00." };
  }
  if (b.endTime <= b.startTime) {
    return { ok: false, error: "Shift end must be after shift start." };
  }
  if (typeof b.station !== "string" || !ROSTER_STATIONS.some((s) => s.key === b.station)) {
    return { ok: false, error: "Choose where this shift works — Counter, Production, Shop floor, Delivery or Office." };
  }
  if (b.notes !== undefined && b.notes !== null && typeof b.notes !== "string") {
    return { ok: false, error: "Notes must be text." };
  }
  const notes = typeof b.notes === "string" ? b.notes.trim() : "";
  if (notes.length > 200) {
    return { ok: false, error: "Notes must be 200 characters or fewer." };
  }
  return {
    ok: true,
    entry: {
      userId: b.userId,
      workDate: b.workDate,
      startTime: b.startTime,
      endTime: b.endTime,
      station: b.station as RosterStation,
      notes: notes || null,
    },
  };
}

/** The Monday (YYYY-MM-DD) of the week containing this date. */
export function weekMonday(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const day = d.getUTCDay(); // 0 = Sunday … 6 = Saturday
  const shift = (day + 6) % 7; // days since Monday
  d.setUTCDate(d.getUTCDate() - shift);
  return d.toISOString().slice(0, 10);
}

/** Today in the device's local timezone, as YYYY-MM-DD. */
export function todayStr(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Add (or subtract) days from a YYYY-MM-DD date. */
export function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The seven dates (Mon–Sun) of the week starting on this Monday. */
export function weekDays(mondayStr: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(mondayStr, i));
}

/** "Mon 10 Nov" — the short label for a roster column. */
export function dayLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${weekday} ${d.getUTCDate()} ${month}`;
}
