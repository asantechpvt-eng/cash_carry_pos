// Form Enter → next field (owner order Dec 3, 2026 ~21:48 PKT:
// "kisi form mn chezain likh raha hu to enter sy next field m jay
// cursor ... jasy ham ny kkr pos m kia tha"). One shared handler
// (lib/enter-next-field.ts) on every retail data-entry form/pop-up:
// Enter walks to the next usable field, Enter on the last field
// saves, textareas keep newline, buttons keep activate, and a
// field's own preventDefault Enter handler is never double-acted.
// Owner guardrail (Dec 3 ~21:49): the Classic/Cards counter
// shortcut keys must not be disturbed — the handler is attached
// ONLY inside forms/pop-ups, never on the counter surface.
// (Dec 6, owner: "first field m likha phr enter krny sy next
// field m jna chahye tha but ni gya .... software m jitny b
// forms un m entry krty wkt enter sy next field mn jay") The
// order now also covers the counter's entry groups: the shared
// handler sits inside the checkout modal, the return pop-ups
// and the purchase counter's entry rows, while the rail itself
// (Receipt Disc / Adjustment / Cash Paid / split amounts /
// Cards Discount) walks with bespoke ref chains. The counter's
// own Enter semantics — search + Enter adds the item, End pays,
// every F-key — are untouched in both views.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isEnterNextFieldType } from "./enter-next-field.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("eligibility: text-like inputs and selects take Enter→next", () => {
  for (const t of ["text", "number", "date", "password", "email", "tel", "search", "checkbox", "radio", "range", "color", "time", "month"]) {
    assert.equal(isEnterNextFieldType("INPUT", t), true, `input type=${t}`);
  }
  assert.equal(isEnterNextFieldType("INPUT", undefined), true, "default text");
  assert.equal(isEnterNextFieldType("SELECT"), true, "select");
});

test("eligibility: textarea, button and action inputs keep their own Enter", () => {
  assert.equal(isEnterNextFieldType("TEXTAREA"), false, "textarea = newline");
  assert.equal(isEnterNextFieldType("BUTTON"), false, "button = activate");
  for (const t of ["submit", "button", "reset", "image", "file", "hidden"]) {
    assert.equal(isEnterNextFieldType("INPUT", t), false, `input type=${t}`);
  }
  assert.equal(isEnterNextFieldType("DIV"), false, "div");
});

test("handler contract: respects field-level preventDefault, IME, opt-out; last field saves", () => {
  const src = read("./enter-next-field.ts");
  assert.ok(src.includes("e.defaultPrevented"), "a field's own Enter handler is never double-acted");
  assert.ok(src.includes("isComposing"), "IME composition Enter is left alone");
  assert.ok(src.includes('[data-enter-next="off"]'), "per-field opt-out exists");
  assert.ok(src.includes("requestSubmit()"), "last field on a <form> submits like the Save button");
  assert.ok(src.includes("e.stopPropagation()"), "an acted Enter never leaks to window key handlers (counter safety)");
  assert.ok(src.includes("getClientRects()"), "hidden/collapsed fields are skipped");
  assert.ok(src.includes("readOnly"), "read-only fields are skipped");
});

// Every retail data-entry form/pop-up carries the shared handler.
const WIRED: Array<[string, number]> = [
  ["../app/retail/products/ProductsCatalog.tsx", 3], // product form + grouping popup + alt-barcode popup
  ["../app/retail/customers/CustomersApp.tsx", 1],
  ["../app/retail/suppliers/SuppliersApp.tsx", 1],
  ["../app/retail/expenses/AddExpenseModal.tsx", 1],
  ["../app/retail/settings/RetailSettingsApp.tsx", 20], // + Printers card (Dec 14)
  ["../app/retail/branches/BranchesApp.tsx", 1],
  ["../app/retail/departments/DepartmentsApp.tsx", 1],
  ["../app/retail/branch-prices/BranchPricesApp.tsx", 1],
  ["../app/retail/roles/RolesApp.tsx", 1],
  ["../app/retail/schemes/SchemesApp.tsx", 2],
  ["../app/retail/components/ReportSections.tsx", 1], // manual-profit add form
  ["../app/retail/day-close/CashTruthSections.tsx", 1],
  ["../app/retail/stock/StockWave1Sections.tsx", 1],
  ["../app/retail/counter/AddCustomerPopup.tsx", 1],
  ["../app/retail/customers/CustomerPricesPopup.tsx", 1],
  ["../app/retail/credit/CreditApp.tsx", 3], // + Add Customer popup (Dec 9)
  ["../app/retail/transfers/TransfersApp.tsx", 1],
  ["../app/retail/ledgers/suppliers/SupplierLedgerApp.tsx", 3], // + Add Supplier popup (Dec 9)
  ["../app/retail/purchase-orders/PurchaseOrdersApp.tsx", 2],
  ["../app/retail/stock/receive/ReceiveApp.tsx", 1],
  ["../app/retail/stock/opening/OpeningStockApp.tsx", 1],
  ["../app/retail/stock/assembly/AssemblyApp.tsx", 1],
  ["../app/retail/prices/PricesApp.tsx", 1],
  ["../app/retail/stock/grn-detail/GrnDetailApp.tsx", 1],
  ["../app/retail/users/UsersApp.tsx", 1], // owner user management (landed Dec 4)
  ["../app/payroll/PayrollApp.tsx", 9], // Payroll & HR forms (employee/advance/adjustment + add staff member, Dec 5)
  // (Dec 6) Counter entry groups + forms the Dec 4 train missed:
  ["../app/retail/counter/CheckoutModal.tsx", 1], // checkout fields; last field no-op (F8 completes)
  ["../app/retail/counter/ReturnModal.tsx", 2], // bill return + manual return pop-ups
  ["../app/retail/counter/ProductListPopup.tsx", 1], // missed-sale mini form
  ["../app/retail/stock/purchase-counter/PurchaseCounterApp.tsx", 2], // header fields + line cells (search opted out)
  ["../app/retail/day-close/EasyDayClose.tsx", 4], // counted cash -> counter pick (never auto-closes) + Cash Drawer Note denominations (Enter walks notes/coins, last saves) + session open float (Dec 9)
  ["../app/retail/sales/SalesApp.tsx", 1], // void reason -> PIN
  ["../app/retail/categories/CategoriesApp.tsx", 1], // add name -> parent pick -> add
  ["../app/retail/stock/markdown/MarkdownApp.tsx", 1], // per-batch manual %
  ["../app/retail/stock/labels/LabelsApp.tsx", 1], // per-product copies
];

test("sweep: every retail data-entry form/pop-up is wired", () => {
  for (const [rel, expected] of WIRED) {
    const src = read(rel);
    const n = src.split("handleEnterToNextField").length - 1;
    // import line + one use per wired container
    assert.equal(n, expected + 1, `${rel}: expected ${expected} wired containers (+import), found ${n - 1}`);
  }
});

test("guardrail: the counter surface never carries the form handler", () => {
  // (Dec 6) The checkout modal, return pop-ups and purchase
  // counter now carry the shared handler INSIDE their own
  // containers (owner order) — but the counter surface files
  // themselves never do: their Enter/shortcut semantics
  // (search + Enter adds, End pays, F-keys) stay bespoke.
  for (const rel of [
    "../app/retail/counter/CounterApp.tsx",
    "../app/retail/counter/ClassicCounterView.tsx",
    "../app/retail/counter/SplitRailSection.tsx",
  ]) {
    const src = read(rel);
    assert.ok(
      !src.includes("handleEnterToNextField"),
      `${rel} must keep its own Enter/shortcut semantics (owner guardrail)`,
    );
  }
});

test("Dec 6: the rail + split Enter chains are bespoke ref walks", () => {
  const split = read("../app/retail/counter/SplitRailSection.tsx");
  assert.ok(split.includes("onSplitKeyDown"), "split tender fields walk on Enter");
  assert.ok(
    split.includes("a.col - b.col"),
    "split walk is column-major (Cash -> COD -> Credit -> Bank Transfer -> Card)",
  );
  const classic = read("../app/retail/counter/ClassicCounterView.tsx");
  assert.ok(classic.includes("railEnterNext"), "Classic rail Enter chain exists");
  assert.ok(
    classic.includes("railEnterNext(() => discRupeesRef.current)"),
    "Receipt Disc % -> Rs",
  );
  assert.ok(
    classic.includes("railEnterNext(() => adjustmentRef.current)"),
    "Receipt Disc Rs -> Adjustment",
  );
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(
    counter.includes("split-amount-${offeredTenders[0]}"),
    "Cards Discount Enter lands on the first split field",
  );
});

test("field-level Enter commits preventDefault so the form handler never double-acts", () => {
  const prices = read("../app/retail/customers/CustomerPricesPopup.tsx");
  assert.ok(
    prices.includes('if (e.key === "Enter") {\n                                  e.preventDefault();\n                                  saveEdit(r.key);'),
    "CustomerPricesPopup edit-price Enter commits with preventDefault",
  );
  assert.ok(
    prices.includes('if (e.key === "Enter") {\n                            e.preventDefault();\n                            addOverride();'),
    "CustomerPricesPopup add-price Enter commits with preventDefault",
  );
});
