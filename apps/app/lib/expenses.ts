// Expenses (Phase 9, M13) — money out of the drawer that is not a
// sale: rent, utilities, supplies… Every expense journals the moment
// it is recorded (Dr the category's expense account / Cr the paid-from
// account), and the journal is the reason the row can never simply be
// edited: changing amount/date/category REVERSES the old entry and
// posts a new one, and voiding reverses it. The audit trail therefore
// always explains the books exactly.
//
// Paid-from (074): v1 paid everything from Cash; an expense may now
// be paid from the Bank account instead. The choice is stored on the
// row (expenses.paid_from) and picks the journal's credit account;
// every pre-074 row is 'cash', which is what its journal did.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  insertJournalEntry,
  isFailure,
  reverseJournalEntry,
  type ApiFailure,
} from "@/lib/accounting";
import { fail } from "@/lib/till";

export type PaidFrom = "cash" | "bank" | "owner_pocket";

export const PAID_FROM_VALUES: readonly PaidFrom[] = ["cash", "bank"];

export function isPaidFrom(v: unknown): v is PaidFrom {
  return v === "cash" || v === "bank";
}

/** The journal account an expense paid this way is credited from. */
export function paidFromAccountCode(paidFrom: PaidFrom): string {
  return paidFrom === "bank" ? ACCOUNT_CODES.bank : ACCOUNT_CODES.cash;
}

/**
 * The journal account an expense paid this way is credited from
 * on a REPOST (edit): Cash 1000 / Card Clearing 1010 / Bank 1040 /
 * Owner's Equity 3000 (Head Office) — the same four codes the create
 * path posts (lib/retail-expenses-store.ts). The old
 * paidFromAccountCode only knew cash/bank, so a card expense
 * edited on the Expenses page reposted against Cash and the Card
 * Bank never got its money back. (Dec 12, 2026: expense page
 * premium — Edit with reversal.)
 */
export function expenseCreditCode(paidFrom: string): string {
  if (paidFrom === "card") return "1010";
  if (paidFrom === "bank") return ACCOUNT_CODES.bank;
  if (paidFrom === "h_office") return "3000";
  return ACCOUNT_CODES.cash;
}

export interface ExpenseRow {
  id: string;
  branch_id: string;
  category_id: string;
  account_id: string;
  amount_paisa: number;
  expense_date: string;
  note: string | null;
  status: string;
  paid_from: PaidFrom;
  journal_entry_id: string | null;
  [key: string]: unknown;
}

export async function journalExpense(
  client: PoolClient,
  session: SessionClaims,
  expense: {
    id: string; branch_id: string; account_id: string;
    amount_paisa: number; expense_date: string;
    paid_from?: PaidFrom;
    /** Retail (219): card-paid expense credits Card Clearing 1010
     *  and carries a clear narration naming head + method. */
    credit_code?: string;
    memo?: string;
  },
): Promise<Record<string, unknown> | ApiFailure> {
  const entry = await insertJournalEntry(client, session, {
    branchId: expense.branch_id,
    entryDate: expense.expense_date,
    source: "expense",
    sourceRef: expense.id,
    memo: expense.memo ?? "Expense",
    lines: [
      { accountId: expense.account_id, debit: expense.amount_paisa, credit: 0 },
      {
        code:
          expense.credit_code ??
          paidFromAccountCode(expense.paid_from ?? "cash"),
        debit: 0,
        credit: expense.amount_paisa,
      },
    ],
  });
  return entry;
}

/** Shared update path: if the money facts changed, reverse + repost.
 *  A note-only change touches no journal rows. */
export async function updateExpense(
  client: PoolClient,
  session: SessionClaims,
  existing: ExpenseRow,
  next: {
    amount_paisa: number; expense_date: string;
    category_id: string; account_id: string; note: string | null;
    paid_from: PaidFrom;
  },
): Promise<{ expense: ExpenseRow } | ApiFailure> {
  if (existing.status !== "active") {
    return fail(400, { error: "A voided expense cannot be edited" });
  }
  const moneyChanged =
    next.amount_paisa !== existing.amount_paisa ||
    next.expense_date !== String(existing.expense_date).slice(0, 10) ||
    next.account_id !== existing.account_id ||
    next.paid_from !== (existing.paid_from ?? "cash");
  let journalEntryId = existing.journal_entry_id;
  if (moneyChanged) {
    const closedNew = await assertPeriodOpen(client, existing.branch_id, next.expense_date);
    if (closedNew) return closedNew;
    if (existing.journal_entry_id) {
      const reversal = await reverseJournalEntry(
        client, session, existing.journal_entry_id,
        { requirePassword: false, memo: `Expense ${existing.id} corrected — reversal` },
      );
      if (isFailure(reversal)) return reversal;
    }
    const entry = await journalExpense(client, session, {
      id: existing.id,
      branch_id: existing.branch_id,
      account_id: next.account_id,
      amount_paisa: next.amount_paisa,
      expense_date: next.expense_date,
      paid_from: next.paid_from,
      // Repost credits the method's own account — Cash 1000 /
      // Card Clearing 1010 / Bank 1040 / Owner's Equity 3000
      // (Head Office). Never Cash for a card expense.
      credit_code: expenseCreditCode(next.paid_from as string),
    });
    if (isFailure(entry)) return entry;
    journalEntryId = entry.id as string;
  }
  const res = await client.query(
    `UPDATE expenses
        SET category_id = $2, account_id = $3, amount_paisa = $4,
            expense_date = $5, note = $6, journal_entry_id = $7,
            paid_from = $8, updated_at = now()
      WHERE id = $1 RETURNING id, tenant_id, branch_id, category_id, account_id, amount_paisa, expense_date::text AS expense_date, note, status, paid_from, journal_entry_id, created_by, created_at, updated_at`,
    [
      existing.id, next.category_id, next.account_id, next.amount_paisa,
      next.expense_date, next.note, journalEntryId, next.paid_from,
    ],
  );
  await audit(client, session, "accounting.expense.update", "expense", existing.id, {
    amount_paisa: next.amount_paisa,
    expense_date: next.expense_date,
    paid_from: next.paid_from,
    money_changed: moneyChanged,
  });
  return { expense: res.rows[0] as ExpenseRow };
}

export async function voidExpense(
  client: PoolClient,
  session: SessionClaims,
  existing: ExpenseRow,
): Promise<{ expense: ExpenseRow } | ApiFailure> {
  if (existing.status !== "active") {
    return fail(400, { error: "This expense is already voided" });
  }
  if (existing.journal_entry_id) {
    const reversal = await reverseJournalEntry(
      client, session, existing.journal_entry_id,
      { requirePassword: false, memo: `Expense ${existing.id} voided — reversal` },
    );
    if (isFailure(reversal)) return reversal;
  }
  const res = await client.query(
    `UPDATE expenses SET status = 'voided', updated_at = now()
      WHERE id = $1 RETURNING id, tenant_id, branch_id, category_id, account_id, amount_paisa, expense_date::text AS expense_date, note, status, paid_from, journal_entry_id, created_by, created_at, updated_at`,
    [existing.id],
  );
  await audit(client, session, "accounting.expense.void", "expense", existing.id, {});
  return { expense: res.rows[0] as ExpenseRow };
}
