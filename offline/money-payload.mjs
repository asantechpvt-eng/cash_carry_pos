// Exact offline money-row payloads for sync push (mix audit
// Dec 18, slice C). Sales already replay paisa-exact; every other
// money row recorded offline — expense, supplier payment,
// customer receipt, till Receiving / Head Office / safe drop /
// bank deposit, posted GRN, session close, sale void — used to
// stay on the counter PC forever, so live hisaab silently missed
// it (drawer, khata, bank, Head Office, stock, payable).
//
// Each builder carries the row EXACTLY as stored locally: same
// UUID (the server dedupes on it, and the delta pull upserts by
// the same id, so the row can never double), same amount, date,
// branch, till stamp, cashier, method and bank. Referenced
// masters that may have been created offline (Head Office
// account, expense head/category, supplier, customer) ride as
// snapshots so the receiver can create-or-map them instead of
// parking the money row. The journal leg is NOT carried: the
// receiver re-posts it through the same journal helpers the
// live routes use, so Account Transactions ties exact.
//
// Pure (no pg import) so offline/money-payload.test.mjs covers
// it directly. Rows are snake_case DB rows; money may arrive as
// bigint strings.

function num(value) {
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) ? n : 0;
}

function int(value) {
  return Math.trunc(num(value));
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

function iso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Pakistan calendar date of a timestamp — the business date the
 *  ledger/journal reads use (payment dates are stored noon PKT,
 *  so this lands on the chosen day exactly). */
export function pktDateOnly(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function till(value) {
  // Real tills only: Counter 1..79, Supervisor 80..89, Owner 90..99.
  const n = value == null ? null : int(value);
  return n !== null && n >= 1 && n <= 99 ? n : null;
}

/** Expense row + joined category/account/bank/Head Office names
 *  (queueLocalMoney joins them as cat_*, acc_*, bank_name,
 *  h_office_name). */
export function buildExpenseSyncPayload(row) {
  return {
    version: 1,
    id: row.id,
    branchId: row.branch_id ?? null,
    amountPaisa: int(row.amount_paisa),
    expenseDate: dateOnly(row.expense_date_text ?? row.expense_date),
    note: row.note ?? null,
    status: row.status || "active",
    paidFrom: row.paid_from || "cash",
    paidTo: row.paid_to ?? null,
    paidBy: row.paid_by ?? null,
    bankId: row.bank_id ?? null,
    bankName: row.bank_name ?? null,
    tillCounterNo: till(row.till_counter_no),
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    category: row.category_id
      ? { id: row.category_id, name: row.cat_name ?? null }
      : null,
    account: row.account_id
      ? {
          id: row.account_id,
          code: row.acc_code ?? null,
          name: row.acc_name ?? null,
          type: row.acc_type ?? "expense",
        }
      : null,
    hOfficeAccount: row.h_office_account_id
      ? {
          id: row.h_office_account_id,
          name: row.h_office_name ?? null,
          phone: row.h_office_phone ?? null,
          note: row.h_office_note ?? null,
          openingBalancePaisa: int(row.h_office_opening_balance_paisa),
        }
      : null,
  };
}

/** Supplier ledger row (payment/opening/adjustment) + supplier
 *  snapshot (sup_* joins). Amount stays SIGNED as stored:
 *  payment negative, opening positive. */
export function buildSupplierEntrySyncPayload(row) {
  return {
    version: 1,
    id: row.id,
    supplierId: row.supplier_id,
    kind: row.kind,
    amountPaisa: int(row.amount_paisa),
    note: row.note ?? null,
    branchId: row.branch_id ?? null,
    paymentMethod: row.payment_method ?? null,
    bankId: row.bank_id ?? null,
    bankName: row.bank_name ?? null,
    capitalPerson: row.capital_person ?? null,
    tillCounterNo: till(row.till_counter_no),
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    entryDate: pktDateOnly(row.created_at),
    supplier: {
      id: row.supplier_id,
      name: row.sup_name ?? null,
      phone: row.sup_phone ?? null,
      contactName: row.sup_contact_name ?? null,
      email: row.sup_email ?? null,
      address: row.sup_address ?? null,
    },
  };
}

/** Customer khata row with no sale link (payment/opening/
 *  adjustment) + customer snapshot (cus_* joins). Sale-linked
 *  rows are created by the sale/void/return replay itself and
 *  are never queued separately — that is the double-khata guard. */
export function buildCustomerEntrySyncPayload(row) {
  return {
    version: 1,
    id: row.id,
    customerId: row.customer_id,
    kind: row.kind,
    amountPaisa: int(row.amount_paisa),
    note: row.note ?? null,
    branchId: row.branch_id ?? null,
    paymentMethod: row.payment_method ?? null,
    bankId: row.bank_id ?? null,
    bankName: row.bank_name ?? null,
    capitalPerson: row.capital_person ?? null,
    tillCounterNo: till(row.till_counter_no),
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    entryDate: pktDateOnly(row.created_at),
    customer: {
      id: row.customer_id,
      name: row.cus_name ?? null,
      phone: row.cus_phone ?? null,
      phoneNormalized: row.cus_phone_normalized ?? null,
      email: row.cus_email ?? null,
      address: row.cus_address ?? null,
    },
  };
}

/** Till cash movement: receiving / owner_cash_out (Head Office)
 *  / safe_drop / bank_deposit. Close-linked deposits
 *  (source_cash_count_id) are excluded by the queue scan — the
 *  session-close receiver recreates that one linked deposit. */
export function buildCashMovementSyncPayload(row) {
  return {
    version: 1,
    id: row.id,
    branchId: row.branch_id ?? null,
    counterNo: int(row.counter_no) || 1,
    businessDate: dateOnly(row.business_date_text ?? row.business_date),
    kind: row.kind,
    amountPaisa: int(row.amount_paisa),
    note: row.note ?? null,
    partyName: row.party_name ?? null,
    paymentMethod: row.payment_method ?? "cash",
    bankId: row.bank_id ?? null,
    bankName: row.bank_name ?? null,
    createdBy: row.created_by ?? null,
    createdAt: iso(row.created_at),
    accountHead: row.account_head_id
      ? {
          id: row.account_head_id,
          code: row.head_code ?? null,
          name: row.head_name ?? null,
          type: row.head_type ?? "income",
        }
      : null,
    hOfficeAccount: row.h_office_account_id
      ? {
          id: row.h_office_account_id,
          name: row.h_office_name ?? null,
          phone: row.h_office_phone ?? null,
          note: row.h_office_note ?? null,
          openingBalancePaisa: int(row.h_office_opening_balance_paisa),
        }
      : null,
  };
}

/** Posted GRN header + lines, totals exactly as stored (the
 *  receiver never recomputes discount/tax/landed — formula lock
 *  and paisa-exact payable/stock). */
export function buildGrnSyncPayload(row, items) {
  return {
    version: 1,
    id: row.id,
    branchId: row.branch_id ?? null,
    supplierId: row.supplier_id ?? null,
    supplierName: row.supplier_name ?? null,
    grnNo: row.grn_no,
    status: row.status,
    totalCostPaisa: int(row.total_cost_paisa),
    grandTotalPaisa: int(row.grand_total_paisa),
    discountTotalPaisa: int(row.discount_total_paisa),
    purchaseTaxTotalPaisa: int(row.purchase_tax_total_paisa),
    loadingExpensePaisa: int(row.loading_expense_paisa),
    freightExpensePaisa: int(row.freight_expense_paisa),
    otherExpensePaisa: int(row.other_expense_paisa),
    advanceTaxPercent:
      row.advance_tax_percent == null ? null : num(row.advance_tax_percent),
    advanceTaxPaisa: int(row.advance_tax_paisa),
    adjAmountPaisa: int(row.adj_amount_paisa),
    invoiceNo: row.invoice_no ?? null,
    invoiceAmountPaisa:
      row.invoice_amount_paisa == null ? null : int(row.invoice_amount_paisa),
    billNo: row.bill_no ?? null,
    billDate: dateOnly(row.bill_date_text ?? row.bill_date),
    dueDate: dateOnly(row.due_date_text ?? row.due_date),
    paymentMode: row.payment_mode ?? null,
    comments: row.comments ?? null,
    createdBy: row.created_by ?? null,
    receivedBy: row.received_by ?? null,
    receivedAt: iso(row.received_at),
    postedBy: row.posted_by ?? null,
    postedAt: iso(row.posted_at),
    postedDate: pktDateOnly(row.posted_at ?? row.created_at),
    createdAt: iso(row.created_at),
    supplier: row.supplier_id
      ? {
          id: row.supplier_id,
          name: row.sup_name ?? row.supplier_name ?? null,
          phone: row.sup_phone ?? null,
        }
      : null,
    items: (items ?? []).map((i) => ({
      id: i.id,
      productId: i.product_id,
      productName: i.product_name ?? null,
      qty: num(i.qty),
      costPaisa: int(i.cost_paisa),
      batchNo: i.batch_no ?? null,
      expiryDate: dateOnly(i.expiry_date_text ?? i.expiry_date),
      mfgDate: dateOnly(i.mfg_date_text ?? i.mfg_date),
      discountPercent:
        i.discount_percent == null ? null : num(i.discount_percent),
      discountPaisa: int(i.discount_paisa),
      purchaseTaxPercent:
        i.purchase_tax_percent == null ? null : num(i.purchase_tax_percent),
      purchaseTaxPaisa: int(i.purchase_tax_paisa),
      landedCostPaisa: int(i.landed_cost_paisa),
      comment: i.comment ?? null,
      createdAt: iso(i.created_at),
    })),
  };
}

/** Counted session-close row. `supersedes` (the figures of the
 *  last synced payload, added by the queue on a re-close) lets
 *  the receiver tell "my own earlier close, corrected" from
 *  "someone also closed this drawer on live" — the second parks
 *  for the owner instead of silently overwriting. */
export function buildSessionCloseSyncPayload(row) {
  return {
    version: 1,
    id: row.id,
    branchId: row.branch_id ?? null,
    counterNo: int(row.counter_no) || 1,
    businessDate: dateOnly(row.business_date_text ?? row.business_date),
    floatPaisa: int(row.float_paisa),
    countedCashPaisa:
      row.counted_cash_paisa == null ? null : int(row.counted_cash_paisa),
    expectedCashPaisa:
      row.expected_cash_paisa == null ? null : int(row.expected_cash_paisa),
    variancePaisa: row.variance_paisa == null ? null : int(row.variance_paisa),
    countedBy: row.counted_by ?? null,
    note: row.note ?? null,
    denominationsPaisa: row.denominations_paisa ?? null,
    openedBy: row.opened_by ?? null,
    openedAt: iso(row.opened_at),
    closedAt: iso(row.closed_at),
    depositPaisa: int(row.deposit_paisa),
    depositBankId: row.deposit_bank_id ?? null,
    nextFloatPaisa:
      row.next_float_paisa == null ? null : int(row.next_float_paisa),
    createdAt: iso(row.created_at),
  };
}

/** Void of a bill that already synced. A bill voided before its
 *  first sync never queues at all (queueLocalSales only takes
 *  completed bills), so this only fires when live really holds
 *  the completed copy. */
export function buildSaleVoidSyncPayload(row) {
  return {
    version: 1,
    clientRef: row.client_ref,
    branchId: row.branch_id ?? null,
    counterNo: int(row.counter_no) || 1,
    cashierUserId: row.cashier_user_id ?? null,
    totalPaisa: int(row.total_paisa),
    reason: row.void_reason ?? "Voided offline",
    voidedAt: iso(row.updated_at),
  };
}

/** Delete/cancel of a money row that already synced (payment
 *  deleted, receiving cancelled). Carries the last synced
 *  payload's identity so the receiver can reverse + remove the
 *  exact live row; an already-gone live row is a duplicate. */
export function buildMoneyDeleteSyncPayload(entity, entityId, lastPayload) {
  return {
    version: 1,
    id: entityId,
    entity,
    amountPaisa: int(lastPayload?.amountPaisa),
    kind: lastPayload?.kind ?? null,
    branchId: lastPayload?.branchId ?? null,
    businessDate:
      lastPayload?.businessDate ?? lastPayload?.expenseDate ?? null,
    entryDate: lastPayload?.entryDate ?? null,
    tillCounterNo: lastPayload?.tillCounterNo ?? null,
    counterNo: lastPayload?.counterNo ?? null,
  };
}
