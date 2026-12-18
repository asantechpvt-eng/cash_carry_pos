// Money movements hit the books (213, owner Dec 9, 2026: "Bank sy
// cash _ nhi horha supplier payment krny sy" + "Day close proper
// mange nhi hai").
//
// Before 213 a supplier payment / customer receipt posted NO
// journal and named NO bank — the method rode in the note. Bank
// cash therefore never moved when a supplier was paid from the
// bank, and Shift Close counted bank money as drawer cash. Now:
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
  methodUsesCardBank,
  paymentMethodAccountCode,
  type PaymentMethod,
} from "@/lib/retail-payment-method";
import { CARD_BANK_ID_SQL, CARD_BANK_NAME_SQL, fetchCardBank } from "@/lib/retail-banks";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the bank a payment names. (218, owner Dec 9) Card money
 * always goes through the shop's separate Card Bank — never the
 * bank-transfer bank — so the ledger shows card on its own. Bank
 * Transfer / Cheque name an ACTIVE bank (the Card Bank is not a
 * transfer candidate: with MEEZAN + Card Bank the transfer bank is
 * MEEZAN with no needless pick); with no banks at all the payment
 * still records, unassigned. A named bank that is unknown/inactive
 * is a plain refusal. Cash / JazzCash / EasyPaisa carry no bank.
 */
export async function resolvePaymentBankId(
  client: PoolClient,
  method: PaymentMethod,
  raw: unknown,
): Promise<{ bankId: string | null; bankName: string | null } | { error: string }> {
  if (methodUsesCardBank(method)) {
    const cardBank = await fetchCardBank(client);
    return cardBank
      ? { bankId: cardBank.id, bankName: cardBank.name }
      : { bankId: null, bankName: null };
  }
  if (!methodNeedsBank(method)) return { bankId: null, bankName: null };
  const banks = await client.query<{ id: string; name: string; is_card_bank: boolean }>(
    "SELECT id, name, is_card_bank FROM retail_banks WHERE is_active = true ORDER BY name",
  );
  if (raw !== undefined && raw !== null && raw !== "") {
    if (typeof raw !== "string" || !UUID_RE.test(raw)) {
      return { error: "bankId must be a valid id" };
    }
    const bank = banks.rows.find((b) => b.id === raw);
    if (!bank) return { error: "That bank is not available — pick an active bank." };
    return { bankId: bank.id, bankName: bank.name };
  }
  const transferBanks = banks.rows.filter((b) => !b.is_card_bank);
  if (transferBanks.length === 1) {
    return { bankId: transferBanks[0].id, bankName: transferBanks[0].name };
  }
  if (transferBanks.length > 1) {
    return { error: "Pick the bank this payment goes through." };
  }
  return { bankId: null, bankName: null };
}

export interface BankBalance {
  bank_id: string | null;
  bank_name: string;
  /** (218) "card" money and "bank" money are separate balances —
   *  never merged into one figure, even on the same bank. */
  channel: "card" | "bank";
  is_card_bank: boolean;
  /** All-time net for this channel: money in − money out. */
  balance_paisa: number;
  in_paisa: number;
  out_paisa: number;
}

/**
 * All-time balances from the same rows A-21/A-27 read, split by
 * channel so Card and Bank never merge (218, owner Dec 9):
 *   card channel = card bills + split card legs
 *                  + customer card receipts − supplier card payments
 *                  (posts to the separate Card Bank)
 *   bank channel = bank bills + split bank legs + drawer deposits
 *                  + customer bank receipts − supplier bank payments
 */
export async function fetchBankBalances(
  client: PoolClient,
): Promise<BankBalance[]> {
  const res = await client.query(
    `SELECT bank_id, bank_name, channel, is_card_bank,
            COALESCE(SUM(in_paisa), 0) AS in_paisa,
            COALESCE(SUM(out_paisa), 0) AS out_paisa
       FROM (
         SELECT s.payment_bank_id AS bank_id, b.name AS bank_name,
                'bank' AS channel, COALESCE(b.is_card_bank, false) AS is_card_bank,
                (s.total_paisa - COALESCE(s.return_offset_paisa, 0)) AS in_paisa, 0 AS out_paisa
           FROM retail_sales s
           LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
          WHERE s.status = 'completed' AND s.payment_method = 'bank_transfer'
         UNION ALL
         SELECT COALESCE(${CARD_BANK_ID_SQL}, s.payment_bank_id),
                COALESCE(${CARD_BANK_NAME_SQL}, b.name), 'card',
                COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false),
                (s.total_paisa - COALESCE(s.return_offset_paisa, 0)), 0
           FROM retail_sales s
           LEFT JOIN retail_banks b ON b.id = s.payment_bank_id
          WHERE s.status = 'completed' AND s.payment_method = 'card'
         UNION ALL
         SELECT CASE WHEN leg->>'method' = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, (leg->>'paymentBankId')::uuid)
                     ELSE (leg->>'paymentBankId')::uuid END,
                CASE WHEN leg->>'method' = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name)
                     ELSE b.name END,
                CASE WHEN leg->>'method' = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN leg->>'method' = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                (leg->>'amountPaisa')::bigint, 0
           FROM retail_sales s
           CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(s.split_legs) = 'array' THEN s.split_legs ELSE '[]'::jsonb END
           ) AS leg
           LEFT JOIN retail_banks b ON b.id = (leg->>'paymentBankId')::uuid
          WHERE s.status = 'completed' AND s.payment_method = 'split'
            AND leg->>'method' IN ('bank_transfer', 'card')
         UNION ALL
         SELECT m.bank_id, b.name, 'bank', COALESCE(b.is_card_bank, false),
                m.amount_paisa, 0
           FROM retail_cash_movements m
           LEFT JOIN retail_banks b ON b.id = m.bank_id
          WHERE m.kind = 'bank_deposit'
         UNION ALL
         -- (227) Receiving by Bank Transfer / Card: IN to that bank.
         SELECT CASE WHEN m.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) ELSE m.bank_id END,
                CASE WHEN m.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name) ELSE b.name END,
                CASE WHEN m.payment_method = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN m.payment_method = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                m.amount_paisa, 0
           FROM retail_cash_movements m
           LEFT JOIN retail_banks b ON b.id = m.bank_id
          WHERE m.kind = 'receiving'
            AND m.payment_method IN ('bank_transfer', 'card')
         UNION ALL
         SELECT CASE WHEN t.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) ELSE t.bank_id END,
                CASE WHEN t.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name) ELSE b.name END,
                CASE WHEN t.payment_method = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN t.payment_method = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                -t.amount_paisa, 0
           FROM credit_transactions t
           LEFT JOIN retail_banks b ON b.id = t.bank_id
          WHERE t.kind = 'payment'
            AND t.payment_method IN ('bank_transfer', 'cheque', 'card')
         UNION ALL
         SELECT CASE WHEN t.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, t.bank_id) ELSE t.bank_id END,
                CASE WHEN t.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name) ELSE b.name END,
                CASE WHEN t.payment_method = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN t.payment_method = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                0, -t.amount_paisa
           FROM supplier_transactions t
           LEFT JOIN retail_banks b ON b.id = t.bank_id
          WHERE t.kind = 'payment'
            AND t.payment_method IN ('bank_transfer', 'cheque', 'card')
         UNION ALL
         -- (229) Head Office paid by Bank Transfer / Card: OUT of
         -- that bank, same leg the Head Office ledger reads.
         SELECT CASE WHEN m.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, m.bank_id) ELSE m.bank_id END,
                CASE WHEN m.payment_method = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name) ELSE b.name END,
                CASE WHEN m.payment_method = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN m.payment_method = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                0, m.amount_paisa
           FROM retail_cash_movements m
           LEFT JOIN retail_banks b ON b.id = m.bank_id
          WHERE m.kind = 'owner_cash_out'
            AND m.payment_method IN ('bank_transfer', 'card')
         UNION ALL
         -- (219) Expense paid by Card / Bank Transfer: OUT of the
         -- Card Bank / chosen bank, same leg A-21 mentions.
         SELECT CASE WHEN e.paid_from = 'card'
                     THEN COALESCE(${CARD_BANK_ID_SQL}, e.bank_id) ELSE e.bank_id END,
                CASE WHEN e.paid_from = 'card'
                     THEN COALESCE(${CARD_BANK_NAME_SQL}, b.name) ELSE b.name END,
                CASE WHEN e.paid_from = 'card' THEN 'card' ELSE 'bank' END,
                CASE WHEN e.paid_from = 'card'
                     THEN COALESCE((SELECT true FROM retail_banks cb WHERE cb.is_card_bank = true AND cb.is_active = true LIMIT 1), b.is_card_bank, false)
                     ELSE COALESCE(b.is_card_bank, false) END,
                0, e.amount_paisa
           FROM expenses e
           LEFT JOIN retail_banks b ON b.id = e.bank_id
          WHERE e.status = 'active'
            AND e.paid_from IN ('bank', 'card')
       ) rows
      GROUP BY bank_id, bank_name, channel, is_card_bank
      ORDER BY channel, bank_name NULLS LAST`,
  );
  const balances: BankBalance[] = res.rows.map((r) => {
    const inPaisa = num(r.in_paisa);
    const outPaisa = num(r.out_paisa);
    return {
      bank_id: (r.bank_id as string | null) ?? null,
      bank_name: (r.bank_name as string | null) ?? "Unassigned",
      channel: r.channel as "card" | "bank",
      is_card_bank: r.is_card_bank === true,
      in_paisa: inPaisa,
      out_paisa: outPaisa,
      balance_paisa: inPaisa - outPaisa,
    };
  });
  // Active banks with no movement yet still show (balance Rs 0) in
  // their own channel — the Card Bank as Card, others as Bank — so
  // both balances are always visible separately.
  const banks = await client.query<{ id: string; name: string; is_card_bank: boolean }>(
    "SELECT id, name, is_card_bank FROM retail_banks WHERE is_active = true ORDER BY name",
  );
  for (const b of banks.rows) {
    const channel = b.is_card_bank ? "card" : "bank";
    if (!balances.some((x) => x.bank_id === b.id && x.channel === channel)) {
      balances.push({
        bank_id: b.id,
        bank_name: b.name,
        channel,
        is_card_bank: b.is_card_bank === true,
        in_paisa: 0,
        out_paisa: 0,
        balance_paisa: 0,
      });
    }
  }
  return balances.sort(
    (a, b) =>
      a.channel.localeCompare(b.channel) || a.bank_name.localeCompare(b.bank_name),
  );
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

/** Ledger-visible method suffix: " (Card — Card Bank)" / " (Bank
 *  Transfer — MEEZAN)" so Account Transactions shows at a glance
 *  whether the money was card or bank (218, owner Dec 9). */
function methodMemoSuffix(method: PaymentMethod, bankName?: string | null, capitalPerson?: string | null): string {
  const label =
    method === "card" ? "Card"
    : method === "bank_transfer" ? "Bank Transfer"
    : method === "cheque" ? "Cheque"
    : method === "jazzcash" ? "JazzCash"
    : method === "easypaisa" ? "EasyPaisa"
    : method === "owner_pocket" ? "ACC Account"
    : "Cash";
  if (method === "owner_pocket" && capitalPerson?.trim()) return ` (ACC Account — ${capitalPerson.trim()})`;
  return bankName ? ` (${label} — ${bankName})` : ` (${label})`;
}

/** Supplier payment: Dr Supplier Payable / Cr Cash-or-Bank. */
export async function journalSupplierPayment(
  client: PoolClient,
  session: SessionClaims,
  args: {
    txId: string;
    supplierName: string;
    method: PaymentMethod;
    bankName?: string | null;
    capitalPerson?: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.txId,
    memo: `Supplier payment — ${args.supplierName}${methodMemoSuffix(args.method, args.bankName, args.capitalPerson)}`,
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
    bankName?: string | null;
    capitalPerson?: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.txId,
    memo: `Customer payment received — ${args.customerName}${methodMemoSuffix(args.method, args.bankName, args.capitalPerson)}`,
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

/** (223, owner Dec 10) Till receiving: cash in at the counter
 * without a bill or khata (owner cash in, misc receiving).
 * Dr Cash / Cr Other Income — Account Transactions and Account
 * Heads read this same journal, so the receiving shows the same
 * value everywhere (Dec 9 tie-out rule).
 * (225, owner Dec 10 ~03:45) The receiving now carries its TYPE:
 * the journal credits the selected head (an income head, or
 * Owner's Equity for ACC Account) and the memo names it, so it
 * is always clear kis cheez ki receiving hai. */
export async function journalReceiving(
  client: PoolClient,
  session: SessionClaims,
  args: {
    movementId: string;
    note: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
    /** Selected type head; absent = Other Income (pre-225 rows). */
    creditCode?: string;
    typeName?: string | null;
    partyName?: string | null;
    /** (227) How the money came — debit side follows it. */
    paymentMethod?: PaymentMethod;
    bankName?: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  const type = args.typeName?.trim() || "Other Income";
  const note = args.note?.trim();
  const method = args.paymentMethod ?? "cash";
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.movementId,
    memo: `Receiving — ${type}${args.partyName?.trim() ? ` from ${args.partyName.trim()}` : ""}${note ? ` (${note})` : ""}${methodMemoSuffix(method, args.bankName, method === "owner_pocket" ? args.partyName : null)}`,
    debitCode: paymentMethodAccountCode(method),
    creditCode: args.creditCode ?? ACCOUNT_CODES.otherIncome,
    amountPaisa: args.amountPaisa,
  });
}

/** (223) Cancelling a receiving (owner/supervisor only) posts the
 * exact reversal — the books keep both lines, net zero, instead
 * of silently rewriting history. */
export async function journalReceivingReversal(
  client: PoolClient,
  session: SessionClaims,
  args: {
    movementId: string;
    note: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
    /** (225) The type head the original receiving credited. */
    debitCode?: string;
    typeName?: string | null;
    partyName?: string | null;
    paymentMethod?: PaymentMethod;
    bankName?: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  const type = args.typeName?.trim() || "Other Income";
  const note = args.note?.trim();
  const method = args.paymentMethod ?? "cash";
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.movementId,
    memo: `Receiving cancelled — ${type}${args.partyName?.trim() ? ` from ${args.partyName.trim()}` : ""}${note ? ` (${note})` : ""}${methodMemoSuffix(method, args.bankName, method === "owner_pocket" ? args.partyName : null)}`,
    debitCode: args.debitCode ?? ACCOUNT_CODES.otherIncome,
    creditCode: paymentMethodAccountCode(method),
    amountPaisa: args.amountPaisa,
  });
}

/** (223, owner Dec 10) Head Office received: cash paid to the
 * Head Office account. Dr Owner's Equity / Cr Cash — the drawer
 * drops, the Head Office ledger shows it as Received (balance up).
 * (Dec 11, owner correction) It was labelled "paid out" in the
 * ledger; paying TO Head Office is a deposit INTO Head Office. */
export async function journalOwnerCashOut(
  client: PoolClient,
  session: SessionClaims,
  args: {
    movementId: string;
    note: string | null;
    partyName?: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
    /** (229) How it was paid — Cash drawer, Bank Transfer bank,
     *  Card Card Bank. */
    paymentMethod?: PaymentMethod;
    bankName?: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  const method = args.paymentMethod ?? "cash";
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.movementId,
    memo: `Head Office — ${args.partyName?.trim() || "Head Office"}${args.note?.trim() ? ` (${args.note.trim()})` : ""}${methodMemoSuffix(method, args.bankName)}`,
    debitCode: ACCOUNT_CODES.ownerEquity,
    creditCode: paymentMethodAccountCode(method),
    amountPaisa: args.amountPaisa,
  });
}

/** (223) Cancelling an owner cash out posts the exact reversal. */
export async function journalOwnerCashOutReversal(
  client: PoolClient,
  session: SessionClaims,
  args: {
    movementId: string;
    note: string | null;
    partyName?: string | null;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
    paymentMethod?: PaymentMethod;
    bankName?: string | null;
  },
): Promise<{ journalEntryId: string } | ApiFailure> {
  const method = args.paymentMethod ?? "cash";
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.movementId,
    memo: `Head Office cancelled — ${args.partyName?.trim() || "Head Office"}${args.note?.trim() ? ` (${args.note.trim()})` : ""}${methodMemoSuffix(method, args.bankName)}`,
    debitCode: paymentMethodAccountCode(method),
    creditCode: ACCOUNT_CODES.ownerEquity,
    amountPaisa: args.amountPaisa,
  });
}

/** (228, owner Dec 10 full-sweep) GRN post: the stock lands and
 *  the supplier payable moves — Dr Inventory / Cr Supplier
 *  Payable, same total_cost_paisa the supplier ledger reads, so
 *  Account Transactions ties to the payable exact. */
export async function journalGrnPost(
  client: PoolClient,
  session: SessionClaims,
  args: {
    grnId: string;
    grnNo: string;
    supplierName: string;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string | null } | ApiFailure> {
  if (args.amountPaisa <= 0) return { journalEntryId: null };
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.grnId,
    memo: `Purchase — ${args.grnNo} — ${args.supplierName}`,
    debitCode: ACCOUNT_CODES.inventory,
    creditCode: ACCOUNT_CODES.supplierPayable,
    amountPaisa: args.amountPaisa,
  });
}

/** (228) Purchase return sent: stock goes back, payable drops —
 *  Dr Supplier Payable / Cr Inventory, claim exact. */
export async function journalPurchaseReturn(
  client: PoolClient,
  session: SessionClaims,
  args: {
    returnId: string;
    returnNo: string;
    supplierName: string;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string | null } | ApiFailure> {
  if (args.amountPaisa <= 0) return { journalEntryId: null };
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.returnId,
    memo: `Purchase Return — ${args.returnNo} — ${args.supplierName}`,
    debitCode: ACCOUNT_CODES.supplierPayable,
    creditCode: ACCOUNT_CODES.inventory,
    amountPaisa: args.amountPaisa,
  });
}

/** (228) Cancelling a sent purchase return posts the exact
 *  reversal — stock and payable come back, books keep both. */
export async function journalPurchaseReturnReversal(
  client: PoolClient,
  session: SessionClaims,
  args: {
    returnId: string;
    returnNo: string;
    supplierName: string;
    amountPaisa: number;
    entryDate: string;
    branchId: string | null;
  },
): Promise<{ journalEntryId: string | null } | ApiFailure> {
  if (args.amountPaisa <= 0) return { journalEntryId: null };
  return postMoneyJournal(client, session, {
    branchId: args.branchId,
    entryDate: args.entryDate,
    sourceRef: args.returnId,
    memo: `Purchase Return cancelled — ${args.returnNo} — ${args.supplierName}`,
    debitCode: ACCOUNT_CODES.inventory,
    creditCode: ACCOUNT_CODES.supplierPayable,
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
