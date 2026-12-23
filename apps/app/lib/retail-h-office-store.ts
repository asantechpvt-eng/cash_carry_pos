// Head Office ledger store (229, owner Dec 10, 2026 ~19:19).
// Named head-office accounts, like a supplier ledger: money paid
// out from the till and money received through Receiving both land
// here as retail_cash_movements rows linked by h_office_account_id,
// so the ledger balance, My Today, Shift Close, Day Close,
// Account Transactions and the Head Office Report always agree.
// DIRECTION (Dec 11, owner correction — till pay to Head Office was
// shown as Paid Out, balance fell; it must rise): the ledger is
// read from the Head Office account's view, NOT the drawer's.
//   Received  = money paid INTO the Head Office account (till
//               Head Office pay, Head Office page Receive Cash) —
//               kind 'owner_cash_out'. Balance goes UP.
//   Paid Out  = money taken OUT of the Head Office account
//               (Receiving via Head Office type, Head Office page
//               Pay Cash, and expenses paid FROM the account) —
//               kind 'receiving' or an expense with paid_from
//               'h_office'. Balance goes DOWN.
// Balance = opening + received - paid out. The journal still
// moves Owner's Equity (3000): paying Head Office is Dr 3000 /
// Cr Cash (drawer down, equity down — head office took the
// shop's cash), receiving from Head Office is Dr Cash / Cr 3000
// (drawer up, equity up — head office put cash in). So the
// ledger balance is the MIRROR of the equity sub-balance, and
// the ACC Account Report (equity view) shows the same rows
// the other way round: receiving = capital in, owner_cash_out
// = drawings out. Profit and loss never move.
import type { PoolClient } from "pg";

function num(v: unknown): number {
  return typeof v === "string" ? Number(v) : (v as number);
}

export interface HOfficeAccountRow {
  id: string;
  name: string;
  phone: string | null;
  note: string | null;
  opening_balance_paisa: number;
  received_paisa: number;
  paid_out_paisa: number;
  balance_paisa: number;
}

export async function fetchHOfficeAccounts(
  client: PoolClient,
  branchId: string | null,
): Promise<HOfficeAccountRow[]> {
  const res = await client.query(
    `SELECT a.id, a.name, a.phone, a.note, a.opening_balance_paisa,
            COALESCE(SUM(CASE WHEN m.kind = 'owner_cash_out' THEN m.amount_paisa ELSE 0 END), 0) AS received_paisa,
            COALESCE(SUM(CASE WHEN m.kind = 'receiving' THEN m.amount_paisa ELSE 0 END), 0)
              + COALESCE(MAX(e.total), 0) AS paid_out_paisa
       FROM h_office_accounts a
       LEFT JOIN retail_cash_movements m
         ON m.h_office_account_id = a.id
        AND ($1::uuid IS NULL OR m.branch_id = $1)
       LEFT JOIN (SELECT h_office_account_id, SUM(amount_paisa) AS total
                    FROM expenses
                   WHERE status = 'active' AND paid_from = 'h_office'
                     AND h_office_account_id IS NOT NULL
                     AND ($1::uuid IS NULL OR branch_id = $1)
                   GROUP BY h_office_account_id) e
         ON e.h_office_account_id = a.id
      WHERE a.is_active = true
      GROUP BY a.id
      ORDER BY a.name`,
    [branchId],
  );
  return res.rows.map((r) => {
    const opening = num(r.opening_balance_paisa);
    const received = num(r.received_paisa);
    const paidOut = num(r.paid_out_paisa);
    return {
      id: r.id as string,
      name: r.name as string,
      phone: (r.phone as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      opening_balance_paisa: opening,
      received_paisa: received,
      paid_out_paisa: paidOut,
      balance_paisa: opening + received - paidOut,
    };
  });
}

/**
 * (Owner Dec 23, 2026) A Head Office account may never go
 * minus: "Head Office paisay khatam hon to popup, minus
 * mein nahi jana chahiye." This SUPERSEDES the older
 * over-balance-allowed rule. Every money-OUT path from a
 * Head Office account (an expense paid from Head Office, a
 * Receiving of Head Office type, the Head Office page Pay
 * Cash) checks the account's total balance — the same
 * opening + received − paid out figure the Head Office
 * page shows — before it records. Money IN (till Head
 * Office pay, page Receive Cash) is never blocked.
 * `alreadyCountedPaisa` is for edits: the old amount is
 * already inside the paid-out total, so it is added back
 * before comparing the new amount.
 */
export function hOfficeShortDecision(args: {
  amountPaisa: number;
  balancePaisa: number;
  alreadyCountedPaisa?: number;
}): string | null {
  const available = args.balancePaisa + (args.alreadyCountedPaisa ?? 0);
  if (args.amountPaisa <= 0 || args.amountPaisa <= available) return null;
  return `This Head Office account does not have this much money. Balance: Rs ${(Math.max(available, 0) / 100).toLocaleString("en-PK", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}.`;
}

export async function hOfficeBalanceError(
  client: PoolClient,
  args: {
    accountId: string;
    amountPaisa: number;
    alreadyCountedPaisa?: number;
  },
): Promise<string | null> {
  const accounts = await fetchHOfficeAccounts(client, null);
  const account = accounts.find((a) => a.id === args.accountId);
  if (!account) return null;
  return hOfficeShortDecision({
    amountPaisa: args.amountPaisa,
    balancePaisa: account.balance_paisa,
    alreadyCountedPaisa: args.alreadyCountedPaisa,
  });
}

export interface HOfficeEntryRow {
  id: string;
  date: string;
  created_at: string;
  type: "received" | "paid_out";
  source: string;
  method: string;
  bank_name: string | null;
  amount_paisa: number;
  balance_paisa: number;
  note: string | null;
  branch_name: string | null;
  recorded_by: string | null;
}

/** One account's entries in a date range, running balance from the
 *  opening balance plus every entry before the range. */
export async function fetchHOfficeEntries(
  client: PoolClient,
  accountId: string,
  from: string,
  to: string,
  branchId: string | null,
): Promise<{ entries: HOfficeEntryRow[]; received_paisa: number; paid_out_paisa: number }> {
  const before = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'owner_cash_out' THEN amount_paisa ELSE -amount_paisa END), 0) AS total
       FROM retail_cash_movements
      WHERE h_office_account_id = $1 AND business_date < $2::date
        AND ($3::uuid IS NULL OR branch_id = $3)`,
    [accountId, from, branchId],
  );
  // (Mix4 B) paid_from = 'h_office' on both expense reads,
  // exactly like fetchHOfficeAccounts: an expense row that
  // merely carries a stale h_office_account_id (paid from cash
  // or bank) must not lower this ledger while the account list
  // balance ignores it.
  // (Dec 11, owner ~11:07) Expenses paid from this Head Office
  // account before the range also lower the opening running total.
  const beforeExp = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS total
       FROM expenses
      WHERE h_office_account_id = $1 AND status = 'active'
        AND paid_from = 'h_office'
        AND expense_date < $2::date
        AND ($3::uuid IS NULL OR branch_id = $3)`,
    [accountId, from, branchId],
  );
  const acc = await client.query(
    "SELECT opening_balance_paisa FROM h_office_accounts WHERE id = $1",
    [accountId],
  );
  let running = num(acc.rows[0]?.opening_balance_paisa ?? 0) + num(before.rows[0]?.total ?? 0) - num(beforeExp.rows[0]?.total ?? 0);
  const res = await client.query(
    `SELECT * FROM (
       SELECT m.id, m.business_date::text AS date, m.created_at, m.kind,
              m.payment_method, m.amount_paisa, m.note,
              b.name AS bank_name, br.name AS branch_name,
              u.full_name AS recorded_by, NULL::text AS head_name
         FROM retail_cash_movements m
         LEFT JOIN retail_banks b ON b.id = m.bank_id
         LEFT JOIN branches br ON br.id = m.branch_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.h_office_account_id = $1
          AND m.business_date >= $2::date AND m.business_date <= $3::date
          AND ($4::uuid IS NULL OR m.branch_id = $4)
       UNION ALL
       SELECT e.id, e.expense_date::text AS date, e.created_at, 'expense' AS kind,
              'h_office' AS payment_method, e.amount_paisa, e.note,
              NULL AS bank_name, br.name AS branch_name,
              u.full_name AS recorded_by, a.name AS head_name
         FROM expenses e
         JOIN accounts a ON a.id = e.account_id
         LEFT JOIN branches br ON br.id = e.branch_id
         LEFT JOIN users u ON u.id = e.created_by
        WHERE e.h_office_account_id = $1 AND e.status = 'active'
          AND e.paid_from = 'h_office'
          AND e.expense_date >= $2::date AND e.expense_date <= $3::date
          AND ($4::uuid IS NULL OR e.branch_id = $4)
     ) rows
     ORDER BY date, created_at`,
    [accountId, from, to, branchId],
  );
  let received = 0;
  let paidOut = 0;
  const entries = res.rows.map((r) => {
    const amount = num(r.amount_paisa);
    // (Dec 11, owner correction) owner_cash_out = money INTO the
    // Head Office account (Received, balance up); receiving = money
    // OUT of the Head Office account (Paid Out, balance down).
    // (Dec 11, owner ~11:07) An expense paid FROM the account is
    // money OUT too — Paid Out, balance down, source Expense.
    const isIn = r.kind === "owner_cash_out";
    const isExpense = r.kind === "expense";
    if (isIn) { received += amount; running += amount; }
    else { paidOut += amount; running -= amount; }
    return {
      id: r.id as string,
      date: r.date as string,
      created_at: new Date(r.created_at as string).toISOString(),
      type: isIn ? ("received" as const) : ("paid_out" as const),
      source: r.kind === "owner_cash_out" ? "Till" : isExpense ? "Expense" : "Receiving",
      method: (r.payment_method as string) ?? "cash",
      bank_name: (r.bank_name as string | null) ?? null,
      amount_paisa: amount,
      balance_paisa: running,
      note: isExpense
        ? `Expense — ${(r.head_name as string) ?? ""}${r.note ? ` (${r.note as string})` : ""}`
        : (r.note as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      recorded_by: (r.recorded_by as string | null) ?? null,
    };
  });
  return { entries, received_paisa: received, paid_out_paisa: paidOut };
}
