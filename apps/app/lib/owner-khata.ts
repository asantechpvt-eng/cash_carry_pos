// Owner khata (schema 052 flags) — the owner's own self billing, the
// second track of the self-billing family next to Staff Self Orders.
// Pure helpers + the permission matrix live in owner-khata-core.ts.
//
// Design in one paragraph: each tenant has ONE reserved customer row
// "Owner (Personal Khata)" (customers.is_owner_khata) and ONE system
// tender "Owner Khata" (payment_methods.is_owner_khata, is_credit).
// A bill charged to it is an ordinary PAID sale through the normal
// pay route: the tender's is_credit flag makes the pay chokepoint
// write the 'due' onto the reserved customer's khata (the Phase 9
// machinery, migration 010) in the same transaction. No pending
// state, no second ledger — the balance is always
// SUM(due) − SUM(payment) over khata_entries (see khataBalance in
// lib/accounting.ts). Settling appends a 'payment' entry with the
// same journal as a customer-screen wasooli (Dr Cash / Cr Khata
// Receivable); void/refund appends reversal 'payment' entries from
// the void route. Old bills are never edited.

import type { PoolClient } from "pg";
import type { SessionClaims } from "./api.ts";
import { audit } from "./api.ts";
import { fail, type ApiFailure } from "./till.ts";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  ensureChartOfAccounts,
  insertJournalEntry,
  isFailure,
  khataBalance,
  todayPkt,
} from "./accounting.ts";
import {
  OWNER_KHATA_CUSTOMER_NAME,
  OWNER_KHATA_TENDER_NAME,
  ownerKhataReservedPhone,
} from "./owner-khata-core.ts";

export * from "./owner-khata-core.ts";

export interface OwnerKhataAccount {
  customer_id: string;
  customer_name: string;
  method_id: string;
  method_name: string;
}

/**
 * Find-or-create the tenant's owner-khata anchors (reserved customer +
 * system tender), idempotently — partial unique indexes (052) make a
 * second pair impossible, and a racing second call re-reads the rows
 * the first one committed.
 */
export async function ensureOwnerKhataAccount(
  client: PoolClient,
  tenantId: string,
): Promise<OwnerKhataAccount> {
  const found = await client.query<{
    customer_id: string; method_id: string;
  }>(
    `SELECT
       (SELECT id FROM customers WHERE is_owner_khata LIMIT 1) AS customer_id,
       (SELECT id FROM payment_methods WHERE is_owner_khata LIMIT 1) AS method_id`,
  );
  let { customer_id: customerId, method_id: methodId } = found.rows[0] ?? {
    customer_id: null,
    method_id: null,
  };
  if (!customerId) {
    const phone = ownerKhataReservedPhone(tenantId);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO customers
         (tenant_id, name, phone, phone_normalized, notes, is_owner_khata)
       VALUES ($1,$2,$3,$3,$4,true)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        tenantId,
        OWNER_KHATA_CUSTOMER_NAME,
        phone,
        "The owner's personal credit — bills the owner charges to himself land here. Managed from Staff Self Orders → Owner Credit.",
      ],
    );
    customerId = ins.rows[0]?.id ?? (await client.query<{ id: string }>(
      "SELECT id FROM customers WHERE is_owner_khata LIMIT 1",
    )).rows[0].id;
  }
  if (!methodId) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO payment_methods
         (tenant_id, name, type, is_credit, is_owner_khata, sort_order)
       VALUES ($1,$2,'other',true,true,90)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [tenantId, OWNER_KHATA_TENDER_NAME],
    );
    methodId = ins.rows[0]?.id ?? (await client.query<{ id: string }>(
      "SELECT id FROM payment_methods WHERE is_owner_khata LIMIT 1",
    )).rows[0].id;
  }
  // A deactivated anchor would strand the flow — reactivate quietly,
  // like the self-order tender does.
  await client.query(
    "UPDATE payment_methods SET is_active = true WHERE id = $1 AND NOT is_active",
    [methodId],
  );
  await client.query(
    "UPDATE customers SET is_active = true WHERE id = $1 AND NOT is_active",
    [customerId],
  );
  return {
    customer_id: customerId,
    customer_name: OWNER_KHATA_CUSTOMER_NAME,
    method_id: methodId,
    method_name: OWNER_KHATA_TENDER_NAME,
  };
}

/** The reserved customer's id, or null when the account was never opened. */
export async function ownerKhataCustomerId(
  client: PoolClient,
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    "SELECT id FROM customers WHERE is_owner_khata LIMIT 1",
  );
  return res.rows[0]?.id ?? null;
}

/** Current outstanding on the owner's khata (0 when never opened). */
export async function ownerKhataOutstanding(
  client: PoolClient,
): Promise<number> {
  const customerId = await ownerKhataCustomerId(client);
  if (!customerId) return 0;
  return khataBalance(client, customerId);
}

export interface OwnerKhataBill {
  order_id: string;
  order_number: number;
  created_at: string;
  items_count: number;
  amount_paisa: number;
  /** Who physically rang the bill (the payment row's created_by). */
  rang_by_user_id: string;
  rang_by_name: string;
}

export interface OwnerKhataOverview {
  outstanding_paisa: number;
  week: { bills: number; total_paisa: number };
  month: { bills: number; total_paisa: number };
  /** Paid owner-khata bills in the requested month (newest first). */
  bills: OwnerKhataBill[];
}

/**
 * The owner's record: outstanding + this-week / this-month (Asia/
 * Karachi) self-billing totals + the bill list for one month. A
 * "bill" is a PAID order carrying an Owner Khata payment; voided /
 * refunded bills drop out of the totals (their khata due is reversed
 * by the void route), so the record always matches the balance.
 */
export async function ownerKhataOverview(
  client: PoolClient,
  period: string,
): Promise<OwnerKhataOverview> {
  const customerId = await ownerKhataCustomerId(client);
  const outstanding = customerId ? await khataBalance(client, customerId) : 0;
  const empty = { bills: 0, total_paisa: 0 };
  if (!customerId) return { outstanding_paisa: 0, week: empty, month: empty, bills: [] };

  const sums = await client.query<{
    week_bills: number; week_total: number; month_bills: number; month_total: number;
  }>(
    `SELECT
       count(*) FILTER (WHERE (o.created_at AT TIME ZONE 'Asia/Karachi') >= date_trunc('week', now() AT TIME ZONE 'Asia/Karachi'))::int AS week_bills,
       COALESCE(sum(p.amount_paisa) FILTER (WHERE (o.created_at AT TIME ZONE 'Asia/Karachi') >= date_trunc('week', now() AT TIME ZONE 'Asia/Karachi')), 0)::int AS week_total,
       count(*) FILTER (WHERE to_char(o.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM'))::int AS month_bills,
       COALESCE(sum(p.amount_paisa) FILTER (WHERE to_char(o.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM')), 0)::int AS month_total
     FROM order_payments p
     JOIN orders o ON o.id = p.order_id
     JOIN payment_methods pm ON pm.id = p.payment_method_id AND pm.is_owner_khata
     WHERE o.status = 'paid' AND o.customer_id = $1`,
    [customerId],
  );
  const s = sums.rows[0];
  const billsRes = await client.query<OwnerKhataBill>(
    `SELECT o.id AS order_id, o.order_number,
            o.created_at::text AS created_at,
            (SELECT count(*)::int FROM order_items l WHERE l.order_id = o.id) AS items_count,
            p.amount_paisa,
            p.created_by AS rang_by_user_id,
            COALESCE(u.full_name, 'Staff') AS rang_by_name
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       JOIN payment_methods pm ON pm.id = p.payment_method_id AND pm.is_owner_khata
       LEFT JOIN users u ON u.id = p.created_by
      WHERE o.status = 'paid' AND o.customer_id = $1
        AND to_char(o.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = $2
      ORDER BY o.created_at DESC
      LIMIT 200`,
    [customerId, period],
  );
  return {
    outstanding_paisa: outstanding,
    week: { bills: s?.week_bills ?? 0, total_paisa: s?.week_total ?? 0 },
    month: { bills: s?.month_bills ?? 0, total_paisa: s?.month_total ?? 0 },
    bills: billsRes.rows,
  };
}

/** The owner's row for the unified self-billing record (one month). */
export async function ownerKhataRecordForPeriod(
  client: PoolClient,
  period: string,
): Promise<{ bills: number; total_paisa: number; outstanding_paisa: number } | null> {
  const customerId = await ownerKhataCustomerId(client);
  if (!customerId) return null;
  const res = await client.query<{ bills: number; total: number }>(
    `SELECT count(*)::int AS bills, COALESCE(sum(p.amount_paisa), 0)::int AS total
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
       JOIN payment_methods pm ON pm.id = p.payment_method_id AND pm.is_owner_khata
      WHERE o.status = 'paid' AND o.customer_id = $1
        AND to_char(o.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM') = $2`,
    [customerId, period],
  );
  return {
    bills: res.rows[0]?.bills ?? 0,
    total_paisa: res.rows[0]?.total ?? 0,
    outstanding_paisa: await khataBalance(client, customerId),
  };
}

/**
 * SETTLE: the owner pays money back into the till against his khata —
 * a 'payment' khata entry with the customer-screen wasooli journal
 * (Dr Cash / Cr Khata Receivable). Old bills are never touched.
 * Over-settling past the outstanding is refused (a credit balance on
 * the owner's own khata would be a bookkeeping fiction).
 */
export async function settleOwnerKhata(
  client: PoolClient,
  session: SessionClaims,
  amountPaisa: number,
  note: string | null,
): Promise<{ balance_paisa: number } | ApiFailure> {
  const account = await ensureOwnerKhataAccount(client, session.tenantId);
  const balance = await khataBalance(client, account.customer_id);
  if (amountPaisa > balance) {
    return fail(400, {
      error: `That is more than the outstanding credit balance (${balance} paisa).`,
      code: "OWNER_KHATA_OVERPAY",
    });
  }
  const today = await todayPkt(client);
  const closed = await assertPeriodOpen(client, null, today);
  if (closed) return closed;
  await ensureChartOfAccounts(client, session.tenantId);
  const entry = await insertJournalEntry(client, session, {
    branchId: null,
    entryDate: today,
    source: "khata",
    sourceRef: account.customer_id,
    memo: "Owner credit — settle (repayment into till)",
    lines: [
      { code: ACCOUNT_CODES.cash, debit: amountPaisa, credit: 0 },
      { code: ACCOUNT_CODES.khataReceivable, debit: 0, credit: amountPaisa },
    ],
  });
  if (isFailure(entry)) return entry;
  await client.query(
    `INSERT INTO khata_entries
       (tenant_id, customer_id, kind, amount_paisa, note, journal_entry_id, created_by)
     VALUES ($1,$2,'payment',$3,$4,$5,$6)`,
    [
      session.tenantId,
      account.customer_id,
      amountPaisa,
      note ?? "Owner credit settle",
      (entry as { id: string }).id,
      session.userId,
    ],
  );
  await audit(client, session, "owner_khata.settle", "customer", account.customer_id, {
    amount_paisa: amountPaisa,
  });
  return { balance_paisa: await khataBalance(client, account.customer_id) };
}
