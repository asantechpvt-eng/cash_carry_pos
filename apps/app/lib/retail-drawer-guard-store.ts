// Drawer guards for retro money edits (mix3 slice A, Dec 18,
// 2026). Deleting / voiding / editing a cash entry after its
// counter session was counted rewrote that closed day's drawer
// hisaab: the stored variance stayed, but Counter History /
// My Today recomputed a different expected figure — farq on a
// day already settled. The correction must wait until the
// session is re-opened (owner/supervisor, Shift Close), then it
// lands in the still-open hisaab exactly. Entries whose session
// was never counted (pending day) stay correctable.
import type { PoolClient } from "pg";
import {
  cashCountOriginForRuntime,
  fetchCounterDrawerExpected,
} from "@/lib/retail-cash-counts-store";

/**
 * (Owner Dec 23, 2026) A cash-out may never exceed the cash
 * actually in that counter's drawer. Counter 2's My Today
 * showed Cash In Rs 4,135 with Rs 35,000 of cash salary
 * expenses on top, so "Cash you should have" read
 * −Rs 31,365 — the drawer never held that money. Every
 * cash-out entry point (expense, supplier payment, Head
 * Office / owner cash out, cash refund) checks the SAME
 * expected-drawer figure My Today / Shift Close show
 * (fetchCounterDrawerExpected) before it records, so the
 * block and the screens can never disagree. Non-cash
 * methods never touch the drawer and are never blocked
 * here. `alreadyCountedPaisa` is for edits: the old amount
 * is already subtracted inside the expected figure, so it
 * is added back before comparing the new amount.
 * Returns the plain-English refusal, or null when it fits.
 */
/** Pure decision behind drawerCashOutError (pinned by tests). */
export function drawerCashOutDecision(args: {
  amountPaisa: number;
  expectedPaisa: number;
  alreadyCountedPaisa?: number;
}): string | null {
  const available = args.expectedPaisa + (args.alreadyCountedPaisa ?? 0);
  if (args.amountPaisa <= 0 || args.amountPaisa <= available) return null;
  return `Your drawer does not have this much cash. Cash in drawer: Rs ${(Math.max(available, 0) / 100).toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}.`;
}

export async function drawerCashOutError(
  client: PoolClient,
  args: {
    businessDate: string;
    counterNo: number | null;
    branchId: string | null;
    amountPaisa: number;
    alreadyCountedPaisa?: number;
  },
): Promise<string | null> {
  if (!args.counterNo || args.amountPaisa <= 0) return null;
  const drawer = await fetchCounterDrawerExpected(
    client,
    args.businessDate,
    args.counterNo,
    args.branchId,
  );
  return drawerCashOutDecision({
    amountPaisa: args.amountPaisa,
    expectedPaisa: drawer.expected_paisa,
    alreadyCountedPaisa: args.alreadyCountedPaisa,
  });
}

/**
 * Error message when the (date, counter, branch) drawer bucket
 * is already counted/closed, else null. A null counter means
 * the entry carries no till stamp: any counted session that
 * day in the branch closes it (the entry could belong to any
 * of them — never guess). A null branch matches the legacy
 * NULL-branch counted row as well as any branch row that day
 * for the counter.
 */
export async function closedDrawerBucketError(
  client: PoolClient,
  args: {
    businessDate: string;
    counterNo: number | null;
    branchId: string | null;
  },
): Promise<string | null> {
  const res = await client.query(
    `SELECT counter_no FROM retail_cash_counts
      WHERE business_date = $1::date
        AND counted_cash_paisa IS NOT NULL
        AND ($2::int IS NULL OR counter_no = $2)
        AND (branch_id IS NOT DISTINCT FROM $3 OR branch_id IS NULL)
        AND origin = $4
      ORDER BY counter_no LIMIT 1`,
    // Origin scope (owner Dec 24, migration 261): only THIS
    // runtime's closed bucket blocks its money entries — the
    // offline session being closed never blocks live entries
    // and vice versa.
    [args.businessDate, args.counterNo, args.branchId, cashCountOriginForRuntime()],
  );
  if (!res.rowCount) return null;
  const counterNo = Number(res.rows[0].counter_no);
  return `Counter ${counterNo} session for ${args.businessDate} is already closed. Re-open the session from Shift Close first, then make this change so the drawer figures stay exact.`;
}

/**
 * Branch lock for money entries (owner Dec 8 rule): staff are
 * bound to their own branch (no branch on the user row =
 * Branch 1, the main branch); only the owner may touch another
 * branch's money. Returns an error message or null.
 */
export async function crossBranchMoneyError(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    role: string | null;
    entryBranchId: string | null;
  },
): Promise<string | null> {
  if ((args.role ?? "").toLowerCase() === "owner") return null;
  if (!args.entryBranchId) return null;
  const res = await client.query<{
    user_branch_id: string | null;
    main_branch_id: string | null;
  }>(
    `SELECT (SELECT branch_id FROM users
              WHERE id = $1 AND tenant_id = $2) AS user_branch_id,
            (SELECT id FROM branches WHERE tenant_id = $2
              ORDER BY created_at, name LIMIT 1) AS main_branch_id`,
    [args.userId, args.tenantId],
  );
  const bound =
    res.rows[0]?.user_branch_id ?? res.rows[0]?.main_branch_id ?? null;
  if (!bound || bound === args.entryBranchId) return null;
  return "This entry belongs to another branch. Only the owner can change another branch's money.";
}
