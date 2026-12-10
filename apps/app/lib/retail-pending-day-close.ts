// Pending Shift Closes (owner Dec 10 ~14:00: "Kl to day close kia
// ni mn iska but hmay lasy pta chly ga kitny din ka record jma ho
// gya yaha or day kitny settle krny waly hn kr he day ka kya hisab
// tha …is m confusion hai").
//
// A day is PENDING when it is before today, it had money activity
// (sale / expense / receiving / payment), and no counted day-close
// row exists for it in the branch scope. Days with no activity
// (shop closed) are never pending, and today is never pending —
// today is still running, its close is the normal Shift Close flow.
//
// Pending days settle OLDEST FIRST, one by one: only the oldest
// pending day's Settle button is live, so the drawer hisaab is
// closed in date order and the float chain stays sane.

export interface PendingDayFigures {
  /** YYYY-MM-DD (Asia/Karachi business date). */
  date: string;
  bills: number;
  total_sale_paisa: number;
  cash_sale_paisa: number;
  expenses_paisa: number;
  float_paisa: number;
  /** Drawer formula: float + cash sale + received + receiving
   *  − owner cash out − cash expenses − cash supplier payments
   *  − safe drops − bank deposits. */
  cash_expected_paisa: number;
}

export interface PendingDay extends PendingDayFigures {
  /** Only the oldest pending day can be settled now. */
  settleable: boolean;
}

/** How far back pending days are looked for. */
export const PENDING_DAY_CLOSE_LOOKBACK_DAYS = 31;

/** YYYY-MM-DD minus n days (UTC-noon anchored, DST-proof). */
export function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * The pending list: activity days before today with no counted
 * close, oldest first. `activity` carries one row per day that
 * had money activity (figures already aggregated by the caller
 * with the same cores the Shift Close screens use); `closedDates`
 * is every date that already has a counted close in scope.
 */
export function pendingDayCloses(input: {
  today: string;
  activity: PendingDayFigures[];
  closedDates: Iterable<string>;
}): PendingDay[] {
  const closed = new Set(input.closedDates);
  const seen = new Set<string>();
  const pending = input.activity
    .filter((d) => d.date < input.today && !closed.has(d.date))
    .filter((d) => {
      if (seen.has(d.date)) return false;
      seen.add(d.date);
      return true;
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return pending.map((d, i) => ({ ...d, settleable: i === 0 }));
}
