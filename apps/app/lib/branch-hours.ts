// Branch opening hours (166, Phase 3 People/Shop) — the shape of
// branches.opening_hours (jsonb, 003) and its plain-word helpers.
//
// The column existed for years but had no UI and no validation: any
// JSON object was accepted by the PUT route. This module is the one
// place that knows the shape, shared by the server route (which
// rejects bad shapes with a plain 400) and the two editors
// (Branches page + Retail Settings store-hours card).
//
// Shape: { mon: ["09:00", "23:00"], tue: [...], ..., sun: null } —
// a day is either open with [open, close] in 24-hour HH:MM, or
// null (closed). A missing day means closed. No overnight shifts:
// close must be after open on the same day — the shop closes
// before midnight, and a shift that crosses midnight is a roster
// question, not an opening-hours one.

export type WeekdayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export const WEEKDAYS: readonly { key: WeekdayKey; label: string; short: string }[] = [
  { key: "mon", label: "Monday", short: "Mon" },
  { key: "tue", label: "Tuesday", short: "Tue" },
  { key: "wed", label: "Wednesday", short: "Wed" },
  { key: "thu", label: "Thursday", short: "Thu" },
  { key: "fri", label: "Friday", short: "Fri" },
  { key: "sat", label: "Saturday", short: "Sat" },
  { key: "sun", label: "Sunday", short: "Sun" },
];

/** One day: [open, close] in HH:MM, or null when the shop is closed. */
export type DayHours = [string, string] | null;

/** A full week of opening hours; missing days are closed. */
export type WeekdayHours = Partial<Record<WeekdayKey, DayHours>>;

const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function isValidTime(value: unknown): value is string {
  return typeof value === "string" && TIME_RE.test(value);
}

/** All seven days closed — the starting point for a new editor. */
export function emptyOpeningHours(): WeekdayHours {
  return { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null };
}

/**
 * Validate an unknown opening-hours value (request body or a stored
 * jsonb blob). Returns the normalised week — every day present,
 * closed days null — or a plain-word error. Unknown day keys and
 * non-object values are rejected, never silently dropped.
 */
export function validateOpeningHours(
  value: unknown,
): { ok: true; hours: WeekdayHours } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, hours: emptyOpeningHours() };
  if (typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Opening hours must be a list of days with opening and closing times." };
  }
  const record = value as Record<string, unknown>;
  const hours: WeekdayHours = {};
  for (const key of Object.keys(record)) {
    if (!WEEKDAYS.some((d) => d.key === key)) {
      return { ok: false, error: `"${key}" is not a weekday — use mon, tue, wed, thu, fri, sat or sun.` };
    }
  }
  for (const { key, label } of WEEKDAYS) {
    const day = record[key];
    if (day === undefined || day === null) {
      hours[key] = null;
      continue;
    }
    if (!Array.isArray(day) || day.length !== 2) {
      return { ok: false, error: `${label} needs an opening time and a closing time, or be marked closed.` };
    }
    const [open, close] = day;
    if (!isValidTime(open) || !isValidTime(close)) {
      return { ok: false, error: `${label} times must be 24-hour times like 09:00.` };
    }
    if (close <= open) {
      return { ok: false, error: `${label} closing time must be after opening time.` };
    }
    hours[key] = [open, close];
  }
  return { ok: true, hours };
}

/** "09:00" → "9:00 AM" — plain words for the summary line. */
export function formatTime12h(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  const suffix = h < 12 ? "AM" : "PM";
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

function rangeText(day: DayHours): string {
  if (!day) return "closed";
  return `${formatTime12h(day[0])}–${formatTime12h(day[1])}`;
}

/**
 * One-line summary for a list row: "Every day 9:00 AM–11:00 PM",
 * "Mon–Fri 9:00 AM–11:00 PM, Sat 10:00 AM–10:00 PM, Sun closed",
 * or "No hours set" when every day is closed / nothing is stored.
 */
export function summarizeOpeningHours(hours: WeekdayHours | null | undefined): string {
  if (!hours) return "No hours set";
  const days = WEEKDAYS.map((d) => ({ ...d, hours: hours[d.key] ?? null }));
  if (days.every((d) => d.hours === null)) return "No hours set";
  const first = days.find((d) => d.hours !== null)?.hours;
  if (first && days.every((d) => d.hours === null || (d.hours[0] === first[0] && d.hours[1] === first[1]))) {
    const closed = days.filter((d) => d.hours === null);
    const openLabel = `${formatTime12h(first[0])}–${formatTime12h(first[1])}`;
    if (closed.length === 0) return `Every day ${openLabel}`;
    if (closed.length === 1) return `Every day except ${closed[0].label} ${openLabel}`;
    return `Open days ${openLabel}`;
  }
  // Group consecutive days that share the same hours.
  const groups: { label: string; hours: DayHours }[] = [];
  for (const d of days) {
    const last = groups[groups.length - 1];
    const same =
      last &&
      ((last.hours === null && d.hours === null) ||
        (last.hours !== null &&
          d.hours !== null &&
          last.hours[0] === d.hours[0] &&
          last.hours[1] === d.hours[1]));
    if (same) {
      last.label = `${last.label.split("–")[0]}–${d.short}`;
    } else {
      groups.push({ label: d.short, hours: d.hours });
    }
  }
  return groups.map((g) => `${g.label} ${rangeText(g.hours)}`).join(", ");
}

/**
 * Is the shop open at this moment? Uses the device's local time
 * (the owner's device is in Pakistan time). A day with no hours is
 * closed; the closing minute itself counts as closed.
 */
export function isOpenNow(hours: WeekdayHours | null | undefined, now = new Date()): boolean {
  if (!hours) return false;
  // getDay(): 0 = Sunday … 6 = Saturday; WEEKDAYS starts Monday.
  const key = WEEKDAYS[(now.getDay() + 6) % 7].key;
  const day = hours[key] ?? null;
  if (!day) return false;
  const at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return at >= day[0] && at < day[1];
}
