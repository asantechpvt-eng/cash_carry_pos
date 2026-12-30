// DB access for the retail Reports C7 extras (A-21, A-09, A-10,
// A-23, G product profit/margin, H customer sales/visit analysis,
// B audit trail). All queries run
// inside the caller's withTenant transaction, so RLS confines every
// read to the caller's tenant — EXCEPT audit_log, whose RLS policy
// is the permissive PHASE-0 placeholder (001: USING (true)), so the
// B fetch filters tenant_id EXPLICITLY. The pure rules (grouping,
// running balance, cash position, profit) live in
// lib/retail-reports-c7.ts; this module only moves rows and shapes
// them for the API.
//
// Date rule (same as C6 and day-close): a row belongs to the range
// by its created_at in Asia/Karachi, never by UTC.
import type { PoolClient } from "pg";
import {
  allocateBillDiscount,
  buildCashPosition,
  summarizeBankDeposits,
  summarizeCustomerReceipts,
  summarizeCustomerSales,
  summarizeProductProfit,
  summarizeSupplierPayments,
  type CashPositionDay,
  type CashPositionDayInput,
  type CustomerReceiptEntry,
  type CustomerSaleInput,
  type SupplierPaymentRow,
} from "@/lib/retail-reports-c7";
import { CARD_BANK_ID_SQL, CARD_BANK_NAME_SQL } from "@/lib/retail-banks";
import {
  businessShiftDateSql,
  shiftDateSql,
  type ShiftSettings,
} from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const PKT_DATE = shiftDateSql("s.created_at");
const PKT_DATE_T = shiftDateSql("t.created_at");
const PKT_DATE_R = shiftDateSql("r.created_at");
const PKT_DATE_A = shiftDateSql("a.created_at");

// ---------------------------------------------------------------------------
// A-21 — Bank Deposit Summary
// ---------------------------------------------------------------------------
//
// Owner Dec 8, 2026: "Bank deposit ki report mi bn rhi bank m bill
// kr rhy / Split wala b isi trha" — bills paid via bank never
// showed here because this fetch read ONLY drawer bank deposits
// (retail_cash_movements kind='bank_deposit', recorded at day
// close). A bill paid by bank transfer — or the bank leg of a
// split bill — reaches the bank just the same, so A-21 now unions
// all three ways money reaches the bank:
//   bank_bill   — payment_method='bank_transfer', whole bill total
//   split_bank  — the bank_transfer leg of a split bill, leg amount
//                 only (never the whole bill total)
//   deposit     — drawer cash deposited at day close (as before)
// Card sales stay in A-27 (Day Wise Bank Summary) — a card bill is
// not a bank deposit in the owner's sense. Void bills never count
// (status='completed' only, same as A-27).

export type BankDepositSource =
  | "bank_bill"
  | "split_bank"
  | "deposit"
  | "supplier_bank_payment"
  | "customer_bank_receipt"
  | "card_bill"
  | "split_card"
  | "supplier_card_payment"
  | "customer_card_receipt"
  | "expense_bank_payment"
  | "expense_card_payment"
  | "receiving_bank"
  | "receiving_card"
  | "head_office_bank_payment"
  | "head_office_card_payment";

export interface BankDepositDetail {
  date: string;
  bank_id: string | null;
  bank_name: string | null;
  amount_paisa: number;
  source: BankDepositSource;
  /** Bill id for bank_bill / split_bank rows, null for deposits. */
  sale_id: string | null;
  customer_name: string | null;
  branch_id: string | null;
  branch_name: string | null;
  note: string | null;
  counter_no: number;
  created_by_name: string | null;
  created_at: string;
}

export async function fetchBankDeposits(
  client: PoolClient,
  from: string,
  to: string,
  // Branch lock (owner Dec 8, 2026): null = all branches (owner
  // chain view); a branch id narrows every source to that branch
  // only — another branch's bank money never leaks in. Legacy
  // NULL-branch rows show only in the all-branches view.
  branchId: string | null = null,
): Promise<{
  entries: BankDepositDetail[];
  summary: ReturnType<typeof summarizeBankDeposits>;
}> {
  const branchClause = (alias: string) =>
    branchId !== null ? `AND ${alias}.branch_id = $3` : "";
  const params = branchId !== null ? [from, to, branchId] : [from, to];
  const res = await client.query(
    `SELECT * FROM (
       SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date, m.bank_id, b.name AS bank_name,
              m.amount_paisa, 'deposit' AS source,
              NULL::uuid AS sale_id, NULL::text AS customer_name,
              m.branch_id, br.name AS branch_name,
              m.note, m.counter_no, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.kind = 'bank_deposit'
          AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
          ${branchClause("m")}
       UNION ALL
       SELECT (${PKT_DATE})::text AS date, s.payment_bank_id AS bank_id,
              b.name AS bank_name, s.total_paisa AS amount_paisa,
              'bank_bill' AS source, s.id AS sale_id,
              COALESCE(c.name, s.walk_in_name) AS customer_name,
              s.branch_id, br.name AS branch_name,
              s.note, s.counter_no, u.full_name AS created_by_name,
              s.created_at
         FROM retail_sales s
         LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
         LEFT JOIN branches br ON br.id = s.branch_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'completed'
          AND s.payment_method = 'bank_transfer'
          AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
          ${branchClause("s")}
       UNION ALL
       -- Split legs: camelCase keys (paymentBankId / amountPaisa) —
       -- reading snake_case returns NULL for every leg and split
       -- bank legs silently vanish (same note as A-27).
       SELECT (${PKT_DATE})::text AS date,
              (leg->>'paymentBankId')::uuid AS bank_id,
              b.name AS bank_name,
              (leg->>'amountPaisa')::bigint AS amount_paisa,
              'split_bank' AS source, s.id AS sale_id,
              COALESCE(c.name, s.walk_in_name) AS customer_name,
              s.branch_id, br.name AS branch_name,
              s.note, s.counter_no, u.full_name AS created_by_name,
              s.created_at
         FROM retail_sales s
         CROSS JOIN LATERAL jsonb_array_elements(s.split_legs) AS leg
         LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
         LEFT JOIN branches br ON br.id = s.branch_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'completed'
          AND s.payment_method = 'split'
          AND leg->>'method' = 'bank_transfer'
          AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
          ${branchClause("s")}
       UNION ALL
       -- (218, owner Dec 9) Card bill: card money into the separate
       -- Card Bank — its own Card section in A-21, never merged
       -- into the bank figures.
       SELECT (${PKT_DATE})::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, s.payment_bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              s.total_paisa AS amount_paisa,
              'card_bill' AS source, s.id AS sale_id,
              COALESCE(c.name, s.walk_in_name) AS customer_name,
              s.branch_id, br.name AS branch_name,
              s.note, s.counter_no, u.full_name AS created_by_name,
              s.created_at
         FROM retail_sales s
         LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
         LEFT JOIN branches br ON br.id = s.branch_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'completed'
          AND s.payment_method = 'card'
          AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
          ${branchClause("s")}
       UNION ALL
       -- (218) Split card leg into the Card Bank.
       SELECT (${PKT_DATE})::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, (leg->>'paymentBankId')::uuid) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              (leg->>'amountPaisa')::bigint AS amount_paisa,
              'split_card' AS source, s.id AS sale_id,
              COALESCE(c.name, s.walk_in_name) AS customer_name,
              s.branch_id, br.name AS branch_name,
              s.note, s.counter_no, u.full_name AS created_by_name,
              s.created_at
         FROM retail_sales s
         CROSS JOIN LATERAL jsonb_array_elements(s.split_legs) AS leg
         LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
         LEFT JOIN branches br ON br.id = s.branch_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'completed'
          AND s.payment_method = 'split'
          AND leg->>'method' = 'card'
          AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
          ${branchClause("s")}
       UNION ALL
       -- (218) Supplier paid by card: OUT of the Card Bank.
       SELECT (${PKT_DATE_T})::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              t.amount_paisa,
              'supplier_card_payment' AS source, NULL::uuid AS sale_id,
              sup.name AS customer_name,
              t.branch_id, br.name AS branch_name,
              t.note, 1 AS counter_no, u.full_name AS created_by_name,
              t.created_at
         FROM supplier_transactions t
         LEFT JOIN retail_banks b ON b.id = t.bank_id
         LEFT JOIN branches br ON br.id = t.branch_id
         LEFT JOIN suppliers sup ON sup.id = t.supplier_id
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.kind = 'payment'
          AND t.payment_method = 'card'
          AND ${PKT_DATE_T} >= $1::date AND ${PKT_DATE_T} <= $2::date
          ${branchClause("t")}
       UNION ALL
       -- (218) Customer receipt by card: IN to the Card Bank.
       SELECT (${PKT_DATE_T})::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              -t.amount_paisa AS amount_paisa,
              'customer_card_receipt' AS source, NULL::uuid AS sale_id,
              c.name AS customer_name,
              t.branch_id, br.name AS branch_name,
              t.note, 1 AS counter_no, u.full_name AS created_by_name,
              t.created_at
         FROM credit_transactions t
         LEFT JOIN retail_banks b ON b.id = t.bank_id
         LEFT JOIN branches br ON br.id = t.branch_id
         LEFT JOIN customers c ON c.id = t.customer_id
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.kind = 'payment'
          AND t.payment_method = 'card'
          AND ${PKT_DATE_T} >= $1::date AND ${PKT_DATE_T} <= $2::date
          ${branchClause("t")}
       UNION ALL
       -- (213) Supplier paid from bank: bank cash goes OUT
       -- (negative amount) — the leg the owner reported missing.
       SELECT (${PKT_DATE_T})::text AS date, t.bank_id,
              b.name AS bank_name, t.amount_paisa,
              'supplier_bank_payment' AS source, NULL::uuid AS sale_id,
              sup.name AS customer_name,
              t.branch_id, br.name AS branch_name,
              t.note, 1 AS counter_no, u.full_name AS created_by_name,
              t.created_at
         FROM supplier_transactions t
         LEFT JOIN retail_banks b ON b.id = t.bank_id
         LEFT JOIN branches br ON br.id = t.branch_id
         LEFT JOIN suppliers sup ON sup.id = t.supplier_id
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.kind = 'payment'
          AND t.payment_method IN ('bank_transfer','cheque')
          AND ${PKT_DATE_T} >= $1::date AND ${PKT_DATE_T} <= $2::date
          ${branchClause("t")}
       UNION ALL
       -- (213) Customer khata receipt into bank: bank cash IN.
       SELECT (${PKT_DATE_T})::text AS date, t.bank_id,
              b.name AS bank_name, -t.amount_paisa AS amount_paisa,
              'customer_bank_receipt' AS source, NULL::uuid AS sale_id,
              c.name AS customer_name,
              t.branch_id, br.name AS branch_name,
              t.note, 1 AS counter_no, u.full_name AS created_by_name,
              t.created_at
         FROM credit_transactions t
         LEFT JOIN retail_banks b ON b.id = t.bank_id
         LEFT JOIN branches br ON br.id = t.branch_id
         LEFT JOIN customers c ON c.id = t.customer_id
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.kind = 'payment'
          AND t.payment_method IN ('bank_transfer','cheque')
          AND ${PKT_DATE_T} >= $1::date AND ${PKT_DATE_T} <= $2::date
          ${branchClause("t")}
       UNION ALL
       -- (219) Expense paid by Bank Transfer: OUT of the chosen
       -- bank, clearly mentioned with its expense head.
       SELECT e.expense_date::text AS date, e.bank_id,
              b.name AS bank_name, -e.amount_paisa AS amount_paisa,
              'expense_bank_payment' AS source, NULL::uuid AS sale_id,
              a.name AS customer_name,
              e.branch_id, br.name AS branch_name,
              e.note, 1 AS counter_no, u.full_name AS created_by_name,
              e.created_at
         FROM expenses e
         LEFT JOIN retail_banks b ON b.id = e.bank_id
         LEFT JOIN branches br ON br.id = e.branch_id
         JOIN accounts a ON a.id = e.account_id
         LEFT JOIN users u ON u.id = e.created_by
        WHERE e.status = 'active' AND e.paid_from = 'bank'
          AND e.expense_date >= $1::date AND e.expense_date <= $2::date
          ${branchClause("e")}
       UNION ALL
       -- (219) Expense paid by Card: OUT of the Card Bank.
       SELECT e.expense_date::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, e.bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              -e.amount_paisa AS amount_paisa,
              'expense_card_payment' AS source, NULL::uuid AS sale_id,
              a.name AS customer_name,
              e.branch_id, br.name AS branch_name,
              e.note, 1 AS counter_no, u.full_name AS created_by_name,
              e.created_at
         FROM expenses e
         LEFT JOIN retail_banks b ON b.id = e.bank_id
         LEFT JOIN branches br ON br.id = e.branch_id
         JOIN accounts a ON a.id = e.account_id
         LEFT JOIN users u ON u.id = e.created_by
        WHERE e.status = 'active' AND e.paid_from = 'card'
          AND e.expense_date >= $1::date AND e.expense_date <= $2::date
          ${branchClause("e")}
       UNION ALL
       -- (227) Receiving by Bank Transfer: IN to the named bank,
       -- type name mentioned like an expense head.
       SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date, m.bank_id,
              b.name AS bank_name, m.amount_paisa,
              'receiving_bank' AS source, NULL::uuid AS sale_id,
              CASE WHEN a.code = '3000' THEN 'ACC Account'
                   ELSE COALESCE(a.name, 'Other Income') END AS customer_name,
              m.branch_id, br.name AS branch_name,
              m.note, m.counter_no, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN accounts a ON a.id = m.account_head_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.kind = 'receiving' AND m.payment_method = 'bank_transfer'
          AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
          ${branchClause("m")}
       UNION ALL
       -- (227) Receiving by Card: IN to the Card Bank.
       SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              m.amount_paisa,
              'receiving_card' AS source, NULL::uuid AS sale_id,
              CASE WHEN a.code = '3000' THEN 'ACC Account'
                   ELSE COALESCE(a.name, 'Other Income') END AS customer_name,
              m.branch_id, br.name AS branch_name,
              m.note, m.counter_no, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN accounts a ON a.id = m.account_head_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.kind = 'receiving' AND m.payment_method = 'card'
          AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
          ${branchClause("m")}
       UNION ALL
       -- (Mix4 B) Head Office paid by Bank Transfer: OUT of the
       -- named bank — fetchBankBalances deducted it, A-21 never
       -- showed it, so the report never tied to the balance.
       SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date, m.bank_id,
              b.name AS bank_name, -m.amount_paisa AS amount_paisa,
              'head_office_bank_payment' AS source, NULL::uuid AS sale_id,
              COALESCE(h.name, 'Head Office') AS customer_name,
              m.branch_id, br.name AS branch_name,
              m.note, m.counter_no, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN users u ON u.id = m.created_by
         LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
        WHERE m.kind = 'owner_cash_out' AND m.payment_method = 'bank_transfer'
          AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
          ${branchClause("m")}
       UNION ALL
       -- (Mix4 B) Head Office paid by Card: OUT of the Card Bank.
       SELECT ${businessShiftDateSql("m.business_date", "m.created_at")}::text AS date,
              COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) AS bank_id,
              COALESCE(${CARD_BANK_NAME_SQL}, b.name) AS bank_name,
              -m.amount_paisa AS amount_paisa,
              'head_office_card_payment' AS source, NULL::uuid AS sale_id,
              COALESCE(h.name, 'Head Office') AS customer_name,
              m.branch_id, br.name AS branch_name,
              m.note, m.counter_no, u.full_name AS created_by_name,
              m.created_at
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN users u ON u.id = m.created_by
         LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
        WHERE m.kind = 'owner_cash_out' AND m.payment_method = 'card'
          AND ${businessShiftDateSql("m.business_date", "m.created_at")} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at")} <= $2::date
          ${branchClause("m")}
     ) rows
     ORDER BY date, created_at`,
    params,
  );
  const entries: BankDepositDetail[] = res.rows.map((r) => ({
    date: r.date as string,
    bank_id: (r.bank_id as string | null) ?? null,
    bank_name: (r.bank_name as string | null) ?? null,
    amount_paisa: num(r.amount_paisa),
    source: r.source as BankDepositSource,
    sale_id: (r.sale_id as string | null) ?? null,
    customer_name: (r.customer_name as string | null) ?? null,
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    counter_no: num(r.counter_no),
    created_by_name: (r.created_by_name as string | null) ?? null,
    created_at: r.created_at as string,
  }));
  return { entries, summary: summarizeBankDeposits(entries) };
}

// ---------------------------------------------------------------------------
// A-09 — Date Wise Customer Receipt / Payment
// ---------------------------------------------------------------------------

export async function fetchCustomerReceipts(
  client: PoolClient,
  from: string,
  to: string,
  // Custom Report Builder "Receipts" (owner Dec 7, 2026): one
  // customer only — the opening balance and the rows are both
  // narrowed to that customer, so the running balance stays true.
  customerId?: string | null,
  branchId: string | null = null,
): Promise<ReturnType<typeof summarizeCustomerReceipts>> {
  // The opening query has NO table alias (FROM credit_transactions,
  // unaliased), so it must NOT use PKT_DATE_T — that constant
  // references `t.created_at` and Postgres 42P01s ("missing
  // FROM-clause entry for table t"). The drive caught this: the
  // A-09 endpoint 500'd on every call until the alias was dropped.
  // FakeDb never validates SQL, so only the real-browser drive
  // proves these queries — same lesson as C5/174.
  const opening = await client.query(
    `SELECT COALESCE(SUM(t.amount_paisa), 0) AS balance_paisa
       FROM credit_transactions t
       LEFT JOIN retail_sales s ON s.id = t.sale_id
      WHERE ${shiftDateSql("t.created_at")} < $1::date
        AND ($2::uuid IS NULL OR t.customer_id = $2)
        AND ($3::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $3)`,
    [from, customerId ?? null, branchId],
  );
  const res = await client.query(
    `SELECT (${PKT_DATE_T})::text AS date,
            t.customer_id, c.name AS customer_name, t.kind, t.amount_paisa,
            t.note, t.sale_id, t.created_at, u.full_name AS created_by_name
       FROM credit_transactions t
       JOIN customers c ON c.id = t.customer_id
       LEFT JOIN users u ON u.id = t.created_by
       LEFT JOIN retail_sales s ON s.id = t.sale_id
      WHERE (${PKT_DATE_T}) >= $1::date AND (${PKT_DATE_T}) <= $2::date
        AND ($3::uuid IS NULL OR t.customer_id = $3)
        AND ($4::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $4)
      ORDER BY t.created_at, t.id`,
    [from, to, customerId ?? null, branchId],
  );
  const entries: CustomerReceiptEntry[] = res.rows.map((r) => ({
    date: r.date as string,
    customer_id: r.customer_id as string,
    customer_name: r.customer_name as string,
    kind: r.kind as CustomerReceiptEntry["kind"],
    amount_paisa: num(r.amount_paisa),
    note: (r.note as string | null) ?? null,
    sale_id: (r.sale_id as string | null) ?? null,
    created_at: r.created_at as string,
    created_by_name: (r.created_by_name as string | null) ?? null,
  }));
  return summarizeCustomerReceipts(entries, num(opening.rows[0]?.balance_paisa));
}

// ---------------------------------------------------------------------------
// A-10 — Date Wise Supplier Payments
// ---------------------------------------------------------------------------

export async function fetchSupplierPayments(
  client: PoolClient,
  from: string,
  to: string,
  // Custom Report Builder (owner Dec 7, 2026): one supplier only —
  // the same filter the builder screen applies, so the export file
  // matches the filtered screen.
  supplierId?: string | null,
  branchId: string | null = null,
): Promise<ReturnType<typeof summarizeSupplierPayments>> {
  const values: unknown[] = [from, to, branchId];
  let supplierWhere = "";
  if (supplierId) {
    values.push(supplierId);
    supplierWhere = ` AND t.supplier_id = $${values.length}`;
  }
  const res = await client.query(
    `SELECT (${PKT_DATE_T})::text AS date,
            t.supplier_id, s.name AS supplier_name, (-t.amount_paisa) AS amount_paisa,
            t.note, t.created_at, u.full_name AS created_by_name
       FROM supplier_transactions t
       JOIN suppliers s ON s.id = t.supplier_id
       LEFT JOIN users u ON u.id = t.created_by
      WHERE t.kind = 'payment'
        AND (${PKT_DATE_T}) >= $1::date AND (${PKT_DATE_T}) <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)${supplierWhere}
      ORDER BY t.created_at, t.id`,
    values,
  );
  const rows: SupplierPaymentRow[] = res.rows.map((r) => ({
    date: r.date as string,
    supplier_id: r.supplier_id as string,
    supplier_name: r.supplier_name as string,
    amount_paisa: num(r.amount_paisa),
    note: (r.note as string | null) ?? null,
    created_at: r.created_at as string,
    created_by_name: (r.created_by_name as string | null) ?? null,
  }));
  return summarizeSupplierPayments(rows);
}

// ---------------------------------------------------------------------------
// A-23 — Daily Cash Position
// ---------------------------------------------------------------------------

export interface CashPositionDayRow extends CashPositionDay {
  /** Counters with a cash count recorded for the day. */
  counters_count: number;
  /** Counters whose latest count has a counted amount. */
  counted_counters: number;
}

function dateList(from: string, to: string): string[] {
  const out: string[] = [];
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = start; t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

export async function fetchCashPosition(
  client: PoolClient,
  from: string,
  to: string,
  branchId: string | null = null,
): Promise<{ days: CashPositionDayRow[]; totals: ReturnType<typeof buildCashPosition>["totals"] }> {
  // Sales buckets for completed sales, day-close definitions:
  // cash in hand (received capped at total), per-method totals
  // (card / transfer keep the full settlement — a cash refund is
  // the offsetting outflow, never a second deduction; credit loses
  // only its credit reversal), voids counted only.
  // (189) A mixed bill settled only total − return_offset by
  // its method (the carried returns covered the rest), so
  // every bucket nets the offset — 0 on plain sales.
  const sales = await client.query(
    `SELECT (${PKT_DATE})::text AS date,
            COALESCE(SUM(CASE WHEN s.status = 'completed' AND s.payment_method = 'cash'
              THEN LEAST(COALESCE(s.amount_received_paisa, s.total_paisa), s.total_paisa - COALESCE(s.return_offset_paisa, 0)) ELSE 0 END), 0) AS cash_sales_paisa,
            COALESCE(SUM(CASE WHEN s.status = 'completed' THEN COALESCE(s.returned_refund_paisa, 0) ELSE 0 END), 0) AS cash_refunds_paisa,
            COALESCE(SUM(CASE WHEN s.status = 'completed' AND s.payment_method = 'card' THEN s.total_paisa - COALESCE(s.return_offset_paisa, 0) ELSE 0 END), 0) AS card_paisa,
            COALESCE(SUM(CASE WHEN s.status = 'completed' AND s.payment_method = 'bank_transfer' THEN s.total_paisa - COALESCE(s.return_offset_paisa, 0) ELSE 0 END), 0) AS bank_transfer_paisa,
            COALESCE(SUM(CASE WHEN s.status = 'completed' AND s.payment_method = 'credit' THEN s.total_paisa - COALESCE(s.return_offset_paisa, 0) - COALESCE(s.returned_credit_paisa, 0) ELSE 0 END), 0) AS credit_paisa,
            COALESCE(SUM(CASE WHEN s.status = 'completed' AND s.payment_method = 'cash_on_delivery' THEN s.total_paisa - COALESCE(s.return_offset_paisa, 0) ELSE 0 END), 0) AS cod_paisa,
            COUNT(*) FILTER (WHERE s.status = 'void') AS voids_count,
            COALESCE(SUM(CASE WHEN s.status = 'void' THEN s.total_paisa ELSE 0 END), 0) AS voids_paisa
       FROM retail_sales s
      WHERE ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
      GROUP BY (${PKT_DATE})`,
    [from, to, branchId],
  );
  // Split cash legs (camelCase keys — same note as C6: never
  // snake_case, or the legs silently vanish).
  const splitCash = await client.query(
    `SELECT (${PKT_DATE})::text AS date,
            COALESCE(SUM((leg->>'amountPaisa')::bigint), 0) AS split_cash_paisa
       FROM retail_sales s,
            jsonb_array_elements(s.split_legs) AS leg
      WHERE s.status = 'completed' AND s.payment_method = 'split'
        AND leg->>'method' = 'cash'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY (${PKT_DATE})`,
    [from, to, branchId],
  );
  // (Dec 3, split clarity) The NON-cash legs of split bills
  // belong in their own method buckets too — before this, a
  // Cash+Card split's card portion vanished from the card
  // total. Credit legs net the sale's credit reversal, like
  // the pure-credit bucket above.
  const splitLegs = await client.query(
    `SELECT (${PKT_DATE})::text AS date, leg->>'method' AS method,
            COALESCE(SUM((leg->>'amountPaisa')::bigint), 0) AS leg_paisa
       FROM retail_sales s,
            jsonb_array_elements(s.split_legs) AS leg
      WHERE s.status = 'completed' AND s.payment_method = 'split'
        AND leg->>'method' <> 'cash'
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY (${PKT_DATE}), leg->>'method'`,
    [from, to, branchId],
  );
  const splitCreditReversals = await client.query(
    `SELECT (${PKT_DATE})::text AS date,
            COALESCE(SUM(COALESCE(s.returned_credit_paisa, 0)), 0) AS reversed_paisa
       FROM retail_sales s
      WHERE s.status = 'completed' AND s.payment_method = 'split'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.split_legs) AS leg
           WHERE leg->>'method' = 'credit'
        )
        AND ${PKT_DATE} >= $1::date AND ${PKT_DATE} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY (${PKT_DATE})`,
    [from, to, branchId],
  );
  const receipts = await client.query(
    `SELECT (${PKT_DATE_T})::text AS date,
            COALESCE(SUM(-t.amount_paisa), 0) AS receipts_paisa
       FROM credit_transactions t
      WHERE t.kind = 'payment'
        AND COALESCE(t.payment_method, 'cash') = 'cash'
        AND (${PKT_DATE_T}) >= $1::date AND (${PKT_DATE_T}) <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      GROUP BY (${PKT_DATE_T})`,
    [from, to, branchId],
  );
  const supplierPaid = await client.query(
    `SELECT (${PKT_DATE_T})::text AS date,
            COALESCE(SUM(-t.amount_paisa), 0) AS paid_paisa
       FROM supplier_transactions t
      WHERE t.kind = 'payment'
        AND COALESCE(t.payment_method, 'cash') = 'cash'
        AND (${PKT_DATE_T}) >= $1::date AND (${PKT_DATE_T}) <= $2::date
        AND ($3::uuid IS NULL OR t.branch_id = $3)
      GROUP BY (${PKT_DATE_T})`,
    [from, to, branchId],
  );
  // (207) Cash Shortage hits excluded from the cash-position
  // expenses: the shortage expense is the variance, so including
  // it would pull expected closing down to the counted figure and
  // zero the variance column it is meant to explain. The hit
  // still shows in Expenses / A-01 / Month Close.
  const expenses = await client.query(
    `SELECT expense_date::text AS date,
            COALESCE(SUM(amount_paisa), 0) AS expenses_paisa
       FROM expenses
      WHERE status = 'active' AND source_cash_count_id IS NULL AND paid_from = 'cash'
        AND expense_date >= $1::date AND expense_date <= $2::date
        AND ($3::uuid IS NULL OR branch_id = $3)
      GROUP BY expense_date`,
    [from, to, branchId],
  );
  const movements = await client.query(
    `SELECT ${businessShiftDateSql("business_date", "created_at")}::text AS date, kind, payment_method,
            COALESCE(SUM(amount_paisa), 0) AS amount_paisa
       FROM retail_cash_movements
      WHERE ${businessShiftDateSql("business_date", "created_at")} >= $1::date AND ${businessShiftDateSql("business_date", "created_at")} <= $2::date
        AND ($3::uuid IS NULL OR branch_id = $3)
      GROUP BY 1, kind, payment_method`,
    [from, to, branchId],
  );
  // Latest cash count per counter per day (float + counted).
  const counts = await client.query(
    `SELECT DISTINCT ON (counter_no, business_date, origin)
            business_date::text AS date, float_paisa, counted_cash_paisa
       FROM retail_cash_counts
      WHERE ${businessShiftDateSql("business_date", "created_at")} >= $1::date AND ${businessShiftDateSql("business_date", "created_at")} <= $2::date
        AND ($3::uuid IS NULL OR branch_id = $3)
      ORDER BY counter_no, business_date, origin, created_at DESC`,
    [from, to, branchId],
  );

  const byDate = new Map<string, CashPositionDayInput & { counters_count: number; counted_counters: number }>();
  const ensure = (date: string) => {
    let d = byDate.get(date);
    if (!d) {
      d = {
        date,
        float_paisa: 0,
        cash_sales_paisa: 0,
        split_cash_paisa: 0,
        customer_receipts_paisa: 0,
        cash_refunds_paisa: 0,
        supplier_payments_paisa: 0,
        expenses_paisa: 0,
        safe_drops_paisa: 0,
        bank_deposits_paisa: 0,
        receiving_cash_paisa: 0,
        owner_cash_out_paisa: 0,
        counted_cash_paisa: null,
        card_paisa: 0,
        bank_transfer_paisa: 0,
        credit_paisa: 0,
        cod_paisa: 0,
        voids_count: 0,
        voids_paisa: 0,
        counters_count: 0,
        counted_counters: 0,
      };
      byDate.set(date, d);
    }
    return d;
  };
  for (const r of sales.rows) {
    const d = ensure(r.date as string);
    d.cash_sales_paisa = num(r.cash_sales_paisa);
    d.cash_refunds_paisa = num(r.cash_refunds_paisa);
    d.card_paisa = num(r.card_paisa);
    d.bank_transfer_paisa = num(r.bank_transfer_paisa);
    d.credit_paisa = num(r.credit_paisa);
    d.cod_paisa = num(r.cod_paisa);
    d.voids_count = num(r.voids_count);
    d.voids_paisa = num(r.voids_paisa);
  }
  for (const r of splitCash.rows) ensure(r.date as string).split_cash_paisa = num(r.split_cash_paisa);
  for (const r of splitLegs.rows) {
    const d = ensure(r.date as string);
    const legPaisa = num(r.leg_paisa);
    if (r.method === "card") d.card_paisa += legPaisa;
    else if (r.method === "bank_transfer") d.bank_transfer_paisa += legPaisa;
    else if (r.method === "credit") d.credit_paisa += legPaisa;
    else if (r.method === "cash_on_delivery") d.cod_paisa += legPaisa;
  }
  for (const r of splitCreditReversals.rows) {
    ensure(r.date as string).credit_paisa -= num(r.reversed_paisa);
  }
  for (const r of receipts.rows) ensure(r.date as string).customer_receipts_paisa = num(r.receipts_paisa);
  for (const r of supplierPaid.rows) ensure(r.date as string).supplier_payments_paisa = num(r.paid_paisa);
  for (const r of expenses.rows) ensure(r.date as string).expenses_paisa = num(r.expenses_paisa);
  for (const r of movements.rows) {
    const d = ensure(r.date as string);
    if (r.kind === "safe_drop") d.safe_drops_paisa = num(r.amount_paisa);
    else if (r.kind === "bank_deposit") d.bank_deposits_paisa = num(r.amount_paisa);
    // (Dec 12, owner: "receiving amount not count in report")
    // Cash receiving is drawer money in — Day Close adds it, so
    // A-23 must too, or Expected understates the drawer by exactly
    // the receiving. Cash paid TO Head Office is the mirror leg out.
    // Bank/Card receiving is not drawer money (A-21/A-27 cover it),
    // so only the cash legs count here.
    else if (r.kind === "receiving" && r.payment_method === "cash") d.receiving_cash_paisa = num(r.amount_paisa);
    else if (r.kind === "owner_cash_out" && r.payment_method === "cash") d.owner_cash_out_paisa = num(r.amount_paisa);
  }
  // Cash counts: a day is "counted" only when EVERY counter with a
  // count row has a counted amount; a partial count must not read
  // as the whole drawer. Float sums across counters regardless.
  const countByDate = new Map<string, { float: number; counted: number; counters: number; countedCounters: number }>();
  for (const r of counts.rows) {
    const date = r.date as string;
    const c = countByDate.get(date) ?? { float: 0, counted: 0, counters: 0, countedCounters: 0 };
    c.float += num(r.float_paisa);
    c.counters += 1;
    if (r.counted_cash_paisa !== null && r.counted_cash_paisa !== undefined) {
      c.counted += num(r.counted_cash_paisa);
      c.countedCounters += 1;
    }
    countByDate.set(date, c);
  }
  for (const [date, c] of countByDate) {
    const d = ensure(date);
    d.float_paisa = c.float;
    d.counters_count = c.counters;
    d.counted_counters = c.countedCounters;
    d.counted_cash_paisa = c.counters > 0 && c.countedCounters === c.counters ? c.counted : null;
  }
  const inputs = dateList(from, to).map((date) => {
    const d = ensure(date);
    const { counters_count, counted_counters, ...input } = d;
    return { input, counters_count, counted_counters };
  });
  const built = buildCashPosition(inputs.map((x) => x.input));
  const days: CashPositionDayRow[] = built.days.map((day, i) => ({
    ...day,
    counters_count: inputs[i].counters_count,
    counted_counters: inputs[i].counted_counters,
  }));
  return { days, totals: built.totals };
}

// ---------------------------------------------------------------------------
// G — Product profit / margin
// ---------------------------------------------------------------------------

export interface ProductProfitFilters {
  productId?: string | null;
  departmentId?: string | null;
  customerId?: string | null;
  supplierId?: string | null;
  branchId?: string | null;
}

interface ProductProfitAgg {
  product_id: string;
  name: string;
  sku: string;
  unit: string;
  qty_sold: number;
  gross_paisa: number;
  discount_paisa: number;
  returns_paisa: number;
  cogs_paisa: number;
  cogs_returned_paisa: number;
}

interface ProductProfitInputs {
  lines: Record<string, unknown>[];
  discountByItem: Map<string, number>;
  returnsByItem: Map<string, number>;
  returnBatchByItem: Map<string, { qty: number; cogs: number }>;
  cogsByItem: Map<string, number>;
}

/** The four reads + the per-sale bill-discount allocation behind
 *  Product Profit (G), shared with the by-day profit for Store
 *  Sales (C-01) so the two can never drift apart: same lines,
 *  same returns netting, same batch COGS, same allocation.
 *  `dateSql` is the shift-date expression every read ranges on —
 *  G passes the default-settings PKT_DATE; C-01 passes its own
 *  shift settings so its days are C-01's days. The lines also
 *  carry their sale's shift date (sale_date) for the by-day
 *  grouping. */
async function loadProductProfitInputs(
  client: PoolClient,
  from: string,
  to: string,
  branchId: string | null,
  dateSql: string,
): Promise<ProductProfitInputs> {
  // Sale lines of completed sales in the range, with the sale's
  // bill discount and the product's Not-For-Discount flag (the
  // discount base excludes NFD lines — C2 — so the allocator must
  // too, or the per-product discount would exceed the bill's).
  const lines = await client.query(
    `SELECT i.id AS item_id, i.sale_id, i.product_id,
            COALESCE(p.name, i.product_name) AS name,
            COALESCE(p.sku, i.product_sku) AS sku, p.base_unit,
            p.department_id, p.supplier_id, s.customer_id,
            i.base_qty, i.line_total_paisa, p.not_for_discount,
            s.discount_paisa AS sale_discount_paisa,
            (${dateSql})::text AS sale_date
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE s.status = 'completed'
        AND (${dateSql}) >= $1::date AND (${dateSql}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)`,
    [from, to, branchId],
  );
  // Returns net the SALE's range (the C5 denormalized definition —
  // the same one A-01 uses — so G ties to the income statement).
  // A return made later on an in-range sale still nets that sale.
  const returns = await client.query(
    `SELECT ri.sale_item_id,
            COALESCE(SUM(ri.amount_paisa), 0) AS returns_paisa
       FROM retail_sale_return_items ri
       JOIN retail_sale_returns r ON r.id = ri.return_id
       JOIN retail_sales s ON s.id = r.sale_id
      WHERE s.status = 'completed'
        AND (${dateSql}) >= $1::date AND (${dateSql}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY ri.sale_item_id`,
    [from, to, branchId],
  );
  const returnBatches = await client.query(
    `SELECT ri.sale_item_id,
            COALESCE(SUM(rb.qty), 0) AS return_base_qty,
            COALESCE(ROUND(SUM(rb.qty * COALESCE(rb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_returned_paisa
       FROM retail_sale_return_batches rb
       JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
       JOIN retail_sale_returns r ON r.id = ri.return_id
       JOIN retail_sales s ON s.id = r.sale_id
       LEFT JOIN stock_batches b ON b.id = rb.batch_id
      WHERE s.status = 'completed'
        AND (${dateSql}) >= $1::date AND (${dateSql}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY ri.sale_item_id`,
    [from, to, branchId],
  );
  const cogs = await client.query(
    `SELECT sb.sale_item_id,
            COALESCE(ROUND(SUM(sb.qty * COALESCE(sb.unit_cost_paisa, b.cost_paisa, 0))), 0) AS cogs_paisa
       FROM retail_sale_batches sb
       LEFT JOIN stock_batches b ON b.id = sb.batch_id
       JOIN retail_sale_items i ON i.id = sb.sale_item_id
       JOIN retail_sales s ON s.id = i.sale_id
      WHERE s.status = 'completed'
        AND (${dateSql}) >= $1::date AND (${dateSql}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY sb.sale_item_id`,
    [from, to, branchId],
  );
  const returnsByItem = new Map<string, number>();
  for (const r of returns.rows) returnsByItem.set(r.sale_item_id as string, num(r.returns_paisa));
  const returnBatchByItem = new Map<string, { qty: number; cogs: number }>();
  for (const r of returnBatches.rows) {
    returnBatchByItem.set(r.sale_item_id as string, {
      qty: Number(r.return_base_qty),
      cogs: num(r.cogs_returned_paisa),
    });
  }
  const cogsByItem = new Map<string, number>();
  for (const r of cogs.rows) cogsByItem.set(r.sale_item_id as string, num(r.cogs_paisa));

  // Allocate each sale's discount across its own lines first —
  // the allocation is per sale, never across sales.
  const linesBySale = new Map<string, Record<string, unknown>[]>();
  for (const row of lines.rows as Record<string, unknown>[]) {
    const list = linesBySale.get(row.sale_id as string) ?? [];
    list.push(row);
    linesBySale.set(row.sale_id as string, list);
  }
  const discountByItem = new Map<string, number>();
  for (const [, saleLines] of linesBySale) {
    const discount = num(saleLines[0]?.sale_discount_paisa ?? 0);
    const allocated = allocateBillDiscount(
      saleLines.map((l) => ({
        line_total_paisa: num(l.line_total_paisa),
        discountable: !(l.not_for_discount as boolean),
      })),
      discount,
    );
    saleLines.forEach((l, i) => discountByItem.set(l.item_id as string, allocated[i]));
  }
  return {
    lines: lines.rows as Record<string, unknown>[],
    discountByItem,
    returnsByItem,
    returnBatchByItem,
    cogsByItem,
  };
}

/** The after-allocation filter drops, shared by both groupings:
 *  a line outside the picked product / department / customer /
 *  supplier never reaches the aggregation (see the G header). */
function productProfitLineKept(
  row: Record<string, unknown>,
  opts?: ProductProfitFilters,
): boolean {
  if (opts?.productId && (row.product_id as string) !== opts.productId)
    return false;
  if (
    opts?.supplierId &&
    (row.supplier_id as string | null) !== opts.supplierId
  )
    return false;
  if (opts?.departmentId === "general") {
    if ((row.department_id as string | null) !== null) return false;
  } else if (
    opts?.departmentId &&
    (row.department_id as string | null) !== opts.departmentId
  ) {
    return false;
  }
  if (
    opts?.customerId &&
    (row.customer_id as string | null) !== opts.customerId
  )
    return false;
  return true;
}

function newProductProfitAgg(row: Record<string, unknown>): ProductProfitAgg {
  return {
    product_id: row.product_id as string,
    name: row.name as string,
    sku: row.sku as string,
    unit: row.base_unit as string,
    qty_sold: 0,
    gross_paisa: 0,
    discount_paisa: 0,
    returns_paisa: 0,
    cogs_paisa: 0,
    cogs_returned_paisa: 0,
  };
}

function accumulateProductProfitLine(
  agg: ProductProfitAgg,
  row: Record<string, unknown>,
  inputs: ProductProfitInputs,
): void {
  const itemId = row.item_id as string;
  const rb = inputs.returnBatchByItem.get(itemId) ?? { qty: 0, cogs: 0 };
  agg.qty_sold += Number(row.base_qty) - rb.qty;
  agg.gross_paisa += num(row.line_total_paisa);
  agg.discount_paisa += inputs.discountByItem.get(itemId) ?? 0;
  agg.returns_paisa += inputs.returnsByItem.get(itemId) ?? 0;
  agg.cogs_paisa += inputs.cogsByItem.get(itemId) ?? 0;
  agg.cogs_returned_paisa += rb.cogs;
}

export async function fetchProductProfit(
  client: PoolClient,
  from: string,
  to: string,
  // Premium filters (owner Dec 7, 2026): narrow G to one product
  // and/or one department. The narrowing happens at the per-product
  // aggregation, AFTER the per-sale discount allocation — the
  // allocation must see the sale's FULL lines, or the bill discount
  // would land entirely on the one filtered product. The four
  // queries stay unfiltered on purpose; only the aggregation drops
  // rows outside the filter, so the totals always tie to the lines
  // shown.
  // Custom Report Builder "Item sales" (owner Dec 7, 2026, Nimbus
  // C-01 Items): the same rule for one customer (that customer's
  // bills only) and/or one supplier (that supplier's products only).
  // Nimbus filters (owner Dec 7, 2026): ?supplier_id narrows to
  // products from one supplier — same post-allocation drop.
  opts?: ProductProfitFilters,
): Promise<ReturnType<typeof summarizeProductProfit>> {
  const inputs = await loadProductProfitInputs(
    client,
    from,
    to,
    opts?.branchId ?? null,
    PKT_DATE,
  );
  const byProduct = new Map<string, ProductProfitAgg>();
  for (const row of inputs.lines) {
    if (!productProfitLineKept(row, opts)) continue;
    const pid = row.product_id as string;
    const agg = byProduct.get(pid) ?? newProductProfitAgg(row);
    accumulateProductProfitLine(agg, row, inputs);
    byProduct.set(pid, agg);
  }
  return summarizeProductProfit([...byProduct.values()]);
}

export interface DailyProductProfitDay {
  date: string;
  net_revenue_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  /** Total lost that day on products whose own day was negative
   *  (sold below cost), as a positive amount. A day can carry a
   *  profit AND a loss at once. */
  loss_paisa: number;
  margin_percent: number | null;
}

export interface DailyProductProfit {
  days: DailyProductProfitDay[];
  totals: {
    net_revenue_paisa: number;
    net_cogs_paisa: number;
    gross_profit_paisa: number;
    loss_paisa: number;
    margin_percent: number | null;
  };
}

/** (Owner Dec 30, 2026) Product Profit (G) grouped by day — the
 *  figures behind the Store Sales Report (C-01) optional Profit /
 *  Margin / Loss columns. Same loader, same allocation, same
 *  summariser as G; only the grouping differs, so the days sum
 *  exactly to G's totals for the same range and filters. The day
 *  is the caller's shift date (C-01's own day rule). */
export async function fetchDailyProductProfit(
  client: PoolClient,
  from: string,
  to: string,
  opts?: ProductProfitFilters & { shift?: ShiftSettings | null },
): Promise<DailyProductProfit> {
  const dateSql = opts?.shift
    ? shiftDateSql("s.created_at", opts.shift)
    : PKT_DATE;
  const inputs = await loadProductProfitInputs(
    client,
    from,
    to,
    opts?.branchId ?? null,
    dateSql,
  );
  const byDay = new Map<string, Map<string, ProductProfitAgg>>();
  for (const row of inputs.lines) {
    if (!productProfitLineKept(row, opts)) continue;
    const date = row.sale_date as string;
    const pid = row.product_id as string;
    const dayMap = byDay.get(date) ?? new Map<string, ProductProfitAgg>();
    const agg = dayMap.get(pid) ?? newProductProfitAgg(row);
    accumulateProductProfitLine(agg, row, inputs);
    dayMap.set(pid, agg);
    byDay.set(date, dayMap);
  }
  const days: DailyProductProfitDay[] = [...byDay.keys()].sort().map((date) => {
    const summary = summarizeProductProfit([...byDay.get(date)!.values()]);
    return {
      date,
      net_revenue_paisa: summary.totals.net_revenue_paisa,
      net_cogs_paisa: summary.totals.net_cogs_paisa,
      gross_profit_paisa: summary.totals.gross_profit_paisa,
      loss_paisa: summary.lines.reduce(
        (s, l) => s + Math.max(0, -l.gross_profit_paisa),
        0,
      ),
      margin_percent: summary.totals.margin_percent,
    };
  });
  const netRevenue = days.reduce((s, d) => s + d.net_revenue_paisa, 0);
  const profit = days.reduce((s, d) => s + d.gross_profit_paisa, 0);
  return {
    days,
    totals: {
      net_revenue_paisa: netRevenue,
      net_cogs_paisa: days.reduce((s, d) => s + d.net_cogs_paisa, 0),
      gross_profit_paisa: profit,
      loss_paisa: days.reduce((s, d) => s + d.loss_paisa, 0),
      margin_percent:
        netRevenue > 0 ? Math.round((profit / netRevenue) * 1000) / 10 : null,
    },
  };
}

// ---------------------------------------------------------------------------
// H — Customer sales / visit analysis (DOE audit sweep, Nov 24 2026)
// ---------------------------------------------------------------------------

export async function fetchCustomerSales(
  client: PoolClient,
  from: string,
  to: string,
  // Premium filters (owner Dec 7, 2026): narrow H to one customer.
  // The narrowing happens on the per-sale inputs before the pure
  // summariser — each sale's own returns travel with it, so the
  // filtered totals still tie.
  customerId?: string | null,
  // Nimbus filter (owner Dec 7, 2026): narrow H to bills carrying
  // a line in one department ("general" = lines with no
  // department). Same per-sale narrowing, so totals still tie.
  departmentId?: string | null,
  branchId: string | null = null,
): Promise<ReturnType<typeof summarizeCustomerSales>> {
  // Completed bills in the range, by PKT business date — the same
  // range rule as G. A bill with no customer attached aggregates
  // into the single "Walking Customer" row (the pure core does
  // that); the totals still tie to the completed sales.
  const sales = await client.query(
    `SELECT s.id AS sale_id, s.customer_id, c.name AS customer_name,
            (${PKT_DATE})::text AS date, s.total_paisa
       FROM retail_sales s
       LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed'
        AND (${PKT_DATE}) >= $1::date AND (${PKT_DATE}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      ORDER BY s.created_at, s.id`,
    [from, to, branchId],
  );
  // Returns net the SALE's range (the C5 denormalized definition —
  // the same one A-01 and G use — so H ties to the income
  // statement). A return made later on an in-range sale still
  // nets that sale.
  const returns = await client.query(
    `SELECT r.sale_id,
            COALESCE(SUM(ri.amount_paisa), 0) AS returns_paisa
       FROM retail_sale_returns r
       JOIN retail_sale_return_items ri ON ri.return_id = r.id
       JOIN retail_sales s ON s.id = r.sale_id
      WHERE s.status = 'completed'
        AND (${PKT_DATE}) >= $1::date AND (${PKT_DATE}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      GROUP BY r.sale_id`,
    [from, to, branchId],
  );
  const returnsBySale = new Map<string, number>();
  for (const r of returns.rows) returnsBySale.set(r.sale_id as string, num(r.returns_paisa));
  const inputs: CustomerSaleInput[] = sales.rows.map((row) => ({
    sale_id: row.sale_id as string,
    customer_id: (row.customer_id as string | null) ?? null,
    customer_name: (row.customer_name as string | null) ?? null,
    date: row.date as string,
    total_paisa: num(row.total_paisa),
    returns_paisa: returnsBySale.get(row.sale_id as string) ?? 0,
  }));
  // Premium filter: keep only this customer's bills (their own
  // returns travel with them, so the totals still tie).
  let filtered =
    customerId != null && customerId !== ""
      ? inputs.filter((i) => i.customer_id === customerId)
      : inputs;
  // Nimbus department filter: keep only bills carrying a line in
  // the picked department ("general" = a line with no department).
  if (departmentId != null && departmentId !== "") {
    const deptSales = await client.query(
      departmentId === "general"
        ? `SELECT DISTINCT i.sale_id FROM retail_sale_items i WHERE i.department_id IS NULL`
        : `SELECT DISTINCT i.sale_id FROM retail_sale_items i WHERE i.department_id = $1`,
      departmentId === "general" ? [] : [departmentId],
    );
    const deptSaleIds = new Set(deptSales.rows.map((r) => r.sale_id as string));
    filtered = filtered.filter((i) => deptSaleIds.has(i.sale_id));
  }
  return summarizeCustomerSales(filtered);
}

// ---------------------------------------------------------------------------
// Account Ledger (Nimbus A-05 parity, owner Dec 7, 2026) — every
// accounting account with its opening balance (before `from`),
// period debits/credits and closing balance, plus the entry lines
// for one picked account. Reads the accounting journal
// (journal_entries / journal_lines) — the same postings the P&L
// (A-01) is built from, so the ledger and the P&L can never
// disagree. Balance sign: debit-normal accounts (asset, expense)
// show Dr − Cr; credit-normal (liability, income, equity) show
// Cr − Dr. Reversed entries stay listed (the books keep the trail);
// a reversal nets its own mirror entry, as everywhere else.
// ---------------------------------------------------------------------------

export interface AccountLedgerRow {
  account_id: string;
  code: string;
  name: string;
  type: string;
  opening_paisa: number;
  debit_paisa: number;
  credit_paisa: number;
  closing_paisa: number;
}

export interface AccountLedgerLine {
  entry_id: string;
  entry_date: string;
  source: string;
  source_ref: string | null;
  memo: string | null;
  debit_paisa: number;
  credit_paisa: number;
  balance_paisa: number;
}

export async function fetchAccountLedger(
  client: PoolClient,
  from: string,
  to: string,
  accountId?: string | null,
  branchId: string | null = null,
): Promise<{
  accounts: AccountLedgerRow[];
  lines: AccountLedgerLine[];
  totals: { debit_paisa: number; credit_paisa: number };
}> {
  const isDebitNormal = (type: string) => type === "asset" || type === "expense";
  const signed = (type: string, dr: number, cr: number) =>
    isDebitNormal(type) ? dr - cr : cr - dr;
  // One query for every account's opening + period figures: the
  // opening is the pre-`from` movement, the period is [from, to].
  const res = await client.query(
    `SELECT a.id AS account_id, a.code, a.name, a.type,
            COALESCE(SUM(CASE WHEN e.entry_date < $1::date THEN l.debit_paisa ELSE 0 END), 0)::int AS opening_dr,
            COALESCE(SUM(CASE WHEN e.entry_date < $1::date THEN l.credit_paisa ELSE 0 END), 0)::int AS opening_cr,
            COALESCE(SUM(CASE WHEN e.entry_date >= $1::date AND e.entry_date <= $2::date THEN l.debit_paisa ELSE 0 END), 0)::int AS period_dr,
            COALESCE(SUM(CASE WHEN e.entry_date >= $1::date AND e.entry_date <= $2::date THEN l.credit_paisa ELSE 0 END), 0)::int AS period_cr
       FROM accounts a
       LEFT JOIN journal_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries e ON e.id = l.entry_id
        AND ($3::uuid IS NULL OR e.branch_id = $3)
      GROUP BY a.id, a.code, a.name, a.type
      ORDER BY a.code`,
    [from, to, branchId],
  );
  const accounts: AccountLedgerRow[] = res.rows.map((r) => {
    const type = r.type as string;
    const opening = signed(type, num(r.opening_dr), num(r.opening_cr));
    const dr = num(r.period_dr);
    const cr = num(r.period_cr);
    return {
      account_id: r.account_id as string,
      code: r.code as string,
      name: r.name as string,
      type,
      opening_paisa: opening,
      debit_paisa: dr,
      credit_paisa: cr,
      closing_paisa: opening + signed(type, dr, cr),
    };
  });
  // Detail lines for one picked account, with a running balance.
  let lines: AccountLedgerLine[] = [];
  if (accountId) {
    const picked = accounts.find((a) => a.account_id === accountId);
    const detail = await client.query(
      `SELECT e.id AS entry_id, e.entry_date::text AS entry_date,
              e.source, e.source_ref, e.memo,
              l.debit_paisa, l.credit_paisa
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.account_id = $1
          AND e.entry_date >= $2::date AND e.entry_date <= $3::date
          AND ($4::uuid IS NULL OR e.branch_id = $4)
        ORDER BY e.entry_date, e.created_at, e.id`,
      [accountId, from, to, branchId],
    );
    let running = picked?.opening_paisa ?? 0;
    const type = picked?.type ?? "asset";
    lines = detail.rows.map((r) => {
      const dr = num(r.debit_paisa);
      const cr = num(r.credit_paisa);
      running += signed(type, dr, cr);
      return {
        entry_id: r.entry_id as string,
        entry_date: r.entry_date as string,
        source: r.source as string,
        source_ref: (r.source_ref as string | null) ?? null,
        memo: (r.memo as string | null) ?? null,
        debit_paisa: dr,
        credit_paisa: cr,
        balance_paisa: running,
      };
    });
  }
  const totals = accounts.reduce(
    (t, a) => ({
      debit_paisa: t.debit_paisa + a.debit_paisa,
      credit_paisa: t.credit_paisa + a.credit_paisa,
    }),
    { debit_paisa: 0, credit_paisa: 0 },
  );
  return { accounts, lines, totals };
}

// ---------------------------------------------------------------------------
// B — Audit trail
// ---------------------------------------------------------------------------

export interface AuditTrailRow {
  id: string;
  created_at: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: Record<string, unknown>;
  ip_address: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
}

export const AUDIT_TRAIL_LIMIT = 500;

export async function fetchAuditTrail(
  client: PoolClient,
  tenantId: string,
  from: string,
  to: string,
  opts?: { action?: string | null; actorId?: string | null; branchId?: string | null },
): Promise<{
  rows: AuditTrailRow[];
  total: number;
  actions: string[];
  actors: { id: string; name: string }[];
}> {
  // The audit_log RLS policy is the permissive PHASE-0 placeholder
  // (USING (true)) — tenant isolation here is the EXPLICIT
  // tenant_id filter below, never the policy. Do not remove it.
  const where: string[] = [
    `a.tenant_id = $1`,
    `(${PKT_DATE_A}) >= $2::date`,
    `(${PKT_DATE_A}) <= $3::date`,
  ];
  const params: unknown[] = [tenantId, from, to];
  if (opts?.action) {
    params.push(opts.action);
    where.push(`a.action = $${params.length}`);
  }
  if (opts?.actorId) {
    params.push(opts.actorId);
    where.push(`a.actor_user_id = $${params.length}`);
  }
  // (Mix audit Dec 17, B2) Branch lock: bound staff see their
  // branch's audit rows — the row's branch stamp, else the
  // actor's own branch for legacy unstamped rows.
  const branchCond = (n: number) =>
    `($${n}::uuid IS NULL OR a.branch_id = $${n} OR (a.branch_id IS NULL AND EXISTS (SELECT 1 FROM users au WHERE au.id = a.actor_user_id AND au.branch_id = $${n})))`;
  params.push(opts?.branchId ?? null);
  where.push(branchCond(params.length));
  const whereSql = where.join(" AND ");
  const totalRes = await client.query(
    `SELECT COUNT(*)::bigint AS n FROM audit_log a WHERE ${whereSql}`,
    params,
  );
  const res = await client.query(
    `SELECT a.id, a.created_at, a.action, a.entity_type, a.entity_id,
            a.details, a.ip_address, a.actor_user_id, u.full_name AS actor_name
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE ${whereSql}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${AUDIT_TRAIL_LIMIT}`,
    params,
  );
  const actionsRes = await client.query(
    `SELECT DISTINCT a.action FROM audit_log a
      WHERE a.tenant_id = $1
        AND (${PKT_DATE_A}) >= $2::date AND (${PKT_DATE_A}) <= $3::date
        AND ${branchCond(4)}
      ORDER BY a.action`,
    [tenantId, from, to, opts?.branchId ?? null],
  );
  const actorsRes = await client.query(
    `SELECT DISTINCT ON (u.id) u.id, u.full_name AS name
       FROM audit_log a
       JOIN users u ON u.id = a.actor_user_id
      WHERE a.tenant_id = $1
        AND (${PKT_DATE_A}) >= $2::date AND (${PKT_DATE_A}) <= $3::date
        AND ${branchCond(4)}
      ORDER BY u.id, u.full_name`,
    [tenantId, from, to, opts?.branchId ?? null],
  );
  return {
    rows: res.rows.map((r) => ({
      id: String(r.id),
      created_at: r.created_at as string,
      action: r.action as string,
      entity_type: (r.entity_type as string | null) ?? null,
      entity_id: (r.entity_id as string | null) ?? null,
      details: (r.details ?? {}) as Record<string, unknown>,
      ip_address: (r.ip_address as string | null) ?? null,
      actor_user_id: (r.actor_user_id as string | null) ?? null,
      actor_name: (r.actor_name as string | null) ?? null,
    })),
    total: num(totalRes.rows[0]?.n),
    actions: actionsRes.rows.map((r) => r.action as string),
    actors: actorsRes.rows.map((r) => ({ id: r.id as string, name: (r.name as string | null) ?? "Unknown" })),
  };
}
