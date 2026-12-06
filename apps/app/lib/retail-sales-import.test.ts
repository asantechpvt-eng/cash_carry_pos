// Load Sales CSV parser tests (190, Candela completion T7 —
// Candela O2): grouping, money, the drop-the-whole-bill rule,
// date/payment validation and the size caps.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSalesImportCsv } from "@/lib/retail-sales-import";

const TODAY = "2026-12-01";
const HEADER =
  "bill_ref,date,customer_name,customer_phone,payment_method,product_code,qty,rate_rs";

describe("parseSalesImportCsv (190, Candela O2)", () => {
  it("groups rows by bill_ref and totals from the CSV rates", () => {
    const csv = [
      HEADER,
      "B1,2026-11-05,Ali,0300-1,cash,SKU1,2,150.50",
      "B1,2026-11-05,Ali,0300-1,cash,SKU2,1.5,100",
      "B2,2026-11-06,,,credit,SKU1,1,200",
    ].join("\n");
    const parsed = parseSalesImportCsv(csv, TODAY);
    assert.ok("bills" in parsed);
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.bills.length, 2);
    const [b1, b2] = parsed.bills;
    assert.equal(b1.lines.length, 2);
    // 2 × 15050 + round(1.5 × 10000) = 30100 + 15000
    assert.equal(b1.totalPaisa, 45100);
    assert.equal(b1.paymentMethod, "cash");
    assert.equal(b1.customerName, "Ali");
    assert.equal(b2.paymentMethod, "credit");
    assert.equal(b2.customerName, null);
    assert.equal(b2.totalPaisa, 20000);
  });

  it("defaults a blank payment method to cash", () => {
    const csv = [HEADER, "B1,2026-11-05,,,,SKU1,1,10"].join("\n");
    const parsed = parseSalesImportCsv(csv, TODAY);
    assert.ok("bills" in parsed);
    assert.equal(parsed.bills[0].paymentMethod, "cash");
  });

  it("drops the whole bill when one row is bad, keeping the good bills", () => {
    const csv = [
      HEADER,
      "B1,2026-11-05,,,,SKU1,1,10",
      "B1,2026-11-05,,,,SKU2,0,10",
      "B2,2026-11-05,,,,SKU1,1,10",
    ].join("\n");
    const parsed = parseSalesImportCsv(csv, TODAY);
    assert.ok("bills" in parsed);
    assert.deepEqual(
      parsed.bills.map((b) => b.billRef),
      ["B2"],
    );
    assert.equal(parsed.errors.length, 1);
    assert.match(parsed.errors[0].message, /qty/);
  });

  it("refuses future dates, bad dates and split payments plainly", () => {
    const future = parseSalesImportCsv(
      [HEADER, "B1,2026-12-02,,,,SKU1,1,10"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in future);
    assert.equal(future.bills.length, 0);
    assert.match(future.errors[0].message, /future/);

    const badDate = parseSalesImportCsv(
      [HEADER, "B1,2026-02-30,,,,SKU1,1,10"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in badDate);
    assert.match(badDate.errors[0].message, /not a valid/);

    const split = parseSalesImportCsv(
      [HEADER, "B1,2026-11-05,,,split,SKU1,1,10"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in split);
    assert.match(split.errors[0].message, /split/);
  });

  it("a later row disagreeing on date or customer drops the bill", () => {
    const csv = [
      HEADER,
      "B1,2026-11-05,Ali,,cash,SKU1,1,10",
      "B1,2026-11-06,Ali,,cash,SKU2,1,10",
    ].join("\n");
    const parsed = parseSalesImportCsv(csv, TODAY);
    assert.ok("bills" in parsed);
    assert.equal(parsed.bills.length, 0);
    assert.match(parsed.errors[0].message, /does not match/);
  });

  it("refuses a CSV missing a column or empty", () => {
    assert.deepEqual(parseSalesImportCsv("", TODAY), {
      error: "The CSV is empty",
    });
    const missing = parseSalesImportCsv("bill_ref,date\nB1,2026-11-05", TODAY);
    assert.ok("error" in missing);
    assert.match(missing.error, /customer_name/);
  });

  it("rate must be 0 or more with at most 2 decimals; qty at most 3", () => {
    const badRate = parseSalesImportCsv(
      [HEADER, "B1,2026-11-05,,,,SKU1,1,10.505"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in badRate);
    assert.match(badRate.errors[0].message, /rate_rs/);
    const badQty = parseSalesImportCsv(
      [HEADER, "B1,2026-11-05,,,,SKU1,1.0001,10"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in badQty);
    assert.match(badQty.errors[0].message, /qty/);
    const zeroRate = parseSalesImportCsv(
      [HEADER, "B1,2026-11-05,,,,SKU1,1,0"].join("\n"),
      TODAY,
    );
    assert.ok("bills" in zeroRate);
    assert.equal(zeroRate.bills[0].totalPaisa, 0);
  });
});
