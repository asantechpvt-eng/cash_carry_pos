// DB access for supplier payments due (T9 advanced, 3.6).
// Reads the same rows the supplier ledger reads — posted GRNs
// (now with their due_date), supplier payments and sent purchase
// returns — and hands them to the pure FIFO math in
// lib/retail-payments-due.ts. The payment sign rule is the ledger
// store's boundary rule: supplier_transactions stores a payment
// NEGATIVE, the math takes a positive magnitude (Math.abs).
import type { PoolClient } from "pg";
import {
  buildPaymentsDue,
  type DueCreditFact,
  type DueGrnFact,
  type PaymentsDueReport,
} from "@/lib/retail-payments-due";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface PaymentDueRowWithPhone {
  grn_id: string;
  grn_no: string;
  supplier_id: string | null;
  supplier_name: string;
  supplier_phone: string;
  due_date: string;
  days_until_due: number;
  overdue: boolean;
  grn_total_paisa: number;
  unpaid_paisa: number;
}

export async function fetchPaymentsDue(
  client: PoolClient,
  args: { today: string; windowDays?: number },
): Promise<Omit<PaymentsDueReport, "rows"> & { rows: PaymentDueRowWithPhone[] }> {
  const [grns, payments, returns, suppliers] = await Promise.all([
    client.query(
      `SELECT id, grn_no, supplier_id, supplier_name, total_cost_paisa,
              due_date::text AS due_date,
              COALESCE(posted_at, created_at)::date::text AS at
         FROM retail_grns
        WHERE status = 'posted'
        ORDER BY at, id`,
    ),
    client.query(
      `SELECT supplier_id, amount_paisa
         FROM supplier_transactions
        WHERE kind = 'payment'`,
    ),
    client.query(
      `SELECT supplier_id, supplier_name, total_claim_paisa
         FROM retail_purchase_returns
        WHERE status = 'sent'`,
    ),
    client.query(`SELECT id, phone FROM suppliers WHERE is_active = true`),
  ]);

  const grnFacts: DueGrnFact[] = grns.rows.map((r) => ({
    id: r.id as string,
    grn_no: (r.grn_no as string | null) ?? "",
    supplier_id: (r.supplier_id as string | null) ?? null,
    supplier_name: (r.supplier_name as string | null) ?? "",
    due_date: (r.due_date as string | null) ?? null,
    total_cost_paisa: num(r.total_cost_paisa),
    at: String(r.at).slice(0, 10),
  }));
  const credits: DueCreditFact[] = [
    ...payments.rows.map((r) => ({
      supplier_id: r.supplier_id as string,
      supplier_name: "",
      amount_paisa: Math.abs(num(r.amount_paisa)),
    })),
    ...returns.rows.map((r) => ({
      supplier_id: (r.supplier_id as string | null) ?? null,
      supplier_name: (r.supplier_name as string | null) ?? "",
      amount_paisa: Math.abs(num(r.total_claim_paisa)),
    })),
  ];

  const report = buildPaymentsDue({
    grns: grnFacts,
    credits,
    today: args.today,
    windowDays: args.windowDays,
  });
  const phoneBySupplier = new Map<string, string>(
    suppliers.rows.map((r) => [r.id as string, (r.phone as string | null) ?? ""]),
  );
  return {
    ...report,
    rows: report.rows.map((r) => ({
      ...r,
      supplier_phone: r.supplier_id ? (phoneBySupplier.get(r.supplier_id) ?? "") : "",
    })),
  };
}
