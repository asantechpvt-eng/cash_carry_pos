// Unit tests for the Retail Suppliers directory shaping
// (lib/retail-suppliers.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-suppliers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterSuppliers,
  isDuplicateSupplier,
  parseSupplierCreate,
  unlinkedSupplierNames,
  type RetailSupplierRow,
  type SupplierLedgerDirectoryRow,
} from "./retail-suppliers.ts";

function supplier(over: Partial<RetailSupplierRow>): RetailSupplierRow {
  return {
    id: "sup-1",
    name: "Ali Traders",
    contact_name: "Ali",
    phone: "0300 1112223",
    email: null,
    address: null,
    notes: null,
    is_active: true,
    created_at: "2026-11-01T00:00:00Z",
    ...over,
  };
}

test("unlinkedSupplierNames finds GRN-only names, skipping master matches", () => {
  const ledger: SupplierLedgerDirectoryRow[] = [
    { id: "sup-1", name: "Ali Traders", is_linked: true, remaining_balance_paisa: 0 },
    { id: "unlinked:Cash Market", name: "Cash Market", is_linked: false, remaining_balance_paisa: 50000 },
    { id: "unlinked:ali traders", name: "ali traders", is_linked: false, remaining_balance_paisa: 1000 },
    { id: "unlinked:  ", name: "  ", is_linked: false, remaining_balance_paisa: 0 },
    { id: "unlinked:New Supplier", name: "New Supplier", is_linked: false, remaining_balance_paisa: 0 },
    { id: "unlinked:Cash Market", name: "Cash Market", is_linked: false, remaining_balance_paisa: 7000 },
  ];
  assert.deepEqual(unlinkedSupplierNames(ledger, [supplier({})]), [
    "Cash Market",
    "New Supplier",
  ]);
});

test("unlinkedSupplierNames is empty when every ledger row is linked", () => {
  assert.deepEqual(
    unlinkedSupplierNames(
      [{ id: "sup-1", name: "Ali Traders", is_linked: true, remaining_balance_paisa: 0 }],
      [supplier({})],
    ),
    [],
  );
});

test("filterSuppliers matches name, contact, phone and email", () => {
  const rows = [
    supplier({}),
    supplier({ id: "sup-2", name: "Bilal Store", contact_name: "Bilal", phone: "0321 9998887", email: "b@example.com" }),
  ];
  assert.equal(filterSuppliers(rows, "bilal").length, 1);
  assert.equal(filterSuppliers(rows, "0321").length, 1);
  assert.equal(filterSuppliers(rows, "example.com").length, 1);
  assert.equal(filterSuppliers(rows, "").length, 2);
});

test("filterSuppliers filters by payable balance and added-on date", () => {
  const rows = [
    supplier({}),
    supplier({ id: "sup-2", name: "Bilal Store", contact_name: "Bilal", phone: "0321 9998887", email: "b@example.com", created_at: "2026-12-05T00:00:00Z" }),
    supplier({ id: "sup-3", name: "Cash Market", created_at: "2026-11-20T00:00:00Z" }),
  ];
  const payableById = new Map([["sup-1", 50000], ["sup-2", 0], ["sup-3", 1200]]);
  assert.equal(filterSuppliers(rows, "", { balance: "payable", payableById }).length, 2);
  assert.equal(filterSuppliers(rows, "", { balance: "settled", payableById }).length, 1);
  assert.equal(filterSuppliers(rows, "", { from: "2026-12-01" }).length, 1);
  assert.equal(filterSuppliers(rows, "", { to: "2026-11-30" }).length, 2);
  assert.equal(
    filterSuppliers(rows, "", { balance: "payable", payableById, from: "2026-11-01", to: "2026-11-30" }).length,
    2,
  );
  assert.equal(filterSuppliers(rows, "bilal", { balance: "settled", payableById }).length, 1);
  // Old positional calls still work.
  assert.equal(filterSuppliers(rows, "bilal").length, 1);
  assert.equal(filterSuppliers(rows, "").length, 3);
});

test("parseSupplierCreate requires a name and caps lengths", () => {
  assert.deepEqual(
    parseSupplierCreate({ name: "  New Supplier ", phone: "0300 1" }),
    {
      supplier: {
        name: "New Supplier",
        contactName: null,
        phone: "0300 1",
        whatsapp: null,
        email: null,
        address: null,
        city: null,
        ntn: null,
        notes: null,
      },
    },
  );
  assert.ok("error" in parseSupplierCreate({}));
  assert.ok("error" in parseSupplierCreate({ name: "   " }));
  assert.match(
    (parseSupplierCreate({ name: "x".repeat(121) }) as { error: string }).error,
    /120 characters/,
  );
  assert.match(
    (parseSupplierCreate({ name: "Ok", email: 42 }) as { error: string }).error,
    /Email must be a text value/,
  );
});

test("duplicate supplier: same normalized name+phone (Dec 15 audit)", () => {
  assert.equal(
    isDuplicateSupplier(
      { name: "  Ali   Traders ", phone: "+92 300-1112223" },
      { name: "ali traders", phone: "03001112223" },
    ),
    true,
  );
  assert.equal(
    isDuplicateSupplier(
      { name: "Ali Traders", phone: "03001112223" },
      { name: "Ali Traders", phone: "03009998887" },
    ),
    false,
  );
  assert.equal(
    isDuplicateSupplier(
      { name: "Ali Traders", phone: "03001112223" },
      { name: "Bilal Traders", phone: "03001112223" },
    ),
    false,
  );
});
