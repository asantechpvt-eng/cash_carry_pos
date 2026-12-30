// DB fetch for counter drawer attribution (Dec 15, 2026 audit
// group 2). One fetch feeds every drawer surface — counter drawer
// (fetchCounterDrawerExpected), My Today / Shift Close
// (day-close route) and owner Day Close — so they can never
// attribute the same entry to different counters.
//
// Entries are the CASH drawer movers that record only an actor:
// cash expenses, cash supplier payments, cash customer receipts
// and manual (bill-less) return refunds. Sales / receiving /
// Head Office / drops / deposits / float record their counter
// directly and are read by the callers as before.
import type { PoolClient } from "pg";
import {
  attributeDrawerEntry,
  summarizeDrawerAttribution,
  type DrawerActorSaleCounter,
  type DrawerAttribution,
  type DrawerMoneyEntry,
  type DrawerSession,
} from "@/lib/retail-drawer-attribution";
import { shiftDateSql, type ShiftSettings } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import type { DayCloseManualReturnRow } from "@/lib/retail-day-close";

/** Manual/cross refunds as summarizeDayClose rows (one mapping
 *  for Day Close, dashboard, sales report, exports, Z slip). */
export function manualReturnRows(
  data: Pick<DrawerAttributionData, "manualReturns">,
): DayCloseManualReturnRow[] {
  return data.manualReturns.map((mr) => ({
    cashier_user_id: mr.cashier_user_id,
    cashier_name: mr.cashier_name,
    total_paisa: mr.total_paisa,
    refund_paisa: mr.refund_paisa,
    counter_no: mr.counter_no,
    branch_id: mr.branch_id,
    business_date: mr.business_date,
    cash_only: mr.cash_only === true,
  }));
}

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface DrawerAttributionData {
  attribution: DrawerAttribution;
  entries: DrawerMoneyEntry[];
  sessions: DrawerSession[];
  actorSaleCounters: DrawerActorSaleCounter[];
  /** Manual return rows in scope, with their attributed counter
   *  (null = owner/unattributed) — for summarizeDayClose. */
  manualReturns: {
    cashier_user_id: string;
    cashier_name: string | null;
    total_paisa: number;
    refund_paisa: number;
    counter_no: number | null;
    branch_id: string | null;
    business_date: string;
    /** When the refund was paid — session-window attribution. */
    created_at?: string | null;
    created_by_role?: string | null;
    till_counter_no?: number | null;
    till_counter_stamped?: boolean;
    /** (Mixfix A1) Bill-return refund paid by this drawer for
     *  another day/counter's sale — cash only, no returns/net. */
    cash_only?: boolean;
  }[];
}


/**
 * (Mixfix A1, Dec 17) SQL for the part of a sale's cash refund
 * that was handed back on a different shift day / counter /
 * branch than the sale — the paying drawer carries it, the
 * sale-day bucket must not subtract it again. Sale alias must be
 * `s`. The cross definition here and in fetchDrawerAttribution's
 * bill-return query are the same partition, so every refund
 * rupee is subtracted exactly once, from the drawer that paid.
 */
export function returnedRefundElsewhereExprSql(
  shift: ShiftSettings,
  saleAlias = "s",
): string {
  return `(SELECT COALESCE(SUM(rr.refund_paisa), 0)
             FROM retail_sale_returns rr
             LEFT JOIN users ru ON ru.id = rr.created_by
            WHERE rr.sale_id = ${saleAlias}.id
              AND (${shiftDateSql("rr.created_at", shift)} <> ${shiftDateSql(`${saleAlias}.created_at`, shift)}
                   OR COALESCE(rr.till_counter_no, ru.till_counter_no) IS DISTINCT FROM ${saleAlias}.counter_no
                   OR rr.branch_id IS DISTINCT FROM ${saleAlias}.branch_id))`;
}

export function returnedRefundElsewhereSql(shift: ShiftSettings): string {
  return `${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa`;
}

/**
 * (248, mix3 A) The part of a void's cash refund paid back from
 * a different shift day / counter / branch than the sale. The
 * sale-day bucket keeps this cash (it entered and was counted
 * in that drawer); fetchDrawerAttribution subtracts the same
 * amount cash-only from the paying drawer — the same cross
 * definition both sides, so every void-refund rupee is counted
 * exactly once. Sale alias must be `s`. A void with no stamp
 * (pre-248 row the backfill could not date) reads as same-drawer:
 * figures exactly as before.
 */
export function voidRefundElsewhereSql(shift: ShiftSettings): string {
  return `(CASE WHEN s.status = 'void' AND s.voided_at IS NOT NULL
                 AND (${shiftDateSql("s.voided_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
                      OR s.void_till_counter_no IS DISTINCT FROM s.counter_no
                      OR s.void_branch_id IS DISTINCT FROM s.branch_id)
                THEN s.void_cash_refund_paisa ELSE 0 END)
            AS void_refund_elsewhere_paisa`;
}

/**
 * Fetch + attribute the drawer entries for [from, to] (shift
 * dates). branchId null = whole tenant; otherwise entries stamped
 * with another branch are out, legacy NULL-branch ledger rows are
 * out (never counted in two branches — the pre-existing rule),
 * and manual returns (no branch column) belong to the branch
 * their actor was working, else owner/unattributed in every
 * branch view would double-count, so an actor working another
 * branch drops the return from this branch's view entirely.
 */
export async function fetchDrawerAttribution(
  client: PoolClient,
  from: string,
  to: string,
  branchId: string | null,
  // (Owner Dec 30, 2026 — session-cycle usool) When a session
  // window start is given (a counter's LATER cycle of the day),
  // only entries stamped at/after it belong to that session:
  // the earlier cycle's expenses / receipts / refunds were
  // settled in its own close and its counted cash carried into
  // this session's float — counting them again here mixed the
  // two cycles' hisaab. Entries with no timestamp cannot be
  // proven inside the window and stay out of it. Day-level
  // callers pass nothing and keep the whole day, exactly as
  // before.
  // (Owner Dec 31, 2026 — Shift Close result state) A window
  // END bounds the same window from above: the just-closed
  // session's view keeps only entries stamped before its
  // close — anything stamped after the close belongs to a
  // later session (or to no session), never to the closed one.
  opts?: { windowStart?: string | null; windowEnd?: string | null },
): Promise<DrawerAttributionData> {
  const shift = await fetchShiftSettings(client);
  const branchCond = (col: string, vals: unknown[]) => {
    if (branchId === null) return "";
    vals.push(branchId);
    return ` AND ${col} = $${vals.length}`;
  };

  const sessionRes = await client.query(
    `SELECT counter_no, opened_by, branch_id,
            business_date::text AS business_date, opened_at
       FROM retail_cash_counts
      WHERE business_date >= $1::date AND business_date <= $2::date
        AND opened_by IS NOT NULL`,
    [from, to],
  );
  const sessions: DrawerSession[] = sessionRes.rows.map((r) => ({
    counter_no: num(r.counter_no),
    opened_by: r.opened_by as string,
    branch_id: (r.branch_id as string | null) ?? null,
    business_date: String(r.business_date).slice(0, 10),
    opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
  }));

  const saleCounterRes = await client.query(
    `SELECT DISTINCT cashier_user_id, counter_no, branch_id,
            ${shiftDateSql("created_at", shift)}::text AS business_date
       FROM retail_sales
      WHERE ${shiftDateSql("created_at", shift)} >= $1::date
        AND ${shiftDateSql("created_at", shift)} <= $2::date`,
    [from, to],
  );
  const actorSaleCounters: DrawerActorSaleCounter[] = saleCounterRes.rows.map(
    (r) => ({
      cashier_user_id: r.cashier_user_id as string,
      counter_no: num(r.counter_no),
      branch_id: (r.branch_id as string | null) ?? null,
      business_date: String(r.business_date).slice(0, 10),
    }),
  );

  const entries: DrawerMoneyEntry[] = [];

  const expVals: unknown[] = [from, to];
  const expRes = await client.query(
    `SELECT e.amount_paisa, e.created_by, e.created_at, e.branch_id,
            e.expense_date::text AS business_date,
            COALESCE(e.till_counter_no, u.till_counter_no) AS till_counter_no,
            (e.till_counter_no IS NOT NULL) AS till_counter_stamped,
            lower(r.name) AS created_by_role
       FROM expenses e
       LEFT JOIN users u ON u.id = e.created_by
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE e.expense_date >= $1::date AND e.expense_date <= $2::date
        AND e.status = 'active' AND e.source_cash_count_id IS NULL
        AND e.paid_from = 'cash'${branchCond("e.branch_id", expVals)}`,
    expVals,
  );
  for (const r of expRes.rows) {
    entries.push({
      kind: "expense",
      amount_paisa: num(r.amount_paisa),
      created_by: (r.created_by as string | null) ?? null,
      created_by_role: (r.created_by_role as string | null) ?? null,
      till_counter_no: r.till_counter_no === null || r.till_counter_no === undefined ? null : num(r.till_counter_no),
      till_counter_stamped: r.till_counter_stamped === true,
      branch_id: (r.branch_id as string | null) ?? null,
      business_date: String(r.business_date).slice(0, 10),
      created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
    });
  }

  const ledgerEntries = async (
    table: "supplier_transactions" | "credit_transactions",
    kind: "supplier_payment" | "customer_receipt",
  ) => {
    const vals: unknown[] = [from, to];
    const res = await client.query(
      `SELECT t.amount_paisa, t.created_by, t.created_at, t.branch_id,
              ${shiftDateSql("t.created_at", shift)}::text AS business_date,
              COALESCE(t.till_counter_no, u.till_counter_no) AS till_counter_no,
              (t.till_counter_no IS NOT NULL) AS till_counter_stamped,
              lower(r.name) AS created_by_role
         FROM ${table} t
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE t.kind = 'payment'
          AND COALESCE(t.payment_method, 'cash') = 'cash'
          AND ${shiftDateSql("t.created_at", shift)} >= $1::date
          AND ${shiftDateSql("t.created_at", shift)} <= $2::date${branchCond("t.branch_id", vals)}`,
      vals,
    );
    for (const r of res.rows) {
      entries.push({
        kind,
        amount_paisa: Math.abs(num(r.amount_paisa)),
        created_by: (r.created_by as string | null) ?? null,
        created_by_role: (r.created_by_role as string | null) ?? null,
        till_counter_no: r.till_counter_no === null || r.till_counter_no === undefined ? null : num(r.till_counter_no),
      till_counter_stamped: r.till_counter_stamped === true,
        branch_id: (r.branch_id as string | null) ?? null,
        business_date: String(r.business_date).slice(0, 10),
        created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
      });
    }
  };
  await ledgerEntries("supplier_transactions", "supplier_payment");
  await ledgerEntries("credit_transactions", "customer_receipt");

  // Manual (bill-less) returns: cash refund out of the drawer.
  // (Mixfix A1, Dec 17) Plus bill returns whose refund was paid
  // on a different shift day / counter / branch than the sale:
  // that cash left THIS drawer on the return date, while the
  // sale-day bucket excludes it via returned_refund_elsewhere
  // (same cross definition — each rupee subtracted once, from
  // the paying drawer). Same-day same-counter bill refunds stay
  // netted in the sale bucket, exactly as before. Cash-only:
  // returns/net-sales already counted on the sale day.
  const mrRes = await client.query(
    `SELECT r.created_by, r.branch_id, u.full_name AS cashier_name, COALESCE(r.till_counter_no, u.till_counter_no) AS till_counter_no,
            (r.till_counter_no IS NOT NULL) AS till_counter_stamped,
            lower(ro.name) AS created_by_role,
            r.total_paisa, r.refund_paisa, r.created_at,
            (r.sale_id IS NOT NULL) AS cash_only,
            ${shiftDateSql("r.created_at", shift)}::text AS business_date
       FROM retail_sale_returns r
       LEFT JOIN users u ON u.id = r.created_by
       LEFT JOIN roles ro ON ro.id = u.role_id
       LEFT JOIN retail_sales s ON s.id = r.sale_id
      WHERE ${shiftDateSql("r.created_at", shift)} >= $1::date
        AND ${shiftDateSql("r.created_at", shift)} <= $2::date
        AND (r.sale_id IS NULL
             OR (r.refund_paisa > 0
                 AND (${shiftDateSql("r.created_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
                      OR COALESCE(r.till_counter_no, u.till_counter_no) IS DISTINCT FROM s.counter_no
                      OR r.branch_id IS DISTINCT FROM s.branch_id)))`,
    [from, to],
  );
  const manualReturns: DrawerAttributionData["manualReturns"] = [];
  for (const r of mrRes.rows) {
    const businessDate = String(r.business_date).slice(0, 10);
    const entry: DrawerMoneyEntry = {
      kind: "manual_return_refund",
      amount_paisa: num(r.refund_paisa),
      created_by: (r.created_by as string | null) ?? null,
      created_by_role: (r.created_by_role as string | null) ?? null,
      till_counter_no: r.till_counter_no === null || r.till_counter_no === undefined ? null : num(r.till_counter_no),
      till_counter_stamped: r.till_counter_stamped === true,
      branch_id: (r.branch_id as string | null) ?? null,
      business_date: businessDate,
      created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
    };
    const counterNo = attributeDrawerEntry(entry, sessions, actorSaleCounters);
    // Which branch was the actor working? Session first, then sales.
    const actorBranches = new Set<string>();
    for (const s of sessions) {
      if (s.opened_by === entry.created_by && s.business_date === businessDate && s.branch_id) {
        actorBranches.add(s.branch_id);
      }
    }
    if (actorBranches.size === 0) {
      for (const s of actorSaleCounters) {
        if (s.cashier_user_id === entry.created_by && s.business_date === businessDate && s.branch_id) {
          actorBranches.add(s.branch_id);
        }
      }
    }
    if (entry.branch_id && branchId !== null && entry.branch_id !== branchId) {
      continue; // stamped another branch's refund — never this drawer
    }
    if (
      !entry.branch_id &&
      branchId !== null &&
      actorBranches.size > 0 &&
      !actorBranches.has(branchId)
    ) {
      continue; // another branch's refund — not this branch's drawer
    }
    if (!entry.branch_id && actorBranches.size === 1) {
      entry.branch_id = [...actorBranches][0];
    }
    // No stamp and no actor branch: consolidated view only —
    // never every single-branch drawer (mix audit Dec 17).
    if (!entry.branch_id && branchId !== null && actorBranches.size === 0) {
      continue;
    }
    const inBranch =
      branchId === null || actorBranches.size === 0 || actorBranches.has(branchId);
    entries.push(entry);
    manualReturns.push({
      cashier_user_id: r.created_by as string,
      cashier_name: (r.cashier_name as string | null) ?? null,
      total_paisa: num(r.total_paisa),
      refund_paisa: num(r.refund_paisa),
      counter_no: inBranch ? counterNo : null,
      branch_id: entry.branch_id ?? branchId,
      business_date: businessDate,
      created_at: entry.created_at ?? null,
      created_by_role: entry.created_by_role ?? null,
      till_counter_no: entry.till_counter_no ?? null,
      till_counter_stamped: entry.till_counter_stamped === true,
      cash_only: r.cash_only === true,
    });
  }

  // (248, mix3 A) Cross-day/counter/branch VOID refunds: the
  // cash left THIS drawer on the void date; the sale-day bucket
  // keeps it via void_refund_elsewhere_paisa (same cross
  // definition — each rupee counted once, from the paying
  // drawer). Cash-only rows, like cross bill-return refunds:
  // the void itself already counted on the sale day. A same-day
  // same-counter void nets to zero in its one drawer and never
  // appears here.
  const voidRes = await client.query(
    `SELECT COALESCE(s.voided_by, s.cashier_user_id) AS created_by,
            s.void_branch_id AS branch_id,
            u.full_name AS cashier_name,
            s.void_till_counter_no AS till_counter_no,
            lower(ro.name) AS created_by_role,
            s.total_paisa, s.void_cash_refund_paisa AS refund_paisa,
            s.voided_at AS created_at,
            ${shiftDateSql("s.voided_at", shift)}::text AS business_date
       FROM retail_sales s
       LEFT JOIN users u ON u.id = s.voided_by
       LEFT JOIN roles ro ON ro.id = u.role_id
      WHERE s.status = 'void' AND s.voided_at IS NOT NULL
        AND s.void_cash_refund_paisa > 0
        AND ${shiftDateSql("s.voided_at", shift)} >= $1::date
        AND ${shiftDateSql("s.voided_at", shift)} <= $2::date
        AND (${shiftDateSql("s.voided_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
             OR s.void_till_counter_no IS DISTINCT FROM s.counter_no
             OR s.void_branch_id IS DISTINCT FROM s.branch_id)`,
    [from, to],
  );
  for (const r of voidRes.rows) {
    const businessDate = String(r.business_date).slice(0, 10);
    const entryBranchId = (r.branch_id as string | null) ?? null;
    if (branchId !== null && entryBranchId !== branchId) {
      continue; // another branch's paying drawer — never this one
    }
    const entry: DrawerMoneyEntry = {
      kind: "manual_return_refund",
      amount_paisa: num(r.refund_paisa),
      created_by: (r.created_by as string | null) ?? null,
      created_by_role: (r.created_by_role as string | null) ?? null,
      till_counter_no:
        r.till_counter_no === null || r.till_counter_no === undefined
          ? null
          : num(r.till_counter_no),
      till_counter_stamped: true,
      branch_id: entryBranchId,
      business_date: businessDate,
      created_at: r.created_at
        ? new Date(r.created_at as string).toISOString()
        : null,
    };
    entries.push(entry);
    manualReturns.push({
      cashier_user_id: (r.created_by as string | null) ?? "",
      cashier_name: (r.cashier_name as string | null) ?? null,
      total_paisa: num(r.total_paisa),
      refund_paisa: num(r.refund_paisa),
      counter_no: attributeDrawerEntry(entry, sessions, actorSaleCounters),
      branch_id: entryBranchId,
      business_date: businessDate,
      created_at: entry.created_at ?? null,
      created_by_role: entry.created_by_role ?? null,
      till_counter_no: entry.till_counter_no ?? null,
      till_counter_stamped: entry.till_counter_stamped === true,
      cash_only: true,
    });
  }

  // (Owner Dec 30, 2026 — session-cycle usool) Session-window
  // filter: with a window bound, only entries stamped inside
  // the window belong to that session (see the opts note).
  // (Dec 31, 2026) The end bound works the same way from above
  // for the just-closed session's result view.
  const windowStart = opts?.windowStart ?? null;
  const windowEnd = opts?.windowEnd ?? null;
  const inWindow = (at: string | null | undefined): boolean => {
    if (windowStart === null && windowEnd === null) return true;
    if (at === null || at === undefined) return false;
    if (windowStart !== null && at < windowStart) return false;
    if (windowEnd !== null && at >= windowEnd) return false;
    return true;
  };
  const winEntries =
    windowStart === null && windowEnd === null
      ? entries
      : entries.filter((e) => inWindow(e.created_at));
  const winManualReturns =
    windowStart === null && windowEnd === null
      ? manualReturns
      : manualReturns.filter((mr) => inWindow(mr.created_at));

  // Attribution signals are branch-scoped: a session/sale at
  // another branch must not charge this branch's same-numbered
  // counter. (Manual-return branch detection above used the
  // unscoped signals to drop other branches' refunds.)
  const scopedSessions =
    branchId === null
      ? sessions
      : sessions.filter((s) => s.branch_id === branchId || s.branch_id === null);
  const scopedSaleCounters =
    branchId === null
      ? actorSaleCounters
      : actorSaleCounters.filter(
          (s) => s.branch_id === branchId || s.branch_id === null,
        );
  for (const mr of winManualReturns) {
    mr.counter_no = attributeDrawerEntry(
      {
        kind: "manual_return_refund",
        amount_paisa: mr.refund_paisa,
        created_by: mr.cashier_user_id,
        created_by_role: mr.created_by_role ?? null,
        till_counter_no: mr.till_counter_no ?? null,
        till_counter_stamped: mr.till_counter_stamped === true,
        business_date: mr.business_date,
      },
      scopedSessions,
      scopedSaleCounters,
    );
  }
  return {
    attribution: summarizeDrawerAttribution(
      winEntries,
      scopedSessions,
      scopedSaleCounters,
    ),
    entries: winEntries,
    sessions,
    actorSaleCounters,
    manualReturns: winManualReturns,
  };
}
