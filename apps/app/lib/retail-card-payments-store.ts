// DB access for the Card Payments page (owner Dec 23, 2026).
//
// Every leg below mirrors the CARD channel of fetchBankBalances
// (lib/retail-money-movement-store.ts) one-for-one — same tables,
// same signs, same amounts — so the list on the page can never
// disagree with the Card balance in bank balances / Owner Day
// Close, and Bank Transfer money never appears here at all:
//
//   IN   card sales (total − return offset, the amount that
//        actually settled by card) + split card legs
//        + receivings by card + customer khata receipts by card
//        (credit_transactions stores payments negative: −amount)
//   OUT  supplier payments by card (stored negative: amount)
//        + expenses paid by card + Head Office paid by card
//
// Dates follow the same rule as A-27 (fetchBankSummary): sales by
// PKT shift date of created_at, cash movements by their business
// shift date, ledger payments by PKT shift date, expenses by
// expense_date. All queries run inside the caller's withTenant
// transaction, so RLS confines every read to the caller's tenant.
import type { PoolClient } from "pg";
import type { CardPaymentEntry } from "@/lib/retail-card-payments";
import { businessShiftDateSql, shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const SALE_DATE = shiftDateSql("s.created_at");
const MOVEMENT_DATE = businessShiftDateSql("m.business_date", "m.created_at");
const TXN_DATE = shiftDateSql("t.created_at");

export async function fetchCardPaymentEntries(
  client: PoolClient,
  from: string,
  to: string,
  branchId: string | null = null,
): Promise<CardPaymentEntry[]> {
  const res = await client.query(
    `SELECT id, date, kind, description, party_name, amount_paisa, sort_at
       FROM (
         SELECT s.id::text AS id, (${SALE_DATE})::text AS date,
                'card_sale' AS kind,
                'Sale — Bill #' || s.invoice_no AS description,
                NULL::text AS party_name,
                (s.total_paisa - COALESCE(s.return_offset_paisa, 0)) AS amount_paisa,
                s.created_at AS sort_at
           FROM retail_sales s
          WHERE s.status = 'completed' AND s.payment_method = 'card'
            AND ${SALE_DATE} >= $1::date AND ${SALE_DATE} <= $2::date
            AND ($3::uuid IS NULL OR s.branch_id = $3)
         UNION ALL
         SELECT s.id::text || ':' || (leg->>'amountPaisa'),
                (${SALE_DATE})::text,
                'split_card_sale',
                'Sale (split payment) — Bill #' || s.invoice_no,
                NULL::text,
                (leg->>'amountPaisa')::bigint,
                s.created_at
           FROM retail_sales s,
                jsonb_array_elements(
                  CASE WHEN jsonb_typeof(s.split_legs) = 'array'
                       THEN s.split_legs ELSE '[]'::jsonb END) AS leg
          WHERE s.status = 'completed' AND s.payment_method = 'split'
            AND leg->>'method' = 'card'
            AND ${SALE_DATE} >= $1::date AND ${SALE_DATE} <= $2::date
            AND ($3::uuid IS NULL OR s.branch_id = $3)
         UNION ALL
         SELECT m.id::text, (${MOVEMENT_DATE})::text,
                'receiving_card',
                'Receiving by Card',
                m.party_name,
                m.amount_paisa,
                m.created_at
           FROM retail_cash_movements m
          WHERE m.kind = 'receiving' AND m.payment_method = 'card'
            AND ${MOVEMENT_DATE} >= $1::date AND ${MOVEMENT_DATE} <= $2::date
            AND ($3::uuid IS NULL OR m.branch_id = $3)
         UNION ALL
         SELECT t.id::text, (${TXN_DATE})::text,
                'card_customer_receipt',
                'Customer receipt by Card',
                c.name,
                -t.amount_paisa,
                t.created_at
           FROM credit_transactions t
           LEFT JOIN customers c ON c.id = t.customer_id
          WHERE t.kind = 'payment' AND t.payment_method = 'card'
            AND ${TXN_DATE} >= $1::date AND ${TXN_DATE} <= $2::date
            AND ($3::uuid IS NULL OR t.branch_id = $3)
         UNION ALL
         SELECT t.id::text, (${TXN_DATE})::text,
                'card_supplier_payment',
                'Supplier payment by Card',
                sup.name,
                t.amount_paisa,
                t.created_at
           FROM supplier_transactions t
           LEFT JOIN suppliers sup ON sup.id = t.supplier_id
          WHERE t.kind = 'payment' AND t.payment_method = 'card'
            AND ${TXN_DATE} >= $1::date AND ${TXN_DATE} <= $2::date
            AND ($3::uuid IS NULL OR t.branch_id = $3)
         UNION ALL
         SELECT e.id::text, e.expense_date::text,
                'card_expense_payment',
                'Expense — ' || COALESCE(cat.name, 'Expense'),
                e.paid_to,
                -e.amount_paisa,
                e.created_at
           FROM expenses e
           LEFT JOIN expense_categories cat ON cat.id = e.category_id
          WHERE e.status = 'active' AND e.paid_from = 'card'
            AND e.expense_date >= $1::date AND e.expense_date <= $2::date
            AND ($3::uuid IS NULL OR e.branch_id = $3)
         UNION ALL
         SELECT m.id::text, (${MOVEMENT_DATE})::text,
                'card_head_office_payment',
                'Head Office paid by Card',
                m.party_name,
                -m.amount_paisa,
                m.created_at
           FROM retail_cash_movements m
          WHERE m.kind = 'owner_cash_out' AND m.payment_method = 'card'
            AND ${MOVEMENT_DATE} >= $1::date AND ${MOVEMENT_DATE} <= $2::date
            AND ($3::uuid IS NULL OR m.branch_id = $3)
       ) entries
      ORDER BY date ASC, sort_at ASC`,
    [from, to, branchId],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    date: r.date as string,
    kind: r.kind as CardPaymentEntry["kind"],
    description: r.description as string,
    party_name: (r.party_name as string | null) ?? null,
    amount_paisa: num(r.amount_paisa),
  }));
}

/**
 * Net card money BEFORE a date — the opening balance a ranged
 * list starts from, computed from the same legs (all-time totals
 * come from fetchBankBalances itself, so the last running-balance
 * row ties to it exactly when the range runs to today).
 */
export async function fetchCardNetBefore(
  client: PoolClient,
  beforeDate: string,
  branchId: string | null = null,
): Promise<number> {
  const entries = await fetchCardPaymentEntries(
    client,
    "2000-01-01",
    beforeDate,
    branchId,
  );
  return entries.reduce((sum, e) => sum + e.amount_paisa, 0);
}
