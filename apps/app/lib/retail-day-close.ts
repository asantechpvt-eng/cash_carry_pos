// Retail day close (Retail POS C2) — the pure aggregation core.
//
// No DB, no server imports: the day-close API route fetches the day's
// retail_sales rows (037) and hands them here, so the figures the
// owner sees are computed by exactly this code — and
// lib/retail-day-close.test.ts covers this file directly with
// node --test.
//
// Definitions (the ONLY definitions; they mirror how 037 stores a
// sale, so every figure reconciles exactly with the rows):
//   * A COMPLETED sale contributes: bills +1, gross += subtotal_paisa
//     (the pre-discount sum), discount += discount_paisa, total +=
//     total_paisa. By the 037 CHECK constraint,
//     total_paisa = subtotal_paisa − discount_paisa on every row, so
//     gross − discount = total holds on every bucket, always.
//   * The completed total also lands in exactly ONE payment bucket,
//     by the row's payment_method: cash / card / credit / split /
//     jazzcash / easypaisa / bank_transfer / cash_on_delivery.
//     payment_method is CHECK-constrained (037, widened by 139 and
//     145); 'credit' does not exist yet — it is counted here if it
//     ever appears, and is 0 until then. JazzCash / EasyPaisa /
//     Bank Transfer / Cash on Delivery each have their OWN bucket
//     (145) — they are never folded into 'card', and Cash on
//     Delivery is NOT part of expected cash (the money is not in
//     hand at the counter).
//   * SPLIT treatment (Dec 3, owner: "reports m b" — split must
//     read clearly in reports too): a split sale stores its
//     per-tender legs (retail_sales.split_legs, 175), so each leg
//     lands in ITS OWN method bucket (Cash portion under Cash,
//     Card under Card, Credit under Credit…) and the cash leg
//     counts in expected cash like any cash taking. split_paisa
//     stays as a MEMO of the split bills' settled total (it is
//     NOT added on top — the legs already counted). A legacy
//     split row without legs (pre-175) keeps the old memo-only
//     treatment: its total sits in split_paisa undivided.
//   * A VOID sale contributes NOTHING to bills/gross/discount/total
//     or any payment bucket. It is counted only in voids_count and
//     voids_paisa (its stored total_paisa), so the day's void
//     activity stays visible without polluting the money.
//   * A PARTIAL cash sale (145) stores method 'cash' with
//     amount_received_paisa below the total — only the received part
//     is cash in hand; the remainder is debt on the credit ledger,
//     not money in the drawer. So the cash bucket (and expected
//     cash) counts min(amount_received_paisa, total_paisa) for a
//     cash sale: the received part for a partial sale, the total for
//     a full sale (change handed back never stays in the drawer).
//     Rows written before 145 carry no received amount and read as
//     the full total, as before. (DoE money train A) The remainder
//     itself counts in the CREDIT bucket (net of any line returns:
//     net bill minus net cash in hand) — before this it was counted
//     nowhere in day-close, so a day of partial sales understated
//     credit by exactly the remainders.
//   * expected_cash_paisa = the consolidated cash_paisa — pure
//     'cash' sales plus the cash legs of split sales (Dec 3).
//     There is no opening-float concept on a retail counter
//     (037 has no counter session), so expected cash is exactly
//     the day's cash takings.

export interface DayCloseSaleRow {
  /** (D2) The branch the sale belongs to — null when the row
   *  carries none (legacy / unscoped rows). The per-branch view
   *  groups on this; rows without it fall in the null branch. */
  branch_id?: string | null;
  branch_name?: string | null;
  counter_no: number;
  cashier_user_id: string;
  cashier_name: string | null;
  status: string;
  payment_method: string;
  /** (Dec 23, owner: credit order My Today Cash sale mein ja
   *  raha) The stored checkout status. An UNPAID bill is a
   *  credit order whatever tender name the row carries — some
   *  offline/imported rows kept method 'cash' with status
   *  'unpaid', and counting by method alone put the whole
   *  credit bill in Cash sale / Shift Close drawer. Optional:
   *  rows built without it read by method, as before. */
  payment_status?: string | null;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  /** What the customer actually handed over (retail_sales.
   *  amount_received_paisa, 145). For a partial cash sale this is
   *  below total_paisa; for exact-charge methods it equals the
   *  total; for credit it is 0. Optional: rows built without it
   *  (older callers, unit tests) read as the full total. */
  amount_received_paisa?: number;
  /** (173, Candela C5) What line returns took back from this sale
   *  (retail_sales.returned_* — denormalized by the return
   *  transaction). Optional: rows built without them (older
   *  callers, unit tests) read as no return. */
  returned_paisa?: number;
  returned_refund_paisa?: number;
  /** (Mixfix A1, Dec 17) The part of returned_refund_paisa that
   *  was handed back on a DIFFERENT shift day / counter / branch
   *  than this sale (retail_sale_returns rows). That cash left
   *  the PAYING drawer, so this sale-day bucket must not subtract
   *  it again — the paying day/counter subtracts it as a
   *  cash-only return row. Absent = 0, figures exactly as
   *  before (same-day same-counter refunds unchanged). */
  returned_refund_elsewhere_paisa?: number;
  /** (248, mix3 A) Cash handed back when this sale was VOIDED
   *  (retail_sales.void_cash_refund_paisa, stamped at void time):
   *  the cash that was in the drawer from this sale, less any
   *  refund earlier line returns already paid. */
  void_cash_refund_paisa?: number;
  /** (248, mix3 A) The part of void_cash_refund_paisa paid back
   *  from a DIFFERENT shift day / counter / branch than the sale.
   *  That cash WAS in this sale-day drawer (and was counted at
   *  this day's close), so this bucket keeps it in cash_paisa;
   *  the paying drawer subtracts it as a cash-only row. Same-day
   *  same-counter void = 0 here and the void nets to zero in the
   *  one drawer, exactly as before. Absent = 0. */
  void_refund_elsewhere_paisa?: number;
  returned_credit_paisa?: number;
  returned_gross_paisa?: number;
  returned_discount_paisa?: number;
  /** (189, Candela completion T6) What the returns THIS bill
   *  carried offset against its money (retail_sales.
   *  return_offset_paisa — netted against the payable plus
   *  any cash handed back; the khata-reversed part is not in
   *  it). The method buckets settle only total − offset.
   *  Optional: rows built without it read as a plain sale. */
  return_offset_paisa?: number;
  /** (Dec 3, split clarity) The sale's per-tender split legs
   *  (retail_sales.split_legs, parsed) — a split sale's legs
   *  attribute to their own method buckets. Optional: rows
   *  built without it (older callers, unit tests, legacy
   *  pre-175 splits) read as no legs — memo only. */
  split_legs?: { method: string; amountPaisa: number }[] | null;
}

/** (192) One manual (bill-less) return of the day — a
 *  retail_sale_returns row with sale_id NULL. It has a cashier
 *  (created_by) but no sale, so no branch/counter attribution
 *  exists for it. */
export interface DayCloseManualReturnRow {
  cashier_user_id: string;
  cashier_name: string | null;
  /** (Dec 15 audit group 2) Counter/branch the refund is
   *  attributed to (actor's session/sale counter). When set, the
   *  return also lands on that counter + branch bucket so the
   *  counter drawer and branch total tie; absent = consolidated
   *  + cashier only (owner/unattributed), as before. */
  counter_no?: number | null;
  branch_id?: string | null;
  branch_name?: string | null;
  /** Shift date the refund was paid (grouping by day). */
  business_date?: string;
  /** The return's total (what came back). */
  total_paisa: number;
  /** The cash handed back at the counter (the khata-reversed part
   *  never touched the drawer, so only this leaves expected
   *  cash). */
  refund_paisa: number;
  /** (Mixfix A1) A bill return refund paid by THIS drawer for a
   *  sale of another day/counter: only the cash leaves — the
   *  returns/net-sales figures already counted on the sale day,
   *  so they must not count again here. */
  cash_only?: boolean;
}

/** The money/count bucket every level of the report shares. */
export interface DayCloseBucket {
  bills: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  split_paisa: number;
  jazzcash_paisa: number;
  easypaisa_paisa: number;
  bank_transfer_paisa: number;
  cash_on_delivery_paisa: number;
  voids_count: number;
  voids_paisa: number;
  /** (173, Candela C5) Line returns on completed sales: how many
   *  sales had lines returned, and how much came back. The money
   *  itself is NETTED out of gross / discount / total / the method
   *  buckets below (see addSale) — these two fields exist so the
   *  report still shows the returns plainly, like the voids line. */
  returns_count: number;
  returns_paisa: number;
  /** (Dec 31, owner order — supersedes the Dec 15 audit label)
   *  The labelled sales identity every surface shows:
   *  Gross Sales − Discount = Net Sales, exact. Gross Sales =
   *  completed bills' PRE-DISCOUNT subtotal, net of returned
   *  lines (Σ subtotal_paisa − returned_gross_paisa) — the same
   *  figure as gross_paisa above, the one Per-Cashier Summary
   *  calls "Sales before discount" and Product Profit calls
   *  "Sales Before Discount". Net Sales = after discount and
   *  after returns (bill returns netted inside Gross/Discount;
   *  manual bill-less returns drop Net directly — see the
   *  manualReturns block). The Dec 15 definition (Gross Sales =
   *  Σ total_paisa, the post-discount payable) made "Gross
   *  Sales" read Rs 385 on a day whose bills were Rs 445 with
   *  Rs 60 discount — the owner ordered the pre-discount
   *  meaning on Dec 31, 2026. returns_paisa stays a plainly
   *  shown memo figure; it is already inside the Gross/Discount
   *  netting for bill returns. */
  gross_sales_paisa: number;
  net_sales_paisa: number;
}

export interface DayCloseCashier extends DayCloseBucket {
  user_id: string;
  name: string | null;
}

export interface DayCloseCounter extends DayCloseBucket {
  /** (D2) The branch this counter belongs to — a counter number
   *  is only unique WITHIN a branch (Branch A counter 1 and
   *  Branch B counter 1 are different tills), so the counter
   *  identity is (branch_id, counter_no). Null for rows that
   *  carry no branch. */
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  cashiers: DayCloseCashier[];
}

/**
 * (D2) One branch's day: its own bucket plus its counters. The
 * three views of the same day are branches[] (per-branch),
 * counters[] (per-counter, branch-qualified), and consolidated —
 * every level is a plain sum of the level below it, so the sums
 * tie exactly: Σ counters = Σ branches = consolidated.
 */
export interface DayCloseBranch extends DayCloseBucket {
  branch_id: string | null;
  branch_name: string | null;
  counters: DayCloseCounter[];
}

export interface DayCloseConsolidated extends DayCloseBucket {
  expected_cash_paisa: number;
}

export interface DayCloseSummary {
  /** Per-counter, branch-qualified — (branch_id, counter_no). */
  counters: DayCloseCounter[];
  /** (D2) Per-branch, each with its own counters. */
  branches: DayCloseBranch[];
  /** Every cashier of the day across all counters — the
   *  Theft-Radar-style per-cashier view. */
  cashiers: DayCloseCashier[];
  consolidated: DayCloseConsolidated;
}

export function emptyBucket(): DayCloseBucket {
  return {
    bills: 0,
    gross_paisa: 0,
    discount_paisa: 0,
    total_paisa: 0,
    cash_paisa: 0,
    card_paisa: 0,
    credit_paisa: 0,
    split_paisa: 0,
    jazzcash_paisa: 0,
    easypaisa_paisa: 0,
    bank_transfer_paisa: 0,
    cash_on_delivery_paisa: 0,
    voids_count: 0,
    voids_paisa: 0,
    returns_count: 0,
    returns_paisa: 0,
    gross_sales_paisa: 0,
    net_sales_paisa: 0,
  };
}

/** Cash actually in the drawer from one cash sale: what the
 *  customer handed over, capped at the bill total — change handed
 *  back is not cash in hand. A partial sale's received amount is
 *  below the total, so only that part counts; a full sale hands
 *  over >= the total, so the total counts. */
function cashInHand(row: DayCloseSaleRow): number {
  const received = row.amount_received_paisa;
  // (189) A mixed bill's cash is capped at its NET payable —
  // the carried returns already covered the rest of the total
  // (and a net-negative bill took no cash in at all; its cash
  // refund nets on the original bill's day, the C5 rule).
  const payable = Math.max(
    row.total_paisa - (row.return_offset_paisa ?? 0),
    0,
  );
  if (received === undefined) return payable;
  return Math.max(0, Math.min(received, payable));
}

/**
 * (248, mix3 A) Cash that leaves the drawer when a sale is
 * voided: only cash that actually entered the drawer from this
 * sale — a cash sale's cash in hand (partial = received part), a
 * split sale's cash leg — less refunds earlier line returns
 * already handed back. Card / JazzCash / EasyPaisa / bank / COD
 * settlements reverse on their own rail, never as drawer cash;
 * a credit sale booked debt, not cash. Pure; stamped onto the
 * sale row at void time so the figure is frozen forever.
 */
export function voidCashRefundPaisa(row: {
  payment_method: string;
  payment_status?: string | null;
  total_paisa: number;
  amount_received_paisa?: number;
  return_offset_paisa?: number;
  returned_refund_paisa?: number;
  split_legs?: { method: string; amountPaisa: number }[] | null;
}): number {
  let cashIn = 0;
  if (row.payment_status === "unpaid" || row.payment_method === "udhaar") {
    cashIn = 0;
  } else if (row.payment_method === "cash") {
    cashIn = cashInHand(row as DayCloseSaleRow);
  } else if (row.payment_method === "split") {
    cashIn = (row.split_legs ?? [])
      .filter((leg) => leg.method === "cash")
      .reduce((sum, leg) => sum + leg.amountPaisa, 0);
  }
  return Math.max(cashIn - (row.returned_refund_paisa ?? 0), 0);
}

function addSale(bucket: DayCloseBucket, row: DayCloseSaleRow): void {
  if (row.status === "void") {
    bucket.voids_count += 1;
    bucket.voids_paisa += row.total_paisa;
    // (248, mix3 A) A void refund paid from another day/counter/
    // branch: the cash entered THIS drawer on the sale day and
    // was counted here, so cash_paisa keeps it; the paying
    // drawer subtracts the same amount cash-only. Without this
    // the sale day read short and the void day read over by the
    // same rupees — hisaab farq on both days.
    bucket.cash_paisa += row.void_refund_elsewhere_paisa ?? 0;
    return;
  }
  if (row.status !== "completed") return;
  // (173, Candela C5) A completed sale with line returns counts
  // NET of the return: gross and discount lose the returned lines'
  // shares, the total loses the whole returned amount, and the
  // returns are counted on their own line so the report still
  // shows them plainly (like the voids line). The method buckets
  // follow the money: the cash refund is cash OUT of the drawer
  // (every method — a card sale's refund is handed back in cash,
  // the card settlement stands, so the card bucket keeps the full
  // settlement and the cash bucket carries the outflow); a credit
  // sale's bucket loses only the credit reversal, because the cash
  // refund part was never in it. Exact-charge / split buckets
  // keep the settlement — the refund is the offsetting cash
  // outflow, never a second deduction from the same bucket.
  const returned = row.returned_paisa ?? 0;
  const returnedRefund = row.returned_refund_paisa ?? 0;
  const returnedCredit = row.returned_credit_paisa ?? 0;
  bucket.bills += 1;
  bucket.gross_paisa +=
    row.subtotal_paisa - (row.returned_gross_paisa ?? 0);
  bucket.discount_paisa +=
    row.discount_paisa - (row.returned_discount_paisa ?? 0);
  bucket.total_paisa += row.total_paisa - returned;
  // (Dec 31, owner order) Gross Sales = the PRE-DISCOUNT subtotal
  // net of returned lines — the identical increment gross_paisa
  // takes, so the labelled Gross Sales and "Sales before
  // discount" can never drift apart, and Gross Sales − Discount
  // = Net Sales holds exactly (see the field doc).
  bucket.gross_sales_paisa +=
    row.subtotal_paisa - (row.returned_gross_paisa ?? 0);
  bucket.net_sales_paisa += row.total_paisa - returned;
  if (returned > 0) {
    bucket.returns_count += 1;
    bucket.returns_paisa += returned;
  }
  // The cash refund is cash OUT of the drawer whatever method the
  // sale was paid by — a card sale's refund is handed back in cash,
  // so the cash bucket carries the outflow for every method.
  // (Mixfix A1) Only the part actually handed back from THIS
  // day/counter/branch leaves this bucket; a cross-day/cross-
  // counter refund leaves the paying drawer instead.
  const refundHere = Math.max(
    returnedRefund - (row.returned_refund_elsewhere_paisa ?? 0),
    0,
  );
  if (refundHere > 0) {
    bucket.cash_paisa -= refundHere;
  }
  // (189) A mixed bill settled only its NET payable by the
  // chosen method — the carried returns covered the rest (the
  // khata-reversed part never touched this bill's money, so it
  // is not in the offset). Every method bucket below therefore
  // counts total − offset; a plain sale's offset is 0 and the
  // figures are exactly as before.
  const returnOffset = row.return_offset_paisa ?? 0;
  const settled = row.total_paisa - returnOffset;
  // (Dec 23) UNPAID = credit order, hamesha customer khatay
  // mein — method naam 'cash'/'udhaar' jo bhi ho, Cash sale
  // mein kabhi nahi. PARTIAL cash rehta hai (received cash,
  // baaki credit remainder neeche).
  const effectiveMethod =
    row.payment_status === "unpaid" || row.payment_method === "udhaar"
      ? "credit"
      : row.payment_method;
  switch (effectiveMethod) {
    case "cash":
      bucket.cash_paisa += cashInHand(row);
      // (DoE money train A) A partial cash sale's credit remainder
      // counts in the credit bucket: the net bill (after returns)
      // minus the net cash in hand (after cash refunds). A full
      // cash sale has no remainder, so this is 0 for it — and a
      // partial sale's buckets now tie to its net total
      // (cash + credit = total), where before the remainder was
      // counted nowhere.
      bucket.credit_paisa += Math.max(
        0,
        settled - returned - (cashInHand(row) - returnedRefund),
      );
      break;
    case "card":
      bucket.card_paisa += settled;
      break;
    case "credit":
      bucket.credit_paisa += settled - returnedCredit;
      break;
    case "split": {
      // (Dec 3, split clarity) split_paisa is the memo of split
      // bills' settled total; the legs themselves attribute to
      // their own method buckets so reports read per-tender.
      bucket.split_paisa += settled;
      for (const leg of row.split_legs ?? []) {
        switch (leg.method) {
          case "cash":
            bucket.cash_paisa += leg.amountPaisa;
            break;
          case "card":
            bucket.card_paisa += leg.amountPaisa;
            break;
          case "credit":
            // Like a pure credit sale: the credit reversal
            // (returns against the khata) comes off the leg.
            bucket.credit_paisa += leg.amountPaisa - returnedCredit;
            break;
          case "jazzcash":
            bucket.jazzcash_paisa += leg.amountPaisa;
            break;
          case "easypaisa":
            bucket.easypaisa_paisa += leg.amountPaisa;
            break;
          case "bank_transfer":
            bucket.bank_transfer_paisa += leg.amountPaisa;
            break;
          case "cash_on_delivery":
            bucket.cash_on_delivery_paisa += leg.amountPaisa;
            break;
          default:
            break;
        }
      }
      break;
    }
    case "jazzcash":
      bucket.jazzcash_paisa += settled;
      break;
    case "easypaisa":
      bucket.easypaisa_paisa += settled;
      break;
    case "bank_transfer":
      bucket.bank_transfer_paisa += settled;
      break;
    case "cash_on_delivery":
      bucket.cash_on_delivery_paisa += settled;
      break;
    default:
      // Unreachable under the 037/139/145 CHECK constraint. The money still
      // counts in total_paisa above; it just has no bucket of its own.
      break;
  }
}

function addBucket(into: DayCloseBucket, from: DayCloseBucket): void {
  into.bills += from.bills;
  into.gross_paisa += from.gross_paisa;
  into.discount_paisa += from.discount_paisa;
  into.total_paisa += from.total_paisa;
  into.cash_paisa += from.cash_paisa;
  into.card_paisa += from.card_paisa;
  into.credit_paisa += from.credit_paisa;
  into.split_paisa += from.split_paisa;
  into.jazzcash_paisa += from.jazzcash_paisa;
  into.easypaisa_paisa += from.easypaisa_paisa;
  into.bank_transfer_paisa += from.bank_transfer_paisa;
  into.cash_on_delivery_paisa += from.cash_on_delivery_paisa;
  into.voids_count += from.voids_count;
  into.voids_paisa += from.voids_paisa;
  into.returns_count += from.returns_count;
  into.returns_paisa += from.returns_paisa;
  into.gross_sales_paisa += from.gross_sales_paisa;
  into.net_sales_paisa += from.net_sales_paisa;
}

function byNameThenId(
  a: { name: string | null; user_id: string },
  b: { name: string | null; user_id: string },
): number {
  const an = (a.name ?? "").toLowerCase();
  const bn = (b.name ?? "").toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0;
}

/**
 * Aggregate one day's retail_sales rows into the day-close report:
 * per branch (with its counters), per counter (branch-qualified,
 * with its cashiers), per cashier across counters, and the
 * consolidated totals. Pure — the same rows always produce the
 * same report, and every level is a plain sum of the level below
 * it: Σ counters = Σ branches = consolidated, by construction
 * (each sale is added once to exactly one counter, one branch,
 * one cashier row and the consolidated bucket).
 *
 * (192) `manualReturns` — the day's bill-less returns. They carry
 * no branch/counter (there is no sale to attribute them to), so
 * they land ONLY on the consolidated bucket and on their
 * cashier's bucket: returns_count/returns_paisa show them plainly
 * and the cash refund leaves cash_paisa (hence expected cash),
 * exactly like a bill-referenced return's refund. With manual
 * returns present, Σ counters = consolidated no longer holds for
 * those three fields — deliberately: inventing a counter for a
 * bill-less return would be worse. Absent/empty = byte-identical
 * to before.
 */
export function summarizeDayClose(
  rows: readonly DayCloseSaleRow[],
  manualReturns: readonly DayCloseManualReturnRow[] = [],
): DayCloseSummary {
  const branchMap = new Map<
    string,
    {
      branch_id: string | null;
      branch_name: string | null;
      bucket: DayCloseBucket;
      counters: Map<
        number,
        { bucket: DayCloseBucket; cashiers: Map<string, DayCloseCashier> }
      >;
    }
  >();
  const counterMap = new Map<
    string,
    { bucket: DayCloseBucket; cashiers: Map<string, DayCloseCashier> }
  >();
  const cashierMap = new Map<string, DayCloseCashier>();
  const consolidatedBucket = emptyBucket();

  const cashierFor = (
    map: Map<string, DayCloseCashier>,
    row: DayCloseSaleRow,
  ): DayCloseCashier => {
    let cashier = map.get(row.cashier_user_id);
    if (!cashier) {
      cashier = {
        ...emptyBucket(),
        user_id: row.cashier_user_id,
        name: row.cashier_name,
      };
      map.set(row.cashier_user_id, cashier);
    } else if (cashier.name === null && row.cashier_name !== null) {
      cashier.name = row.cashier_name;
    }
    return cashier;
  };

  for (const row of rows) {
    const branchId = row.branch_id ?? null;
    const branchName = row.branch_name ?? null;
    // A counter number is only unique within its branch.
    const counterKey = `${branchId ?? ""}::${row.counter_no}`;
    // The branch map is keyed by the branch id alone ("" = null
    // branch); the counter map by (branch, counter_no).
    const branchKey = branchId ?? "";
    let branch = branchMap.get(branchKey);
    if (!branch) {
      branch = {
        branch_id: branchId,
        branch_name: branchName,
        bucket: emptyBucket(),
        counters: new Map(),
      };
      branchMap.set(branchKey, branch);
    } else if (branch.branch_name === null && branchName !== null) {
      branch.branch_name = branchName;
    }
    let counter = counterMap.get(counterKey);
    if (!counter) {
      counter = { bucket: emptyBucket(), cashiers: new Map() };
      counterMap.set(counterKey, counter);
    }
    let branchCounter = branch.counters.get(row.counter_no);
    if (!branchCounter) {
      branchCounter = counter;
      branch.counters.set(row.counter_no, branchCounter);
    }
    addSale(branch.bucket, row);
    addSale(counter.bucket, row);
    addSale(cashierFor(counter.cashiers, row), row);
    addSale(cashierFor(cashierMap, row), row);
    addSale(consolidatedBucket, row);
  }

  // (192) Manual (bill-less) returns: consolidated + cashier
  // buckets only (no branch/counter exists for them — see the
  // function doc). The returns line shows them plainly; the cash
  // refund is cash OUT of the drawer, so it leaves cash_paisa
  // (and therefore expected cash) like any return refund.
  for (const mr of manualReturns) {
    let cashier = cashierMap.get(mr.cashier_user_id);
    if (!cashier) {
      cashier = {
        ...emptyBucket(),
        user_id: mr.cashier_user_id,
        name: mr.cashier_name,
      };
      cashierMap.set(mr.cashier_user_id, cashier);
    } else if (cashier.name === null && mr.cashier_name !== null) {
      cashier.name = mr.cashier_name;
    }
    const buckets: DayCloseBucket[] = [cashier, consolidatedBucket];
    // Attributed manual return: also its counter + branch, so
    // Σ counters + unattributed = branch = consolidated ties.
    if (mr.counter_no !== null && mr.counter_no !== undefined) {
      const branchId = mr.branch_id ?? null;
      const counterKey = `${branchId ?? ""}::${mr.counter_no}`;
      let counter = counterMap.get(counterKey);
      if (!counter) {
        counter = { bucket: emptyBucket(), cashiers: new Map() };
        counterMap.set(counterKey, counter);
      }
      let branch = branchMap.get(branchId ?? "");
      if (!branch) {
        branch = {
          branch_id: branchId,
          branch_name: mr.branch_name ?? null,
          bucket: emptyBucket(),
          counters: new Map(),
        };
        branchMap.set(branchId ?? "", branch);
      }
      if (!branch.counters.has(mr.counter_no)) {
        branch.counters.set(mr.counter_no, counter);
      }
      buckets.push(counter.bucket, branch.bucket);
      // The counter's own cashier row too — else the counter
      // bucket and the sum of its cashiers disagree by exactly
      // this refund (mix3 B audit).
      let counterCashier = counter.cashiers.get(mr.cashier_user_id);
      if (!counterCashier) {
        counterCashier = {
          ...emptyBucket(),
          user_id: mr.cashier_user_id,
          name: mr.cashier_name,
        };
        counter.cashiers.set(mr.cashier_user_id, counterCashier);
      }
      buckets.push(counterCashier);
    }
    for (const bucket of buckets) {
      if (!mr.cash_only) {
        bucket.returns_count += 1;
        bucket.returns_paisa += mr.total_paisa;
        // Manual return: Gross Sales unchanged (the sale was
        // never in this day's Gross), Net Sales drops by the
        // returned amount — the returns line explains the gap
        // between Gross − Discount and Net on such a day.
        bucket.net_sales_paisa -= mr.total_paisa;
      }
      bucket.cash_paisa -= mr.refund_paisa;
    }
  }

  const byBranchNameThenCounter = (
    a: { branch_name: string | null; counter_no: number },
    b: { branch_name: string | null; counter_no: number },
  ): number => {
    const an = (a.branch_name ?? "").toLowerCase();
    const bn = (b.branch_name ?? "").toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return a.counter_no - b.counter_no;
  };

  const counters: DayCloseCounter[] = [...counterMap.entries()]
    .map(([key, c]) => {
      const sep = key.indexOf("::");
      const branchId = key.slice(0, sep) === "" ? null : key.slice(0, sep);
      const counter_no = Number(key.slice(sep + 2));
      const branch = branchMap.get(branchId ?? "");
      return {
        ...c.bucket,
        branch_id: branchId,
        branch_name: branch?.branch_name ?? null,
        counter_no,
        cashiers: [...c.cashiers.values()].sort(byNameThenId),
      };
    })
    .sort(byBranchNameThenCounter);

  const branches: DayCloseBranch[] = [...branchMap.values()]
    .sort((a, b) => {
      const an = (a.branch_name ?? "").toLowerCase();
      const bn = (b.branch_name ?? "").toLowerCase();
      if (an !== bn) return an < bn ? -1 : 1;
      const ai = a.branch_id ?? "";
      const bi = b.branch_id ?? "";
      return ai < bi ? -1 : ai > bi ? 1 : 0;
    })
    .map((b) => ({
      ...b.bucket,
      branch_id: b.branch_id,
      branch_name: b.branch_name,
      counters: [...b.counters.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([counter_no, c]) => ({
          ...c.bucket,
          branch_id: b.branch_id,
          branch_name: b.branch_name,
          counter_no,
          cashiers: [...c.cashiers.values()].sort(byNameThenId),
        })),
    }));

  return {
    counters,
    branches,
    cashiers: [...cashierMap.values()].sort(byNameThenId),
    consolidated: {
      ...consolidatedBucket,
      expected_cash_paisa: consolidatedBucket.cash_paisa,
    },
  };
}

/**
 * A bucket's discount as a percentage of its gross, to 1 decimal
 * place — the figure the Theft Radar compares against the tenant's
 * discount_percent limit. Null when there is no gross to measure
 * against (a cashier with only voids has no discount rate).
 */
export function discountPercent(bucket: DayCloseBucket): number | null {
  if (bucket.gross_paisa <= 0) return null;
  return Math.round((bucket.discount_paisa / bucket.gross_paisa) * 1000) / 10;
}
