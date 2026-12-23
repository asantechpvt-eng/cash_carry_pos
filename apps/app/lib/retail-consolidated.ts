// Consolidated reports — pure aggregation (Phase B/D5, spec §3.6).
// Client-safe (no server imports). Every figure here is a plain sum
// of the rows below it, so the chain total is Σ branches by
// construction, and per-department sales tie to the day total by
// construction (the department snapshot on retail_sale_items, D1,
// never depends on a product being re-categorised later).
//
// Profit is the batch-COGS ESTIMATE, as retail does today
// (lib/retail-dashboard.ts grossProfitEstimatePaisa): total − Σ
// (base_qty × the product's CURRENT cost_paisa). It is an estimate
// by definition — 037/036 store no sale-time cost snapshot — and it
// is named as an estimate in the API field and on screen. The
// retail P&L limitation from the Oct 19 gap audit is inherited,
// not fixed here.
//
// Per-branch credit outstanding (the D2 gap): credit sales ARE
// branch-attributable — a credit_sale row carries sale_id, and the
// sale carries branch_id. Payments / openings / adjustments carry
// NO branch (no branch_id on credit_transactions), so they are
// attributed FIFO: a payment settles the customer's OLDEST unpaid
// credit-sale lots first (the same FIFO lib/retail-credit.ts
// computeAging uses), whatever branch those lots sit at. A payment
// that arrives before any lot exists, or exceeds every open lot,
// leaves an UNALLOCATED remainder (negative) so that
// Σ branches + unallocated == the ledger's total outstanding
// EXACTLY — the remainder is reported, never silently dropped or
// guessed at a branch. That is the same attributable-only rule D3
// set for the supplier ledger (see the D5 build notes).

export interface ConsolidatedBranchKpis {
  branch_id: string | null;
  branch_name: string | null;
  bills: number;
  sales_paisa: number;
  /** Gross profit ESTIMATE (see the header note). */
  profit_estimate_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
}

export interface ConsolidatedSaleRow {
  branch_id: string | null;
  branch_name: string | null;
  status: string;
  payment_method: string;
  payment_status?: string | null;
  amount_received_paisa?: number;
  total_paisa: number;
  /** (173, Candela C5) What line returns took back from this sale
   *  (retail_sales.returned_paisa). Optional: rows built without
   *  it read as no return. */
  returned_paisa?: number;
  /** (Dec 3, split clarity) Per-tender legs of a split sale —
   *  each leg lands in its own method bucket (scaled to the
   *  net-of-returns total, like the single-method buckets).
   *  Optional: rows built without it read as no legs. */
  split_legs?: { method: string; amountPaisa: number }[] | null;
}

export interface ConsolidatedSaleItemRow {
  branch_id: string | null;
  base_qty: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  cost_paisa: number;
  line_total_paisa: number;
  /** (173, Candela C5) Base qty already returned from this line
   *  (retail_sale_return_items qty x the line's factor). Optional:
   *  rows built without it read as nothing returned. */
  returned_base_qty?: number;
}

function branchKey(branchId: string | null): string {
  return branchId ?? "";
}

/**
 * Per-branch sales + profit estimate + the chain total, from one
 * row set. Voided sales contribute nothing (they are not completed
 * sales); the chain total is the sum of the branch rows, so the
 * sums tie exactly.
 */
export function summarizeConsolidatedPnL(args: {
  sales: readonly ConsolidatedSaleRow[];
  /** Lines of the COMPLETED sales only, valued at current cost. */
  items: readonly ConsolidatedSaleItemRow[];
  branches: readonly { id: string; name: string }[];
}): {
  per_branch: ConsolidatedBranchKpis[];
  chain: ConsolidatedBranchKpis;
} {
  const byBranch = new Map<string, ConsolidatedBranchKpis>();
  const ensure = (branchId: string | null, branchName: string | null) => {
    const key = branchKey(branchId);
    let row = byBranch.get(key);
    if (!row) {
      row = {
        branch_id: branchId,
        branch_name: branchName,
        bills: 0,
        sales_paisa: 0,
        profit_estimate_paisa: 0,
        cash_paisa: 0,
        card_paisa: 0,
        credit_paisa: 0,
      };
      byBranch.set(key, row);
    }
    return row;
  };
  for (const b of args.branches) ensure(b.id, b.name);
  for (const sale of args.sales) {
    if (sale.status !== "completed") continue;
    const row = ensure(sale.branch_id, sale.branch_name);
    // (173, Candela C5) Sales count NET of line returns — the
    // method buckets are sales-by-method, so each drops by the
    // returned amount of its own sale (unlike the day-close cash
    // truth, which tracks the cash refund as a drawer outflow).
    const netTotal = sale.total_paisa - (sale.returned_paisa ?? 0);
    row.bills += 1;
    row.sales_paisa += netTotal;
    // (Dec 23) UNPAID = credit order khatay mein, Cash mein nahi;
    // PARTIAL cash: received cash, baaki credit.
    if (sale.payment_status === "unpaid" || sale.payment_method === "credit" || sale.payment_method === "udhaar") row.credit_paisa += netTotal;
    else if (sale.payment_method === "cash" && sale.payment_status === "partial") {
      const cashPart = Math.min(Math.max(sale.amount_received_paisa ?? 0, 0), Math.max(netTotal, 0));
      row.cash_paisa += cashPart;
      row.credit_paisa += Math.max(netTotal - cashPart, 0);
    }
    else if (sale.payment_method === "cash") row.cash_paisa += netTotal;
    else if (sale.payment_method === "card") row.card_paisa += netTotal;
    else if (
      sale.payment_method === "split" &&
      sale.split_legs &&
      sale.split_legs.length > 0 &&
      sale.total_paisa > 0
    ) {
      // (Dec 3, split clarity) Each leg into its own bucket,
      // scaled to the net-of-returns total so the buckets tie
      // to sales_paisa exactly (last leg takes the remainder).
      const legs = sale.split_legs;
      let attributed = 0;
      legs.forEach((leg, i) => {
        const net =
          i === legs.length - 1
            ? netTotal - attributed
            : Math.round((leg.amountPaisa * netTotal) / sale.total_paisa);
        attributed += net;
        if (leg.method === "cash") row.cash_paisa += net;
        else if (leg.method === "card") row.card_paisa += net;
        else if (leg.method === "credit") row.credit_paisa += net;
      });
    }
  }
  const costByBranch = new Map<string, number>();
  for (const item of args.items) {
    const key = branchKey(item.branch_id);
    // (173, Candela C5) Returned goods are back in stock, so their
    // cost leaves the COGS estimate too.
    const netQty = Math.max(
      Number(item.base_qty) - Number(item.returned_base_qty ?? 0),
      0,
    );
    costByBranch.set(
      key,
      (costByBranch.get(key) ?? 0) +
        Math.round(netQty * Number(item.cost_paisa)),
    );
  }
  for (const row of byBranch.values()) {
    row.profit_estimate_paisa =
      row.sales_paisa - (costByBranch.get(branchKey(row.branch_id)) ?? 0);
  }
  const chain: ConsolidatedBranchKpis = {
    branch_id: null,
    branch_name: null,
    bills: 0,
    sales_paisa: 0,
    profit_estimate_paisa: 0,
    cash_paisa: 0,
    card_paisa: 0,
    credit_paisa: 0,
  };
  for (const row of byBranch.values()) {
    chain.bills += row.bills;
    chain.sales_paisa += row.sales_paisa;
    chain.profit_estimate_paisa += row.profit_estimate_paisa;
    chain.cash_paisa += row.cash_paisa;
    chain.card_paisa += row.card_paisa;
    chain.credit_paisa += row.credit_paisa;
  }
  const perBranch = [...byBranch.values()].sort((a, b) =>
    (a.branch_name ?? "").localeCompare(b.branch_name ?? ""),
  );
  return { per_branch: perBranch, chain };
}

// ---------------------------------------------------------------------------
// Per-branch stock value
// ---------------------------------------------------------------------------

export interface StockValueBatchRow {
  /** The branch the batch sits at (NULL location = Main Branch —
   *  the caller resolves that before calling, as D3 does). */
  branch_id: string | null;
  branch_name: string | null;
  qty_on_hand: number;
  cost_paisa: number;
}

export interface BranchStockValue {
  branch_id: string | null;
  branch_name: string | null;
  stock_value_paisa: number;
  batch_count: number;
}

/** Σ (qty × batch cost) per branch — the batch's own stored cost,
 *  not the catalog cost, so it matches the stock screen's
 *  stock_value_paisa for the same rows. */
export function stockValueByBranch(
  batches: readonly StockValueBatchRow[],
  branches: readonly { id: string; name: string }[],
): BranchStockValue[] {
  const byBranch = new Map<string, BranchStockValue>();
  for (const b of branches) {
    byBranch.set(b.id, {
      branch_id: b.id,
      branch_name: b.name,
      stock_value_paisa: 0,
      batch_count: 0,
    });
  }
  for (const batch of batches) {
    const key = batch.branch_id ?? "";
    let row = byBranch.get(key);
    if (!row) {
      row = {
        branch_id: batch.branch_id,
        branch_name: batch.branch_name,
        stock_value_paisa: 0,
        batch_count: 0,
      };
      byBranch.set(key, row);
    }
    row.stock_value_paisa += Math.round(
      Number(batch.qty_on_hand) * Number(batch.cost_paisa),
    );
    row.batch_count += 1;
  }
  return [...byBranch.values()].sort((a, b) =>
    (a.branch_name ?? "").localeCompare(b.branch_name ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Per-branch credit outstanding (FIFO attribution, see header)
// ---------------------------------------------------------------------------

export interface CreditAttributionEntry {
  kind: string;
  /** Signed delta (credit_sale / opening / positive adjustment
   *  raise it; payments are stored negative). */
  amount_paisa: number;
  created_at: string | Date;
  /** The branch of the SALE behind a credit_sale row; null for
   *  payments / openings / adjustments (they carry no branch). */
  branch_id: string | null;
  branch_name: string | null;
}

export interface BranchCreditOutstanding {
  branch_id: string | null;
  branch_name: string | null;
  outstanding_paisa: number;
}

export function attributeCreditByBranch(
  entries: readonly CreditAttributionEntry[],
  branches: readonly { id: string; name: string }[],
): {
  per_branch: BranchCreditOutstanding[];
  /** Overpayments with no open lot to settle (negative or zero) —
   *  reported, never dropped, so the tie below holds exactly. */
  unallocated_paisa: number;
  /** The ledger's total outstanding (SUM of every entry). */
  total_outstanding_paisa: number;
} {
  const sorted = [...entries].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  interface Lot {
    branchId: string | null;
    branchName: string | null;
    remaining: number;
  }
  const lots: Lot[] = [];
  let unallocated = 0;
  for (const entry of sorted) {
    const amount = Number(entry.amount_paisa);
    if (amount > 0) {
      lots.push({
        branchId: entry.branch_id,
        branchName: entry.branch_name,
        remaining: amount,
      });
    } else if (amount < 0) {
      let credit = -amount;
      for (const lot of lots) {
        if (credit <= 0) break;
        const take = Math.min(lot.remaining, credit);
        lot.remaining -= take;
        credit -= take;
      }
      unallocated -= credit;
    }
  }
  const byBranch = new Map<string, BranchCreditOutstanding>();
  for (const b of branches) {
    byBranch.set(b.id, {
      branch_id: b.id,
      branch_name: b.name,
      outstanding_paisa: 0,
    });
  }
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    const key = lot.branchId ?? "";
    let row = byBranch.get(key);
    if (!row) {
      row = {
        branch_id: lot.branchId,
        branch_name: lot.branchName,
        outstanding_paisa: 0,
      };
      byBranch.set(key, row);
    }
    row.outstanding_paisa += lot.remaining;
  }
  const total = entries.reduce((s, e) => s + Number(e.amount_paisa), 0);
  const perBranch = [...byBranch.values()].sort((a, b) =>
    (a.branch_name ?? "").localeCompare(b.branch_name ?? ""),
  );
  return { per_branch: perBranch, unallocated_paisa: unallocated, total_outstanding_paisa: total };
}

// ---------------------------------------------------------------------------
// Per-department sales + profit
// ---------------------------------------------------------------------------

export interface DepartmentSaleItemRow {
  department_id: string | null;
  department_name: string | null;
  base_qty: number;
  cost_paisa: number;
  line_total_paisa: number;
}

export interface DepartmentSalesCard {
  department_id: string | null;
  department_name: string;
  sales_paisa: number;
  cost_paisa: number;
  /** Sales − cost at CURRENT product cost (the same estimate rule
   *  as the consolidated P&L). */
  profit_estimate_paisa: number;
}

export const GENERAL_DEPARTMENT_LABEL = "General";

/**
 * Per-department sales + profit from the COMPLETED sales' lines
 * (department_id is the D1 snapshot on retail_sale_items). Σ
 * departments == Σ line totals by construction — the tie the D5
 * acceptance checks.
 */
export function summarizeDepartmentSales(
  items: readonly DepartmentSaleItemRow[],
): { departments: DepartmentSalesCard[]; total_sales_paisa: number } {
  const byDept = new Map<string, DepartmentSalesCard>();
  let total = 0;
  for (const item of items) {
    const key = item.department_id ?? "";
    let row = byDept.get(key);
    if (!row) {
      row = {
        department_id: item.department_id,
        department_name:
          item.department_name ?? GENERAL_DEPARTMENT_LABEL,
        sales_paisa: 0,
        cost_paisa: 0,
        profit_estimate_paisa: 0,
      };
      byDept.set(key, row);
    }
    row.sales_paisa += item.line_total_paisa;
    row.cost_paisa += Math.round(
      Number(item.base_qty) * Number(item.cost_paisa),
    );
    total += item.line_total_paisa;
  }
  for (const row of byDept.values()) {
    row.profit_estimate_paisa = row.sales_paisa - row.cost_paisa;
  }
  const departments = [...byDept.values()].sort(
    (a, b) => b.sales_paisa - a.sales_paisa || a.department_name.localeCompare(b.department_name),
  );
  return { departments, total_sales_paisa: total };
}

// ---------------------------------------------------------------------------
// Expiry alerts per branch
// ---------------------------------------------------------------------------

export interface ExpiryBatchRow {
  branch_id: string | null;
  branch_name: string | null;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
}

export interface BranchExpiryAlert {
  branch_id: string | null;
  branch_name: string | null;
  expired_paisa: number;
  expiring_soon_paisa: number;
}

/** Expired (expiry < today) vs expiring soon (today … today+days),
 *  valued at batch cost, per branch. Batches with no expiry date
 *  and batches with no stock never alert. */
export function expiryAlertsByBranch(
  batches: readonly ExpiryBatchRow[],
  branches: readonly { id: string; name: string }[],
  today: string,
  withinDays = 30,
): BranchExpiryAlert[] {
  const soon = new Date(`${today}T00:00:00Z`).getTime() + withinDays * 86_400_000;
  const byBranch = new Map<string, BranchExpiryAlert>();
  for (const b of branches) {
    byBranch.set(b.id, {
      branch_id: b.id,
      branch_name: b.name,
      expired_paisa: 0,
      expiring_soon_paisa: 0,
    });
  }
  for (const batch of batches) {
    if (!batch.expiry_date || Number(batch.qty_on_hand) <= 0) continue;
    const key = batch.branch_id ?? "";
    let row = byBranch.get(key);
    if (!row) {
      row = {
        branch_id: batch.branch_id,
        branch_name: batch.branch_name,
        expired_paisa: 0,
        expiring_soon_paisa: 0,
      };
      byBranch.set(key, row);
    }
    const value = Math.round(
      Number(batch.qty_on_hand) * Number(batch.cost_paisa),
    );
    const at = Date.parse(`${batch.expiry_date}T00:00:00Z`);
    if (Number.isNaN(at)) continue;
    if (at < Date.parse(`${today}T00:00:00Z`)) row.expired_paisa += value;
    else if (at <= soon) row.expiring_soon_paisa += value;
  }
  return [...byBranch.values()].sort((a, b) =>
    (a.branch_name ?? "").localeCompare(b.branch_name ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Export filters (branch + department, D5)
// ---------------------------------------------------------------------------

export interface ExportFilterRow {
  branch_id: string | null;
  /** Department ids on the row (a sale's lines, a product's
   *  department, …) — empty means "General" (no department). */
  department_ids: readonly (string | null)[];
}

export function exportRowMatchesBranch(
  row: ExportFilterRow,
  branchId: string | null,
): boolean {
  if (branchId === null) return true;
  return row.branch_id === branchId;
}

export function exportRowMatchesDepartment(
  row: ExportFilterRow,
  departmentId: string | null,
): boolean {
  if (departmentId === null) return true;
  if (departmentId === "general") return row.department_ids.includes(null);
  return row.department_ids.includes(departmentId);
}

export function filterExportRows<T extends ExportFilterRow>(
  rows: readonly T[],
  filter: { branchId?: string | null; departmentId?: string | null },
): T[] {
  const branchId = filter.branchId ?? null;
  const departmentId = filter.departmentId ?? null;
  return rows.filter(
    (r) =>
      exportRowMatchesBranch(r, branchId) &&
      exportRowMatchesDepartment(r, departmentId),
  );
}
