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
import { resolvePaymentBankId } from "@/lib/retail-money-movement-store";
import type { ActorBranchLock } from "@/lib/branch-stock";
import {
  headBalancePaisa,
  nextFreeExpenseHeadCode,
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
            AND ($1::uuid IS NULL OR e.branch_id = $1)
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
        AND ($1::uuid IS NULL OR e.branch_id = $1)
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
  let code = input.code;
  if (input.type === "expense") {
    // (Dec 12, 2026) An expense head with this name already exists:
    // creating a second one would silently re-point the expense
    // category of that name (ON CONFLICT DO UPDATE below) at the
    // new account — refuse plainly instead, the head is already
    // in the dropdown.
    const dupName = await client.query(
      `SELECT id FROM accounts WHERE tenant_id = $1 AND type = 'expense'
        AND lower(name) = lower($2)`,
      [session.tenantId, input.name],
    );
    if (dupName.rowCount) {
      return fail(409, {
        error: `An expense category named "${input.name}" already exists — pick it from the list.`,
      });
    }
    // (Dec 12, 2026) Till/Expenses popup code bug: the client only
    // sees expense heads, so it asks for max(expense 6000s)+1 —
    // live that is 6100, taken by a liability head, and every
    // create failed 409. Allocate here against ALL account codes
    // instead: first free code from the requested one up.
    const wanted = Number(input.code);
    if (Number.isInteger(wanted) && wanted >= 6000 && wanted <= 6999) {
      const taken = await client.query<{ code: string }>(
        "SELECT code FROM accounts WHERE tenant_id = $1",
        [session.tenantId],
      );
      const free = nextFreeExpenseHeadCode(
        input.code,
        taken.rows.map((r) => r.code),
      );
      if (!free) {
        return fail(409, {
          error:
            "No free expense head code left between 6000 and 6999 — ask the owner to free one.",
        });
      }
      code = free;
    }
  }
  const dup = await client.query(
    "SELECT id FROM accounts WHERE tenant_id = $1 AND code = $2",
    [session.tenantId, code],
  );
  if (dup.rowCount) {
    return fail(409, { error: `Account code ${code} already exists` });
  }
  const ins = await client.query(
    `INSERT INTO accounts (tenant_id, code, name, type, is_system)
     VALUES ($1,$2,$3,$4,false) RETURNING id`,
    [session.tenantId, code, input.name, input.type],
  );
  const headId = ins.rows[0].id as string;
  if (input.type === "expense") {
    // Owner Dec 9, 2026: an expense head created here must appear
    // in the Expenses dropdown on its own — link an expense
    // category to this account in the same step, so recording an
    // expense under the head needs no second setup anywhere.
    await client.query(
      `INSERT INTO expense_categories (tenant_id, name, account_id, is_system)
       VALUES ($1, $2, $3, false)
       ON CONFLICT (tenant_id, name)
       DO UPDATE SET account_id = EXCLUDED.account_id, is_active = true`,
      [session.tenantId, input.name, headId],
    );
  }
  if (input.openingPaisa > 0) {
    const today = await todayPkt(client);
    const closed = await assertPeriodOpen(client, branchId, today);
    if (closed) return closed;
    const sides = openingLineSides(input.type, input.openingPaisa);
    const entry = await insertJournalEntry(client, session, {
      branchId,
      entryDate: today,
      source: "manual",
      sourceRef: `opening:${code}`,
      memo: `Opening balance — ${code} ${input.name}`,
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
    code,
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
    // (228) NULL-branch entries are head-office/All only — a
    // branch register must never double-count them in both
    // branches.
    where.push(`e.branch_id = ${push(f.branchId)}`);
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
  const lineCodes: string[] = [];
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
    lineCodes.push(r.rows[0].code as string);
  }
  // (228, owner Dec 10 full-sweep) Cash-to-bank voucher (Dr Bank
  // 1040 / Cr Cash 1000, exact two lines) is a drawer bank
  // deposit, not journal-only: it writes the SAME bank_deposit
  // cash movement Till Money writes - named bank channel,
  // drawer, Shift Close / My Today / ACC and A-27 all tie - linked
  // to this voucher's journal, so no second journal double-counts.
  // (Till Money deposit journals the same Dr/Cr itself; doing
  // BOTH for one deposit would double it - the modal hint says
  // use one way only.)
  const isCashToBank =
    voucher.lines.length === 2 &&
    voucher.lines.some(
      (l, i) => lineCodes[i] === ACCOUNT_CODES.bank && l.debitPaisa === voucher.totalPaisa,
    ) &&
    voucher.lines.some(
      (l, i) => lineCodes[i] === ACCOUNT_CODES.cash && l.creditPaisa === voucher.totalPaisa,
    );
  let depositBankId: string | null = null;
  if (isCashToBank) {
    const resolved = await resolvePaymentBankId(
      client,
      "bank_transfer",
      voucher.bankId ?? undefined,
    );
    if ("error" in resolved) return fail(400, { error: resolved.error });
    depositBankId = resolved.bankId;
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
  if (isCashToBank) {
    await client.query(
      `INSERT INTO retail_cash_movements
         (tenant_id, branch_id, counter_no, business_date, kind, amount_paisa,
          created_by, note, bank_id, journal_entry_id)
       VALUES ($1,$2,1,$3::date,'bank_deposit',$4,$5,$6,$7,$8)`,
      [
        session.tenantId,
        voucher.branchId,
        voucher.entryDate,
        voucher.totalPaisa,
        session.userId,
        voucher.memo ?? "Bank deposit from drawer (voucher)",
        depositBankId,
        entry.id as string,
      ],
    );
  }
  await audit(
    client,
    session,
    "retail.accounts.voucher.create",
    "journal_entry",
    entry.id as string,
    { total_paisa: voucher.totalPaisa, memo: voucher.memo, branch_id: voucher.branchId, cash_to_bank: isCashToBank, bank_id: depositBankId },
  );
  return entry;
}

export async function reverseAccountTransaction(
  client: PoolClient,
  session: SessionClaims,
  entryId: string,
  lock?: ActorBranchLock,
): Promise<Record<string, unknown> | ApiFailure> {
  const original = await fetchJournalEntry(client, entryId);
  if (!original || original.tenant_id !== session.tenantId) {
    return fail(404, { error: "Transaction not found" });
  }
  // (228, owner Dec 10 full-sweep) Branch lock on reverse: a
  // Branch 2 supervisor must not reverse a Branch 1 voucher.
  // Non-owner = own branch only; NULL-branch (head office)
  // entries are owner-only.
  if (lock && !lock.isOwner) {
    const entryBranch = (original.branch_id as string | null) ?? null;
    if (entryBranch === null || entryBranch !== lock.boundBranchId) {
      return fail(403, {
        error: "Only the owner can switch branches — you can only reverse your own branch's transactions",
      });
    }
  }
  // (228) Entries owned by another flow reverse through that
  // flow, never here, warna stock/payable/drawer journal se
  // alag ho jata hai: GRN post + purchase return (cancel the
  // return), till receiving / Head Office (Till Money).
  const linked = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM retail_grns WHERE journal_entry_id = $1) AS grn,
       EXISTS (SELECT 1 FROM retail_purchase_returns WHERE journal_entry_id = $1) AS rtv,
       EXISTS (SELECT 1 FROM supplier_transactions WHERE journal_entry_id = $1) AS supplier_payment,
       EXISTS (SELECT 1 FROM credit_transactions WHERE journal_entry_id = $1) AS customer_receipt,
       EXISTS (SELECT 1 FROM expenses WHERE journal_entry_id = $1) AS expense,
       EXISTS (SELECT 1 FROM retail_manual_profits WHERE journal_entry_id = $1) AS manual_profit,
       (SELECT kind FROM retail_cash_movements WHERE journal_entry_id = $1 LIMIT 1) AS movement_kind`,
    [entryId],
  );
  if (linked.rows[0]?.grn || linked.rows[0]?.rtv) {
    return fail(400, {
      error: "This entry belongs to a purchase / purchase return — cancel the purchase return instead of reversing the journal here",
    });
  }
  // (Mix4 B) A ledger payment/receipt, an expense and a Cash
  // Extra income each own their journal: reversing it here left
  // the ledger row, the bank balance and the drawer untouched
  // while the journal netted to zero — Account Transactions and
  // the ledger disagreed by the full amount. Each reverses
  // through its own flow, which moves every surface together.
  if (linked.rows[0]?.supplier_payment) {
    return fail(400, {
      error: "This entry belongs to a supplier payment — delete the payment from the Supplier Ledger instead of reversing the journal here",
    });
  }
  if (linked.rows[0]?.customer_receipt) {
    return fail(400, {
      error: "This entry belongs to a customer receipt — delete the payment from the Customer Ledger instead of reversing the journal here",
    });
  }
  if (linked.rows[0]?.expense) {
    return fail(400, {
      error: "This entry belongs to an expense — edit or delete the expense from Expenses instead of reversing the journal here",
    });
  }
  if (linked.rows[0]?.manual_profit) {
    return fail(400, {
      error: "This entry belongs to a Cash Extra / other income record — re-open that session and close it again to change it",
    });
  }
  const movementKind = (linked.rows[0]?.movement_kind as string | null) ?? null;
  if (movementKind === "receiving" || movementKind === "owner_cash_out") {
    return fail(400, {
      error: "This entry belongs to Till Money — cancel it from Till Money so the drawer stays correct",
    });
  }
  const reversal = await reverseJournalEntry(client, session, entryId, {
    requirePassword: false,
    memo: `Reversal — ${original.memo ?? original.source}`,
  });
  if (isFailure(reversal)) return reversal;
  // (228) A bank-deposit voucher/deposit reversed here takes its
  // drawer movement with it — named bank, drawer and Shift Close
  // come back exact with the journal.
  if (movementKind === "bank_deposit") {
    await client.query(
      "DELETE FROM retail_cash_movements WHERE journal_entry_id = $1 AND kind = 'bank_deposit'",
      [entryId],
    );
  }
  return reversal;
}

export { ACCOUNT_CODES };
export type { AccountHeadType };
