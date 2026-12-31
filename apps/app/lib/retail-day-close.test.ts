// Unit tests for the retail day-close aggregation core
// (lib/retail-day-close.ts, Retail POS C2): per-cashier / per-counter
// totals, void exclusion, the split bucket, credit counting and
// expected cash. Run: node --test lib/retail-day-close.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  discountPercent,
  summarizeDayClose,
  type DayCloseSaleRow,
} from "./retail-day-close.ts";

const ALI = "11111111-1111-4111-8111-111111111111";
const BINA = "22222222-2222-4222-8222-222222222222";

function row(partial: Partial<DayCloseSaleRow>): DayCloseSaleRow {
  return {
    counter_no: 1,
    cashier_user_id: ALI,
    cashier_name: "Ali Raza",
    status: "completed",
    payment_method: "cash",
    subtotal_paisa: 10000,
    discount_paisa: 0,
    total_paisa: 10000,
    ...partial,
  };
}

test("empty day: no counters, no cashiers, all-zero consolidated", () => {
  const s = summarizeDayClose([]);
  assert.deepEqual(s.counters, []);
  assert.deepEqual(s.branches, []);
  assert.deepEqual(s.cashiers, []);
  assert.equal(s.consolidated.bills, 0);
  assert.equal(s.consolidated.gross_paisa, 0);
  assert.equal(s.consolidated.total_paisa, 0);
  assert.equal(s.consolidated.expected_cash_paisa, 0);
});

test("one cash sale: bills/gross/total/cash all carry it, expected cash equals cash", () => {
  const s = summarizeDayClose([row({})]);
  const c = s.consolidated;
  assert.equal(c.bills, 1);
  assert.equal(c.gross_paisa, 10000);
  assert.equal(c.discount_paisa, 0);
  assert.equal(c.total_paisa, 10000);
  assert.equal(c.cash_paisa, 10000);
  assert.equal(c.card_paisa, 0);
  assert.equal(c.credit_paisa, 0);
  assert.equal(c.split_paisa, 0);
  assert.equal(c.expected_cash_paisa, 10000);
  assert.equal(s.counters.length, 1);
  assert.equal(s.counters[0].counter_no, 1);
  assert.equal(s.counters[0].cashiers[0].user_id, ALI);
  assert.equal(s.counters[0].cashiers[0].name, "Ali Raza");
});

test("discount: gross is the pre-discount subtotal and gross − discount = total", () => {
  const s = summarizeDayClose([
    row({ subtotal_paisa: 25000, discount_paisa: 2000, total_paisa: 23000 }),
    row({ subtotal_paisa: 5000, discount_paisa: 5000, total_paisa: 0 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.gross_paisa, 30000);
  assert.equal(c.discount_paisa, 7000);
  assert.equal(c.total_paisa, 23000);
  assert.equal(c.gross_paisa - c.discount_paisa, c.total_paisa);
});

test("Gross Sales label = before-discount kul sale (owner Dec 31 live case: bills 445, discount 60, net 385)", () => {
  // The exact live figures of Dec 31, 2026: bill 1 Rs 350 with
  // Rs 50 discount, bill 2 Rs 95 (0.25 × Rs 380) with Rs 10
  // discount. Today Summary / Day Close / Store Sales showed
  // "Gross Sales 385" (the post-discount payable) while
  // Per-Cashier "Sales before discount" showed the true 445.
  const s = summarizeDayClose([
    row({ subtotal_paisa: 35000, discount_paisa: 5000, total_paisa: 30000 }),
    row({ subtotal_paisa: 9500, discount_paisa: 1000, total_paisa: 8500 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.gross_sales_paisa, 44500);
  assert.equal(c.gross_sales_paisa, c.gross_paisa);
  assert.equal(c.discount_paisa, 6000);
  assert.equal(c.net_sales_paisa, 38500);
  assert.equal(c.total_paisa, 38500);
  assert.equal(c.gross_sales_paisa - c.discount_paisa, c.net_sales_paisa);
  // Every level carries the same labelled figure.
  assert.equal(s.counters[0].gross_sales_paisa, 44500);
  assert.equal(s.cashiers[0].gross_sales_paisa, 44500);
});

test("void exclusion: a voided sale leaves every money total, counted only in void stats", () => {
  const s = summarizeDayClose([
    row({}),
    row({
      status: "void",
      payment_method: "card",
      subtotal_paisa: 40000,
      discount_paisa: 5000,
      total_paisa: 35000,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.bills, 1);
  assert.equal(c.gross_paisa, 10000);
  assert.equal(c.discount_paisa, 0);
  assert.equal(c.total_paisa, 10000);
  assert.equal(c.card_paisa, 0);
  assert.equal(c.voids_count, 1);
  assert.equal(c.voids_paisa, 35000);
  // The cashier who made the void carries the void figures too.
  assert.equal(s.cashiers[0].voids_count, 1);
  assert.equal(s.cashiers[0].voids_paisa, 35000);
});

test("a cashier with ONLY a void still appears, with zero sales figures", () => {
  const s = summarizeDayClose([
    row({ status: "void", total_paisa: 12000, subtotal_paisa: 12000 }),
  ]);
  assert.equal(s.cashiers.length, 1);
  assert.equal(s.cashiers[0].bills, 0);
  assert.equal(s.cashiers[0].voids_count, 1);
  assert.equal(s.consolidated.bills, 0);
  assert.equal(s.consolidated.expected_cash_paisa, 0);
});

test("split: a legacy split row without legs sits in the memo bucket only", () => {
  const s = summarizeDayClose([
    row({ payment_method: "cash", total_paisa: 10000, subtotal_paisa: 10000 }),
    row({ payment_method: "split", total_paisa: 30000, subtotal_paisa: 30000 }),
    row({ payment_method: "card", total_paisa: 7000, subtotal_paisa: 7000 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 10000);
  assert.equal(c.split_paisa, 30000);
  assert.equal(c.card_paisa, 7000);
  assert.equal(c.total_paisa, 47000);
  assert.equal(c.expected_cash_paisa, 10000);
  assert.equal(
    c.cash_paisa + c.card_paisa + c.credit_paisa + c.split_paisa,
    c.total_paisa,
  );
});

test("split (Dec 3): legs attribute to their own buckets; split_paisa is the memo", () => {
  const s = summarizeDayClose([
    row({ payment_method: "cash", total_paisa: 10000, subtotal_paisa: 10000 }),
    row({
      payment_method: "split",
      total_paisa: 30000,
      subtotal_paisa: 30000,
      split_legs: [
        { method: "cash", amountPaisa: 18000 },
        { method: "card", amountPaisa: 12000 },
      ],
    }),
    row({ payment_method: "card", total_paisa: 7000, subtotal_paisa: 7000 }),
  ]);
  const c = s.consolidated;
  // Cash portion under Cash, Card portion under Card.
  assert.equal(c.cash_paisa, 10000 + 18000);
  assert.equal(c.card_paisa, 7000 + 12000);
  // split_paisa = the split bills' settled total (memo, not added).
  assert.equal(c.split_paisa, 30000);
  assert.equal(c.total_paisa, 47000);
  // The split cash leg IS expected cash.
  assert.equal(c.expected_cash_paisa, 28000);
  // Method buckets (without the memo) tie to the total.
  assert.equal(
    c.cash_paisa + c.card_paisa + c.credit_paisa,
    c.total_paisa,
  );
});

test("split (Dec 3): a Credit leg lands in the credit bucket, net of its reversal", () => {
  const s = summarizeDayClose([
    row({
      payment_method: "split",
      total_paisa: 20000,
      subtotal_paisa: 20000,
      split_legs: [
        { method: "cash", amountPaisa: 15000 },
        { method: "credit", amountPaisa: 5000 },
      ],
      returned_paisa: 1000,
      returned_credit_paisa: 1000,
      returned_refund_paisa: 0,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 15000);
  assert.equal(c.credit_paisa, 4000);
  assert.equal(c.split_paisa, 20000);
  assert.equal(c.total_paisa, 19000);
});

test("partial cash sale: only the received part counts as cash and expected cash", () => {
  const s = summarizeDayClose([
    row({ payment_method: "cash", total_paisa: 10000, subtotal_paisa: 10000, amount_received_paisa: 10000 }),
    // Partial: Rs 150 bill, Rs 100 received, Rs 50 on credit.
    row({ payment_method: "cash", total_paisa: 15000, subtotal_paisa: 15000, amount_received_paisa: 10000 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.bills, 2);
  assert.equal(c.total_paisa, 25000);
  // The old code put the full 15000 in cash (25000); only the
  // 10000 actually received is cash in hand.
  assert.equal(c.cash_paisa, 20000);
  assert.equal(c.expected_cash_paisa, 20000);
  // (DoE money train A) The 5000 remainder is debt on the credit
  // ledger — and it counts in the day-close credit bucket, where
  // before it was counted nowhere.
  assert.equal(c.credit_paisa, 5000);
  // The buckets tie to the total: cash + credit = total.
  assert.equal(c.cash_paisa + c.credit_paisa, c.total_paisa);
});

test("partial cash sale with a line return: the credit bucket carries the NET remainder", () => {
  const s = summarizeDayClose([
    row({
      payment_method: "cash",
      subtotal_paisa: 15000,
      total_paisa: 15000,
      amount_received_paisa: 10000,
      returned_paisa: 3000,
      returned_refund_paisa: 3000,
      returned_credit_paisa: 0,
      returned_gross_paisa: 3000,
      returned_discount_paisa: 0,
    }),
  ]);
  const c = s.consolidated;
  // Net bill 12000; net cash in hand 7000; remainder 5000 still owed.
  assert.equal(c.total_paisa, 12000);
  assert.equal(c.cash_paisa, 7000);
  assert.equal(c.credit_paisa, 5000);
  assert.equal(c.cash_paisa + c.credit_paisa, c.total_paisa);
  assert.equal(c.returns_paisa, 3000);
});

test("partial cash sale whose return reverses the credit first: no remainder left", () => {
  const s = summarizeDayClose([
    row({
      payment_method: "cash",
      subtotal_paisa: 15000,
      total_paisa: 15000,
      amount_received_paisa: 10000,
      returned_paisa: 5000,
      returned_refund_paisa: 0,
      returned_credit_paisa: 5000,
      returned_gross_paisa: 5000,
      returned_discount_paisa: 0,
    }),
  ]);
  const c = s.consolidated;
  // Net bill 10000, cash in hand 10000 — the whole remainder was
  // reversed by the return, so nothing is owed.
  assert.equal(c.total_paisa, 10000);
  assert.equal(c.cash_paisa, 10000);
  assert.equal(c.credit_paisa, 0);
});

test("mixed bill (189): the method bucket settles only total − return offset", () => {
  const s = summarizeDayClose([
    // A cash mixed bill: sale Rs 450, carried returns offset
    // Rs 145 — the customer handed over Rs 305.
    row({
      payment_method: "cash",
      subtotal_paisa: 45000,
      total_paisa: 45000,
      amount_received_paisa: 30500,
      return_offset_paisa: 14500,
    }),
    // A card mixed bill: sale Rs 200, offset Rs 50.
    row({
      payment_method: "card",
      subtotal_paisa: 20000,
      total_paisa: 20000,
      return_offset_paisa: 5000,
    }),
    // A net-negative mixed bill (cash refund Rs 60): no cash in.
    row({
      payment_method: "cash",
      subtotal_paisa: 10000,
      total_paisa: 10000,
      amount_received_paisa: 0,
      return_offset_paisa: 16000,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 30500);
  assert.equal(c.card_paisa, 15000);
  assert.equal(c.credit_paisa, 0);
});

test("mixed partial bill (189): the credit remainder runs against the net payable", () => {
  const s = summarizeDayClose([
    // Sale Rs 450, returns offset Rs 145 → net payable Rs 305;
    // Rs 200 received → Rs 105 still owed.
    row({
      payment_method: "cash",
      subtotal_paisa: 45000,
      total_paisa: 45000,
      amount_received_paisa: 20000,
      return_offset_paisa: 14500,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 20000);
  assert.equal(c.credit_paisa, 10500);
});

test("cash sale with change: received above the total still counts only the total", () => {
  const s = summarizeDayClose([
    row({ payment_method: "cash", total_paisa: 2460, subtotal_paisa: 2460, amount_received_paisa: 3000 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 2460);
  assert.equal(c.expected_cash_paisa, 2460);
});

test("credit: counted in the credit bucket when a credit sale exists", () => {
  const s = summarizeDayClose([
    row({ payment_method: "credit", total_paisa: 9000, subtotal_paisa: 9000 }),
  ]);
  assert.equal(s.consolidated.credit_paisa, 9000);
  assert.equal(s.consolidated.expected_cash_paisa, 0);
});

test("new tenders (145): jazzcash, easypaisa, bank transfer and COD each have their own bucket", () => {
  const s = summarizeDayClose([
    row({ payment_method: "cash", total_paisa: 10000, subtotal_paisa: 10000 }),
    row({ payment_method: "jazzcash", total_paisa: 5000, subtotal_paisa: 5000 }),
    row({ payment_method: "easypaisa", total_paisa: 3000, subtotal_paisa: 3000 }),
    row({ payment_method: "bank_transfer", total_paisa: 20000, subtotal_paisa: 20000 }),
    row({ payment_method: "cash_on_delivery", total_paisa: 7000, subtotal_paisa: 7000 }),
  ]);
  const c = s.consolidated;
  assert.equal(c.cash_paisa, 10000);
  assert.equal(c.jazzcash_paisa, 5000);
  assert.equal(c.easypaisa_paisa, 3000);
  assert.equal(c.bank_transfer_paisa, 20000);
  assert.equal(c.cash_on_delivery_paisa, 7000);
  assert.equal(c.total_paisa, 45000);
  // COD is money not yet in hand — it is NOT expected cash.
  assert.equal(c.expected_cash_paisa, 10000);
  assert.equal(
    c.cash_paisa + c.card_paisa + c.credit_paisa + c.split_paisa +
      c.jazzcash_paisa + c.easypaisa_paisa + c.bank_transfer_paisa + c.cash_on_delivery_paisa,
    c.total_paisa,
  );
});

test("counters and cashiers: grouped per counter, consolidated across counters", () => {
  const s = summarizeDayClose([
    row({ counter_no: 2, total_paisa: 1000, subtotal_paisa: 1000 }),
    row({ counter_no: 1, total_paisa: 2000, subtotal_paisa: 2000 }),
    row({
      counter_no: 1,
      cashier_user_id: BINA,
      cashier_name: "Bina Shah",
      payment_method: "card",
      total_paisa: 3000,
      subtotal_paisa: 3000,
    }),
    // Ali again, on counter 2 as well.
    row({ counter_no: 2, total_paisa: 4000, subtotal_paisa: 4000 }),
  ]);
  // Counters sorted ascending.
  assert.deepEqual(
    s.counters.map((c) => c.counter_no),
    [1, 2],
  );
  assert.equal(s.counters[0].bills, 2);
  assert.equal(s.counters[0].total_paisa, 5000);
  assert.equal(s.counters[0].cashiers.length, 2);
  assert.equal(s.counters[1].bills, 2);
  assert.equal(s.counters[1].total_paisa, 5000);
  // Consolidated is the plain sum of the counters.
  assert.equal(s.consolidated.bills, 4);
  assert.equal(s.consolidated.total_paisa, 10000);
  // Ali worked both counters: one consolidated cashier row, both sales.
  const ali = s.cashiers.find((c) => c.user_id === ALI);
  assert.equal(ali?.bills, 3);
  assert.equal(ali?.total_paisa, 7000);
  const bina = s.cashiers.find((c) => c.user_id === BINA);
  assert.equal(bina?.card_paisa, 3000);
});

test("unknown statuses contribute nothing at all", () => {
  const s = summarizeDayClose([row({ status: "pending" })]);
  assert.equal(s.consolidated.bills, 0);
  assert.equal(s.consolidated.voids_count, 0);
  assert.equal(s.consolidated.total_paisa, 0);
});

test("discountPercent: discount over gross, 1dp; null without gross", () => {
  const s = summarizeDayClose([
    row({ subtotal_paisa: 30000, discount_paisa: 1000, total_paisa: 29000 }),
  ]);
  assert.equal(discountPercent(s.consolidated), 3.3);
  assert.equal(discountPercent(summarizeDayClose([]).consolidated), null);
  const voidOnly = summarizeDayClose([row({ status: "void" })]);
  assert.equal(discountPercent(voidOnly.consolidated), null);
});

// ---------------------------------------------------------------------------
// Phase B/D2 — three views of the same day: per-counter (branch-
// qualified), per-branch, chain-consolidated. The sums tie exactly.
// ---------------------------------------------------------------------------

const MAIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NORTH = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("three views tie: per-counter sums = per-branch sums = consolidated total", () => {
  const s = summarizeDayClose([
    row({ branch_id: MAIN, branch_name: "Main Branch", counter_no: 1, total_paisa: 10000, subtotal_paisa: 10000 }),
    row({ branch_id: MAIN, branch_name: "Main Branch", counter_no: 1, payment_method: "card", total_paisa: 7000, subtotal_paisa: 8000, discount_paisa: 1000 }),
    row({ branch_id: MAIN, branch_name: "Main Branch", counter_no: 2, total_paisa: 5000, subtotal_paisa: 5000 }),
    row({ branch_id: NORTH, branch_name: "North Branch", counter_no: 1, payment_method: "credit", total_paisa: 9000, subtotal_paisa: 9000 }),
    row({ branch_id: NORTH, branch_name: "North Branch", counter_no: 2, payment_method: "split", total_paisa: 3000, subtotal_paisa: 3000 }),
    // A void at North counter 2: counted only in void figures, at every level.
    row({ branch_id: NORTH, branch_name: "North Branch", counter_no: 2, status: "void", total_paisa: 4000, subtotal_paisa: 4000 }),
  ]);
  const sum = (buckets: readonly { bills: number; gross_paisa: number; discount_paisa: number; total_paisa: number; cash_paisa: number; card_paisa: number; credit_paisa: number; split_paisa: number; voids_count: number; voids_paisa: number }[]) =>
    buckets.reduce(
      (acc, b) => ({
        bills: acc.bills + b.bills,
        gross_paisa: acc.gross_paisa + b.gross_paisa,
        discount_paisa: acc.discount_paisa + b.discount_paisa,
        total_paisa: acc.total_paisa + b.total_paisa,
        cash_paisa: acc.cash_paisa + b.cash_paisa,
        card_paisa: acc.card_paisa + b.card_paisa,
        credit_paisa: acc.credit_paisa + b.credit_paisa,
        split_paisa: acc.split_paisa + b.split_paisa,
        voids_count: acc.voids_count + b.voids_count,
        voids_paisa: acc.voids_paisa + b.voids_paisa,
      }),
      { bills: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0, cash_paisa: 0, card_paisa: 0, credit_paisa: 0, split_paisa: 0, voids_count: 0, voids_paisa: 0 },
    );
  const c = s.consolidated;
  assert.equal(c.bills, 5);
  assert.equal(c.total_paisa, 34000);
  assert.equal(c.gross_paisa, 35000);
  assert.equal(c.discount_paisa, 1000);
  assert.equal(c.cash_paisa, 15000);
  assert.equal(c.card_paisa, 7000);
  assert.equal(c.credit_paisa, 9000);
  assert.equal(c.split_paisa, 3000);
  assert.equal(c.voids_count, 1);
  assert.equal(c.voids_paisa, 4000);
  // Per-counter sums and per-branch sums each tie to consolidated.
  assert.deepEqual(sum(s.counters), {
    bills: c.bills, gross_paisa: c.gross_paisa, discount_paisa: c.discount_paisa,
    total_paisa: c.total_paisa, cash_paisa: c.cash_paisa, card_paisa: c.card_paisa,
    credit_paisa: c.credit_paisa, split_paisa: c.split_paisa,
    voids_count: c.voids_count, voids_paisa: c.voids_paisa,
  });
  assert.deepEqual(sum(s.branches), {
    bills: c.bills, gross_paisa: c.gross_paisa, discount_paisa: c.discount_paisa,
    total_paisa: c.total_paisa, cash_paisa: c.cash_paisa, card_paisa: c.card_paisa,
    credit_paisa: c.credit_paisa, split_paisa: c.split_paisa,
    voids_count: c.voids_count, voids_paisa: c.voids_paisa,
  });
  // Each branch's counters sum to that branch.
  for (const branch of s.branches) {
    assert.deepEqual(sum(branch.counters), {
      bills: branch.bills, gross_paisa: branch.gross_paisa, discount_paisa: branch.discount_paisa,
      total_paisa: branch.total_paisa, cash_paisa: branch.cash_paisa, card_paisa: branch.card_paisa,
      credit_paisa: branch.credit_paisa, split_paisa: branch.split_paisa,
      voids_count: branch.voids_count, voids_paisa: branch.voids_paisa,
    });
  }
  // Branches sort by name; Main has two counters, North has two.
  assert.deepEqual(s.branches.map((b) => b.branch_name), ["Main Branch", "North Branch"]);
  assert.equal(s.branches[0].total_paisa, 22000);
  assert.equal(s.branches[1].total_paisa, 12000);
  assert.equal(s.branches[1].voids_count, 1);
  assert.deepEqual(s.branches[0].counters.map((x) => x.counter_no), [1, 2]);
});

test("counter 1 at two branches stays two counters — same number, different tills", () => {
  const s = summarizeDayClose([
    row({ branch_id: MAIN, branch_name: "Main Branch", counter_no: 1, total_paisa: 10000, subtotal_paisa: 10000 }),
    row({ branch_id: NORTH, branch_name: "North Branch", counter_no: 1, total_paisa: 20000, subtotal_paisa: 20000 }),
  ]);
  assert.equal(s.counters.length, 2);
  const main = s.counters.find((c) => c.branch_id === MAIN);
  const north = s.counters.find((c) => c.branch_id === NORTH);
  assert.equal(main?.counter_no, 1);
  assert.equal(main?.total_paisa, 10000);
  assert.equal(north?.counter_no, 1);
  assert.equal(north?.total_paisa, 20000);
  assert.equal(s.consolidated.total_paisa, 30000);
  assert.equal(s.branches.length, 2);
});

test("a branch with only voids still appears, with zero money figures", () => {
  const s = summarizeDayClose([
    row({ branch_id: MAIN, branch_name: "Main Branch", status: "void", total_paisa: 12000, subtotal_paisa: 12000 }),
    row({ branch_id: NORTH, branch_name: "North Branch", total_paisa: 5000, subtotal_paisa: 5000 }),
  ]);
  assert.equal(s.branches.length, 2);
  const main = s.branches.find((b) => b.branch_id === MAIN);
  assert.equal(main?.bills, 0);
  assert.equal(main?.total_paisa, 0);
  assert.equal(main?.voids_count, 1);
  assert.equal(main?.voids_paisa, 12000);
  assert.equal(main?.counters.length, 1);
  assert.equal(main?.counters[0].voids_count, 1);
  assert.equal(s.consolidated.bills, 1);
  assert.equal(s.consolidated.total_paisa, 5000);
});

test("rows without a branch fall in the null branch and still tie", () => {
  const s = summarizeDayClose([row({}), row({ counter_no: 2 })]);
  assert.equal(s.branches.length, 1);
  assert.equal(s.branches[0].branch_id, null);
  assert.equal(s.branches[0].branch_name, null);
  assert.equal(s.branches[0].bills, 2);
  assert.equal(s.consolidated.bills, 2);
  assert.deepEqual(s.counters.map((c) => c.counter_no), [1, 2]);
});

test("returns (C5): a cash sale counts NET of the return, and the return shows on its own line", () => {
  const s = summarizeDayClose([
    row({
      subtotal_paisa: 68000,
      discount_paisa: 2000,
      total_paisa: 66000,
      amount_received_paisa: 66000,
      returned_paisa: 36000,
      returned_refund_paisa: 36000,
      returned_credit_paisa: 0,
      returned_gross_paisa: 38000,
      returned_discount_paisa: 2000,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.bills, 1);
  assert.equal(c.gross_paisa, 68000 - 38000);
  assert.equal(c.discount_paisa, 2000 - 2000);
  assert.equal(c.total_paisa, 66000 - 36000);
  assert.equal(c.cash_paisa, 66000 - 36000);
  assert.equal(c.expected_cash_paisa, 30000);
  assert.equal(c.returns_count, 1);
  assert.equal(c.returns_paisa, 36000);
  assert.equal(c.voids_count, 0);
});

test("returns (C5): a credit sale's bucket loses only the credit reversal; the cash refund leaves the drawer", () => {
  const s = summarizeDayClose([
    row({
      payment_method: "credit",
      subtotal_paisa: 68000,
      discount_paisa: 0,
      total_paisa: 68000,
      amount_received_paisa: 0,
      returned_paisa: 20000,
      returned_refund_paisa: 2000,
      returned_credit_paisa: 18000,
      returned_gross_paisa: 20000,
      returned_discount_paisa: 0,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.total_paisa, 48000);
  assert.equal(c.credit_paisa, 68000 - 18000);
  // The Rs 20 cash refund is cash OUT: expected cash drops below zero
  // for this sale alone (the drawer paid out more than it took in).
  assert.equal(c.cash_paisa, -2000);
  assert.equal(c.expected_cash_paisa, -2000);
  assert.equal(c.returns_paisa, 20000);
});

test("returns (C5): a card sale's settlement stands; only the cash refund moves", () => {
  const s = summarizeDayClose([
    row({
      payment_method: "card",
      subtotal_paisa: 50000,
      discount_paisa: 0,
      total_paisa: 50000,
      amount_received_paisa: 50000,
      returned_paisa: 10000,
      returned_refund_paisa: 10000,
      returned_credit_paisa: 0,
      returned_gross_paisa: 10000,
      returned_discount_paisa: 0,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.total_paisa, 40000);
  assert.equal(c.card_paisa, 50000);
  assert.equal(c.cash_paisa, -10000);
  assert.equal(c.returns_paisa, 10000);
});

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) returns in day-close — owner order
// Dec 2, 2026.
// ----------------------------------------------------------------------------

test("manual returns: consolidated + cashier only, refund leaves expected cash", () => {
  const s = summarizeDayClose(
    [row({})], // Ali, cash Rs 100
    [
      {
        cashier_user_id: ALI,
        cashier_name: "Ali Raza",
        total_paisa: 30000,
        refund_paisa: 10000, // Rs 200 went to khata, Rs 100 cash back
      },
    ],
  );
  // Consolidated: the returns line shows it, expected cash drops
  // by the cash refund only.
  assert.equal(s.consolidated.returns_count, 1);
  assert.equal(s.consolidated.returns_paisa, 30000);
  assert.equal(s.consolidated.cash_paisa, 10000 - 10000);
  assert.equal(s.consolidated.expected_cash_paisa, 0);
  // Cashier bucket carries it too.
  const ali = s.cashiers.find((c) => c.user_id === ALI);
  assert.ok(ali);
  assert.equal(ali.returns_count, 1);
  assert.equal(ali.returns_paisa, 30000);
  assert.equal(ali.cash_paisa, 0);
  // Branch/counter buckets are untouched (no attribution exists).
  assert.equal(s.counters[0].returns_count, 0);
  assert.equal(s.counters[0].returns_paisa, 0);
  assert.equal(s.counters[0].cash_paisa, 10000);
  assert.equal(s.branches[0].returns_count, 0);
  // The sale's own figures are untouched.
  assert.equal(s.consolidated.bills, 1);
  assert.equal(s.consolidated.total_paisa, 10000);
});

test("manual returns: a cashier with no sales still gets a bucket", () => {
  const s = summarizeDayClose([], [
    {
      cashier_user_id: BINA,
      cashier_name: "Bina",
      total_paisa: 15000,
      refund_paisa: 15000,
    },
  ]);
  assert.equal(s.cashiers.length, 1);
  assert.equal(s.cashiers[0].user_id, BINA);
  assert.equal(s.cashiers[0].returns_paisa, 15000);
  assert.equal(s.consolidated.expected_cash_paisa, -15000);
  assert.deepEqual(s.counters, []);
});

test("manual returns: absent param is byte-identical to before", () => {
  const a = summarizeDayClose([row({})]);
  const b = summarizeDayClose([row({})], []);
  assert.deepEqual(a, b);
});

test("credit order (Dec 23): UNPAID bill khatay mein, Cash sale mein nahi — method naam cash ho tab bhi", () => {
  const s = summarizeDayClose([
    row({ subtotal_paisa: 200000, total_paisa: 200000, amount_received_paisa: 200000 }),
    row({
      payment_method: "cash",
      payment_status: "unpaid",
      subtotal_paisa: 150000,
      total_paisa: 150000,
      amount_received_paisa: 0,
    }),
    row({
      payment_method: "cash",
      payment_status: "partial",
      subtotal_paisa: 100000,
      total_paisa: 100000,
      amount_received_paisa: 40000,
    }),
  ]);
  const c = s.consolidated;
  assert.equal(c.net_sales_paisa, 450000);
  assert.equal(c.cash_paisa, 240000);
  assert.equal(c.credit_paisa, 210000);
  assert.equal(c.cash_paisa + c.credit_paisa, c.net_sales_paisa);
  assert.equal(c.expected_cash_paisa, 240000);
});
