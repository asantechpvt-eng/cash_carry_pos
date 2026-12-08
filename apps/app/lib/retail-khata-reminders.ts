// Udhaar (khata) reminders — pure due-date math (owner Dec 8, 2026).
// No DB, no server imports, so lib/retail-khata-reminders.test.ts
// can cover this file directly with node --test.
//
// The customer khata never had a due date: the ledger only ages
// balances FIFO (0–30 / 31–60 / 60+ days in lib/retail-credit.ts).
// The due-date rule this module pins down:
//   due date = OLDEST unpaid FIFO lot's date + khata_due_days
// (tenant setting, default 30). A payment settles the oldest lots
// first, so the oldest surviving lot is the amount that has been
// waiting longest — exactly the balance the reminder chases.
// Lots are walked exactly like computeAging does (oldest first,
// positive entries open lots, negative entries settle oldest
// first), so the due date can never disagree with the ledger's
// own outstanding figure.
//
// Dates are YYYY-MM-DD in the tenant calendar (Asia/Karachi):
// the server passes `today` from todayPktDate and each lot's date
// is the PKT date of its created_at, the same rule the ledger's
// PKT-date reads use.
import { todayPktDate } from "./retail-credit.ts";

export type ReminderStatus = "overdue" | "due_today" | "due_soon" | "upcoming";

/** Default due window when the tenant never set one. */
export const DEFAULT_KHATA_DUE_DAYS = 30;
/** "Due soon" means the due date falls within this many days. */
export const DUE_SOON_WINDOW_DAYS = 7;

export interface ReminderLedgerEntry {
  kind: string;
  amount_paisa: number;
  created_at: string | Date;
}

/** A customer as the reminders list needs them. */
export interface ReminderCustomer {
  id: string;
  name: string;
  phone: string;
  /** Outstanding in paisa (> 0 — settled customers never appear). */
  outstanding_paisa: number;
  /** PKT date of the oldest unpaid FIFO lot, or null when the
   *  customer owes nothing (never listed). */
  oldest_unpaid_at: string | null;
  /** ISO timestamp of the newest reminder sent, or null. */
  last_reminded_at: string | null;
}

export interface KhataReminderRow {
  customer_id: string;
  name: string;
  phone: string;
  outstanding_paisa: number;
  /** YYYY-MM-DD the oldest unpaid balance falls due. */
  due_date: string;
  /** Days until due; negative = overdue by that many days. */
  days_until_due: number;
  overdue: boolean;
  status: ReminderStatus;
  /** ISO timestamp of the newest reminder sent, or null. */
  last_reminded_at: string | null;
}

/** Calendar-day addition on YYYY-MM-DD strings (UTC math, so no
 *  DST or timezone drift). */
export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromDate: string, toDate: string): number {
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * The PKT date of the oldest still-unpaid FIFO lot, or null when
 * nothing is unpaid. Mirrors computeAging's walk (lib/retail-credit):
 * entries oldest-first, positive entries open lots, negative
 * entries settle the oldest lots first. Only the date is returned
 * — the outstanding itself always comes from computeAging.
 */
export function oldestUnpaidLotDate(
  entries: readonly ReminderLedgerEntry[],
): string | null {
  const sorted = [...entries].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  const lots: { at: number; remaining: number }[] = [];
  for (const entry of sorted) {
    const amount = Number(entry.amount_paisa);
    if (amount > 0) {
      lots.push({ at: new Date(entry.created_at).getTime(), remaining: amount });
    } else if (amount < 0) {
      let credit = -amount;
      for (const lot of lots) {
        if (credit <= 0) break;
        const take = Math.min(lot.remaining, credit);
        lot.remaining -= take;
        credit -= take;
      }
    }
  }
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    return todayPktDate(new Date(lot.at));
  }
  return null;
}

/** Status from days-until-due: overdue / due today / due soon
 *  (within the window) / upcoming. */
export function reminderStatusFor(daysUntilDue: number): ReminderStatus {
  if (daysUntilDue < 0) return "overdue";
  if (daysUntilDue === 0) return "due_today";
  if (daysUntilDue <= DUE_SOON_WINDOW_DAYS) return "due_soon";
  return "upcoming";
}

/**
 * The reminders list. `today` is YYYY-MM-DD (tenant calendar).
 * Only customers with an outstanding balance and a known oldest
 * unpaid lot appear; rows sort overdue-first (most overdue first),
 * then due today, due soon, upcoming, biggest balance first inside
 * each group — the customers who need chasing are always on top.
 */
export function buildKhataReminderRows(args: {
  customers: readonly ReminderCustomer[];
  today: string;
  dueDays: number;
}): KhataReminderRow[] {
  const rows: KhataReminderRow[] = [];
  for (const c of args.customers) {
    if (c.outstanding_paisa <= 0 || !c.oldest_unpaid_at) continue;
    const dueDate = addDays(c.oldest_unpaid_at, args.dueDays);
    const daysUntilDue = daysBetween(args.today, dueDate);
    rows.push({
      customer_id: c.id,
      name: c.name,
      phone: c.phone,
      outstanding_paisa: c.outstanding_paisa,
      due_date: dueDate,
      days_until_due: daysUntilDue,
      overdue: daysUntilDue < 0,
      status: reminderStatusFor(daysUntilDue),
      last_reminded_at: c.last_reminded_at,
    });
  }
  const rank: Record<ReminderStatus, number> = {
    overdue: 0,
    due_today: 1,
    due_soon: 2,
    upcoming: 3,
  };
  rows.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      a.days_until_due - b.days_until_due ||
      b.outstanding_paisa - a.outstanding_paisa ||
      a.name.localeCompare(b.name),
  );
  return rows;
}

/** The list's own filters: status + a name/phone search. */
export function filterReminderRows(
  rows: readonly KhataReminderRow[],
  status: ReminderStatus | "all",
  query: string,
): KhataReminderRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (status !== "all" && r.status !== status) return false;
    if (!q) return true;
    const digits = q.replace(/\D/g, "");
    if (r.name.toLowerCase().includes(q)) return true;
    if (digits.length >= 4 && r.phone.replace(/\D/g, "").includes(digits)) return true;
    return false;
  });
}

/**
 * A due-days value from a PATCH body: an integer 1–365 (days).
 * Returns the number, or null when missing/malformed/out of range
 * (the route then 400s — a due window must be a real number of
 * days, never 0 or negative).
 */
export function parseDueDays(body: Record<string, unknown>): number | null {
  const raw = body.dueDays ?? body.due_days;
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < 1 || raw > 365) return null;
  return raw;
}
