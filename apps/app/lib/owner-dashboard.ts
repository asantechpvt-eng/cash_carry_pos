// Owner Finance Suite — the owner's cross-branch money view
// (read-only analytics; NO migration, no writes). Every number is
// produced by an EXISTING canonical source — this module defines no
// sales, cost or expense math of its own:
//
//   Gross sales / Discounts / Refunds / Net sales / Orders / Avg ticket
//     lib/reports.ts dailySales() — the same stored engine figures
//     the Daily Sales report and the platform console show
//     (net = gross − refunds; avg ticket = gross / paid orders).
//     "Gross before discounts" is gross + discounts: a bill's stored
//     grand total already nets its discount, so the pre-discount bill
//     value is the sum of those two canonical outputs — and
//     Gross-before-discounts − Discounts − Refunds = Net, exactly.
//   Stock used (COGS)
//     lib/inventory.ts cogsReport().cogs_paisa — the recipe-driven
//     stock ledger, valued at the cost of the day. The journal's own
//     COGS account (5100) is the day-posting mirror of this figure and
//     is therefore EXCLUDED from every expense line below — counting
//     both would double-count the same consumption.
//   Operating expenses / Payroll / Rider fees
//     The Accounting journal, grouped by account, with the account
//     classification of lib/accounting.ts plReport(): lines on
//     accounts of type 'expense', split into —
//       operating: every expense account EXCEPT 5100 (COGS, above),
//         5200 (rider fees) and 5300 (salaries);
//       payroll: account 5300 ONLY. Salary sheets post exactly one
//         journal entry when finalized (Dr 5300 / Cr 2040 for the
//         sheet's net total, dated at the salary period's end) — so
//         the journal IS the canonical payroll record, and the
//         plReport expense filter (which excludes only 5100/5200)
//         already contains it. Taking payroll from the journal and
//         out of operating expenses counts it exactly ONCE; summing
//         salary_sheets as well would double it.
//       rider fees: account 5200 ONLY (the same line plReport shows
//         separately in its net profit).
//     Reversed entries and their reversals both live in the journal
//     and net to zero, exactly as in the P&L. For a full calendar
//     month: operating + payroll here equals plReport's
//     expenses_total_paisa for the same branch scope, and the rider
//     line equals plReport's rider_fees_paisa.
//   Net profit (estimated)
//     Net sales − Stock used − Operating expenses − Payroll − Rider
//     fees. An ESTIMATE by construction (recipe-based COGS; sales are
//     the tax-inclusive till totals) and labelled as such everywhere.
//   Cash & bank balances / cash flow
//     The journal's money accounts — Cash (1000), Card Clearing
//     (1010), Other Clearing (1020): balance = Σ(debit − credit) over
//     every entry dated on or before the period end; the daily series
//     is Σ debit (in) / Σ credit (out) per journal entry_date. A
//     trading day's sales reach these accounts when the day is posted
//     in Accounting (the posting is dated with its trading day);
//     money that was never posted is not in these balances — the page
//     says so. No other source exists for "the books" — this is the
//     journal, grouped, nothing re-derived.
//
// Period semantics: sales and stock use TRADING days (the
// Asia/Karachi calendar date — the dailySales / cogsReport definitions);
// journal figures use the journal entry_date (a calendar date, the
// P&L's own grain). Preset bounds are computed in SQL on the Karachi
// calendar, mirroring lib/platform-stats.ts bounds().
//
// Comparison: every preset is also computed for the immediately
// preceding equal-length window (same computation, tenant-wide) so
// the page can show Δ Rs / Δ % without a second definition.
//
// The combined figures are BUILT by summing the per-branch rows (plus
// the unassigned journal scope), so the comparison table's total row
// equals the sum of its rows by construction, not by a second query
// that could drift.

import type { PoolClient } from "pg";
import { ACCOUNT_CODES } from "@/lib/accounting";
import { cogsReport } from "@/lib/inventory";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import { ownerKhataOutstanding } from "@/lib/owner-khata";
import { listEmployees, outstandingAdvancePaisa } from "@/lib/payroll";
import { dailySales, type ReportFilters } from "@/lib/reports";
import { outstandingSelfOrderPaisa } from "@/lib/staff-self-orders";
import {
  summarizeStaffSalaries,
  type StaffSalariesSummary,
} from "@/lib/staff-salaries";

export type OwnerPeriodPreset = "today" | "week" | "month" | "custom";

export interface OwnerFigures {
  /** Σ grand_total of paid bills — the bills' totals AFTER discounts. */
  gross_paisa: number;
  /** gross + discounts — the bills' value before discounts were given. */
  gross_before_discounts_paisa: number;
  discounts_paisa: number;
  refunds_paisa: number;
  /** gross − refunds — the Daily Sales report's net, verbatim. */
  net_paisa: number;
  orders: number;
  avg_ticket_paisa: number;
  /** Recipe COGS (cogsReport) — never the journal 5100 mirror. */
  consumption_paisa: number;
  /** Journal expense accounts except 5100/5200/5300. */
  opex_paisa: number;
  /** Journal account 5300 (finalized salary sheets). */
  payroll_paisa: number;
  /** Journal account 5200. */
  rider_fees_paisa: number;
  /** opex + payroll + rider fees — every journal expense except COGS. */
  expenses_paisa: number;
  /** net − stock used. */
  gross_profit_paisa: number;
  /** net − stock used − expenses (which includes payroll + rider). */
  estimated_profit_paisa: number;
}

export interface OwnerBranchFigures extends OwnerFigures {
  branch_id: string;
  branch_name: string;
  is_active: boolean;
}

export interface OwnerExpenseAccount {
  code: string;
  name: string;
  amount_paisa: number;
}

export interface OwnerBalance {
  code: string;
  name: string;
  balance_paisa: number;
}

export interface OwnerCashFlowDay {
  /** Journal entry_date (calendar date). */
  day: string;
  in_paisa: number;
  out_paisa: number;
}

export interface OwnerDayPoint {
  trading_day: string;
  net_sales_paisa: number;
  cogs_paisa: number;
  gross_profit_paisa: number;
}

export interface OwnerDashboardData {
  period: { preset: OwnerPeriodPreset; from: string; to: string };
  branches: OwnerBranchFigures[];
  /** Journal expenses in the period whose entry carries no branch
   *  (e.g. a tenant-wide salary sheet). Included in `combined`. */
  unassigned_expenses_paisa: number;
  unassigned: {
    opex_paisa: number;
    payroll_paisa: number;
    rider_fees_paisa: number;
    expenses_paisa: number;
  };
  combined: OwnerFigures;
  /** Combined operating-expense detail by account (payroll and rider
   *  fees are separate P&L lines, never in this list). */
  opex_accounts: OwnerExpenseAccount[];
  /** Staff Salaries (Accounting Dashboard): the running staff-cost
   *  picture — per-staff monthly salary (employee_profiles, via
   *  listEmployees) and open advance balance (outstandingAdvancePaisa,
   *  the FIFO figure salary sheets settle). Salaries and advances are
   *  NOT period-bound (current committed amounts / owed as of now);
   *  the one period-bound figure in the section is each rider's
   *  delivery fees earned (rider_settlements snapshots in [from,to],
   *  display only — never summed with the journal rider-fees line).
   *  The period's POSTED salary cost is the P&L payroll line above
   *  (journal 5300), which is where period truth lives. The section
   *  also carries each staff member's self-order dues
   *  (outstandingSelfOrderPaisa — the FIFO balance the next salary
   *  sheet settles after advances) and the owner's personal khata
   *  outstanding (ownerKhataOutstanding — the same figure My Khata
   *  shows), both owed-as-of-now like the advances. */
  staff_salaries: StaffSalariesSummary;
  /** Money-account balances as of the period's last day. */
  balances: { as_of: string; accounts: OwnerBalance[]; total_paisa: number };
  /** Money in/out per journal entry_date over the money accounts. */
  cash_flow: OwnerCashFlowDay[];
  /** Per-trading-day net sales + gross profit for the chart; null
   *  when the window is longer than DAILY_MAX_DAYS. */
  daily: OwnerDayPoint[] | null;
  /** The immediately preceding equal-length window, tenant-wide. */
  previous: {
    period: { from: string; to: string };
    combined: OwnerFigures;
  };
}

const DAILY_MAX_DAYS = 92;

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// ---------------------------------------------------------------------------
// Calendar helpers — plain 'YYYY-MM-DD' arithmetic in UTC, so no
// timezone can shift a date. Inputs are Karachi calendar dates
// produced by SQL; only whole-day offsets are ever applied.
// ---------------------------------------------------------------------------
function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function daysInclusive(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

function enumerateDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ---------------------------------------------------------------------------
// Preset bounds (unchanged semantics from the original dashboard).
// ---------------------------------------------------------------------------
interface Bounds {
  today: string;
  weekFrom: string;
  monthFrom: string;
}

async function bounds(client: PoolClient): Promise<Bounds> {
  const res = await client.query<{
    today: string; week_from: string; month_from: string;
  }>(
    `SELECT (${TRADING_DAY_SQL})::text AS today,
            LEAST(
              date_trunc('week', (now() AT TIME ZONE 'Asia/Karachi'))::date,
              (${TRADING_DAY_SQL})
            )::text AS week_from,
            LEAST(
              date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date,
              (${TRADING_DAY_SQL})
            )::text AS month_from`,
  );
  const r = res.rows[0];
  return { today: r.today, weekFrom: r.week_from, monthFrom: r.month_from };
}

// ---------------------------------------------------------------------------
// Journal expense split — plReport's account classification, grouped.
// `scope` picks the branch slice: one branch, the branch-less
// (unassigned) entries, or everything. The fragment is one of three
// constants built here — never request input.
// ---------------------------------------------------------------------------
interface ExpenseSplit {
  opex_accounts: OwnerExpenseAccount[];
  opex_paisa: number;
  payroll_paisa: number;
  rider_fees_paisa: number;
  expenses_paisa: number;
}

async function journalExpenseSplit(
  client: PoolClient,
  from: string,
  to: string,
  scope: { kind: "branch"; branchId: string } | { kind: "unassigned" } | { kind: "all" },
): Promise<ExpenseSplit> {
  const values: unknown[] = [from, to];
  let branchClause = "";
  if (scope.kind === "branch") {
    values.push(scope.branchId);
    branchClause = `AND e.branch_id = $${values.length}`;
  } else if (scope.kind === "unassigned") {
    branchClause = "AND e.branch_id IS NULL";
  }
  const res = await client.query<{ code: string; name: string; amount: number }>(
    `SELECT a.code, a.name,
            COALESCE(sum(l.debit_paisa - l.credit_paisa), 0)::int AS amount
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id
       JOIN accounts a ON a.id = l.account_id
      WHERE a.type = 'expense'
        AND e.entry_date >= $1::date
        AND e.entry_date <= $2::date
        ${branchClause}
      GROUP BY a.code, a.name
      ORDER BY a.code`,
    values,
  );
  const split: ExpenseSplit = {
    opex_accounts: [],
    opex_paisa: 0,
    payroll_paisa: 0,
    rider_fees_paisa: 0,
    expenses_paisa: 0,
  };
  for (const r of res.rows) {
    const amount = int(r.amount);
    if (r.code === ACCOUNT_CODES.cogs) {
      // The day-posting mirror of cogsReport — the P&L's COGS line is
      // the recipe figure, so the journal's is never added anywhere.
      continue;
    }
    if (r.code === ACCOUNT_CODES.riderFees) {
      split.rider_fees_paisa += amount;
    } else if (r.code === ACCOUNT_CODES.salaryExpense) {
      split.payroll_paisa += amount;
    } else {
      split.opex_paisa += amount;
      if (amount !== 0) {
        split.opex_accounts.push({ code: r.code, name: r.name, amount_paisa: amount });
      }
    }
  }
  split.expenses_paisa =
    split.opex_paisa + split.payroll_paisa + split.rider_fees_paisa;
  return split;
}

/** Merge per-scope splits into the combined split (the branch rows +
 *  unassigned), so the combined P&L detail is the rows' own sum. */
function mergeSplits(splits: ExpenseSplit[]): ExpenseSplit {
  const byCode = new Map<string, OwnerExpenseAccount>();
  const out: ExpenseSplit = {
    opex_accounts: [],
    opex_paisa: 0,
    payroll_paisa: 0,
    rider_fees_paisa: 0,
    expenses_paisa: 0,
  };
  for (const s of splits) {
    out.opex_paisa += s.opex_paisa;
    out.payroll_paisa += s.payroll_paisa;
    out.rider_fees_paisa += s.rider_fees_paisa;
    for (const a of s.opex_accounts) {
      const cur = byCode.get(a.code);
      if (cur) cur.amount_paisa += a.amount_paisa;
      else byCode.set(a.code, { ...a });
    }
  }
  out.opex_accounts = [...byCode.values()]
    .filter((a) => a.amount_paisa !== 0)
    .sort((a, b) => a.code.localeCompare(b.code));
  out.expenses_paisa =
    out.opex_paisa + out.payroll_paisa + out.rider_fees_paisa;
  return out;
}

// ---------------------------------------------------------------------------
// Figure assembly — one place where parts become an OwnerFigures, so
// the current window, the branch rows and the comparison window can
// never drift apart.
// ---------------------------------------------------------------------------
function assembleFigures(parts: {
  gross: number;
  discounts: number;
  refunds: number;
  orders: number;
  consumption: number;
  split: ExpenseSplit;
}): OwnerFigures {
  const net = parts.gross - parts.refunds;
  const expenses = parts.split.expenses_paisa;
  return {
    gross_paisa: parts.gross,
    gross_before_discounts_paisa: parts.gross + parts.discounts,
    discounts_paisa: parts.discounts,
    refunds_paisa: parts.refunds,
    net_paisa: net,
    orders: parts.orders,
    avg_ticket_paisa:
      parts.orders > 0 ? Math.round(parts.gross / parts.orders) : 0,
    consumption_paisa: parts.consumption,
    opex_paisa: parts.split.opex_paisa,
    payroll_paisa: parts.split.payroll_paisa,
    rider_fees_paisa: parts.split.rider_fees_paisa,
    expenses_paisa: expenses,
    gross_profit_paisa: net - parts.consumption,
    estimated_profit_paisa: net - parts.consumption - expenses,
  };
}

const filters = (
  from: string,
  to: string,
  branchId: string | null,
): ReportFilters => ({ from, to, branchId, cashierId: null });

/** Sum a dailySales result into its period parts (platform-stats
 *  sumDays pattern, extended to carry the discount component). */
function sumSalesDays(
  sales: Awaited<ReturnType<typeof dailySales>>,
): { gross: number; discounts: number; refunds: number; orders: number } {
  let gross = 0;
  let discounts = 0;
  let refunds = 0;
  let orders = 0;
  for (const d of sales.days) {
    gross += d.totals.gross_paisa;
    discounts += d.totals.discount_paisa;
    refunds += d.totals.refunds_paisa;
    orders += d.totals.orders;
  }
  return { gross, discounts, refunds, orders };
}

/** Tenant-wide figures for one window (used for the comparison
 *  window, where no branch table is displayed). */
async function tenantWideFigures(
  client: PoolClient,
  from: string,
  to: string,
): Promise<OwnerFigures> {
  const sales = await dailySales(client, filters(from, to, null));
  const cogs = await cogsReport(client, { from, to, branchId: null });
  const split = await journalExpenseSplit(client, from, to, { kind: "all" });
  return assembleFigures({
    ...sumSalesDays(sales),
    consumption: cogs.cogs_paisa,
    split,
  });
}

// ---------------------------------------------------------------------------
// Money accounts — balances as of a date + daily in/out, straight
// from the journal (see the header for the provenance and the one
// honest caveat: unposted money is not in the books).
// ---------------------------------------------------------------------------
const MONEY_CODES: string[] = [
  ACCOUNT_CODES.cash,
  ACCOUNT_CODES.cardClearing,
  ACCOUNT_CODES.otherClearing,
];
const MONEY_DEFAULT_NAMES: Record<string, string> = {
  [ACCOUNT_CODES.cash]: "Cash",
  [ACCOUNT_CODES.cardClearing]: "Card Clearing",
  [ACCOUNT_CODES.otherClearing]: "Other Clearing",
};

async function moneyBalances(
  client: PoolClient,
  asOf: string,
): Promise<OwnerDashboardData["balances"]> {
  const res = await client.query<{ code: string; name: string; balance: number }>(
    `SELECT a.code, a.name,
            COALESCE(sum(l.debit_paisa - l.credit_paisa)
              FILTER (WHERE e.entry_date <= $2::date), 0)::int AS balance
       FROM accounts a
       LEFT JOIN journal_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries e ON e.id = l.entry_id
      WHERE a.code = ANY($1::text[])
      GROUP BY a.code, a.name
      ORDER BY a.code`,
    [MONEY_CODES, asOf],
  );
  const byCode = new Map(res.rows.map((r) => [r.code, r]));
  const accounts = MONEY_CODES.map((code) => ({
    code,
    name: byCode.get(code)?.name ?? MONEY_DEFAULT_NAMES[code],
    balance_paisa: int(byCode.get(code)?.balance),
  }));
  return {
    as_of: asOf,
    accounts,
    total_paisa: accounts.reduce((a, b) => a + b.balance_paisa, 0),
  };
}

async function moneyCashFlow(
  client: PoolClient,
  from: string,
  to: string,
): Promise<OwnerCashFlowDay[]> {
  const res = await client.query<{ day: string; in_p: number; out_p: number }>(
    `SELECT e.entry_date::text AS day,
            COALESCE(sum(l.debit_paisa), 0)::int AS in_p,
            COALESCE(sum(l.credit_paisa), 0)::int AS out_p
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id
       JOIN accounts a ON a.id = l.account_id
      WHERE a.code = ANY($1::text[])
        AND e.entry_date >= $2::date
        AND e.entry_date <= $3::date
      GROUP BY 1
      ORDER BY 1`,
    [MONEY_CODES, from, to],
  );
  const byDay = new Map(
    res.rows.map((r) => [r.day, { in_paisa: int(r.in_p), out_paisa: int(r.out_p) }]),
  );
  return enumerateDays(from, to).map((day) => ({
    day,
    in_paisa: byDay.get(day)?.in_paisa ?? 0,
    out_paisa: byDay.get(day)?.out_paisa ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Daily chart series — net sales per trading day (dailySales) and
// stock used per trading day (cogsReport per day), so gross profit
// per day = net − COGS with both halves canonical. Daily NET profit
// is deliberately NOT charted: journal expenses are dated by their
// posting date (a salary sheet lands on its period's last day), so a
// daily expense split would pretend a precision the books don't have.
// ---------------------------------------------------------------------------
async function dailySeries(
  client: PoolClient,
  from: string,
  to: string,
): Promise<OwnerDayPoint[] | null> {
  if (daysInclusive(from, to) > DAILY_MAX_DAYS) return null;
  const sales = await dailySales(client, filters(from, to, null));
  const netByDay = new Map(
    sales.days.map((d) => [d.trading_day, d.totals.net_paisa]),
  );
  const out: OwnerDayPoint[] = [];
  for (const day of enumerateDays(from, to)) {
    const cogs = await cogsReport(client, { from: day, to: day, branchId: null });
    const net = netByDay.get(day) ?? 0;
    out.push({
      trading_day: day,
      net_sales_paisa: net,
      cogs_paisa: cogs.cogs_paisa,
      gross_profit_paisa: net - cogs.cogs_paisa,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The suite.
// ---------------------------------------------------------------------------
export async function ownerDashboard(
  client: PoolClient,
  preset: OwnerPeriodPreset,
  custom: { from: string; to: string } | null,
): Promise<OwnerDashboardData> {
  let from: string;
  let to: string;
  if (preset === "custom") {
    if (!custom) throw new Error("custom period requires from/to");
    from = custom.from;
    to = custom.to;
  } else {
    const b = await bounds(client);
    to = b.today;
    from = preset === "today" ? b.today : preset === "week" ? b.weekFrom : b.monthFrom;
  }

  const branchRes = await client.query<{
    id: string; name: string; is_active: boolean;
  }>("SELECT id, name, is_active FROM branches ORDER BY name");
  const branchList = branchRes.rows.map((r) => ({
    id: r.id,
    name: r.name,
    isActive: r.is_active !== false,
  }));

  const branches: OwnerBranchFigures[] = [];
  const scopeSplits: ExpenseSplit[] = [];
  for (const b of branchList) {
    const sales = await dailySales(client, filters(from, to, b.id));
    const cogs = await cogsReport(client, { from, to, branchId: b.id });
    const split = await journalExpenseSplit(client, from, to, {
      kind: "branch",
      branchId: b.id,
    });
    scopeSplits.push(split);
    branches.push({
      branch_id: b.id,
      branch_name: b.name,
      is_active: b.isActive,
      ...assembleFigures({
        ...sumSalesDays(sales),
        consumption: cogs.cogs_paisa,
        split,
      }),
    });
  }

  const unassignedSplit = await journalExpenseSplit(client, from, to, {
    kind: "unassigned",
  });
  scopeSplits.push(unassignedSplit);
  const combinedSplit = mergeSplits(scopeSplits);

  // Combined = the sum of the branch rows (+ the unassigned journal
  // scope), so the table total can never disagree with its own rows.
  const combined = assembleFigures({
    gross: branches.reduce((a, b) => a + b.gross_paisa, 0),
    discounts: branches.reduce((a, b) => a + b.discounts_paisa, 0),
    refunds: branches.reduce((a, b) => a + b.refunds_paisa, 0),
    orders: branches.reduce((a, b) => a + b.orders, 0),
    consumption: branches.reduce((a, b) => a + b.consumption_paisa, 0),
    split: combinedSplit,
  });

  // Comparison window: the equal-length span immediately before.
  const span = daysInclusive(from, to);
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(from, -span);
  const previousCombined = await tenantWideFigures(client, prevFrom, prevTo);

  const balances = await moneyBalances(client, to);
  const cashFlow = await moneyCashFlow(client, from, to);
  const daily = await dailySeries(client, from, to);

  // Staff Salaries section — canonical payroll reads only (see the
  // OwnerDashboardData field note). One FIFO pass per staff member;
  // tenant staff counts are small, and this keeps the balance the
  // exact figure a salary sheet would settle.
  const employeeRows = await listEmployees(client);
  const outstanding = new Map<string, number>();
  const selfOrderDues = new Map<string, number>();
  for (const e of employeeRows) {
    const userId = String(e.user_id);
    outstanding.set(userId, await outstandingAdvancePaisa(client, userId));
    selfOrderDues.set(userId, await outstandingSelfOrderPaisa(client, userId));
  }
  // The owner's own khata — the canonical balance (SUM of the
  // khata entries), exactly what My Khata shows the owner.
  const khataOutstanding = await ownerKhataOutstanding(client);
  // Rider fees earned in the period — straight from the immutable
  // rider_settlements snapshots (all branches; this section is a
  // tenant-wide people picture like the salaries themselves). Shown
  // per rider on the dashboard only; never summed with the journal
  // rider-fees line above (that line IS these settlements, posted).
  const feeRows = await client.query<{ rider_user_id: string; fees: string | number }>(
    `SELECT rider_user_id,
            COALESCE(sum(fees_earned_paisa), 0)::bigint AS fees
       FROM rider_settlements
      WHERE trading_day >= $1::date AND trading_day <= $2::date
      GROUP BY rider_user_id`,
    [from, to],
  );
  const riderFees = new Map<string, number>(
    feeRows.rows.map((r) => [String(r.rider_user_id), int(r.fees)]),
  );
  // Bonuses belong to a salary MONTH (payroll_adjustments kind
  // 'bonus') — the month containing the period's end is the salary
  // month this dashboard is looking at. The exact rows the month's
  // sheet will add as its Bonus line (inside its one Dr 5300 post).
  const bonusPeriod = to.slice(0, 7);
  const bonusRows = await client.query<{ user_id: string; total: string | number }>(
    `SELECT user_id, COALESCE(sum(amount_paisa), 0)::bigint AS total
       FROM payroll_adjustments
      WHERE kind = 'bonus' AND period = $1
      GROUP BY user_id`,
    [bonusPeriod],
  );
  const bonuses = new Map<string, number>(
    bonusRows.rows.map((r) => [String(r.user_id), int(r.total)]),
  );
  const staffSalaries = summarizeStaffSalaries(
    employeeRows as Record<string, unknown>[],
    outstanding,
    riderFees,
    bonuses,
    bonusPeriod,
    selfOrderDues,
    khataOutstanding,
  );

  return {
    period: { preset, from, to },
    branches,
    unassigned_expenses_paisa: unassignedSplit.expenses_paisa,
    unassigned: {
      opex_paisa: unassignedSplit.opex_paisa,
      payroll_paisa: unassignedSplit.payroll_paisa,
      rider_fees_paisa: unassignedSplit.rider_fees_paisa,
      expenses_paisa: unassignedSplit.expenses_paisa,
    },
    combined,
    opex_accounts: combinedSplit.opex_accounts,
    staff_salaries: staffSalaries,
    balances,
    cash_flow: cashFlow,
    daily,
    previous: {
      period: { from: prevFrom, to: prevTo },
      combined: previousCombined,
    },
  };
}
