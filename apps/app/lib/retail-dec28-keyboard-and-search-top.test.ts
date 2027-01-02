// Owner Dec 28, 2026 — two requirements in the same final
// build as the solid pending-day solution:
//
// (1) Add Purchase (GRN) item search — full keyboard flow,
//     like the till: type/scan a code or barcode and press
//     Enter → the EXACT product is added straight to the
//     items list; type a name → suggestions appear, ArrowUp /
//     ArrowDown move the highlight, Enter adds the highlighted
//     product. No mouse needed anywhere.
//
// (2) Products screen — the search bar sits at the very TOP
//     of the list: the screen opens on it; category chips and
//     filters are below it.
//
// (3) Product Definition INSIDE Add Purchase: a button opens
//     the definition popup OVER the purchase (the purchase is
//     never closed or reset); search → edit the rate → save →
//     close → the same half-filled purchase continues, and the
//     item added afterwards carries the NEW rate (the parent
//     reloads its picker list on save).
//
// The keyboard pins mirror the supplier-combobox pins in
// retail-purchase-supplier-suggest.test.ts; the exact-add
// behaviour is proven against the REAL shared search helpers
// the screen itself uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  filterRetailProductSearch,
  isExactRetailProductCode,
  isNumericProductQuery,
} from "./retail-product-search.ts";
import {
  buildProductPayload,
  productToDraft,
  validateProductDraft,
  type RetailProductRow,
} from "./retail-catalog.ts";

const receive = readFileSync(
  new URL("../app/retail/stock/receive/ReceiveApp.tsx", import.meta.url),
  "utf8",
);
const catalog = readFileSync(
  new URL("../app/retail/products/ProductsCatalog.tsx", import.meta.url),
  "utf8",
);

// ---------- (1) GRN keyboard flow — source pins -------------

test("GRN picker: highlight state + arrow keys move it (with scroll)", () => {
  assert.match(receive, /const \[pickerHighlight, setPickerHighlight\] = useState\(0\)/);
  assert.match(receive, /const pickerListRef = useRef<HTMLDivElement>\(null\)/);
  // The product search input handles both arrows like the
  // supplier combobox does.
  assert.match(
    receive,
    /if \(e\.key === "ArrowDown" \|\| e\.key === "ArrowUp"\) \{\s*\n\s*e\.preventDefault\(\);\s*\n\s*e\.stopPropagation\(\);/,
  );
  assert.match(receive, /data-picker-idx/);
  assert.match(receive, /\[data-picker-idx="\$\{next\}"\][\s\S]{0,120}scrollIntoView\(\{ block: "nearest" \}\)/);
  // Mouse hover and keyboard share the one highlight.
  assert.match(receive, /onMouseEnter=\{\(\) => setPickerHighlight\(idx\)\}/);
  // Typing resets the highlight to the first suggestion.
  assert.match(receive, /setSearch\(e\.target\.value\); setPickerOpen\(true\); setPickerHighlight\(0\);/);
});

test("GRN picker: Enter adds — exact code for digits, highlighted for names", () => {
  assert.match(
    receive,
    /import \{[^}]*isExactRetailProductCode[^}]*isNumericProductQuery[^}]*\} from "@\/lib\/retail-product-search";/s,
  );
  // The Enter branch: digits → the exact-code product from
  // the visible list; otherwise the highlighted suggestion;
  // the pick goes through the same addProduct as a click.
  // (Jan 2, 2027) A letter-prefixed scan code joins the digits
  // rule: the exact product is resolved through the shared
  // candidates (full code first, digits tail second).
  assert.match(
    receive,
    /const exact =\s*\n?\s*isNumericProductQuery\(q\) \|\| scanCodeDigits\(q\) !== null\s*\n?\s*\? codeLookupCandidates\(q\)/,
  );
  assert.match(receive, /const pick = exact \?\? \(pickerOpen \? visibleProducts\[Math\.min\(pickerHighlight, visibleProducts\.length - 1\)\] : undefined\);/);
  assert.match(receive, /if \(pick && !alreadyAdded\) \{\s*\n\s*addProduct\(pick\);/);
  // An already-added product is never re-added by Enter.
  assert.match(receive, /const alreadyAdded = pick \? lines\.some\(\(l\) => l\.product\.id === pick\.id\) : false;/);
  // After an add the highlight resets with the search clear.
  assert.match(receive, /setSearch\(""\);\s*\n\s*setPickerOpen\(false\);\s*\n\s*setPickerHighlight\(0\);/);
});

// ---------- (1) GRN keyboard flow — real helper behaviour ---

const PRODUCTS = [
  { id: "a", name: "Sultan Banaspati Ghee 1kg", sku: "2001", barcode: "100000" },
  { id: "b", name: "Sultan Ghee Tin 5kg", sku: "2002", barcode: "100001" },
  { id: "c", name: "Cooking Oil 100000ml Family Pack", sku: "2003", barcode: "999999" },
  { id: "d", name: "Tapal Tea 250g", sku: "2004", barcode: "100002" },
] as const;

test("exact code + Enter adds exactly that product — digits in a NAME never match", () => {
  const q = "100000";
  assert.equal(isNumericProductQuery(q), true);
  const visible = filterRetailProductSearch([...PRODUCTS], q);
  // ONLY product a: its barcode equals the code. Product c's
  // name contains the digits — a digits query is exact-code
  // only, so c must NOT appear.
  assert.deepEqual(visible.map((p) => p.id), ["a"]);
  const pick = visible.find((p) => isExactRetailProductCode(p, q));
  assert.equal(pick?.id, "a");
  // A partial code adds nothing: no exact row, no pick.
  const partial = filterRetailProductSearch([...PRODUCTS], "10000");
  assert.deepEqual(partial, []);
  assert.equal(partial.find((p) => isExactRetailProductCode(p, "10000")), undefined);
});

test("name suggestions + ArrowDown + Enter adds the highlighted product", () => {
  const visible = filterRetailProductSearch([...PRODUCTS], "sultan ghee");
  assert.deepEqual(visible.map((p) => p.id), ["a", "b"]);
  // Highlight starts at 0 (first suggestion); one ArrowDown
  // moves it to index 1; Enter adds visible[highlight].
  let highlight = 0;
  highlight = Math.min(highlight + 1, visible.length - 1);
  const pick = visible[Math.min(highlight, visible.length - 1)];
  assert.equal(pick.id, "b");
  // ArrowUp from the top clamps at 0 — never wraps or errors.
  highlight = 0;
  highlight = Math.max(highlight - 1, 0);
  assert.equal(visible[highlight].id, "a");
});

// ---------- (3) Product Definition popup in Add Purchase ----

test("GRN: Product Definition button opens a popup OVER the purchase — no navigation, purchase state untouched", () => {
  // The button sits in the Items search row and only flips
  // local state — it is not a Link and never routes away.
  assert.match(receive, /<button type="button" className=\{btnGhostCls\} onClick=\{\(\) => setDefOpen\(true\)\}>Product Definition<\/button>/);
  assert.match(receive, /const \[defOpen, setDefOpen\] = useState\(false\)/);
  // The popup is a modal overlay rendered by ReceiveApp
  // itself, so every piece of purchase state (lines, supplier,
  // charges) stays mounted and intact underneath it.
  assert.match(receive, /function ProductDefinitionPopup\(\{/);
  assert.match(receive, /role="dialog"\s*\n?\s*aria-modal="true"\s*\n?\s*aria-label="Product Definition"/);
  assert.match(receive, /\{defOpen && \(\s*\n\s*<ProductDefinitionPopup/);
  // The popup gets ONLY onClose + onSaved — it cannot touch
  // the purchase lines even by accident.
  assert.match(receive, /<ProductDefinitionPopup\s*\n?\s*onClose=\{\(\) => \{\s*\n?\s*setDefOpen\(false\);/);
  assert.match(receive, /onSaved=\{\(\) => paged\.reload\(\)\}/);
  const popupBody = receive.slice(receive.indexOf("function ProductDefinitionPopup"));
  const popupOwn = popupBody.slice(0, popupBody.indexOf("const COLS_STORAGE_KEY"));
  assert.ok(!/setLines|router\.push|href="\/retail\/products"/.test(popupOwn), "popup never touches lines or navigation");
});

test("GRN popup: edit runs through the catalog's own draft machinery and PUT", () => {
  assert.match(receive, /productToDraft\(data\.product\)/);
  assert.match(receive, /const errs = validateProductDraft\(draft\);/);
  assert.match(receive, /const payload = buildProductPayload\(draft\);/);
  assert.match(receive, /await apiPut\(`\/api\/retail\/products\/\$\{editingId\}`, payload\);/);
  assert.match(receive, /await apiPost\("\/api\/retail\/products", payload\);/);
  // The full row is fetched before editing (light list rows
  // must never blank fields the popup does not show).
  assert.match(receive, /apiGet<\{ product: RetailProductRow \}>\(\s*\n?\s*`\/api\/retail\/products\/\$\{row\.id\}`,\s*\n?\s*\)/);
  // Rates are first-class fields in the popup.
  assert.match(receive, /aria-label="Cost price"/);
  assert.match(receive, /aria-label="Retail price"/);
});

test("GRN popup: Default Discount field — same field as the Products form, rides the same draft", () => {
  // (owner Jan 2, 2027) The popup must carry the product's
  // standing Default Discount exactly like Products add/edit:
  // an Rs / % type select + a value input bound to the SAME
  // draft keys the catalog form binds, so productToDraft
  // pre-fills it, validateProductDraft checks it and
  // buildProductPayload saves it — no second storage.
  const popupBody = receive.slice(receive.indexOf("function ProductDefinitionPopup"));
  const popupOwn = popupBody.slice(0, popupBody.indexOf("const COLS_STORAGE_KEY"));
  assert.match(popupOwn, /Default Discount/);
  assert.match(popupOwn, /aria-label="Default Discount type"/);
  assert.match(popupOwn, /aria-label="Default Discount"/);
  assert.match(popupOwn, /value=\{draft\.defaultDiscountType\}/);
  assert.match(popupOwn, /value=\{draft\.defaultDiscountValue\}/);
  assert.match(popupOwn, /<option value="flat">Rs<\/option>/);
  assert.match(popupOwn, /<option value="percent">%<\/option>/);
  assert.match(popupOwn, /fieldErrors\.defaultDiscountValue/);
  // The catalog machinery carries the field end to end.
  const catalog = readFileSync(new URL("./retail-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /defaultDiscountType:\s*\n?\s*p\.default_discount\?\.type === "percent_off"/);
  assert.match(catalog, /defaultDiscount: \(\(\) => \{/);
});

test("rate edit → save payload carries the NEW rate and preserves everything else", () => {
  const row = {
    id: "p1",
    sku: "2001",
    barcode: "100000",
    name: "Sultan Banaspati Ghee 1kg",
    brand: "Sultan",
    category: "Ghee",
    department_id: null,
    is_sellable: true,
    cost_paisa: 90000,
    retail_price_paisa: 100000,
    wholesale_price_paisa: 95000,
    base_unit: "piece",
    low_stock_alert: null,
    shelf_life_days: null,
    photo_url: null,
    is_active: true,
    product_type: "standard",
    default_discount_percent: null,
    default_discount_value_paisa: null,
    line_item_id: null,
    subcategory_id: null,
    product_group_id: null,
    supplier_id: null,
    tax_code: null,
    purchase_tax_percent: null,
    purchase_tax_basis: null,
    sales_tax_mode: "inherit",
    sales_tax_percent: null,
    sales_tax_value_paisa: null,
    units: [
      {
        id: "u1",
        product_id: "p1",
        unit_name: "Carton",
        factor_to_base: "12",
        barcode: "100012",
        retail_price_paisa: 1150000,
        wholesale_price_paisa: null,
        cost_paisa: null,
        parent_unit_id: null,
        sort_order: 0,
      },
    ],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as RetailProductRow;

  const draft = productToDraft(row);
  // The owner's exact move: change only the rates.
  draft.costPrice = "950";
  draft.retailPrice = "1100";
  assert.deepEqual(validateProductDraft(draft), {});
  const payload = buildProductPayload(draft) as unknown as Record<string, unknown>;
  assert.equal(payload.costPrice, "950", "new cost rides the save");
  assert.equal(payload.retailPrice, "1100", "new retail rate rides the save");
  assert.equal(payload.name, "Sultan Banaspati Ghee 1kg");
  assert.equal(payload.sku, "2001");
  // Untouched definition data (pack units) survives the
  // round trip — the popup can never wipe what it does not show.
  const units = payload.units as Array<Record<string, unknown>>;
  assert.equal(units.length, 1);
  assert.equal(units[0].name, "Carton");
  assert.equal(units[0].factorToBase, 12);
});

// ---------- (4) Payment Mode defaults to Credit ------------

test("Add Purchase: Payment Mode opens on Credit every time, still changeable", () => {
  // Fresh open: the state itself starts on Credit.
  assert.match(receive, /const \[paymentMode, setPaymentMode\] = useState\("credit"\);/);
  // After a save/hold the form reset restores Credit too —
  // every new purchase starts the same way.
  assert.match(receive, /setPaymentMode\("credit"\);/);
  assert.ok(!/setPaymentMode\(""\);/.test(receive), "no reset back to blank remains");
  // The cashier can still change it — the select and its
  // options are untouched, and the payload carries the pick.
  assert.match(receive, /<option value="cash">Cash<\/option>\s*\n?\s*<option value="credit">Credit<\/option>/);
  assert.match(receive, /paymentMode: paymentMode \|\| null,/);
});

// ---------- (2) Products search at the very top -------------

test("Products: the search bar is the first element of the list, chips + filters below", () => {
  const searchIdx = catalog.indexOf('aria-label="Search products"');
  const chipsIdx = catalog.indexOf("<CategoryChipBar");
  const filterIdx = catalog.indexOf("<PremiumFilterBar");
  assert.ok(searchIdx > -1, "search input exists");
  assert.ok(chipsIdx > -1 && filterIdx > -1, "chips + filter bar exist");
  assert.ok(searchIdx < chipsIdx, "search sits ABOVE the category chips");
  assert.ok(searchIdx < filterIdx, "search sits ABOVE the filter bar");
  // Exactly one search input — the old one below the chips
  // was moved, not copied.
  assert.equal(catalog.split('aria-label="Search products"').length - 1, 1);
  // The screen opens ready to type in it.
  assert.match(catalog, /aria-label="Search products"\s*\n?\s*autoFocus/);
});
