// Owner Dec 23, 2026 — Purchase Add: the multi-step GRN wizard
// is gone; the whole purchase is added in ONE popup-style screen
// (supplier, items, qty, price, discount, expiry and totals all
// visible together), with checkboxes to show/hide the optional
// grid columns. No Next/Previous steps anywhere. The payload,
// endpoints and GRN math are the wizard's, unchanged — these
// tests pin the shape so a future change cannot quietly bring
// the steps back or drop a field from the one screen.
// Run: node --test lib/retail-purchase-onepopup.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const receive = read("../app/retail/stock/receive/ReceiveApp.tsx");
const purchases = read("../app/retail/purchases/PurchasesApp.tsx");

test("one popup: no steps, no Next/Previous anywhere", () => {
  for (const banned of [
    "STEPS",
    "setStep",
    "Next Step",
    "Previous Step",
    "Step 1 —",
    "Step 2 —",
    "Step 3 —",
    "Step 4 —",
    "Step 5 —",
    "five steps",
    "validateStep",
  ]) {
    assert.ok(!receive.includes(banned), `the one-popup screen must not contain "${banned}"`);
  }
  assert.ok(receive.includes('title="Add Purchase"'), "the whole purchase lives in one Add Purchase panel");
  assert.ok(
    purchases.includes("Add Purchase") && !purchases.includes("Receive wizard"),
    "the GRN list links to Add Purchase, not a wizard",
  );
});

test("one popup: supplier, picker, grid, totals and benefit are all on the same screen", () => {
  for (const needed of [
    'label="Supplier"',
    'label="Invoice No."',
    'label="Bill No."',
    'label="Due Date"',
    'label="Payment Mode"',
    'aria-label="Search products"',
    "Add to this delivery",
    "Landed-cost expenses, taxes & adjustment",
    'label="Loading Expense"',
    'label="Advance Tax %"',
    'label="Adj. Amount"',
    "Supplier scheme / benefit (optional)",
    "Confirm & Receive Stock",
    "Hold",
  ]) {
    assert.ok(receive.includes(needed), `the one popup must show "${needed}" without any step change`);
  }
});

test("column checkboxes: every optional column is toggleable and hiding never clears values", () => {
  for (const label of [
    "Batch No.",
    "MFG Date",
    "Expiry Date",
    "Discount %",
    "Purchase Tax %",
    "Comments",
    "Retail Price",
    "Product Detail",
  ]) {
    assert.ok(receive.includes(`label: "${label}"`), `a checkbox must exist for the ${label} column`);
  }
  assert.ok(receive.includes('type="checkbox"'), "columns are controlled by checkboxes");
  assert.ok(receive.includes("cols.expiry"), "the Expiry column renders only when its checkbox is on");
  assert.ok(receive.includes("cols.discount"), "the Discount column renders only when its checkbox is on");
  assert.ok(
    receive.includes("COLS_STORAGE_KEY") && receive.includes("localStorage"),
    "the column choice is remembered on this PC",
  );
  // The payload reads line state directly — a hidden column's
  // value still saves (no conditional field building).
  assert.ok(
    receive.includes("expiryDate: l.expiryDate || null") &&
      receive.includes("discountPercent: l.discountPercent.trim()"),
    "hidden columns still send their values in the GRN payload",
  );
});

test("same flow as before: one create + one receive, same payload fields, same math helpers", () => {
  assert.ok(receive.includes('"/api/retail/grns"'), "creates the GRN through the same endpoint");
  assert.ok(
    receive.includes("/api/retail/grns/${created.grn.id}/receive"),
    "receives through the same endpoint (stock + supplier payable move together)",
  );
  for (const field of [
    "supplierName:",
    "invoiceAmountPaisa:",
    "loadingExpensePaisa:",
    "advanceTaxPaisa:",
    "adjAmountPaisa:",
    "productId: l.product.id",
    "purchaseTaxPercent:",
    "mfgDate:",
  ]) {
    assert.ok(receive.includes(field), `payload field "${field}" must stay`);
  }
  for (const helper of ["grnGrandTotalPaisa", "grnLineDiscountPaisa", "grnLinePurchaseTaxPaisa", "grnLineTotalPaisa"]) {
    assert.ok(receive.includes(helper), `GRN math helper ${helper} must stay — formula lock`);
  }
  assert.ok(receive.includes("validateAll"), "one merged validation runs before both save actions");
});

test("one-screen fit: no page scroll at 1366, picker is a dropdown, footer pinned", () => {
  const css = read("../app/globals.css");
  // The main form root carries the compact one-screen scope and
  // its content region is a flex column, NOT the scrolling
  // .retail-scroll region the confirmation screens still use.
  assert.ok(receive.includes("grn-one-screen"), "the Add Purchase root carries the one-screen compact scope");
  assert.ok(receive.includes('className="flex min-h-0 flex-1 flex-col gap-2"'), "the form region is a fixed flex column, not a scroll region");
  assert.ok(css.includes(".grn-one-screen"), "globals.css carries the scoped compact density for this screen");
  assert.ok(css.includes(".grn-one-screen .grn-lines"), "only the lines grid box may scroll internally");
  // The picker results are an overlay dropdown — they take no
  // layout height, so the screen never moves to make room.
  assert.ok(receive.includes("pickerOpen"), "picker results open as a dropdown overlay");
  assert.ok(!receive.includes("max-h-[260px]"), "the old in-flow 260px product grid (its own scroll box) is gone");
  // Footer actions are pinned and right-aligned (the bottom-left
  // Asan FAB can never cover them, so no pb-32 clearance hack).
  assert.ok(receive.includes("justify-end gap-2"), "the action footer is pinned right-aligned");
});

test("sections like the Product Add popup: named groups, all open on one screen", () => {
  assert.ok(receive.includes("function GrnSection"), "the purchase screen groups its parts in Product-popup-style sections");
  for (const title of [
    'title="Supplier & Bill"',
    'title="Items"',
    'title="Landed-cost expenses, taxes & adjustment"',
    'title="Totals"',
    'title="Supplier scheme / benefit (optional)"',
  ]) {
    assert.ok(receive.includes(title), `a section titled ${title} must be on the screen`);
  }
  // Sections never collapse on this screen — everything stays
  // visible at once (the one-screen rule), so GrnSection carries
  // no open/close state.
  const grnSection = receive.slice(receive.indexOf("function GrnSection"), receive.indexOf("const COLS_STORAGE_KEY"));
  assert.ok(!grnSection.includes("useState"), "GrnSection must not collapse — no open/close state");
});

test("grid columns never squeeze: fixed layout, min-width = sum of visible columns", () => {
  // (owner Dec 23, 2026) Turning the Comments column on broke
  // the grid layout — worse on a laptop: the w-full table
  // compressed its fixed-width inputs until they overlapped and
  // clipped. The grid is now a fixed-layout table whose columns
  // keep their set widths in every checkbox combination; when
  // the visible columns are wider than the screen, the grid box
  // scrolls sideways instead of squeezing.
  assert.ok(receive.includes("table-fixed"), "the lines grid uses fixed table layout");
  assert.ok(receive.includes("gridMinWidth"), "the table min-width tracks the visible columns");
  assert.ok(receive.includes("GRID_COL_WIDTHS"), "every column has a set width");
  assert.ok(receive.includes("comment: 190"), "the Comments column is long — it holds free text");
  // Widths follow the field type (owner Dec 23, 2026): Product
  // widest, then Comments; dates medium; Qty / Cost / % small.
  assert.ok(receive.includes("product: 260"), "the Product column is the widest — names, codes and pack lines");
  assert.ok(receive.includes("qty: 140") && receive.includes("cost: 100"), "Qty and Cost stay small — short numbers only");
  assert.ok(receive.includes("mfg: 142") && receive.includes("expiry: 142"), "date columns are medium — room for the date picker");
  assert.ok(receive.includes("discount: 76") && receive.includes("tax: 76"), "the % columns are the smallest");
  assert.ok(receive.includes("<colgroup>"), "column widths are pinned with a colgroup");
  for (const banned of ["mt-0 w-16", "mt-0 w-24", "mt-0 w-28", "mt-0 w-36", "mt-0 w-32", "mt-0 w-20"]) {
    assert.ok(!receive.includes(banned), `no fixed pixel input width can fight its column again (\"${banned}\")`);
  }
  const css = read("../app/globals.css");
  assert.ok(css.includes(".grn-lines th"), "grid header styling is scoped to the lines grid");
  assert.ok(/\.grn-lines th \{\s*white-space: nowrap;/.test(css), "grid headers never wrap");
  assert.ok(css.includes("overflow-x: auto"), "the grid box can scroll sideways on a narrow laptop");
});

test("products API: a text search must not 500 (no unused bind parameter)", () => {
  // (owner Dec 23, 2026) Add Purchase showed "Request failed
  // (500)" on a name search: the products route pushed
  // patterns.codeExact into the query values unconditionally,
  // but only the numeric branch uses it — Postgres rejected the
  // text-search query (08P01, 3 params supplied, 2 required) and
  // every name search on the endpoint failed. codeExact may only
  // be pushed inside the numeric branch.
  const route = read("../app/api/retail/products/route.ts");
  assert.ok(
    /if \(patterns\.numeric\) \{\s*values\.push\(patterns\.codeExact\)/.test(route),
    "codeExact is pushed only for a numeric (code) search",
  );
  const pushes = route.match(/values\.push\(patterns\.codeExact\)/g) ?? [];
  assert.equal(pushes.length, 1, "codeExact is pushed in exactly one place — the numeric branch");
});

test("adding a product clears the search, closes the dropdown and refocuses search", () => {
  // (owner Dec 23, 2026) After a product is picked from the
  // search results, the search field must be empty again, the
  // results dropdown closed and focus back on the search box so
  // the next item can be scanned / typed straight away.
  const add = receive.slice(receive.indexOf("function addProduct"), receive.indexOf("function updateLine"));
  assert.ok(add.includes('setSearch("")'), "addProduct clears the search field");
  assert.ok(add.includes("setPickerOpen(false)"), "addProduct closes the results dropdown");
  assert.ok(add.includes("searchInputRef.current?.focus()"), "addProduct returns focus to the search box");
  assert.ok(receive.includes("ref={searchInputRef}"), "the search input carries the focus ref");
});
