// Candela batch C1 (Nov 21 2026) — Candela-structure Classic
// counter layout. Layout only: no migration, schema stays 169,
// no new data fields, no new behaviour. Source/structure
// assertions in the KKR style: each Candela element is pinned
// by a marker in ClassicCounterView.tsx / CounterApp.tsx.
//
// Deviations from the literal task list, measured and decided
// in the build (see fix-notes-nov21.md):
//  - Tender chips, comments boxes, print controls + copies
//    and the receipt-holding strip live in the FULL-WIDTH
//    BOTTOM STRIP under the grid (Candela's own anatomy —
//    the screenshot puts Payment Mode / Comments / Print /
//    Holding there), NOT in the rail: the rail cannot hold
//    them and still fit 1366x768 with no scrolling.
//  - "% Age Allowed" removed outright (no matching field in
//    the customer record; the header now shows the real
//    Credit Limit instead). "Print Balance" toggle + the
//    rail Prev. Bal row removed (Receivable in the header
//    replaces them; the toggle was display-only).
//  - Container offset 12rem -> 10rem (measured slack; the
//    function bar still fits with the PWA banner shown).
//  - C5 (173) WIRED the reserved slots this file pinned as
//    disabled: Return opens the Sales Return panel, Margin /
//    Margin% compute role-gated, Adjustment is an editable
//    input, Additional Comments + copies + receipt type +
//    stickers are wired, holding caps at 2. The tests below
//    assert the C5 behaviour, not the C1 reservations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

// Banner strip (owner report, Nov 22 2026): the tenant/shop name
// duplicated the name already shown in the AppShell top header, so
// the banner carried ONLY Candela's screen title — no <h1>, no
// shopName prop on the view. The strip grew (Nov 22, second owner
// report) into the Classic header row carrying the back arrow,
// LIVE SALE pill and view switcher beside the title.
// (Dec 2 ~22:31, owner order — "live sale wala button hta do ...
// or is bar ki b hmy zrurt nai h ....classic or card ka button
// nechy wali stripe bar m right m lga do"): the whole top bar is
// REMOVED — LIVE SALE pill and "Sale and Return" text with it,
// in Classic and Cards alike. The back arrow now sits at the
// left end of the Bill header strip, the Cards/Classic switcher
// at its right end (ml-auto, after Prev. Bal). In Cards the
// switcher sits at the right end of the slim toolbar.
test("c1 banner: top bar removed (Dec 2) — back arrow + switcher in the Bill header strip, no LIVE SALE, no Sale and Return, no shop-name text", () => {
  assert.ok(
    !classic.includes('aria-label="Classic counter header"'),
    "the Classic top bar must be gone (Dec 2 owner order)",
  );
  assert.ok(
    !classic.includes("Sale and Return") && !counterApp.includes("Sale and Return"),
    "the Sale and Return title text must be gone from both views (Dec 2 owner order)",
  );
  assert.ok(
    classic.includes('aria-label="Open sidebar"'),
    "the Bill header strip must carry the back arrow that reopens the sidebar in place",
  );
  assert.ok(
    classic.includes("onClick={onOpenSidebar}"),
    "back arrow must call the onOpenSidebar prop (never navigate)",
  );
  const billHeader = classic.indexOf('aria-label="Bill header"');
  const backArrow = classic.indexOf('aria-label="Open sidebar"', billHeader);
  const salesperson = classic.indexOf(
    '<span className="text-muted">Salesperson</span>',
    billHeader,
  );
  assert.ok(
    billHeader > -1 && backArrow > billHeader && salesperson > backArrow,
    "back arrow must sit at the left end of the Bill header strip, before Salesperson (Dec 2)",
  );
  assert.ok(
    !classic.includes("Live Sale") && !counterApp.includes("Live Sale"),
    "the LIVE SALE pill must be gone from both views (Dec 2 owner order)",
  );
  assert.ok(
    classic.includes('aria-label="Product view"'),
    "the Bill header strip must carry the Cards/Classic switcher",
  );
  const prevBal = classic.indexOf("Prev. Bal", billHeader);
  const switcher = classic.indexOf('aria-label="Product view"', billHeader);
  assert.ok(
    prevBal > -1 && switcher > prevBal && classic.includes("ml-auto flex shrink-0 rounded-[5px] border border-line bg-inset"),
    "switcher must sit at the right end of the Bill header strip, after Prev. Bal (Dec 2)",
  );
  assert.ok(
    classic.includes("onClick={() => onViewChange(value)}"),
    "switcher must call onViewChange (the only way back to Cards/List)",
  );
  assert.ok(
    !classic.includes('aria-label="Shop name"'),
    "the header must no longer claim to name the shop",
  );
  assert.ok(
    !classic.includes("{shopName"),
    "the header must not render the shop name",
  );
  assert.ok(
    !classic.includes("shopName?: string | null"),
    "the view must not take a shopName prop for the banner",
  );
  assert.ok(
    !counterApp.includes('shopName={shopName ?? "AsanTech Retail POS"}'),
    "CounterApp must not pass shopName into ClassicCounterView",
  );
  // The shop name still belongs to the receipt / print paths —
  // those are untouched by the banner removal.
  assert.ok(
    counterApp.includes('shopName: shopName ?? "AsanTech Retail POS"'),
    "receipt shaping must still carry the shop name",
  );
});

// Header strip, Candela order: Salesperson (= cashierName) +
// Customer/Member + Credit Limit + Prev. Bal; Invoice #
// and Customer Display kept. Walking Customer shows 0.00
// Prev. Bal / — limit. (Nov 27: the Date/Time readout was
// removed by owner order — pinned absent below. Dec 2: the
// Receivable + Payable pair became the ONE Candela "Prev. Bal"
// figure by owner order.)
test("c1 header: Salesperson / Customer / Credit Limit / Prev. Bal in two dense rows", () => {
  for (const label of [
    "Salesperson",
    "Customer/Member",
    "Credit Limit",
    "Prev. Bal",
    "Customer Display",
  ]) {
    assert.ok(classic.includes(label), `header must show ${label}`);
  }
  // Dec 3 (owner order): the "Receipt #" word is gone — the
  // "Counter {counterNo}" value stands alone; the "Branch"
  // word is gone too (the dropdown stands alone).
  assert.ok(
    !classic.includes(">Receipt #<"),
    "the Receipt # label must be gone (Dec 3 owner order — Counter value only)",
  );
  assert.ok(
    classic.includes("Counter {counterNo}"),
    "header must show the Counter value",
  );
  assert.ok(
    !classic.includes("Date/Time"),
    "the Date/Time readout must be gone (Nov 27 owner order)",
  );
  assert.ok(
    classic.includes("Walking Customer"),
    "header must show Walking Customer when no customer is attached",
  );
  assert.ok(
    classic.includes("credit_limit_paisa ?? 0"),
    "Credit Limit must read the existing customer credit_limit_paisa",
  );
  assert.ok(
    classic.includes("khata_balance_paisa"),
    "Prev. Bal must read the existing customer khata_balance_paisa",
  );
  // (Dec 2 ~22:14, owner order — "inka dakho or apna dakho")
  // SUPERSEDES the C1-era pins above this train replaced: the
  // owner ordered Candela's rail ticks back WITH real wiring —
  // "% Age Allowed" now gates the attached customer's discount
  // % on this bill (185's field exists), "Print Balance" gates
  // the slip's balance lines, and "Allowed" (Dec 3, Candela
  // per-bill ticks) gates this bill's credit path as a
  // per-bill flag. Prev. Bal stays in the header (pinned
  // above) — the ticks live in the rail.
  const ageLines = classic
    .split("\n")
    .filter((line) => line.includes("% Age Allowed"))
    .filter((line) => !line.trim().startsWith("//"));
  assert.ok(
    ageLines.length > 0,
    "% Age Allowed tick must render in the Classic rail (Dec 2 owner order)",
  );
  assert.ok(
    classic.includes("printBalance"),
    "Print Balance tick must render in the Classic rail (Dec 2 owner order)",
  );
  assert.ok(
    classic.includes('aria-label="Bill header"'),
    "header strip must keep its Bill header label",
  );
});

// Entry row (Nov 27 redesign, owner order; Dec 2 owner order
// merged Barcode + Name/Code into ONE entry field): the merged
// entry field first, then Qty, then the Price field, then Hold
// (existing onHold behaviour), then Return — WIRED by C5 (173):
// it opens the Sales Return panel (today's bills), where each
// bill offers a line return with a reason. The entry-row Reason
// input is gone: the reason lives in the return form, not in the
// entry row.
test("c1 entry: Entry → Qty → Price, Hold wired, Return opens the return panel (C5)", () => {
  // Anchor on the entry <form> itself (not the first
  // "flex items-center gap-2" div — the Nov 22 Classic header
  // row carries that class too).
  const form = classic.indexOf(
    'className="flex items-center gap-3"\n          onSubmit={(e) => {',
  );
  assert.ok(form > -1, "entry form must be the C1 single-row flex (labels inline, not stacked)");
  // Nov 30 (owner order): the BARCODE and NAME / CODE visible
  // labels are gone — the placeholders say it. Dec 2 (owner
  // order): the two fields merged into ONE — "Item barcode aur
  // search-name wali field EK hi kar do". Order is pinned by
  // the fields themselves; Qty/Price keep their labels.
  const entryField = classic.indexOf('placeholder="Scan barcode or search by name"', form);
  const qtyLabel = classic.indexOf("\n            Qty\n", form);
  const priceLabel = classic.indexOf("\n            Price\n", form);
  assert.ok(
    entryField > -1 && qtyLabel > -1 && priceLabel > -1 &&
      entryField < qtyLabel && qtyLabel < priceLabel,
    "entry order must be Entry (merged) → Qty → Price",
  );
  assert.ok(
    !classic.includes('placeholder="Scan or type barcode"') &&
      !classic.includes('placeholder="Name or code"'),
    "the old two entry fields are gone — one merged field only (Dec 2)",
  );
  assert.ok(
    !classic.slice(form, priceLabel).includes("\n            Barcode\n") &&
      !classic.slice(form, priceLabel).includes("\n            Name / Code\n"),
    "no visible Barcode / Name / Code labels (placeholders carry it, Nov 30 owner order)",
  );
  assert.ok(
    classic.includes("onClick={onHold}"),
    "Hold must wire the EXISTING onHold behaviour (no duplicate)",
  );
  assert.ok(
    /Return\s*<\/button>/.test(classic),
    "entry row must show a Return button",
  );
  assert.ok(
    classic.includes("onClick={() => openReturnPanel()}"),
    "Return must open the Sales Return panel (C5 wiring)",
  );
  assert.ok(
    !classic.includes('aria-label="Return reason — reserved for batch C5"'),
    "the reserved entry-row Reason slot must be gone — the reason lives in the return form",
  );
  assert.ok(
    !classic.includes('placeholder="Reason (C5)"'),
    "the reserved Reason placeholder must be gone",
  );
});

// Grid: Candela column order. The Margin and Margin% columns
// (wired by C5, 173) were REMOVED Nov 27 on the owner's order
// ("ye remove kr do", live cashcarry screenshot). (Dec 2,
// Candela grid columns — owner: "ham ny b bss yahi column
// show krvany hn baki extra niii", Candela photo) The DEFAULT
// grid is exactly Sr# | Item Name | Price | Qty | Disc |
// Total; Item ID (the old Product Code, after Total like the
// photo), Unit, U.Dist and Disc % live in the Columns
// chooser, OFF by default ("item id ka by default bnd rhy wo
// column on kryn to phr ay"). The server-side margin gate is
// untouched: a cashier's catalog still carries cost_paisa:
// null and no cost data reaches their browser; the checkout
// modal's Show Profit estimate still uses it (CounterApp
// owns the gate).
test("c1 grid: Candela 6 default columns + chooser extras (Dec 2 owner order)", () => {
  const headers = [
    "Sr#",
    "Item Name",
    "Unit",
    "Price",
    "Qty",
    "Disc",
    "U.Dist",
    "Disc %",
    "Total",
    "Item ID",
    "Delete",
  ];
  let prev = -1;
  for (const h of headers) {
    const i = classic.indexOf(`"${h}"`, prev + 1);
    assert.ok(i > prev, `grid header ${h} must appear after the previous header`);
    prev = i;
  }
  // (Dec 1, Candela completion T3) The columns are data now
  // (GRID_COLUMNS + the Columns chooser): pin the widths in the
  // array and the inline template built from the visible set.
  // (Dec 2) The default hidden set is Item ID / Unit / U.Dist /
  // Disc % — the grid shows the Candela 6 until the chooser
  // turns an extra on; the storage key bumped to v2 so every
  // device takes the new default.
  assert.ok(
    classic.includes(
      'GRID_COLUMNS_KEY = "asantech.retail.classic-grid-columns.v2"',
    ),
    "the columns storage key must be v2 (Dec 2 default applies on every device)",
  );
  assert.ok(
    classic.includes("DEFAULT_HIDDEN_GRID_COLUMNS") &&
      classic.includes('"code"') &&
      classic.includes('"unit"') &&
      classic.includes('"udist"') &&
      classic.includes('"discount"'),
    "Item ID / Unit / U.Dist / Disc % must be default-hidden (Dec 2 Candela columns)",
  );
  assert.ok(
    classic.includes("<LineDiscountAmountInput") &&
      classic.includes("lineDiscPaisa={lineDiscPaisa}"),
    "Disc must be the typeable line-discount-AMOUNT input (Dec 2 Candela columns)",
  );
  for (const w of [
    'width: "28px"',
    'width: "minmax(92px,1fr)"',
    'width: "72px"',
    'width: "92px"',
    'width: "56px"',
    'width: "52px"',
    'width: "104px"',
    'width: "120px"',
  ]) {
    assert.ok(
      classic.includes(w),
      `GRID_COLUMNS must carry the Candela column widths (Margin 88 + Margin % 56 removed Nov 27; Total 104 / Price 92 kept — the first pass at 88 left the 8-digit rate 1px short, drive G3; Unit 40 -> 72 Nov 30 T1 for the per-line unit picker; Item ID 88 -> 104 Dec 1 — a 13-digit barcode filled 88px edge-to-edge and read as glued to the name, owner live screenshot; Disc 72 Dec 2 for the amount input; Item ID 104 -> 120 + right-aligned Dec 2 ~22:43 — with Item ID on, Total's value ran into the left-aligned code, owner: "item id ka design to thk sy lgao"): missing ${w}`,
    );
  }
  // (Dec 2 ~22:43) Item ID is right-aligned like the other
  // numeric columns, and the Delete header is visually hidden
  // ("DELETE" truncated to "DE..." in the 28px × column).
  assert.ok(
    classic.includes('{ id: "code", label: "Item ID", width: "120px", optional: true, alignRight: true }'),
    "Item ID column must be 120px + right-aligned (Dec 2 ~22:43 owner design fix)",
  );
  assert.ok(
    classic.includes('className="truncate pr-2 text-right font-mono text-[11px] text-muted"'),
    "the Item ID cell must be right-aligned with pr-2 air before the × button",
  );
  assert.ok(
    classic.includes('c.id === "delete"') && classic.includes('"sr-only"'),
    "the Delete column header must be visually hidden (no truncated DE... at the right edge)",
  );
  assert.ok(
    classic.includes("visibleColumns.map((c) => c.width).join(\" \")"),
    "the grid template must be built from the visible columns (Dec 1 T3 column chooser)",
  );
  assert.ok(
    !classic.includes('"Margin"'),
    "the Margin grid header must be gone (Nov 27 owner order)",
  );
  assert.ok(
    !classic.includes('"Margin %"'),
    "the Margin % grid header must be gone (Nov 27 owner order)",
  );
  assert.ok(
    !classic.includes("marginPaisa") && !classic.includes("marginPct"),
    "no per-line margin computation may remain in the Classic grid",
  );
  assert.ok(
    (classic.match(/canViewMargin=\{canViewMargin\}/g) ?? []).length === 0,
    "the margin gate no longer reaches Classic at all — the grid columns it gated went Nov 27 and the Bill Search Profit-in-Bill pass-through went Nov 29 (owner: 'prifiel in order na show klrvao'); the API field stays server-gated, unrendered",
  );
  assert.ok(
    classic.includes("unitDiscPaisa"),
    "U.Dist must be the per-unit discount amount from existing line data",
  );
  assert.ok(
    classic.includes("<UnitDiscountInput") &&
      classic.includes("onSetLineUnitDiscount"),
    "U.Dist must be typeable (Dec 1 T3): the cell is UnitDiscountInput wired to onSetLineUnitDiscount",
  );
  assert.ok(
    counterApp.includes("canViewMargin"),
    "CounterApp must still own the margin gate (checkout Show Profit, from the counter API's canViewMargin)",
  );
});

// Rail, Candela order top->bottom: Gross Total ->
// Customer Discount -> Receipt Disc -> Net Gross Total ->
// Adjustment (WIRED by C5, 173: a signed rupees input, applied
// after tax) -> Sales Tax -> Net Total BIG ->
// Cash/Change. Pay row (Cash/Pay + Split) pinned at the rail
// bottom; Pay itself carries credit on the Credit mode (Nov 30).
test("c1 rail: Candela totals order + Net Total big + Pay/Split + Pay carries credit", () => {
  const order = [
    "Gross Total",
    "Customer Discount",
    "Receipt Disc",
    "Net Gross Total",
    "Adjustment",
    "Sales Tax",
    "Net Total",
    "Cash Paid",
    "Balance",
  ];
  const dlStart = classic.indexOf('<dl className="mt-1 border-t border-line text-xs leading-[20px]">');
  assert.ok(dlStart > -1, "rail totals <dl> must exist");
  const dl = classic.slice(dlStart);
  let prev = -1;
  for (const label of order) {
    const i = dl.indexOf(label, prev + 1);
    assert.ok(i > prev, `rail must show ${label} after the previous row`);
    prev = i;
  }
  assert.ok(
    classic.includes("netGrossPaisa"),
    "Net Gross Total must be computed from existing discount props",
  );
  // (Nov 22, owner report) Net Total is the most important number
  // on the screen — 28px bold on its own highlighted emerald band,
  // clearly dominant over the 12px totals rows, tabular numerals,
  // one line, no wrap. The old text-lg plain inset row was far too
  // small.
  assert.ok(
    classic.includes(
      "tnum whitespace-nowrap font-display text-[28px] font-extrabold leading-none",
    ),
    "Net Total must render at 28px extrabold (was text-lg) — substantially larger than the 12px totals rows (Dec 2 ~22:27: the F8 profit figure left the band, so the total is a fixed 28px in every state — the Dec 1 23px-while-profit-shows switch is gone)",
  );
  assert.ok(
    classic.includes("border-emerald-500/40 bg-emerald-500/10"),
    "Net Total must sit on its own highlighted band, not a plain row like Gross Total",
  );
  assert.ok(
    classic.includes("whitespace-nowrap font-display") &&
      !classic.includes('? "text-[23px]"'),
    "Net Total must stay one line with tabular numerals (no wrapping into the label, no clipping; Dec 2 ~22:27: no 23px profit-state size any more)",
  );
  // (Nov 22, owner report) The other totals rows went one step up
  // (12px -> 14px) — Net Total at 28px stays clearly the largest.
  // (Nov 22, rail de-congest round 3) Round 3 puts them back to 12px
  // with 30px of pitch each — the air is padding, not font, because
  // the owner still read the 14px/20px-pitch rail as congested on
  // his live Rs 182,150 bill; the C1 fit proof re-measures it live.
  assert.ok(
    classic.includes('<dl className="mt-1 border-t border-line text-xs leading-[20px]">'),
    "the totals rows must read at text-xs (12px) with 30px pitch rows + a hairline above the block (Dec 3 premium pass: mt-1 air above)",
  );
  // (Dec 2 ~22:14, owner order) The one-line On Hand summary is
  // replaced by the Candela fields block — the item name reads
  // as a text-xs heading above the five value boxes, same scale
  // as the other rail rows.
  assert.ok(
    classic.includes('className="min-w-0 flex-1 truncate text-xs font-semibold text-ink"'),
    "the item name heading above the Candela fields must read at text-xs with the other rows",
  );
  assert.ok(
    !classic.includes('<dl className="space-y-0.5 text-xs">'),
    "the old 12px totals size must be gone",
  );
  assert.ok(
    classic.includes("customerDiscPaisa"),
    "Customer Discount must fold line + scheme + loyalty discounts",
  );
  assert.ok(
    classic.includes('aria-label="Receipt adjustment in rupees (negative lowers the total)"'),
    "Adjustment must be a signed rupees input (C5 wiring, applied after tax)",
  );
  assert.ok(
    classic.includes("onAdjustmentInputChange"),
    "the Adjustment input must edit CounterApp's adjustment state",
  );
  // (Nov 30, owner order) The separate "Put on credit" button is
  // gone — Pay itself carries credit (Credit mode selected on
  // attaching a credit-ready customer; Pay settles on khata).
  assert.ok(
    !/Put on credit\s*<\/button>/.test(classic) &&
      !classic.includes("onPutOnCredit"),
    "no standalone Put on credit button may remain in the rail",
  );
  assert.ok(
    classic.includes(
      "Put this bill on the customer's credit account (End) — the full amount goes on credit, no cash taken",
    ),
    "the Pay button must carry the credit explanation on the Credit mode",
  );
  // (Dec 3 ~01:39, owner order) The pinned bottom row is ONE
  // line: Print tick first, then Split, then the Cash button
  // (primary, a little taller). The Pay title is dynamic since
  // Nov 27 (cash completes without a popup).
  const payBtn = classic.indexOf('"Complete the cash sale now (End) — no popup"');
  const splitBtn = classic.indexOf('title="Split this bill across payment methods');
  const printTick = classic.indexOf("checked={printReceipt}");
  assert.ok(
    payBtn > -1 && splitBtn > -1 && printTick > -1 && printTick < splitBtn && splitBtn < payBtn,
    "the pinned row must read Print tick, Split, Cash — one line, in that order",
  );
  assert.ok(
    /Split\s*<\/button>/.test(classic),
    "Split must be labelled Split in the Pay row",
  );
  // (Dec 2 ~22:14, owner order — "inka dakho or apna dakho")
  // SUPERSEDES the one-line-summary pins: the rail top is now
  // Candela's five fields (On Hand Qty, MultiSum Qty/Price,
  // Pieces / Carton, Items Disc) as label + value boxes. The
  // field-by-field pins live in
  // lib/retail-rail-candela-fields.test.ts.
  assert.ok(
    classic.includes("On Hand Qty"),
    "rail must carry the On Hand Qty field (Dec 2 Candela fields)",
  );
  assert.ok(
    classic.includes("Pieces / Carton"),
    "rail must carry the Pieces / Carton field (Dec 2 Candela fields)",
  );
  assert.ok(
    classic.includes("Items Disc"),
    "rail must carry the Items Disc field (Dec 2 Candela fields)",
  );
});

// Bottom strip: Payment Mode chips (moved from the rail),
// Comments (the EXISTING note field, shared with the
// checkout modal), Additional Comments WIRED by C5 (173:
// stored on the sale, printed on the receipt), Print
// Receipt checkbox + No. of copies stepper (C5: 1–5, the print
// path sends that many), Receipt Holding with the REAL held
// count capped at 2 — Candela's [0/2].
test("c1 bottom strip: chips + note + print + copies + real held count", () => {
  assert.ok(
    classic.includes('aria-label="Payment, print and counter shortcuts"'),
    "the bottom strip must exist under the grid",
  );
  assert.ok(
    classic.includes("Payment Mode"),
    "bottom strip must carry the Payment Mode chips",
  );
  assert.ok(
    !classic.includes('aria-label="Comments on this bill"') &&
      !classic.includes('aria-label="Additional comments on this bill"'),
    "Comments fields removed from the Classic strip Nov 30 (owner order, filhal — storage/printing untouched)",
  );
  assert.ok(
    classic.includes("Print the receipt when the sale completes (F12 / F3 toggles)"),
    "bottom strip must carry the Print Receipt checkbox",
  );
  assert.ok(
    classic.includes("No. of Copies"),
    "bottom strip must carry the No. of Copies slot",
  );
  assert.ok(
    classic.includes('aria-label="Number of receipt copies to print (1 to 5)"'),
    "copies must be a 1–5 stepper (C5 wiring)",
  );
  assert.ok(
    classic.includes(">Holding<") || classic.includes('"Holding"'),
    "bottom strip must carry the holding strip (short label since Nov 30)",
  );
  assert.ok(
    classic.includes("[{held.length} / 5]"),
    "holding strip must show the held count capped at 5 (owner Nov 30 — was Candela's 2)",
  );
  assert.ok(
    classic.includes("Receipt Type"),
    "bottom strip must carry the Receipt Type selector (C5)",
  );
  assert.ok(
    classic.includes("Stickers"),
    "bottom strip must carry the stickers-with-receipt toggle (C5)",
  );
  assert.ok(
    counterApp.includes("note={checkoutNote}"),
    "CounterApp must pass its existing checkoutNote into ClassicCounterView",
  );
  assert.ok(
    counterApp.includes("onNoteChange={setCheckoutNote}"),
    "the strip note must edit the same state the checkout modal edits",
  );
});

// Fit: the container offset shrinks 12rem -> 8rem, the rail keeps
// its pinned-bottom design with the scroll container as a safety
// net only. STAGING CORRECTION (Nov 21): the first C1 build did
// NOT fit — the rail clipped Net Total inside an 80px scroll window
// while a rect-only probe said "visible". FIT FIX 2 (Nov 21): the
// real root cause was `.retail-shell .field-inset { min-height:
// 48px }` — the UNPARH tap-target rule — which beats an inline
// `height` (a CSS min-height always wins over height). Every
// compact Classic field (entry, customer search, comments,
// Branch/Counter) rendered 48px tall despite `height: 32` styles.
// The fix is an inline `minHeight` on each of them (inline
// min-height beats the sheet rule). BRANCH-DISPLAY FIX (Nov 22):
// the same `.retail-shell .field-inset` rule also sets 12px
// top/bottom padding, which no inline style had overridden — at
// height 32 the Branch select's content box was 6px tall and
// "Main Branch" clipped to a dots-and-dashes middle slice. The
// fix is inline `padding: "0 8px"` (toolbar) / `"0 6px"` (Classic
// header). TOOLBAR REMOVAL (Nov 22): the toolbar does not render
// in Classic at all — its controls live in the Classic header
// row, so the freed row goes to the bill grid / rail and the
// 8rem offset is now headroom, not a tight budget. ROUND 4 (Nov 23):
// 8rem -> 7rem — measured on staging, the install banner is not
// rendered on this page and the toolbar does not render in Classic,
// so 8rem left 27px of dead space below the wrapper; 7rem reclaims
// 16px of it (container 656, wrapper ends 757) to fund the 30px rail
// pitch INSIDE the parent — round 3 stretched the root past the
// overflow-hidden box instead and clipped the function bar.
test("c1 fit: 6.5rem container offset + compact toolbar + pinned rail", () => {
  assert.ok(
    counterApp.includes("lg:h-[calc(100dvh-5.5rem)]"),
    "Classic container must be 100dvh-5.5rem (was 12rem, then 10rem, 8rem, 7rem, 6.5rem — compact retail header Nov 30 freed 16px of shell height and gave it to the counter; wrapper ends inside the 768 viewport)",
  );
  assert.ok(
    !counterApp.includes("lg:h-[calc(100dvh-10rem)]"),
    "the 10rem container offset must be gone",
  );
  assert.ok(
    !counterApp.includes("lg:h-[calc(100dvh-8rem)]"),
    "the 8rem container offset must be gone (round 4: it left 27px of dead space)",
  );
  assert.ok(
    !counterApp.includes("lg:h-[calc(100dvh-7rem)]"),
    "the 7rem container offset must be gone (rail polish Nov 29: 6.5rem funds the taller rail)",
  );
  assert.ok(
    counterApp.includes("style={{ marginTop: 0, width: 150, height: 32, minHeight: 32, fontSize: 12, padding: \"0 8px\" }}"),
    "Branch select must be really 32px tall — inline minHeight beats the 48px field-inset rule — and carry inline padding 0 8px, or the 12px field-inset padding clips 'Main Branch' to a 6px middle slice ('... - .') (Dec 3 header-fit: 190 -> 150 wide)",
  );
  assert.ok(
    counterApp.includes("style={{ marginTop: 0, width: 64, height: 32, minHeight: 32, fontSize: 12, padding: \"0 8px\" }}"),
    "Counter input must be really 32px tall — inline minHeight beats the 48px field-inset rule — with the same inline padding fix (same defect class)",
  );
  // Toolbar removal (Nov 22): the toolbar renders for Cards/List
  // only — in Classic its controls live in the Classic header row.
  assert.ok(
    counterApp.includes(
      "{!isClassic && (\n      <div className=\"flex flex-wrap items-center gap-2\">",
    ),
    "the shared toolbar div must be wrapped in !isClassic — it must not render in Classic",
  );
  assert.ok(
    classic.includes('aria-label="Branch"'),
    "the Classic header strip must carry the Branch select near Invoice #",
  );
  assert.ok(
    classic.includes('padding: "0 8px"'),
    "the Classic header Branch select must carry inline padding 0 8px (Nov 29 decongest; same clipping fix as the toolbar select)",
  );
  // The Classic compact fields carry the same inline minHeight —
  // without it the 48px field-inset rule makes each of them 48px
  // tall and the rail starves again. (Round 3: entry 32 -> 28px,
  // comments 28 -> 24px — height funding for the 30px rail pitch;
  // the inline minHeight still beats the 48px rule.)
  assert.ok(
    classic.includes("height: 40, minHeight: 40"),
    "entry fields must carry inline minHeight 40 (Nov 29 decongest 28 -> 32, rail polish 32 -> 30 to fund the 34px rail pitch; Dec 3 owner order: the whole entry row stands 40px tall — \"search field ki height thori c or bre honi chahye\"; beats the 48px field-inset rule)",
  );
  assert.ok(
    classic.includes("height: 24, minHeight: 24") && classic.includes("width: 150"),
    "customer search must carry inline minHeight 28 (Nov 29 decongest: 24 -> 28)",
  );
  assert.ok(
    !classic.includes('placeholder="Add note on bill..."') &&
      !classic.includes('placeholder="More notes for the receipt..."'),
    "Comments fields removed from Classic Nov 30 ~19:03 (owner order, filhal — storage/printing untouched)",
  );
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "rail actions pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement)",
  );
  assert.ok(
    classic.includes("order-last basis-full"),
    "header customer block must take its own row (order-last basis-full) — one row cannot hold all eight fields at 1366",
  );
  assert.ok(
    classic.includes('className="flex items-center gap-2"'),
    "entry must be a single flex row (labels inline)",
  );
});

// Layout only: no migration, no new data fields. The
// counter must not introduce new props that fetch new data.
test("c1 layout-only: no new data-fetching props", () => {
  assert.ok(
    !classic.includes("fetch(`/api/retail/counter"),
    "ClassicCounterView must add no new API call for the new layout",
  );
  // (Nov 30) The (b) one-tap credit button is gone — Pay itself
  // carries credit — so the only credit/return handler prop left
  // is the C5 return-sale opener. No other credit/return handler
  // may appear.
  const propsBlock = classic.slice(
    classic.indexOf("interface ClassicCounterViewProps"),
    classic.indexOf("const GRID_COLS"),
  );
  const handlers = [...propsBlock.matchAll(/^\s*(on\w+):/gm)]
    .map((m) => m[1])
    .filter((n) => n.includes("Credit") || n.includes("Return"));
  assert.deepEqual(
    [...new Set(handlers)].sort(),
    ["onReturnSale"],
    "only the wired return handler may exist (Pay carries credit, Nov 30)",
  );
});
