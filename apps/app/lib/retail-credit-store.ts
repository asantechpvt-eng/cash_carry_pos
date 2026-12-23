// DB access for the retail credit ledger (039, Retail POS C2).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant. The pure
// rules (outstanding, FIFO aging, limits) live in lib/retail-credit.ts;
// this module only moves rows and shapes them for the API.
import type { PoolClient } from "pg";
import {
  computeAging,
  creditUsagePercent,
  isOverLimit,
  type AgingBuckets,
} from "@/lib/retail-credit";
import { splitLegsFromStored } from "@/lib/retail-split";
import type { SplitLeg } from "@/lib/retail-sale";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface CreditCustomerSummary {
  id: string;
  name: string;
  phone: string;
  /** Address — duplicate naam walay customers ko alag pehchanne ke
   *  liye (owner Dec 23: zeeshan gill duplicate, select nahi ho
   *  raha tha). */
  address: string;
  customer_type: string;
  /** Salesman assigned to recovery follow-up (064, Wave 2 e5). */
  retail_salesman_id: string | null;
  salesman_name: string | null;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number;
  over_limit: boolean;
  aging: AgingBuckets;
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

interface LedgerRow {
  id: string;
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
  note: string | null;
  created_by: string | null;
  approved_by: string | null;
  created_at: string;
  /** (Dec 3, split clarity) The sale's split legs when the entry
   *  came from a split bill — the ledger shows the breakdown
   *  ("Split: Cash Rs X · Card Rs Y · Credit Rs Z") under the
   *  row. Null for plain entries. */
  /** (Owner Dec 9) How a payment was made — "Card" / "Bank
   *  Transfer" / "Cash" badge on the ledger row. */
  payment_method: string | null;
  bank_name: string | null;
  split_legs: SplitLeg[] | null;
  /** The split sale's full total (the entry amount is only the
   *  credit portion). Null when not a split sale. */
  sale_total_paisa: number | null;
}

async function fetchEntriesFor(
  client: PoolClient,
  customerIds: string[],
  branchId: string | null = null,
): Promise<Map<string, LedgerRow[]>> {
  const byCustomer = new Map<string, LedgerRow[]>();
  if (customerIds.length === 0) return byCustomer;
  const res = await client.query(
    `SELECT ct.id, ct.customer_id, ct.kind, ct.amount_paisa, ct.sale_id,
            ct.note, ct.created_by, ct.approved_by, ct.created_at,
            ct.payment_method, b.name AS bank_name,
            s.split_legs AS sale_split_legs,
            s.total_paisa AS sale_total_paisa
       FROM credit_transactions ct
       LEFT JOIN retail_sales s ON s.id = ct.sale_id
       LEFT JOIN retail_banks b ON b.id = ct.bank_id
      WHERE ct.customer_id = ANY($1)
        AND ($2::uuid IS NULL OR COALESCE(s.branch_id, ct.branch_id) = $2)
      ORDER BY ct.created_at, ct.id`,
    [customerIds, branchId],
  );
  for (const row of res.rows) {
    const entry: LedgerRow = {
      id: row.id as string,
      kind: row.kind as string,
      amount_paisa: num(row.amount_paisa),
      sale_id: (row.sale_id as string) ?? null,
      note: (row.note as string) ?? null,
      created_by: (row.created_by as string) ?? null,
      approved_by: (row.approved_by as string) ?? null,
      created_at: row.created_at as string,
      payment_method: (row.payment_method as string | null) ?? null,
      bank_name: (row.bank_name as string | null) ?? null,
      split_legs: (() => {
        const legs = splitLegsFromStored(row.sale_split_legs);
        return legs.length > 0 ? legs : null;
      })(),
      sale_total_paisa:
        row.sale_total_paisa === null || row.sale_total_paisa === undefined
          ? null
          : num(row.sale_total_paisa),
    };
    const list = byCustomer.get(row.customer_id as string) ?? [];
    list.push(entry);
    byCustomer.set(row.customer_id as string, list);
  }
  return byCustomer;
}

function summarize(
  customer: Record<string, unknown>,
  entries: LedgerRow[],
  now: Date,
): CreditCustomerSummary {
  const limit = num(customer.credit_limit_paisa);
  const aging = computeAging(entries, now);
  const outstanding = aging.outstandingPaisa;
  let lastPurchase: string | null = null;
  let lastPayment: string | null = null;
  for (const e of entries) {
    if (e.kind === "credit_sale" || e.kind === "opening") {
      if (!lastPurchase || e.created_at > lastPurchase) lastPurchase = e.created_at;
    }
    if (e.kind === "payment") {
      if (!lastPayment || e.created_at > lastPayment) lastPayment = e.created_at;
    }
  }
  return {
    id: customer.id as string,
    name: customer.name as string,
    phone: customer.phone as string,
    address: (customer.address as string) ?? "",
    customer_type: customer.customer_type as string,
    retail_salesman_id: (customer.retail_salesman_id as string | null) ?? null,
    salesman_name: (customer.salesman_name as string | null) ?? null,
    credit_limit_paisa: limit,
    outstanding_paisa: outstanding,
    usage_percent: creditUsagePercent(outstanding, limit),
    over_limit: isOverLimit(outstanding, limit),
    aging: aging.buckets,
    last_purchase_at: lastPurchase,
    last_payment_at: lastPayment,
  };
}

const CUSTOMER_SELECT = `SELECT c.id, c.name, COALESCE(c.phone, '') AS phone, COALESCE(c.address, '') AS address, c.customer_type, c.credit_limit_paisa,
                                  c.retail_salesman_id, u.full_name AS salesman_name
                           FROM customers c
                           LEFT JOIN users u ON u.id = c.retail_salesman_id
                          WHERE c.merged_into_id IS NULL AND c.is_active = true`;

/** Every active customer with their credit position (the ledger
 *  screen's list — customers without a line simply read limit 0 /
 *  outstanding 0, so a limit can be set on anyone from here). */
export async function fetchCreditCustomers(
  client: PoolClient,
  branchId: string | null = null,
): Promise<CreditCustomerSummary[]> {
  const customers = await client.query(`${CUSTOMER_SELECT} ORDER BY name`);
  const entries = await fetchEntriesFor(
    client,
    customers.rows.map((r) => r.id as string),
    branchId,
  );
  const now = new Date();
  return customers.rows
    .map((c) => summarize(c, entries.get(c.id as string) ?? [], now))
    .sort(
      (a, b) =>
        b.outstanding_paisa - a.outstanding_paisa || a.name.localeCompare(b.name),
    );
}

/** One customer's full ledger: header figures + every entry, newest
 *  first for display (aging is computed oldest-first inside). */
export async function fetchCustomerLedger(
  client: PoolClient,
  customerId: string,
  branchId: string | null = null,
) {
  const res = await client.query(
    `SELECT c.id, c.name, COALESCE(c.phone, '') AS phone, COALESCE(c.address, '') AS address, c.customer_type, c.credit_limit_paisa,
            c.retail_salesman_id, u.full_name AS salesman_name
       FROM customers c
       LEFT JOIN users u ON u.id = c.retail_salesman_id
      WHERE c.id = $1 AND c.merged_into_id IS NULL AND c.is_active = true`,
    [customerId],
  );
  const customer = res.rows[0] as Record<string, unknown> | undefined;
  if (!customer) return null;
  const entriesByCustomer = await fetchEntriesFor(client, [customerId], branchId);
  const entries = entriesByCustomer.get(customerId) ?? [];
  const summary = summarize(customer, entries, new Date());
  const withBalance: (LedgerRow & { balance_after_paisa: number })[] = [];
  let running = 0;
  for (const e of entries) {
    running += e.amount_paisa;
    withBalance.push({ ...e, balance_after_paisa: running });
  }
  withBalance.reverse();
  return { ...summary, entries: withBalance };
}

/** Current outstanding for one customer (0 when they have no rows). */
export async function fetchOutstanding(
  client: PoolClient,
  customerId: string,
): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS outstanding
       FROM credit_transactions WHERE customer_id = $1`,
    [customerId],
  );
  return num(res.rows[0]?.outstanding);
}

/** Does this customer exist (active, unmerged) in this tenant? */
export async function customerExists(
  client: PoolClient,
  customerId: string,
): Promise<boolean> {
  const res = await client.query(
    `SELECT id FROM customers
      WHERE id = $1 AND merged_into_id IS NULL AND is_active = true`,
    [customerId],
  );
  return res.rowCount !== 0;
}

/** Insert one ledger row and return its id + the new outstanding.
 *  The caller has already validated the amount's sign convention
 *  for the kind: payments are passed NEGATIVE, openings positive.
 *  (213) paymentMethod/bankId/branchId record how the money moved —
 *  a bank receipt without them was counted as drawer cash. */
export async function insertCreditEntry(
  client: PoolClient,
  args: {
    tenantId: string;
    customerId: string;
    kind: "payment" | "opening" | "adjustment";
    amountPaisa: number;
    note: string | null;
    createdBy: string;
    /** (Dec 7, Record Payment date) The entry's business date as an
     *  ISO timestamptz — noon Asia/Karachi on the chosen day, so the
     *  PKT-date reads (ledger, Shift Close money-received) land on
     *  that day. Absent = the row keeps created_at DEFAULT now(). */
    createdAt?: string | null;
    paymentMethod?: string | null;
    capitalPerson?: string | null;
    bankId?: string | null;
    branchId?: string | null;
    /** (Mixfix A4) Actor till stamp; ensured here when absent. */
    tillCounterNo?: number | null;
  },
): Promise<{ id: string; outstanding_paisa: number }> {
  // (Mixfix A4, Dec 17) Ensure the actor's till identity BEFORE
  // the insert and stamp it explicitly: a first-ever entry used
  // to insert before ensure ran, the 247 trigger stamped NULL,
  // and reads COALESCE(stamp, current till) then retro-moved the
  // entry whenever the identity later changed.
  const tillCounterNo =
    args.tillCounterNo !== undefined
      ? args.tillCounterNo
      : await ensureTillCounterNo(client, args.tenantId, args.createdBy);
  const res = await client.query<{ id: string }>(
    `INSERT INTO credit_transactions
       (tenant_id, customer_id, kind, amount_paisa, note, created_by,
        payment_method, bank_id, branch_id, capital_person, till_counter_no${args.createdAt ? ", created_at" : ""})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${args.createdAt ? ", $12::timestamptz" : ""})
     RETURNING id`,
    [
      args.tenantId,
      args.customerId,
      args.kind,
      args.amountPaisa,
      args.note,
      args.createdBy,
      args.paymentMethod ?? null,
      args.bankId ?? null,
      args.branchId ?? null,
      args.capitalPerson ?? null,
      tillCounterNo,
      ...(args.createdAt ? [args.createdAt] : []),
    ],
  );
  return {
    id: res.rows[0]?.id ?? null,
    outstanding_paisa: await fetchOutstanding(client, args.customerId),
  };
}
