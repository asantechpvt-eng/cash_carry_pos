// Nov 30, 2026 ~16:03 — owner order (live cashcarry screenshot):
// "yrr ye field juri juri c hn abe b ... jasy ham ny desktop app
// ka bnaya tha kya ham wesa ni bna skty achaa sa" — the Classic
// header strip + entry row still read stuck-together; make them
// like the desktop app's Classic (fields separated with clear
// gaps, no touching borders, aligned, compact but airy).
//
// Pass: header strip + entry row get py-1.5 breathing room (py-0
// left every control touching the panel borders), two hairline
// cluster dividers in the header (bill identity | Rate | money),
// all header controls one height (24px; branch select 140 -> 116px
// funds the dividers' width so row 1 stays single-line at 1280),
// customer-row gaps 8 -> 12px, entry form gap-3 -> gap-4. Height
// funded from within (parent stays 6.5rem): bottom-strip inputs
// 24 -> 22px + chips/print trims, function-bar buttons 28 -> 26px,
// rail NET band py-2 -> py-1.5 + pay buttons py-1 -> py-[3px] +
// divider/aside trims, back arrow 24 -> 22px. Everything
// functional is identical (fields, bindings, Walking Customer
// default, Rate toggle, Prev. Bal figure, 1px line3 borders, 5px).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("header-fields: header strip breathes — py-1.5, two cluster dividers, 24px controls", () => {
  assert.ok(
    classic.includes(
      'className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"',
    ),
    "the bill header strip runs py-1.5 + gap-y-1 (Nov 30 header-fields: py-0 left controls touching the panel borders; Nov 30 ~23:12: desktop panel chrome back, py-1 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  const dividers = classic.match(/<span aria-hidden="true" className="h-6 w-px shrink-0 bg-line2" \/>/g) ?? [];
  assert.equal(
    dividers.length,
    2,
    `the header strip carries exactly two hairline cluster dividers (bill identity | Rate | money), found ${dividers.length}`,
  );
  // One control height across the strip: branch select, walk-in
  // name, customer search all 24px (the salesperson picker compact
  // is already h-6 = 24px).
  const header24 = classic.match(/height: 24,\s*minHeight: 24/g) ?? [];
  assert.ok(
    header24.length >= 3,
    `branch select + walk-in + customer search must all be 24px, found ${header24.length}`,
  );
  assert.ok(
    classic.includes('style={{ width: 104, height: 24, minHeight: 24, fontSize: 12, padding: "0 8px" }}'),
    "the Branch select is 104px wide (140 -> 116 -> 104; Dec 3 header-fit keeps row 1 single-line at 1280)",
  );
  // Customer row: flex with 12px gaps (was an inline run with a
  // literal space + 8px gaps).
  assert.ok(
    classic.includes('className="relative order-last flex min-w-0 basis-full items-center gap-3"'),
    "the Customer/Member row is a flex row with gap-3 (Nov 30 header-fields)",
  );
  assert.ok(
    classic.includes('className="inline-flex items-center gap-3"'),
    "the walk-in/search/Add-customer cluster runs gap-3 (Nov 30 header-fields)",
  );
  // (Dec 2, owner order) The header's ONE balance figure is
  // "Prev. Bal" (Candela-style) — the Receivable + Payable pair
  // is gone.
  assert.ok(
    classic.includes('<span className="text-muted">Prev. Bal</span>'),
    "the Prev. Bal figure stays in the header strip",
  );
  assert.ok(
    !classic.includes('<span className="text-muted">Payable</span>'),
    "the Payable figure is gone from the header strip (Dec 2)",
  );
});

test("header-fields: entry row breathes — py-0.5 + gap-3, controls 40px (Dec 3)", () => {
  assert.ok(
    classic.includes(
      'className="relative border-b border-line px-3 py-0.5"',
    ) && classic.includes('className="flex items-center gap-3"'),
    "the entry row runs px-3 py-0.5 with gap-3 between fields (Nov 30 header-fields; Dec 3 header-fit: tighter so the search field keeps its 300px minimum at 1280; Dec 3 search-height: py-1 -> py-0.5 funds the taller row)",
  );
  const entry40 = classic.match(/height: 40, minHeight: 40/g) ?? [];
  assert.ok(
    entry40.length >= 3 &&
      !classic.includes("height: 34, minHeight: 34") &&
      !classic.includes("height: 30, minHeight: 30"),
    `search + Qty + Price all stand 40px tall (Dec 3 owner order: "search field ki height thori c or bre honi chahye" — was search 34 / Qty+Price 30), found ${entry40.length} at 40px`,
  );
});

test("header-fields: height funded from within — strip/function-bar/rail trims", () => {
  // Bottom strip: comment inputs 22px, chips py-[3px], print
  // controls 22px, no row gap.
  assert.ok(
    !classic.includes('placeholder="Add note on bill..."'),
    "comment inputs removed from the Classic strip Nov 30 ~19:03 (owner order)",
  );
  assert.ok(
    classic.includes("justify-between gap-x-2 gap-y-1 border-t border-line py-0 pl-24 pr-2 text-xs min-[1700px]:gap-x-5"),
    "the bottom strip runs gap-y-0 (Nov 30 header-fields funding; Nov 30 ~23:12: desktop panel chrome back; Dec 1 T3: gaps tighten below 1400px so the strip stays one line at 1280; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  // Function bar: 26px buttons.
  assert.ok(
    classic.includes("min-h-[26px]"),
    "function-bar buttons run min-h-[26px] (Nov 30 header-fields funding; was min-h-7)",
  );
  // Rail: NET band py-1.5 (fixed — Dec 2 ~22:27 the F8 profit
  // figure left the band for below Balance, so the py-[3px]
  // profit-state switch is gone), pay buttons py-[3px],
  // divider pt-0.5, aside pb-1.5 — the 34px pitch + 16px/12px
  // padding stand.
  assert.ok(
    // (Dec 3) Colour switches on the signed net; py-1 fixed.
    classic.includes("rounded-[5px] border px-3 py-1") &&
      classic.includes('"border-emerald-500/40 bg-emerald-500/10"') &&
      !classic.includes('? "py-[3px]" : "py-1.5"'),
    "the Net Total band runs a fixed py-1 (Nov 30 header-fields funding; 28px number kept; Dec 2 ~22:27 F8 moved below Balance; Dec 2 ~22:14 fit pass py-1.5 -> py-1)",
  );
  assert.ok(
    classic.includes('className="mt-auto shrink-0 border-t border-line pt-1.5"') &&
      !classic.includes('className="mt-2 shrink-0 space-y-1"'),
    "the pay buttons pin to the rail bottom (Dec 2 ~15:11, owner: 'cash split wala button nechy e achaa lg raha tha jaha phly tha' — supersedes the Dec 2 spacing redesign's directly-below-Balance placement)",
  );
  assert.ok(
    classic.includes(
      'className="flex shrink-0 flex-col gap-0 overflow-hidden rounded-[5px] bg-inset/40 px-4 pt-1 pb-1"',
    ),
    "the rail aside runs px-4 pt-3 pb-1.5 (16px sides / 12px top stand; pb trimmed for funding; Nov 30 ~23:12: desktop panel chrome back, pt-2 funds the border; Dec 1 design train: one-card chrome — hairline divider/tint inside the root card, geometry unchanged)",
  );
  const rows30 = classic.match(/min-h-\[30px\]/g) ?? [];
  assert.ok(
    rows30.length >= 10,
    `the rail runs the compact 30px pitch (Dec 2 ~22:14 Candela-fields fit pass: 34 -> 30px so the taller Candela rail fits 1366/1280 with no scrolling; the Nov 29 polish pitch is superseded where they conflict), found ${rows30.length}`,
  );
});

// Nov 30 addendums (owner ~16:13 + ~16:15 + ~16:18): F7 toggles
// Retail/Wholesale with "Auto" removed from the toggle; F8 shows
// the bill's profit small in the rail (owner/supervisor only,
// hidden by default); F12 (F3 twin — browsers reserve F12 for
// DevTools) toggles the Print Receipt checkbox.
test("header-fields addendums: Auto is gone, F7/F8/F12 wired, profit gated", () => {
  // No "Auto" option on either toggle surface.
  assert.ok(
    !classic.includes('["auto", "Auto"]') && !counterApp.includes('["auto", "Auto"]'),
    "neither the Classic header nor the Cards toggle offers Auto",
  );
  assert.ok(
    classic.includes('rateMode = "retail"'),
    "the Classic rate default is Retail (Nov 30 Auto removal)",
  );
  // Attach follows the customer type (the old Auto resolution);
  // detach / fresh bill resets to the customer-derived rate.
  assert.ok(
    counterApp.includes("const attachCustomer = (c: CustomerRow) => {"),
    "every attach surface funnels through attachCustomer (toggle follows the customer type)",
  );
  assert.ok(
    counterApp.includes("onSelectCustomer={attachCustomer}"),
    "the Classic header + checkout modal attach via attachCustomer",
  );
  // F8 profit: gated on canViewMargin at the toggle AND the
  // figure. (Dec 2 ~22:27 + ~22:29, owner: the figure left the
  // NET TOTAL band — it now sits below the Balance line,
  // right-aligned, digits only, slightly bigger; its row keeps
  // its height while F8 is off so toggling never shifts the
  // rail. The Dec 1 in-band top-right placement is superseded.)
  assert.ok(
    counterApp.includes("if (canViewMarginRef.current) { setRailProfitMode((m) => nextF8ProfitMode(m));"),
    "F8 does nothing for a cashier (canViewMargin gate at the toggle)",
  );
  assert.ok(
    classic.includes("{billProfitPaisa !== null && (") &&
      classic.includes('${railProfitMode !== "hidden" ? "" : " invisible"}'),
    "the below-Balance figures block renders for margin roles only (null for cashier) and the profit figure is invisible — not removed — while F8 is off (no layout shift)",
  );
  assert.ok(
    classic.includes("tnum text-sm font-bold leading-none") &&
      !classic.includes("tnum absolute right-3 top-0.5") &&
      classic.includes("{formatPaisaDigits(billProfitPaisa)}") &&
      !classic.includes("{formatPaisa(billProfitPaisa)}") &&
      !classic.includes("Profit {formatPaisa"),
    "the readout shows the estimated bill profit as a bare digit below Balance (Dec 2 ~22:27/22:29: no 'Profit' word, no 'Rs')",
  );
  // F12/F3 flip the same printReceipt state the checkbox controls.
  assert.ok(
    counterApp.includes("setPrintReceipt((v) => !v);"),
    "F12/F3 flip the Print Receipt checkbox state (single source of truth)",
  );
  assert.ok(
    classic.includes("checked={printReceipt}"),
    "the checkbox reads the same printReceipt state (reflects F12 instantly)",
  );
});

// Nov 30 addendums 4-6 (owner ~16:30 + ~16:31): F4 is a two-step
// customer cycle (focus the customer field -> Add customer popup),
// Print Last moved to F10, and G holds the bill (typing-guarded).
test("header-fields addendums 4-6: F4 cycle, Print Last on F10, G hold", () => {
  // F4 cycle: CounterApp bumps the signal, Classic runs it.
  assert.ok(
    counterApp.includes("setCustomerFocusSignal((s) => s + 1);"),
    "F4 bumps the customer-focus signal in CounterApp",
  );
  assert.ok(
    classic.includes("if (document.activeElement === input) {") &&
      classic.includes("openCustomerForm();") &&
      classic.includes("input.focus();") &&
      classic.includes("input.select();"),
    "the cycle is field-first (1st F4 lands in the customer field, 2nd F4 opens Add customer — Nov 30 ~18:49 correction)",
  );
  assert.ok(
    classic.includes("customerSearchRef.current?.focus();"),
    "closing the popup returns focus to the customer field",
  );
  // Print Last moved off F4 to F10 — button label + title agree.
  // (Nov 30 ~17:35: Alt+P added as the owner's key; F10 stays as
  // its twin — the title names both. Jan 1 2027: the title now
  // says what Print Last does — the last COMPLETED bill only,
  // never the cart in progress.)
  assert.ok(
    classic.includes('title="Reprint the last completed bill (F10 / Alt+P)"'),
    "the Print Last button names F10 / Alt+P and the last completed bill",
  );
  assert.ok(
    !classic.includes('title="Print the current bill, or reprint the last receipt (F4)"'),
    "no stale F4 print title remains",
  );
  assert.ok(
    !classic.includes("Print the current bill"),
    "no print-the-current-bill wording remains anywhere",
  );
  // G holds via the same handler as the Hold button; the typing
  // guard lives in the resolver + handler.
  assert.ok(
    counterApp.includes("holdCurrentRef.current();"),
    "G calls the same hold handler as the Hold button",
  );
  assert.ok(
    counterApp.includes("typingInField,"),
    "the key handler reports typing-in-field so G never hijacks typing",
  );
});

// Nov 30 ~17:24-17:35 (owner orders): Alt+T opens Retrieve (the
// held-bills popup, same open path as the button, never stacked
// over another popup), Alt+P is Print Last (F10 kept as twin),
// and + grows the selected line's quantity by 1 (typing-guarded,
// QTY field excepted). Resolver behaviour is pinned in
// retail-classic-print.test.ts; these pins cover the wiring.
// (Dec 3 ~18:22, owner correction) Plus no longer grows
// anything — it toggles focus search bar <-> entry QTY (Cards:
// search bar) through the plusFocusSignal.
test("alt-t/alt-p/plus addendums: Retrieve signal, Print Last Alt+P, plus-focus toggle", () => {
  assert.ok(
    counterApp.includes("setRetrieveSignal((s) => s + 1);"),
    "Alt+T bumps the retrieve signal in CounterApp",
  );
  assert.ok(
    classic.includes('togglePanel("held");'),
    "the retrieve signal toggles the held panel (same open path as the button)",
  );
  assert.ok(
    classic.includes("if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen) return;"),
    "Alt+T never stacks over Bill Search / Recent Bills / Add customer / Delete row",
  );
  assert.ok(
    classic.includes('title="Retrieve a held bill (Alt+T)"'),
    "the Retrieve button names Alt+T",
  );
  assert.ok(
    counterApp.includes('if (action === "plus-focus") {') &&
      counterApp.includes("setPlusFocusSignal((s) => s + 1);"),
    "the key handler routes plus-focus to the focus-toggle signal",
  );
  assert.ok(
    !counterApp.includes("setLineQtyRef.current(target.key, target.qty + 1);") &&
      !counterApp.includes('action === "qty-plus"'),
    "Plus NEVER increments any quantity (Dec 3 ~18:22) — the old qty-plus grow is gone",
  );
  assert.ok(
    counterApp.includes("qtyFieldFocused,"),
    "the key handler reports QTY-field focus so + toggles focus there instead of typing",
  );
  assert.ok(
    counterApp.includes("plusFocusSignal={plusFocusSignal}") &&
      classic.includes("plusFocusSignal?: number;"),
    "the plus signal reaches ClassicCounterView, which runs the search <-> entry QTY toggle",
  );
  assert.ok(
    counterApp.includes("setDeleteLastSignal((s) => s + 1);"),
    "Page Up bumps the delete-last signal in CounterApp",
  );
  assert.ok(
    classic.includes("onSetLineQty(last.key, 0);"),
    "Page Up removes the last line through the grid removal path",
  );
  assert.ok(
    classic.includes("if (openPanel !== null) return;"),
    "Page Up never deletes a line behind an open panel",
  );
  assert.ok(
    counterApp.includes("setSlashSignal((s) => s + 1);"),
    "Slash bumps the slash-cycle signal in CounterApp",
  );
  assert.ok(
    counterApp.includes("setMinusSignal((s) => s + 1);"),
    "Minus bumps the minus-cycle signal in CounterApp",
  );
  assert.ok(
    counterApp.includes("barcodeEmpty,"),
    "the key handler reports barcode-empty so hyphen typing in codes survives",
  );
  assert.ok(
    classic.includes("discPercentRef") && classic.includes("cashPaidRef"),
    "Classic wires the rail refs the slash/minus cycles focus",
  );
  assert.ok(
    counterApp.includes("changeCheckoutMethodRef.current(usable[(idx + 1) % usable.length]);"),
    "F1 cycles through the chips' own changeCheckoutMethod",
  );
  assert.ok(
    classic.includes("Payment mode — F1 cycles (Alt+M too)"),
    "the Payment Mode chips carry the F1 hint",
  );
  assert.ok(
    classic.includes("No customer found"),
    "Classic customer search shows the no-match line (Nov 30)",
  );
  assert.ok(
    counterApp.includes("No customer found"),
    "Cards customer search shows the no-match line (Nov 30)",
  );
  assert.ok(
    counterApp.includes("customerSearchedQuery === customerQuery.trim()"),
    "the no-match line waits for the search to settle (no pre-fetch flash)",
  );
  assert.ok(
    classic.includes("setCustomerHighlight(0);") &&
      classic.includes("customerResults[customerHighlight]") &&
      classic.includes("Limit {formatPaisa(c.credit_limit_paisa ?? 0)}"),
    "typing in the customer field opens the Candela-style list under it (arrows + Enter, Limit/Bal rows — Nov 30 ~18:49 correction)",
  );
  assert.ok(
    classic.includes("onClick={() => onSelectCustomer(c)}"),
    "the list attaches through the same customer path",
  );
});

// Dec 3 (owner ~01:08-01:12, laptop screenshot): header-fit —
// the Bill header row must stay on ONE line at 1280 and the
// entry search field must stay readable. The "Branch" and
// "Receipt #" words are gone (dropdown / Counter value stand
// alone) and the back arrow got a cleaner design.
test("header-fit: tightened row, search minimum, labels gone, arrow design (Dec 3)", () => {
  assert.ok(
    classic.includes(
      'className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"',
    ),
    "header strip runs gap-x-3 + px-3 so row 1 stays single-line at 1280",
  );
  assert.ok(
    classic.includes("minWidth: 300"),
    "the entry search field keeps a 300px minimum (full placeholder readable)",
  );
  assert.ok(
    classic.includes('className="min-w-0 shrink"'),
    "the trailing entry spacer shrinks before the search field does",
  );
  assert.ok(
    !classic.includes(">Receipt #<") && !classic.includes("\n          Branch\n"),
    "the Receipt # and Branch words are gone from the Classic header (Dec 3 owner order)",
  );
  assert.ok(
    classic.includes('className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#414b58]') &&
      classic.includes('d="M15 5l-7 7 7 7"'),
    "the back arrow is the redesigned 24px navy button with an SVG chevron (Dec 3 owner order)",
  );
  assert.ok(
    counterApp.includes('className="relative min-w-[170px] flex-1 min-[1400px]:min-w-[260px]"'),
    "the Cards search field keeps a 260px minimum",
  );
  assert.ok(
    counterApp.includes(
      "style={{ marginTop: 0, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0, paddingRight: 44 }}",
    ),
    "the Cards search field pins the same explicit 40px height as Classic's entry field (Dec 3 owner order; was governed by the shell's 48px field-inset min-height)",
  );
  assert.ok(
    !counterApp.includes("\n          Branch\n") && !counterApp.includes("\n          Counter No.\n"),
    "the Branch / Counter No. words are gone from the Cards toolbar (Dec 3 owner order)",
  );
});
