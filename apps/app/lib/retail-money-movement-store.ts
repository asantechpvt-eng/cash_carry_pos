// Money movements hit the books (213, owner Dec 9, 2026: "Bank sy
// cash _ nhi horha supplier payment krny sy" + "Day close proper
// mange nhi hai").
//
// Before 213 a supplier payment / customer receipt posted NO
// journal and named NO bank — the method rode in the note. Bank
// cash therefore never moved when a supplier was paid from the
// bank, and Day Close counted bank money as drawer cash. Now:
//
//   supplier payment  Dr Supplier Payable (2010)
//                     Cr Cash / Bank / Card Clearing / Other Clearing
//   customer receipt  Dr Cash / Bank / Card Clearing / Other Clearing
//                     Cr Khata Receivable (1100)
//   drawer bank deposit  Dr Bank (1040) / Cr Cash (1000)
//
// Bank balances (fetchBankBalances) are computed from the same
// rows the reports read — bank bills + split bank legs + drawer
// deposits + customer bank receipts − supplier bank payments — so
// the balance the owner sees can never disagree with A-21/A-27.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  ensureChartOfAccounts,
  insertJournalEntry,
  isFailure,
  type ApiFailure,
} from "@/lib/accounting";
import { fail } from "@/lib/till";
import {
  methodNeedsBank,
  paymentMethodAccountCode,
  type PaymentMethod,
} from "@/lib/retail-payment-method";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the bank a payment names. Bank Transfer / Cheque must
 * name an ACTIVE bank when the tenant has banks to choose from
 * (one bank = that bank, no needless refusal); with no banks at
 * all the payment still records, unassigned, and reads that way in
 * the bank reports. A named bank that is unknown/inactive is a
 * plain refusal. Non-bank methods never carry a bank.
 */
export async function resolvePaymentBankId(
  client: PoolClient,
  method: PaymentMethod,
  raw: unknown,
): Promise<{ bankId: string | null; bankName: string | null } | { error: string }> {
  if (!methodNeedsBank(method)) return { bankId: null, bankName: null };
  const banks = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM retail_banks WHERE is_active = true ORDER BY name",
  );
  if (raw !== undefined && raw !== null && raw !== "") {
    if (typeof raw !== "string" || !UUID_RE.test(raw)) {
      return { error: "bankId must be a valid id" };
    }
    const bank = banks.rows.find((b) => b.id === raw);
    if (!bank) return { error: "That bank is not available — pick an active bank." };
    return { bankId: bank.id, bankName: bank.name };
  }
  if (banks.rows.length === 1) {
    return { bankId: banks.rows[0].id, bankName: banks.rows[0].name };
  }
  if (banks.rows.length > 1) {
    return { error: "Pick the bank this payment goes through." };
  }
  return { bankId: null, bankName: null };
}

export interface BankBalance {
  bank_id: string | null;
  bank_name: string;
  /** All-time net: money in − money out for this bank. */
  balance_paisa: number;
  in_paisa: number;
  out_paisa: number;
}

/**
 * All-time bank balances from the same rows A-21/A-27 read:
 * in  = bank bills + split bank legs + drawer deposits
 *       + customer bank receipts (bank_transfer/cheque)
 * out = supplier bank payments (bank_transfer/cheque)
 * Card money settles to the bank too but rides Card Clearing in
 * the journal and A-27's card column — it is not counted here, so
 * this balance is the transfer/deposit bank position the owner
 * checks after paying a supplier from the bank.
 */
export async function fetchBankBalances(
  client: PoolClient,
): Promise<BankBalance[]> {
  const res = await client.query(
    `SELECT bank_id, bank_name,
            COALESCE(SUM(in_paisa), 0) AS in_paisa,
            COALESCE(SUM(out_paisa), 0) AS out_paisa
       FROM (
         SELECT s.payment_bank_id AS bank_id, b.name AS bank_name,
                s.total_paisa AS in_paisa, 0 AS out_paisa
           FROM retail_sales s
           LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
          WHERE s.status = 'completed' AND s.payment_method = 'bank_transfer'
         UNION ALL
         SELECT (leg->>'paymentBankId')::uuid, b.name,
                (leg->>'amountPaisa')::bigint, 0
           FROM retail_sales s
           CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(s.split_legs) = 'array' THEN s.split_legs ELSE '[]'::jsonb END
           ) AS leg
           LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
          WHERE s.status = 'completed' AND s.payment_method = 'split'
            AND leg->>'method' = 'bank_transfer'
         UNION ALL
         SELECT m.bank_id, b.name, m.amount_paisa, 0
           FROM retail_cash_movements m
           LEFT JOIN retail_banks b ON b.id = m.bank_id
          WHERE m.kind = 'bank_deposit'
         UNION ALL
         SELECT t.bank_id, b.name, -t.amount_paisa, 0
           FROM credit_transactions t
           LEFT JOIN retail_banks b ON b.id = t.bank_id
          WHERE t.kind = 'payment'
            AND t.payment_method IN ('bank_transfer', 'cheque')
         UNION ALL
         SELECT t.bank_id, b.name, 0, -t.amount_paisa
           FROM supplier_transactions t
           LEFT JOIN retail_banks b ON b.id = t.bank_id
          WHERE t.kind = 'payment'
            AND t.payment_method IN ('bank_transfer', 'cheque')
       ) rows
      GROUP BY bank_id, bank_name
      ORDER BY bank_name NULLS LAST`,
  );
  const balances: BankBalance[] = res.rows.map((r) => {
    const inPaisa = num(r.in_paisa);
    const outPaisa = num(r.out_paisa);
    return {
      bank_id: (r.bank_id as string | null) ?? null,
      bank_name: (r.bank_name as string | null) ?? "Unassigned",
      in_paisa: inPaisa,
      out_paisa: outPaisa,
      balance_paisa: inPaisa - outPaisa,
    };
  });
  // Active banks with no movement yet still show (balance Rs 0) so
  // the picker/balance line is never mysteriously empty.
  const banks = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM retail_banks WHERE is_active = true ORDER BY name",
  );
  for (const b of banks.rows) {
    if (!balances.some((x) => x.bank_id === b.id)) {
      balances.push({
        bank_id: b.id,
        bank_name: b.name,
        in_paisa: 0,
        out_paisa: 0,
        balance_paisa: 0,
      });
    }
  }
  return balances.sort((a, b) => a.bank_name.localeCompare(b.bank_name));
}

async function postMoneyJournal(
  client: PoolClient,
  session: SessionClaims,
  args: {
    branchId: string | null;
    entryDate: string;
    sourceRef: string;
    memo: string;
    debitCode: string;
    creditCode: string;
    amountPaisa: number;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  await ensureChartOfAccounts(client, session.tenantId);
  if (args.branchId) {
    const closed = await assertPeriodOpen(client, args.branchId, args.entryDate);
    if (closed) return closed;
  }
  const entry = await insertJournalEntry(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    source: "manual",
    sourceRef: args.sourceRef,
    memo: args.memo,
    lines: [
      { code: args.debitCode, debit: args.amountPaisa, credit: 0 },
      { code: args.creditCode, debit: 0, credit: args.amountPaisa },
    ],
  });
  if (isFailure(entry)) return entry;
  return { journalEntryId: entry.id as string };
}

/** Supplier payment: Dr Supplier Payable / Cr Cash-or-Bank. */
export async function journalSupplierPayment(
  client: PoolClient,
  session: SessionClaims,
  args: {
    txId: string;
    supplierName: string;
    method: PaymentMethod;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.txId,
    memo: `Supplier payment — ${args.supplierName}`,
    debitCode: ACCOUNT_CODES.supplierPayable,
    creditCode: paymentMethodAccountCode(args.method),
    amountPaisa: args.amountPaisa,
  });
}

/** Customer receipt: Dr Cash-or-Bank / Cr Khata Receivable. */
export async function journalCustomerReceipt(
  client: PoolClient,
  session: SessionClaims,
  args: {
    txId: string;
    customerName: string;
    method: PaymentMethod;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.txId,
    memo: `Customer payment received — ${args.customerName}`,
    debitCode: paymentMethodAccountCode(args.method),
    creditCode: ACCOUNT_CODES.khataReceivable,
    amountPaisa: args.amountPaisa,
  });
}

/** Drawer cash deposited to the bank: Dr Bank / Cr Cash. */
export async function journalBankDeposit(
  client: PoolClient,
  session: SessionClaims,
  args: {
    movementId: string;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.movementId,
    memo: "Bank deposit from drawer",
    debitCode: ACCOUNT_CODES.bank,
    creditCode: ACCOUNT_CODES.cash,
    amountPaisa: args.amountPaisa,
  });
}

export { fail, isFailure };
export type { ApiFailure };

/** Thrown inside withTenant so a failed journal rolls the whole
 *  payment back — a payment row without its journal is exactly
 *  the pre-213 bug. Routes catch it and answer plainly. */
export class MoneyJournalError extends Error {
  status: number;
  constructor(failure: ApiFailure) {
    super(String(failure.payload?.error ?? "The money could not be recorded."));
    this.status = failure.status;
  }
}
