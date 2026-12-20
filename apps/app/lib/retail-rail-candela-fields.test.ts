// Candela rail fields (Dec 2 ~22:14, owner order: "inka dakho
// or apna dakho" — compare Candela's rail vs ours; "side cart k
// design ka b khyal rkhna" — proper, professional, nothing
// glued). The Classic rail top and the Cards totals carry
// Candela's three ticks (Allowed / % Age Allowed / Print
// Balance) and five stock fields (On Hand Qty, MultiSum Qty,
// MultiSum Price, Pieces / Carton, Items Disc) as label + value
// boxes, replacing the one-line summary. The maths behind the
// wiring is pinned in lib/retail-credit.test.ts (Allowed tick
// plan), lib/retail-customer-types.test.ts (% Age gate),
// lib/retail-sale.test.ts (applyCustomerDiscount parsing) and
// lib/retail-slip-html.test.ts (Print Balance on/off); this
// file pins the counter surfaces carry the controls, and the
// empty-bill rail reset (owner bug Dec 2 ~22:19: "item add kr
// k mn cross kr dia tha but side bar clear ni hui") and the
// F6/F8 figures below Balance (owner orders Dec 2 ~22:27 +
// ~22:29: profit out of the NET TOTAL band, cost out from
// under the item names — both digits only, right side, below
// Balance; the digit formatting itself is pinned in
// lib/money.test.ts).
// Run: node --test lib/retail-rail-candela-fields.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

const FIELDS = [
  "On Hand Qty",
  "MultiSum Qty",
  "MultiSum Price",
  "Pieces / Carton",
  "Items Disc",
] as const;

test("Classic rail: the five Candela fields render as label + value boxes", () => {
  for (const label of FIELDS) {
    assert.ok(
      classic.includes(`>${label}</dt>`),
      `Classic rail must carry the "${label}" field`,
    );
  }
  // One value-box style for all five (bordered, right-aligned,
  // tabular) — Candela's dark value boxes in this theme.
  // (Dec 3 premium pass: wider boxes with air — 72px, px-2.5 py-0.5.)
  const boxes = classic.match(
    /tnum min-w-\[72px\] rounded-md border border-line bg-panel px-2\.5 py-0\.5 text-right text-xs font-bold/g,
  );
  assert.ok(
    (boxes?.length ?? 0) >= 5,
    "all five fields share the one value-box style",
  );
  // The one-line summary is gone (the fields replaced it).
  assert.ok(
    !classic.includes('>On Hand</span>'),
    "the old one-line On Hand summary must be gone",
  );
  // On Hand still flags red on a negative/short figure.
  assert.ok(
    classic.includes("selectedProduct.stock_qty < 0 || selectedShort"),
    "On Hand Qty keeps the negative/short red flag",
  );
  // (Dec 6, owner report) Items Disc reads the SELECTED line's
  // total discount — manual Dis% + scheme/Default Discount
  // combined, the same figure as the grid DISC column. It used
  // to read the bill-wide manual-only lineDiscountPaisa, so a
  // Default-Discount line (TAPAL JAR 200G Rs 10 off) showed
  // Rs 0 in the panel while the grid DISC showed 10.
  assert.ok(
    classic.includes("{formatPaisa(selectedLineDiscPaisa)}") &&
      classic.includes(
        "(lineMoney[selectedLineIndex]?.discountPaisa ?? 0) +\n        (lineSchemeDiscountsPaisa[selectedLineIndex] ?? 0)",
      ),
    "Classic Items Disc must read the selected line's manual + scheme discount",
  );
  assert.ok(
    counterApp.includes("{formatPaisa(cardsFocusLineDiscPaisa)}") &&
      counterApp.includes(
        "(lineMoney[lines.length - 1]?.discountPaisa ?? 0) +\n      (lineSchemeDiscountsPaisa[lines.length - 1] ?? 0)",
      ),
    "Cards Items Disc must read the focus line's manual + scheme discount (parity)",
  );
  // (Dec 6 audit) MultiSum Price sums the fully-net line totals
  // (scheme off too) in both views, so it equals the sum of the
  // item's grid TOTALs.
  assert.ok(
    classic.includes(
      "m.totalPaisa - (lineSchemeDiscountsPaisa[i] ?? 0)",
    ) &&
      counterApp.includes(
        "m.totalPaisa - (lineSchemeDiscountsPaisa[i] ?? 0)",
      ),
    "MultiSum Price must sum fully-net line totals in both views",
  );
  // Compact two-column grid (Dec 2 ~22:14 fit pass: the taller
  // Candela rail must fit 1366/1280 with no scrolling — five
  // one-column rows at the old pitch overflowed the rail).
  // (Dec 3 premium pass: wider gaps on the wider default rail.)
  assert.ok(
    classic.includes('<dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">') &&
      counterApp.includes('<dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">'),
    "the five fields run in a two-column grid in both views",
  );
});

test("Classic rail: the three Candela ticks render with their wiring", () => {
  // Allowed — (Dec 3, Candela per-bill ticks; owner: "hamra b
  // candela jesa e hona chahye") a per-bill flag, tickable on
  // any bill (Walking Customer included), cashier-usable,
  // writes nothing to the customer record.
  assert.match(classic, /aria-label="Allowed \(this bill may be sold on credit\)"/);
  assert.ok(
    classic.includes("checked={creditAllowed}"),
    "Allowed tick must read the per-bill flag",
  );
  assert.ok(
    classic.includes("onCreditAllowedChange?.(e.target.checked)"),
    "Allowed tick must report flips to CounterApp",
  );
  assert.ok(
    classic.includes("disabled={!onCreditAllowedChange}"),
    "Allowed tick is disabled only when no handler is wired (never by customer or role)",
  );
  assert.ok(
    !classic.includes("onToggleCreditAllowed") &&
      !classic.includes("creditToggleBusy"),
    "the Dec 2 PATCH-the-limit tick wiring must be gone from Classic",
  );
  // % Age Allowed — gates EVERY percentage discount on this bill
  // (customer % + Receipt Disc %, Dec 3); tickable on any bill
  // too (no customer requirement).
  assert.match(
    classic,
    /aria-label="% Age Allowed \(percentage discounts apply to this bill\)"/,
  );
  // (Dec 3, % Age gate) The Receipt Disc % box is dead while the
  // tick is off; the Rs box stays live.
  assert.ok(
    classic.includes("disabled={!customerDiscountAllowed}"),
    "Classic Receipt Disc % input must disable while % Age Allowed is off",
  );
  assert.ok(
    classic.includes("onCustomerDiscountAllowedChange?.(e.target.checked)"),
    "% Age Allowed tick must report flips to CounterApp",
  );
  assert.ok(
    classic.includes("disabled={!onCustomerDiscountAllowedChange}"),
    "% Age Allowed tick is disabled only when no handler is wired",
  );
  // Print Balance — gates the slip's balance lines.
  assert.match(
    classic,
    /aria-label="Print Balance \(print the customer's balance on the slip\)"/,
  );
  assert.ok(
    classic.includes("onPrintBalanceChange?.(e.target.checked)"),
    "Print Balance tick must report flips to CounterApp",
  );
  // One tick row at the top (Dec 2 ~22:14 fit pass — the
  // two-row arrangement overflowed the rail; flex-wrap still
  // guards narrow rail widths). (Dec 3 premium pass: 22px row,
  // wider gaps on the wider default rail.)
  assert.ok(
    classic.includes("flex min-h-[22px] flex-wrap items-center gap-x-4") &&
      counterApp.includes("flex min-h-[22px] flex-wrap items-center gap-x-4") &&
      !classic.includes("flex min-h-[20px] flex-wrap items-center gap-x-3") &&
      !counterApp.includes("flex min-h-[20px] flex-wrap items-center gap-x-3"),
    "the three ticks share one row at the rail top in both views",
  );
});

test("Cards totals: the same ticks + fields (parity, Nov 28 rule)", () => {
  for (const label of FIELDS) {
    assert.ok(
      counterApp.includes(`>${label}</dt>`),
      `Cards must carry the "${label}" field`,
    );
  }
  assert.match(counterApp, /aria-label="Allowed \(this bill may be sold on credit\)"/);
  assert.ok(
    counterApp.includes("checked={creditAllowed}") &&
      counterApp.includes("changeCreditAllowed(e.target.checked)"),
    "Cards Allowed tick reads + flips the same per-bill flag",
  );
  assert.match(
    counterApp,
    /aria-label="% Age Allowed \(percentage discounts apply to this bill\)"/,
  );
  // (Dec 3, % Age gate) Cards parity: the % mode button + input
  // disable while the tick is off; Rs stays live.
  assert.ok(
    counterApp.includes('disabled={m === "percent" && !customerDiscountAllowed}') &&
      counterApp.includes('disabled={discountMode === "percent" && !customerDiscountAllowed}'),
    "Cards % discount controls must disable while % Age Allowed is off",
  );
  assert.match(
    counterApp,
    /aria-label="Print Balance \(print the customer's balance on the slip\)"/,
  );
  // The old Cards MultiSum totals rows moved into the fields
  // block (no duplicate figures): their distinctive sub-label
  // ("{name} · {n} lines" under the row) must be gone.
  assert.ok(
    !counterApp.includes("{multiSumProduct.name} · {multiSum.lineCount} lines"),
    "the old Cards MultiSum dl rows must be gone",
  );
});

test("CounterApp wiring: % Age gate, per-bill Allowed, print flag on every print path", () => {
  // The preview percent is the gated one (same helper the store
  // runs), and the sale body carries the flag only when off.
  assert.ok(
    counterApp.includes("effectiveCustomerDiscountPercent({"),
    "the preview must gate the percent with the shared helper",
  );
  assert.ok(
    counterApp.includes("applyCustomerDiscount: false"),
    "the sale body must carry applyCustomerDiscount when unticked",
  );
  // (Dec 3, % Age gate) The preview bill discount is gated too,
  // unticking clears a typed % on the spot, and the sale body
  // carries the discount mode + percent for the store re-gate.
  assert.ok(
    counterApp.includes("percentAllowed: customerDiscountAllowed"),
    "the Receipt Disc preview must gate percent mode with the tick",
  );
  assert.ok(
    counterApp.includes("changeCustomerDiscountAllowed") &&
      counterApp.includes('if (!next && discountMode === "percent")'),
    "unticking % Age must clear a typed % discount (no stale %)",
  );
  assert.ok(
    counterApp.includes("billDiscountMode: discountMode") &&
      counterApp.includes("billDiscountPercent: billDiscountValue"),
    "the sale body must carry the discount mode + percent for the server gate",
  );
  // (Dec 3, Candela per-bill ticks) Allowed is a per-bill flag:
  // derived from the attached customer's credit line on every
  // fresh bill, never a customer-record write — the Dec 2
  // PATCH-the-limit handler is gone.
  assert.ok(
    counterApp.includes("defaultBillCreditAllowed("),
    "the Allowed default must derive through the pure helper",
  );
  assert.ok(
    counterApp.includes("deriveCreditAllowed("),
    "fresh bills (attach / detach / clear / sale / hold) must re-derive Allowed",
  );
  assert.ok(
    !counterApp.includes("planCreditAllowedToggle({") &&
      !counterApp.includes("/api/retail/credit/"),
    "the Allowed tick must not PATCH the customer record any more",
  );
  // (Dec 3, owner bug) Re-ticking Allowed with a credit customer
  // attached re-arms the Credit tender (button reads Credit);
  // unticking falls back to Cash.
  assert.ok(
    counterApp.includes(
      '(selectedCustomerRef.current?.credit_limit_paisa ?? 0) > 0',
    ) && counterApp.includes('changeCheckoutMethodRef.current("udhaar")'),
    "re-ticking Allowed with a credit customer must switch the tender back to Credit",
  );
  assert.ok(
    counterApp.includes('if (!next && checkoutMethodRef.current === "udhaar")'),
    "unticking Allowed must fall the Credit tender back to Cash",
  );
  // The credit paths refuse while the tick is OFF, with the
  // plain notice (tender pick, modal UNPAID pick, completion).
  assert.ok(
    counterApp.includes(
      "Credit is not allowed on this bill — tick Allowed first.",
    ),
    "the credit paths must carry the Allowed-off notice",
  );
  assert.ok(
    counterApp.includes('(effStatus === "unpaid" || effStatus === "partial")') &&
      counterApp.includes("!creditAllowedRef.current"),
    "the completion gate must refuse an UNPAID/PARTIAL sale while Allowed is OFF",
  );
  // The Allowed tick rides the hold and resumes with its bill.
  assert.ok(
    counterApp.includes("creditAllowed,"),
    "the held bill must carry the Allowed tick",
  );
  assert.ok(
    counterApp.includes("bill.creditAllowed ??"),
    "a resumed bill must restore its Allowed tick (older holds re-derive)",
  );
  // Print Balance reaches the QZ send, the browser bill print
  // and the window.print slip.
  assert.ok(
    counterApp.includes("printBalance,"),
    "tryDirectPrint must pass printBalance to the QZ send",
  );
  // (Dec 3 ~01:49, owner: "print balance by default off rhna
  // chahye") The tick starts OFF — a fresh session is unticked.
  assert.ok(
    counterApp.includes("const [printBalance, setPrintBalance] = useState(false);") &&
      !counterApp.includes("const [printBalance, setPrintBalance] = useState(true);"),
    "Print Balance must default OFF (fresh session unticked; the cashier ticks it when wanted)",
  );
  assert.ok(
    counterApp.includes("{ bill: true, printBalance }"),
    "the browser bill print must pass printBalance",
  );
  assert.ok(
    counterApp.includes("<RetailReceipt receipt={lastReceipt} printBalance={printBalance} />"),
    "the window.print slip must receive printBalance",
  );
  // The % Age tick rides the hold.
  assert.ok(
    counterApp.includes("customerDiscountAllowed,"),
    "the held bill must carry the % Age tick",
  );
  assert.ok(
    counterApp.includes("const resumedPercentAllowed = bill.customerDiscountAllowed ?? true") &&
      counterApp.includes("setCustomerDiscountAllowed(resumedPercentAllowed)"),
    "a resumed bill must restore its % Age tick",
  );
  // (Dec 3, % Age gate) A held bill with the tick OFF resumes
  // with its % discount cleared — never stale.
  assert.ok(
    counterApp.includes('if (!resumedPercentAllowed && bill.discountMode === "percent")'),
    "resume must clear a held % discount when % Age is off",
  );
});

test("empty bill: the rail resets when the last line goes (owner bug Dec 2 ~22:19)", () => {
  // Transition-based reset in CounterApp: non-empty → empty
  // clears the bill-level rail fields (Receipt Disc, Adjustment,
  // Cash Paid, coupon, redeemed points) so an empty bill never
  // shows a leftover NET TOTAL. The × / Home-delete / Page Up
  // paths all funnel into setLineQty(key, 0), so the emptiness
  // transition covers every removal path; clearBill (Ctrl+D)
  // already resets the same fields.
  assert.ok(
    counterApp.includes("billWasNonEmptyRef"),
    "the empty-bill reset must be transition-based (never wipes a discount typed before the first punch)",
  );
  assert.ok(
    counterApp.includes("lines.length === 0 && returnLines.length === 0"),
    "the reset must key on a fully empty bill (no sale lines, no return lines)",
  );
  for (const setter of [
    'setDiscountInput("")',
    'setReceiptAdjustmentInput("")',
    'setReceivedRupees("")',
    'setCouponInput("")',
    "setAppliedCouponCode(null)",
    'setRedeemPoints("")',
  ]) {
    const occurrences = counterApp.split(setter).length - 1;
    assert.ok(
      occurrences >= 2,
      `${setter} must run in clearBill AND the empty-bill reset`,
    );
  }
});

test("F6/F8 figures: below Balance, digits only, no shift (owner Dec 2 ~22:27 + ~22:29; F6 full-left Dec 3 ~00:13)", () => {
  // Classic: the figures block sits AFTER the Balance row in
  // source order (below the Balance line).
  const balanceAt = classic.indexOf(">Balance</dt>");
  const figuresAt = classic.indexOf("{formatPaisaDigits(billProfitPaisa)}");
  assert.ok(balanceAt > -1 && figuresAt > balanceAt, "the profit figure must render below the Balance line");
  // (Dec 3 ~00:13, owner) The F6 cost figure is FULL LEFT and
  // the F8 profit figure stays right — one fixed-height
  // justify-between row in both views (was justify-end with
  // both figures on the right).
  assert.ok(
    classic.includes("flex min-h-[18px] items-center justify-between gap-3") &&
      counterApp.includes("flex min-h-[18px] items-center justify-between gap-3") &&
      !classic.includes("flex min-h-[18px] items-center justify-end gap-3") &&
      !counterApp.includes("flex min-h-[18px] items-center justify-end gap-3"),
    "the figures share one fixed-height row: F6 cost full-left, F8 profit right (both views)",
  );
  // (Dec 3 ~00:13, owner) The F6 cost figure carries its own
  // colour (sky blue) so it never reads as the F8 profit
  // figure (emerald/red) in either view.
  assert.ok(
    classic.includes("tnum text-sm font-semibold leading-none text-sky-300") &&
      counterApp.includes("tnum text-sm font-semibold leading-none text-sky-300"),
    "the F6 cost figure is sky blue in both views (distinct from the profit figure)",
  );
  assert.ok(
    classic.includes('billProfitPaisa < 0 ? "text-red-300" : "text-emerald-200"') &&
      counterApp.includes('billProfitPaisa < 0 ? "text-red-300" : "text-emerald-300"'),
    "the F8 profit figure keeps its emerald/red colours, unchanged",
  );
  // Digits only: both figures go through formatPaisaDigits (no
  // "Rs"), and neither carries a word label.
  assert.ok(
    classic.includes("{formatPaisaDigits(selectedUnitCostPaisa ?? 0)}"),
    "the cost figure is a bare digit (no 'Cost' word, no 'Rs')",
  );
  assert.ok(
    !classic.includes("Cost {formatPaisa") && !counterApp.includes("Cost {formatPaisa"),
    "the per-line 'Cost Rs X' under item names is gone from both views",
  );
  assert.ok(
    !classic.includes("{formatPaisa(billProfitPaisa)}") &&
      !counterApp.includes("{formatPaisa(billProfitPaisa)}"),
    "the profit figure never renders with 'Rs' any more",
  );
  // No layout shift: rows render for margin roles with the
  // figure invisible while F6/F8 are off.
  assert.ok(
    classic.includes('${railProfitMode !== "hidden" ? "" : " invisible"}') &&
      classic.includes('railCostShown && selectedUnitCostPaisa !== null'),
    "Classic figures keep their rows while F6/F8 are off (invisible, not removed)",
  );
  // The NET TOTAL band is one fixed shape again (no profit-state
  // size/padding switches). (Dec 3) The band's COLOUR switches
  // emerald/red on the signed net (negative-qty returns) — size
  // and padding never move. (Dec 6 branding) The positive state
  // is now the `net-total-band` class (globals.css, driven by
  // the --net-band-* vars whose defaults are the old emerald
  // literals, so unbranded tenants are pixel-identical); the
  // negative state keeps the red literals.
  assert.ok(
    classic.includes("border px-3 py-1") &&
      classic.includes('"border-red-500/40 bg-red-500/10"') &&
      classic.includes('"net-total-band"') &&
      !classic.includes('? "text-[23px]"') &&
      !classic.includes('? "py-[3px]" : "py-1.5"'),
    "the Classic Net Total band is fixed (28px + py-1) — the profit figure left it",
  );
  // Cards parity: figures below the Total Amount band (Cards
  // has no Balance row), same digits-only + no-shift rules.
  const bandAt = counterApp.indexOf("Total Amount\n              </dt>");
  const cardsFiguresAt = counterApp.indexOf("{formatPaisaDigits(billProfitPaisa)}");
  assert.ok(
    bandAt > -1 && cardsFiguresAt > bandAt,
    "the Cards profit figure must render below the Total Amount band",
  );
  assert.ok(
    counterApp.includes("{formatPaisaDigits(cardsSelectedUnitCostPaisa ?? 0)}") &&
      counterApp.includes('${railProfitMode !== "hidden" ? "" : " invisible"}') &&
      counterApp.includes("railCostShown && cardsSelectedUnitCostPaisa !== null"),
    "Cards carries the same cost + profit digits with the same no-shift rows",
  );
  assert.ok(
    counterApp.includes("rounded-xl border px-3.5 py-2") &&
      counterApp.includes("net-total-band") &&
      !counterApp.includes('? "py-[8px]" : "py-2.5"') &&
      !counterApp.includes('? "text-[21px] leading-none"'),
    "the Cards Total Amount band is the premium Net Total band (28px, Classic parity, owner Dec 10) — the profit figure left it",
  );
  // Slightly bigger type for both figures (13px, was 11px).
  assert.ok(
    classic.includes("tnum text-sm font-bold leading-none") &&
      counterApp.includes("tnum text-sm font-bold leading-none"),
    "both figures read at text-sm/14px (owner: slightly bigger than the old 11px)",
  );
});
