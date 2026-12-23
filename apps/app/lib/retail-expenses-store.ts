// DB access for the retail Expenses report (Phase 5) + the
// retail Expenses page (Xona full-parity, Nov 2026). A read-only
// retail view over the shared expenses table — the same LIST_COLS
// the accounting API lists — shared by the report route and the
// export route so a download can never disagree with the screen.
// Creating, editing and voiding stay on the accounting API —
// EXCEPT a retail expense created from the retail Expenses page,
// which lands here through createRetailExpense (the same table,
// the same journal, a 3-field form).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  assertPeriodOpen,
  ensureChartOfAccounts,
  isFailure,
  type ApiFailure,
} from "@/lib/accounting";
import { ensureExpenseCategories } from "@/lib/expense-management";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import { journalExpense } from "@/lib/expenses";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import {
  closedDrawerBucketError,
  drawerCashOutError,
} from "@/lib/retail-drawer-guard-store";
import { fail } from "@/lib/till";
import { hOfficeBalanceError } from "@/lib/retail-h-office-store";
import { bankBalanceError } from "@/lib/retail-bank-guard-store";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";
import {
  EXPENSE_NAME_MAX,
  buildManualExpenseTotalQuery,
  buildRetailExpensesListQuery,
  summarizeRetailExpenseRows,
  type ExpenseCategoryTotal,
} from "@/lib/retail-expenses";
// Re-exported so existing importers of the store's
// ExpenseCategoryTotal keep working (one type, one home).
export type { ExpenseCategoryTotal };

/**
 * A retail-created expense lands in the "Other" category (seeded
 * for every tenant by ensureExpenseCategories; "Miscellaneous"
 * covers it where a tenant already has that name instead). The
 * 3-field form has no category picker — the name goes in `note`,
 * the category is always this default, paid from cash.
 */
const RETAIL_DEFAULT_CATEGORY_SQL = `
  SELECT id, account_id, is_active FROM expense_categories
   WHERE lower(btrim(name)) IN ('other', 'miscellaneous')
   ORDER BY CASE WHEN lower(btrim(name)) = 'other' THEN 0 ELSE 1 END
   LIMIT 1`;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface RetailExpenseRow {
  id: string;
  expense_date: string;
  category_name: string;
  account_name: string;
  branch_name: string;
  amount_paisa: number;
  paid_from: string;
  bank_name: string | null;
  h_office_account_id?: string | null;
  h_office_account_name?: string | null;
  note: string | null;
  status: string;
  created_by_name: string | null;
  paid_to?: string | null;
}

const LIST_COLS = `e.id, e.tenant_id, e.branch_id, e.category_id, e.account_id,
  e.amount_paisa, e.expense_date::text AS expense_date, e.note, e.status,
  e.paid_from, e.paid_to, e.bank_id, e.journal_entry_id, e.created_by, e.created_at, e.updated_at,
  e.h_office_account_id,
  b.name AS branch_name, c.name AS category_name,
  a.code AS account_code, a.name AS account_name, u.full_name AS created_by_name,
  rb.name AS bank_name, h.name AS h_office_account_name`;
const LIST_JOINS = `
  JOIN branches b ON b.id = e.branch_id
  JOIN expense_categories c ON c.id = e.category_id
  JOIN accounts a ON a.id = e.account_id
  JOIN users u ON u.id = e.created_by
  LEFT JOIN retail_banks rb ON rb.id = e.bank_id
  LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id`;

export async function fetchRetailExpenses(
  client: PoolClient,
  args: { from: string; to: string; manualOnly?: boolean; branchId?: string | null },
): Promise<{
  expenses: RetailExpenseRow[];
  by_category: ExpenseCategoryTotal[];
  total_paisa: number;
}> {
  // manualOnly (the Expenses page + its export): AUTO categories
  // are excluded from the rows themselves, so the list, the
  // by-category totals and the footer total all agree — and agree
  // with the dashboard's month total for the same range. The
  // Reports section + its export keep the default (all rows) so
  // their by-category view is unchanged. The query text comes
  // from lib/retail-expenses.ts (pure, tested) so the predicate
  // cannot drift from the dashboard's.
  const { text, values } = buildRetailExpensesListQuery({
    listCols: LIST_COLS,
    from: args.from,
    to: args.to,
    manualOnly: args.manualOnly,
    branchId: args.branchId ?? null,
  });
  const res = await client.query(text, values);
  const expenses: RetailExpenseRow[] = res.rows.map((r) => ({
    id: r.id as string,
    expense_date: r.expense_date as string,
    category_name: r.category_name as string,
    account_name: r.account_name as string,
    branch_name: r.branch_name as string,
    amount_paisa: num(r.amount_paisa),
    paid_from: r.paid_from as string,
    paid_to: (r.paid_to as string | null) ?? null,
    bank_name: (r.bank_name as string | null) ?? null,
    h_office_account_id: (r.h_office_account_id as string | null) ?? null,
    h_office_account_name: (r.h_office_account_name as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    status: r.status as string,
    created_by_name: (r.created_by_name as string | null) ?? null,
  }));
  const { by_category, total_paisa } = summarizeRetailExpenseRows(expenses);
  return { expenses, by_category, total_paisa };
}

/**
 * The dashboard TOTAL EXPENSE KPI, as a direct SUM — the same
 * definition as fetchRetailExpenses({ manualOnly: true })'s
 * total_paisa, so no row cap can undercount it and the two
 * surfaces cannot disagree: active manual expenses in [from, to].
 * The dashboard route calls this instead of inlining the SQL.
 * Reconciliation test: lib/retail-expenses-store.test.ts asserts
 * both queries carry MANUAL_EXPENSE_CATEGORY_SQL and return the
 * same total for the same stubbed rows.
 */
export async function fetchManualExpenseTotalPaisa(
  client: PoolClient,
  args: { from: string; to: string; branchId?: string | null },
): Promise<number> {
  const { text, values } = buildManualExpenseTotalQuery(args);
  const res = await client.query(text, values);
  return num(res.rows[0]?.total_paisa ?? 0);
}

// ---------------------------------------------------------------------------
// Create (retail Expenses page only)
// ---------------------------------------------------------------------------

export interface CreateRetailExpenseInput {
  /** Expense detail — stored in `note` (the shared table has no name column). */
  name: string;
  amountPaisa: number;
  /** YYYY-MM-DD. */
  expenseDate: string;
  /**
   * Expense account head chosen in the form (owner Dec 9, 2026:
   * the head is created in Account Heads, then selected here so
   * it is always clear what the expense was for). Absent = the
   * old default "Other" category, so older callers keep working.
   */
  accountHeadId?: string | null;
  /** Cash drawer, Card (Card Bank) or Bank Transfer (219).
   *  (Dec 11, owner) owner_pocket (ACC Account) is gone — the
   *  route refuses it; the store refuses it too.
   *  (Dec 11, owner ~11:07) "h_office": paid FROM a named
   *  Head Office ledger account — balance goes down, drawer and
   *  bank untouched; needs hOfficeAccountId. */
  paidFrom?: "cash" | "card" | "bank" | "h_office";
  /** Head Office account the expense is paid from (paidFrom h_office only). */
  hOfficeAccountId?: string | null;
  /** Chosen bank for Bank Transfer; Card resolves Card Bank. */
  bankId?: string | null;
  /** Owner may pick a branch; staff stay on their own branch. */
  branchId?: string | null;
  /** (226, owner Dec 10) Paid to — kis ko diye. */
  paidTo?: string | null;
}

export interface ExpenseHeadOption {
  id: string;
  code: string;
  name: string;
}

/**
 * The expense heads for the Add Expense dropdown: every active
 * expense-type account head, including ones the owner created in
 * Account Heads (Transport, Diesel, Rent…). Cash-shortage and
 * other AUTO system heads stay out — those post on their own.
 */
export async function fetchExpenseHeads(
  client: PoolClient,
  tenantId: string,
): Promise<ExpenseHeadOption[]> {
  await ensureChartOfAccounts(client, tenantId);
  await ensureExpenseCategories(client, tenantId);
  const res = await client.query<ExpenseHeadOption>(
    `SELECT id, code, name FROM accounts
      WHERE type = 'expense' AND is_active = true
        AND code NOT IN ('5060', '5100', '5200')
      ORDER BY name`,
  );
  return res.rows;
}

/** Banks + branches for the Add Expense popup (219). (Dec 24,
 *  owner: card se expense par card payment 0 nazar aati thi)
 *  Each bank also carries its OWN channel balance (Card Bank →
 *  card channel, others → bank channel, the fetchBankBalances
 *  figure) so the popup shows the money it is about to spend. */
export async function fetchExpenseFormOptions(client: PoolClient): Promise<{
  banks: { id: string; name: string; is_card_bank: boolean; balance_paisa: number }[];
  branches: { id: string; name: string }[];
}> {
  const banksRes = await client.query<{ id: string; name: string; is_card_bank: boolean }>(
    `SELECT id, name, is_card_bank FROM retail_banks
      WHERE is_active = true ORDER BY is_card_bank, name`,
  );
  const balances = await fetchBankBalances(client);
  const banks = banksRes.rows.map((b) => ({
    ...b,
    balance_paisa:
      balances.find(
        (x) => x.bank_id === b.id && x.channel === (b.is_card_bank ? "card" : "bank"),
      )?.balance_paisa ?? 0,
  }));
  const branches = await client.query(
    `SELECT id, name FROM branches
      WHERE is_active = true ORDER BY created_at`,
  );
  return { banks, branches: branches.rows };
}

/**
 * Create one manual expense from the retail Expenses page's
 * 3-field form. The row lands in the SAME shared `expenses`
 * table the accounting API writes, with the SAME journal
 * (Dr the "Other" category's expense account / Cr Cash) and the
 * SAME closed-period guard — so the dashboard TOTAL EXPENSE,
 * the P&L and the audit trail all see it exactly like an
 * accounting-created expense. Differences from the accounting
 * POST, all deliberate: no category picker (always "Other" /
 * "Miscellaneous"), no paid-from choice (always cash), the name
 * goes in `note`, and the branch resolves like a retail sale
 * (the user's branch, else the first active branch).
 *
 * Returns { expense } or an ApiFailure ({ status, payload } —
 * the route answers with the payload at that status).
 */
export async function createRetailExpense(
  client: PoolClient,
  session: SessionClaims,
  input: CreateRetailExpenseInput,
): Promise<{ expense: RetailExpenseRow } | ApiFailure> {
  const name = input.name.trim();
  if ((!name && !input.accountHeadId) || name.length > EXPENSE_NAME_MAX) {
    return fail(400, {
      error: `Expense name is required and must be ${EXPENSE_NAME_MAX} characters or fewer`,
    });
  }
  if (!Number.isInteger(input.amountPaisa) || input.amountPaisa <= 0) {
    return fail(400, { error: "amount must be a positive amount" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expenseDate)) {
    return fail(400, { error: "expenseDate must be YYYY-MM-DD" });
  }
  // (Dec 11, owner ~11:07) Head Office is a real source: the server
  // requires the account when it is chosen — checked here, before
  // any query, so a missing account is a cheap plain 400.
  if (input.paidFrom === "h_office" && !input.hOfficeAccountId) {
    return fail(400, { error: "Select the Head Office account this expense is paid from" });
  }

  // Branch: the user's own branch, else the first active branch
  // (the retail-sale fallback — a single-branch shop never has
  // to think about it).
  const user = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [session.userId],
  );
  let branchId = user.rows[0]?.branch_id ?? null;
  if (!branchId) {
    const first = await client.query(
      "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
    );
    branchId = (first.rows[0]?.id as string) ?? null;
  }
  if (!branchId) return fail(400, { error: "No active branch found" });
  if (input.branchId && input.branchId !== branchId) {
    // Branch lock: only the owner records an expense for another
    // branch; staff stay bound to their own.
    if (session.role !== "owner") {
      return fail(403, { error: "You can only record expenses for your own branch" });
    }
    const picked = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [input.branchId],
    );
    if (!picked.rows[0]) return fail(400, { error: "Select a valid branch" });
    branchId = input.branchId;
  }

  const closed = await assertPeriodOpen(client, branchId, input.expenseDate);
  if (closed) return closed;
  // Month closing (183): the retail closed-month guard sits next
  // to the accounting one — an expense dated inside a closed
  // retail month is refused the same way.
  const retailClosed = await assertRetailMonthOpen(client, input.expenseDate);
  if (retailClosed) {
    return fail(409, { error: retailClosed, code: "MONTH_CLOSED" });
  }

  // Head resolution: seed first (idempotent). With a chosen
  // expense head, the expense journals Dr that head and lands in
  // the category linked to it (created on the spot for a head the
  // owner added in Account Heads before this link existed).
  // Without one, the old default "Other" category applies.
  await ensureChartOfAccounts(client, session.tenantId);
  await ensureExpenseCategories(client, session.tenantId);
  let cat: { rows: { id: string; account_id: string; is_active: boolean }[] };
  let headName = "Other";
  if (input.accountHeadId) {
    const head = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM accounts
        WHERE id = $1 AND type = 'expense' AND is_active = true`,
      [input.accountHeadId],
    );
    if (!head.rows[0]) {
      return fail(400, { error: "Select a valid expense head" });
    }
    headName = head.rows[0].name;
    await client.query(
      `INSERT INTO expense_categories (tenant_id, name, account_id, is_system)
       VALUES ($1, $2, $3, false)
       ON CONFLICT (tenant_id, name)
       DO UPDATE SET account_id = EXCLUDED.account_id, is_active = true`,
      [session.tenantId, head.rows[0].name, head.rows[0].id],
    );
    cat = await client.query(
      `SELECT id, account_id, is_active FROM expense_categories
        WHERE account_id = $1 ORDER BY is_active DESC LIMIT 1`,
      [head.rows[0].id],
    );
  } else {
    cat = await client.query(RETAIL_DEFAULT_CATEGORY_SQL);
  }
  if (!cat.rows[0]) {
    return fail(400, { error: "No default expense category found" });
  }
  if (!cat.rows[0].is_active) {
    return fail(400, { error: "The default expense category is inactive" });
  }

  // Payment method (219): Cash leaves the drawer (Shift Close
  // counts it), Card leaves the separate Card Bank, Bank Transfer
  // leaves the chosen bank — journal, A-21 and bank balances all
  // mention the same leg.
  const paidFrom = input.paidFrom ?? "cash";
  let bankId: string | null = null;
  let bankName: string | null = null;
  if (paidFrom === "card") {
    const cardBank = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM retail_banks
        WHERE is_card_bank = true AND is_active = true LIMIT 1`,
    );
    bankId = cardBank.rows[0]?.id ?? null;
    bankName = cardBank.rows[0]?.name ?? "Card Bank";
  } else if (paidFrom === "bank") {
    if (!input.bankId) {
      return fail(400, { error: "Select the bank this expense is paid from" });
    }
    const bank = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM retail_banks
        WHERE id = $1 AND is_active = true AND is_card_bank = false`,
      [input.bankId],
    );
    if (!bank.rows[0]) return fail(400, { error: "Select a valid bank" });
    bankId = bank.rows[0].id;
    bankName = bank.rows[0].name;
  }
  // (Dec 11, owner) Defence-in-depth: the route refuses
  // owner_pocket (ACC Account) before this runs; a direct caller
  // passing it anyway is refused here, never journalled.
  if ((paidFrom as string) === "owner_pocket") {
    return fail(400, { error: "ACC Account is no longer a payment method — use Cash, Card or Bank Transfer, or record it in a Head Office account." });
  }
  // (Dec 11, owner ~11:07) Head Office source: resolve the named
  // account — it must exist and be active. The balance goes down
  // in the Head Office ledger (Paid Out); drawer and bank are
  // untouched, and the journal credits Owner's Equity (3000).
  let hOfficeId: string | null = null;
  let hOfficeName: string | null = null;
  if (paidFrom === "h_office") {
    const acc = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM h_office_accounts
        WHERE id = $1 AND is_active = true LIMIT 1`,
      [input.hOfficeAccountId],
    );
    if (!acc.rows[0]) {
      return fail(400, { error: "Select a valid Head Office account" });
    }
    hOfficeId = acc.rows[0].id;
    hOfficeName = acc.rows[0].name;
    // (Owner Dec 23, 2026) An expense paid from Head Office
    // may not exceed the account's balance — the account
    // never goes minus.
    const hOfficeError = await hOfficeBalanceError(client, {
      accountId: hOfficeId,
      amountPaisa: input.amountPaisa,
    });
    if (hOfficeError) return fail(400, { error: hOfficeError });
  }
  // (Owner Dec 23, 2026) An expense paid from a bank or the
  // Card Bank may not exceed that bank's balance. (Dec 24) The
  // card check runs even when the shop has no Card Bank row —
  // bankId null then checks the whole card channel, never
  // skipped: a card expense the card money does not cover is
  // refused, and one it covers is never refused on Rs 0.
  if (paidFrom === "bank" || paidFrom === "card") {
    const bankError = await bankBalanceError(client, {
      bankId,
      channel: paidFrom === "card" ? "card" : "bank",
      amountPaisa: input.amountPaisa,
    });
    if (bankError) return fail(400, { error: bankError });
  }
  const methodLabel =
    paidFrom === "card"
      ? `Card — ${bankName}`
      : paidFrom === "bank"
        ? `Bank Transfer — ${bankName}`
        : paidFrom === "h_office"
          ? `Head Office — ${hOfficeName}`
          : "Cash";

  // (Mixfix A4, Dec 17) Ensure the till identity BEFORE the
  // insert and stamp it explicitly — a first-ever expense used
  // to stamp NULL and retro-move with later identity changes.
  const tillCounterNo = await ensureTillCounterNo(
    client,
    session.tenantId,
    session.userId,
  );
  // (Mix4 B) A cash expense dated into an already-counted
  // session rewrites that closed day's drawer — the same
  // retro edit the edit/void guard refuses. Re-open first.
  if (paidFrom === "cash") {
    const closedError = await closedDrawerBucketError(client, {
      businessDate: input.expenseDate,
      counterNo: tillCounterNo,
      branchId,
    });
    if (closedError) return fail(409, { error: closedError });
    // (Owner Dec 23, 2026) A cash expense bigger than the
    // cash in this counter's drawer can never be recorded —
    // it drove My Today to −Rs 31,365 on Counter 2.
    const drawerError = await drawerCashOutError(client, {
      businessDate: input.expenseDate,
      counterNo: tillCounterNo,
      branchId,
      amountPaisa: input.amountPaisa,
    });
    if (drawerError) return fail(400, { error: drawerError });
  }
  const id = crypto.randomUUID();
  const entry = await journalExpense(client, session, {
    id,
    branch_id: branchId,
    account_id: cat.rows[0].account_id,
    amount_paisa: input.amountPaisa,
    expense_date: input.expenseDate,
    paid_from: paidFrom === "bank" ? "bank" : "cash",
    credit_code:
      paidFrom === "card" ? "1010" : paidFrom === "bank" ? "1040" : paidFrom === "h_office" ? "3000" : "1000",
    memo: `Expense — ${headName}${input.paidTo?.trim() ? ` to ${input.paidTo.trim()}` : ""}${name ? ` (${name})` : ""} (${methodLabel})`,
  });
  if (isFailure(entry)) return entry;
  await client.query(
    `INSERT INTO expenses
       (id, tenant_id, branch_id, category_id, account_id, amount_paisa,
        expense_date, note, paid_from, bank_id, journal_entry_id, created_by, paid_to, paid_by,
        h_office_account_id, till_counter_no)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      id,
      session.tenantId,
      branchId,
      cat.rows[0].id,
      cat.rows[0].account_id,
      input.amountPaisa,
      input.expenseDate,
      name,
      paidFrom,
      bankId,
      entry.id,
      session.userId,
      input.paidTo?.trim() || null,
      null,
      hOfficeId,
      tillCounterNo,
    ],
  );
  await audit(client, session, "retail.expense.create", "expense", id, {
    branch_id: branchId,
    till_counter_no: tillCounterNo,
    category_id: cat.rows[0].id,
    account_id: cat.rows[0].account_id,
    amount_paisa: input.amountPaisa,
    expense_date: input.expenseDate,
    paid_from: paidFrom,
    bank_id: bankId,
    h_office_account_id: hOfficeId,
  });
  const full = await client.query(
    `SELECT ${LIST_COLS}
       FROM expenses e ${LIST_JOINS}
      WHERE e.id = $1`,
    [id],
  );
  const r = full.rows[0];
  return {
    expense: {
      id: r.id as string,
      expense_date: r.expense_date as string,
      category_name: r.category_name as string,
      account_name: r.account_name as string,
      branch_name: r.branch_name as string,
      amount_paisa: num(r.amount_paisa),
      paid_from: r.paid_from as string,
      bank_name: (r.bank_name as string | null) ?? null,
      h_office_account_id: (r.h_office_account_id as string | null) ?? null,
      h_office_account_name: (r.h_office_account_name as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      status: r.status as string,
      created_by_name: (r.created_by_name as string | null) ?? null,
    },
  };
}
