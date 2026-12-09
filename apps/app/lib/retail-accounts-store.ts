// DB access for Retail Accounts (owner Dec 9, 2026 — Nimbus-style
// Accounts menu). Everything reads/writes the ONE journal
// (journal_entries/journal_lines via lib/accounting.ts) plus the
// existing khata/supplier ledgers — no parallel books. Balances are
// journal balances: retail counter sales are not journal-posted
// (A-01 reads sales directly), so the screens label them as such
// instead of faking a full trial balance.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  ACCOUNT_CODES,
  assertPeriodOpen,
  ensureChartOfAccounts,
  fetchJournalEntry,
  insertJournalEntry,
  isFailure,
  reverseJournalEntry,
  todayPkt,
  type ApiFailure,
} from "@/lib/accounting";
import { fail } from "@/lib/till";
import {
  headBalancePaisa,
  openingLineSides,
  type AccountHeadType,
  type ParsedHead,
  type ParsedVoucher,
} from "@/lib/retail-accounts";

export interface AccountHeadRow {
  id: string;
  code: string;
  name: string;
  type: string;
  is_system: boolean;
  is_contra: boolean;
  is_active: boolean;
  debit_paisa: number;
  credit_paisa: number;
  balance_paisa: number;
  entry_count: number;
}

export async function fetchAccountHeads(
  client: PoolClient,
  tenantId: string,
  branchId: string | null,
): Promise<AccountHeadRow[]> {
  await ensureChartOfAccounts(client, tenantId);
  const res = await client.query(
    `SELECT a.id, a.code, a.name, a.type, a.is_system, a.is_contra,
            a.is_active,
            COALESCE(sum(l.debit_paisa), 0)::bigint AS debit_paisa,
            COALESCE(sum(l.credit_paisa), 0)::bigint AS credit_paisa,
            count(l.id)::int AS entry_count
       FROM accounts a
       LEFT JOIN journal_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries e ON e.id = l.entry_id
            AND ($1::uuid IS NULL OR e.branch_id = $1 OR e.branch_id IS NULL)
      WHERE a.tenant_id = $2
      GROUP BY a.id
      ORDER BY a.code`,
    [branchId, tenantId],
  );
  // The LEFT JOIN above would count lines of other-branch entries in
  // the sums when branchId is set (l still joins). Recompute sums
  // with a lateral that respects the branch scope exactly.
  const sums = await client.query(
    `SELECT l.account_id,
            COALESCE(sum(l.debit_paisa), 0)::bigint AS debit_paisa,
            COALESCE(sum(l.credit_paisa), 0)::bigint AS credit_paisa,
            count(*)::int AS entry_count
       FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.tenant_id = $2
        AND ($1::uuid IS NULL OR e.branch_id = $1 OR e.branch_id IS NULL)
      GROUP BY l.account_id`,
    [branchId, tenantId],
  );
  const byId = new Map(sums.rows.map((r) => [r.account_id as string, r]));
  return res.rows.map((r) => {
    const s = byId.get(r.id as string);
    const debit = Number(s?.debit_paisa ?? 0);
    const credit = Number(s?.credit_paisa ?? 0);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      type: r.type,
      is_system: r.is_system,
      is_contra: r.is_contra,
      is_active: r.is_active,
      debit_paisa: debit,
      credit_paisa: credit,
      balance_paisa: headBalancePaisa(r.type, debit, credit, r.is_contra),
      entry_count: Number(s?.entry_count ?? 0),
    };
  });
}

export async function createAccountHead(
  client: PoolClient,
  session: SessionClaims,
  input: ParsedHead,
  branchId: string | null,
): Promise<AccountHeadRow | ApiFailure> {
  await ensureChartOfAccounts(client, session.tenantId);
  const dup = await client.query(
    "SELECT id FROM accounts WHERE tenant_id = $1 AND code = $2",
    [session.tenantId, input.code],
  );
  if (dup.rowCount) {
    return fail(409, { error: `Account code ${input.code} already exists` });
  }
  const ins = await client.query(
    `INSERT INTO accounts (tenant_id, code, name, type, is_system)
     VALUES ($1,$2,$3,$4,false) RETURNING id`,
    [session.tenantId, input.code, input.name, input.type],
  );
  const headId = ins.rows[0].id as string;
  if (input.openingPaisa > 0) {
    const today = await todayPkt(client);
    const closed = await assertPeriodOpen(client, branchId, today);
    if (closed) return closed;
    const sides = openingLineSides(input.type, input.openingPaisa);
    const entry = await insertJournalEntry(client, session, {
      branchId,
      entryDate: today,
      source: "manual",
      sourceRef: `opening:${input.code}`,
      memo: `Opening balance — ${input.code} ${input.name}`,
      lines: [
        {
          accountId: headId,
          debit: sides.headDebit,
          credit: sides.headCredit,
        },
        {
          code: "3000",
          debit: sides.headCredit,
          credit: sides.headDebit,
        },
      ],
    });
    if (isFailure(entry)) return entry;
  }
  await audit(client, session, "retail.accounts.head.create", "account", headId, {
    code: input.code,
    name: input.name,
    type: input.type,
    opening_paisa: input.openingPaisa,
  });
  const heads = await fetchAccountHeads(client, session.tenantId, branchId);
  return heads.find((h) => h.id === headId) as AccountHeadRow;
}

export async function updateAccountHead(
  client: PoolClient,
  session: SessionClaims,
  headId: string,
  patch: { name?: string; isActive?: boolean },
): Promise<AccountHeadRow | ApiFailure> {
  const cur = await client.query(
    "SELECT id, code, name, is_system, is_active FROM accounts WHERE id = $1 AND tenant_id = $2",
    [headId, session.tenantId],
  );
  if (!cur.rowCount) {
    return fail(404, { error: "Account head not found" });
  }
  const row = cur.rows[0];
  if (patch.isActive === false && row.is_system) {
    return fail(400, { error: "System account heads cannot be deactivated — postings use them. Rename it if you like." });
  }
  await client.query(
    `UPDATE accounts
        SET name = COALESCE($3, name),
            is_active = COALESCE($4, is_active),
            updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [headId, session.tenantId, patch.name ?? null, patch.isActive ?? null],
  );
  await audit(client, session, "retail.accounts.head.update", "account", headId, {
    code: row.code,
    name: patch.name ?? row.name,
    is_active: patch.isActive ?? row.is_active,
  });
  const heads = await fetchAccountHeads(client, session.tenantId, null);
  return heads.find((h) => h.id === headId) as AccountHeadRow;
}

export interface TransactionFilters {
  from: string | null;
  to: string | null;
  branchId: string | null;
  accountId: string | null;
  source: string | null;
  search: string | null;
  page: number;
  pageSize: number;
}

export async function fetchAccountTransactions(
  client: PoolClient,
  tenantId: string,
  f: TransactionFilters,
) {
  await ensureChartOfAccounts(client, tenantId);
  const where: string[] = ["e.tenant_id = $1"];
  const values: unknown[] = [tenantId];
  const push = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  if (f.from) where.push(`e.entry_date >= ${push(f.from)}::date`);
  if (f.to) where.push(`e.entry_date <= ${push(f.to)}::date`);
  if (f.branchId) {
    where.push(`(e.branch_id = ${push(f.branchId)} OR e.branch_id IS NULL)`);
  }
  if (f.source) where.push(`e.source = ${push(f.source)}`);
  if (f.accountId) {
    where.push(
      `EXISTS (SELECT 1 FROM journal_lines lx WHERE lx.entry_id = e.id AND lx.account_id = ${push(f.accountId)})`,
    );
  }
  if (f.search) {
    const p = push(`%${f.search}%`);
    where.push(
      `(e.memo ILIKE ${p} OR e.source_ref ILIKE ${p} OR EXISTS (
          SELECT 1 FROM journal_lines lx JOIN accounts ax ON ax.id = lx.account_id
           WHERE lx.entry_id = e.id AND (ax.name ILIKE ${p} OR ax.code ILIKE ${p})))`,
    );
  }
  const whereSql = where.join(" AND ");
  const totals = await client.query(
    `SELECT count(DISTINCT e.id)::int AS entries,
            COALESCE(sum(l.debit_paisa), 0)::bigint AS debit_paisa,
            COALESCE(sum(l.credit_paisa), 0)::bigint AS credit_paisa
       FROM journal_entries e
       JOIN journal_lines l ON l.entry_id = e.id
      WHERE ${whereSql}`,
    values,
  );
  const offset = (f.page - 1) * f.pageSize;
  const pageValues = [...values, f.pageSize, offset];
  const heads = await client.query(
    `SELECT e.id, e.branch_id, b.name AS branch_name,
            e.entry_date::text AS entry_date, e.source, e.source_ref,
            e.memo, e.reverses_entry_id, e.created_at,
            u.full_name AS posted_by_name,
            EXISTS (SELECT 1 FROM journal_entries r
                     WHERE r.reverses_entry_id = e.id) AS is_reversed,
            (SELECT COALESCE(sum(l.debit_paisa), 0)::bigint
               FROM journal_lines l WHERE l.entry_id = e.id) AS total_paisa
       FROM journal_entries e
       LEFT JOIN branches b ON b.id = e.branch_id
       LEFT JOIN users u ON u.id = e.posted_by
      WHERE ${whereSql}
      ORDER BY e.entry_date DESC, e.created_at DESC, e.id
      LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues,
  );
  const entries = [];
  for (const e of heads.rows) {
    const lines = await client.query(
      `SELECT l.account_id, a.code AS account_code, a.name AS account_name,
              a.type AS account_type, l.debit_paisa, l.credit_paisa
         FROM journal_lines l JOIN accounts a ON a.id = l.account_id
        WHERE l.entry_id = $1
        ORDER BY l.debit_paisa DESC, a.code`,
      [e.id],
    );
    entries.push({
      ...e,
      total_paisa: Number(e.total_paisa),
      lines: lines.rows.map((l) => ({
        ...l,
        debit_paisa: Number(l.debit_paisa),
        credit_paisa: Number(l.credit_paisa),
      })),
    });
  }
  return {
    entries,
    total_entries: Number(totals.rows[0].entries),
    total_debit_paisa: Number(totals.rows[0].debit_paisa),
    total_credit_paisa: Number(totals.rows[0].credit_paisa),
    page: f.page,
    page_size: f.pageSize,
  };
}

export async function postManualVoucher(
  client: PoolClient,
  session: SessionClaims,
  voucher: ParsedVoucher,
): Promise<Record<string, unknown> | ApiFailure> {
  await ensureChartOfAccounts(client, session.tenantId);
  const closed = await assertPeriodOpen(
    client,
    voucher.branchId,
    voucher.entryDate,
  );
  if (closed) return closed;
  // Every head must exist, belong to this tenant and be active.
  for (const l of voucher.lines) {
    const r = await client.query(
      "SELECT code, name, is_active FROM accounts WHERE id = $1 AND tenant_id = $2",
      [l.accountId, session.tenantId],
    );
    if (!r.rowCount) {
      return fail(400, { error: "One of the account heads was not found" });
    }
    if (!r.rows[0].is_active) {
      return fail(400, {
        error: `Account head ${r.rows[0].code} ${r.rows[0].name} is inactive`,
      });
    }
  }
  const entry = await insertJournalEntry(client, session, {
    branchId: voucher.branchId,
    entryDate: voucher.entryDate,
    source: "manual",
    memo: voucher.memo ?? "Manual voucher",
    lines: voucher.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debitPaisa,
      credit: l.creditPaisa,
    })),
  });
  if (isFailure(entry)) return entry;
  await audit(
    client,
    session,
    "retail.accounts.voucher.create",
    "journal_entry",
    entry.id as string,
    { total_paisa: voucher.totalPaisa, memo: voucher.memo },
  );
  return entry;
}

export async function reverseAccountTransaction(
  client: PoolClient,
  session: SessionClaims,
  entryId: string,
): Promise<Record<string, unknown> | ApiFailure> {
  const original = await fetchJournalEntry(client, entryId);
  if (!original || original.tenant_id !== session.tenantId) {
    return fail(404, { error: "Transaction not found" });
  }
  return reverseJournalEntry(client, session, entryId, {
    requirePin: false,
    memo: `Reversal — ${original.memo ?? original.source}`,
  });
}

// ---------------------------------------------------------------------------
// Customer receipts / supplier payments — lists over the existing
// ledgers; creating goes through the existing payment routes (one
// posting path, bank deduction included). Reversal inserts the
// opposite adjustment so the trail stays, never a delete.
// ---------------------------------------------------------------------------

export async function fetchCustomerReceipts(
  client: PoolClient,
  tenantId: string,
  opts: { from: string | null; to: string | null; search: string | null; limit: number },
) {
  const where: string[] = [
    "t.tenant_id = $1",
    "t.kind = 'payment'",
    "t.amount_paisa < 0",
  ];
  const values: unknown[] = [tenantId];
  const push = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  if (opts.from) {
    where.push(
      `(t.created_at AT TIME ZONE 'Asia/Karachi')::date >= ${push(opts.from)}::date`,
    );
  }
  if (opts.to) {
    where.push(
      `(t.created_at AT TIME ZONE 'Asia/Karachi')::date <= ${push(opts.to)}::date`,
    );
  }
  if (opts.search) {
    const p = push(`%${opts.search}%`);
    where.push(`(c.name ILIKE ${p} OR t.note ILIKE ${p})`);
  }
  values.push(opts.limit);
  const res = await client.query(
    `SELECT t.id, t.customer_id, c.name AS customer_name, c.phone AS customer_phone,
            (-t.amount_paisa)::bigint AS amount_paisa, t.note,
            t.payment_method, bk.name AS bank_name,
            t.created_at, u.full_name AS created_by_name,
            EXISTS (SELECT 1 FROM credit_transactions r
                     WHERE r.customer_id = t.customer_id
                       AND r.kind = 'adjustment'
                       AND r.note LIKE 'Reversal of receipt ' || t.id::text || '%') AS is_reversed
       FROM credit_transactions t
       JOIN customers c ON c.id = t.customer_id
       LEFT JOIN retail_banks bk ON bk.id = t.bank_id
       LEFT JOIN users u ON u.id = t.created_by
      WHERE ${where.join(" AND ")}
      ORDER BY t.created_at DESC
      LIMIT $${values.length}`,
    values,
  );
  return res.rows.map((r) => ({ ...r, amount_paisa: Number(r.amount_paisa) }));
}

/** Reverse the journal entry a receipt/payment posted (213:
 *  source_ref = the ledger tx id), if one exists and is not yet
 *  reversed. Keeps bank/cash journal balances exact after reversal. */
async function reverseLinkedJournal(
  client: PoolClient,
  session: SessionClaims,
  txId: string,
): Promise<ApiFailure | null> {
  const r = await client.query(
    `SELECT e.id FROM journal_entries e
      WHERE e.tenant_id = $1 AND e.source_ref = $2 AND e.source <> 'reversal'
        AND NOT EXISTS (SELECT 1 FROM journal_entries x
                         WHERE x.reverses_entry_id = e.id)
      ORDER BY e.created_at DESC LIMIT 1`,
    [session.tenantId, txId],
  );
  if (!r.rowCount) return null;
  const mirror = await reverseJournalEntry(client, session, r.rows[0].id, {
    requirePin: false,
    memo: "Reversal of receipt/payment journal",
  });
  return isFailure(mirror) ? mirror : null;
}

export async function reverseCustomerReceipt(
  client: PoolClient,
  session: SessionClaims,
  receiptId: string,
): Promise<{ outstanding_paisa: number } | ApiFailure> {
  const cur = await client.query(
    `SELECT id, customer_id, amount_paisa FROM credit_transactions
      WHERE id = $1 AND tenant_id = $2 AND kind = 'payment' AND amount_paisa < 0`,
    [receiptId, session.tenantId],
  );
  if (!cur.rowCount) {
    return fail(404, { error: "Receipt not found" });
  }
  const already = await client.query(
    `SELECT 1 FROM credit_transactions
      WHERE tenant_id = $1 AND kind = 'adjustment'
        AND note LIKE 'Reversal of receipt ' || $2 || '%'`,
    [session.tenantId, receiptId],
  );
  if (already.rowCount) {
    return fail(409, { error: "This receipt has already been reversed" });
  }
  const amount = -Number(cur.rows[0].amount_paisa);
  const journalFailure = await reverseLinkedJournal(client, session, receiptId);
  if (journalFailure) return journalFailure;
  await client.query(
    `INSERT INTO credit_transactions
       (tenant_id, customer_id, kind, amount_paisa, note, created_by)
     VALUES ($1,$2,'adjustment',$3,$4,$5)`,
    [
      session.tenantId,
      cur.rows[0].customer_id,
      amount,
      `Reversal of receipt ${receiptId}`,
      session.userId,
    ],
  );
  const bal = await client.query(
    `SELECT COALESCE(sum(amount_paisa), 0)::bigint AS balance
       FROM credit_transactions WHERE customer_id = $1`,
    [cur.rows[0].customer_id],
  );
  await audit(
    client,
    session,
    "retail.accounts.receipt.reverse",
    "customer",
    cur.rows[0].customer_id as string,
    { receipt_id: receiptId, amount_paisa: amount },
  );
  return { outstanding_paisa: Number(bal.rows[0].balance) };
}

export async function fetchSupplierPayments(
  client: PoolClient,
  tenantId: string,
  opts: {
    from: string | null;
    to: string | null;
    search: string | null;
    branchId: string | null;
    limit: number;
  },
) {
  const where: string[] = [
    "t.tenant_id = $1",
    "t.kind = 'payment'",
    "t.amount_paisa < 0",
  ];
  const values: unknown[] = [tenantId];
  const push = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  if (opts.from) {
    where.push(
      `(t.created_at AT TIME ZONE 'Asia/Karachi')::date >= ${push(opts.from)}::date`,
    );
  }
  if (opts.to) {
    where.push(
      `(t.created_at AT TIME ZONE 'Asia/Karachi')::date <= ${push(opts.to)}::date`,
    );
  }
  if (opts.branchId) {
    where.push(`(t.branch_id = ${push(opts.branchId)} OR t.branch_id IS NULL)`);
  }
  if (opts.search) {
    const p = push(`%${opts.search}%`);
    where.push(`(s.name ILIKE ${p} OR t.note ILIKE ${p})`);
  }
  values.push(opts.limit);
  const res = await client.query(
    `SELECT t.id, t.supplier_id, s.name AS supplier_name, s.phone AS supplier_phone,
            (-t.amount_paisa)::bigint AS amount_paisa, t.note, t.branch_id,
            t.payment_method, bk.name AS bank_name,
            b.name AS branch_name, t.created_at,
            u.full_name AS created_by_name,
            EXISTS (SELECT 1 FROM supplier_transactions r
                     WHERE r.supplier_id = t.supplier_id
                       AND r.kind = 'adjustment'
                       AND r.note LIKE 'Reversal of supplier payment ' || t.id::text || '%') AS is_reversed
       FROM supplier_transactions t
       JOIN suppliers s ON s.id = t.supplier_id
       LEFT JOIN retail_banks bk ON bk.id = t.bank_id
       LEFT JOIN branches b ON b.id = t.branch_id
       LEFT JOIN users u ON u.id = t.created_by
      WHERE ${where.join(" AND ")}
      ORDER BY t.created_at DESC
      LIMIT $${values.length}`,
    values,
  );
  return res.rows.map((r) => ({ ...r, amount_paisa: Number(r.amount_paisa) }));
}

export async function reverseSupplierPayment(
  client: PoolClient,
  session: SessionClaims,
  paymentId: string,
): Promise<{ ok: true } | ApiFailure> {
  const cur = await client.query(
    `SELECT id, supplier_id, amount_paisa, branch_id FROM supplier_transactions
      WHERE id = $1 AND tenant_id = $2 AND kind = 'payment' AND amount_paisa < 0`,
    [paymentId, session.tenantId],
  );
  if (!cur.rowCount) {
    return fail(404, { error: "Supplier payment not found" });
  }
  const already = await client.query(
    `SELECT 1 FROM supplier_transactions
      WHERE tenant_id = $1 AND kind = 'adjustment'
        AND note LIKE 'Reversal of supplier payment ' || $2 || '%'`,
    [session.tenantId, paymentId],
  );
  if (already.rowCount) {
    return fail(409, { error: "This payment has already been reversed" });
  }
  const amount = -Number(cur.rows[0].amount_paisa);
  const journalFailure = await reverseLinkedJournal(client, session, paymentId);
  if (journalFailure) return journalFailure;
  await client.query(
    `INSERT INTO supplier_transactions
       (tenant_id, supplier_id, kind, amount_paisa, note, created_by, branch_id)
     VALUES ($1,$2,'adjustment',$3,$4,$5,$6)`,
    [
      session.tenantId,
      cur.rows[0].supplier_id,
      amount,
      `Reversal of supplier payment ${paymentId}`,
      session.userId,
      cur.rows[0].branch_id,
    ],
  );
  await audit(
    client,
    session,
    "retail.accounts.supplier_payment.reverse",
    "supplier",
    cur.rows[0].supplier_id as string,
    { payment_id: paymentId, amount_paisa: amount },
  );
  return { ok: true };
}

export { ACCOUNT_CODES };
export type { AccountHeadType };
