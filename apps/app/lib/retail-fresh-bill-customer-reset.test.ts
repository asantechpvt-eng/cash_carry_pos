// Fresh bill = Walking Customer (Dec 3 ~03:50, owner bug on
// live: a completed CREDIT bill for ALI left ALI attached —
// Credit Limit Rs 20,000, Prev. Bal, payment mode Credit — on
// the fresh empty bill; "customer phr ab walking custoer
// bydeafult wala ana chahye tha lkn ali e lga hua clear hony k
// bd b"). Every fresh-bill path now detaches the customer
// through the one clearCustomer funnel (Walking Customer,
// Retail rate, per-bill ticks at their defaults — Allowed OFF,
// % Age ticked — tender Cash, status PAID), while the held
// bill keeps ITS customer and a resume restores it, and the
// tenant's default salesperson is still applied on every
// fresh bill. Print Balance stays per-session (default OFF,
// shipped Dec 3 rail-premium-width) — untouched here.
// Run: node --test lib/retail-fresh-bill-customer-reset.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const counterApp = read("../app/retail/counter/CounterApp.tsx");

const count = (needle: string) => counterApp.split(needle).length - 1;

test("the detach funnel resets customer, rate, ticks and tender", () => {
  assert.ok(
    counterApp.includes("const clearCustomer = () => {"),
    "the one detach funnel must exist",
  );
  const funnel = counterApp.slice(
    counterApp.indexOf("const clearCustomer = () => {"),
    counterApp.indexOf("clearCustomerRef.current = clearCustomer;"),
  );
  for (const line of [
    "setSelectedCustomer(null);",
    'setWalkInName("Walking Customer");',
    'setCustomerQuery("");',
    "deriveCreditAllowed(null);",
    "setCustomerDiscountAllowed(true);",
    'changeRateMode("retail");',
    'setCheckoutMethod("cash");',
    'setCheckoutStatus("paid");',
    "delete next.udhaar;",
  ]) {
    assert.ok(funnel.includes(line), `clearCustomer must run ${line}`);
  }
});

test("every fresh-bill path detaches the customer (sale, offline queue, Clear, hold)", () => {
  // afterSale (every completion path funnels here) + the
  // offline-queue reset + clearAfterHold call clearCustomer
  // directly; clearBill (stable useCallback) reaches it through
  // clearCustomerRef.
  assert.ok(
    count("clearCustomer();") >= 3,
    "afterSale, queueOfflineSale and clearAfterHold must detach the customer",
  );
  assert.ok(
    counterApp.includes("clearCustomerRef.current();"),
    "clearBill must detach the customer through the ref",
  );
  assert.ok(
    counterApp.includes("clearCustomerRef.current = clearCustomer;"),
    "the ref must be wired to the funnel",
  );
  // The old keep-attached behaviour is gone from every path.
  assert.ok(
    !counterApp.includes("rateForCustomer(selectedCustomer)"),
    "no fresh bill may follow the still-attached customer's rate",
  );
  assert.ok(
    !counterApp.includes("deriveCreditAllowed(selectedCustomer)"),
    "no fresh bill may re-derive Allowed from the still-attached customer",
  );
  assert.ok(
    !counterApp.includes("The customer is still attached"),
    "the Clear notice must not claim the customer stays attached",
  );
});

test("the held bill keeps its customer; resume restores it; default salesperson still applies", () => {
  assert.ok(
    counterApp.includes("customer: selectedCustomer,"),
    "the held bill must capture the attached customer",
  );
  assert.ok(
    counterApp.includes("setSelectedCustomer(bill.customer ?? null);"),
    "resuming a held bill must restore its customer",
  );
  // The tenant default salesperson is applied on every fresh
  // bill (clearBill via ref, afterSale / offline / hold direct).
  assert.ok(
    counterApp.includes("applyDefaultSalespersonRef.current();"),
    "clearBill must still apply the default salesperson",
  );
  assert.ok(
    count("applyDefaultSalesperson();") >= 3,
    "afterSale, queueOfflineSale and clearAfterHold must still apply the default salesperson",
  );
});
