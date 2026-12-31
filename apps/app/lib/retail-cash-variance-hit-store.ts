// Cash short/extra hits the books — DB sync (207, owner order
// Dec 8, 2026 ~18:01 PKT: "Ye record hona chahye yrr hit krna
// chahye"). Called from submitCashCount (the one chokepoint both
// Shift Close save routes share) inside the caller's transaction,
// after the count row is written.
//
// The rule (lib/retail-cash-variance-hit.ts): the LATEST count for
// a counter/day/branch decides what the books hold — one linked
// "Cash Shortage" expense when short, one linked "Cash Extra"
// manual-profit income when extra, nothing when balanced. A
// re-save creates a new count row (submitCashCount inserts when a
// counted row already exists), so the sync looks up the existing
// hit across ALL count rows for the same counter/day/branch and
// updates/relinks that one entry — never a second hit. An edit
// that flips short<->extra flips the head; balanced removes the
// entry (expense voided + journal reversed, income row deleted +
// journal reversed). A re-save that changes nothing writes nothing
// except the relink to the newest count row.
//
// Closed books stay closed: creating/changing a hit dated inside
// a closed retail month or accounting period is refused with a
// plain 409 (CashVarianceHitError) and the whole close rolls back
// — a short amount must never silently fail to hit.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  ensureChartOfAccounts,
  insertJournalEntry,
  isFailure,
  reverseJournalEntry,
} from "@/lib/accounting";
import {
  journalExpense,
  updateExpense,
  voidExpense,
  type ExpenseRow,
} from "@/lib/expenses";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import {
  CASH_SHORTAGE_CATEGORY,
  cashExtraNote,
  cashExtraSource,
  cashShortageNote,
  planCashVarianceHit,
} from "@/lib/retail-cash-variance-hit";

export class CashVarianceHitError extends Error {
  status: number;
  payload: Record<string, unknown>;
  constructor(status: number, payload: Record<string, unknown>) {
    super(String(payload.error ?? "Cash variance could not be recorded"));
    this.status = status;
    this.payload = payload;
  }
}

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface CashCountForHit {
  id: string;
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  variance_paisa: number | null;
  counted_by: string | null;
}

interface ExistingExpense extends ExpenseRow {
  source_cash_count_id: string;
}
interface ExistingExtra {
  id: string;
  branch_id: string | null;
  profit_date: string;
  amount_paisa: number;
  journal_entry_id: string | null;
  source_cash_count_id: string;
}

async function findExisting(
  client: PoolClient,
  count: CashCountForHit,
): Promise<{ expense: ExistingExpense | null; extra: ExistingExtra | null }> {
  const key = [count.business_date, count.counter_no, count.branch_id];
  const exp = await client.query(
    `SELECT e.id, e.branch_id, e.category_id, e.account_id, e.amount_paisa,
            e.expense_date::text AS expense_date, e.note, e.status,
            e.paid_from, e.journal_entry_id, e.source_cash_count_id
       FROM expenses e
       JOIN retail_cash_counts c ON c.id = e.source_cash_count_id
      WHERE c.business_date = $1::date AND c.counter_no = $2
        AND c.branch_id IS NOT DISTINCT FROM $3
        AND e.status = 'active'
      ORDER BY e.created_at DESC LIMIT 1`,
    key,
  );
  const extra = await client.query(
    `SELECT m.id, m.branch_id, m.profit_date::text AS profit_date,
            m.amount_paisa, m.journal_entry_id, m.source_cash_count_id
       FROM retail_manual_profits m
       JOIN retail_cash_counts c ON c.id = m.source_cash_count_id
      WHERE c.business_date = $1::date AND c.counter_no = $2
        AND c.branch_id IS NOT DISTINCT FROM $3
      ORDER BY m.created_at DESC LIMIT 1`,
    key,
  );
  const e = exp.rows[0];
  const m = extra.rows[0];
  const found: { expense: ExistingExpense | null; extra: ExistingExtra | null } = {
    expense: e
      ? { ...e, amount_paisa: num(e.amount_paisa) } as ExistingExpense
      : null,
    extra: m
      ? { ...m, amount_paisa: num(m.amount_paisa) } as ExistingExtra
      : null,
  };
  // (Owner Dec 31, 2026 — idempotent close, the jad of the
  // "Record already exists" stuck close) A hit already linked
  // to THIS count row itself is the record of an earlier close
  // of the same shift: it must be FOUND and updated, never
  // re-INSERTed against the unique source index (that insert
  // aborted the whole close and left the shift open). The
  // bucket join above can miss it when the linked row's bucket
  // spelling differs; the direct source lookup cannot.
  const directExp = await client.query(
    `SELECT e.id, e.branch_id, e.category_id, e.account_id, e.amount_paisa,
            e.expense_date::text AS expense_date, e.note, e.status,
            e.paid_from, e.journal_entry_id, e.source_cash_count_id
       FROM expenses e
      WHERE e.source_cash_count_id = $1 AND e.status = 'active'
      ORDER BY e.created_at DESC LIMIT 1`,
    [count.id],
  );
  if (directExp.rows[0]) {
    found.expense = {
      ...directExp.rows[0],
      amount_paisa: num(directExp.rows[0].amount_paisa),
    } as ExistingExpense;
  }
  const directExtra = await client.query(
    `SELECT m.id, m.branch_id, m.profit_date::text AS profit_date,
            m.amount_paisa, m.journal_entry_id, m.source_cash_count_id
       FROM retail_manual_profits m
      WHERE m.source_cash_count_id = $1
      ORDER BY m.created_at DESC LIMIT 1`,
    [count.id],
  );
  if (directExtra.rows[0]) {
    found.extra = {
      ...directExtra.rows[0],
      amount_paisa: num(directExtra.rows[0].amount_paisa),
    } as ExistingExtra;
  }
  return found;
}

/** Branch the hit belongs to: the count's own, else the counter
 *  user's, else the first active branch (expenses.branch_id is
 *  NOT NULL; a legacy unscoped count still has to hit somewhere
 *  real, and the single-branch shop this serves has one answer). */
async function resolveBranchId(
  client: PoolClient,
  count: CashCountForHit,
  userId: string,
): Promise<string> {
  if (count.branch_id) return count.branch_id;
  const user = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [userId],
  );
  if (user.rows[0]?.branch_id) return user.rows[0].branch_id;
  const first = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
  );
  if (!first.rows[0]) {
    throw new CashVarianceHitError(400, {
      error: "No active branch found — the cash difference cannot be recorded.",
    });
  }
  return first.rows[0].id;
}

async function countedByName(
  client: PoolClient,
  userId: string | null,
): Promise<string | null> {
  if (!userId) return null;
  const res = await client.query<{ full_name: string | null }>(
    "SELECT full_name FROM users WHERE id = $1",
    [userId],
  );
  return res.rows[0]?.full_name ?? null;
}

async function assertHitPeriodOpen(
  client: PoolClient,
  branchId: string,
  date: string,
): Promise<void> {
  const retailClosed = await assertRetailMonthOpen(client, date);
  if (retailClosed) {
    throw new CashVarianceHitError(409, {
      error: `${retailClosed} The cash short/extra for this day was not recorded.`,
      code: "MONTH_CLOSED",
    });
  }
  const periodClosed = await assertPeriodOpen(client, branchId, date);
  if (periodClosed) {
    throw new CashVarianceHitError(periodClosed.status, periodClosed.payload);
  }
}

async function removeExpense(
  client: PoolClient,
  session: SessionClaims,
  expense: ExistingExpense,
): Promise<void> {
  const out = await voidExpense(client, session, expense);
  if (isFailure(out)) {
    throw new CashVarianceHitError(out.status, out.payload);
  }
}

async function removeExtra(
  client: PoolClient,
  session: SessionClaims,
  extra: ExistingExtra,
): Promise<void> {
  if (extra.journal_entry_id) {
    const reversal = await reverseJournalEntry(
      client, session, extra.journal_entry_id,
      { requirePassword: false, memo: "Cash Extra corrected — reversal" },
    );
    if (isFailure(reversal)) {
      throw new CashVarianceHitError(reversal.status, reversal.payload);
    }
  }
  await client.query("DELETE FROM retail_manual_profits WHERE id = $1", [extra.id]);
}

async function journalCashExtra(
  client: PoolClient,
  session: SessionClaims,
  args: { id: string; branchId: string; date: string; amountPaisa: number },
): Promise<string> {
  const entry = await insertJournalEntry(client, session, {
    branchId: args.branchId,
    entryDate: args.date,
    source: "manual",
    sourceRef: args.id,
    memo: "Cash Extra",
    lines: [
      { code: ACCOUNT_CODES.cash, debit: args.amountPaisa, credit: 0 },
      { code: ACCOUNT_CODES.otherIncome, debit: 0, credit: args.amountPaisa },
    ],
  });
  if (isFailure(entry)) {
    throw new CashVarianceHitError(entry.status, entry.payload);
  }
  return entry.id as string;
}

/**
 * Make the books match this count's variance. No-op for a
 * float-only count (variance NULL). Throws CashVarianceHitError
 * when the hit cannot be recorded (closed month/period) so the
 * caller's transaction rolls the whole close back loudly.
 */
/** Public entry: idempotent by construction (owner Dec 31,
 *  2026). If a unique-source insert still races an existing
 *  linked record (23505), the whole sync is retried ONCE — the
 *  retry finds that record through the direct source lookup
 *  and updates it in place. A close must never abort on
 *  "Record already exists" again. */
export async function syncCashVarianceHit(
  client: PoolClient,
  session: SessionClaims,
  count: CashCountForHit,
): Promise<void> {
  try {
    await syncCashVarianceHitOnce(client, session, count);
  } catch (e) {
    if ((e as { code?: string } | null)?.code !== "23505") throw e;
    await syncCashVarianceHitOnce(client, session, count);
  }
}

async function syncCashVarianceHitOnce(
  client: PoolClient,
  session: SessionClaims,
  count: CashCountForHit,
): Promise<void> {
  if (count.variance_paisa === null) return;
  const plan = planCashVarianceHit(count.variance_paisa);
  const existing = await findExisting(client, count);

  const desiredExpense = plan.kind === "shortage" ? plan.amount_paisa : null;
  const desiredExtra = plan.kind === "extra" ? plan.amount_paisa : null;
  const expenseMatches =
    desiredExpense !== null &&
    existing.expense !== null &&
    existing.expense.amount_paisa === desiredExpense &&
    String(existing.expense.expense_date).slice(0, 10) === count.business_date;
  const extraMatches =
    desiredExtra !== null &&
    existing.extra !== null &&
    existing.extra.amount_paisa === desiredExtra &&
    String(existing.extra.profit_date).slice(0, 10) === count.business_date;

  // Nothing to change in the books: relink the surviving entry to
  // the newest count row and stop. No closed-period check — no
  // posting is being made.
  if (
    (desiredExpense === null || expenseMatches) &&
    (desiredExtra === null || extraMatches) &&
    (desiredExpense !== null || existing.expense === null) &&
    (desiredExtra !== null || existing.extra === null)
  ) {
    if (existing.expense && existing.expense.source_cash_count_id !== count.id) {
      await client.query(
        "UPDATE expenses SET source_cash_count_id = $2, updated_at = now() WHERE id = $1",
        [existing.expense.id, count.id],
      );
    }
    if (existing.extra && existing.extra.source_cash_count_id !== count.id) {
      await client.query(
        "UPDATE retail_manual_profits SET source_cash_count_id = $2, updated_at = now() WHERE id = $1",
        [existing.extra.id, count.id],
      );
    }
    return;
  }

  const branchId = await resolveBranchId(client, count, session.userId);
  await assertHitPeriodOpen(client, branchId, count.business_date);
  const name = await countedByName(client, count.counted_by ?? session.userId);

  // Remove the opposite head first (flip short<->extra, or balanced).
  if (desiredExpense === null && existing.expense) {
    await removeExpense(client, session, existing.expense);
  }
  if (desiredExtra === null && existing.extra) {
    await removeExtra(client, session, existing.extra);
  }

  if (desiredExpense !== null) {
    await ensureChartOfAccounts(client, session.tenantId);
    const cat = await client.query<{ id: string; account_id: string }>(
      `SELECT id, account_id FROM expense_categories
        WHERE lower(btrim(name)) = lower($1)
        ORDER BY is_system DESC LIMIT 1`,
      [CASH_SHORTAGE_CATEGORY],
    );
    if (!cat.rows[0]) {
      throw new CashVarianceHitError(400, {
        error: "Cash Shortage expense category is missing — the short amount was not recorded.",
      });
    }
    const note = cashShortageNote(count.counter_no, name);
    if (existing.expense) {
      const out = await updateExpense(client, session, existing.expense, {
        amount_paisa: desiredExpense,
        expense_date: count.business_date,
        category_id: cat.rows[0].id,
        account_id: cat.rows[0].account_id,
        note,
        paid_from: "cash",
      });
      if (isFailure(out)) {
        throw new CashVarianceHitError(out.status, out.payload);
      }
      await client.query(
        "UPDATE expenses SET source_cash_count_id = $2, branch_id = $3, updated_at = now() WHERE id = $1",
        [existing.expense.id, count.id, branchId],
      );
    } else {
      const id = crypto.randomUUID();
      const entry = await journalExpense(client, session, {
        id,
        branch_id: branchId,
        account_id: cat.rows[0].account_id,
        amount_paisa: desiredExpense,
        expense_date: count.business_date,
        paid_from: "cash",
      });
      if (isFailure(entry)) {
        throw new CashVarianceHitError(entry.status, entry.payload);
      }
      await client.query(
        `INSERT INTO expenses
           (id, tenant_id, branch_id, category_id, account_id, amount_paisa,
            expense_date, note, paid_from, journal_entry_id, created_by,
            source_cash_count_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'cash',$9,$10,$11)`,
        [
          id, session.tenantId, branchId, cat.rows[0].id,
          cat.rows[0].account_id, desiredExpense, count.business_date,
          note, entry.id, session.userId, count.id,
        ],
      );
    }
  }

  if (desiredExtra !== null) {
    await ensureChartOfAccounts(client, session.tenantId);
    if (existing.extra) {
      // Amount/date changed: reverse the old journal, post the new
      // one, update the row in place — still one income entry.
      if (existing.extra.journal_entry_id) {
        const reversal = await reverseJournalEntry(
          client, session, existing.extra.journal_entry_id,
          { requirePassword: false, memo: "Cash Extra corrected — reversal" },
        );
        if (isFailure(reversal)) {
          throw new CashVarianceHitError(reversal.status, reversal.payload);
        }
      }
      const journalId = await journalCashExtra(client, session, {
        id: existing.extra.id,
        branchId,
        date: count.business_date,
        amountPaisa: desiredExtra,
      });
      await client.query(
        `UPDATE retail_manual_profits
            SET branch_id = $2, profit_date = $3::date, source = $4,
                note = $5, amount_paisa = $6, journal_entry_id = $7,
                source_cash_count_id = $8, updated_at = now()
          WHERE id = $1`,
        [
          existing.extra.id, branchId, count.business_date,
          cashExtraSource(count.counter_no), cashExtraNote(name),
          desiredExtra, journalId, count.id,
        ],
      );
    } else {
      const id = crypto.randomUUID();
      const journalId = await journalCashExtra(client, session, {
        id,
        branchId,
        date: count.business_date,
        amountPaisa: desiredExtra,
      });
      await client.query(
        `INSERT INTO retail_manual_profits
           (id, tenant_id, branch_id, profit_date, source, note,
            amount_paisa, created_by, source_cash_count_id, journal_entry_id)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10)`,
        [
          id, session.tenantId, branchId, count.business_date,
          cashExtraSource(count.counter_no), cashExtraNote(name),
          desiredExtra, session.userId, count.id, journalId,
        ],
      );
    }
  }

  await audit(client, session, "retail.cash_variance.hit", "retail_cash_count", count.id, {
    counter_no: count.counter_no,
    business_date: count.business_date,
    branch_id: branchId,
    variance_paisa: count.variance_paisa,
    kind: plan.kind,
    amount_paisa: plan.kind === "none" ? 0 : plan.amount_paisa,
  });
}
