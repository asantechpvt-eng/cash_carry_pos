// DB access for the retail Reports A-suite (Candela C6, 175).
// All queries run inside the caller's withTenant transaction, so
// RLS confines every read to the caller's tenant. The pure rules
// (ageing, grouping, statement arithmetic) live in
// lib/retail-reports-a-suite.ts; this module only moves rows and
// shapes them for the API.
//
// Date rule (same as day-close and the sales report): a sale
// belongs to the range by its created_at in Asia/Karachi, never by
// UTC — a Karachi evening is already tomorrow in UTC.
import type { PoolClient } from "pg";
import {
  ageCustomerReceivable,
  buildIncomeStatement,
  combineReceivablePayable,
  groupCardSalesByBank,
  summarizeBankDays,
  summarizeInventoryWorth,
  summarizeReceivableByGroup,
  type BankMovementRow,
  type CardBankRow,
  type IncomeStatementFigures,
  type ReceivableGroupSummary,
} from "@/lib/retail-reports-a-suite";
import {
  summarizeCustomerLedger,
  type RangeBounds,
} from "@/lib/retail-ledgers";
import { fetchSupplierLedger } from "@/lib/retail-supplier-ledger-store";
import { fetchRetailExpenses } from "@/lib/retail-expenses-store";
import { fetchManualProfits } from "@/lib/retail-manual-profits-store";
import { CARD_BANK_ID_SQL, CARD_BANK_NAME_SQL } from "@/lib/retail-banks";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const PKT_DATE = `(s.created_at AT TIME ZONE 'Asia/Karachi')::date`;

// ---------------------------------------------------------------------------
// Shared: every active customer with their credit entries
// ---------------------------------------------------------------------------

export interface CustomerCreditEntries {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  credit_limit_paisa: number;
  /** (185, Candela completion T2) The customer's group — A-05's
   *  group-wise outstanding reads it. */
  group_name: string | null;
  entries: { kind: string; amount_paisa: number; created_at: string }[];
}

export async function fetchCustomerCreditEntries(
  client: PoolClient,
): Promise<CustomerCreditEntries[]> {
  const customers = await client.query(
    `SELECT id, name, phone, customer_type, credit_limit_paisa, group_name
       FROM customers
      WHERE merged_into_id IS NULL AND is_active = true
      ORDER BY name`,
  );
  const ids = customers.rows.map((r) => r.id as string);
  const byCustomer = new Map<string, CustomerCreditEntries["entries"]>();
  if (ids.length > 0) {
    const res = await client.query(
      `SELECT customer_id, kind, amount_paisa, created_at
         FROM credit_transactions
        WHERE customer_id = ANY($1)
        ORDER BY created_at, id`,
      [ids],
    );
    for (const row of res.rows) {
      const list = byCustomer.get(row.customer_id as string) ?? [];
      list.push({
        kind: row.kind as string,
        amount_paisa: num(row.amount_paisa),
        created_at: row.created_at as string,
      });
      byCustomer.set(row.customer_id as string, list);
    }
  }
  return customers.rows.map((c) => ({
    id: c.id as string,
    name: c.name as string,
    phone: c.phone as string,
    customer_type: c.customer_type as string,
    credit_limit_paisa: num(c.credit_limit_paisa),
    group_name: (c.group_name as string | null) ?? null,
    entries: byCustomer.get(c.id as string) ?? [],
  }));
}

// ---------------------------------------------------------------------------
// A-25 — Customer ageing
// ---------------------------------------------------------------------------

export interface CustomerAgeingRow {
  id: string;
  name: string;
  phone: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  buckets: { key: string; label: string; amountPaisa: number }[];
  last_payment_at: string | null;
}

export async function fetchCustomerAgeing(
  client: PoolClient,
  asOf: Date,
): Promise<{ rows: CustomerAgeingRow[]; totals: { outstanding_paisa: number; buckets: { key: string; label: string; amountPaisa: number }[] } }> {
  const customers = await fetchCustomerCreditEntries(client);
  const rows: CustomerAgeingRow[] = [];
  const bucketTotals = new Map<string, { key: string; label: string; amountPaisa: number }>();
  let outstandingTotal = 0;
  for (const c of customers) {
    const aged = ageCustomerReceivable(c.entries, asOf);
    if (aged.totalPaisa <= 0 && aged.buckets.every((b) => b.amountPaisa === 0)) {
      // A customer with no open balance ages to nothing — they do
      // not belong on an ageing report (the ledger screen still
      // lists them; this report is only what is owed).
      continue;
    }
    let lastPayment: string | null = null;
    for (const e of c.entries) {
      if (e.kind === "payment" && (!lastPayment || e.created_at > lastPayment)) {
        lastPayment = e.created_at;
      }
    }
    rows.push({
      id: c.id,
      name: c.name,
      phone: c.phone,
      credit_limit_paisa: c.credit_limit_paisa,
      outstanding_paisa: aged.totalPaisa,
      buckets: aged.buckets,
      last_payment_at: lastPayment,
    });
    outstandingTotal += aged.totalPaisa;
    for (const b of aged.buckets) {
      const t = bucketTotals.get(b.key) ?? { key: b.key, label: b.label, amountPaisa: 0 };
      t.amountPaisa += b.amountPaisa;
      bucketTotals.set(b.key, t);
    }
  }
  rows.sort((a, b) => b.outstanding_paisa - a.outstanding_paisa || a.name.localeCompare(b.name));
  return {
    rows,
    totals: {
      outstanding_paisa: outstandingTotal,
      buckets: [...bucketTotals.values()],
    },
  };
}

// ---------------------------------------------------------------------------
// A-22 / A-26 — Card sales by bank (single-method + split legs)
// ---------------------------------------------------------------------------

export async function fetchCardBankLegs(
  client: PoolClient,
  from: string,
  to: string,
): Promise<ReturnType<typeof groupCardSalesByBank>> {
  const res = await client.query(
    `SELECT (${PKT_DATE})::text AS date,
            CASE WHEN s.payment_method = 'card'
                 THEN COALESCE(${CARD_BANK_ID_SQL}, s.payment_bank_id)
                 ELSE s.payment_bank_id END AS bank_id,
            CASE WHEN s.payment_method = 'card'
                 THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name)
                 ELSE b.name END AS bank_name,
            s.payment_method AS method,
            s.total_paisa AS amount_paisa,
            1 AS bills
       FROM retail_sales s
       LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
      WHERE s.status = 'completed'
        AND s.payment_method IN ('card', 'bank_transfer')
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
      UNION ALL
     -- Split legs are stored as the sale store's SplitLeg JSON
     -- (camelCase: paymentBankId / amountPaisa — see retail-sale.ts).
     -- Reading snake_case keys here returns NULL for every leg, so
     -- split card legs silently vanished from the reports (drive
     -- C6-5: a Rs 180 card leg to C6 UBL was missing from A-22/A-26
     -- and A-27). Do NOT "normalise" these keys.
     SELECT (${PKT_DATE})::text AS date,
            CASE WHEN leg->>'method' = 'card'
                 THEN COALESCE(${CARD_BANK_ID_SQL}, (leg->>'paymentBankId')::uuid)
                 ELSE (leg->>'paymentBankId')::uuid END AS bank_id,
            CASE WHEN leg->>'method' = 'card'
                 THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name)
                 ELSE b.name END AS bank_name,
            leg->>'method' AS method,
            (leg->>'amountPaisa')::bigint AS amount_paisa,
            1 AS bills
       FROM retail_sales s,
            jsonb_array_elements(s.split_legs) AS leg
       LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
      WHERE s.status = 'completed'
        AND s.payment_method = 'split'
        AND leg->>'method' IN ('card', 'bank_transfer')
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date`,
    [from, to],
  );
  const rows: CardBankRow[] = res.rows.map((r) => ({
    date: r.date as string,
    bank_id: (r.bank_id as string | null) ?? null,
    bank_name: (r.bank_name as string | null) ?? null,
    method: r.method as "card" | "bank_transfer",
    amount_paisa: num(r.amount_paisa),
    bills: num(r.bills),
  }));
  return groupCardSalesByBank(rows);
}

// ---------------------------------------------------------------------------
// A-27 — Day-wise bank summary (card + transfer + deposits)
// ---------------------------------------------------------------------------

export async function fetchBankSummary(
  client: PoolClient,
  from: string,
  to: string,
): Promise<ReturnType<typeof summarizeBankDays>> {
  const legs = await client.query(
    `SELECT (${PKT_DATE})::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, s.payment_bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card' AS kind,
            s.total_paisa AS amount_paisa
       FROM retail_sales s
       LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
      WHERE s.status = 'completed'
        AND s.payment_method = 'card'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
      UNION ALL
     SELECT (${PKT_DATE})::text AS date,
            s.payment_bank_id AS bank_id,
            b.name AS bank_name,
            'bank_transfer' AS kind,
            s.total_paisa AS amount_paisa
       FROM retail_sales s
       LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
      WHERE s.status = 'completed'
        AND s.payment_method = 'bank_transfer'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
      UNION ALL
     -- Split legs: camelCase keys, same note as fetchCardBankLegs
     -- above — paymentBankId / amountPaisa, never snake_case.
     SELECT (${PKT_DATE})::text AS date,
            CASE WHEN leg->>'method' = 'card'
                 THEN COALESCE(${CARD_BANK_ID_SQL}, (leg->>'paymentBankId')::uuid)
                 ELSE (leg->>'paymentBankId')::uuid END AS bank_id,
            CASE WHEN leg->>'method' = 'card'
                 THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name)
                 ELSE b.name END AS bank_name,
            leg->>'method' AS kind,
            (leg->>'amountPaisa')::bigint AS amount_paisa
       FROM retail_sales s,
            jsonb_array_elements(s.split_legs) AS leg
       LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
      WHERE s.status = 'completed'
        AND s.payment_method = 'split'
        AND leg->>'method' IN ('card', 'bank_transfer')
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
      UNION ALL
     SELECT m.business_date::text AS date,
            m.bank_id AS bank_id,
            b.name AS bank_name,
            'deposit' AS kind,
            m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'bank_deposit'
        AND m.business_date >= $1::date AND m.business_date <= $2::date
      UNION ALL
     -- (213) Supplier paid from bank: OUT (negative).
     SELECT ((t.created_at AT TIME ZONE 'Asia/Karachi')::date)::text AS date,
            t.bank_id, b.name AS bank_name,
            'supplier_payment' AS kind, t.amount_paisa
       FROM supplier_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method IN ('bank_transfer','cheque')
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
      UNION ALL
     -- (218) Supplier paid by card: OUT of the Card Bank, shown in
     -- the Card section — never merged into the bank figures.
     SELECT ((t.created_at AT TIME ZONE 'Asia/Karachi')::date)::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_supplier_payment' AS kind, t.amount_paisa
       FROM supplier_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method = 'card'
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
      UNION ALL
     -- (218) Customer khata receipt by card: IN to the Card Bank.
     SELECT ((t.created_at AT TIME ZONE 'Asia/Karachi')::date)::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_customer_receipt' AS kind, -t.amount_paisa AS amount_paisa
       FROM credit_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method = 'card'
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
      UNION ALL
     -- (213) Customer khata receipt into bank: IN.
     SELECT ((t.created_at AT TIME ZONE 'Asia/Karachi')::date)::text AS date,
            t.bank_id, b.name AS bank_name,
            'customer_receipt' AS kind, -t.amount_paisa AS amount_paisa
       FROM credit_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method IN ('bank_transfer','cheque')
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (t.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
      UNION ALL
     -- (219) Expense paid from bank: OUT, clearly mentioned.
     SELECT e.expense_date::text AS date,
            e.bank_id, b.name AS bank_name,
            'expense_payment' AS kind, -e.amount_paisa AS amount_paisa
       FROM expenses e
       LEFT JOIN retail_banks b ON b.id = e.bank_id
      WHERE e.status = 'active' AND e.paid_from = 'bank'
        AND e.expense_date >= $1::date AND e.expense_date <= $2::date
      UNION ALL
     -- (219) Expense paid by card: OUT of the Card Bank.
     SELECT e.expense_date::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, e.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_expense_payment' AS kind, -e.amount_paisa AS amount_paisa
       FROM expenses e
       LEFT JOIN retail_banks b ON b.id = e.bank_id
      WHERE e.status = 'active' AND e.paid_from = 'card'
        AND e.expense_date >= $1::date AND e.expense_date <= $2::date`,
    [from, to],
  );
  const rows: BankMovementRow[] = legs.rows.map((r) => ({
    date: r.date as string,
    bank_id: (r.bank_id as string | null) ?? null,
    bank_name: (r.bank_name as string | null) ?? null,
    kind: r.kind as BankMovementRow["kind"],
    amount_paisa: num(r.amount_paisa),
  }));
  return summarizeBankDays(rows);
}

// ---------------------------------------------------------------------------
// A-01 — Income statement figures
// ---------------------------------------------------------------------------

export async function fetchIncomeStatement(
  client: PoolClient,
  from: string,
  to: string,
): Promise<{ figures: IncomeStatementFigures; statement: ReturnType<typeof buildIncomeStatement> }> {
  const sales = await client.query(
    `SELECT COUNT(*)::bigint AS bills,
            COALESCE(SUM(subtotal_paisa), 0) AS gross_paisa,
            COALESCE(SUM(discount_paisa), 0) AS discount_paisa,
            COALESCE(SUM(scheme_discount_paisa), 0) AS scheme_discount_paisa,
            COALESCE(SUM(loyalty_redeem_paisa), 0) AS loyalty_redeem_paisa,
            COALESCE(SUM(returned_paisa), 0) AS returns_paisa,
            COALESCE(SUM(tax_paisa), 0) AS tax_paisa,
            COALESCE(SUM(receipt_adjustment_paisa), 0) AS adjustments_paisa
       FROM retail_sales s
      WHERE s.status = 'completed'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date`,
    [from, to],
  );
  const cogs = await client.query(
    `SELECT COALESCE(ROUND(SUM(sb.qty * COALESCE(sb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_paisa
       FROM retail_sale_batches sb
       JOIN retail_sale_items i ON i.id = sb.sale_item_id
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN stock_batches b ON b.id = sb.batch_id
      WHERE s.status = 'completed'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date`,
    [from, to],
  );
  const cogsReturned = await client.query(
    `SELECT COALESCE(ROUND(SUM(rb.qty * COALESCE(rb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_returned_paisa
       FROM retail_sale_return_batches rb
       JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
       JOIN retail_sale_returns r ON r.id = ri.return_id
       JOIN retail_sales s ON s.id = r.sale_id
       LEFT JOIN stock_batches b ON b.id = rb.batch_id
      WHERE s.status = 'completed'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date`,
    [from, to],
  );
  const expenses = await fetchRetailExpenses(client, { from, to });
  const manualProfits = await fetchManualProfits(client, { from, to });
  const s = sales.rows[0];
  const figures: IncomeStatementFigures = {
    bills: num(s.bills),
    gross_paisa: num(s.gross_paisa),
    discount_paisa: num(s.discount_paisa),
    scheme_discount_paisa: num(s.scheme_discount_paisa),
    loyalty_redeem_paisa: num(s.loyalty_redeem_paisa),
    returns_paisa: num(s.returns_paisa),
    tax_paisa: num(s.tax_paisa),
    adjustments_paisa: num(s.adjustments_paisa),
    cogs_paisa: num(cogs.rows[0]?.cogs_paisa),
    cogs_returned_paisa: num(cogsReturned.rows[0]?.cogs_returned_paisa),
    expenses_by_category: expenses.by_category.map((e) => ({
      category: e.category,
      total_paisa: e.total_paisa,
    })),
    manual_profits_paisa: manualProfits.reduce((sum, m) => sum + m.amount_paisa, 0),
  };
  return { figures, statement: buildIncomeStatement(figures) };
}

// ---------------------------------------------------------------------------
// A-02 — Net inventory worth
// ---------------------------------------------------------------------------

export async function fetchInventoryWorth(
  client: PoolClient,
): Promise<ReturnType<typeof summarizeInventoryWorth>> {
  const res = await client.query(
    `SELECT p.id AS product_id, p.sku, p.name, p.base_unit AS unit,
            COALESCE(SUM(b.qty_on_hand), 0) AS qty_on_hand,
            COALESCE(SUM(b.qty_on_hand * b.cost_paisa), 0) AS cost_value_paisa,
            COALESCE(p.retail_price_paisa, 0) AS retail_price_paisa
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id AND b.qty_on_hand > 0
      WHERE p.is_active = true
      GROUP BY p.id, p.sku, p.name, p.base_unit, p.retail_price_paisa
     HAVING COALESCE(SUM(b.qty_on_hand), 0) > 0
      ORDER BY p.name`,
  );
  return summarizeInventoryWorth(
    res.rows.map((r) => ({
      product_id: r.product_id as string,
      name: r.name as string,
      sku: r.sku as string,
      unit: r.unit as string,
      qty_on_hand: num(r.qty_on_hand),
      cost_value_paisa: Math.round(num(r.cost_value_paisa)),
      retail_price_paisa: num(r.retail_price_paisa),
    })),
  );
}

// ---------------------------------------------------------------------------
// A-05 — Combined receivable / payable
// ---------------------------------------------------------------------------

export interface ReceivablePayableRow {
  id: string;
  name: string;
  phone: string;
  billed_paisa: number;
  paid_paisa: number;
  outstanding_paisa: number;
  /** (185) Customer group (customers only; suppliers carry null). */
  group_name: string | null;
}

export async function fetchReceivablePayable(
  client: PoolClient,
  from: string,
  to: string,
): Promise<{
  customers: ReceivablePayableRow[];
  suppliers: ReceivablePayableRow[];
  /** (185) Group-wise receivable subtotals over the same rows. */
  customer_groups: ReceivableGroupSummary[];
  receivable_paisa: number;
  payable_paisa: number;
  net_position_paisa: number;
}> {
  // The range is inclusive on both ends (the reports use from/to
  // dates); the ledger bounds are [from, to) — so the upper bound
  // is the day AFTER `to`.
  const bounds: RangeBounds = {
    from: new Date(`${from}T00:00:00Z`),
    to: new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000),
  };
  const customers = await fetchCustomerCreditEntries(client);
  const customerRows: ReceivablePayableRow[] = [];
  let receivable = 0;
  for (const c of customers) {
    const summary = summarizeCustomerLedger(c.entries, bounds);
    if (summary.remainingBalancePaisa === 0 && summary.totalBilledPaisa === 0 && summary.manualPaidPaisa === 0) {
      continue;
    }
    receivable += summary.remainingBalancePaisa;
    customerRows.push({
      id: c.id,
      name: c.name,
      phone: c.phone,
      billed_paisa: summary.totalBilledPaisa,
      paid_paisa: summary.manualPaidPaisa,
      outstanding_paisa: summary.remainingBalancePaisa,
      group_name: c.group_name,
    });
  }
  customerRows.sort((a, b) => b.outstanding_paisa - a.outstanding_paisa || a.name.localeCompare(b.name));
  const supplierRows = await fetchSupplierLedger(client, bounds);
  const supplierOut: ReceivablePayableRow[] = [];
  let payable = 0;
  for (const s of supplierRows) {
    const remaining = s.summary.remainingBalancePaisa;
    if (remaining === 0 && s.summary.totalPaisa === 0 && s.summary.manualPaidPaisa === 0) {
      continue;
    }
    payable += remaining;
    supplierOut.push({
      id: s.id,
      name: s.name,
      phone: s.phone,
      billed_paisa: s.summary.totalPaisa,
      paid_paisa: s.summary.manualPaidPaisa,
      outstanding_paisa: remaining,
      group_name: null,
    });
  }
  supplierOut.sort((a, b) => b.outstanding_paisa - a.outstanding_paisa || a.name.localeCompare(b.name));
  return {
    customers: customerRows,
    suppliers: supplierOut,
    customer_groups: summarizeReceivableByGroup(customerRows),
    receivable_paisa: receivable,
    payable_paisa: payable,
    net_position_paisa: combineReceivablePayable({
      receivable_paisa: receivable,
      payable_paisa: payable,
    }).net_position_paisa,
  };
}
