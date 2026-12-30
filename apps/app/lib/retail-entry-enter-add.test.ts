// Dec 2, 2026 — owner order (live cashcarry Classic), the
// Candela entry flow, superseding the Nov 28 "Enter adds at
// once" flow and the Nov 29 read-only Price readout:
//
//   1. "Price ki EK hi field ho" — ONE price field; the T1
//      Amt Rs sell-by-amount box is gone from the entry row
//      (and from the Cards line card — Classic = Cards parity).
//   2. "Price field sirf tab ON hoti hai jab WHOLESALE select
//      ho" — the Price field is editable ONLY in Wholesale;
//      the cashier types the price manually and it rides the
//      add as the line's rate override (same gates as the
//      grid's Rate cell).
//   3. "Retail par price nahi likhni parti" — in Retail the
//      Price field is a read-only readout; the default price
//      applies automatically.
//   4. "Item barcode aur search-name wali field EK hi kar do" —
//      ONE entry field: barcode scan, typed code and name
//      search all live in it.
//   5. Flow: item selected → type qty → (Wholesale: type
//      price) → Enter → item added, focus back to the entry
//      field. "Candela mein aisay kaam hota hai."
//      (Dec 2 ~22:42 refinement, owner on live: in Retail ONE
//      Enter now ADDS the resolved item directly — "item list
//      wo item to ana chahye" — then the landing focuses the
//      quantity. Dec 3 ~01:24 correction: the landing is the
//      ENTRY QTY field after the search bar (Plus grows the
//      added line, Enter commits + returns to the search bar),
//      superseding the Dec 2 grid-QTY landing. Dec 3 ~01:27
//      Wholesale sequence: F7 → Price → Enter → Qty → Enter →
//      search bar → Enter adds at the pre-set price + qty;
//      with no pending price Wholesale still selects → Qty →
//      Price → Enter.)
//      (Dec 3 ~18:22, owner correction — supersedes the
//      quantity landings AND Plus-increment): after an add the
//      cursor returns to the SEARCH BAR and the entry QTY
//      resets to 1; Plus only toggles focus search <-> entry
//      QTY and never increments — quantity is typed manually.
//      (Dec 3 ~20:58, owner correction — supersedes the
//      just-added commit semantics of the 18:22 ship): the
//      entry QTY is a PRE-ADD pending quantity ONLY — type the
//      quantity first, then search/scan + Enter adds the item
//      below at exactly that quantity. Typing in the entry
//      QTY after an add NEVER changes the added line; it only
//      sets the next item's pending quantity. Added lines are
//      edited in the grid QTY cell only.
//   6. Dec 2 ~17:23 refinement: "Barcode or search name wali
//      field ab ak e hogi, usi par jay minus sy focus" — the
//      Minus key focuses that single merged field (toggle with
//      Cash Paid as before).
//
// Floating-price products keep the T1 User Price popup: in
// Retail it always pops; in Wholesale a typed price satisfies
// it, an untouched price still pops.
//
// Dec 2 ~19:22 (one-price wholesale, owner: "whole sale pr price
// ni change krni product ki ....product ki price ab ak e hogi
// wholesale pr jany pr price m ab ham khud likhyn gy price"):
// the product has ONE price — the Wholesale Price field is gone
// from the product form, counter pricing no longer reads
// wholesale_price_paisa (resolveUnitPricePaisa resolves the
// retail price for both rates), and the Wholesale entry price
// field starts EMPTY: the cashier MUST type the price (empty
// Enter adds nothing, hint shown). A locked price (flag OFF /
// no right) stays a read-only readout of the product's one
// price and Qty Enter adds at it. Add-ons the same evening:
// the search field is half width + a little taller (34px) with
// Qty/Price/Return beside it; the QTY fields are number inputs
// with always-visible spinner arrows (uncontrolled, so ".25"
// still types); switching to Wholesale with an item selected
// moves the cursor to the Price field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// --- One entry field; Enter selects --------------------------------
test("one merged entry field; Enter adds the item in Retail, selects it in Wholesale (exact code → name match → scale)", () => {
  assert.ok(
    classic.includes('placeholder="Scan barcode or search by name"'),
    "the single entry field carries the merged placeholder",
  );
  assert.ok(
    !classic.includes('placeholder="Scan or type barcode"') &&
      !classic.includes('placeholder="Name or code"'),
    "the old two fields (Barcode + Name/Code) are merged into one (Dec 2 order)",
  );
  assert.ok(
    classic.includes(
      'aria-label="Barcode or name — scan, type a code or search by name, Enter adds the item"',
    ),
    "the merged field keeps the \"Barcode\" aria-label prefix the minus/End key rules read",
  );
  assert.ok(
    classic.includes("const resolveEntryText = () => {") &&
      classic.includes("const pickEntry = ("),
    "Enter resolves then SELECTS (exact code → highlighted name match → scale layout)",
  );
  assert.ok(
    classic.includes("pickEntry(p, null, entryCodeFor(p));"),
    "a dropdown pick selects the item and moves to Qty (Dec 2 flow)",
  );
  assert.ok(
    classic.includes("if (onEntrySubmit(code, pickQty, null)) {"),
    "a scale barcode (no product row) still adds directly with its parsed weight — the one direct-add exception (Dec 25: the fallback passes the pre-typed pending qty; addByCode ignores it for scale barcodes)",
  );
  assert.ok(
    !classic.includes("const tryAdd = (") &&
      !classic.includes("boundLine") &&
      !classic.includes("bindNextAddRef") &&
      !classic.includes("entryLineKey"),
    "the Nov 28 enter-adds + bound-line machinery is gone (superseded Dec 2)",
  );
});

// --- One price field; Wholesale ON, Retail read-only ---------------
test("one price field: editable only in Wholesale, read-only readout in Retail", () => {
  assert.ok(
    !classic.includes('aria-label="Amount in rupees for the just-added item') &&
      !classic.includes("onSetLineAmount?.("),
    "the T1 Amt Rs sell-by-amount field is gone from the entry row (\"Price ki EK hi field ho\")",
  );
  assert.ok(
    !counterApp.includes("LineAmountInput"),
    "the Cards per-line Amt Rs input is gone too (Classic = Cards parity); setLineAmount support stays",
  );
  assert.ok(
    classic.includes('rateMode === "wholesale" &&') &&
      classic.includes("const priceEditable ="),
    "the Price field is ON only in Wholesale (owner order)",
  );
  assert.ok(
    classic.includes("entryPick.product.allow_price_change !== false && canEditPrice"),
    "even in Wholesale the standing gates apply (Allow price change flag + price-edit right), same as the grid's Rate cell",
  );
  assert.ok(
    classic.includes("readOnly={!priceEditable}"),
    "Retail (or a locked price) keeps the Price field read-only — the default price applies automatically",
  );
  assert.ok(
    classic.includes('if (rateMode === "wholesale" && entryPriceText !== null) {'),
    "a typed price rides the add ONLY in Wholesale; Retail never sends a price from the entry row",
  );
  assert.ok(
    classic.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)"),
    "the add commits the selected item at the typed qty (and the typed Wholesale price as the rate override)",
  );
  assert.ok(
    classic.includes("priceFor(entryPick.product, entryPick.unit, pickQty).unitPricePaisa"),
    "the readout shows the counter's own priceFor rate at the typed qty (customer/branch/tier aware)",
  );
  assert.ok(
    counterApp.includes("setPendingFloating({ product, unit, qty, fromScale });"),
    "a floating-price add with no typed price still parks in the User Price popup (Retail always pops)",
  );
});

// --- Flow: select → qty → (price) → Enter adds ----------------------
test("flow: Qty Enter moves to Price in Wholesale, adds in Retail; focus returns to the entry field", () => {
  const qtyBlock = classic.slice(
    classic.indexOf("const onQtyKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = ("),
  );
  assert.ok(
    qtyBlock.includes("if (priceEditable) {") &&
      qtyBlock.includes("priceRef.current?.focus();") &&
      qtyBlock.includes("addPick();"),
    "Qty Enter: Wholesale → Price field; Retail → add at the default price",
  );
  const priceBlock = classic.slice(
    classic.indexOf("const onPriceKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = (") + 900,
  );
  assert.ok(
    priceBlock.includes("if (entryPick) addPick();"),
    "Price Enter commits the add (the flow's final Enter)",
  );
  const addBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const commitPick = (") + 2400,
  );
  assert.ok(
    addBlock.includes("setEntryPick(null);") &&
      addBlock.includes("pendingPostAddRef.current = Date.now();"),
    "after the add the selection clears and the post-add focus return is stamped (Dec 3 ~18:22: the cursor returns to the SEARCH BAR, never the entry QTY)",
  );
  assert.ok(
    classic.includes("if (prev > 0 && lines.length === 0) {") &&
      classic.includes("if (entryPick) setEntryPick(null);"),
    "an emptied bill (sale done / Clear Bill) drops a pending selection AND resets the pending quantity — neither leaks into the next bill (Dec 3 ~20:58)",
  );
  // Tab order: Entry → Qty → Price (DOM order).
  const iEntry = classic.indexOf('aria-label="Barcode or name — scan, type a code or search by name, Enter adds the item"');
  const iQty = classic.indexOf('aria-label="Quantity of the next item — type it first, then search and press Enter to add"');
  const iPrice = classic.indexOf('"Price of the selected item — set automatically in Retail"');
  assert.ok(
    iEntry !== -1 && iQty !== -1 && iPrice !== -1 &&
      iEntry < iQty && iQty < iPrice,
    "entry fields keep the Entry → Qty → Price tab order",
  );
});

// --- Entry-field Enter with a pick set commits it (Dec 2, owner
// live report "enter dbaya h ni hua nechy list m show") ------------
test("entry-field Enter with a pick set commits the pick instead of silently re-selecting", () => {
  const entryBlock = classic.slice(
    classic.indexOf("const onEntryKeyDown = ("),
    classic.indexOf("const onQtyKeyDown = ("),
  );
  assert.ok(
    entryBlock.includes("if (entryPick) {") &&
      entryBlock.includes("addPick();") &&
      entryBlock.includes("resolveEntryText();"),
    "Enter in the entry field adds an already-selected item (Wholesale → Price first, like Qty Enter); with no pick it still resolves/selects — Enter→Enter always adds",
  );
  assert.ok(
    entryBlock.indexOf("if (entryPick) {") <
      entryBlock.indexOf("resolveEntryText();"),
    "the pick-commit runs BEFORE the resolve — a pending selection is never silently re-selected",
  );
});

// --- One-price wholesale (Dec 2 ~19:22) ------------------------------
test("one-price wholesale: price field starts empty, typed price required, no auto wholesale rate", () => {
  assert.ok(
    classic.includes("priceEditable\n                  ? \"\"\n                  : pickRatePaisa !== null") ||
      classic.includes('priceEditable\n                  ? ""'),
    "Wholesale + editable: the Price field starts EMPTY (no pre-filled wholesale rate)",
  );
  assert.ok(
    classic.includes('placeholder={priceEditable ? "Type price" : "—"}'),
    "the empty Wholesale price field carries the Type price hint",
  );
  const addBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const commitPick = (") + 1600,
  );
  assert.ok(
    addBlock.includes("pick.product.floating_price !== true") &&
      addBlock.includes('setEntryError("Type the wholesale price, then press Enter.");') &&
      addBlock.includes("priceRef.current?.focus();"),
    "Wholesale Enter with an empty/invalid price adds nothing — hint shown, stay in the field (floating-price exempt: its popup still asks)",
  );
  assert.ok(
    addBlock.includes("pricePaisa = parsed;") &&
      !addBlock.includes("parsed !== pickRatePaisa"),
    "the typed Wholesale price always rides the add as the line's rate override (no 'normal wholesale rate' to equal)",
  );
  const sale = read("./retail-sale.ts");
  assert.ok(
    sale.includes("void rateType; // one price per product (Dec 2)") &&
      sale.includes("return product.retail_price_paisa;"),
    "counter pricing no longer reads wholesale_price_paisa — wholesale resolves the product's one (retail) price (client + server share the chokepoint)",
  );
  assert.ok(
    counterApp.includes(
      "pricePaisa: netUnitPriceAfterDefaultDiscount(\n          product.retail_price_paisa,\n          dd,",
    ),
    "the Cards hero price shows the one product price in both rate modes (net of the item's Default Discount — owner Dec 6: the discount is dynamic software-wide)",
  );
  const form = read("../app/retail/products/ProductsCatalog.tsx");
  assert.ok(
    !form.includes('label="Wholesale Price"') &&
      !form.includes('aria-label="Wholesale Price"') &&
      !form.includes('aria-label="Unit wholesale price"'),
    "the product form has no Wholesale Price field (product or pack size) — one price per product",
  );
  const catalog = read("./retail-catalog.ts");
  assert.ok(
    catalog.includes('wholesalePrice: "",') &&
      !catalog.includes("wholesalePrice: rupees(p.wholesale_price_paisa)"),
    "edit-mode pre-fill of wholesale price is gone with the field (the draft field stays for the CSV import column only)",
  );
});

// --- Entry-row add-ons (Dec 2 ~19:23–19:25) ---------------------------
test("entry row: search half width + taller, QTY arrows visible, Wholesale focus to search bar", () => {
  assert.ok(
    classic.includes("height: 40, minHeight: 40") &&
      !classic.includes("height: 34, minHeight: 34"),
    "the search field stands 40px tall (Dec 3 owner order: \"search field ki height thori c or bre honi chahye\" — was 34px; Qty/Price/readout/Hold/Return match at 40px)",
  );
  assert.ok(
    classic.includes('className="block h-[40px] min-w-0 shrink-0 truncate') &&
      classic.includes("style={{ width: 200 }}") &&
      classic.includes("const entrySpacerWidth = Math.max(") &&
      classic.includes("style={{ width: entrySpacerWidth }}"),
    "the selected-item readout is a fixed 200px ending at the grid's DISC column — a trailing spacer (railWidth + DISC offset, computed from the visible columns) absorbs the rail-side width so Hold/Return sit right after it (Dec 2 ~21:46 add-on)",
  );
  assert.ok(
    classic.includes('type="number"') &&
      classic.includes('step="any"') &&
      classic.includes("defaultValue=\"1\"") &&
      classic.includes("[&::-webkit-inner-spin-button]:opacity-100"),
    "the entry QTY is a number input with always-visible native spinner arrows, uncontrolled so '.25' still types (T1 A3)",
  );
  assert.ok(
    classic.includes("const resetEntryQty = () => {") &&
      classic.includes("qtyRef.current.value = \"1\";"),
    "qty resets write both the mirrored state and the uncontrolled DOM value",
  );
  const gridBlock = classic.slice(
    classic.indexOf("function GridQtyInput({"),
    // (Dec 3) The allowNegative prop + comments lengthened the
    // cell header — the input sits further down now.
    classic.indexOf("function GridQtyInput({") + 2200,
  );
  assert.ok(
    gridBlock.includes('type="text"') &&
      gridBlock.includes("isQtyTextAllowed") &&
      gridBlock.includes("text ?? String(qty)"),
    "the grid QTY cell is a text input whose raw text the component owns while focused, guarded to 3 decimals (Dec 30, 2026 — owner video: the number input's resync overwrote a mid-typing 0.25 with the earlier 0.2 commit; the Dec 2 native-arrow arrangement for the GRID cell is superseded by that bug, the entry QTY keeps its arrows above)",
  );
  assert.ok(
    counterApp.includes("Decrease quantity for") &&
      counterApp.includes("Increase quantity for"),
    "Cards line qty already carries visible −/+ steppers — no native arrows needed there",
  );
  assert.ok(
    !classic.includes('prev !== "wholesale" && rateMode === "wholesale" && entryPick && priceEditable'),
    "switching to Wholesale no longer parks the cursor in the Price field (Dec 8 ~19:45 owner F7 flow — the search bar is first; attach never steals focus)",
  );
});

// --- Minus focuses the single merged field (Dec 2 ~17:23) -----------
test("minus key focuses the single merged entry field", () => {
  assert.ok(
    classic.includes("active === entryRef.current"),
    "the Classic minus cycle toggles entryRef (now the merged field) ↔ Cash Paid",
  );
  assert.ok(
    counterApp.includes('activeLabel.startsWith("Barcode")'),
    "the resolver still reads the merged field as the Barcode field (\"Barcode\" aria-label prefix) — hyphen typing is never hijacked",
  );
  assert.ok(
    counterApp.includes('activeLabel.startsWith("Quantity of the")'),
    "the + key rule follows the Qty field by its \"Quantity of the\" aria-label prefix (\"Quantity of the next item …\" since Dec 3 ~20:58)",
  );
});

// --- Grid editing + merge rule unchanged ---------------------------
test("grid line editing and the merge rule are unchanged", () => {
  assert.ok(
    classic.includes("onQty={(n) => onSetLineQty(line.key, n)}") &&
      // (Dec 3, owner order) Sale-line qty cells accept a
      // negative qty (a return line on the bill); T6 return
      // cells stay positive-only. 0 still removes on blur.
      classic.includes(
        "if (Number.isFinite(n) && (allowNegative ? n !== 0 : n > 0)) onQty(n);",
      ) &&
      classic.includes("allowNegative\n                    />") &&
      classic.includes("onSetLinePriceOverride(line.key, e.target.value)"),
    "grid lines stay directly editable (qty via GridQtyInput — raw text while focused; sale lines accept a typed minus = return line, 0 removes on blur; rate unchanged)",
  );
  assert.ok(
    counterApp.includes('if (trimmed === "") {') &&
      counterApp.includes("priceOverridePaisa: null"),
    "blank in the grid's Rate box clears the override — the line falls back to the normal price",
  );
  assert.ok(
    counterApp.includes(
      "product.allow_price_change === false && product.floating_price !== true",
    ),
    "Allow price change OFF ignores any rate override at the add funnel (T1: a floating-price product's REQUIRED entered price is the one exception) — the Wholesale typed price passes through this same gate",
  );
  assert.ok(
    classic.includes("product?.floating_price !== true"),
    "the grid Rate cell is locked when the product's Allow price change flag is OFF (Candela: \"You are not allowed to change the price of this product\") — T1: a floating-price product's cell stays editable, its price is required",
  );
  const saleStore = read("./retail-sale-store.ts");
  assert.ok(
    saleStore.includes("does not allow a price change — remove its changed price and try again."),
    "the sale transaction refuses a price override server-side for a flag-OFF product (a direct API call cannot dodge it)",
  );
  assert.ok(
    counterApp.includes("const merged = addBillLine(prev, incoming, { separatePerScan });"),
    "the tally merge rule (same product + same rate merges, qty grows) stands — 190 (Candela D13) only adds the tenant's separate-line-per-scan switch, OFF by default",
  );
  assert.ok(
    !counterApp.includes("pickEntry") &&
      !counterApp.includes("entryPick"),
    "the select-then-add flow is Classic's entry row; Cards keeps its one-field add (Enter adds at qty 1) with the per-line Price input as its rate surface",
  );
});

// --- Enter-add hardening (Dec 2 ~21:43, owner live report:
// "product add krta hu list m product ni araha or enter krty e
// search b khali ni hota likha e rhta") ------------------------------
test("select clears the search text at once; Enter commits a pending pick from outside the entry row", () => {
  const pickBlock = classic.slice(
    classic.indexOf("const pickEntry = ("),
    classic.indexOf("const pickEntry = (") + 1100,
  );
  assert.ok(
    pickBlock.includes('onSearchChange("");'),
    "pickEntry clears the search field at SELECT time — the typed text never lingers while Qty/Price are set (the pending pick lives in entryPick; the readout shows it)",
  );
  assert.ok(
    classic.includes("const inCustomerSearch =") &&
      classic.includes("customerResults.length === 0") &&
      classic.includes('tag === "INPUT"') &&
      classic.includes('tag === "BUTTON"'),
    "a window Enter listener commits the pending pick when focus is outside the entry row (body/readout/grid) — field Enters and button clicks keep their own behaviour; the customer search keeps its attach-Enter whenever it has a result",
  );
  const commitBlock = classic.slice(
    classic.indexOf("const inCustomerSearch ="),
    classic.indexOf("const inCustomerSearch =") + 900,
  );
  assert.ok(
    commitBlock.includes("addPick();") &&
      commitBlock.includes("priceRef.current?.focus();"),
    "the outside-row Enter commits exactly like Qty Enter (Retail adds; Wholesale goes to Price first)",
  );
  assert.ok(
    classic.includes("billSearchOpen ||\n        recentBillsOpen ||\n        customerFormOpen ||\n        deleteRowOpen ||\n        productListOpen ||\n        openPanel !== null"),
    "the outside-row Enter carries the same popup guards as the F9 listener — a pick never commits behind a popup/panel",
  );
});

// --- Plus never increments (Dec 3 ~18:22, owner correction —
// supersedes the Dec 2 ~21:56 "plus sy quantity increase honi
// chahye" rule): Plus only toggles focus search bar <-> entry
// QTY; quantity is typed manually. ------------------------------
test("plus never increments: no + handler in the entry QTY or grid QTY; the global + is the focus toggle", () => {
  const qtyBlock = classic.slice(
    classic.indexOf("const onQtyKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = ("),
  );
  assert.ok(
    !qtyBlock.includes('e.key === "+"') &&
      !qtyBlock.includes("pickQty + 1") &&
      !qtyBlock.includes("line.qty + 1"),
    "+ in the entry QTY field does NOT grow the pending quantity — the local + branch is gone, the global toggle handles the key",
  );
  const gridQtyBlock = classic.slice(
    classic.indexOf("function GridQtyInput({"),
    classic.indexOf("function GridQtyInput({") + 2600,
  );
  assert.ok(
    !gridQtyBlock.includes('e.key === "+"') &&
      !gridQtyBlock.includes("onQty(next);"),
    "+ inside the grid QTY cell does NOT grow that line — the global toggle moves focus to the entry QTY instead",
  );
  const resolver = read("./retail-classic-print.ts");
  assert.ok(
    resolver.includes('return "plus-focus";') &&
      !resolver.includes('return "qty-plus";'),
    "the global + resolves to plus-focus (the search <-> entry QTY toggle) — the old qty-plus increment action is gone",
  );
  assert.ok(
    counterApp.includes('if (action === "plus-focus") {') &&
      !counterApp.includes("target.qty + 1"),
    "CounterApp routes + to the focus signal and never grows a line",
  );
});

// --- Post-add focus + pending-only entry QTY (Dec 3 ~18:22
// supersedes the Dec 2 ~22:11 grid landing and the Dec 3
// ~01:24 entry-QTY landing; Dec 3 ~20:58 supersedes the
// just-added commit semantics): after an add the cursor
// returns to the SEARCH BAR and the entry QTY resets to 1.
// Plus toggles search <-> entry QTY. The entry QTY is a
// PRE-ADD pending quantity only — typing there after an add
// never changes the added line.
test("after the add, focus returns to the SEARCH BAR; Plus toggles to the entry QTY; the entry QTY is pending-only", () => {
  const postAddBlock = classic.slice(
    classic.indexOf("if (!pendingPostAddRef.current) return;"),
    classic.indexOf("if (!pendingPostAddRef.current) return;") + 700,
  );
  assert.ok(
    classic.includes("const pendingPostAddRef = useRef(0);") &&
      postAddBlock.includes("onSelectLine(lastLine.key);") &&
      postAddBlock.includes("entryRef.current?.focus();") &&
      !postAddBlock.includes("qtyRef.current?.focus();"),
    "the post-add effect selects the added (last) line and puts the cursor on the SEARCH BAR — never the entry QTY (Dec 3 ~18:22)",
  );
  const commitBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const addPick = () => {"),
  );
  assert.ok(
    commitBlock.includes("resetEntryQty();") &&
      commitBlock.includes("pendingPostAddRef.current = Date.now();"),
    "the add resets the entry QTY to 1 (the next item's pending quantity) and stamps the post-add focus return — no quantity landing",
  );
  const plusBlock = classic.slice(
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;"),
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;") + 1300,
  );
  assert.ok(
    plusBlock.includes("document.activeElement === qtyRef.current") &&
      plusBlock.includes("entryRef.current?.focus();") &&
      plusBlock.includes("qtyRef.current?.focus();") &&
      plusBlock.includes("qtyRef.current?.select();") &&
      !plusBlock.includes("editLine") &&
      !plusBlock.includes("setEntryQtyText("),
    "Plus toggle: from the entry QTY it returns to the search bar; from anywhere else it lands on the entry QTY (text selected) showing the PENDING quantity — it no longer loads the added line's qty (Dec 3 ~20:58)",
  );
  const qtyBlock = classic.slice(
    classic.indexOf("const onQtyKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = ("),
  );
  assert.ok(
    qtyBlock.includes("if (!entryPick) {") &&
      qtyBlock.includes("entryRef.current?.focus();") &&
      !qtyBlock.includes("onSetLineQty"),
    "Enter in the entry QTY with no pick keeps the typed quantity PENDING for the next add and returns to the search bar — it never writes to an added line (Dec 3 ~20:58)",
  );
  assert.ok(
    !classic.includes("const justAddedLineKeyRef") &&
      !classic.includes("justAddedLineKeyRef.current") &&
      !classic.includes("endJustAddedEdit") &&
      !classic.includes("pendingJustAddedRef"),
    "the just-added edit machinery is gone entirely (Dec 3 ~20:58) — no arming, no blur commit, no line write from the entry QTY",
  );
  const qtyInputBlock = classic.slice(
    classic.indexOf('aria-label="Quantity of the next item') - 700,
    classic.indexOf('aria-label="Quantity of the next item'),
  );
  assert.ok(
    !qtyInputBlock.includes("onBlur"),
    "the entry QTY input has no blur commit — a typed pending quantity simply stays standing in the field",
  );
  const gridQtyBlock = classic.slice(
    classic.indexOf("function GridQtyInput({"),
    // (Dec 3) The allowNegative prop + Minus branch lengthened
    // the cell — the Plus branch sits further down now.
    classic.indexOf("function GridQtyInput({") + 3600,
  );
  assert.ok(
    gridQtyBlock.includes('e.key === "Enter"') &&
      gridQtyBlock.includes("onEnter?.();") &&
      classic.includes("onEnter={() => entryRef.current?.focus()}"),
    "Enter in the grid QTY cell returns to the entry field (scanner-ready) — add → qty → Enter → next item",
  );
  assert.ok(
    classic.includes("Date.now() - pendingPostAddRef.current < 3000"),
    "the post-add focus return is timestamp-guarded — a cancelled floating-price popup cannot steal focus on a much later lines change",
  );
});

// --- Pending-only entry QTY (Dec 3 ~20:58, owner correction:
// "quantity ham ny phly jo likhi manual wohi item m ajay gi
// nechy") — type the quantity FIRST, then search/scan +
// Enter adds the item below at exactly that quantity; after
// the add, typing a new quantity sets the NEXT item's pending
// quantity and leaves the added line untouched. --------------
test("entry QTY is pre-add pending only: pre-typed qty is the added qty; post-add typing never changes the added line", () => {
  const pickBlock = classic.slice(
    classic.indexOf("const pickEntry = ("),
    classic.indexOf("const commitPick = ("),
  );
  assert.ok(
    !pickBlock.includes("resetEntryQty();") &&
      pickBlock.includes("qtyRef.current?.focus();") &&
      pickBlock.includes("qtyRef.current?.select();"),
    "a pick (dropdown click / Wholesale select) keeps the pre-typed pending quantity standing — the item is added at the quantity typed first (Dec 3 ~20:58)",
  );
  assert.ok(
    classic.includes("const pickQty = (() => {") &&
      classic.includes("Number(entryQtyText)"),
    "the add quantity derives from the entry QTY text (the pending quantity), defaulting to 1 when empty/invalid",
  );
  const commitBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const addPick = () => {"),
  );
  assert.ok(
    commitBlock.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)") &&
      commitBlock.indexOf("onEntrySubmit(pick.code, pickQty, pricePaisa)") <
        commitBlock.indexOf("resetEntryQty();"),
    "type 5 in entry QTY → search → Enter: the item is added at qty 5 (pickQty read before the post-add reset to 1)",
  );
  const qtyBlock = classic.slice(
    classic.indexOf("const onQtyKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = ("),
  );
  const plusBlock = classic.slice(
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;"),
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;") + 1300,
  );
  assert.ok(
    !qtyBlock.includes("onSetLineQty") &&
      !plusBlock.includes("onSetLineQty") &&
      !commitBlock.includes("onSetLineQty"),
    "after the add, typing 3 in entry QTY leaves the added line at 5 — no entry-QTY path writes to an existing line; the 3 is the next item's pending quantity (grid QTY cell edits added lines)",
  );
});

// --- Single-Enter add (Dec 2 ~22:42, owner on live: "enter
// krny sy abe b item list m wo item ni aya quantity pr to chla
// gya thk h but item list wo item to ana chahye") ---------------
test("one Enter adds in Retail (exact code + highlighted match); Wholesale still selects; floating popup preserved", () => {
  const resolveBlock = classic.slice(
    classic.indexOf("const resolveEntryText = () => {"),
    classic.indexOf("const submitEntryForm = () => {"),
  );
  assert.ok(
    resolveBlock.includes("commitPick(pick);") &&
      resolveBlock.includes(
        "commitPick({ code: entryCodeFor(target), product: target, unit: null });",
      ),
    "Retail: the entry Enter ADDS the just-resolved item in the same keystroke — exact typed code AND highlighted name match both commit (one Enter = the item in the list)",
  );
  assert.ok(
    !resolveBlock.includes("wholesaleAddsNow") &&
      resolveBlock.includes('if (rateMode === "wholesale") {') &&
      resolveBlock.includes("pickEntry(pick.product, pick.unit, pick.code);") &&
      resolveBlock.includes("pickEntry(target, null, entryCodeFor(target));"),
    "Wholesale (Dec 8 ~19:45 owner F7 flow): the search Enter only SELECTS — exact code AND highlighted name match — and moves to Qty; it never adds straight from the search bar, whatever price text is standing",
  );
  assert.ok(
    resolveBlock.includes("onEntryLookupRemote(code)") &&
      resolveBlock.includes("pickEntry(hit.product, hit.unit, code, hit.qty);"),
    "Wholesale + a code never fetched: the server lookup resolves WITHOUT adding and SELECTS it into Qty -> Price (scale weight rides as the pending qty)",
  );
  assert.ok(
    resolveBlock.includes("const target = nameMatches[highlight] ?? null;"),
    "the name path commits the HIGHLIGHTED match — ArrowDown/Up still move the highlight, so Enter adds the 2nd/3rd match when arrowed to it",
  );
  assert.ok(
    classic.includes("const commitPick = (pick: {") &&
      classic.includes("const addPick = () => {\n    if (entryPick) commitPick(entryPick);\n  };"),
    "the commit takes the pick as a parameter (entryPick state cannot be read in the same keystroke); addPick is its pending-pick form for the Qty/Price/outside-row Enters",
  );
  const commitBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const addPick = () => {"),
  );
  assert.ok(
    commitBlock.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)") &&
      commitBlock.includes("pendingPostAddRef.current = Date.now();"),
    "the single-Enter add rides the same onEntrySubmit funnel at the pending QTY (default 1) and stamps the post-add focus return (Dec 3 ~18:22: focus returns to the SEARCH BAR, never the entry QTY)",
  );
  assert.ok(
    counterApp.includes("setPendingFloating({ product, unit, qty, fromScale });"),
    "a floating-price item still parks in the User Price popup on the add attempt (Retail single-Enter included) — the funnel is shared",
  );
});

// --- F7 → Wholesale + Price cursor (Dec 2 ~23:28, owner: "f7 sy
// whole sale select ho k price field m cursor jana chahye") -----
test("F7 (and the header toggle) moves the cursor to the item SEARCH BAR in every case (Dec 8 ~19:45 owner flow)", () => {
  assert.ok(
    counterApp.includes("const [rateFocusSignal, setRateFocusSignal] = useState(0);") &&
      counterApp.includes("const userChangeRateMode = (next: RetailCounterRate) => {") &&
      counterApp.includes("setRateFocusSignal((s) => s + 1);"),
    "a USER rate switch bumps rateFocusSignal (CounterApp owns the signal, like F4's customerFocusSignal)",
  );
  assert.ok(
    counterApp.includes(
      'userChangeRateMode(rateModeRef.current === "wholesale" ? "retail" : "wholesale")',
    ),
    "F7 (toggleRateMode) goes through userChangeRateMode — the signal bumps on every F7 press",
  );
  assert.ok(
    counterApp.includes("onRateModeChange={userChangeRateMode}") &&
      counterApp.includes("rateFocusSignal={rateFocusSignal}"),
    "the Classic header toggle is a user switch too (same signal); the signal reaches ClassicCounterView as a prop",
  );
  assert.ok(
    counterApp.includes("changeRateMode(rateForCustomer(c));") &&
      counterApp.includes('changeRateMode("retail");'),
    "customer attach and fresh-bill resets still call changeRateMode directly — they never bump the signal, so focus is never stolen from a scan/search in progress",
  );
  const focusBlock = classic.slice(
    classic.indexOf("const prevRateFocusSignalRef = useRef(rateFocusSignal);"),
    classic.indexOf("const prevRateFocusSignalRef = useRef(rateFocusSignal);") + 700,
  );
  assert.ok(
    focusBlock.includes("if (rateFocusSignal === prevRateFocusSignalRef.current) return;") &&
      focusBlock.includes("entryRef.current?.focus();") &&
      focusBlock.includes('if (rateMode === "wholesale") entryRef.current?.select();') &&
      !focusBlock.includes("priceRef.current?.focus();"),
    "the signal effect (Dec 8 ~19:45): F7 to Wholesale lands the cursor in the item SEARCH BAR (focused+selected), never the Price field; Retail lands in the entry field; no fire on mount (prev-signal ref)",
  );
  assert.ok(
    counterApp.includes("prevCardsRateFocusSignalRef") &&
      counterApp.includes("searchRef.current?.focus();"),
    "Cards parity: the same signal lands the cursor in the Cards search bar",
  );
  assert.ok(
    classic.includes("rateFocusSignal?: number;") &&
      classic.includes("rateFocusSignal = 0,"),
    "the prop is optional with a 0 default — Cards (no entry Price field) never mounts this view, so F7 there just toggles the rate",
  );
});

// --- Wholesale F7 flow (Dec 8 ~19:45, owner: "f7 sy whole
// sale pr jb jain to cursor phly item search bar m jay phr
// enter kryn to quantity phr enter kryn to price .is trha
// krna hai phr enter sy item list m add ho jay ga") —
// supersedes the Dec 3 price-first sequence. -----------------
test("wholesale F7 flow: search -> Enter -> Qty -> Enter -> Price -> Enter adds; price clears per item; Cards parity", () => {
  const qtyBlock = classic.slice(
    classic.indexOf("const onQtyKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = ("),
  );
  assert.ok(
    qtyBlock.includes("if (priceEditable) {") &&
      qtyBlock.includes("priceRef.current?.focus();") &&
      qtyBlock.includes("priceRef.current?.select();") &&
      qtyBlock.includes("addPick();"),
    "Qty Enter with a pick moves to Price (focused+selected) when the price is editable; a locked price (flag OFF / no right) adds at the product price — the cashier is never trapped in a read-only field",
  );
  const priceBlock = classic.slice(
    classic.indexOf("const onPriceKeyDown = ("),
    classic.indexOf("const onPriceKeyDown = (") + 900,
  );
  assert.ok(
    priceBlock.includes("if (entryPick) addPick();") &&
      priceBlock.includes("entryRef.current?.focus();"),
    "Price Enter with a pick ADDS the item; with no pick it returns to the search bar where the sequence starts",
  );
  const commitBlock = classic.slice(
    classic.indexOf("const commitPick = ("),
    classic.indexOf("const addPick = () => {"),
  );
  assert.ok(
    commitBlock.includes("setEntryPriceText(null);") &&
      !commitBlock.includes('if (rateMode !== "wholesale") setEntryPriceText(null);'),
    "the typed wholesale price belongs to THIS item only — it clears on the add, so the next item's Price step starts empty and no stale price can add the next item",
  );
  const entryBlock = classic.slice(
    classic.indexOf("const onEntryKeyDown = ("),
    classic.indexOf("const onQtyKeyDown = ("),
  );
  assert.ok(
    entryBlock.includes('if (rateMode === "wholesale") {') &&
      entryBlock.includes("qtyRef.current?.focus();"),
    "Enter in the search bar with an item already selected moves to QTY (the next step), never straight to Price or an add",
  );
  assert.ok(
    classic.includes('if (rateMode === "retail") setEntryPriceText(null);'),
    "returning to Retail drops any typed price — the Retail readout always shows the product's own price",
  );
  // Cards parity: pending strip, same Enter chain, Esc cancels.
  assert.ok(
    counterApp.includes("cardsWholesalePick") &&
      counterApp.includes("startCardsWholesalePick") &&
      counterApp.includes("commitCardsWholesalePick") &&
      counterApp.includes("cancelCardsWholesalePick"),
    "Cards carries the same Wholesale pending flow (select -> Qty -> Price -> Enter adds, Esc cancels)",
  );
  assert.ok(
    counterApp.includes("onCardsSearchEnter") &&
      counterApp.includes('if (rateMode !== "wholesale") {\n      onSearchEnter();'),
    "Cards search Enter: Retail adds at once (unchanged); Wholesale only selects into the pending strip",
  );
  assert.ok(
    counterApp.includes("lookupByCodeRemote") &&
      counterApp.includes("onEntryLookupRemote={lookupByCodeRemote}"),
    "the lookup-only remote resolve is shared by Classic and Cards — a never-fetched code selects without adding",
  );
});

// --- Visible cursor home (Dec 3 ~21:22, owner: "aya pr
// cursor nzr ay k cursor yaha agya h") — the search bar and
// the entry QTY carry a STRONG focus ring (same emerald
// family, one step stronger than .field-focus) and arrival
// selects the value, so the cashier always sees which field
// holds the cursor. ------------------------------------------
test("search bar + entry QTY show an unmistakable focus ring; arrival selects the value", () => {
  const globals = read("../app/globals.css");
  assert.ok(
    globals.includes(".counter-entry-focus:focus {") &&
      globals.includes("0 0 0 3px var(--brand-ring-strong)") &&
      globals.includes("background-color: var(--brand-chip-bg-on);"),
    "the counter-entry-focus rule: brand border + 3px strong ring + brand tint (globals.css)",
  );
  assert.ok(
    classic.includes("className={`${inputCls} counter-entry-focus min-w-0 flex-1`}"),
    "the search bar carries the strong focus treatment",
  );
  assert.ok(
    classic.includes("className={`${inputCls} counter-entry-focus [&::-webkit-inner-spin-button]:opacity-100"),
    "the entry QTY carries the strong focus treatment",
  );
  const plusBlock = classic.slice(
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;"),
    classic.indexOf("if (plusFocusSignal === prevPlusFocusSignalRef.current) return;") + 2200,
  );
  assert.ok(
    plusBlock.includes("entryRef.current?.focus();") &&
      plusBlock.includes("entryRef.current?.select();") &&
      plusBlock.includes("qtyRef.current?.select();"),
    "Plus arrival selects the value in BOTH fields (QTY -> search selects the search text; search -> QTY selects the pending qty) so typing replaces and the cursor's home is visible",
  );
});

// --- Wholesale button RED when active (Dec 3 ~01:50, owner:
// "wholesale pr button ka colror red kr do") -------------------
test("wholesale rate button is RED when active (Classic + Cards); retail stays green", () => {
  assert.ok(
    classic.includes('value === "wholesale"') &&
      classic.includes("bg-red-600 px-2 py-[3px]"),
    "Classic header toggle: Wholesale active = red (obvious at a glance the bill is wholesale)",
  );
  assert.ok(
    counterApp.includes('value === "wholesale"') &&
      counterApp.includes("bg-red-600 px-3 py-1.5"),
    "Cards rate toggle: Wholesale active = red (Classic = Cards parity)",
  );
  assert.ok(
    classic.includes("bg-grad-primary px-2 py-[3px]") &&
      counterApp.includes("bg-grad-primary px-3 py-1.5"),
    "Retail active keeps the green primary in both views",
  );
});
