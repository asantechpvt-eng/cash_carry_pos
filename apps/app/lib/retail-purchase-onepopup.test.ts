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

test("sections like the Product Add popup: named groups on one screen", () => {
  assert.ok(receive.includes("function GrnSection"), "the purchase screen groups its parts in Product-popup-style sections");
  for (const title of [
    'title="Supplier & Bill"',
    'title="Items"',
    'title="Landed-cost expenses, taxes & adjustment"',
    'title="Supplier scheme / benefit (optional)"',
  ]) {
    assert.ok(receive.includes(title), `a section titled ${title} must be on the screen`);
  }
  // The main sections never collapse — Supplier & Bill and
  // Items stay visible at once (the one-screen rule), so
  // GrnSection itself carries no open/close state.
  const grnSection = receive.slice(receive.indexOf("function GrnSection"), receive.indexOf("function GrnFoldSection"));
  assert.ok(!grnSection.includes("useState"), "GrnSection must not collapse — no open/close state");
  assert.ok(receive.includes('<GrnSection title="Supplier & Bill">'), "Supplier & Bill is an always-open section");
  assert.ok(receive.includes('<GrnSection title="Items" grow>'), "Items is an always-open section");
});

test("totals live under the product list, never inside the Landed collapse (owner Dec 24, 2026)", () => {
  // Candela style: the totals strip sits INSIDE the Items
  // section, right under the lines grid — always visible on the
  // one screen, Total Amount prominent. There is no separate
  // Totals section any more, and Totals is NOT part of the
  // Landed-cost fold (the fold holds only the landed fields).
  assert.ok(!receive.includes('title="Totals"'), "no separate Totals section — totals moved under the product list");
  const gridIdx = receive.indexOf("grn-lines");
  const totalIdx = receive.indexOf("Total Amount", gridIdx);
  const landedIdx = receive.indexOf('<GrnFoldSection title="Landed-cost');
  assert.ok(totalIdx > gridIdx, "Total Amount renders after (below) the lines grid");
  assert.ok(totalIdx < landedIdx, "the totals strip is inside Items, before the Landed fold");
  const foldBody = receive.slice(landedIdx, receive.indexOf('<GrnFoldSection title="Supplier scheme'));
  assert.ok(!foldBody.includes("Total Amount"), "Totals must not sit inside the Landed-cost collapse");
  assert.ok(!foldBody.includes("Goods total"), "the totals strip must not sit inside the Landed-cost collapse");
  assert.ok(foldBody.includes('label="Loading Expense"'), "the Landed fold holds the landed fields only");
});

test("totals strip: Total Qty at the left, no Goods total, no count line up top (owner Dec 24, 2026)", () => {
  // Owner: "Total right side wala likha rehne do, left waly ki
  // quantity likho" — the strip's left slot shows the total
  // quantity of all lines instead of the Goods total money, and
  // Total Amount stays prominent at the right. The old
  // "N products in this delivery." count line next to Clear
  // Rates / Clear Qty is removed.
  assert.ok(!receive.includes("in this delivery"), "the products-in-this-delivery count line is removed");
  const stripIdx = receive.indexOf("Total Qty");
  assert.ok(stripIdx > receive.indexOf("grn-lines"), "Total Qty renders in the strip under the lines grid");
  assert.ok(stripIdx < receive.indexOf("Total Amount", stripIdx), "Total Qty sits at the left of the strip, Total Amount after it (right)");
  const strip = receive.slice(receive.lastIndexOf("lines.length > 0", stripIdx), receive.indexOf("</GrnSection>", stripIdx));
  assert.ok(!strip.includes("Goods total"), "the totals strip no longer shows a Goods total money figure");
  assert.ok(receive.includes("const totalQty = lines.reduce("), "total quantity is the sum of the line quantities");
});

test("optional sections start collapsed: Landed-cost and Supplier benefit (owner Dec 24, 2026)", () => {
  // The two optional sections fold shut by default so the items
  // list gets the room; opening is one click on the header.
  // Collapsing is presentation only — the field state lives in
  // ReceiveApp, so values still count in Totals and still save.
  const fold = receive.slice(receive.indexOf("function GrnFoldSection"), receive.indexOf("const COLS_STORAGE_KEY"));
  assert.ok(fold.includes("useState(false)"), "the fold section starts closed");
  assert.ok(fold.includes("aria-expanded={open}"), "the fold header is a proper toggle");
  assert.ok(
    receive.includes('<GrnFoldSection title="Landed-cost expenses, taxes & adjustment"'),
    "Landed-cost expenses, taxes & adjustment is a fold section",
  );
  assert.ok(
    receive.includes('<GrnFoldSection title="Supplier scheme / benefit (optional)">'),
    "Supplier scheme / benefit is a fold section",
  );
  assert.ok(!receive.includes('<GrnSection title="Landed-cost'), "Landed-cost must not render as an always-open section");
  assert.ok(!receive.includes('<GrnSection title="Supplier scheme'), "Supplier benefit must not render as an always-open section");
});

test("items view: tick bar and search INLINE on one row, no Items label, no hint line, bold titles, dense rows (owner Dec 24, 2026)", () => {
  // The old hint line under the search field is gone.
  assert.ok(
    !receive.includes("The full product list is not shown on its own"),
    "the 'Search above — …' hint line under the search field is removed",
  );
  // The "Items — scan or search to add" label above the search
  // field is gone too (owner Dec 24, 2026: woh label bhi khatam
  // karo) — the field stands on its placeholder alone.
  assert.ok(
    !receive.includes("Items — scan or search to add"),
    "the 'Items — scan or search to add' label above the search field is removed",
  );
  // The Columns tick bar and the search field sit INLINE on ONE
  // row (owner Dec 24, 2026, final word: "ye inline kro") — the
  // search input comes first, then the Search button, then the
  // Columns ticks, all inside the same flex row; the earlier
  // separate tick-bar row above the search row is gone.
  const searchIdx = receive.indexOf('aria-label="Search products"');
  const colsIdx = receive.indexOf("Columns:");
  const gridIdx = receive.indexOf("grn-lines");
  assert.ok(searchIdx > -1 && searchIdx < colsIdx, "the search field sits before the Columns ticks, on the same inline row");
  assert.ok(colsIdx < gridIdx, "the Columns tick bar sits above the lines grid");
  assert.ok(
    !receive.includes('className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1"'),
    "there is no separate tick-bar row above the search row any more",
  );
  const rowStart = receive.lastIndexOf('<div className="flex flex-wrap items-center gap-x-3 gap-y-1">', searchIdx);
  const rowEnd = receive.indexOf("</div>", receive.indexOf("Clear Qty", colsIdx));
  assert.ok(rowStart > -1 && rowStart < searchIdx && colsIdx < rowEnd, "search field, Search button and Columns ticks share one flex row");
  // Item titles in the lines list are bold.
  assert.ok(
    receive.includes('font-bold leading-none text-ink">{retailProductDisplayName(l.product)}'),
    "the product title in each grid row is bold",
  );
  const css = read("../app/globals.css");
  assert.ok(css.includes(".grn-lines td"), "lines-grid cell density is scoped to the grid");
});

test("grid professional pass: flat 24px cells, min-height released, one-line product, segmented qty stepper (owner Dec 24, 2026)", () => {
  const css = read("../app/globals.css");
  // The real reason rows never shrank: the shared input class
  // carries .field-inset whose min-height: 40px (retail-neat)
  // beat every height the density passes set. The professional
  // pass releases min-height and flattens the fields.
  assert.ok(
    /\.grn-lines input:not\(\[type="checkbox"\]\) \{\s*height: 24px;\s*min-height: 0;/.test(css),
    "lines-grid inputs are a flat 24px with the field-inset min-height released",
  );
  assert.ok(
    /\.grn-lines input:not\(\[type="checkbox"\]\) \{[^}]*box-shadow: none;/.test(css),
    "lines-grid inputs carry no inset shadow — flat spreadsheet cells",
  );
  // One line per product: name + facts inline in one flex row,
  // never the old stacked block lines.
  assert.ok(receive.includes('className="flex min-w-0 items-baseline gap-1.5"'), "the product cell is a single inline line");
  assert.ok(
    !receive.includes('<span className="block truncate text-[10px] leading-[1.05] text-muted">{l.product.sku}'),
    "the old stacked second product line is gone",
  );
  // Qty is ONE segmented pill (minus | value | plus), styled as
  // a single bordered control so the buttons align with the field.
  assert.ok(receive.includes('className="grn-stepper"'), "the qty control is a segmented stepper pill");
  assert.ok(css.includes(".grn-stepper"), "the stepper pill styling is scoped to the grid");
  assert.ok(
    !receive.includes('h-[18px] w-[18px] shrink-0 rounded-md border border-line bg-panel'),
    "the old loose 18px plus/minus boxes are gone",
  );
});

test("header fields flat too: Supplier & Bill fields release the field-inset min-height, no inset shadow (owner Dec 24, 2026 laptop photo)", () => {
  const css = read("../app/globals.css");
  // The grid pass flattened only .grn-lines cells; the header
  // fields still rendered at the shared .field-inset min-height
  // (40px) — fat beige pills above a flat grid. The release must
  // cover every field on this screen, with specificity that
  // beats .retail-neat .field-inset (the root carries both
  // classes, so the compound selector is the one that wins).
  assert.ok(
    /\.retail-neat\.grn-one-screen select \{\s*min-height: 0;\s*height: 30px;/.test(css),
    "header inputs and selects on the GRN screen are a flat 30px with min-height released",
  );
  assert.ok(
    /\.retail-neat\.grn-one-screen select \{[^}]*box-shadow: none;/.test(css),
    "header fields carry no inset shadow — same flat surface as the grid",
  );
  // The flat header rule must sit BEFORE the .grn-lines rules so
  // the grid's own 24px cells still win inside the grid.
  const flatIdx = css.indexOf(".retail-neat.grn-one-screen input");
  const gridIdx = css.indexOf(".grn-one-screen .grn-lines {");
  assert.ok(flatIdx > -1 && gridIdx > flatIdx, "flat header rule precedes the lines-grid rules");
  // Both purchase screens carry the supplier suggestion combobox
  // — the laptop (offline) and the live screens are the same code.
  assert.ok(receive.includes('role="combobox"'), "GRN Add Purchase supplier field is the suggestion combobox");
  const counter = read("../app/retail/stock/purchase-counter/PurchaseCounterApp.tsx");
  assert.ok(counter.includes('role="combobox"'), "Purchase Counter supplier field is the same suggestion combobox");
});

test("no overlap on a laptop: the panel scrolls vertically, sections keep natural height (owner Dec 24, 2026 laptop photo)", () => {
  const css = read("../app/globals.css");
  // The forced one-screen fit squeezed sections below their
  // content on a shorter laptop screen, so an opened collapse
  // painted over the next section. The Card panel is now the
  // vertical scroll region…
  assert.ok(
    /\.grn-one-screen > div > section \{\s*overflow-y: auto;/.test(css),
    "the Add Purchase panel scrolls vertically instead of squeezing its sections",
  );
  // …its body flows at natural height…
  assert.ok(
    /\.grn-one-screen \.card-body \{\s*flex: 0 0 auto;\s*min-height: auto;/.test(css),
    "the panel body takes its natural height — content taller than the panel scrolls",
  );
  // …no section may shrink below its content (the overlap itself)…
  assert.ok(
    /\.grn-one-screen \.card-body > section \{\s*flex-shrink: 0;/.test(css),
    "sections never shrink — an opened collapse pushes the rest down, never over it",
  );
  // …and the lines grid keeps a capped internal scroll so a long
  // delivery does not become an endless page.
  assert.ok(
    /\.grn-one-screen \.grn-lines \{\s*max-height: 48dvh;/.test(css),
    "the lines grid keeps its own scroll under a 48dvh cap",
  );
  // The action footer stays pinned OUTSIDE the scrolling panel.
  assert.ok(receive.includes("flex shrink-0 flex-wrap items-center justify-end gap-2"), "the Confirm footer stays pinned below the panel");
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
  assert.ok(receive.includes("qty: 112") && receive.includes("cost: 100"), "Qty and Cost stay small — short numbers only");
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
  // but only the numeric branch used it — Postgres rejected the
  // text-search query (08P01, 3 params supplied, 2 required) and
  // every name search on the endpoint failed.
  // (Dec 26, 2026, migration 264) The search now goes through
  // retail_product_search_ids(): the route pushes the five
  // search arguments in ONE values.push and the function call
  // references every one of them in both modes — a text search
  // passes codeExact as NULL (never as a stray extra bind), so
  // the 08P01 failure shape cannot recur. Pin that shape:
  // codeExact may only appear as the numeric-mode argument of
  // that single push.
  // (Jan 2, 2027, migration 270) A letter-prefixed scan code is
  // a code mode too: codeExact passes in numeric OR prefixed
  // mode, and codeExactAlt (the digits tail) rides as the sixth
  // argument — still one push, every bind referenced by the
  // function call in both modes.
  const route = read("../app/api/retail/products/route.ts");
  assert.ok(
    /patterns\.numeric \|\| patterns\.prefixedCode\s*\?\s*patterns\.codeExact\s*:\s*null/.test(route),
    "codeExact reaches the search only as the code-mode argument",
  );
  const pushes = route.match(/patterns\.codeExact(?!Alt)/g) ?? [];
  assert.equal(pushes.length, 1, "codeExact is referenced in exactly one place — the search argument push");
  assert.ok(
    route.includes("patterns.codeExactAlt"),
    "the digits-tail fallback rides as the alt argument",
  );
  assert.ok(
    route.includes("retail_product_search_ids("),
    "the search runs through retail_product_search_ids (migration 264)",
  );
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
