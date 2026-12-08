// Tests for lib/retail-whatsapp.ts (T9 advanced).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  billPaymentLines,
  buildBillMessage,
  buildDailySummaryMessage,
  buildKhataReminderMessage,
  buildSupplierReminderMessage,
  khataAgePhrase,
  waLink,
  waNumber,
} from "./retail-whatsapp.ts";

test("waNumber: local 03xx becomes 923xx, 00 prefix stripped, junk removed", () => {
  assert.equal(waNumber("0300-1234567"), "923001234567");
  assert.equal(waNumber("0092 300 1234567"), "923001234567");
  assert.equal(waNumber("+92 300 1234567"), "923001234567");
  assert.equal(waNumber(""), "");
});

test("waLink: null without a usable number, encoded text otherwise", () => {
  assert.equal(waLink(null, "hi"), null);
  assert.equal(waLink("", "hi"), null);
  assert.equal(waLink("123", "hi"), null);
  const link = waLink("03001234567", "Hello, Rs 100 is still unpaid");
  assert.ok(link?.startsWith("https://wa.me/923001234567?text="));
  assert.ok(link?.includes(encodeURIComponent("Rs 100 is still unpaid")));
});

test("khataAgePhrase: oldest bucket with money wins, none when all current", () => {
  assert.equal(khataAgePhrase({ over90: 500 }), "this balance is more than 2 months old");
  assert.equal(khataAgePhrase({ over60: 500 }), "this balance is more than 2 months old");
  assert.equal(khataAgePhrase({ days61to90: 500 }), "this balance is almost 2 months old");
  assert.equal(khataAgePhrase({ days31to60: 500 }), "this balance is more than 1 month old");
  assert.equal(khataAgePhrase({}), null);
  assert.equal(khataAgePhrase({ over90: 0, days31to60: 0 }), null);
});

test("khata reminder: name, shop, exact amount, age phrase when given", () => {
  const msg = buildKhataReminderMessage({
    shopName: "Al Kareem Cash & Carry",
    customerName: "Bilal Super Store",
    outstandingPaisa: 1254000,
    agePhrase: "this balance is more than 1 month old",
  });
  assert.ok(msg.includes("Bilal Super Store"));
  assert.ok(msg.includes("Al Kareem Cash & Carry"));
  assert.ok(msg.includes("Rs 12,540"));
  assert.ok(msg.includes("more than 1 month old"));
  const bare = buildKhataReminderMessage({
    shopName: "Shop",
    customerName: "Ali",
    outstandingPaisa: 50000,
  });
  assert.ok(!bare.includes("month"));
  assert.ok(bare.includes("Rs 500"));
});

test("khata reminder: due date appended when given (Dec 8 Udhaar Reminders)", () => {
  const withDue = buildKhataReminderMessage({
    shopName: "Shop",
    customerName: "Ali",
    outstandingPaisa: 50000,
    dueDate: "2026-12-10",
  });
  assert.ok(withDue.includes("due date 2026-12-10"));
  assert.ok(withDue.includes("Rs 500"));
  const withoutDue = buildKhataReminderMessage({
    shopName: "Shop",
    customerName: "Ali",
    outstandingPaisa: 50000,
  });
  assert.ok(!withoutDue.includes("due date"));
});

test("supplier reminder: amount, GRN ref and due date when given", () => {
  const msg = buildSupplierReminderMessage({
    shopName: "Al Kareem",
    supplierName: "Ali Traders",
    amountPaisa: 14418800,
    dueDate: "2026-12-05",
    grnNo: "GRN-1",
  });
  assert.ok(msg.includes("Ali Traders"));
  assert.ok(msg.includes("Rs 144,188"));
  assert.ok(msg.includes("GRN-1"));
  assert.ok(msg.includes("2026-12-05"));
});

test("daily summary: every figure present, profit labelled estimate", () => {
  const msg = buildDailySummaryMessage({
    shopName: "Al Kareem Cash & Carry",
    figures: {
      date: "2026-12-01",
      salesPaisa: 72500,
      profitPaisa: 18000,
      cashPaisa: 60000,
      bills: 3,
      lowStockCount: 4,
      expiringCount: 2,
      khataOutstandingPaisa: 1254000,
    },
  });
  assert.ok(msg.includes("2026-12-01"));
  assert.ok(msg.includes("Rs 725"));
  assert.ok(msg.includes("3 bills"));
  assert.ok(msg.includes("Profit (est.): Rs 180"));
  assert.ok(msg.includes("Cash sale: Rs 600"));
  assert.ok(msg.includes("Rs 12,540"));
  assert.ok(msg.includes("Low stock items: 4"));
  assert.ok(msg.includes("Expiring soon items: 2"));
});

test("bill message: shop, bill, date, customer, lines, totals, payment rows", () => {
  const msg = buildBillMessage({
    shopName: "Alkareem Cash and Carry",
    billRef: "B-1234",
    dateLabel: "8 Dec 2026, 5:19 PM",
    customerName: "Bilal Super Store",
    lines: [
      { name: "Basmati Rice 5kg", qty: 2, lineTotalPaisa: 100000 },
      { name: "Sugar 1kg", qty: 1.5, lineTotalPaisa: 21750 },
    ],
    totalPaisa: 121750,
    paymentLines: [
      { label: "Cash Paid", amountPaisa: 122000 },
      { label: "Balance", amountPaisa: 250 },
    ],
  });
  assert.ok(msg.includes("Alkareem Cash and Carry - Bill B-1234"));
  assert.ok(msg.includes("Date: 8 Dec 2026, 5:19 PM"));
  assert.ok(msg.includes("Customer: Bilal Super Store"));
  assert.ok(msg.includes("- Basmati Rice 5kg x 2 = Rs 1,000"));
  assert.ok(msg.includes("- Sugar 1kg x 1.5 = Rs 217.50"));
  assert.ok(msg.includes("NET TOTAL: Rs 1,217.50"));
  assert.ok(msg.includes("Cash Paid: Rs 1,220"));
  assert.ok(msg.includes("Balance: Rs 2.50"));
  assert.ok(msg.includes("Thank you for shopping with us."));
  // Simple English only — ASCII throughout, no Roman Urdu.
  assert.ok(/^[\x00-\x7F]*$/.test(msg));
});

test("bill message: more than 8 lines truncated with a count, walk-in customer", () => {
  const lines = Array.from({ length: 10 }, (_, i) => ({
    name: `Item ${i + 1}`,
    qty: 1,
    lineTotalPaisa: 10000,
  }));
  const msg = buildBillMessage({
    shopName: "Shop",
    billRef: "B-9",
    dateLabel: "8 Dec 2026",
    customerName: null,
    lines,
    totalPaisa: 100000,
    paymentLines: [{ label: "Paid by Card", amountPaisa: 100000 }],
  });
  assert.ok(msg.includes("Customer: Walking Customer"));
  assert.ok(msg.includes("- Item 8 x 1 = Rs 100"));
  assert.ok(!msg.includes("Item 9"));
  assert.ok(msg.includes("+ 2 more items"));
  assert.ok(msg.includes("NET TOTAL: Rs 1,000"));
  assert.ok(msg.includes("Paid by Card: Rs 1,000"));
});

test("bill payment lines: cash, credit, split legs, balance", () => {
  assert.deepEqual(
    billPaymentLines({
      paymentMethod: "cash",
      totalPaisa: 100000,
      cashPaidPaisa: 100000,
      balancePaisa: 0,
    }),
    [{ label: "Cash Paid", amountPaisa: 100000 }],
  );
  assert.deepEqual(
    billPaymentLines({
      paymentMethod: "credit",
      totalPaisa: 50000,
      cashPaidPaisa: 0,
      balancePaisa: 0,
    }),
    [{ label: "Added to credit", amountPaisa: 50000 }],
  );
  assert.deepEqual(
    billPaymentLines({
      paymentMethod: "split",
      splitLegs: [
        { method: "cash", amountPaisa: 60000 },
        { method: "card", amountPaisa: 40000 },
      ],
      totalPaisa: 100000,
      cashPaidPaisa: 60000,
      balancePaisa: 0,
    }),
    [
      { label: "Cash Paid", amountPaisa: 60000 },
      { label: "Card Paid", amountPaisa: 40000 },
    ],
  );
  assert.deepEqual(
    billPaymentLines({
      paymentMethod: "card",
      totalPaisa: 75000,
      cashPaidPaisa: 0,
      balancePaisa: 0,
    }),
    [{ label: "Paid by Card", amountPaisa: 75000 }],
  );
});
