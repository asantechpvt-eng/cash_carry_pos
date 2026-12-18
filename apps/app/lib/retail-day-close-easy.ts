// Easy day-close figures (owner Dec 3 ~18:40: "day close ko thora
// or easy bnao ... day close wala itna smj ni lg raha"; owner
// Dec 9 ~12:19: "Day close proper mange nhi hai" + session
// open/close with opening float).
//
// The day-close screen's top summary reads top→bottom with NO
// mental arithmetic: today's sale, how it was paid, returns,
// money received, expenses — and ONE final line, "Cash you should
// have": the cash that must be in the drawer.
//
//   Cash you should have =
//       opening float            (session opened with this)
//     + cash sale                (already net of cash refunds — the
//                                 day-close cash bucket)
//     + cash money received      (customer khata payments taken in
//                                 CASH today — a bank receipt never
//                                 enters the drawer, 213)
//     + till receiving           (cash in at the counter without a
//                                 bill/khata — owner cash in, misc
//                                 receiving, 223)
//     − cash expenses            (paid_from cash only — a bank-paid
//                                 expense never left the drawer)
//     − cash supplier payments   (paid in cash today, 213)
//     − safe drops               (cash moved to the safe)
//     − bank deposits            (drawer cash already taken to the
//                                 bank today; the deposit recorded
//                                 AS PART of this close is the
//                                 disposition of the counted cash
//                                 and is not subtracted here)
//
// Before 213 every line was method-blind: bank receipts counted as
// drawer cash, bank expenses were subtracted from the drawer, and
// supplier cash payments were not subtracted at all, so the drawer
// never tied on a day money moved through the bank.
//
// Every part is also shown as its own line above the final line,
// so the cashier only reads — never calculates.

export interface EasyCashInputs {
  /** Opening float recorded for the day (0 when none). */
  floatPaisa: number;
  /** Cash sale for the day, net of cash refunds (the day-close
   * cash bucket). */
  cashSalePaisa: number;
  /** Customer payments received today IN CASH (khata payments). */
  moneyReceivedPaisa: number;
  /** (223) Till receiving today: cash in without a bill/khata
   * (owner cash in, misc receiving) — raises expected cash. */
  receivingPaisa?: number;
  /** (223) Head Office paid out today: cash paid to the Head Office
   * account — lowers expected cash, Dr Owner's Equity. Drawer
   * view: cash left the drawer. The Head Office ledger shows the
   * same money as Received (balance up) — two views, one entry. */
  ownerCashOutPaisa?: number;
  /** Expenses recorded today paid from the drawer (cash). */
  expensesPaisa: number;
  /** Supplier payments made today in cash. */
  supplierPaymentsPaisa?: number;
  /** Safe drops recorded today. */
  safeDropsPaisa: number;
  /** Drawer cash already deposited to the bank today (excluding
   *  the deposit recorded as part of this close). */
  bankDepositsPaisa?: number;
}

/** The cash that must be in the drawer right now. */
export function cashYouShouldHavePaisa(inputs: EasyCashInputs): number {
  return (
    inputs.floatPaisa +
    inputs.cashSalePaisa +
    inputs.moneyReceivedPaisa +
    (inputs.receivingPaisa ?? 0) -
    (inputs.ownerCashOutPaisa ?? 0) -
    inputs.expensesPaisa -
    (inputs.supplierPaymentsPaisa ?? 0) -
    inputs.safeDropsPaisa -
    (inputs.bankDepositsPaisa ?? 0)
  );
}

export type CashDifferenceKind = "match" | "short" | "extra";

export interface CashDifference {
  kind: CashDifferenceKind;
  /** Absolute difference in paisa (0 on a match). */
  diffPaisa: number;
}

/** Counted cash vs "Cash you should have", in plain words:
 * match / short (less cash than there should be) / extra. */
export function cashDifference(
  countedPaisa: number,
  shouldHavePaisa: number,
): CashDifference {
  const diff = countedPaisa - shouldHavePaisa;
  if (diff === 0) return { kind: "match", diffPaisa: 0 };
  if (diff < 0) return { kind: "short", diffPaisa: -diff };
  return { kind: "extra", diffPaisa: diff };
}

/** Session state for one counter/day (213): the cash-count row is
 *  the session — no row = not opened, float-only row = session ON,
 *  counted row = closed.
 *  (Mix audit Dec 17) Tomorrow's carried-float row pre-inserted
 *  by Shift Close is NOT an open session: nobody opened it, no
 *  opener is recorded, and Counter History already reads it OFF.
 *  The sale gate read it open, so punching ran with no session
 *  and the Open Session button dead-ended on "already ON". One
 *  definition everywhere: carried row = not_open until opened. */
export const CARRIED_FLOAT_NOTE = "Opening float carried from Shift Close";

export type CashSessionState = "not_open" | "open" | "closed";

export function cashSessionState(
  row:
    | {
        counted_cash_paisa: number | null;
        opened_at?: string | null;
        note?: string | null;
      }
    | null
    | undefined,
): CashSessionState {
  if (!row) return "not_open";
  if (row.counted_cash_paisa !== null) return "closed";
  if (!row.opened_at && row.note === CARRIED_FLOAT_NOTE) return "not_open";
  return "open";
}

/** Close disposition: counted cash splits into the bank deposit
 *  and the cash kept in the drawer as tomorrow's opening float.
 *  The deposit can never exceed the counted cash. */
export function closeDisposition(
  countedPaisa: number,
  depositPaisa: number,
): { deposit_paisa: number; next_float_paisa: number } | { error: string } {
  if (!Number.isInteger(depositPaisa) || depositPaisa < 0) {
    return { error: "Bank deposit must be a whole amount of Rs 0 or more." };
  }
  if (depositPaisa > countedPaisa) {
    return {
      error: "Bank deposit cannot be more than the counted cash in the drawer.",
    };
  }
  return {
    deposit_paisa: depositPaisa,
    next_float_paisa: countedPaisa - depositPaisa,
  };
}

/** (Audit fix Dec 15) Counter sale session gate: a counter bill
 *  may only be made while that counter's session is OPEN. Plain
 *  English refusal for not_open / closed; null = sale may go
 *  ahead. The sale store enforces this server-side for the
 *  current shift's bills (back-dated entry and idempotent
 *  replays of an already-landed bill are not new punching). */
export function counterSessionSaleRefusal(
  state: CashSessionState,
  counterNo: number,
): string | null {
  if (state === "open") return null;
  if (state === "closed") {
    return `${counterNo === 99 ? "Owner" : `Counter ${counterNo}`} session is closed for today. Re-open the session first, then make the bill.`;
  }
  return `${counterNo === 99 ? "Owner" : `Counter ${counterNo}`} session is not open. Open the session with the opening float first, then make the bill.`;
}

/** Does this bill move drawer cash? A cash bill, or a split
 *  bill with a cash leg above zero. Card / bank / credit /
 *  wallet bills never touch the drawer. */
export function saleCarriesCashLeg(args: {
  paymentMethod: string;
  splitLegs?: readonly { method: string; amountPaisa: number }[] | null;
}): boolean {
  if (args.paymentMethod === "cash") return true;
  return (args.splitLegs ?? []).some(
    (leg) => leg.method === "cash" && leg.amountPaisa > 0,
  );
}

/** (Audit fix B, Dec 18) Back-dated cash bill after Shift
 *  Close. Drawer hisaab buckets a sale by shiftDate(created_at)
 *  — the day the cash physically entered the drawer — so a
 *  back-dated cash bill saved today lands in TODAY's drawer.
 *  When today's session for that till is already counted, that
 *  rewrites the closed day's expected cash. Chosen guard, same
 *  as the cash-expense closed-bucket guard: BLOCK with a plain
 *  English reason and re-open first — never re-bucket the cash
 *  to the sale date, which would split it from the drawer the
 *  cash is actually in. Non-cash back-dated bills move no
 *  drawer cash and keep their existing rules. */
export function backdatedCashSaleRefusal(args: {
  saleDate: string;
  shiftDate: string;
  paymentMethod: string;
  splitLegs?: readonly { method: string; amountPaisa: number }[] | null;
  /** Today's session for this till/branch is counted/closed. */
  todaySessionClosed: boolean;
  counterNo: number;
}): string | null {
  if (args.saleDate >= args.shiftDate) return null;
  if (!args.todaySessionClosed) return null;
  if (!saleCarriesCashLeg(args)) return null;
  const who = args.counterNo === 99 ? "Owner" : `Counter ${args.counterNo}`;
  return `This back-dated cash bill cannot be saved: the ${who} session for today (${args.shiftDate}) is already closed, and this cash would change that closed drawer. Re-open the session from Shift Close first, then save the bill.`;
}
