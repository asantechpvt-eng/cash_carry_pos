// Shift time (owner Dec 10, 2026: "shift time 07 am to 03 am").
//
// ONE shared shift-date helper for every retail "today" surface.
// The shop shift runs 07:00 AM to 03:00 AM next morning
// (Asia/Karachi): sales after midnight up to 03:00 belong to the
// shift that started at 07:00 the previous morning. The quiet gap
// 03:00-07:00 belongs to the upcoming shift of that same morning,
// so every timestamp falls in exactly one shift and the buckets
// are contiguous: shift date D covers [D 03:00, D+1 03:00) Karachi
// for the default 07:00-03:00 setting.
//
// Historical rows are never rewritten: attribution is computed
// from the row timestamp + the tenant setting at read time.
// Explicit user-chosen dates (expense_date, profit_date, ledger
// From/To statements) stay calendar dates; preset boundaries
// (Today / Yesterday / This Week / This Month) are shift dates.
// Pure + client-safe (no DB, no server imports).

export interface ShiftSettings {
  /** "HH:MM" 24h Karachi, e.g. "07:00". */
  shift_start_time: string;
  /** "HH:MM" 24h Karachi, e.g. "03:00". */
  shift_end_time: string;
}

export const SHIFT_START_DEFAULT = "07:00";
export const SHIFT_END_DEFAULT = "03:00";
export const DEFAULT_SHIFT_SETTINGS: ShiftSettings = {
  shift_start_time: SHIFT_START_DEFAULT,
  shift_end_time: SHIFT_END_DEFAULT,
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidShiftTime(value: unknown): value is string {
  return typeof value === "string" && TIME_RE.test(value);
}

function minutesOf(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

export function resolveShiftSettings(
  row:
    | { retail_shift_start_time?: unknown; retail_shift_end_time?: unknown }
    | null
    | undefined,
): ShiftSettings {
  const start = isValidShiftTime(row?.retail_shift_start_time)
    ? row.retail_shift_start_time
    : SHIFT_START_DEFAULT;
  const end = isValidShiftTime(row?.retail_shift_end_time)
    ? row.retail_shift_end_time
    : SHIFT_END_DEFAULT;
  if (start === end) return { ...DEFAULT_SHIFT_SETTINGS };
  return { shift_start_time: start, shift_end_time: end };
}

export function parseShiftPatch(
  body: Record<string, unknown>,
): { patch: Partial<ShiftSettings> } | { error: string } {
  const patch: Partial<ShiftSettings> = {};
  const fields: [string, string, keyof ShiftSettings][] = [
    ["retail_shift_start_time", "shiftStartTime", "shift_start_time"],
    ["retail_shift_end_time", "shiftEndTime", "shift_end_time"],
  ];
  for (const [snake, camel, key] of fields) {
    const value = body[snake] !== undefined ? body[snake] : body[camel];
    if (value === undefined) continue;
    if (!isValidShiftTime(value)) {
      return { error: `${snake} must be a time like 07:00` };
    }
    patch[key] = value;
  }
  return { patch };
}

/** Karachi calendar date + minutes-of-day for an instant. */
export function karachiParts(ts: Date): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ts);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The shift date a timestamp belongs to.
 * Overnight shift (end <= start, e.g. 07:00-03:00):
 *   time >= start      -> same date (shift started this morning)
 *   time <  end        -> previous date (after midnight, same shift)
 *   end <= time < start-> same date (gap = upcoming shift)
 * Same-day shift (start < end, e.g. 09:00-17:00): always same date
 * (gap before start = upcoming shift that morning; after end the
 * closed shift of that date keeps its late entries).
 */
export function shiftDateFor(
  ts: Date,
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): string {
  const { date, minutes } = karachiParts(ts);
  const start = minutesOf(settings.shift_start_time);
  const end = minutesOf(settings.shift_end_time);
  if (end <= start && minutes < end) return addDaysIso(date, -1);
  return date;
}

export function currentShiftDate(
  now: Date = new Date(),
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): string {
  return shiftDateFor(now, settings);
}

/** Instant of a Karachi wall-clock date+time (Karachi is UTC+5, no DST). */
export function karachiInstant(dateIso: string, hhmm: string): Date {
  return new Date(`${dateIso}T${hhmm}:00+05:00`);
}

/**
 * [start, end) instants of the shift itself for a shift date:
 * start = shift date at shift start; end = shift end on the next
 * morning for an overnight shift, same date for a same-day shift.
 */
export function shiftRange(
  shiftDate: string,
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): { start: Date; end: Date } {
  const overnight =
    minutesOf(settings.shift_end_time) <= minutesOf(settings.shift_start_time);
  return {
    start: karachiInstant(shiftDate, settings.shift_start_time),
    end: karachiInstant(
      overnight ? addDaysIso(shiftDate, 1) : shiftDate,
      settings.shift_end_time,
    ),
  };
}

/**
 * [start, end) instants of the full attribution bucket for a shift
 * date (includes the pre-start gap): from the previous shift's end
 * to this shift's end. Contiguous across days, no overlap/gap.
 */
export function shiftBucketRange(
  shiftDate: string,
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): { start: Date; end: Date } {
  const overnight =
    minutesOf(settings.shift_end_time) <= minutesOf(settings.shift_start_time);
  if (!overnight) {
    return {
      start: karachiInstant(shiftDate, "00:00"),
      end: karachiInstant(addDaysIso(shiftDate, 1), "00:00"),
    };
  }
  return {
    start: karachiInstant(shiftDate, settings.shift_end_time),
    end: karachiInstant(addDaysIso(shiftDate, 1), settings.shift_end_time),
  };
}

export type ShiftPreset = "today" | "yesterday" | "thisWeek" | "thisMonth";

/** Preset boundaries in shift dates (week = Monday..current shift). */
export function shiftPresetRange(
  preset: ShiftPreset,
  now: Date = new Date(),
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): { from: string; to: string } {
  const today = currentShiftDate(now, settings);
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = addDaysIso(today, -1);
      return { from: y, to: y };
    }
    case "thisWeek": {
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0=Sun
      const mondayOffset = dow === 0 ? -6 : 1 - dow;
      return { from: addDaysIso(today, mondayOffset), to: today };
    }
    case "thisMonth":
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

/**
 * SQL expression: shift date of a timestamptz column, mirroring
 * shiftDateFor exactly. Times are regex-validated settings, safe
 * to inline as literals.
 */
export function shiftDateSql(
  column: string,
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): string {
  const local = `(${column} AT TIME ZONE 'Asia/Karachi')`;
  const overnight =
    minutesOf(settings.shift_end_time) <= minutesOf(settings.shift_start_time);
  if (!overnight) return `${local}::date`;
  return `(CASE WHEN ${local}::time < '${settings.shift_end_time}'::time THEN ${local}::date - 1 ELSE ${local}::date END)`;
}

/**
 * SQL expression for rows that carry BOTH an explicit business_date
 * and a created_at (cash movements): a row auto-stamped with its
 * Karachi calendar date follows its timestamp's shift; a row whose
 * business_date was explicitly chosen different from its creation
 * date (backdated entry) keeps that chosen date.
 */
export function businessShiftDateSql(
  businessDateColumn: string,
  createdAtColumn: string,
  settings: ShiftSettings = DEFAULT_SHIFT_SETTINGS,
): string {
  const local = `(${createdAtColumn} AT TIME ZONE 'Asia/Karachi')`;
  return `(CASE WHEN ${businessDateColumn} = ${local}::date THEN ${shiftDateSql(createdAtColumn, settings)} ELSE ${businessDateColumn} END)`;
}
