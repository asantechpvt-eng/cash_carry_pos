// (Dec 9, owner: "new customer, or new supplier kaha sy add hona
// ab wo b yaha option ni hai ye b confusion") Both ledgers carry a
// clear Add button with a popup, reusing the SAME create APIs as
// the Customers / Supplier screens — no duplicate feature.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const credit = readFileSync(
  join(process.cwd(), "app/retail/credit/CreditApp.tsx"),
  "utf8",
);
const supplier = readFileSync(
  join(process.cwd(), "app/retail/ledgers/suppliers/SupplierLedgerApp.tsx"),
  "utf8",
);

test("Customer Ledger has + Add Customer popup on the same create API", () => {
  assert.ok(credit.includes("+ Add Customer"));
  assert.ok(credit.includes('aria-label="Add customer"'));
  assert.ok(credit.includes('"/api/customers"'));
  assert.ok(credit.includes("customerCreatePayload"));
  assert.ok(credit.includes("planCustomerCreditSteps"));
  assert.ok(credit.includes("setSelectedId(created.id)"));
});

test("Supplier Ledger has + Add Supplier popup on the same create API", () => {
  assert.ok(supplier.includes("+ Add Supplier"));
  assert.ok(supplier.includes('aria-label="Add supplier"'));
  assert.ok(supplier.includes('"/api/retail/suppliers"'));
  assert.ok(supplier.includes("/opening`"));
  assert.ok(supplier.includes("setSelectedId(created.id)"));
});
