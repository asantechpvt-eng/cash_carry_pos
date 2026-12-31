// Accounting (Phase 9, module M13) — a small but REAL double-entry
// ledger. The design rule, same as everywhere else in this system:
// figures are never computed twice. The day posting reads the SAME
// stored rows the Phase 4/8 reports read (orders' engine snapshots,
// order_payments, the Phase 7 stock ledger via cogsReport, rider
// settlement snapshots), so the journal reconciles to the reports by
// construction — and the suite asserts it three ways (API, journal,
// raw SQL) anyway.
//
// Books discipline:
//   * Entries are append-only. A mistake is fixed by a REVERSING entry
//     (source 'reversal', reverses_entry_id set), never by an edit.
//   * Balance is enforced twice: here, before insert, and by the
//     deferred constraint trigger on journal_lines (010), so no code
//     path — present or future — can commit an unbalanced entry.
//   * A closed month is frozen: assertPeriodOpen() refuses new
//     postings INTO it (expenses, day postings, reversals of its
//     entries) with a loud 409 PERIOD_CLOSED.
//   * All money is integer paisa; all dates are business dates (the
//     trading day for sales, the expense's own date for expenses).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { cogsReport } from "@/lib/inventory";
import { cogsPostingLines } from "@/lib/cogs-posting";
import { verifySupervisorPassword } from "@/lib/approver";
import { fail, isFailure, type ApiFailure } from "@/lib/till";

export type { ApiFailure };
export { isFailure };

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// ---------------------------------------------------------------------------
// Chart of accounts — seeded lazily per tenant on first accounting use.
// Codes are stable and referenced by the posting logic; names are the
// tenant's labels from then on (a rename never breaks a posting).
// ---------------------------------------------------------------------------
import { ACCOUNT_CODES } from "@/lib/accounting-codes";

export { ACCOUNT_CODES };

const DEFAULT_ACCOUNTS: {
  code: string; name: string;
  type: "asset" | "liability" | "income" | "expense" | "equity";
  contra?: boolean;
}[] = [
  { code: "1000", name: "Cash", type: "asset" },
  { code: "1010", name: "Card Clearing", type: "asset" },
  { code: "1020", name: "Other Clearing", type: "asset" },
  { code: "1030", name: "Recipe Consumables (Non-Stock)", type: "asset" },
  // Bank (074): the paid-from counterpart for expenses paid from the
  // bank instead of the drawer. ensureChartOfAccounts inserts it for
  // existing tenants on their next accounting read.
  { code: "1040", name: "Bank", type: "asset" },
  { code: "1100", name: "Credit Receivable", type: "asset" },
  { code: "1200", name: "Inventory", type: "asset" },
  { code: "2000", name: "Tax Payable", type: "liability" },
  // Supplier Payable (213): ensureChartOfAccounts inserts it for
  // existing tenants on their next accounting use.
  { code: "2010", name: "Supplier Payable", type: "liability" },
  { code: "2030", name: "Rider Fees Payable", type: "liability" },
  { code: "2040", name: "Salary Payable", type: "liability" },
  { code: "3000", name: "Owner's Equity", type: "equity" },
  { code: "4000", name: "Sales Revenue", type: "income" },
  { code: "4010", name: "Delivery Income", type: "income" },
  { code: "4020", name: "Service Charge Income", type: "income" },
  { code: "4030", name: "Discounts Given", type: "income", contra: true },
  { code: "4040", name: "Other Income", type: "income" },
  { code: "5000", name: "Operating Expenses", type: "expense" },
  { code: "5010", name: "Rent Expense", type: "expense" },
  { code: "5020", name: "Utilities Expense", type: "expense" },
  { code: "5030", name: "Supplies Expense", type: "expense" },
  { code: "5040", name: "Marketing Expense", type: "expense" },
  { code: "5050", name: "Repairs & Maintenance", type: "expense" },
  // Ready expense categories (owner Dec 13, 2026: head banane ki
  // field kahin bhi nahi — categories fixed ready list hi hai).
  { code: "5051", name: "Gas Expense", type: "expense" },
  { code: "5052", name: "Transport Expense", type: "expense" },
  { code: "5053", name: "Diesel Expense", type: "expense" },
  // Cash Shortage (207): a Shift Close drawer shortfall journals here
  // (Dr Cash Shortage / Cr Cash) so the short amount hits profit
  // like any other expense. ensureChartOfAccounts inserts it for
  // existing tenants on their next accounting use.
  { code: "5060", name: "Cash Shortage", type: "expense" },
  { code: "5100", name: "COGS", type: "expense" },
  { code: "5200", name: "Rider Fees", type: "expense" },
  { code: "5300", name: "Salary Expense", type: "expense" },
];

const DEFAULT_CATEGORIES: { name: string; accountCode: string }[] = [
  { name: "Rent", accountCode: "5010" },
  { name: "Utilities", accountCode: "5020" },
  { name: "Supplies", accountCode: "5030" },
  { name: "Marketing", accountCode: "5040" },
  { name: "Repairs & Maintenance", accountCode: "5050" },
  { name: "Gas Expense", accountCode: "5051" },
  { name: "Transport Expense", accountCode: "5052" },
  { name: "Diesel Expense", accountCode: "5053" },
  { name: "Miscellaneous", accountCode: "5000" },
  // Cash Shortage (207): system category for Shift Close shortfalls.
  // Deliberately NOT an AUTO category (lib/expense-management-core)
  // — the short amount is real recorded money out, so it counts in
  // the manual expense totals, A-01 and Month Close like rent does.
  { name: "Cash Shortage", accountCode: "5060" },
];

export async function ensureChartOfAccounts(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  // (230, owner Dec 10 ~21:33) Retail has no service charges —
  // "service charges to koi h e nai" — so Service Charge Income
  // (4020) is not seeded for a retail tenant. Restaurants keep it.
  let retail = false;
  try {
    const bt = await client.query<{ business_type: string | null }>(
      "SELECT business_type FROM tenants WHERE id = $1",
      [tenantId],
    );
    retail = bt.rows[0]?.business_type === "retail";
  } catch {
    retail = false;
  }
  for (const a of DEFAULT_ACCOUNTS) {
    if (retail && a.code === "4020") continue;
    await client.query(
      `INSERT INTO accounts (tenant_id, code, name, type, is_system, is_contra)
       VALUES ($1,$2,$3,$4,true,$5)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [tenantId, a.code, a.name, a.type, a.contra ?? false],
    );
  }
  for (const c of DEFAULT_CATEGORIES) {
    await client.query(
      `INSERT INTO expense_categories (tenant_id, name, account_id, is_system)
       SELECT $1, $2, a.id, true FROM accounts a
        WHERE a.tenant_id = $1 AND a.code = $3
       ON CONFLICT (tenant_id, name) DO NOTHING`,
      [tenantId, c.name, c.accountCode],
    );
  }
}

export async function accountIdByCode(
  client: PoolClient,
  code: string,
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    "SELECT id FROM accounts WHERE code = $1",
    [code],
  );
  return res.rows[0]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Journal writing
// ---------------------------------------------------------------------------
export interface JournalLineInput {
  code?: string;
  accountId?: string;
  debit: number;
  credit: number;
}

export interface JournalEntryInput {
  branchId: string | null;
  entryDate: string; // YYYY-MM-DD (business date)
  tradingDay?: string | null;
  source: "sale_day" | "expense" | "settlement" | "cogs" | "manual" | "khata" | "reversal" | "payroll";
  sourceRef?: string | null;
  memo?: string | null;
  reversesEntryId?: string | null;
  lines: JournalLineInput[];
}

/** Insert one balanced entry. Zero lines are dropped; fewer than two
 *  real lines or a debit≠credit sum is a 422 — the DB trigger would
 *  refuse the commit anyway, this just fails with a readable message. */
export async function insertJournalEntry(
  client: PoolClient,
  session: SessionClaims,
  input: JournalEntryInput,
): Promise<Record<string, unknown> | ApiFailure> {
  const lines: { accountId: string; debit: number; credit: number }[] = [];
  for (const l of input.lines) {
    if (
      !Number.isInteger(l.debit) || !Number.isInteger(l.credit) ||
      l.debit < 0 || l.credit < 0 || (l.debit > 0 && l.credit > 0)
    ) {
      return fail(422, {
        error: "Journal lines must carry a non-negative integer debit XOR credit",
        code: "BAD_JOURNAL_LINE",
      });
    }
    if (l.debit === 0 && l.credit === 0) continue;
    let accountId = l.accountId ?? null;
    if (!accountId && l.code) {
      accountId = await accountIdByCode(client, l.code);
    }
    if (!accountId) {
      return fail(422, {
        error: `Journal line references an unknown account (${l.code ?? l.accountId ?? "?"})`,
        code: "UNKNOWN_ACCOUNT",
      });
    }
    lines.push({ accountId, debit: l.debit, credit: l.credit });
  }
  const dr = lines.reduce((a, l) => a + l.debit, 0);
  const cr = lines.reduce((a, l) => a + l.credit, 0);
  if (lines.length < 2 || dr !== cr) {
    return fail(422, {
      error: `Journal entry does not balance (lines ${lines.length}, debits ${dr}, credits ${cr})`,
      code: "UNBALANCED_ENTRY",
    });
  }
  const entry = await client.query(
    `INSERT INTO journal_entries
       (tenant_id, branch_id, entry_date, trading_day, source, source_ref,
        memo, reverses_entry_id, posted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id`,
    [
      session.tenantId,
      input.branchId,
      input.entryDate,
      input.tradingDay ?? null,
      input.source,
      input.sourceRef ?? null,
      input.memo ?? null,
      input.reversesEntryId ?? null,
      session.userId,
    ],
  );
  const row = entry.rows[0];
  for (const l of lines) {
    await client.query(
      `INSERT INTO journal_lines (tenant_id, entry_id, account_id, debit_paisa, credit_paisa)
       VALUES ($1,$2,$3,$4,$5)`,
      [session.tenantId, row.id, l.accountId, l.debit, l.credit],
    );
  }
  // Re-read with ::text date casts so callers never see JS Date objects.
  return (await fetchJournalEntry(client, row.id as string)) ?? row;
}

/** Fetch one entry with its lines (account codes/names attached). */
export async function fetchJournalEntry(client: PoolClient, entryId: string) {
  const head = await client.query(
    `SELECT e.id, e.tenant_id, e.branch_id,
            e.entry_date::text AS entry_date, e.trading_day::text AS trading_day,
            e.source, e.source_ref, e.memo, e.posted_by, e.reverses_entry_id,
            e.created_at,
            b.name AS branch_name, u.full_name AS posted_by_name,
            EXISTS (SELECT 1 FROM journal_entries r
                     WHERE r.reverses_entry_id = e.id) AS is_reversed
       FROM journal_entries e
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN users u ON u.id = e.posted_by
      WHERE e.id = $1`,
    [entryId],
  );
  if (!head.rows[0]) return null;
  const lines = await client.query(
    `SELECT l.id, l.account_id, a.code AS account_code, a.name AS account_name,
            a.type AS account_type, l.debit_paisa, l.credit_paisa
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE l.entry_id = $1
      ORDER BY l.debit_paisa DESC, a.code`,
    [entryId],
  );
  return { ...head.rows[0], lines: lines.rows };
}

/** Reverse an entry: a mirror entry with every line's debit/credit
 *  swapped. The original is never touched. Reversing a reversal is
 *  refused (post the day again instead), as is reversing an entry that
 *  was already reversed, or one whose month has since closed. */
export async function reverseJournalEntry(
  client: PoolClient,
  session: SessionClaims,
  entryId: string,
  opts: { password?: string | null; requirePassword: boolean; memo?: string },
): Promise<Record<string, unknown> | ApiFailure> {
  // (Mix3 A) Serialize reversals of one entry: the is_reversed
  // check below is check-then-insert with no unique index, so
  // two simultaneous deletes of one payment both reversed its
  // journal and the cash/bank balance moved twice.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `journal-reversal:${entryId}`,
  ]);
  const original = await fetchJournalEntry(client, entryId);
  if (!original) return fail(404, { error: "Journal entry not found" });
  if (original.source === "reversal") {
    return fail(400, {
      error: "A reversal cannot itself be reversed — post the figures again instead",
      code: "CANNOT_REVERSE_REVERSAL",
    });
  }
  if (original.is_reversed) {
    return fail(409, {
      error: "This entry has already been reversed",
      code: "ALREADY_REVERSED",
    });
  }
  const closed = await assertPeriodOpen(
    client,
    (original.branch_id as string | null) ?? null,
    String(original.entry_date).slice(0, 10),
  );
  if (closed) return closed;
  if (opts.requirePassword) {
    if (!opts.password) {
      return fail(402, {
        error: "Reversing a posting requires the supervisor password",
        code: "APPROVAL_REQUIRED",
      });
    }
    const approver = await verifySupervisorPassword(client, opts.password);
    if (!approver) return fail(401, { error: "Incorrect supervisor password" });
  }
  const today = await todayPkt(client);
  const mirror = await insertJournalEntry(client, session, {
    branchId: (original.branch_id as string | null) ?? null,
    entryDate: today,
    tradingDay: original.trading_day
      ? String(original.trading_day).slice(0, 10)
      : null,
    source: "reversal",
    sourceRef: (original.source_ref as string | null) ?? null,
    memo: opts.memo ?? `Reversal of ${original.source} entry ${original.id}`,
    reversesEntryId: entryId,
    lines: (original.lines as { account_id: string; debit_paisa: number; credit_paisa: number }[]).map(
      (l) => ({ accountId: l.account_id, debit: l.credit_paisa, credit: l.debit_paisa }),
    ),
  });
  if (isFailure(mirror)) return mirror;
  await audit(client, session, "accounting.reverse", "journal_entry", entryId, {
    reversal_id: mirror.id,
    source: original.source,
    source_ref: original.source_ref,
  });
  return mirror;
}

// ---------------------------------------------------------------------------
// Periods — 'YYYY-MM' months. A closed row (tenant-wide or for the
// branch) freezes its month for that scope.
// ---------------------------------------------------------------------------
export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function periodOf(dateStr: string): string {
  return dateStr.slice(0, 7);
}

export async function todayPkt(client: PoolClient): Promise<string> {
  const res = await client.query<{ d: string }>(
    "SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS d",
  );
  return res.rows[0].d;
}

export async function findClosedPeriod(
  client: PoolClient,
  branchId: string | null,
  period: string,
) {
  const res = await client.query(
    `SELECT * FROM accounting_periods
      WHERE period = $1
        AND (branch_id IS NULL OR ($2::uuid IS NOT NULL AND branch_id = $2))
      ORDER BY branch_id NULLS FIRST
      LIMIT 1`,
    [period, branchId],
  );
  return res.rows[0] ?? null;
}

/** 409 PERIOD_CLOSED when the month of `dateStr` is closed for this
 *  scope (tenant-wide close blocks every branch; a branch close blocks
 *  only that branch). Returns null when the period is open. */
export async function assertPeriodOpen(
  client: PoolClient,
  branchId: string | null,
  dateStr: string,
): Promise<ApiFailure | null> {
  const closed = await findClosedPeriod(client, branchId, periodOf(dateStr));
  if (!closed) return null;
  return fail(409, {
    error:
      `Accounting period ${periodOf(dateStr)} is closed` +
      (closed.branch_id ? " for this branch" : " for the whole business") +
      " — postings into a closed month are not allowed; reverse in the current period instead",
    code: "PERIOD_CLOSED",
    period: periodOf(dateStr),
  });
}

// ---------------------------------------------------------------------------
// Day posting — one branch + one trading day, from the canonical rows.
// ---------------------------------------------------------------------------
export interface DayPostingFigures {
  branch_id: string;
  trading_day: string;
  orders: number;
  subtotal_paisa: number;
  discount_paisa: number;
  service_paisa: number;
  delivery_paisa: number;
  tax_paisa: number;
  gross_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  other_paisa: number;
  credit_paisa: number;
  cogs_paisa: number;
  stock_cogs_paisa: number;
  other_cogs_paisa: number;
  rider_fees_paisa: number;
  settlements: number;
}

export async function computeDayPosting(
  client: PoolClient,
  branchId: string,
  tradingDay: string,
): Promise<DayPostingFigures> {
  const totals = await client.query(
    `SELECT count(*)::int AS orders,
            COALESCE(sum(subtotal_paisa), 0)::int AS subtotal,
            COALESCE(sum(discount_total_paisa), 0)::int AS discount,
            COALESCE(sum(service_total_paisa), 0)::int AS service,
            COALESCE(sum(delivery_fee_paisa), 0)::int AS delivery,
            COALESCE(sum(tax_total_paisa), 0)::int AS tax,
            COALESCE(sum(grand_total_paisa), 0)::int AS gross
       FROM orders
      WHERE branch_id = $1 AND trading_day = $2::date AND status = 'paid'`,
    [branchId, tradingDay],
  );
  const t = totals.rows[0];
  // Payment buckets: credit-flagged methods book against the khata
  // receivable (the money is owed, not in hand); cash/card/other follow
  // the method TYPE SNAPSHOT on the payment row, so later method edits
  // never rewrite a day's money.
  const buckets = await client.query<{
    is_credit: boolean; type: string; amount: number;
  }>(
    `SELECT COALESCE(pm.is_credit, false) AS is_credit,
            p.method_type_snapshot AS type,
            sum(p.amount_paisa)::int AS amount
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN payment_methods pm ON pm.id = p.payment_method_id
      WHERE o.branch_id = $1 AND o.trading_day = $2::date AND o.status = 'paid'
      GROUP BY 1, 2`,
    [branchId, tradingDay],
  );
  let cash = 0, card = 0, other = 0, credit = 0;
  for (const b of buckets.rows) {
    const amt = int(b.amount);
    if (b.is_credit) credit += amt;
    else if (b.type === "cash") cash += amt;
    else if (b.type === "card") card += amt;
    else other += amt;
  }
  // COGS from the Phase 7 computation itself (net deduction value of
  // the day's movements, at write-time cost snapshots) plus the
  // non-stock "Other" portion snapshotted beside them (055) — the
  // split rides along so the day posting can credit each portion to
  // its own account while the COGS debit stays the one total.
  const cogs = await cogsReport(client, {
    from: tradingDay,
    to: tradingDay,
    branchId,
  });
  const settlements = await client.query<{ fees: number; n: number }>(
    `SELECT COALESCE(sum(fees_earned_paisa), 0)::int AS fees, count(*)::int AS n
       FROM rider_settlements
      WHERE branch_id = $1 AND trading_day = $2::date`,
    [branchId, tradingDay],
  );
  return {
    branch_id: branchId,
    trading_day: tradingDay,
    orders: int(t.orders),
    subtotal_paisa: int(t.subtotal),
    discount_paisa: int(t.discount),
    service_paisa: int(t.service),
    delivery_paisa: int(t.delivery),
    tax_paisa: int(t.tax),
    gross_paisa: int(t.gross),
    cash_paisa: cash,
    card_paisa: card,
    other_paisa: other,
    credit_paisa: credit,
    cogs_paisa: cogs.cogs_paisa,
    stock_cogs_paisa: cogs.stock_cogs_paisa,
    other_cogs_paisa: cogs.other_cogs_paisa,
    rider_fees_paisa: int(settlements.rows[0]?.fees),
    settlements: int(settlements.rows[0]?.n),
  };
}

export const dayPostingRef = (branchId: string, tradingDay: string) =>
  `${branchId}:${tradingDay}`;

/** The live (not-yet-reversed) sale_day posting for a branch+day. */
export async function activeDayPosting(
  client: PoolClient,
  branchId: string,
  tradingDay: string,
) {
  const res = await client.query(
    `SELECT e.* FROM journal_entries e
      WHERE e.source = 'sale_day' AND e.source_ref = $1
        AND NOT EXISTS (SELECT 1 FROM journal_entries r
                         WHERE r.reverses_entry_id = e.id)
      ORDER BY e.created_at DESC LIMIT 1`,
    [dayPostingRef(branchId, tradingDay)],
  );
  return res.rows[0] ?? null;
}

export async function postDay(
  client: PoolClient,
  session: SessionClaims,
  branchId: string,
  tradingDay: string,
): Promise<Record<string, unknown> | ApiFailure> {
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [branchId],
  );
  if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
  const closed = await assertPeriodOpen(client, branchId, tradingDay);
  if (closed) return closed;
  const existing = await activeDayPosting(client, branchId, tradingDay);
  if (existing) {
    return fail(409, {
      error: `Trading day ${tradingDay} is already posted for this branch — reverse the posting first if the figures changed`,
      code: "ALREADY_POSTED",
      entry_id: existing.id,
    });
  }
  const f = await computeDayPosting(client, branchId, tradingDay);
  if (f.orders === 0 && f.settlements === 0) {
    return fail(400, {
      error: `Nothing to post for ${tradingDay}: no paid orders and no rider settlements`,
      code: "NOTHING_TO_POST",
    });
  }
  // The payments must explain the gross to the paisa (settlePayments
  // guarantees it per order; this is the day-level tripwire).
  const paidIn = f.cash_paisa + f.card_paisa + f.other_paisa + f.credit_paisa;
  if (paidIn !== f.gross_paisa) {
    return fail(422, {
      error: `Payments (${paidIn}) do not add up to the day's gross (${f.gross_paisa}) — refusing to post`,
      code: "PAYMENTS_DONT_RECONCILE",
    });
  }
  await ensureChartOfAccounts(client, session.tenantId);
  const C = ACCOUNT_CODES;
  const lines: JournalLineInput[] = [
    { code: C.cash, debit: f.cash_paisa, credit: 0 },
    { code: C.cardClearing, debit: f.card_paisa, credit: 0 },
    { code: C.otherClearing, debit: f.other_paisa, credit: 0 },
    { code: C.khataReceivable, debit: f.credit_paisa, credit: 0 },
    { code: C.discountsGiven, debit: f.discount_paisa, credit: 0 },
    { code: C.salesRevenue, debit: 0, credit: f.subtotal_paisa },
    { code: C.serviceIncome, debit: 0, credit: f.service_paisa },
    { code: C.deliveryIncome, debit: 0, credit: f.delivery_paisa },
    { code: C.taxPayable, debit: 0, credit: f.tax_paisa },
  ];
  // COGS: one debit for the total (so the journal's 5100 always equals
  // cogsReport's figure), credited per portion — the stock portion to
  // Inventory, the non-stock "Other" portion to Recipe Consumables
  // (055). cogsPostingLines flips each line with its portion's sign,
  // so a refund-heavy day reverses symmetrically, and a day with no
  // Other portion posts exactly the pre-055 lines.
  lines.push(...cogsPostingLines(C, f.stock_cogs_paisa, f.other_cogs_paisa));
  if (f.rider_fees_paisa > 0) {
    lines.push({ code: C.riderFees, debit: f.rider_fees_paisa, credit: 0 });
    lines.push({ code: C.riderFeesPayable, debit: 0, credit: f.rider_fees_paisa });
  }
  const entry = await insertJournalEntry(client, session, {
    branchId,
    entryDate: tradingDay,
    tradingDay,
    source: "sale_day",
    sourceRef: dayPostingRef(branchId, tradingDay),
    memo: `Day posting — ${f.orders} paid orders, gross ${f.gross_paisa} paisa`,
    lines,
  });
  if (isFailure(entry)) return entry;
  await audit(client, session, "accounting.post_day", "journal_entry", entry.id as string, {
    branch_id: branchId,
    trading_day: tradingDay,
    figures: f,
  });
  return { entry, figures: f };
}

// ---------------------------------------------------------------------------
// P&L — read straight from the journal for one month. Reversed entries
// and their reversals both live in the journal and net to zero, so the
// P&L needs no special casing: it is the journal, grouped.
// ---------------------------------------------------------------------------
export interface PlReport {
  month: string;
  branch_id: string | null;
  accounts: {
    code: string; name: string; type: string;
    debit_paisa: number; credit_paisa: number;
  }[];
  sales_revenue_paisa: number;
  service_income_paisa: number;
  delivery_income_paisa: number;
  discounts_paisa: number;
  other_income_paisa: number;
  net_sales_paisa: number;
  tax_collected_paisa: number;
  gross_sales_paisa: number; // net sales + tax == Daily Sales gross (the identity)
  cogs_paisa: number;
  gross_profit_paisa: number;
  expenses: { code: string; name: string; amount_paisa: number }[];
  expenses_total_paisa: number;
  rider_fees_paisa: number;
  net_profit_paisa: number;
}

export async function plReport(
  client: PoolClient,
  month: string,
  branchId: string | null,
): Promise<PlReport> {
  const rows = await client.query<{
    code: string; name: string; type: string; dr: number; cr: number;
  }>(
    `SELECT a.code, a.name, a.type,
            COALESCE(sum(l.debit_paisa), 0)::int AS dr,
            COALESCE(sum(l.credit_paisa), 0)::int AS cr
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id
       JOIN accounts a ON a.id = l.account_id
      WHERE to_char(e.entry_date, 'YYYY-MM') = $1
        AND ($2::uuid IS NULL OR e.branch_id = $2)
      GROUP BY a.code, a.name, a.type
      ORDER BY a.code`,
    [month, branchId],
  );
  const byCode = new Map(rows.rows.map((r) => [r.code, r]));
  const creditBalance = (code: string) => {
    const r = byCode.get(code);
    return r ? int(r.cr) - int(r.dr) : 0;
  };
  const debitBalance = (code: string) => {
    const r = byCode.get(code);
    return r ? int(r.dr) - int(r.cr) : 0;
  };
  const C = ACCOUNT_CODES;
  const sales = creditBalance(C.salesRevenue);
  const service = creditBalance(C.serviceIncome);
  const delivery = creditBalance(C.deliveryIncome);
  const discounts = debitBalance(C.discountsGiven);
  const otherIncome = creditBalance(C.otherIncome);
  const tax = creditBalance(C.taxPayable);
  const netSales = sales + service + delivery - discounts;
  const cogs = debitBalance(C.cogs);
  const riderFees = debitBalance(C.riderFees);
  const expenses = rows.rows
    .filter(
      (r) =>
        r.type === "expense" && r.code !== C.cogs && r.code !== C.riderFees,
    )
    .map((r) => ({
      code: r.code,
      name: r.name,
      amount_paisa: int(r.dr) - int(r.cr),
    }))
    .filter((r) => r.amount_paisa !== 0)
    .sort((a, b) => a.code.localeCompare(b.code));
  const expensesTotal = expenses.reduce((a, r) => a + r.amount_paisa, 0);
  return {
    month,
    branch_id: branchId,
    accounts: rows.rows.map((r) => ({
      code: r.code,
      name: r.name,
      type: r.type,
      debit_paisa: int(r.dr),
      credit_paisa: int(r.cr),
    })),
    sales_revenue_paisa: sales,
    service_income_paisa: service,
    delivery_income_paisa: delivery,
    discounts_paisa: discounts,
    other_income_paisa: otherIncome,
    net_sales_paisa: netSales,
    tax_collected_paisa: tax,
    gross_sales_paisa: netSales + tax,
    cogs_paisa: cogs,
    gross_profit_paisa: netSales - cogs,
    expenses,
    expenses_total_paisa: expensesTotal,
    rider_fees_paisa: riderFees,
    net_profit_paisa:
      netSales + otherIncome - cogs - expensesTotal - riderFees,
  };
}

// ---------------------------------------------------------------------------
// Month-close blockers — the checks NOSH never ran (their books rotted
// because closing was always allowed). Each blocker names the problem
// AND the way out, in the message itself.
// ---------------------------------------------------------------------------
export interface PeriodBlocker {
  kind: "open_session" | "unposted_day" | "unsettled_rider_day" | "open_stock_count";
  message: string;
  details: Record<string, unknown>;
}

export async function computeBlockers(
  client: PoolClient,
  month: string,
  branchId: string | null,
): Promise<PeriodBlocker[]> {
  const start = `${month}-01`;
  const endRes = await client.query<{ d: string }>(
    "SELECT ($1::date + interval '1 month' - interval '1 day')::date::text AS d",
    [start],
  );
  const end = endRes.rows[0].d;
  const blockers: PeriodBlocker[] = [];
  // Range queries bind [start, end, branchId?] — the branch is $3 there.
  const branchClauseAlias = (alias: string) =>
    branchId ? `AND ${alias}.branch_id = $3` : "";
  const paramsRange = branchId ? [start, end, branchId] : [start, end];

  const sessions = await client.query(
    `SELECT s.id, s.branch_id, b.name AS branch_name,
            u.full_name AS cashier_name, s.opened_at::text AS opened_at
       FROM till_sessions s
       JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.opened_by
      WHERE s.status = 'open'
        AND (s.opened_at AT TIME ZONE 'Asia/Karachi')::date
            BETWEEN $1::date AND $2::date
        ${branchClauseAlias("s")}
      ORDER BY s.opened_at`,
    paramsRange,
  );
  for (const s of sessions.rows) {
    blockers.push({
      kind: "open_session",
      message:
        `Till session opened by ${s.cashier_name ?? "a cashier"} at ${s.branch_name} ` +
        `on ${String(s.opened_at).slice(0, 10)} is still open — close the drawer (Z-report) first`,
      details: { session_id: s.id, branch_id: s.branch_id, branch_name: s.branch_name },
    });
  }

  const unposted = await client.query(
    `SELECT DISTINCT o.branch_id, b.name AS branch_name, o.trading_day::text AS trading_day
       FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE o.status = 'paid'
        AND o.trading_day BETWEEN $1::date AND $2::date
        ${branchId ? "AND o.branch_id = $3" : ""}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries e
           WHERE e.source = 'sale_day'
             AND e.source_ref = o.branch_id::text || ':' || o.trading_day::text
             AND NOT EXISTS (SELECT 1 FROM journal_entries r
                              WHERE r.reverses_entry_id = e.id)
        )
      ORDER BY 3, 2`,
    branchId ? [start, end, branchId] : [start, end],
  );
  for (const d of unposted.rows) {
    blockers.push({
      kind: "unposted_day",
      message:
        `${d.branch_name} has paid sales on ${d.trading_day} that are not posted to the books — ` +
        `use Accounting → Post day for that day first`,
      details: { branch_id: d.branch_id, branch_name: d.branch_name, trading_day: d.trading_day },
    });
  }

  const unsettled = await client.query(
    `SELECT DISTINCT a.rider_user_id, u.full_name AS rider_name,
            o.branch_id, b.name AS branch_name, o.trading_day::text AS trading_day
       FROM delivery_assignments a
       JOIN orders o ON o.id = a.order_id
       JOIN branches b ON b.id = o.branch_id
       JOIN users u ON u.id = a.rider_user_id
      WHERE a.status = 'delivered'
        AND o.trading_day BETWEEN $1::date AND $2::date
        ${branchId ? "AND o.branch_id = $3" : ""}
        AND NOT EXISTS (
          SELECT 1 FROM rider_settlements s
           WHERE s.rider_user_id = a.rider_user_id
             AND s.branch_id = o.branch_id
             AND s.trading_day = o.trading_day
        )
      ORDER BY 5, 3`,
    branchId ? [start, end, branchId] : [start, end],
  );
  for (const r of unsettled.rows) {
    blockers.push({
      kind: "unsettled_rider_day",
      message:
        `Rider ${r.rider_name} delivered orders at ${r.branch_name} on ${r.trading_day} ` +
        `but that day is not settled — settle it from Orders → Rider settlements first`,
      details: {
        rider_user_id: r.rider_user_id, rider_name: r.rider_name,
        branch_id: r.branch_id, branch_name: r.branch_name,
        trading_day: r.trading_day,
      },
    });
  }

  // Stock counts DO have a draft state (008: status 'open' until the
  // count is closed and its variance posted), so an unfinished count
  // in the month blocks the close.
  const counts = await client.query(
    `SELECT c.id, c.branch_id, b.name AS branch_name, c.created_at::text AS created_at
       FROM stock_counts c JOIN branches b ON b.id = c.branch_id
      WHERE c.status = 'open'
        AND (c.created_at AT TIME ZONE 'Asia/Karachi')::date
            BETWEEN $1::date AND $2::date
        ${branchClauseAlias("c")}
      ORDER BY c.created_at`,
    paramsRange,
  );
  for (const c of counts.rows) {
    blockers.push({
      kind: "open_stock_count",
      message:
        `A stock count at ${c.branch_name} started on ${String(c.created_at).slice(0, 10)} ` +
        `is still open — finish (close) the count in Inventory so its variance is posted first`,
      details: { count_id: c.id, branch_id: c.branch_id, branch_name: c.branch_name },
    });
  }
  return blockers;
}

// ---------------------------------------------------------------------------
// Khata — computed balances over khata_entries (never a stored number).
// ---------------------------------------------------------------------------
export async function khataBalance(
  client: PoolClient,
  customerId: string,
): Promise<number> {
  const res = await client.query<{ balance: number }>(
    `SELECT COALESCE(sum(CASE WHEN kind = 'due' THEN amount_paisa ELSE -amount_paisa END), 0)::int AS balance
       FROM khata_entries WHERE customer_id = $1`,
    [customerId],
  );
  return int(res.rows[0]?.balance);
}

export async function khataStatement(client: PoolClient, customerId: string) {
  const res = await client.query(
    `SELECT k.*, o.order_number, u.full_name AS created_by_name
       FROM khata_entries k
       LEFT JOIN orders o ON o.id = k.order_id
       LEFT JOIN users u ON u.id = k.created_by
      WHERE k.customer_id = $1
      ORDER BY k.created_at, k.id`,
    [customerId],
  );
  let running = 0;
  const entries = res.rows.map((r) => {
    running += r.kind === "due" ? int(r.amount_paisa) : -int(r.amount_paisa);
    return { ...r, running_balance_paisa: running };
  });
  return { entries, balance_paisa: running };
}
