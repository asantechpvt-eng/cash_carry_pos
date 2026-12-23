// Retail Month Closing — DB access (owner order Nov 29, 2026).
//
// A closed month is frozen: the sale, GRN, expense and sale-return
// create paths call assertRetailMonthOpen() with the record's date
// and refuse with "Month is closed" when the month is closed.
// Closing freezes a summary snapshot into retail_closed_months
// (183); reopening keeps the row as history (reopened_at stamped).
// Owner + PIN is enforced at the API layer; every close/reopen is
// audit-logged here.
//
// This is deliberately separate from the restaurant accounting
// periods (accounting_periods / lib/accounting.ts): retail months
// are tenant-wide (no branch scope) and guard the retail create
// paths only. Expenses keep BOTH guards (the accounting one they
// already had, plus this one).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "./api.ts";
import {
  monthBounds,
  monthOf,
  type MonthSummary,
} from "./retail-month-close.ts";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface ClosedMonthRow {
  id: string;
  month: string;
  summary: MonthSummary;
  closed_by: string | null;
  closed_at: string;
  reopened_by: string | null;
  reopened_at: string | null;
}

const CLOSED_MONTH_COLS = `id, month, summary, closed_by, closed_at, reopened_by, reopened_at`;

/**
 * The enforcement guard. Returns a plain refusal message when the
 * month of `dateStr` (YYYY-MM-DD) is closed for this tenant, else
 * null. Callers wrap it in their own outcome shape.
 */
export async function assertRetailMonthOpen(
  client: PoolClient,
  dateStr: string,
): Promise<string | null> {
  // Direct store callers may omit the date (the route parser
  // always supplies one) — no date, no month to close-check.
  if (typeof dateStr !== "string" || dateStr.length < 7) return null;
  const month = monthOf(dateStr);
  const res = await client.query(
    `SELECT id FROM retail_closed_months
      WHERE month = $1 AND reopened_at IS NULL
      LIMIT 1`,
    [month],
  );
  if (res.rowCount && res.rowCount > 0) {
    return `Month is closed (${month}) — records cannot be created in a closed month. Reopen the month in Settings → Month Closing first.`;
  }
  return null;
}

export async function computeMonthSummary(
  client: PoolClient,
  month: string,
): Promise<MonthSummary> {
  const { from, to } = monthBounds(month);

  const sales = await client.query(
    `SELECT count(*)::bigint AS n, COALESCE(sum(total_paisa), 0)::bigint AS total
       FROM retail_sales
      WHERE status = 'completed' AND sale_date >= $1::date AND sale_date <= $2::date`,
    [from, to],
  );
  const cogs = await client.query(
    `SELECT COALESCE(sum(rsb.qty * COALESCE(rsb.unit_cost_paisa, sb.cost_paisa, 0)), 0) AS cost
       FROM retail_sale_batches rsb
       JOIN retail_sale_items rsi ON rsi.id = rsb.sale_item_id
       JOIN retail_sales rs ON rs.id = rsi.sale_id
       LEFT JOIN stock_batches sb ON sb.id = rsb.batch_id
      WHERE rs.status = 'completed' AND rs.sale_date >= $1::date AND rs.sale_date <= $2::date`,
    [from, to],
  );
  const expenses = await client.query(
    `SELECT COALESCE(sum(amount_paisa), 0)::bigint AS total
       FROM expenses
      WHERE status = 'active' AND expense_date >= $1::date AND expense_date <= $2::date`,
    [from, to],
  );
  // (207) Other income = other income in the month, Cash Extra
  // hits included — the same basis A-01 adds to net income, so
  // Month Close and A-01 agree. Cash Shortage hits are already
  // inside expenses_paisa above (they are expense rows).
  const otherIncome = await client.query(
    `SELECT COALESCE(sum(amount_paisa), 0)::bigint AS total
       FROM retail_manual_profits
      WHERE profit_date >= $1::date AND profit_date <= $2::date`,
    [from, to],
  );
  // (207) Variance over the LATEST counted row per counter/day/
  // branch only: a re-save inserts a new count row, and summing
  // every row double-counted the same drawer (and disagreed with
  // the single hit entry the books hold).
  const cash = await client.query(
    `SELECT count(*)::bigint AS n, COALESCE(sum(variance_paisa), 0)::bigint AS variance
       FROM (
         SELECT DISTINCT ON (counter_no, business_date, branch_id, origin)
                variance_paisa
           FROM retail_cash_counts
          WHERE business_date >= $1::date AND business_date <= $2::date
            AND counted_cash_paisa IS NOT NULL
          ORDER BY counter_no, business_date, branch_id, origin, created_at DESC
       ) latest`,
    [from, to],
  );
  const receivables = await client.query(
    `SELECT COALESCE(sum(amount_paisa), 0)::bigint AS total
       FROM credit_transactions
      WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date <= $1::date`,
    [to],
  );
  const grnPayable = await client.query(
    `SELECT COALESCE(sum(total_cost_paisa), 0)::bigint AS total
       FROM retail_grns
      WHERE status = 'posted'
        AND (posted_at AT TIME ZONE 'Asia/Karachi')::date <= $1::date`,
    [to],
  );
  const supplierLedger = await client.query(
    `SELECT COALESCE(sum(amount_paisa), 0)::bigint AS total
       FROM supplier_transactions
      WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date <= $1::date`,
    [to],
  );
  const purchaseReturns = await client.query(
    `SELECT COALESCE(sum(total_claim_paisa), 0)::bigint AS total
       FROM retail_purchase_returns
      WHERE status = 'sent'
        AND (sent_at AT TIME ZONE 'Asia/Karachi')::date <= $1::date`,
    [to],
  );

  const salesTotal = num(sales.rows[0].total);
  return {
    month,
    sales_count: num(sales.rows[0].n),
    sales_total_paisa: salesTotal,
    profit_paisa: salesTotal - Math.round(num(cogs.rows[0].cost)),
    expenses_paisa: num(expenses.rows[0].total),
    other_income_paisa: num(otherIncome.rows[0].total),
    cash_counts: num(cash.rows[0].n),
    cash_variance_paisa: num(cash.rows[0].variance),
    receivables_paisa: num(receivables.rows[0].total),
    payables_paisa:
      num(grnPayable.rows[0].total) +
      num(supplierLedger.rows[0].total) -
      num(purchaseReturns.rows[0].total),
  };
}

export type CloseMonthOutcome =
  | { closed: ClosedMonthRow }
  | { error: string; status: number };

export async function closeRetailMonth(
  client: PoolClient,
  session: SessionClaims,
  month: string,
): Promise<CloseMonthOutcome> {
  const existing = await client.query(
    `SELECT id FROM retail_closed_months
      WHERE month = $1 AND reopened_at IS NULL
      LIMIT 1`,
    [month],
  );
  if (existing.rowCount && existing.rowCount > 0) {
    return { error: `Month ${month} is already closed`, status: 409 };
  }
  const summary = await computeMonthSummary(client, month);
  const res = await client.query(
    `INSERT INTO retail_closed_months (tenant_id, month, summary, closed_by)
     VALUES ($1, $2, $3, $4)
     RETURNING ${CLOSED_MONTH_COLS}`,
    [session.tenantId, month, JSON.stringify(summary), session.userId],
  );
  await audit(client, session, "retail.month.close", "retail_closed_month", res.rows[0].id, {
    month,
    sales_total_paisa: summary.sales_total_paisa,
    profit_paisa: summary.profit_paisa,
    expenses_paisa: summary.expenses_paisa,
  });
  return { closed: res.rows[0] as ClosedMonthRow };
}

export async function reopenRetailMonth(
  client: PoolClient,
  session: SessionClaims,
  month: string,
): Promise<CloseMonthOutcome> {
  const res = await client.query(
    `UPDATE retail_closed_months
        SET reopened_by = $1, reopened_at = now()
      WHERE month = $2 AND reopened_at IS NULL
      RETURNING ${CLOSED_MONTH_COLS}`,
    [session.userId, month],
  );
  if (!res.rowCount) {
    return { error: `Month ${month} is not closed`, status: 404 };
  }
  await audit(client, session, "retail.month.reopen", "retail_closed_month", res.rows[0].id, {
    month,
  });
  return { closed: res.rows[0] as ClosedMonthRow };
}

export async function listClosedMonths(
  client: PoolClient,
): Promise<ClosedMonthRow[]> {
  const res = await client.query(
    `SELECT ${CLOSED_MONTH_COLS} FROM retail_closed_months
      ORDER BY month DESC, closed_at DESC`,
  );
  return res.rows as ClosedMonthRow[];
}
