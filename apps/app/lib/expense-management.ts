// Complete expense management (Train 36B, migration 074) — the
// DATABASE halves behind the /expenses screen and the live Owner
// P&L. The pure rules (totals composition, the salary attribution
// rule, draft resolution, category seeding data) live in
// lib/expense-management-core.ts and are re-exported here so API
// routes import one module.
//
// The invariants this module keeps:
//   * ONE expense store (the `expenses` table), ONE write path
//     (POST /api/accounting/expenses → lib/expenses.ts). Nothing
//     here writes an expense row.
//   * Stock purchases AUTO = the period's purchase value from the
//     stock_movements ledger via stockInOutReport — the same source
//     the Inventory "Stock in & out" card folds, so figures tie.
//   * Salaries AUTO = total_net of FINALIZED salary_sheets whose
//     month lies fully inside the period (core's monthFullyWithin,
//     applied in SQL below with the identical bounds).
//   * Category seeding is idempotent per tenant and never renames,
//     duplicates or removes an existing category; design names the
//     platform already covers ("Electricity & Utilities" via
//     "Utilities", "Maintenance & Repair" via "Repairs &
//     Maintenance", "Other" via "Miscellaneous") are not duplicated.
import type { PoolClient } from "pg";
import { accountIdByCode, ensureChartOfAccounts } from "@/lib/accounting";
import { stockInOutReport, type PeriodFilters } from "@/lib/inventory";
import type { PaidFrom } from "@/lib/expenses";
import {
  EXPENSE_SEED_CATEGORIES,
  isAutoCategory,
  resolveDraft,
  type RecurringDraft,
  type RecurringTemplateLike,
} from "@/lib/expense-management-core";

export * from "@/lib/expense-management-core";

// ---------------------------------------------------------------------------
// Category seeding
// ---------------------------------------------------------------------------

/** Idempotently seed the design's starter categories for a tenant.
 *  Runs ensureChartOfAccounts first (the platform's own system
 *  categories land there), then adds only the names still missing. */
export async function ensureExpenseCategories(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  await ensureChartOfAccounts(client, tenantId);
  const existing = await client.query<{ name: string }>(
    "SELECT name FROM expense_categories",
  );
  const present = new Set(existing.rows.map((r) => r.name.trim().toLowerCase()));
  for (const seed of EXPENSE_SEED_CATEGORIES) {
    if (seed.coveredBy.some((n) => present.has(n.trim().toLowerCase()))) {
      continue;
    }
    let accountId: string | null = null;
    if (seed.accountCode) {
      accountId = await accountIdByCode(client, seed.accountCode);
    }
    if (!accountId) {
      // Fresh expense account, the categories POST's own mechanism:
      // next free 5xxx code below 5100, starting after the seeded
      // 5000–5050 block.
      const next = await client.query<{ code: string }>(
        `SELECT COALESCE(max(code::int), 5059) + 1 AS code
           FROM accounts
          WHERE type = 'expense' AND code ~ '^5[0-9]{3}$' AND code::int < 5100`,
      );
      const acc = await client.query(
        `INSERT INTO accounts (tenant_id, code, name, type, is_system)
         VALUES ($1, $2, $3, 'expense', false) RETURNING id`,
        [tenantId, String(next.rows[0].code), `${seed.name} Expense`],
      );
      accountId = acc.rows[0].id as string;
    }
    await client.query(
      `INSERT INTO expense_categories (tenant_id, name, account_id, is_system)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, name) DO NOTHING`,
      [tenantId, seed.name, accountId, seed.system],
    );
    present.add(seed.name.trim().toLowerCase());
  }
}

export interface ExpenseCategoryView {
  id: string;
  name: string;
  is_system: boolean;
  is_active: boolean;
  auto: boolean;
}

export async function listExpenseCategories(
  client: PoolClient,
): Promise<ExpenseCategoryView[]> {
  const res = await client.query<{
    id: string; name: string; is_system: boolean; is_active: boolean;
  }>(
    `SELECT id, name, is_system, is_active FROM expense_categories
      ORDER BY is_active DESC, name`,
  );
  return res.rows.map((r) => ({ ...r, auto: isAutoCategory(r) }));
}

// ---------------------------------------------------------------------------
// Period figures
// ---------------------------------------------------------------------------

export interface ManualExpenseRow {
  id: string;
  branch_id: string;
  branch_name: string;
  category_id: string;
  category_name: string;
  amount_paisa: number;
  expense_date: string;
  note: string | null;
  status: string;
  paid_from: PaidFrom;
  created_by_name: string;
  /** True when the row sits in an AUTO category: it is real money
   *  out and stays listed, but the totals exclude it (the AUTO line
   *  for its category already carries that money). */
  auto_category: boolean;
  [key: string]: unknown;
}

export interface ManualExpensesResult {
  rows: ManualExpenseRow[];
  /** Σ active rows NOT in an AUTO category (within the filters). */
  total_paisa: number;
  /** Period totals per category (AUTO categories excluded), desc. */
  by_category: { category_id: string; name: string; total_paisa: number; count: number }[];
}

export async function manualExpenses(
  client: PoolClient,
  f: { from: string; to: string; categoryId?: string | null },
): Promise<ManualExpensesResult> {
  const res = await client.query(
    `SELECT e.id, e.branch_id, b.name AS branch_name, e.category_id,
            c.name AS category_name, c.is_system AS category_is_system,
            e.amount_paisa, e.expense_date::text AS expense_date, e.note,
            e.status, e.paid_from, u.full_name AS created_by_name
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       JOIN expense_categories c ON c.id = e.category_id
       JOIN users u ON u.id = e.created_by
      WHERE e.expense_date >= $1::date AND e.expense_date <= $2::date
      ORDER BY e.expense_date DESC, e.created_at DESC
      LIMIT 500`,
    [f.from, f.to],
  );
  const all = res.rows as (ManualExpenseRow & { category_is_system: boolean })[];
  const rowsAll: ManualExpenseRow[] = all.map((r) => ({
    ...r,
    auto_category: isAutoCategory({
      name: r.category_name,
      is_system: r.category_is_system,
    }),
  }));
  const rows = f.categoryId
    ? rowsAll.filter((r) => r.category_id === f.categoryId)
    : rowsAll;
  const countable = rowsAll.filter((r) => r.status === "active" && !r.auto_category);
  const byCat = new Map<string, { category_id: string; name: string; total_paisa: number; count: number }>();
  for (const r of countable) {
    const cur = byCat.get(r.category_id) ?? {
      category_id: r.category_id, name: r.category_name, total_paisa: 0, count: 0,
    };
    cur.total_paisa += r.amount_paisa;
    cur.count += 1;
    byCat.set(r.category_id, cur);
  }
  return {
    rows,
    total_paisa: countable
      .filter((r) => !f.categoryId || r.category_id === f.categoryId)
      .reduce((a, r) => a + r.amount_paisa, 0),
    by_category: [...byCat.values()].sort((a, b) => b.total_paisa - a.total_paisa),
  };
}

/** Stock purchases AUTO figure: the period's purchase value from
 *  the stock ledger, folded by stockInOutReport — the exact source
 *  (and period semantics) of the Inventory "Stock in & out" card.
 *  Net of any purchase-side outflow (a supplier return recorded as a
 *  negative purchase lands on the out side under the same label). */
export async function stockPurchasesPaisa(
  client: PoolClient,
  f: PeriodFilters,
): Promise<number> {
  const report = await stockInOutReport(client, f);
  let total = 0;
  for (const b of report.breakdown) {
    if (b.label !== "Purchases") continue;
    total += b.side === "in" ? b.value_paisa : -b.value_paisa;
  }
  return total;
}

export interface SalarySheetFigure {
  id: string;
  period: string;
  branch_id: string | null;
  total_net_paisa: number;
}

export interface SalariesResult {
  total_paisa: number;
  sheets: SalarySheetFigure[];
}

/** Salaries AUTO figure: finalized salary sheets whose month lies
 *  FULLY inside the period (core's monthFullyWithin, expressed in
 *  SQL with identical bounds). Draft sheets never count — only a
 *  finalized sheet is a committed figure. */
export async function finalizedSalaries(
  client: PoolClient,
  from: string,
  to: string,
): Promise<SalariesResult> {
  const res = await client.query<SalarySheetFigure>(
    `SELECT id, period, branch_id, total_net_paisa
       FROM salary_sheets
      WHERE status = 'finalized'
        AND (period || '-01')::date >= $1::date
        AND ((period || '-01')::date + interval '1 month' - interval '1 day')::date <= $2::date
      ORDER BY period`,
    [from, to],
  );
  return {
    total_paisa: res.rows.reduce((a, r) => a + r.total_net_paisa, 0),
    sheets: res.rows,
  };
}

// ---------------------------------------------------------------------------
// Recurring templates + drafts
// ---------------------------------------------------------------------------

export async function listRecurringTemplates(
  client: PoolClient,
): Promise<(RecurringTemplateLike & { branch_name: string })[]> {
  const res = await client.query(
    `SELECT t.id, t.branch_id, b.name AS branch_name, t.category_id,
            c.name AS category_name, t.amount_paisa, t.day_of_month,
            t.note, t.paid_from, t.is_active, t.created_at
       FROM expense_recurring_templates t
       JOIN branches b ON b.id = t.branch_id
       JOIN expense_categories c ON c.id = t.category_id
      ORDER BY t.is_active DESC, t.day_of_month, c.name`,
  );
  return res.rows as (RecurringTemplateLike & { branch_name: string })[];
}

/** The drafts due right now: computed lazily on read (no cron, no
 *  stored draft rows until one is resolved). `today` must come from
 *  the canonical trading-day helper — never a hand-rolled boundary. */
export async function dueRecurringDrafts(
  client: PoolClient,
  today: string,
): Promise<RecurringDraft[]> {
  const templates = await listRecurringTemplates(client);
  if (templates.length === 0) return [];
  const month = today.slice(0, 7);
  const res = await client.query<{ template_id: string }>(
    `SELECT template_id FROM expense_recurring_drafts WHERE month = $1`,
    [month],
  );
  const resolvedByTemplate = new Map<string, Set<string>>();
  for (const r of res.rows) {
    resolvedByTemplate.set(r.template_id, new Set([month]));
  }
  const drafts: RecurringDraft[] = [];
  for (const t of templates) {
    const d = resolveDraft(
      t,
      today,
      resolvedByTemplate.get(t.id) ?? new Set<string>(),
    );
    if (d) drafts.push(d);
  }
  return drafts;
}
