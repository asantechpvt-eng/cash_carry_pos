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
      ORDER BY counter_no LIMIT 1`,
    [args.businessDate, args.counterNo, args.branchId],
  );
  if (!res.rowCount) return null;
  const counterNo = Number(res.rows[0].counter_no);
  return `Counter ${counterNo} session for ${args.businessDate} is already closed. Re-open the session from Shift Close first, then make this change so the drawer hisaab stays exact.`;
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
