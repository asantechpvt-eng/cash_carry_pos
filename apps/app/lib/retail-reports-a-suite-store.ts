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
import {
  CASH_EXTRA_SOURCE_PREFIX,
  CASH_SHORTAGE_CATEGORY,
} from "@/lib/retail-cash-variance-hit";
import { CARD_BANK_ID_SQL, CARD_BANK_NAME_SQL } from "@/lib/retail-banks";
import { businessShiftDateSql, shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const PKT_DATE = shiftDateSql("s.created_at");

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
  // (Mix audit Dec 17, B2) Branch lock: bound staff see only
  // their branch's credit entries (sale branch, else the entry's
  // own branch stamp; legacy unstamped entries stay owner-only
  // chain figures, never counted in two branches). Null = all.
  branchId: string | null = null,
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
      `SELECT t.customer_id, t.kind, t.amount_paisa, t.created_at
         FROM credit_transactions t
         LEFT JOIN retail_sales s ON s.id = t.sale_id
        WHERE t.customer_id = ANY($1)
          AND ($2::uuid IS NULL
               OR COALESCE(s.branch_id, t.branch_id) = $2)
        ORDER BY t.created_at, t.id`,
      [ids, branchId],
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
  branchId: string | null = null,
): Promise<{ rows: CustomerAgeingRow[]; totals: { outstanding_paisa: number; buckets: { key: string; label: string; amountPaisa: number }[] } }> {
  const customers = await fetchCustomerCreditEntries(client, branchId);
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
  branchId: string | null = null,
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
        AND ($3::uuid IS NULL OR s.branch_id = $3)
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
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)`,
    [from, to, branchId],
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
  branchId: string | null = null,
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
        AND ($3::uuid IS NULL OR s.branch_id = $3)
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
        AND ($3::uuid IS NULL OR s.branch_id = $3)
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
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      UNION ALL
     -- (Dec 12, owner: "receiving amount not count in report")
     -- Receiving by Bank Transfer: IN to the named bank. Was
     -- missing entirely — the bank balance included it (A-21 did
     -- too) but this summary showed nothing for it.
     SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
            m.bank_id AS bank_id,
            b.name AS bank_name,
            'receiving_bank_transfer' AS kind,
            m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'receiving' AND m.payment_method = 'bank_transfer'
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)
      UNION ALL
     -- (Dec 12) Receiving by Card: IN to the Card Bank, same
     -- channel split as card sales — never merged into bank money.
     SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'receiving_card' AS kind,
            m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'receiving' AND m.payment_method = 'card'
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)
      UNION ALL
     SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
            m.bank_id AS bank_id,
            b.name AS bank_name,
            'deposit' AS kind,
            m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'bank_deposit'
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)
      UNION ALL
     -- (213) Supplier paid from bank: OUT (negative).
     SELECT ${shiftDateSql("t.created_at")}::text AS date,
            t.bank_id, b.name AS bank_name,
            'supplier_payment' AS kind, t.amount_paisa
       FROM supplier_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method IN ('bank_transfer','cheque')
        AND ${shiftDateSql("t.created_at")} >= $1::date
        AND ${shiftDateSql("t.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      UNION ALL
     -- (218) Supplier paid by card: OUT of the Card Bank, shown in
     -- the Card section — never merged into the bank figures.
     SELECT ${shiftDateSql("t.created_at")}::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_supplier_payment' AS kind, t.amount_paisa
       FROM supplier_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method = 'card'
        AND ${shiftDateSql("t.created_at")} >= $1::date
        AND ${shiftDateSql("t.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      UNION ALL
     -- (218) Customer khata receipt by card: IN to the Card Bank.
     SELECT ${shiftDateSql("t.created_at")}::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_customer_receipt' AS kind, -t.amount_paisa AS amount_paisa
       FROM credit_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method = 'card'
        AND ${shiftDateSql("t.created_at")} >= $1::date
        AND ${shiftDateSql("t.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      UNION ALL
     -- (213) Customer khata receipt into bank: IN.
     SELECT ${shiftDateSql("t.created_at")}::text AS date,
            t.bank_id, b.name AS bank_name,
            'customer_receipt' AS kind, -t.amount_paisa AS amount_paisa
       FROM credit_transactions t
       LEFT JOIN retail_banks b ON b.id = t.bank_id
      WHERE t.kind = 'payment'
        AND t.payment_method IN ('bank_transfer','cheque')
        AND ${shiftDateSql("t.created_at")} >= $1::date
        AND ${shiftDateSql("t.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      UNION ALL
     -- (219) Expense paid from bank: OUT, clearly mentioned.
     SELECT e.expense_date::text AS date,
            e.bank_id, b.name AS bank_name,
            'expense_payment' AS kind, -e.amount_paisa AS amount_paisa
       FROM expenses e
       LEFT JOIN retail_banks b ON b.id = e.bank_id
      WHERE e.status = 'active' AND e.paid_from = 'bank'
        AND e.expense_date >= $1::date AND e.expense_date <= $2::date
        AND ($3::uuid IS NULL OR e.branch_id = $3)
      UNION ALL
     -- (219) Expense paid by card: OUT of the Card Bank.
     SELECT e.expense_date::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, e.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_expense_payment' AS kind, -e.amount_paisa AS amount_paisa
       FROM expenses e
       LEFT JOIN retail_banks b ON b.id = e.bank_id
      WHERE e.status = 'active' AND e.paid_from = 'card'
        AND e.expense_date >= $1::date AND e.expense_date <= $2::date
        AND ($3::uuid IS NULL OR e.branch_id = $3)
      UNION ALL
     -- (Mix4 B) Head Office paid by Bank Transfer: OUT of the
     -- named bank. fetchBankBalances already deducted it; A-27
     -- showed nothing, so the report never tied to the balance.
     SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
            m.bank_id AS bank_id,
            b.name AS bank_name,
            'head_office_payment' AS kind,
            -m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'owner_cash_out' AND m.payment_method = 'bank_transfer'
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)
      UNION ALL
     -- (Mix4 B) Head Office paid by Card: OUT of the Card Bank.
     SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
            COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) AS bank_id,
            COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
            'card_head_office_payment' AS kind,
            -m.amount_paisa AS amount_paisa
       FROM retail_cash_movements m
       LEFT JOIN retail_banks b ON b.id = m.bank_id
      WHERE m.kind = 'owner_cash_out' AND m.payment_method = 'card'
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)`,
    [from, to, branchId],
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
  branchId: string | null = null,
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
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)`,
    [from, to, branchId],
  );
  const cogs = await client.query(
    `SELECT COALESCE(ROUND(SUM(sb.qty * COALESCE(sb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_paisa
       FROM retail_sale_batches sb
       JOIN retail_sale_items i ON i.id = sb.sale_item_id
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN stock_batches b ON b.id = sb.batch_id
      WHERE s.status = 'completed'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)`,
    [from, to, branchId],
  );
  const cogsReturned = await client.query(
    `SELECT COALESCE(ROUND(SUM(rb.qty * COALESCE(rb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_returned_paisa
       FROM retail_sale_return_batches rb
       JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
       JOIN retail_sale_returns r ON r.id = ri.return_id
       JOIN retail_sales s ON s.id = r.sale_id
       LEFT JOIN stock_batches b ON b.id = rb.batch_id
      WHERE s.status = 'completed'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)`,
    [from, to, branchId],
  );
  const expenses = await fetchRetailExpenses(client, { from, to, branchId });
  const manualProfits = await fetchManualProfits(client, { from, to }, branchId);
  // Stock audit variance (A-01): finalized stock counts only —
  // count_variance rows are written only at count finalize, and
  // audit_variance rows only when an Audit Stock line is applied
  // — both are the same audit result through the two count flows,
  // so BOTH reason codes count here. A query on count_variance
  // alone would miss every variance the owner enters through the
  // Audit Stock screen. Valued at batch cost: the adjustment's
  // own batch when it names one, else the product's earliest-expiry
  // batch (the batch a removal draws from first), else the
  // product's catalog cost. Shortage (negative delta) is a loss,
  // surplus (positive delta) is a gain; the signed net feeds A-01.
  // Standalone adjustments (damage, expiry, theft, correction, …)
  // are NOT counted here — only the audit.
  const audit = await client.query(
    `SELECT COALESCE(SUM(ROUND(a.qty_delta * COALESCE(b.cost_paisa, pb.cost_paisa, p.cost_paisa))), 0) AS variance_paisa,
            COALESCE(SUM(CASE WHEN a.qty_delta < 0 THEN ROUND(-a.qty_delta * COALESCE(b.cost_paisa, pb.cost_paisa, p.cost_paisa)) ELSE 0 END), 0) AS shortage_paisa,
            COALESCE(SUM(CASE WHEN a.qty_delta > 0 THEN ROUND(a.qty_delta * COALESCE(b.cost_paisa, pb.cost_paisa, p.cost_paisa)) ELSE 0 END), 0) AS surplus_paisa
       FROM retail_stock_adjustments a
       JOIN products p ON p.id = a.product_id
       LEFT JOIN stock_batches b ON b.id = a.batch_id
       LEFT JOIN LATERAL (
         SELECT cost_paisa FROM stock_batches
          WHERE product_id = a.product_id
          ORDER BY expiry_date NULLS LAST, created_at ASC
          LIMIT 1
       ) pb ON true
      WHERE a.reason_code IN ('count_variance', 'audit_variance')
        AND (a.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (a.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date
        AND ($3::uuid IS NULL OR EXISTS (
              SELECT 1 FROM stock_locations l
               WHERE l.id = b.location_id AND l.branch_id = $3))`,
    [from, to, branchId],
  );
  // (Dec 12, owner: "receiving amount not count in report") Till
  // receiving credited to an INCOME head is income on A-01 — the
  // journal already credits the head and Account Heads already show
  // it, but the statement never read it, so net income understated
  // it. Head Office receiving credits Owner's Equity (code 3000, type
  // equity) and is excluded by the type filter; a NULL head is the
  // pre-225 default Other Income (4040), also income. Cancelled
  // receivings are gone from retail_cash_movements (DELETE posts a
  // reversal journal and removes the row), so they net to zero here
  // exactly like they do in Account Heads. Same head exclusion as
  // the receiving-type list (4000/4030/4020 are never receiving
  // types). Business (shift) date, like Day Close.
  const receivingIncome = await client.query(
    `SELECT COALESCE(SUM(m.amount_paisa), 0) AS receiving_income_paisa
       FROM retail_cash_movements m
       LEFT JOIN accounts a ON a.id = m.account_head_id
      WHERE m.kind = 'receiving'
        AND m.source_cash_count_id IS NULL
        AND (a.id IS NULL OR (a.type = 'income' AND a.code NOT IN ('4000', '4030', '4020')))
        AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)`,
    [from, to, branchId],
  );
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
    stock_audit_variance_paisa: num(audit.rows[0]?.variance_paisa),
    stock_audit_shortage_paisa: num(audit.rows[0]?.shortage_paisa),
    stock_audit_surplus_paisa: num(audit.rows[0]?.surplus_paisa),
    // Cash Shortage / Cash Extra are breakouts of figures A-01
    // already carries: the shortage is the "Cash Shortage"
    // category inside expenses_by_category, the extra is the
    // "Cash Extra — Counter N" rows inside manual profits. Read
    // from those same lists so the lines can never disagree with
    // the totals they break out of.
    cash_shortage_paisa:
      expenses.by_category.find((e) => e.category === CASH_SHORTAGE_CATEGORY)?.total_paisa ?? 0,
    cash_extra_paisa: manualProfits
      .filter((m) => m.source.startsWith(CASH_EXTRA_SOURCE_PREFIX))
      .reduce((sum, m) => sum + m.amount_paisa, 0),
    receiving_income_paisa: num(receivingIncome.rows[0]?.receiving_income_paisa),
  };
  return { figures, statement: buildIncomeStatement(figures) };
}

// ---------------------------------------------------------------------------
// A-02 — Net inventory worth
// ---------------------------------------------------------------------------

// A-02 counts stock batches regardless of product active flag
// (audit Dec 15): a deleted/inactive product's remaining stock is
// still inventory worth, labelled inactive — excluding it made an
// audit adjustment of -13 tie to a diff of 0. Cost is per-batch
// ROUND(qty x cost) summed, so removing a whole batch quantity
// moves the total by exactly the audit adjustment value.
export async function fetchInventoryWorth(
  client: PoolClient,
  filter?: { q?: string; category?: string; branchId?: string | null },
): Promise<ReturnType<typeof summarizeInventoryWorth>> {
  const res = await client.query(
    `SELECT p.id AS product_id, p.sku, p.name, p.is_active,
            COALESCE(NULLIF(TRIM(p.category), ''), 'Uncategorized') AS category,
            p.base_unit AS unit,
            COALESCE(SUM(b.qty_on_hand), 0) AS qty_on_hand,
            COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS cost_value_paisa,
            COALESCE(p.retail_price_paisa, 0) AS retail_price_paisa
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id
        AND ($3::uuid IS NULL OR COALESCE(
              (SELECT l.branch_id FROM stock_locations l WHERE l.id = b.location_id),
              (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)) = $3)
      GROUP BY p.id, p.sku, p.name, p.is_active, p.category, p.base_unit, p.retail_price_paisa
     HAVING COALESCE(SUM(b.qty_on_hand), 0) > 0
        AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%')
        AND ($2 = '' OR COALESCE(NULLIF(TRIM(p.category), ''), 'Uncategorized') = $2)
      ORDER BY p.name`,
    [(filter?.q ?? "").trim(), (filter?.category ?? "").trim(), filter?.branchId ?? null],
  );
  return summarizeInventoryWorth(
    res.rows.map((r) => ({
      product_id: r.product_id as string,
      name: r.name as string,
      is_active: r.is_active !== false,
      sku: r.sku as string,
      category: r.category as string,
      unit: r.unit as string,
      qty_on_hand: num(r.qty_on_hand),
      cost_value_paisa: Math.round(num(r.cost_value_paisa)),
      retail_price_paisa: num(r.retail_price_paisa),
    })),
  );
}

export type InventoryWorthSort = "cost" | "retail" | "margin" | "qty" | "name";

/**
 * A-02 screen page (owner Dec 13, 2026: "ye report m itni scrolling
 * ku h" — every stock row was loaded to the browser). Server-side
 * paging + search + sort; the totals/count describe the whole
 * filtered set, so the summary cards and footer tie exactly while
 * only one page of rows crosses the wire. The export keeps using
 * fetchInventoryWorth above (full report, unchanged).
 */
export async function fetchInventoryWorthPage(
  client: PoolClient,
  opts: { page: number; pageSize: number; q: string; sort: InventoryWorthSort; category?: string; branchId?: string | null },
): Promise<{
  lines: ReturnType<typeof summarizeInventoryWorth>["lines"];
  total_rows: number;
  page: number;
  page_size: number;
  total_qty: number;
  total_cost_paisa: number;
  total_retail_paisa: number;
  total_margin_paisa: number;
  categories: {
    category: string;
    products: number;
    total_qty: number;
    total_cost_paisa: number;
    total_retail_paisa: number;
    total_margin_paisa: number;
  }[];
}> {
  const pageSize = Math.min(200, Math.max(10, Math.floor(opts.pageSize) || 100));
  const page = Math.max(1, Math.floor(opts.page) || 1);
  const q = opts.q.trim();
  const category = (opts.category ?? "").trim();
  const orderBy = {
    cost: "cost_value_paisa DESC, name ASC",
    retail: "retail_value_paisa DESC, name ASC",
    margin: "margin_paisa DESC, name ASC",
    qty: "qty_on_hand DESC, name ASC",
    name: "name ASC",
  }[opts.sort];
  const cte = `
    WITH agg AS (
      SELECT p.id AS product_id, p.sku, p.name, p.is_active,
             COALESCE(NULLIF(TRIM(p.category), ''), 'Uncategorized') AS category,
             p.base_unit AS unit,
             COALESCE(SUM(b.qty_on_hand), 0) AS qty_on_hand,
             COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS cost_value_paisa,
             COALESCE(p.retail_price_paisa, 0) AS retail_price_paisa
        FROM products p
        LEFT JOIN stock_batches b ON b.product_id = p.id
         AND ($3::uuid IS NULL OR COALESCE(
               (SELECT l.branch_id FROM stock_locations l WHERE l.id = b.location_id),
               (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)) = $3)
       WHERE ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%')
       GROUP BY p.id, p.sku, p.name, p.is_active, p.category, p.base_unit, p.retail_price_paisa
      HAVING COALESCE(SUM(b.qty_on_hand), 0) > 0
    ), worth AS (
      SELECT product_id, sku, name, is_active, category, unit, qty_on_hand,
             ROUND(cost_value_paisa) AS cost_value_paisa,
             retail_price_paisa,
             ROUND(qty_on_hand * retail_price_paisa) AS retail_value_paisa,
             ROUND(qty_on_hand * retail_price_paisa) - ROUND(cost_value_paisa) AS margin_paisa
        FROM agg
    ), searched AS (
      SELECT * FROM worth
       WHERE $1 = '' OR name ILIKE '%' || $1 || '%' OR sku ILIKE '%' || $1 || '%'
    ), filtered AS (
      SELECT * FROM searched WHERE $2 = '' OR category = $2
    )`;
  // (speed audit Dec 14) The full-catalog CTE ran three times
  // (totals + categories + page). Totals derive exactly from the
  // category rows: filtered = searched narrowed to one category,
  // so with a category the totals are that row, without one they
  // are the sum of all rows. Same rounded per-product values.
  const categoryRows = await client.query(
    `${cte}
     SELECT category, COUNT(*) AS products,
            COALESCE(SUM(qty_on_hand), 0) AS total_qty,
            COALESCE(SUM(cost_value_paisa), 0) AS total_cost_paisa,
            COALESCE(SUM(retail_value_paisa), 0) AS total_retail_paisa,
            COALESCE(SUM(margin_paisa), 0) AS total_margin_paisa
       FROM searched GROUP BY category ORDER BY total_cost_paisa DESC, category ASC`,
    [q, category, opts.branchId ?? null],
  );
  const totalsRows =
    category === ""
      ? categoryRows.rows
      : categoryRows.rows.filter((r) => r.category === category);
  const totals = {
    total_rows: totalsRows.reduce((s, r) => s + num(r.products), 0),
    total_qty: totalsRows.reduce((s, r) => s + num(r.total_qty), 0),
    total_cost_paisa: totalsRows.reduce(
      (s, r) => s + num(r.total_cost_paisa),
      0,
    ),
    total_retail_paisa: totalsRows.reduce(
      (s, r) => s + num(r.total_retail_paisa),
      0,
    ),
    total_margin_paisa: totalsRows.reduce(
      (s, r) => s + num(r.total_margin_paisa),
      0,
    ),
  };
  const totalRows = totals.total_rows;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, totalPages);
  const res = await client.query(
    `${cte}
     SELECT * FROM filtered ORDER BY ${orderBy} LIMIT $4 OFFSET $5`,
    [q, category, opts.branchId ?? null, pageSize, (safePage - 1) * pageSize],
  );
  const summary = summarizeInventoryWorth(
    res.rows.map((r) => ({
      product_id: r.product_id as string,
      name: r.name as string,
      is_active: r.is_active !== false,
      sku: r.sku as string,
      category: r.category as string,
      unit: r.unit as string,
      qty_on_hand: num(r.qty_on_hand),
      cost_value_paisa: Math.round(num(r.cost_value_paisa)),
      retail_price_paisa: num(r.retail_price_paisa),
    })),
  );
  return {
    lines: summary.lines,
    total_rows: totalRows,
    page: safePage,
    page_size: pageSize,
    total_qty: totals.total_qty,
    total_cost_paisa: Math.round(totals.total_cost_paisa),
    total_retail_paisa: Math.round(totals.total_retail_paisa),
    total_margin_paisa: Math.round(totals.total_margin_paisa),
    categories: categoryRows.rows.map((r) => ({
      category: r.category as string,
      products: num(r.products),
      total_qty: num(r.total_qty),
      total_cost_paisa: Math.round(num(r.total_cost_paisa)),
      total_retail_paisa: Math.round(num(r.total_retail_paisa)),
      total_margin_paisa: Math.round(num(r.total_margin_paisa)),
    })),
  };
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
  branchId: string | null = null,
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
  const customers = await fetchCustomerCreditEntries(client, branchId);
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
  const supplierRows = await fetchSupplierLedger(client, bounds, branchId ? { branchId } : undefined);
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
