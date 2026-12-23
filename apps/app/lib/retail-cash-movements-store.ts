// DB access for retail cash movements (165, Phase 2). All queries
// run inside the caller's withTenant transaction.
//
// The chain (exact paisa): expected drawer = opening float + that
// counter's cash sales for the business date − safe drops already
// taken. A safe drop is capped by the expected drawer. A bank
// deposit is capped by the COUNTED cash when the day has been
// counted (it is the disposition of the counted cash), otherwise by
// the expected drawer. Both caps use the cash-count definition of
// cash sales (fetchCounterCashSalesPaisa: completed pure-cash sales,
// Asia/Karachi business day), so the movements, the cash count and
// the Z report always agree with each other.
import type { PoolClient } from "pg";
import {
  movementWithinDrawerPaisa,
  type CashMovementInput,
} from "@/lib/retail-cash-movements";
import {
  cashCountOriginForRuntime,
  fetchCounterDrawerExpected,
  lockCashSessionBucket,
} from "@/lib/retail-cash-counts-store";
import { fetchActiveBankIds } from "@/lib/retail-banks";
import type { SessionClaims } from "@/lib/api";
import {
  MoneyJournalError,
  journalBankDeposit,
  journalOwnerCashOut,
  journalReceiving,
} from "@/lib/retail-money-movement-store";
import { ensureChartOfAccounts, isFailure } from "@/lib/accounting";
import { businessShiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchHOfficeAccounts,
  hOfficeShortDecision,
} from "@/lib/retail-h-office-store";
import { bankBalanceError } from "@/lib/retail-bank-guard-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function shape(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  out.amount_paisa = num(out.amount_paisa);
  out.business_date =
    out.business_date instanceof Date
      ? out.business_date.toISOString().slice(0, 10)
      : String(out.business_date).slice(0, 10);
  return out;
}

export async function fetchCashMovements(
  client: PoolClient,
  businessDate: string,
  opts?: { branchId?: string | null; counterNo?: number | null },
): Promise<Record<string, unknown>[]> {
  const shift = await fetchShiftSettings(client);
  const params: unknown[] = [businessDate];
  let where = `${businessShiftDateSql("m.business_date", "m.created_at", shift)} = $1::date`;
  if (opts?.branchId) {
    params.push(opts.branchId);
    where += ` AND m.branch_id = $${params.length}`;
  }
  if (opts?.counterNo) {
    params.push(opts.counterNo);
    where += ` AND m.counter_no = $${params.length}`;
  }
  const res = await client.query(
    `SELECT m.*, u.full_name AS created_by_name, b.name AS bank_name,
            a.name AS head_name, a.code AS head_code,
            h.name AS h_office_name
       FROM retail_cash_movements m
       LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
       LEFT JOIN users u ON u.id = m.created_by
       LEFT JOIN retail_banks b ON b.id = m.bank_id
       LEFT JOIN accounts a ON a.id = m.account_head_id
      WHERE ${where}
      ORDER BY m.created_at`,
    params,
  );
  return res.rows.map((r) => shape(r));
}

export interface ReceivingHeadOption {
  id: string;
  code: string;
  name: string;
  /** Display label — Owner's Equity reads "ACC Account". */
  label: string;
}

/**
 * (225, owner Dec 10 ~03:45) The receiving types for the popup
 * dropdown: every active income head the owner can mean (Sales
 * Revenue and the Discounts Given contra stay out — a counter
 * receiving is neither). A new type made in the popup lands here
 * on its own next time.
 * (230, owner Dec 10 ~21:33) Service Charge Income (4020) is NOT
 * a receiving type — "service charges to koi h e nai" — cash and
 * carry has no service charges, so it never shows in this list.
 * (Dec 11, owner) ACC Account (Owner's Equity, code 3000) is NOT
 * a receiving type any more either — owner cash-in goes through
 * a named Head Office account in the same list. Old rows keep head
 * 3000 and still read "ACC Account" in history and reports.
 */
export async function fetchReceivingHeads(
  client: PoolClient,
  tenantId: string,
): Promise<ReceivingHeadOption[]> {
  await ensureChartOfAccounts(client, tenantId);
  const res = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM accounts
      WHERE is_active = true
        AND type = 'income' AND code NOT IN ('4000', '4030', '4020')
      ORDER BY name`,
  );
  return res.rows.map((r) => ({
    ...r,
    label: r.name,
  }));
}

/** Sum of safe drops for one counter on one business date. */
export async function fetchCounterSafeDropsPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) Branch scope — a branch's drawer cap and Z
  // slip subtract only its own drops. Null keeps the old
  // chain-wide sum.
  branchId?: string | null,
): Promise<number> {
  const shift = await fetchShiftSettings(client);
  const res = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS drops_paisa
       FROM retail_cash_movements
      WHERE kind = 'safe_drop' AND counter_no = $2
        ${branchId ? `AND branch_id = $3` : ""}
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date`,
    branchId ? [businessDate, counterNo, branchId] : [businessDate, counterNo],
  );
  return num(res.rows[0]?.drops_paisa);
}

/** Sum of bank deposits for one counter on one business date. */
export async function fetchCounterBankDepositsPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) Branch scope, same rule as safe drops.
  branchId?: string | null,
): Promise<number> {
  const shift = await fetchShiftSettings(client);
  const res = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS deposits_paisa
       FROM retail_cash_movements
      WHERE kind = 'bank_deposit' AND counter_no = $2
        ${branchId ? `AND branch_id = $3` : ""}
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date`,
    branchId ? [businessDate, counterNo, branchId] : [businessDate, counterNo],
  );
  return num(res.rows[0]?.deposits_paisa);
}

/** The latest cash-count row for a counter/day (float-only or
 *  counted) — the float and counted figures the chain is capped
 *  against. Null when the counter has recorded nothing yet. */
async function fetchLatestCashCount(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) Branch scope — the cap reads the branch's
  // own latest count, never another branch's counter-1 row. A
  // legacy NULL-branch count is the fallback when the branch has
  // recorded none yet (counts written before any branch was
  // passed), so the cap never drops to zero on old rows.
  branchId?: string | null,
): Promise<{ float_paisa: number; counted_cash_paisa: number | null } | null> {
  const branchScoped = branchId !== undefined && branchId !== null;
  // Origin scope (owner Dec 24, migration 261): the drawer cap
  // reads THIS runtime's own session bucket — the other
  // origin's counted row never caps this drawer's movements.
  const origin = cashCountOriginForRuntime();
  const res = await client.query(
    `SELECT float_paisa, counted_cash_paisa FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        ${branchScoped ? `AND (branch_id = $3 OR branch_id IS NULL)` : ""}
        AND origin = $${branchScoped ? 4 : 3}
      ORDER BY ${branchScoped ? `(branch_id = $3) DESC, ` : ""}created_at DESC LIMIT 1`,
    branchScoped
      ? [businessDate, counterNo, branchId, origin]
      : [businessDate, counterNo, origin],
  );
  if (!res.rowCount) return null;
  return {
    float_paisa: num(res.rows[0].float_paisa),
    counted_cash_paisa:
      res.rows[0].counted_cash_paisa === null ? null : num(res.rows[0].counted_cash_paisa),
  };
}

export type RecordCashMovementOutcome =
  | { movement: Record<string, unknown>; expectedDrawerPaisa: number }
  | { error: string; capPaisa: number; kind: "safe_drop" | "bank_deposit" | "receiving" | "owner_cash_out" };

/**
 * Record a safe drop or bank deposit, enforcing the drawer cap in
 * the same transaction as the insert. A safe drop is capped by the
 * expected drawer; a bank deposit is capped by the counted cash
 * when the day has been counted (the deposit takes from what was
 * actually counted), otherwise by the expected drawer.
 */
export async function recordCashMovement(
  client: PoolClient,
  tenantId: string,
  userId: string,
  input: CashMovementInput,
  // (213) Session claims for the deposit journal + the Shift Close
  // count this deposit belongs to (close disposition). A deposit
  // journals Dr Bank / Cr Cash so bank cash actually moves.
  opts?: { session?: SessionClaims; sourceCashCountId?: string | null },
): Promise<RecordCashMovementOutcome> {
  // (Mixfix A7, Dec 17) Serialize against close/reopen/other
  // movements of the same drawer bucket BEFORE the cap read:
  // two safe drops could otherwise both pass the cap against
  // the same cash (double-spend). Re-entrant in the close tx.
  await lockCashSessionBucket(
    client,
    tenantId,
    input.business_date,
    input.counter_no,
    input.branch_id,
  );
  const count = await fetchLatestCashCount(client, input.business_date, input.counter_no, input.branch_id);
  // Bank capture (175, Candela C6): a deposit's bank must name an
  // ACTIVE bank in this tenant. A missing bank is fine (the deposit
  // reads "Unassigned" in the bank summary); a bank that does not
  // exist, or was deactivated, is refused before the cap check.
  if (input.bank_id) {
    const activeBankIds = await fetchActiveBankIds(client);
    if (!activeBankIds.has(input.bank_id)) {
      return {
        error: "bank_not_available",
        capPaisa: 0,
        kind: input.kind,
      };
    }
  }
  // (213) The cap is the TRUE drawer (float + cash sale + cash
  // received − cash expenses − cash supplier payments − safe
  // drops − deposits already taken), the same figure Shift Close
  // shows. A deposit after the count is capped by counted cash
  // minus deposits already recorded against it.
  const drawer = await fetchCounterDrawerExpected(
    client,
    input.business_date,
    input.counter_no,
    input.branch_id,
  );
  const expected = drawer.expected_paisa;
  let cap = expected;
  if (
    input.kind === "bank_deposit" &&
    count?.counted_cash_paisa !== null &&
    count?.counted_cash_paisa !== undefined &&
    !opts?.sourceCashCountId
  ) {
    const already = await fetchCounterBankDepositsPaisa(
      client,
      input.business_date,
      input.counter_no,
      input.branch_id,
    );
    cap = Math.max(count.counted_cash_paisa - already, 0);
  }
  // (223) Receiving is cash IN — never capped by the drawer.
  // (229) Head Office paid by Bank Transfer / Card never left the
  // drawer, so it is not capped by it either.
  const drawerCapped =
    input.kind !== "receiving" &&
    !(input.kind === "owner_cash_out" && input.payment_method !== "cash");
  if (drawerCapped && !movementWithinDrawerPaisa(input.amount_paisa, cap)) {
    // Plain-words message is the route's job (it formats Rs); the
    // store returns the cap so the route can say the exact figure.
    return {
      error:
        input.kind === "bank_deposit"
          ? "deposit_exceeds_drawer"
          : "drop_exceeds_drawer",
      capPaisa: cap,
      kind: input.kind,
    };
  }
  // (225, owner Dec 10 ~03:45) Receiving type: resolve the selected
  // head, or create the new income head named in the popup — same
  // transaction, so the type exists exactly when the receiving
  // does. No type selected keeps the old Other Income journal.
  // (229, owner Dec 10) Head Office account: resolve the selected
  // account, or create the new one named in the popup — same
  // transaction. The account name rides party_name so My Today /
  // Shift Close / Day Close name the exact account, and a
  // Receiving of Head Office type credits Owner's Equity (3000):
  // head-office money is never income, profit never moves.
  // (Dec 11, owner correction) That receiving is money OUT of
  // the Head Office account — the ledger shows it as Paid Out and
  // the balance goes down; the drawer goes up.
  let hOfficeId: string | null = null;
  let hOfficeName: string | null = null;
  if (input.h_office_account_id || input.new_h_office_name) {
    if (input.new_h_office_name) {
      const existing = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM h_office_accounts
          WHERE lower(name) = lower($1) AND is_active = true LIMIT 1`,
        [input.new_h_office_name],
      );
      if (existing.rows[0]) {
        hOfficeId = existing.rows[0].id;
        hOfficeName = existing.rows[0].name;
      } else {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO h_office_accounts (tenant_id, name, created_by)
           VALUES ($1,$2,$3) RETURNING id`,
          [tenantId, input.new_h_office_name, userId],
        );
        hOfficeId = ins.rows[0].id;
        hOfficeName = input.new_h_office_name;
      }
    } else if (input.h_office_account_id) {
      const acc = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM h_office_accounts WHERE id = $1 AND is_active = true",
        [input.h_office_account_id],
      );
      if (!acc.rows[0]) {
        return { error: "h_office_not_available", capPaisa: 0, kind: input.kind };
      }
      hOfficeId = acc.rows[0].id;
      hOfficeName = acc.rows[0].name;
    }
  }
  const partyName = hOfficeName ?? input.party_name;
  let headId: string | null = null;
  let headCode: string | undefined;
  let headLabel: string | null = null;
  if (input.kind === "receiving" && hOfficeId) {
    await ensureChartOfAccounts(client, tenantId);
    const equity = await client.query<{ id: string }>(
      "SELECT id FROM accounts WHERE code = '3000' AND is_active = true LIMIT 1",
    );
    headId = equity.rows[0]?.id ?? null;
    headCode = "3000";
    headLabel = `Head Office — ${hOfficeName}`;
  }
  if (input.kind === "receiving" && (input.account_head_id || input.new_head_name)) {
    await ensureChartOfAccounts(client, tenantId);
    if (input.new_head_name) {
      const existing = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM accounts
          WHERE lower(name) = lower($1) AND is_active = true
            AND type = 'income' AND code NOT IN ('4000', '4030', '4020')
          LIMIT 1`,
        [input.new_head_name],
      );
      if (existing.rows[0]) {
        headId = existing.rows[0].id;
        headCode = existing.rows[0].code;
        headLabel = existing.rows[0].name;
      } else {
        const maxRes = await client.query<{ max_code: string | null }>(
          `SELECT MAX(code::int)::text AS max_code FROM accounts
            WHERE code ~ '^[0-9]+$' AND code::int >= 4000 AND code::int < 5000`,
        );
        const code = String(Math.max(4049, Number(maxRes.rows[0]?.max_code ?? 4049)) + 1);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO accounts (tenant_id, code, name, type, is_system)
           VALUES ($1,$2,$3,'income',false) RETURNING id`,
          [tenantId, code, input.new_head_name],
        );
        headId = ins.rows[0].id;
        headCode = code;
        headLabel = input.new_head_name;
      }
    } else if (input.account_head_id) {
      const head = await client.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM accounts
          WHERE id = $1 AND is_active = true
            AND type = 'income' AND code NOT IN ('4000', '4030', '4020')`,
        [input.account_head_id],
      );
      if (!head.rows[0]) {
        return { error: "head_not_available", capPaisa: 0, kind: input.kind };
      }
      headId = head.rows[0].id;
      headCode = head.rows[0].code;
      headLabel = head.rows[0].name;
    }
  }
  // (Dec 11, owner) Defence-in-depth only: a non-Head Office
  // head-3000 receiving can no longer be created (the type list
  // and the head lookup above both exclude 3000), but if one ever
  // reached here it still needs the giver's name.
  if (input.kind === "receiving" && headCode === "3000" && !hOfficeId && !input.party_name?.trim()) {
    return { error: "capital_person_required", capPaisa: 0, kind: input.kind };
  }
  // (Owner Dec 23, 2026) A Receiving of Head Office type is
  // money OUT of that Head Office account (Paid Out): it may
  // not exceed the account's balance — the account never
  // goes minus. A brand-new account has balance 0, so its
  // first Paid Out is refused until money is received in.
  if (input.kind === "receiving" && hOfficeId) {
    const hOfficeAccounts = await fetchHOfficeAccounts(client, null);
    const hOfficeAccount = hOfficeAccounts.find((a) => a.id === hOfficeId);
    if (
      hOfficeAccount &&
      hOfficeShortDecision({
        amountPaisa: input.amount_paisa,
        balancePaisa: hOfficeAccount.balance_paisa,
      })
    ) {
      return {
        error: "h_office_insufficient",
        capPaisa: Math.max(hOfficeAccount.balance_paisa, 0),
        kind: input.kind,
      };
    }
  }
  // (Dec 10, 2026 full-sweep fix) Head Office "Taken By"
  // server-enforced here as well as in the body parser, so no
  // caller can record owner_cash_out without naming who took it.
  if (input.kind === "owner_cash_out" && !partyName?.trim()) {
    return { error: "taken_by_required", capPaisa: 0, kind: input.kind };
  }
  // (227, owner Dec 10 ~04:54) Receiving payment method: paisa
  // kahan gaya. Cash drawer mein, Bank Transfer named bank mein,
  // Card Card Bank mein. (Dec 11) ACC Account method/type are
  // gone — the checks below are defence-in-depth only.
  let receivingBankId: string | null = input.bank_id;
  let receivingBankName: string | null = null;
  if (input.kind === "receiving" || input.kind === "owner_cash_out") {
    if (headCode === "3000" && !hOfficeId && input.payment_method !== "cash") {
      return { error: "acc_type_needs_cash", capPaisa: 0, kind: input.kind };
    }
    if (input.payment_method === "owner_pocket" && !input.party_name?.trim()) {
      return { error: "capital_person_required", capPaisa: 0, kind: input.kind };
    }
    if (input.payment_method === "bank_transfer") {
      if (!input.bank_id) {
        return { error: "bank_required", capPaisa: 0, kind: input.kind };
      }
      const bank = await client.query<{ name: string }>(
        "SELECT name FROM retail_banks WHERE id = $1 AND is_active = true AND is_card_bank = false",
        [input.bank_id],
      );
      if (!bank.rows[0]) {
        return { error: "bank_not_available", capPaisa: 0, kind: input.kind };
      }
      receivingBankName = bank.rows[0].name;
    } else if (input.payment_method === "card") {
      const cardBank = await client.query<{ id: string; name: string }>(
        "SELECT id, name FROM retail_banks WHERE is_card_bank = true AND is_active = true LIMIT 1",
      );
      receivingBankId = cardBank.rows[0]?.id ?? null;
      receivingBankName = cardBank.rows[0]?.name ?? "Card Bank";
    } else {
      receivingBankId = null;
    }
  }
  // (Owner Dec 23, 2026) A Head Office payment by Bank
  // Transfer / Card is money OUT of that bank: it may not
  // exceed the bank's balance. (A Receiving by bank is
  // money IN — never blocked.)
  if (
    input.kind === "owner_cash_out" &&
    (input.payment_method === "bank_transfer" || input.payment_method === "card")
  ) {
    const bankError = await bankBalanceError(client, {
      bankId: receivingBankId,
      channel: input.payment_method === "card" ? "card" : "bank",
      amountPaisa: input.amount_paisa,
    });
    if (bankError) {
      return { error: "bank_insufficient", capPaisa: 0, kind: input.kind };
    }
  }
  const res = await client.query(
    `INSERT INTO retail_cash_movements
       (tenant_id, branch_id, counter_no, business_date, kind, amount_paisa, created_by, note, bank_id,
        source_cash_count_id, account_head_id, party_name, payment_method, h_office_account_id)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [
      tenantId,
      input.branch_id,
      input.counter_no,
      input.business_date,
      input.kind,
      input.amount_paisa,
      userId,
      input.note,
      input.kind === "receiving" || input.kind === "owner_cash_out"
        ? receivingBankId
        : input.bank_id,
      opts?.sourceCashCountId ?? null,
      headId,
      partyName,
      input.payment_method,
      hOfficeId,
    ],
  );
  if (headLabel) res.rows[0].head_name = headLabel;
  if (hOfficeName) res.rows[0].h_office_name = hOfficeName;
  if (input.kind === "receiving" && opts?.session) {
    const journal = await journalReceiving(client, opts.session, {
      movementId: res.rows[0].id as string,
      note: input.note,
      amountPaisa: input.amount_paisa,
      entryDate: input.business_date,
      branchId: input.branch_id,
      creditCode: headCode,
      typeName: headLabel,
      partyName,
      paymentMethod: input.payment_method,
      bankName: receivingBankName,
    });
    if (isFailure(journal)) throw new MoneyJournalError(journal);
    await client.query(
      "UPDATE retail_cash_movements SET journal_entry_id = $2 WHERE id = $1",
      [res.rows[0].id, journal.journalEntryId],
    );
    res.rows[0].journal_entry_id = journal.journalEntryId;
  }
  if (input.kind === "owner_cash_out" && opts?.session) {
    const journal = await journalOwnerCashOut(client, opts.session, {
      movementId: res.rows[0].id as string,
      note: input.note,
      partyName,
      paymentMethod: input.payment_method,
      bankName: receivingBankName,
      amountPaisa: input.amount_paisa,
      entryDate: input.business_date,
      branchId: input.branch_id,
    });
    if (isFailure(journal)) throw new MoneyJournalError(journal);
    await client.query(
      "UPDATE retail_cash_movements SET journal_entry_id = $2 WHERE id = $1",
      [res.rows[0].id, journal.journalEntryId],
    );
    res.rows[0].journal_entry_id = journal.journalEntryId;
  }
  if (input.kind === "bank_deposit" && opts?.session) {
    const journal = await journalBankDeposit(client, opts.session, {
      movementId: res.rows[0].id as string,
      amountPaisa: input.amount_paisa,
      entryDate: input.business_date,
      branchId: input.branch_id,
    });
    if (isFailure(journal)) throw new MoneyJournalError(journal);
    await client.query(
      "UPDATE retail_cash_movements SET journal_entry_id = $2 WHERE id = $1",
      [res.rows[0].id, journal.journalEntryId],
    );
    res.rows[0].journal_entry_id = journal.journalEntryId;
  }
  const after =
    input.kind === "receiving"
      ? // (227) Sirf Cash receiving drawer badhati hai; Bank/Card/
        // ACC paisa drawer mein nahi aata.
        expected + (input.payment_method === "cash" ? input.amount_paisa : 0)
      : input.kind === "owner_cash_out" && input.payment_method !== "cash"
        ? expected
        : expected - input.amount_paisa;
  return { movement: shape(res.rows[0]), expectedDrawerPaisa: after };
}

export interface ReceivingReportRow {
  business_date: string;
  party_name: string | null;
  receiving_type: string | null;
  payment_method: string | null;
  bank_name: string | null;
  amount_paisa: number;
  note: string | null;
  created_by_name: string | null;
  branch_name: string | null;
}

/**
 * Receiving report rows for a date range (owner Dec 14, 2026:
 * Receiving as a Custom Report Builder dataset). Same movement
 * rows the till/My Today show — kind='receiving' only, shift-date
 * basis like fetchCashMovements, branch-scoped by the caller
 * (null = all branches, owner only; the route enforces the lock).
 */
export async function fetchReceivingReport(
  client: PoolClient,
  from: string,
  to: string,
  branchId: string | null,
): Promise<ReceivingReportRow[]> {
  const shift = await fetchShiftSettings(client);
  const params: unknown[] = [from, to];
  let where = `m.kind = 'receiving'
    AND ${businessShiftDateSql("m.business_date", "m.created_at", shift)} BETWEEN $1::date AND $2::date`;
  if (branchId) {
    params.push(branchId);
    where += ` AND m.branch_id = $${params.length}`;
  }
  const res = await client.query(
    `SELECT ${businessShiftDateSql("m.business_date", "m.created_at", shift)}::text AS business_date,
            m.party_name,
            COALESCE(h.name, a.name) AS receiving_type,
            m.payment_method,
            b.name AS bank_name,
            m.amount_paisa,
            m.note,
            u.full_name AS created_by_name,
            br.name AS branch_name
       FROM retail_cash_movements m
       LEFT JOIN h_office_accounts h ON h.id = m.h_office_account_id
       LEFT JOIN accounts a ON a.id = m.account_head_id
       LEFT JOIN users u ON u.id = m.created_by
       LEFT JOIN retail_banks b ON b.id = m.bank_id
       LEFT JOIN branches br ON br.id = m.branch_id
      WHERE ${where}
      ORDER BY m.created_at`,
    params,
  );
  return res.rows.map((r) => ({
    business_date: String(r.business_date).slice(0, 10),
    party_name: (r.party_name as string | null) ?? null,
    receiving_type: (r.receiving_type as string | null) ?? null,
    payment_method:
      r.payment_method === "bank_transfer"
        ? "Bank Transfer"
        : r.payment_method === "card"
          ? "Card"
          : r.payment_method === "cash"
            ? "Cash"
            : ((r.payment_method as string | null) ?? null),
    bank_name: (r.bank_name as string | null) ?? null,
    amount_paisa: num(r.amount_paisa),
    note: (r.note as string | null) ?? null,
    created_by_name: (r.created_by_name as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
  }));
}
