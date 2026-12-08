// Retail near-expiry alert text — the PURE half of the expiry
// alert (owner order Dec 8, 2026): one daily bell summary + the
// toast that rides it. No DB, no DOM, no imports — the sweep
// (lib/notification-sweeps.ts) feeds it batch rows and this builds
// the exact title/body the owner sees.
//
// Title names the counts; the body names the nearest items with
// expiry date, days left and stock on hand, so the toast alone
// tells the owner what to act on. At most 3 items are named;
// the rest fold into "and N more".

export interface ExpiringBatchLine {
  product_name: string;
  /** ISO date (YYYY-MM-DD). */
  expiry_date: string;
  qty_on_hand: number;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function parseDay(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ms) ? null : ms;
}

export function daysUntilExpiry(expiryDate: string, today: string): number | null {
  const exp = parseDay(expiryDate);
  const now = parseDay(today);
  if (exp === null || now === null) return null;
  return Math.round((exp - now) / 86_400_000);
}

function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
}

export function buildRetailExpiryAlert(input: {
  /** Batches expiring within the warning window, nearest first. */
  expiring: ExpiringBatchLine[];
  /** Batches already past expiry with stock on hand. */
  expiredCount: number;
  /** ISO date (YYYY-MM-DD) the window is measured from. */
  today: string;
}): { title: string; body: string; totalCount: number } {
  const { expiring, expiredCount, today } = input;
  const totalCount = expiring.length + expiredCount;
  const plural = (n: number, one: string, many: string) =>
    n === 1 ? `1 ${one}` : `${n} ${many}`;

  let title: string;
  if (expiredCount > 0 && expiring.length > 0) {
    title = `${plural(expiredCount, "item expired", "items expired")} · ${plural(expiring.length, "item expiring soon", "items expiring soon")}`;
  } else if (expiredCount > 0) {
    title = plural(expiredCount, "item expired", "items expired");
  } else {
    title = plural(expiring.length, "item expiring soon", "items expiring soon");
  }

  const named = expiring.slice(0, 3).map((b) => {
    const days = daysUntilExpiry(b.expiry_date, today);
    const when =
      days === null
        ? `expires ${shortDate(b.expiry_date)}`
        : days === 0
          ? "expires today"
          : days === 1
            ? "expires tomorrow"
            : `expires ${shortDate(b.expiry_date)} (${days} days left)`;
    return `${b.product_name} — ${when}, ${b.qty_on_hand} unit${b.qty_on_hand === 1 ? "" : "s"}`;
  });
  if (expiring.length > 3) {
    named.push(`and ${expiring.length - 3} more`);
  }
  let body = named.join(" · ");
  if (expiredCount > 0 && expiring.length === 0) {
    body = "Expired batches are still on hand — open Stock to clear them or mark them down.";
  } else if (expiredCount > 0) {
    body += ` · ${plural(expiredCount, "item already expired", "items already expired")} — clear them from Stock.`;
  }
  return { title, body, totalCount };
}
