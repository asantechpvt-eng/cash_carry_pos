"use client";

// Retail Counter — "Classic" view (Nov 2026, owner order).
//
// The client's old desktop billing screen rebuilt in the premium
// AsanTech look: header strip (invoice / user / live clock /
// customer), Item ID entry row, bill grid, right rail (stock +
// totals + cash), and the 11-button function bar — every button
// wired to the counter's real flows, none dead. This is a VIEW
// only: it renders CounterApp's state and calls CounterApp's
// handlers. No sale, pricing, credit or discount logic lives here;
// the bill, the totals math and the checkout are exactly the
// current counter's.
//
// Desktop-only: CounterApp renders this only at lg and up; below
// lg a stored "classic" preference falls back to the card grid, so
// the mobile counter is untouched.
//
// One-screen fit (Nov 2026 fix): CounterApp constrains the whole
// counter to the viewport in Classic mode, so the header strip,
// entry row, grid, rail and function bar all fit at 1366×768 and
// 1920×1080 with the PWA banner shown; only the bill grid and the
// rail's totals scroll internally. The rail's Cash / Print / Sale
// Type actions stay PINNED at the rail bottom (the cashier's primary
// action must never sit below a scroll fold), and the function bar
// carries left clearance for the Asan companion, which docks fixed
// bottom-left on every page — without it the companion covers the
// bar's first button (Up) outright.
//
// NO product catalog here by design (owner clarification, Nov 14):
// the bill grid starts EMPTY and fills ONLY from a barcode scan,
// an Item ID typed + Enter, or a pick from the entry field's own
// name lookup (≥2 chars, at most 8 matches, only while typing).
// There is no cards/list pane, no name browsing — the cashier
// tallies from the entry field alone. A typed code with no match
// shows an error, never a list. (Check Price is the one
// deliberate exception: a lookup panel the cashier opens on
// purpose with the button, showing matches only after typing —
// it is a tool, not a visible catalog.)
//
// Enter (Nov 2026 fix): the entry <form> has two text-ish inputs
// (Item ID + Quantity) and no submit button, so Chrome never
// fires implicit submission on Enter — the first build's Enter
// did nothing at all. Enter is handled explicitly on both inputs
// now (the form onSubmit stays only as a fallback). Esc clears
// the entry row.
//
// Shortcuts stay IN PLACE (Nov 2026 fix): every function-bar
// button opens its panel, action or the checkout right here —
// the bill stays intact and the cashier never leaves the counter.
// Only Exit navigates (to the Dashboard — that is its purpose).
// Sales Return opens the void flow as a panel (today's bills +
// supervisor password), reusing /retail/sales' own API. The printer
// panel's settings link opens in a NEW tab, so the counter tab
// and its bill are never left behind either.
//
// Audit fixes (Nov 2026, same branch): a typed PACK-unit barcode
// is handed to addByCode unchanged, so it adds the pack at the
// pack price (the first build re-coded it to the product's base
// barcode and added one base unit); a typed SCALE barcode is
// likewise tried through addByCode, which parses its weight —
// the first build could only add products it had resolved to a
// row, so scale barcodes failed outright. The right rail also
// shows what the Cards/List counter shows: scheme savings (+ free
// lines), loyalty balance + redeem, and the GST split — the totals
// were already right (CounterApp computes them), the cashier just
// could not see them. Panel times render in Asia/Karachi, like
// the date chip and the clock.
//
// Deliberately OMITTED (unknown from the screenshot, never guessed
// into the UI): the red "W.I.S.I" button and the top-right "532"
// field. MultiSum Qty/Price were omitted here in C1 for the same
// reason — built Dec 2 (owner named them from his Safeshop
// counter photo: the selected item's combined qty + price across
// its bill lines, shown under On Hand). "% Age Allowed" had no
// matching field in the customer record at C1 — C1 removed its
// disabled checkbox outright (the header now shows the real
// Credit Limit instead; the per-customer discount % itself landed
// in T2 and reads in the rail's Customer Discount row). The system
// has no sequential invoice number — the receipt
// numbers a sale by counter_no, so the header shows the counter
// number as the bill reference, exactly as the current counter
// shows it.
// Candela layout (C1, Nov 2026, owner order): the Classic
// counter re-laid on Candela Personal Edition's Sale & Return
// anatomy — shop-name banner strip, dense header row
// (Salesperson / Customer / Credit Limit / Prev. Bal),
// Qty-first entry row with Hold + reserved Return/Reason
// slots, full-width 10-column bill grid (Margin + Margin%
// columns removed Nov 27, owner order), right rail (Gross → Customer
// Discount → Receipt Disc → Net Gross → Adjustment slot →
// Sales Tax → Net Total big → Cash/Change → Pay + Split +
// reserved Put-on-credit slot), and a bottom strip (Payment
// Mode chips, Comments, print controls, receipt holding).
// Structure Candela jaisa, colorscheme AsanTech (owner,
// Nov 21): the dark/green premium styling stays — no
// Candela light-blue palette. Layout only: no migration,
// no new data fields, no new behaviour; the reserved slots
// (Return, Reason, Adjustment, Margin, copies, second
// comments box) are disabled placeholders for C5.
//
// One-screen fit (C1): the whole counter fits 1366×768
// and 1280×768 with NO rail scrolling and NO page
// scrolling — the rail's totals + Net Total + Pay are all
// TRULY visible (not just in-viewport: a getBoundingClientRect
// check alone lies, because clipped content still reports a
// rect — the staging drive caught this Nov 21, when the
// first C1 build clipped Net Total inside the rail's 80px
// scroll window while the probe said "visible"). The budget
// that makes it fit, measured on staging: container 640px
// (8rem offset; the page below it has 79px of slack at 768h)
// = toolbar ~36 + banner ~30 + header two rows ~65 + entry
// one row ~44 + bottom strip ~36 + function bar ~36 + gaps,
// leaving the middle row ~365px for a rail that needs ~338px
// (incl. the 58px serial-scale block the demo tenant shows).
// The rail keeps its internal scroll container only as a
// safety net for conditional rows (loyalty / scheme); in the
// standard states its scrollHeight equals its clientHeight.
// ROOT CAUSE (Nov 21, fit fix 2): `.retail-shell .field-inset
// { min-height: 48px }` — the UNPARH tap-target rule — beats
// an inline `height` (a CSS min-height always wins over
// height), so every compact Classic field rendered 48px tall
// until each got an inline `minHeight` to match its height.
// Never trust a height style on an inputCls field without
// its minHeight.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { tillLabel } from "@/lib/retail-device-counter";
import { filterRetailProductSearch } from "@/lib/retail-product-search";
import { isExactCodeLookup } from "@/lib/retail-product-not-found";
import { cashPaidEntryBlocked } from "@/lib/retail-cash-paid-guard";
import { nextInvoiceLabel } from "@/lib/retail-next-invoice";
import type { F8ProfitMode } from "@/lib/retail-f8-profit-cycle";
import { useRouter } from "next/navigation";
import { asanPrintPrinters, isAsanPrintRunning } from "@/lib/asanprint-client";
import { pickAutoBillPrinter, readLocalPrinterSettings } from "@/lib/retail-printer-settings";
import { saleMethodDisplayLabel } from "@/lib/retail-split";
import { lineDisplayCode, slipUnitSuffix } from "@/lib/retail-barcodes";
import { formatPaisa, formatPaisaDigits, rupeesToPaisa } from "@/lib/money";
import { retailUnitLabel } from "@/lib/retail-card";
import { selectedLineProfitPaisa } from "@/lib/retail-dashboard";
import {
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
} from "@/lib/retail-schemes";
import {
  formatBillQty,
  isQtyTextAllowed,
  multiSumForProduct,
  qtyFromText,
  type BillDiscountMode,
} from "@/lib/retail-bill";
import {
  computeLineTotalPaisa,
  qtyStepForBaseUnit,
  todayInKarachi,
} from "@/lib/retail-sale";
import {
  entryCodeFor,
  findExactEntryMatch,
  findNameEntryProducts,
} from "@/lib/retail-classic-entry";
import {
  saleSlipRef,
  type RetailSaleSummaryRow,
} from "@/lib/retail-sales-page";
import {
  computeCheckoutLinePaisa,
  totalDiscountPercent,
  type CheckoutLinePaisa,
} from "@/lib/retail-checkout";
import {
  customerListLabel,
  type RetailCustomerType,
} from "@/lib/retail-customer-types";
import AddCustomerPopup from "./AddCustomerPopup";
import ProductListPopup, {
  type MissedSaleRecordInput,
} from "./ProductListPopup";
import UnitDiscountInput from "./UnitDiscountInput";
import LineDiscountAmountInput from "./LineDiscountAmountInput";
import LineDiscountPercentInput from "./LineDiscountPercentInput";
import {
  openCounterPopupLabels,
  recentBillsF9Blocked,
  shouldPayOnCashPaidEnd,
} from "@/lib/retail-classic-print";
import {
  classifyActiveElement,
  elementInsideDialog,
  shouldFocusEntryAfterClick,
  shouldReclaimEntryFocus,
  shouldWatchdogReclaimEntryFocus,
} from "@/lib/retail-entry-focus";
import type { RetailCounterRate } from "@/lib/retail-counter-rate";
import type { RetailCounterView } from "@/lib/retail-counter-view";
import {
  canUseTender,
  COUNTER_TENDER_LABELS,
  type CounterTender,
} from "@/lib/retail-counter-payments";
import type {
  BranchRow,
  CartLine,
  CustomerRow,
  HeldBill,
  ProductRow,
  ReturnBillLine,
  SaleRow,
  UnitRow,
} from "./CounterApp";
import {
  btnCls,
  DialogCloseButton,
  inputCls,
  useEscapeClose,
} from "../../components/ui";
import {
  SalespersonPicker,
  type SalespersonOption,
} from "./SalespersonPicker";
import { BillSearchScreen } from "./BillSearchScreen";
import { RecentBillsScreen } from "./RecentBillsScreen";
import { SplitRailSection } from "./SplitRailSection";
import TillClock from "./TillClock";
import type { BankOption } from "./BankPicker";

type PanelKind = "price" | "trx" | "held" | "printer" | "return" | null;

interface ClassicCounterViewProps {
  /** (Dec 3 ~18:42, owner: "D.Close ka button ap classic m b lga
   *  do popup m ay ... or my today ka b") Function-bar buttons
   *  opening the Shift Close / My Today popups IN PLACE — the open
   *  bill is untouched. CounterApp owns the popups. */
  onOpenDayClose?: () => void;
  onOpenMyToday?: () => void;
  onOpenTillExpense?: () => void;
  onOpenTillReceiving?: () => void;
  onOpenTillOwnerOut?: () => void;
  onOpenTillPayment?: () => void;
  entryRef: RefObject<HTMLInputElement | null>;
  /** (Dec 6, owner: a re-scanned item comes to the end updated)
   *  The bill grid's scroll container — CounterApp scrolls it to
   *  the bottom after every add so the just-touched (last) line
   *  is visible, exactly like the Cards list. */
  billGridRef?: RefObject<HTMLDivElement | null>;
  search: string;
  /** (Dec 14, owner: code search late) True while the server
   *  search for the current text is still loading — the entry
   *  dropdown shows "Searching…" instead of a false
   *  "No items match" during the wait. */
  searchPending?: boolean;
  onSearchChange: (value: string) => void;
  /** Add by typed code with a quantity. True when a line was
   *  added (exact barcode / scale barcode / SKU as the Item
   *  ID); false leaves the text in place as a name search. The
   *  optional priceOverridePaisa is a line rate override,
   *  null/undefined = normal price. Classic always adds at the
   *  normal price (Nov 29, Candela-exact: there is no price
   *  field in the top entry area — the entry row's Price box
   *  is a read-only rate readout; a line's rate changes only
   *  in the grid's Rate cell, and only when the product's
   *  Allow price change flag permits).
   *  (speed-46810) A code the counter has never fetched is NOT
   *  a miss yet — callers try onEntrySubmitRemote when the sync
   *  submit returns false, and resolve when the server lookup
   *  lands. */
  onEntrySubmit: (
    code: string,
    qty: number,
    priceOverridePaisa?: number | null,
  ) => boolean;
  /** (speed-46810) Remote fallback for a code the counter has
   *  never fetched: the `?barcode=` lookup, same add as the
   *  sync path once the product lands. Kept separate so the
   *  sync submit stays a plain boolean (the Classic entry pin
   *  requires the literal sync call sites). */
  onEntrySubmitRemote?: (
    code: string,
    qty: number,
    priceOverridePaisa?: number | null,
  ) => Promise<boolean>;
  /** (Owner Jan 1 2027) A submitted CODE that exists nowhere in
   *  Products: the parent shows the Product-not-found popup
   *  instead of the inline no-match line, so an unregistered
   *  product is never a silent fail. Only exact code lookups
   *  (digits) are reported — name misses keep the inline line. */
  onProductNotFound?: (code: string) => void;
  /** (Owner Jan 2 2027) Cash Paid was reached with an empty
   *  bill (click into the field, Slash cycle, Minus cycle):
   *  the parent shows the plain-English "bill is empty — add
   *  items first" popup; the keystroke never lands. */
  onCashPaidEmptyCart?: () => void;
  /** (Dec 8 ~19:45, owner Wholesale F7 flow) Lookup-only remote
   *  resolve for a code the counter has never fetched: returns
   *  the product/unit (and the parsed weight for a scale
   *  barcode) WITHOUT adding — Wholesale Enter only SELECTS the
   *  item (search -> Qty -> Price -> Enter adds), so the remote
   *  path must not add behind the cashier's back. */
  onEntryLookupRemote?: (
    code: string,
  ) => Promise<{
    product: ProductRow;
    unit: UnitRow | null;
    qty?: number;
  } | null>;
  /** (speed-46810) Server-side product search for the Product
   *  List popup — the counter no longer holds the whole catalog.
   *  The popup fetches matches for its own query through this. */
  onSearchProducts?: (query: string) => Promise<ProductRow[]>;
  products: ProductRow[];
  productById: Map<string, ProductRow>;
  /** Resolved display price (customer / branch / tier aware) — the
   *  counter's own priceFor, shared with the card/list views. */
  priceFor: (
    product: ProductRow,
    unit: UnitRow | null,
    qty: number,
  ) => { unitPricePaisa: number; isTierPrice?: boolean };
  lines: CartLine[];
  lineMoney: CheckoutLinePaisa[];
  subtotal: number;
  lineDiscountPaisa: number;
  discountPaisa: number;
  discountInput: string;
  onDiscountInputChange: (value: string) => void;
  discountMode: BillDiscountMode;
  onDiscountModeChange: (mode: BillDiscountMode) => void;
  total: number;
  /** (189, Candela completion T6) Mixed bill: `total` above is
   *  the NET payable; these carry what the carried returns
   *  took off (the rail's Returns row) and the cash back when
   *  they outweigh the bill. 0 on a plain bill. */
  returnsPaisa?: number;
  cashRefundPaisa?: number;
  /** (Dec 3, owner order) The SIGNED net (sale total − return
   *  credit): negative when the returns outweigh the sale. The
   *  NET TOTAL band shows it in red then; `total` above stays
   *  the net payable the tender settles. Absent = plain bill. */
  signedTotalPaisa?: number;
  /** (189) The open bill's return lines (negative grid rows
   *  after the sale lines) + each line's estimated credit,
   *  index-aligned. Empty/absent = a plain bill. */
  returnLines?: ReturnBillLine[];
  returnLineAmounts?: number[];
  onSetReturnLineQty?: (key: string, qty: number) => void;
  onRemoveReturnLine?: (key: string) => void;
  totalUnits: number;
  selectedLineKey: string | null;
  onSelectLine: (key: string) => void;
  onSetLineQty: (key: string, qty: number) => void;
  /** (T1) Per-line unit change: re-express the line in another
   *  unit of its product (null = base unit), base qty constant. */
  onSetLineUnit?: (key: string, unitId: string | null) => void;
  /** (T1) Sell by amount: set the line's quantity from a typed
   *  rupee amount at the line's current rate. */
  onSetLineAmount?: (key: string, amountPaisa: number) => void;
  /** (T1) The User Price popup is open in CounterApp — the
   *  entry bind waits for the priced line to land. */
  floatingPricePending?: boolean;
  onSetLineDiscountPercent: (key: string, input: string) => boolean;
  /** (Dec 1, Candela completion T3) U.Dist entry: per-unit
   *  discount in rupees — the parent converts it to the line's
   *  discount percent (U.Dist × qty, clamped to the line gross). */
  onSetLineUnitDiscount?: (key: string, input: string) => boolean;
  onSetLinePriceOverride: (key: string, input: string) => void;
  /** (187, Candela completion T4 — Candela D5) This user's
   *  price-edit right, resolved server-side. False (a cashier
   *  with the tenant setting off) disables the RATE cells —
   *  floating-price entry stays open (T1). Absent = allowed. */
  canEditPrice?: boolean;
  /** Per-user ticks (Dec 9): unticked work hides/disables. */
  canDiscount?: boolean;
  canHold?: boolean;
  canReturn?: boolean;
  /** Per-user ticks (Dec 21): Void buttons hide without the
   *  void_bill tick; Add customer hides without customers_manage.
   *  Absent = allowed (older callers); CounterApp always passes
   *  the fail-closed canDo verdict. */
  canVoid?: boolean;
  canAddCustomer?: boolean;
  /** (187, Candela completion T4 — Candela O5) The tenant's
   *  negative-stock mode: in "warn" the On Hand readout flags
   *  red when the bill needs more than is on hand. */
  negativeStockMode?: "block" | "warn" | "allow";
  /** (188, Candela completion T5 — Candela D3/I3) Item-wise
   *  salesperson: the SP Code column (first in the grid, like
   *  Candela) shows only while the tenant setting is ON. A
   *  tenant-level switch, never part of the per-device Columns
   *  chooser. Absent/false = no column, exactly as before. */
  itemWiseSalesperson?: boolean;
  /** (188) Set one line's own salesperson (null = bill-level). */
  onSetLineSalesperson?: (key: string, salespersonId: string | null) => void;
  selectedCustomer: CustomerRow | null;
  /** (182) Typed walk-in name for a no-customer bill — the
   *  editable name field in the header strip (owner order Nov 27:
   *  "Walking Customer" must not be fixed). Blank = Walking
   *  Customer as before; typing never creates a customer record. */
  walkInName: string;
  onWalkInNameChange: (value: string) => void;
  /** (Dec 2, owner order) The header shows ONE balance figure,
   *  Candela-style: "Prev. Bal" = the attached customer's
   *  outstanding khata balance (Rs 0 for a Walking Customer).
   *  Supersedes the Nov 30 Receivable + Payable pair, which
   *  showed the same figure twice and confused. */
  /** (Bill Search, Nov 2026) Owner/supervisor margin gate — passed
   *  through ONLY to the Bill Search screen's Profit-in-Bill figure.
   *  The bill grid's Margin columns are gone (Nov 27 owner order);
   *  this never renders cost data in the grid. */
  customerQuery: string;
  onCustomerQueryChange: (value: string) => void;
  customerResults: CustomerRow[];
  /** (Nov 30) The customer search for the current query settled
   *  with no matches — the dropdown shows "No customer found"
   *  instead of nothing (an empty dropdown read as broken). */
  customerNoMatch?: boolean;
  onSelectCustomer: (customer: CustomerRow) => void;
  onClearCustomer: () => void;
  /** Rate toggle (Cards/List parity): Retail / Wholesale (Nov 30:
   *  Auto removed by owner order — attaching a customer switches
   *  the toggle to their type; F7 / a click overrides it for the
   *  bill). `wholesaleApplied` drives the indicator;
   *  `customerPricesCount` is the attached customer's
   *  price-override count (0 = no note). */
  rateMode?: RetailCounterRate;
  onRateModeChange?: (mode: RetailCounterRate) => void;
  /** (Dec 8 ~19:45, owner Wholesale F7 flow — supersedes the
   *  Dec 2 "price field m cursor" order) CounterApp bumps this
   *  on every USER rate switch (F7 / the header toggle); the
   *  effect below moves the cursor to the item SEARCH BAR in
   *  Wholesale (search -> Enter -> Qty -> Enter -> Price ->
   *  Enter adds) and to the entry field in Retail, in every
   *  case. Customer attach and fresh-bill resets never bump
   *  it, so focus is never stolen mid-scan. */
  rateFocusSignal?: number;
  wholesaleApplied?: boolean;
  customerPricesCount?: number;
  /** (Nov 30, F8) The bill's estimated profit (payable total −
   *  lines at current cost — the dashboard rule), computed by
   *  CounterApp ONLY for owner/supervisor (canViewMargin); null
   *  for a cashier, whose catalog carries no cost at all.
   *  `railProfitMode` is the F8 press cycle — hidden by default,
   *  reset on every fresh bill. */
  billProfitPaisa?: number | null;
  /** (owner Dec 20) F8 press cycle: hidden -> selected item
   *  profit -> profit of ALL bill items -> hidden ... */
  railProfitMode?: F8ProfitMode;
  /** (Nov 30 ~20:28, F6) Per-line cost readout in the grid —
   *  owner/supervisor only (cost_paisa is null for a cashier),
   *  hidden by default, reset on every fresh bill. */
  railCostShown?: boolean;
  /** (Dec 7, owner) Cost Price column in the Product List
   *  popup — CounterApp passes canViewMargin here; the column
   *  shows only for owner/supervisor, never for a cashier. */
  canViewCost?: boolean;
  /** (Nov 30, F4) CounterApp bumps this on every F4 press; the
   *  effect below runs the two-step cycle: focus the customer
   *  search field, or — focus already there — open Add customer. */
  customerFocusSignal?: number;
  /** (Nov 30, Alt+T) CounterApp bumps this on every Alt+T press;
   *  the effect below toggles the held-bills (Retrieve) panel —
   *  the same open path as the Retrieve function-bar button. */
  retrieveSignal?: number;
  /** (Nov 30 ~20:30, Home) CounterApp bumps this on every Home
   *  press; the effect below opens the delete-row popup (type a
   *  row serial number, that line is deleted). */
  deleteRowSignal?: number;
  /** (Nov 30, Page Up) CounterApp bumps this on every Page Up
   *  press; the effect below removes the bill's last line
   *  through the grid's own removal path, ignoring the press
   *  while any popup/panel owns the screen. */
  deleteLastSignal?: number;
  /** (Nov 30, Slash) CounterApp bumps this on every / press
   *  that resolves to the cycle; the effect below moves focus
   *  Receipt Disc -> Cash Paid -> Receipt Disc (from anywhere
   *  else it lands on Receipt Disc first). */
  slashSignal?: number;
  /** (Nov 30, Minus) CounterApp bumps this on every - press
   *  that resolves to the cycle (empty Barcode / Cash Paid /
   *  outside text entry only — hyphen typing in codes is
   *  preserved by the resolver); the effect below moves focus
   *  Barcode -> Cash Paid -> Barcode. */
  minusSignal?: number;
  /** (Dec 3 ~18:22, owner correction) CounterApp bumps this on
   *  every + press that resolves to the toggle; the effect
   *  below moves focus search bar <-> entry QTY (from the
   *  entry QTY back to the search bar; from anywhere else to
   *  the entry QTY). Plus never increments any quantity. */
  plusFocusSignal?: number;
  /** (Dec 1, Candela completion T3) CounterApp bumps this on
   *  every Alt+L press; the effect below toggles the Product
   *  List popup — the same open path as the Product List
   *  function-strip button. */
  productListSignal?: number;
  /** (Dec 1, Candela completion T6) CounterApp bumps this on
   *  every Alt+R press; the effect below opens the Sales
   *  Return panel — the same open path as the Return buttons. */
  returnSignal?: number;
  /** (Dec 1, Candela completion T3) Record a missed sale from
   *  the Product List popup's footer form; true on success. */
  onRecordMissedSale?: (
    input: MissedSaleRecordInput,
  ) => Promise<boolean>;
  /** Live serial scale (Cards/List parity): shown only when a
   *  scale is available on this device; the connect/apply actions
   *  are the counter's own handlers. */
  serialAvailable?: boolean;
  scaleConnected?: boolean;
  liveWeightKg?: number | null;
  onToggleSerialScale?: () => void;
  onApplyLiveWeight?: () => void;
  cashierName: string | null;
  counterNo: number;
  /** (owner Dec 22, 2026) The exact next invoice number for
   *  this branch + counter, from the server — shown beside
   *  Customer/Member. Null = unknown or another scope: show
   *  nothing, never a guessed number. */
  nextInvoiceNo?: number | null;
  branchId: string;
  /** (Nov 22, owner report) The toolbar is gone in Classic, so
      its unique controls live in this header instead: the Branch
      select (branch-scoped counter — must stay), the view
      switcher (the only way back to Cards/List) and the back
      arrow (reopens the sidebar in place) — both in the Bill
      header strip since Dec 2 ~22:31 (owner order: the top
      bar and its LIVE SALE pill are gone). Date
      and Counter No. are already here (Date Time, Invoice #
      Counter N) and are NOT duplicated. `branches` is the list
      CounterApp already fetched for the toolbar — no new fetch. */
  branches: BranchRow[];
  onBranchIdChange: (id: string) => void;
  canSwitchBranch?: boolean;
  onOpenSidebar: () => void;
  view: RetailCounterView;
  onViewChange: (view: RetailCounterView) => void;
  checkoutMethod: CounterTender;
  onCheckoutMethodChange: (method: CounterTender) => void;
  /** The tenders the shop offers right now (settings-gated): the
   *  rail renders one chip per tender, only when more than one is
   *  offered. Udhaar is one of them — the rail's one-tap credit
   *  pick (disabled until a customer is attached). */
  offeredTenders: CounterTender[];
  receivedRupees: string;
  onReceivedRupeesChange: (value: string) => void;
  /** Rail Pay (Nov 27): Cash completes straight from the rail
   *  (no modal); other tenders open the checkout modal — the
   *  parent's payNow decides. */
  onCashPay: () => void;
  /** (Dec 3, rail split) The split section in the rail: open
   *  state, the Split button's toggle, per-tender amounts +
   *  banks, the typed legs total and the pay-attempt error.
   *  Pay/End completes the split from the rail (onCashPay). */
  splitOpen: boolean;
  onToggleSplit: () => void;
  splitAmounts: Partial<Record<CounterTender, string>>;
  onSplitAmountChange: (tender: CounterTender, value: string) => void;
  splitBanks: BankOption[];
  splitBankIds: Partial<Record<CounterTender, string | null>>;
  onSplitBankChange: (tender: CounterTender, id: string | null) => void;
  onCreateBank: (
    name: string,
    accountNo: string,
  ) => Promise<BankOption | null>;
  splitLegsTotalPaisa: number;
  splitError: string | null;
  /** Dismiss the split validation message (× on its line). */
  onDismissSplitError?: () => void;
  hasCustomer: boolean;
  /** (Nov 30, owner order) No separate "Put on credit" button:
   *  the Pay button itself carries credit — with the Credit
   *  mode selected (auto-selected when a credit-ready customer
   *  attaches), Pay/F6 settles on khata via the parent's payNow. */
  /** A sale is being completed right now — Pay (like the
   *  modal's Complete) must not double-fire. */
  busy: boolean;
  printReceipt: boolean;
  onPrintReceiptChange: (value: boolean) => void;
  onHold: () => void;
  onClearBill: () => void;
  onRefreshRecentSales: () => void;
  /** Refresh the loaded catalog (stock) — called after an in-place
   *  void, whose returned stock would otherwise keep showing stale
   *  in the rail's On Hand Qty until the page is reloaded. Same
   *  full reload afterSale already does after every sale. */
  onRefreshProducts: () => void;
  held: HeldBill[];
  onResumeHeld: (bill: HeldBill) => void;
  onDiscardHeld: (bill: HeldBill) => void;
  recentSales: SaleRow[];
  onReprintSale: (saleId: string) => void;
  /** (Dec 12, 2026) A4 Sales Invoice (Nimbus-style): open the
   *  bill's A4 preview modal — the parent fetches the detail
   *  and shapes the invoice, like onReprintSale. */
  onA4Sale: (saleId: string) => void;
  /** (Dec 12, 2026) A4 for the last bill (the Print Last
   *  button's A4 twin): the parent opens the A4 preview for
   *  the armed receipt, else the newest recent bill. */
  onA4Last: () => void;
  /** (173, Candela C5) Open the line-return form for a completed
   *  bill (the Sales Return panel's Return button + the entry
   *  row's Return button) — the parent fetches the detail and
   *  opens the return modal. */
  onReturnSale: (sale: RetailSaleSummaryRow) => void;
  /** (189, Candela completion T6) Open the return form in mixed
   *  mode for a completed bill — the picked lines join the
   *  open bill as return lines (the Return panel's "Add to
   *  bill" button). Optional — absent hides the button. */
  onAddReturnToBill?: (sale: RetailSaleSummaryRow) => void;
  /** (192) Open the manual (bill-less) return form — the Return
   *  panel's "Return without a bill" button. Optional — absent
   *  hides the button. */
  onOpenManualReturn?: () => void;
  onPrintLast: () => void;
  canPrintLast: boolean;
  invoicePrinter: string | null;
  /** (237, owner Dec 14) Label + A4/Report printer names for the
   *  Ready Printer panel. */
  labelPrinter?: string | null;
  reportPrinter?: string | null;
  billInProgress: boolean;
  errorMsg: string | null;
  notice: string | null;
  /** Dismiss the notice banner (owner report Nov 22): one tap on
      its ×, or the 8s auto-dismiss timer in CounterApp. */
  onDismissNotice: () => void;
  /** Dismiss the error banner (owner Dec 3: every bar carries a
      × — errors included). Clears errorMsg in CounterApp; the
      local entryError is cleared in this view. The underlying
      condition is unchanged — a fresh error shows again. */
  onDismissError?: () => void;
  /** Scheme savings on this bill (Cards/List parity) — the totals
   *  already include them; these props only let the cashier SEE
   *  them. All optional: 0 / empty when no scheme applies. */
  schemeDiscountPaisa?: number;
  /** (Dec 2) Per-line scheme discounts aligned to `lines` — the
   *  grid chip shows how much discount THIS item got (the product
   *  Default Discount / a promotion). Display only: the line
   *  totals stay gross-of-scheme, exactly as stored. */
  lineSchemeDiscountsPaisa?: number[];
  schemeFreeValuePaisa?: number;
  schemeNames?: string[];
  schemeFreeLines?: { productId: string; qty: number; schemeName?: string }[];
  /** (Dec 9) Happy Hours schemes live right now (indicator). */
  happyHoursNames?: string[];
  /** (185, Candela completion T2) The customer-% discount on this
   *  bill — CounterApp computes it with the same pure function the
   *  sale transaction runs; the rail's Customer Discount row shows
   *  exactly this figure (Candela's own rail row). */
  customerDiscountPaisa?: number;
  /** (190, Candela completion T7 — Candela J24) Gift coupon: the
   *  rail's Coupon row renders only when the tenant has active
   *  coupons (couponsAvailable), so a coupon-less shop's rail is
   *  byte-identical. The figure is CounterApp's preview (the
   *  sale transaction re-evaluates the code server-side). */
  couponsAvailable?: boolean;
  couponInput?: string;
  onCouponInputChange?: (value: string) => void;
  appliedCouponCode?: string | null;
  couponDiscountPaisa?: number;
  couponNote?: string | null;
  onApplyCoupon?: () => void;
  onRemoveCoupon?: () => void;
  /** (190, Candela completion T7 — Candela J19/J21) The two
   *  read-only popups: batch details for the selected line's
   *  product, credit details for the attached customer.
   *  CounterApp owns the popup state. */
  onShowBatches?: (productId: string) => void;
  onShowCreditInfo?: () => void;
  /** (185) Discount types for the add-customer popup's picker. */
  customerTypes?: RetailCustomerType[];
  /** (185) Security On — hide customer names in the search list. */
  customerSecurityOn?: boolean;
  /** (185) Owner/supervisor — the add-customer popup shows its
   *  credit section only then (CounterApp passes canViewMargin,
   *  the same server verdict that gates cost/profit). */
  canSetCredit?: boolean;
  /** (Dec 3, Candela per-bill ticks) The "Allowed" tick — a
   *  per-bill flag ("this bill may be sold on credit"),
   *  tickable on any bill including a Walking Customer bill.
   *  CounterApp owns the state + the credit-path gates; Classic
   *  only renders the tick and reports the flip. Absent = no
   *  tick control (older callers). */
  creditAllowed?: boolean;
  onCreditAllowedChange?: (next: boolean) => void;
  /** (Dec 2, Candela rail) "% Age Allowed": the attached
   *  customer's discount % applies to this bill. CounterApp owns
   *  the state + the sale-body flag; Classic renders the tick. */
  customerDiscountAllowed?: boolean;
  onCustomerDiscountAllowedChange?: (next: boolean) => void;
  /** (Dec 2, Candela rail) The attached customer's RAW discount
   *  percent (0 = none) — the "% Age Allowed" tick's enable
   *  gate. The paisa figure rides customerDiscountPaisa. */
  customerDiscountPercent?: number;
  /** (Dec 2, Candela rail) "Print Balance": the slip carries the
   *  customer's balance lines. CounterApp owns the state and
   *  feeds every print path. */
  printBalance?: boolean;
  onPrintBalanceChange?: (next: boolean) => void;
  /** (185) Show a transient notice (the add-customer popup's
   *  partial-save note lands here). */
  onNotice?: (message: string) => void;
  /** Loyalty (Cards/List parity): redeem only when enabled AND a
   *  customer is attached — CounterApp caps the value server-side. */
  loyaltyEnabled?: boolean;
  loyaltyBalance?: number | null;
  redeemPoints?: string;
  onRedeemPointsChange?: (value: string) => void;
  redeemPaisa?: number;
  /** GST split (Cards/List parity): label like "GST (FBR) 18%"
   *  or "incl. GST (FBR) 18%"; paisa 0 when GST is off or nil. */
  gstLabel?: string | null;
  gstPaisa?: number;
  /** Sale note (CounterApp's checkoutNote, shared with the
   *  checkout modal — typing in the bottom strip edits the
   *  same value the modal shows, and it clears on sale
   *  completion like the modal's own field). */
  note?: string;
  onNoteChange?: (value: string) => void;
  /** (173, Candela C5) The new counter fields, all owned by
   *  CounterApp and rendered here in the C1-reserved slots. */
  /** Salesperson master — the header strip's picker, synced
   *  with the checkout modal's picker (one CounterApp state). */
  salespersons?: SalespersonOption[];
  salespersonId?: string | null;
  onSalespersonIdChange?: (id: string | null) => void;
  onCreateSalesperson?: (
    name: string,
    phone: string,
    code: string,
  ) => Promise<SalespersonOption | null>;
  /** Receipt adjustment (rail, signed rupees text) — the
   *  reason is typed in the checkout modal. */
  adjustmentInput?: string;
  onAdjustmentInputChange?: (value: string) => void;
  /** Additional Comments (bottom strip) — stored on the sale
   *  and printed on the receipt, beside the Note. */
  additionalNote?: string;
  onAdditionalNoteChange?: (value: string) => void;
  /** Receipt copies (bottom strip, 1–5) — the print path
   *  sends the slip that many times. */
  receiptCopies?: number;
  onReceiptCopiesChange?: (value: number) => void;
  /** Receipt type (bottom strip) — Primary, or Duplicate for
   *  a re-issued receipt. Reprints always force Duplicate. */
  receiptType?: "primary" | "duplicate";
  onReceiptTypeChange?: (value: "primary" | "duplicate") => void;
  /** Print barcode labels (stickers) with the receipt. */
  printStickers?: boolean;
  onPrintStickersChange?: (value: boolean) => void;
}

// (T1, Nov 30: Unit 40 -> 72px so the per-line unit picker
// shows "5kg Bag" / "50kg Bori" without clipping; the grid's
// true min rises 688 -> 720, still under the 840 floor the
// rail-ceiling geometry is proven against — the Name column
// simply takes 32px less at the floor.)
// (Dec 1, Candela completion T3 — Grid Settings column
// chooser): the columns are data now. The OPTIONAL ones can
// be hidden from the footer's Columns menu, persisted per
// device like the rail width. The template is an inline
// gridTemplateColumns (a runtime-built Tailwind class would
// never be generated). Hiding a column only shrinks the fixed
// width the grid needs, so the 840px rail-ceiling geometry
// stays safe.
// (Dec 2, Candela grid columns — owner: "ham ny b bss yahi
// column show krvany hn baki extra niii", Candela photo): the
// DEFAULT grid is exactly Sr# | Item Name | Price | Qty |
// Disc | Total. Item ID (the old Product Code), Unit, U.Dist
// and Disc % stay in the Columns chooser, OFF by default —
// "item id ka by default bnd rhy wo column on kryn to phr
// ay". Disc shows the line's discount AMOUNT in rupees
// (typeable total; per-unit entry stays in U.Dist, percent
// entry in Disc %). The × delete button is a row action, not
// a data column, and stays. SP Code stays tenant-setting-
// gated (188), never in the chooser.
type GridColumnId =
  | "sp"
  | "sr"
  | "code"
  | "name"
  | "unit"
  | "rate"
  | "qty"
  | "disc"
  | "udist"
  | "discount"
  | "total"
  | "delete";
const GRID_COLUMNS: {
  id: GridColumnId;
  label: string;
  width: string;
  optional: boolean;
  alignRight?: boolean;
}[] = [
  // (188, Candela D3/I3) SP Code — FIRST in the grid, exactly
  // where Candela puts it when Item Wise Sales Person is on.
  // Not `optional`: the tenant setting gates it (visibleColumns
  // below), never the per-device Columns chooser. 72px + one
  // gap = 76px; the grid's true min rises 720 -> 796, still
  // under the 840 floor the rail geometry is proven against.
  { id: "sp", label: "SP Code", width: "72px", optional: false },
  { id: "sr", label: "Sr#", width: "28px", optional: false },
  { id: "name", label: "Item Name", width: "minmax(92px,1fr)", optional: false },
  { id: "unit", label: "Unit", width: "72px", optional: true },
  { id: "rate", label: "Price", width: "92px", optional: false, alignRight: true },
  { id: "qty", label: "Qty", width: "56px", optional: false, alignRight: true },
  // (Dec 2, Candela grid columns) Disc = the line's discount
  // amount in rupees, typeable as a line total (the typed
  // total converts to the line's discount percent — the same
  // percent the server recomputes from). 72px: an amount like
  // "1850.50" at 14px needs more than the old 56px percent box.
  { id: "disc", label: "Disc", width: "72px", optional: false, alignRight: true },
  { id: "udist", label: "U.Dist", width: "52px", optional: true, alignRight: true },
  { id: "discount", label: "Disc %", width: "56px", optional: true, alignRight: true },
  { id: "total", label: "Total", width: "104px", optional: false, alignRight: true },
  // (Dec 1 ~21:30, owner live screenshot) Code 88 -> 104px: a
  // 13-digit barcode at 11px mono fills 88px edge-to-edge, so
  // the code read as glued to the product name. 104px shows the
  // full code with clear air; the grid's true min rises
  // 688 -> 704, still under the 840 floor. (Dec 2) Relabelled
  // Item ID and moved after Total, where the owner's Candela
  // photo puts it; OFF by default, on from the Columns chooser.
  // (Dec 2 ~22:43, owner: "item id ka design to thk sy lgao")
  // With Item ID ON the right edge read crammed — Total's
  // right-aligned value ran straight into the left-aligned
  // code ("Rs 560 10008 ×"). Now 120px + right-aligned like
  // the other numeric columns: the code sits at its column's
  // right edge with clear air after Total, and the cell's
  // pr-2 keeps it off the × button. True min 720, still
  // under the 840 floor; the Name flex absorbs the 16px.
  { id: "code", label: "Item ID", width: "120px", optional: true, alignRight: true },
  { id: "delete", label: "Delete", width: "28px", optional: false },
];
// (Dec 2, Candela grid columns) Key bumped v1 -> v2 so every
// device takes the owner's new default (Sr# | Item Name |
// Price | Qty | Disc | Total) instead of a stale v1 choice.
const GRID_COLUMNS_KEY = "asantech.retail.classic-grid-columns.v2";
// The Candela default: Item ID, Unit, U.Dist and Disc % start
// hidden; the Columns chooser turns any of them on per device.
const DEFAULT_HIDDEN_GRID_COLUMNS: ReadonlySet<GridColumnId> = new Set([
  "code",
  "unit",
  "udist",
  "discount",
]);
function readHiddenGridColumns(): Set<GridColumnId> {
  try {
    if (typeof window === "undefined")
      return new Set(DEFAULT_HIDDEN_GRID_COLUMNS);
    const raw = window.localStorage.getItem(GRID_COLUMNS_KEY);
    if (!raw) return new Set(DEFAULT_HIDDEN_GRID_COLUMNS);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set(DEFAULT_HIDDEN_GRID_COLUMNS);
    const optional = new Set(
      GRID_COLUMNS.filter((c) => c.optional).map((c) => c.id),
    );
    return new Set(
      parsed.filter(
        (v): v is GridColumnId =>
          typeof v === "string" && optional.has(v as GridColumnId),
      ),
    );
  } catch {
    return new Set(DEFAULT_HIDDEN_GRID_COLUMNS);
  }
}

// Resizable rail (owner report Nov 22): the bill grid / totals
// rail split drags with the mouse. Defaults stay exactly as now
// (rail 360px); the width persists per device in localStorage
// (same pattern as the counter-view key). Rail floor 280px:
// narrower clips the 28px Net Total band and the Receipt Disc /
// Cash Paid inputs. Rail ceiling 480px, but never at the grid's
// expense: the grid's fixed columns need 688px (GRID_COLS —
// fixed 544 + Name min 92 + 9 gaps + px-2), so the live ceiling
// is min(480, rowWidth - 840 - 34): the row is grid | gap-3 (12px)
// | splitter (10px) | gap-3 (12px) | rail — TWO gaps, not one.
// Round 3's formula subtracted 22 (one gap) and under-counted by
// 12px: at 1280 the rail sat at 358px while the grid measured 826px
// against its 832px content — a 6px horizontal overflow the drive
// never asserted. With 34 the ceiling is 346px at 1280 and the grid
// lands exactly on its 840px floor.
// (Rail de-congest, Nov 22 — grid row: Total 88→104px so
// "Rs 50,001,545" fits on one line, Rate 80→92px so the 8-digit
// rate is fully visible — the first pass at 88px left the rate 1px
// short (avail 68 vs natural 69, drive G3); funded by Name min
// 120→92, Unit 48→40, Qty 64→56 — measured in the staging drive,
// not guessed: Total needs 99px, Rate 69px inner.
// (Margin columns removed Nov 27, owner order: the Margin 88px +
// Margin % 56px columns are gone, so the grid's TRUE min was
// 688 (fixed 544 + Name min 92 + 9 gaps + px-2); Code 88 -> 104
// on Dec 1 (owner: code glued to the name) makes it 704
// (fixed 560). GRID_MIN_WIDTH
// stays 840 on purpose: the rail ceiling geometry proven in the
// Nov 22–23 rounds is unchanged, and the grid can never be
// dragged into horizontal overflow — the Name column simply
// takes the freed width.)
// (Dec 3 ~01:34–01:36, owner: "laptop pr by default sidecart
// column ki width zyada kro" + "side cart waly column ko khench
// k mazeed bra b ni kr ho raha") The fixed 840px floor is what
// capped the rail at 346px on a 1280 laptop — the grid's TRUE
// minimum for the columns actually on show is far lower (512px
// for the default six + Name min), so the floor is now computed
// from the visible columns (gridMinWidthFor below): the rail
// defaults to 400px and drags to 600px, and the ceiling always
// leaves the grid exactly the width its visible columns need —
// turning Item ID on raises the floor by its 120px, hiding
// columns frees the width. The storage key bumps to v2 so every
// device takes the new 400px default instead of a width stored
// under the old capped geometry (the grid-columns v2 precedent).
const RAIL_WIDTH_KEY = "asantech.retail.classic-rail-width.v2";
const RAIL_WIDTH_DEFAULT = 400;
const RAIL_WIDTH_MIN = 280;
const RAIL_WIDTH_MAX = 600;

/** The bill grid's true minimum width for the columns on show:
 *  every fixed column's px width (the Name column contributes
 *  its minmax minimum) + the 4px gaps between them + the rows'
 *  px-2 padding. The rail's drag ceiling leaves exactly this
 *  much for the grid, so the rail can be dragged wide without
 *  ever clipping a column. */
function gridMinWidthFor(columns: { width: string }[]): number {
  const fixed = columns.reduce((sum, c) => {
    const m = /(\d+)px/.exec(c.width);
    return sum + (m ? Number(m[1]) : 0);
  }, 0);
  return fixed + Math.max(0, columns.length - 1) * 4 + 16;
}

/** Grid Qty cell (T1): fractional kg/litre quantities type
 *  cleanly (".25", "0.25", "1.5"). Commits only a complete
 *  positive number; a deliberate 0 removes the line on blur
 *  (the standing grid rule); blur resyncs.
 *  (Dec 30, 2026 — owner video: "0.250" type karne par field
 *  0.2 par atak gaya, teesra decimal andar nahi gaya, total
 *  adhoori miqdar 0.2 par bana) The old NUMBER input is gone:
 *  between the browser's own value sanitising and the
 *  not-focused resync effect writing the last committed qty
 *  back into the DOM, a mid-typing "0.25" could be overwritten
 *  by the earlier commit "0.2" — the digit never landed and
 *  the line total stayed on the partial quantity. The cell is
 *  now a TEXT input whose raw text this component owns while
 *  focused (the Cards LineQtyInput pattern): nothing writes
 *  String(qty) back into a focused cell, ever. The text guard
 *  (isQtyTextAllowed) admits at most the 3 decimal places the
 *  quantity columns store, so the typed quantity is exactly
 *  the committed quantity — no silent rounding, no truncation.
 *  The native spinner arrows the number input carried are
 *  gone with it; quantity is typed (the standing rule since
 *  Dec 3: Plus never increments, qty is typed manually). */
function GridQtyInput({
  qty,
  onQty,
  ariaLabel,
  onEnter,
  allowNegative = false,
}: {
  qty: number;
  onQty: (qty: number) => void;
  ariaLabel: string;
  /** (Dec 2 ~22:11, owner Candela flow) Enter in the grid Qty
   *  cell returns to the entry field (scanner-ready) — typing
   *  sets the qty, Enter moves on. (Dec 3 ~18:22) Plus here is
   *  the global focus toggle (to the entry QTY) — it never
   *  increments this line. */
  onEnter?: () => void;
  /** (Dec 3, owner order) Sale lines only: the Minus key types
   *  "-" in this cell (the global Minus shortcut is stopped
   *  here) and a negative qty commits — the line becomes a
   *  RETURN line on the bill. T6 return-line cells keep the
   *  positive-only rule. */
  allowNegative?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      className={`tnum h-[22px] w-full rounded-lg border border-line bg-panel px-2 text-center text-sm font-semibold outline-none ${
        qty < 0 ? "text-red-300" : "text-ink"
      }`}
      type="text"
      inputMode="decimal"
      value={text ?? String(qty)}
      onFocus={(e) => {
        setText(String(qty));
        e.currentTarget.select();
      }}
      onBlur={() => {
        if (text !== null && text.trim() !== "") {
          const n = qtyFromText(text);
          if (n !== null && n === 0) onQty(0);
        }
        setText(null);
      }}
      onChange={(e) => {
        const v = e.target.value;
        if (!isQtyTextAllowed(v, allowNegative)) return;
        setText(v);
        const n = qtyFromText(v);
        if (n !== null && (allowNegative ? n !== 0 : n > 0)) onQty(n);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onEnter?.();
        } else if (allowNegative && e.key === "-") {
          // (Dec 3, owner order) The Minus KEY types "-" in a
          // sale line's QTY cell — everywhere else it keeps
          // its shortcut (search ↔ Cash Paid). Stopping
          // propagation is the whole mechanism.
          e.stopPropagation();
        }
        // (Dec 3 ~18:22, owner correction) "+" / "=" are NOT
        // handled here: Plus never increments this line — the
        // global handler toggles focus to the entry QTY field.
      }}
      aria-label={ariaLabel}
    />
  );
}

function clampRailWidth(width: number, max: number): number {
  return Math.min(max, Math.max(RAIL_WIDTH_MIN, width));
}

function readRailWidth(): number {
  try {
    if (typeof window === "undefined") return RAIL_WIDTH_DEFAULT;
    const raw = window.localStorage.getItem(RAIL_WIDTH_KEY);
    const parsed = raw === null ? NaN : Number(raw);
    if (!Number.isFinite(parsed)) return RAIL_WIDTH_DEFAULT;
    return clampRailWidth(parsed, RAIL_WIDTH_MAX);
  } catch {
    return RAIL_WIDTH_DEFAULT;
  }
}

export default function ClassicCounterView(props: ClassicCounterViewProps) {
  const {
    onOpenDayClose,
    onOpenMyToday,
    onOpenTillExpense,
    onOpenTillPayment,
    onOpenTillReceiving,
    onOpenTillOwnerOut,
    entryRef,
    billGridRef,
    search,
    searchPending,
    onSearchChange,
    onEntrySubmit,
    onEntrySubmitRemote,
    onProductNotFound,
    onCashPaidEmptyCart,
    onEntryLookupRemote,
    onSearchProducts,
    products,
    productById,
    priceFor,
    lines,
    lineMoney,
    subtotal,
    lineDiscountPaisa,
    discountPaisa,
    discountInput,
    onDiscountInputChange,
    discountMode,
    onDiscountModeChange,
    total,
    returnsPaisa = 0,
    cashRefundPaisa = 0,
    signedTotalPaisa,
    returnLines = [],
    returnLineAmounts = [],
    onSetReturnLineQty,
    onRemoveReturnLine,
    totalUnits,
    selectedLineKey,
    onSelectLine,
    onSetLineQty,
    onSetLineUnit,
    onSetLineDiscountPercent,
    onSetLineUnitDiscount,
    onSetLinePriceOverride,
    canEditPrice = true,
    canDiscount = true,
    canHold = true,
    canReturn = true,
    canVoid = true,
    canAddCustomer = true,
    negativeStockMode = "block",
    itemWiseSalesperson = false,
    onSetLineSalesperson,
    selectedCustomer,
    walkInName,
    onWalkInNameChange,
    customerQuery,
    onCustomerQueryChange,
    customerResults,
    customerNoMatch = false,
    onSelectCustomer,
    onClearCustomer,
    rateMode = "retail",
    onRateModeChange,
    rateFocusSignal = 0,
    wholesaleApplied = false,
    customerPricesCount = 0,
    billProfitPaisa = null,
    railProfitMode = "hidden",
    railCostShown = false,
    canViewCost = false,
    customerFocusSignal = 0,
    retrieveSignal = 0,
    deleteRowSignal = 0,
    deleteLastSignal = 0,
    slashSignal = 0,
    minusSignal = 0,
    plusFocusSignal = 0,
    productListSignal = 0,
    returnSignal = 0,
    onRecordMissedSale,
    serialAvailable = false,
    scaleConnected = false,
    liveWeightKg = null,
    onToggleSerialScale,
    onApplyLiveWeight,
    cashierName,
    counterNo,
    nextInvoiceNo = null,
    branchId,
    branches,
    onBranchIdChange,
    canSwitchBranch = false,
    onOpenSidebar,
    view,
    onViewChange,
    checkoutMethod,
    onCheckoutMethodChange,
    offeredTenders,
    receivedRupees,
    onReceivedRupeesChange,
    onCashPay,
    splitOpen,
    onToggleSplit,
    splitAmounts,
    onSplitAmountChange,
    splitBanks,
    splitBankIds,
    onSplitBankChange,
    onCreateBank,
    splitLegsTotalPaisa,
    splitError,
    onDismissSplitError,
    hasCustomer,

    busy,
    printReceipt,
    onPrintReceiptChange,
    onHold,
    onClearBill,
    onRefreshRecentSales,
    onRefreshProducts,
    held,
    onResumeHeld,
    onDiscardHeld,
    recentSales,
    onReprintSale,
    onA4Sale,
    onA4Last,
    onReturnSale,
    onAddReturnToBill,
    onOpenManualReturn,
    onPrintLast,
    canPrintLast,
    invoicePrinter,
    labelPrinter,
    reportPrinter,
    billInProgress,
    errorMsg,
    notice,
    onDismissNotice,
    onDismissError,
    schemeDiscountPaisa = 0,
    lineSchemeDiscountsPaisa = [],
    schemeFreeValuePaisa = 0,
    schemeNames = [],
    schemeFreeLines = [],
    happyHoursNames = [],
    customerDiscountPaisa = 0,
    couponsAvailable = false,
    couponInput = "",
    onCouponInputChange,
    appliedCouponCode = null,
    couponDiscountPaisa = 0,
    couponNote = null,
    onApplyCoupon,
    onRemoveCoupon,
    onShowBatches,
    onShowCreditInfo,
    customerTypes = [],
    customerSecurityOn = false,
    canSetCredit = false,
    creditAllowed = false,
    onCreditAllowedChange,
    customerDiscountAllowed = true,
    onCustomerDiscountAllowedChange,
    customerDiscountPercent = 0,
    printBalance = true,
    onPrintBalanceChange,
    onNotice,
    loyaltyEnabled = false,
    loyaltyBalance = null,
    redeemPoints = "",
    onRedeemPointsChange,
    redeemPaisa = 0,
    gstLabel = null,
    gstPaisa = 0,
    note = "",
    onNoteChange,
    salespersons = [],
    salespersonId = null,
    onSalespersonIdChange,
    onCreateSalesperson,
    adjustmentInput = "",
    onAdjustmentInputChange,
    additionalNote = "",
    onAdditionalNoteChange,
    receiptCopies = 1,
    onReceiptCopiesChange,
    receiptType = "primary",
    onReceiptTypeChange,
    printStickers = false,
    onPrintStickersChange,
  } = props;
  const router = useRouter();

  // (Dec 3, owner bug — "end wali shorcut sy bill pay hojta h phr
  // ye popup ku ajata h khud e") Seen-signal guards for the key
  // signals below (the rateFocusSignal pattern): a signal effect
  // must react only to a CHANGE, never to the value already
  // present at mount. Classic unmounts on the Cards view switch,
  // so without this an old Home press re-opened the Delete row
  // popup by itself on return to Classic (and an old Page Up
  // would delete a line). Each ref starts at the mount-time
  // signal; the consumer consumes a press by advancing its ref
  // before any popup guard runs.
  const prevCustomerFocusSignalRef = useRef(customerFocusSignal);
  const prevRetrieveSignalRef = useRef(retrieveSignal);
  const prevReturnSignalRef = useRef(returnSignal);
  const prevDeleteRowSignalRef = useRef(deleteRowSignal);
  const prevDeleteLastSignalRef = useRef(deleteLastSignal);
  const prevSlashSignalRef = useRef(slashSignal);
  const prevMinusSignalRef = useRef(minusSignal);
  const prevPlusFocusSignalRef = useRef(plusFocusSignal);
  const prevProductListSignalRef = useRef(productListSignal);

  // Entry quantity text (default 1, like the screenshot's
  // Quantity box). Kept as text so a half-typed value never
  // commits mid-keystroke. (Dec 2, owner order — Candela entry
  // flow) The Qty box holds the SELECTED item's quantity BEFORE
  // the add: select item → type qty → (Wholesale: type price) →
  // Enter adds. It no longer edits a just-added line (the
  // grid's own qty box does that).
  // (Dec 2, owner add-on — "quantity field k arrow ni arahy") The
  // Qty box is now a NUMBER input with always-visible native
  // spinner arrows. It is UNCONTROLLED (defaultValue) so the DOM
  // owns the typed text: a controlled number input sanitises a
  // leading "." to "" and React writes that back, wiping the dot
  // (".25" became 25 — T1 drive A3); uncontrolled keeps decimal
  // typing for loose items intact. entryQtyText still mirrors
  // every keystroke (onChange) for the price readout; resets go
  // through resetEntryQty (state + DOM value together).
  const [entryQtyText, setEntryQtyText] = useState("1");
  // Entry price text (Dec 2, owner order): the ONE price field
  // ("Price ki EK hi field ho" — the T1 Amt Rs sell-by-amount
  // box is gone). null = untouched (the selected item's normal
  // rate applies); while the cashier types (Wholesale only),
  // the raw text stands. In Retail the field is a read-only
  // readout — the default price applies automatically
  // ("Retail par price nahi likhni parti").
  const [entryPriceText, setEntryPriceText] = useState<string | null>(null);
  // Typed-code error: no exact match — shown as text, never as a
  // product list (owner rule: the grid fills only from scan/entry).
  const [entryError, setEntryError] = useState<string | null>(null);

  // Entry row (Dec 2, owner order — Candela flow; supersedes the
  // Nov 27/28/29 entry orders): ONE entry field (barcode scan /
  // typed code / name search all in the same box — "Item barcode
  // aur search-name wali field EK hi kar do") | Qty | Price.
  // Enter on a resolved item SELECTS it (the readout after Price
  // names it) and moves focus to Qty; Enter in Qty moves to
  // Price in Wholesale (the cashier types the price manually —
  // "Price field sirf tab ON hoti hai jab WHOLESALE select ho")
  // or ADDS at once in Retail; Enter in Price adds. Focus
  // returns to the entry field after the add (scanner-ready);
  // typing a new item clears the selection. The typed code
  // still reaches addByCode unchanged at add time — pack-unit
  // and scale barcodes only resolve inside addByCode. A scale
  // barcode (no product row to select) still adds directly
  // with its parsed weight.
  const [entryPick, setEntryPick] = useState<{
    code: string;
    product: ProductRow;
    unit: UnitRow | null;
  } | null>(null);
  // Product List popup open state (Dec 1, T3).
  const [productListOpen, setProductListOpen] = useState(false);
  // (Dec 2, owner: "product add kr raha hu product list m ni
  // aaraha") The popup renders the catalog loaded when the counter
  // opened — a product added while this counter sat open (another
  // tab) never appeared until a sale or reload. Refresh the
  // catalog every time the popup opens; the reload never touches
  // the bill, so the open bill is safe.
  useEffect(() => {
    if (productListOpen) onRefreshProducts();
  }, [productListOpen, onRefreshProducts]);
  const qtyRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  // (Dec 2 ~22:11, owner Candela flow — "enter press krny item
  // ajata h phr quantity pr jata phr plus sy increase krty")
  // After an add commits, focus lands on the quantity (Plus
  // grows it, typing sets it, Enter returns to the entry
  // field). addPick stamps this ref; the effect below fires
  // when the new lines render. Timestamped so a cancelled
  // floating-price popup cannot steal focus on a much later
  // lines change.
  // (Dec 3 ~01:24, owner correction — "cursor item ki quantity
  // pr jana chahye jo quantity search bar k agy lgai h waha sy
  // update kryn quantity phr enter krny sy search bar m cursor
  // ajay or plus sy inreament search bar k agy jo quantity waa
  // sy ho phr enter kryn or update ho jay quantity") The
  // landing is the ENTRY QTY field (right after the search
  // bar), NOT the grid QTY cell (supersedes the Dec 2 grid
  // landing): the field shows the added line's qty, Plus
  // grows the line live, typing + Enter commits the typed
  // qty and returns the cursor to the search bar.
  // justAddedLineKeyRef marks that "editing the added line"
  // mode; it clears on Enter/blur/pick/clear, after which the
  // field is the pending qty for the next pick again (the
  // Dec 2 pre-add role, reset to 1).
  // (Dec 3 ~18:22, owner correction — supersedes BOTH landings
  // above AND the Plus-increment rule) After an add the cursor
  // returns to the SEARCH BAR, never the entry QTY, and the
  // entry QTY resets to 1. Plus is a focus toggle only
  // (search <-> entry QTY) and never increments.
  // (Dec 3 ~20:58, owner correction — supersedes the just-added
  // commit semantics shipped with the 18:22 correction) The
  // entry QTY is a PRE-ADD pending quantity ONLY: the cashier
  // types the quantity FIRST (manually), then searches/scans
  // and presses Enter — the item lands below at exactly that
  // pre-typed quantity. Typing in the entry QTY after an add
  // must NEVER change the added line (the old "just-added
  // edit" commit is gone); it only sets the pending quantity
  // for the NEXT item. An added line's qty changes in the
  // GRID QTY cell only. The stamp below only returns focus
  // to the search bar once the added line renders.
  const pendingPostAddRef = useRef(0);
  // (Dec 2, qty-arrows add-on) The Qty box is an uncontrolled
  // number input (see entryQtyText above) — a reset must write
  // BOTH the mirrored state and the DOM value, or the box keeps
  // showing the old quantity.
  const resetEntryQty = () => {
    setEntryQtyText("1");
    if (qtyRef.current) qtyRef.current.value = "1";
  };
  // Slash / minus focus cycles (Nov 30): the rail fields the two
  // cycles move between.
  const discPercentRef = useRef<HTMLInputElement>(null);
  const discRupeesRef = useRef<HTMLInputElement>(null);
  const cashPaidRef = useRef<HTMLInputElement>(null);
  // (Dec 6, owner: Enter in a form field moves to the next field,
  // Candela-style) The rail's Enter chain: Receipt Disc % ->
  // Receipt Disc Rs -> Adjustment -> Cash Paid (or the first
  // split field while the split section is open). Enter on Cash
  // Paid stays put — End / the Pay button completes, as before.
  const adjustmentRef = useRef<HTMLInputElement>(null);
  // (Dec 6) Void popup: Enter in Reason lands on the PIN field.
  const voidPasswordRef = useRef<HTMLInputElement>(null);
  const focusRailField = (el: HTMLInputElement | null) => {
    el?.focus();
    el?.select();
  };
  const railEnterNext =
    (next: () => HTMLInputElement | null) =>
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      focusRailField(next());
    };

  // The selected item's would-be rate at the typed qty (the
  // counter's own priceFor — customer / branch / tier aware, the
  // same figure the add will use). A floating-price product has
  // no catalog rate: blank (its price comes from the typed
  // Wholesale price or the User Price popup at add).
  const pickQty = (() => {
    const n = Number(entryQtyText);
    return Number.isFinite(n) && n > 0 ? n : 1;
  })();
  const pickRatePaisa =
    entryPick && entryPick.product.floating_price !== true
      ? priceFor(entryPick.product, entryPick.unit, pickQty).unitPricePaisa
      : null;
  // The Price field is ON only in Wholesale (owner order) — and
  // even there the standing gates apply, exactly as the grid's
  // Rate cell: a product with Allow price change OFF, or a
  // cashier without the price-edit right, keeps it read-only.
  // A floating-price product is the one exception (its entered
  // price is required — T1).
  // (Dec 3 ~01:27, owner Wholesale sequence — "f7 jb press
  // kryn wholesale py convert ho k price field m cursor chla
  // jay price add kr k enter press kryn phr quantity add kryn
  // enter kryn phr item search bar m cursor jay item add kryn
  // enter dbain phr phr wo item add ho jay") In Wholesale the
  // price is typed BEFORE the item is searched, so the field
  // is editable with NO pick too (role gate only — the typed
  // value is a pending price for the next add; addLine still
  // ignores it for a locked product at the funnel). With a
  // pick, the product gate applies exactly as before.
  const priceEditable =
    rateMode === "wholesale" &&
    (entryPick === null
      ? canEditPrice
      : entryPick.product.floating_price === true ||
        (entryPick.product.allow_price_change !== false && canEditPrice));

  // The bill emptied (sale completed / Clear Bill) — a pending
  // selection must not leak into the next bill.
  // (Dec 3 ~20:58) A typed PENDING quantity must not leak
  // either: the fresh bill starts at qty 1 (the fresh-bill
  // reset rule), so the reset runs whenever the bill empties,
  // pick or not.
  const prevLinesLenRef = useRef(lines.length);
  useEffect(() => {
    const prev = prevLinesLenRef.current;
    prevLinesLenRef.current = lines.length;
    if (prev > 0 && lines.length === 0) {
      if (entryPick) setEntryPick(null);
      resetEntryQty();
      setEntryPriceText(null);
    }
  }, [lines, entryPick]);

  // (Dec 8 ~19:45, owner Wholesale F7 flow) Switching to
  // Wholesale no longer parks the cursor in the Price field
  // (the Dec 2/3 price-first sequence is superseded): the F7 /
  // toggle signal effect below lands it in the item SEARCH BAR
  // — search -> Enter -> Qty -> Enter -> Price -> Enter adds.
  // A wholesale customer attaching never moves focus at all.

  // (Dec 8 ~19:45, owner: "f7 sy whole sale pr jb jain to
  // cursor phly item search bar m jay phr enter kryn to
  // quantity phr enter kryn to price .is trha krna hai phr
  // enter sy item list m add ho jay ga") A USER rate switch
  // (F7 / the header toggle — CounterApp bumps
  // rateFocusSignal) ALWAYS lands the cursor in the item
  // SEARCH BAR (entry field), Wholesale and Retail alike —
  // item selected or not, from entry / QTY / Price / grid
  // focus. Wholesale then runs search -> Enter -> Qty ->
  // Enter -> Price -> Enter adds; Retail is unchanged
  // (search + Enter adds at once).
  const prevRateFocusSignalRef = useRef(rateFocusSignal);
  useEffect(() => {
    if (rateFocusSignal === prevRateFocusSignalRef.current) return;
    prevRateFocusSignalRef.current = rateFocusSignal;
    entryRef.current?.focus();
    if (rateMode === "wholesale") entryRef.current?.select();
  }, [rateFocusSignal, rateMode]);

  // (Dec 3 ~01:27) A pending wholesale price never leaks into
  // Retail: the Retail Price field is a read-only readout of
  // the product's own price, so any rate switch back to
  // Retail (F7 / toggle / customer attach / fresh bill)
  // drops the typed pending price.
  useEffect(() => {
    if (rateMode === "retail") setEntryPriceText(null);
  }, [rateMode]);

  // Add customer (Nov 2026, Classic parity; shared popup since
  // 185, Candela completion T2): AddCustomerPopup owns the form —
  // name + phone required, the rest optional, plus the Candela
  // credit profile (type / group / card / Allow Credit + limit +
  // opening balance, owner/supervisor only). The modal is an
  // overlay: the URL stays on the counter and the bill is
  // untouched. On success the new customer is selected on the bill
  // at once; a 409 (phone already exists) attaches THAT customer
  // instead of creating a duplicate.
  const [customerFormOpen, setCustomerFormOpen] = useState(false);
  const [customerFormInitialName, setCustomerFormInitialName] = useState("");
  // Candela-style customer list (Nov 30, owner order + ~18:49
  // correction): F4 lands in the customer name FIELD first;
  // typing there opens the list under the field (name / phone /
  // credit limit / outstanding) with arrow-key + Enter select;
  // 2nd F4 opens Add customer. This index is the highlighted
  // row in that list.
  const [customerHighlight, setCustomerHighlight] = useState(0);
  const openCustomerForm = (nameOverride?: string) => {
    if (!canAddCustomer) return;
    setCustomerFormInitialName((nameOverride ?? customerQuery).trim());
    setCustomerFormOpen(true);
  };
  // F4 customer cycle refs (Nov 30, owner orders): the search
  // field (no customer attached) and the Change button (customer
  // attached, field replaced by the chip).
  const customerSearchRef = useRef<HTMLInputElement | null>(null);
  const customerChangeRef = useRef<HTMLButtonElement | null>(null);
  const closeCustomerForm = () => {
    setCustomerFormOpen(false);
    // (Nov 30, F4 cycle) Focus returns to the customer search
    // field — where the F4 cycle started.
    customerSearchRef.current?.focus();
  };
  const handleCustomerCreated = (customer: CustomerRow, note: string | null) => {
    onSelectCustomer(customer);
    onCustomerQueryChange("");
    setCustomerFormOpen(false);
    if (note) onNotice?.(note);
    // (Nov 30, F4 cycle) The new customer is attached — focus
    // lands on the customer area's Change control once the
    // chip has rendered.
    requestAnimationFrame(() => customerChangeRef.current?.focus());
  };
  // F4 customer cycle (Nov 30; corrected ~18:49 — field first):
  // 1st F4 lands in the customer name field (or the Change
  // button when a customer is attached); typing opens the
  // Candela-style list under the field; 2nd F4 — focus already
  // in the field, or already on Change — opens Add customer
  // (Dec 10, 2026 full-sweep fix: with a customer attached Add
  // was unreachable by F4 until the customer was cleared).
  // Ignored while another popup/panel owns the screen.
  useEffect(() => {
    if (customerFocusSignal === prevCustomerFocusSignalRef.current) return;
    prevCustomerFocusSignalRef.current = customerFocusSignal;
    if (billSearchOpen || customerFormOpen || recentBillsOpen) return;
    if (openPanel !== null) return;
    const input = customerSearchRef.current;
    if (input) {
      if (document.activeElement === input) {
        openCustomerForm();
      } else {
        input.focus();
        input.select();
      }
    } else if (document.activeElement === customerChangeRef.current) {
      openCustomerForm();
    } else {
      customerChangeRef.current?.focus();
    }
    // openCustomerForm reads the current customerQuery prop; the
    // cycle must run ONLY on an F4 press, never on typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerFocusSignal]);
  // The typed code's lookup — EXACT code first (product barcode,
  // pack-unit barcode, or SKU as the Item ID; the same rule the
  // counter's addByCode uses, so the preview and the add can never
  // disagree). (Jan 2, 2027) A letter-prefixed scan resolves on
  // its digits tail too — the match carries the code that
  // actually resolved, so the pick adds by THAT code (a pack-unit
  // digits hit adds the pack). Failing that, a NAME lookup
  // (≥2 chars) offers matches in a dropdown under the entry
  // row — the grid itself still starts empty and no catalog
  // pane ever appears.
  const entryMatchInfo = useMemo(
    () => findExactEntryMatch(products, search),
    [search, products],
  );
  const entryMatch = entryMatchInfo?.product ?? null;
  const nameMatches = useMemo(
    () => (entryMatch ? [] : findNameEntryProducts(products, search)),
    [entryMatch, search, products],
  );
  const [highlight, setHighlight] = useState(0);
  useEffect(() => {
    setHighlight(0);
  }, [search]);
  // Candela entry flow (Dec 2, owner order — supersedes the
  // Nov 28 "Enter adds at once" flow): Enter on a resolved item
  // SELECTS it and moves to Qty; the add happens on the Qty
  // Enter (Retail) or the Price Enter (Wholesale). The typed
  // code reaches addByCode UNCHANGED at add time (pack-unit and
  // scale barcodes only resolve inside addByCode; entryCodeFor
  // for a name pick).
  // (Dec 2 ~22:42 refinement, owner on live: one Enter must put
  // the item IN THE LIST) In Retail the entry Enter now ADDS
  // the resolved item directly (commitPick in resolveEntryText)
  // and lands on its grid QTY; pickEntry remains the Wholesale
  // select path and the dropdown-click path.
  const pickEntry = (
    product: ProductRow,
    unit: UnitRow | null,
    code: string,
    qty?: number,
  ) => {
    // (Dec 8 ~19:45) A scale barcode carries its weight: the
    // pending QTY starts at that weight (still editable in the
    // Qty step before the price Enter adds).
    if (qty !== undefined && qty > 0) {
      setEntryQtyText(String(qty));
      if (qtyRef.current) qtyRef.current.value = String(qty);
    }
    setEntryPick({ code, product, unit });
    // Owner Dec 16: har item select apni price aye — pichle item
    // ki typed price naye item par nahi chipkegi.
    setEntryPriceText(null);
    // (Dec 2, owner report — "enter krty e search b khali ni
    // hota likha e rhta") The search text clears the moment an
    // item is SELECTED, not only when it is added: the pending
    // pick lives in entryPick (the readout shows it), so the
    // field is empty and ready for the next scan/search while
    // Qty/Price are being set. Typing again still drops the
    // pick (onChange); Enter in the entry field still commits
    // it (addPick reads entryPick.code, never the field text).
    onSearchChange("");
    // (Dec 3 ~01:27) A typed wholesale price is PENDING for
    // the next add (set before the search) — a pick never
    // clears it.
    // (Dec 3 ~20:58, owner correction) The entry QTY is
    // PENDING the same way: a quantity typed BEFORE the pick
    // is the quantity this item is added at ("quantity ham ny
    // phly jo likhi manual wohi item m ajay gi nechy") — a
    // pick never resets it. The field focuses with the value
    // selected, so the cashier can still retype it before
    // the add Enter.
    setEntryError(null);
    qtyRef.current?.focus();
    qtyRef.current?.select();
  };

  // Add the selected item (the flow's commit): the typed qty,
  // and — Wholesale only — the typed price as the line's rate
  // override (the same override the grid's Rate cell sets;
  // addLine's Allow-price-change gate still applies).
  // (Dec 2, owner order — one-price wholesale: "product ki price
  // ab ak e hogi wholesale pr jany pr price m ab ham khud likhyn
  // gy price") There is no auto wholesale rate anymore: in
  // Wholesale with an editable price the cashier MUST type the
  // price — an empty/invalid price adds nothing (stay in the
  // field with a hint). The typed price is this bill's line rate
  // only; it never writes back to the product. A locked price
  // (flag OFF / no right) adds at the product's one price.
  // A floating-price item with no typed price parks in the User
  // Price popup inside addLine (T1) — in Retail it always pops;
  // in Wholesale a typed price satisfies it (unchanged).
  // (Dec 2 ~22:42, owner: "enter krny sy abe b item list m wo
  // item ni aya quantity pr to chla gya thk h but item list wo
  // item to ana chahye") The commit takes the pick as a
  // parameter so the entry Enter can add a JUST-RESOLVED item
  // in the same keystroke (Retail single-Enter add, below) —
  // entryPick state would not have updated yet. addPick is
  // the pending-pick form (Qty/Price/outside-row Enters).
  const commitPick = (pick: {
    code: string;
    product: ProductRow;
    unit: UnitRow | null;
  }) => {
    let pricePaisa: number | null = null;
    if (
      rateMode === "wholesale" &&
      priceEditable &&
      pick.product.floating_price !== true
    ) {
      const parsed =
        entryPriceText !== null ? rupeesToPaisa(entryPriceText.trim()) : null;
      if (parsed === null || parsed <= 0) {
        setEntryError("Type the wholesale price, then press Enter.");
        priceRef.current?.focus();
        return;
      }
      pricePaisa = parsed;
    } else if (rateMode === "wholesale" && entryPriceText !== null) {
      const parsed = rupeesToPaisa(entryPriceText.trim());
      if (parsed !== null && parsed > 0) {
        pricePaisa = parsed;
      }
    }
    // (speed-46810) A miss tries the remote lookup before the
    // no-match error. Success steps stay inline (entry pins
    // require submit-before-reset and the post-add stamp
    // within commitPick's first 2400 chars); the remote path
    // reuses them via postAdd below.
    if (onEntrySubmit(pick.code, pickQty, pricePaisa)) {
      setEntryPick(null);
      onSearchChange("");
      resetEntryQty();
      // (Dec 8 ~19:45, owner Wholesale F7 flow) The typed
      // wholesale price belongs to THIS item only — it clears
      // on the add, so the next item's Price step starts empty
      // ("Type price") and its search Enter can never add at a
      // stale price. In Retail the field is a read-only
      // readout, so there is never a typed price to keep.
      setEntryPriceText(null);
      setEntryError(null);
      // (Dec 3 ~18:22, owner correction — supersedes the Dec 2 /
      // Dec 3 ~01:24 quantity landings) The cursor returns to
      // the SEARCH BAR after the add (the effect below, once the
      // added line renders) — never the entry QTY. The entry QTY
      // was reset to 1 above: it is the NEXT item's pending
      // quantity now (Dec 3 ~20:58 — typing there never touches
      // this added line; the grid QTY cell edits added lines).
      pendingPostAddRef.current = Date.now();
    } else if (onEntrySubmitRemote) {
      void onEntrySubmitRemote(pick.code, pickQty, pricePaisa).then((ok) => {
        if (ok) postAdd();
        else
          setEntryError(
            `Could not add "${pick.product.name}" — try again or scan the barcode.`,
          );
      });
    } else {
      setEntryError(
        `Could not add "${pick.product.name}" — try again or scan the barcode.`,
      );
    }
    // Remote-path success: the same steps as the inline sync
    // branch above.
    function postAdd() {
      setEntryPick(null);
      onSearchChange("");
      resetEntryQty();
      setEntryPriceText(null);
      setEntryError(null);
      pendingPostAddRef.current = Date.now();
    }
  };

  const addPick = () => {
    if (entryPick) commitPick(entryPick);
  };

  // Post-add (Dec 3 ~18:22, owner correction): when the
  // added/merged line renders (the tally rule always puts it
  // last), select it and put the cursor back on the SEARCH
  // BAR (entryRef) — the entry QTY stays reset at 1
  // (commitPick), ready as the next item's pending quantity
  // (Dec 3 ~20:58). The grid QTY cell keeps its own
  // click-to-edit behaviour. Timestamp-guarded like the old
  // landing: a cancelled floating-price popup cannot steal
  // focus on a much later lines change.
  useEffect(() => {
    if (!pendingPostAddRef.current) return;
    const fresh = Date.now() - pendingPostAddRef.current < 3000;
    pendingPostAddRef.current = 0;
    if (!fresh) return;
    const lastLine = lines[lines.length - 1];
    if (!lastLine) {
      entryRef.current?.focus();
      return;
    }
    onSelectLine(lastLine.key);
    entryRef.current?.focus();
  }, [lines, onSelectLine, entryRef]);

  // Product List popup pick (Dec 1, T3): the popup is a
  // lookup-and-add tool (Keep open multi-add) — a pick adds at
  // once at qty 1 / normal price, exactly as before; the entry
  // row's select-then-add flow is the typed/scanned path.
  // (speed-46810) The picked product is on screen, so its code
  // is in the counter's cache and the sync submit lands; a miss
  // tries the remote lookup (and reports the add when it lands).
  const addFromList = (product: ProductRow): boolean => {
    // (Dec 8 ~19:45, owner Wholesale F7 flow) A Wholesale list
    // pick joins the same sequence as a search pick: SELECT
    // only, cursor to Qty, then Price, then Enter adds — the
    // popup closes so the Qty step is reachable. Retail keeps
    // the keep-open multi-add exactly as before.
    if (rateMode === "wholesale") {
      setProductListOpen(false);
      pickEntry(product, null, entryCodeFor(product));
      return true;
    }
    if (onEntrySubmit(entryCodeFor(product), 1, null)) {
      onSearchChange("");
      setEntryError(null);
      return true;
    }
    if (onEntrySubmitRemote) {
      void onEntrySubmitRemote(entryCodeFor(product), 1, null).then((ok) => {
        if (ok) {
          onSearchChange("");
          setEntryError(null);
        }
      });
      return true;
    }
    return false;
  };

  const clearEntry = () => {
    setEntryPick(null);
    onSearchChange("");
    resetEntryQty();
    setEntryPriceText(null);
    setEntryError(null);
    entryRef.current?.focus();
  };

  // The one entry field's Enter: exact typed code → highlighted
  // name match → scale layout. A scale barcode never resolves
  // to a product row, so addByCode adds it directly with its
  // parsed weight; anything else is a miss.
  // (Dec 2 ~22:42, owner: "enter krny sy abe b item list m wo
  // item ni aya quantity pr to chla gya thk h but item list wo
  // item to ana chahye") In RETAIL the resolved item is ADDED
  // by this same Enter (Candela: "enter press krny item ajata
  // h phr quantity pr jata") — one Enter = the item in the
  // list at the current QTY (default 1); the cursor then
  // returns to the search bar (Dec 3 ~18:22 — supersedes the
  // quantity landings; Plus toggles to the entry QTY when a
  // quantity edit is wanted). Arrow keys still move the
  // dropdown highlight, so Enter adds the HIGHLIGHTED match.
  // (Dec 8 ~19:45, owner Wholesale F7 flow — supersedes the
  // Dec 3 price-first sequence) In WHOLESALE this Enter only
  // SELECTS the resolved item and moves to Qty (Qty Enter →
  // Price, Price Enter adds) — never adds straight from the
  // search bar, whatever price text is standing. Retail adds
  // in this same Enter, unchanged.
  const resolveEntryText = () => {
    const code = search.trim();
    if (!code) return;
    setEntryError(null);
    // Exact typed code first — keep the code that RESOLVED for
    // the add, not the product's barcode: only then do pack-unit
    // barcodes add the pack (at the pack price) and scale
    // barcodes parse their weight. Re-coding to the product
    // barcode broke both. (Jan 2, 2027) For a letter-prefixed
    // scan the resolved code is the digits tail — the same code
    // addByCode resolves the typed scan to, so the preview and
    // the add still cannot disagree.
    if (entryMatch && entryMatchInfo) {
      const pick = {
        code: entryMatchInfo.code,
        product: entryMatch,
        unit:
          entryMatch.units.find((u) => u.barcode === entryMatchInfo.code) ??
          null,
      };
      if (rateMode === "wholesale") {
        pickEntry(pick.product, pick.unit, pick.code);
      } else {
        commitPick(pick);
      }
      return;
    }
    // Else the highlighted (or unique) name match, by its own
    // barcode/SKU — a name pick carries no unit context, so the
    // base unit is correct here.
    const target = nameMatches[highlight] ?? null;
    if (target) {
      if (rateMode === "wholesale") {
        pickEntry(target, null, entryCodeFor(target));
      } else {
        commitPick({ code: entryCodeFor(target), product: target, unit: null });
      }
      return;
    }
    // (Dec 8 ~19:45) Wholesale + a code the counter has never
    // fetched (the common scan at 46,817 products): resolve it
    // server-side WITHOUT adding, then SELECT it into the
    // Qty → Price sequence. A scale barcode's parsed weight
    // becomes the pending QTY. No match = the same no-match
    // error Retail shows.
    if (rateMode === "wholesale" && onEntryLookupRemote) {
      void onEntryLookupRemote(code).then((hit) => {
        if (hit) {
          pickEntry(hit.product, hit.unit, code, hit.qty);
        } else if (isExactCodeLookup(code) && onProductNotFound) {
          // (Owner Jan 1 2027) An unregistered CODE gets the
          // Product-not-found popup, not the inline line.
          onProductNotFound(code);
        } else {
          setEntryError(
            `No items match "${code}" — check the spelling or try a code.`,
          );
        }
      });
      return;
    }
    // Nothing matched by code or name — but a scale barcode
    // never resolves to a product row, so let addByCode try it
    // (it parses the weight layout); anything else is a miss.
    // (speed-46810) A code never fetched resolves server-side:
    // the entry clears (or the no-match error shows) when the
    // lookup lands, not before.
    const entryAdded = (ok: boolean) => {
      if (ok) {
        onSearchChange("");
        // (Dec 25, owner video — Counter 1 Invoice #11) The
        // pre-typed pending QTY is consumed by this add exactly
        // as commitPick consumes it: the box resets to 1, the
        // NEXT item's pending quantity.
        resetEntryQty();
        // (Dec 3 ~18:22) Scale add: cursor on the search bar,
        // ready for the next scan — never the entry QTY.
        entryRef.current?.focus();
        return;
      }
      if (isExactCodeLookup(code) && onProductNotFound) {
        // (Owner Jan 1 2027) An unregistered CODE gets the
        // Product-not-found popup, not the inline line.
        onProductNotFound(code);
        return;
      }
      setEntryError(
        `No items match "${code}" — check the spelling or try a code.`,
      );
    };
    // (Dec 25, owner video — Counter 1 Invoice #11: QTY 2 pehle
    // likh kar scan kiya, line QTY 1 bani) This fallback is the
    // COMMON first-scan path — a product the counter has not
    // fetched yet has no entryMatch, so the scan lands here.
    // It must carry the SAME pre-typed pending QTY (pickQty)
    // the resolved paths add at; hardcoding 1 silently dropped
    // the cashier's typed quantity on every first scan. A scale
    // barcode is unaffected: addByCode/addByCodeRemote ignore
    // the passed qty and use the parsed weight.
    if (onEntrySubmit(code, pickQty, null)) {
      entryAdded(true);
    } else if (onEntrySubmitRemote) {
      void onEntrySubmitRemote(code, pickQty, null).then(entryAdded);
    } else {
      entryAdded(false);
    }
  };

  // The form's fallback submit (implicit submission never fires
  // for this multi-input form — the Nov 2026 root cause — so
  // this only runs if a browser does submit): with a selection
  // pending, add it; otherwise resolve the entry text.
  const submitEntryForm = () => {
    if (entryPick) {
      addPick();
      return;
    }
    resolveEntryText();
  };

  const onEntryKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      // ROOT CAUSE (Nov 2026): the entry <form> has several
      // text-ish inputs and no submit button, so Chrome never
      // fires implicit submission on Enter — the form's onSubmit
      // (and addByCode) never ran. Enter is handled explicitly
      // here instead; the form onSubmit stays only as a fallback.
      // Dec 2 (Candela flow): Enter SELECTS the resolved item
      // and moves to Qty; the add commits from Qty (Retail) or
      // Price (Wholesale). (Dec 2 ~22:42 refinement: in Retail
      // the resolve now ADDS the item in this same Enter —
      // see resolveEntryText.)
      // Dec 2 (owner report, live): with an item ALREADY
      // selected, Enter here must ADD it — re-selecting was a
      // silent no-op ("enter dbaya h ni hua nechy list m
      // show": pressed Enter, nothing changed, grid stayed
      // empty). Enter now commits the pending selection
      // exactly like Qty Enter (Wholesale → Price first), so
      // Enter→Enter always adds whichever of the two fields
      // holds focus. Typing a new item still clears the pick
      // (onChange), so a fresh code resolves as before.
      e.preventDefault();
      if (entryPick) {
        // (Dec 8 ~19:45, owner Wholesale F7 flow) With an item
        // already selected, Enter in the search bar moves to
        // the next step — QTY (then Price, then Enter adds).
        // Retail keeps the Dec 2 behaviour: Enter adds the
        // pending selection at once.
        if (rateMode === "wholesale") {
          qtyRef.current?.focus();
          qtyRef.current?.select();
        } else {
          addPick();
        }
        return;
      }
      resolveEntryText();
    } else if (e.key === "ArrowDown" && nameMatches.length > 0) {
      e.preventDefault();
      setHighlight((h) => Math.min(nameMatches.length - 1, h + 1));
    } else if (e.key === "ArrowUp" && nameMatches.length > 0) {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (search.trim() || entryPick) clearEntry();
    }
  };
  const onQtyKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      // (Dec 3 ~20:58, owner correction) With NO pick the
      // typed quantity is PENDING for the next add: Enter
      // keeps it standing in the field and returns the cursor
      // to the search bar — it never touches an added line
      // (the old just-added commit is gone; the grid QTY cell
      // edits added lines).
      if (!entryPick) {
        entryRef.current?.focus();
        return;
      }
      // Wholesale: the Price field is ON — type the price, then
      // Enter adds. Retail (or a locked price): Enter adds at
      // the default price.
      if (priceEditable) {
        priceRef.current?.focus();
        priceRef.current?.select();
      } else {
        addPick();
      }
    }
    // (Dec 3 ~18:22, owner correction) "+" / "=" are NOT
    // handled here: Plus never increments the pending
    // quantity — the global handler toggles focus back to
    // the search bar (the typed pending qty stays standing
    // in the field). Quantity is typed manually.
    else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };
  const onPriceKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      // The flow's commit: add the selected item (Wholesale:
      // at the typed price; Retail: at the default price).
      // (Dec 8 ~19:45, owner Wholesale F7 flow) With NO pick
      // there is nothing to price yet — Enter returns the
      // cursor to the item SEARCH BAR, where the sequence
      // starts (search → Enter → Qty → Enter → Price).
      e.preventDefault();
      if (entryPick) addPick();
      else {
        entryRef.current?.focus();
        entryRef.current?.select();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      clearEntry();
    }
  };

  // Bill selection — click a row, or Up/Down (keys or bar buttons).
  const moveSelection = (dir: 1 | -1) => {
    if (lines.length === 0) return;
    const idx = lines.findIndex((l) => l.key === selectedLineKey);
    const next =
      idx === -1
        ? dir === 1
          ? 0
          : lines.length - 1
        : Math.min(lines.length - 1, Math.max(0, idx + dir));
    onSelectLine(lines[next].key);
  };
  // (Dec 6, owner report: "but hmary to ni ho rahy") Arrow-key
  // selection used to live ONLY here, on the grid container —
  // and it bailed out whenever focus was in an INPUT, which is
  // where the cashier's focus always rests (search bar, entry
  // QTY/PRICE, grid cells), so the arrows never moved anything.
  // ArrowUp/ArrowDown now resolve in the shared key map
  // (resolveClassicKey -> select-prev/next-line, consumed in
  // CounterApp for BOTH views); moveSelection above stays for
  // the bottom-bar Up/Down buttons, which keep working as-is.

  // Selected line's live stock / pack info for the right rail.
  const selectedLine =
    lines.find((l) => l.key === selectedLineKey) ??
    lines[lines.length - 1] ??
    null;
  const selectedProduct = selectedLine
    ? (productById.get(selectedLine.productId) ?? null)
    : null;
  // (Dec 6, owner report) Items Disc = the SELECTED line's total
  // discount — manual Dis% + scheme/Default Discount combined,
  // the same figure as the grid DISC column for that line. It
  // previously read the bill-wide manual-only total
  // (lineDiscountPaisa), so a Default-Discount line (TAPAL JAR
  // 200G, Rs 10 off) showed Rs 0 here while the grid DISC and
  // TOTAL were right.
  const selectedLineIndex = selectedLine
    ? lines.findIndex((l) => l.key === selectedLine.key)
    : -1;
  const selectedLineDiscPaisa =
    selectedLineIndex >= 0
      ? // (owner Dec 6 ~17:18) A selected RETURN line's manual
        // Dis% rides lineMoney negative — its magnitude plus the
        // Default-Discount saving is the DISC figure, the grid
        // column's own rule (abs is identity on a sale line).
        Math.abs(lineMoney[selectedLineIndex]?.discountPaisa ?? 0) +
        (lineSchemeDiscountsPaisa[selectedLineIndex] ?? 0)
      : 0;
  const piecesPerCarton = selectedProduct
    ? Math.max(1, ...selectedProduct.units.map((u) => u.factor_to_base))
    : 1;
  const cartonUnit = selectedProduct
    ? (selectedProduct.units.find((u) => u.factor_to_base === piecesPerCarton) ??
      null)
    : null;
  // (Dec 2 ~22:29, owner) F6 cost figure — the selected line's
  // unit cost (product cost × unit factor, the same source the
  // old per-line "Cost Rs X" used), now shown below Balance in
  // the rail instead of under every item name. Null for a
  // cashier (cost_paisa is null in their catalog).
  // (Dec 7, owner: F6 cost in Wholesale) The figure is the
  // FOCUS item's unit cost. A Wholesale Enter (or a dropdown
  // click) only SELECTS the item into the entry row until its
  // price is typed, so with an empty bill there is no line and
  // F6 showed nothing. The pending entry pick is the focus item
  // then — its cost, same source × the picked unit's factor.
  // A pick never outlives its add (commitPick clears it), so
  // Retail behaviour after an add is unchanged.
  const entryPickUnitCostPaisa =
    entryPick?.product.cost_paisa != null
      ? Math.round(
          entryPick.product.cost_paisa *
            (entryPick.unit?.factor_to_base ?? 1),
        )
      : null;
  const selectedUnitCostPaisa =
    entryPickUnitCostPaisa ??
    (selectedProduct?.cost_paisa != null && selectedLine
      ? Math.round(
          selectedProduct.cost_paisa *
            (selectedProduct.units.find((u) => u.id === selectedLine.unitId)
              ?.factor_to_base ?? 1),
        )
      : null);
  // F8 profit = SELECTED item profit (owner Dec 16: pehle bill-wide
  // figure tha, item select badalne par same rehta tha — stale price
  // lagta tha). Entry pick: typed wholesale price / catalog rate
  // minus its cost, qty ke saath. Added line: grid TOTAL (manual +
  // scheme discount ke baad) minus line cost. Har selection par
  // figure usi item ka hoga.
  const entryPickUnitPricePaisa =
    entryPriceText !== null && entryPriceText.trim() !== ""
      ? rupeesToPaisa(entryPriceText.trim())
      : pickRatePaisa;
  const selectedProfitPaisa =
    entryPick && entryPickUnitCostPaisa !== null && entryPickUnitPricePaisa !== null
      ? Math.round((entryPickUnitPricePaisa - entryPickUnitCostPaisa) * pickQty)
      : selectedProduct?.cost_paisa != null && selectedLine && selectedLineIndex >= 0
        ? selectedLineProfitPaisa({
            netTotalPaisa:
              (lineMoney[selectedLineIndex]?.totalPaisa ?? 0) -
              (selectedLine.qty > 0
                ? (lineSchemeDiscountsPaisa[selectedLineIndex] ?? 0)
                : -(lineSchemeDiscountsPaisa[selectedLineIndex] ?? 0)),
            qty: selectedLine.qty,
            factorToBase:
              selectedProduct.units.find((u) => u.id === selectedLine.unitId)
                ?.factor_to_base ?? 1,
            costPaisa: selectedProduct.cost_paisa,
          })
        : null;
  // (187, Candela completion T4) Warn mode: the selected
  // product's total bill quantity (base units) vs its on-hand —
  // the On Hand figure flags red when the bill needs more.
  const selectedRequiredQty = selectedProduct
    ? lines
        .filter((l) => l.productId === selectedProduct.id)
        .reduce((sum, l) => {
          const unit =
            selectedProduct.units.find((u) => u.id === l.unitId) ?? null;
          return sum + l.qty * (unit ? Number(unit.factor_to_base) : 1);
        }, 0)
    : 0;
  const selectedShort =
    negativeStockMode === "warn" &&
    selectedProduct !== null &&
    Math.round(selectedRequiredQty * 1000) >
      Math.round(selectedProduct.stock_qty * 1000);
  // (Dec 2, Candela/Safeshop counter audit) MultiSum Qty/Price:
  // the selected product's combined qty (base units) + combined
  // price across ALL its bill lines — the same item punched in
  // pieces AND cartons reads as one figure under On Hand, exactly
  // where Candela puts the two fields. Shown only when the item
  // is on 2+ lines (one line already reads in the grid — the
  // rail's zero/redundant-row rule). Pure display maths
  // (lib/retail-bill.ts); the bill is untouched.
  const multiSum = selectedProduct
    ? multiSumForProduct(
        lines,
        // (Dec 6 audit) Fully-net line totals — manual Dis% AND
        // scheme/Default Discount off, the same TOTAL the grid
        // shows, so MultiSum Price equals the sum of the item's
        // grid TOTALs (it previously summed pre-scheme totals).
        // (owner Dec 6 ~17:18) Sign-aware: a return line's
        // saving adds back to its negative total.
        lineMoney.map((m, i) =>
          lines[i].qty < 0
            ? m.totalPaisa + (lineSchemeDiscountsPaisa[i] ?? 0)
            : m.totalPaisa - (lineSchemeDiscountsPaisa[i] ?? 0),
        ),
        selectedProduct.id,
        (unitId) => {
          const unit =
            selectedProduct.units.find((u) => u.id === unitId) ?? null;
          return unit ? Number(unit.factor_to_base) : 1;
        },
      )
    : null;

  // Cash Paid / Balance — Change green, Due red, nothing entered "—".
  const receivedPaisa = rupeesToPaisa(receivedRupees);
  const balancePaisa = receivedPaisa === null ? null : receivedPaisa - total;

  const prevBalPaisa = selectedCustomer?.khata_balance_paisa ?? 0;
  // Candela rail rows (C1): Customer Discount is the attached
  // customer's own discount % portion (185, Candela completion
  // T2 — Candela's own rail row; per-line discounts stay visible
  // in the grid, scheme/loyalty savings keep their own math);
  // Net Gross is the bill after ALL discounts, before tax — so
  // Net Gross + Sales Tax = Net Total for exclusive GST, and Net
  // Gross = Net Total when GST is inclusive or off.
  const customerDiscPaisa = customerDiscountPaisa;
  const netGrossPaisa =
    subtotal -
    lineDiscountPaisa -
    discountPaisa -
    schemeDiscountPaisa -
    customerDiscountPaisa -
    couponDiscountPaisa -
    redeemPaisa;
  // (Dec 1, owner: "total wali value abhi bhi 3 jagah par hai")
  // Rail de-duplication, generalized: a totals line whose value
  // equals the NET TOTAL (the next total down the chain) hides —
  // Candela shows each figure once. Gross Total hides only on a
  // plain bill (gross == net total AND no discount): when a
  // discount exists it stays as the anchor the discount rows
  // read against. Net Gross Total earns its row only when it
  // differs from BOTH Gross Total above it and NET TOTAL below
  // it — an adjustment or exclusive tax between Net Gross and
  // the payable makes it differ, so it shows then. Presentation
  // only; the figures and the payable maths are untouched.
  const showGrossTotal = subtotal !== total || netGrossPaisa !== subtotal;
  const showNetGrossTotal =
    netGrossPaisa !== subtotal && netGrossPaisa !== total;

  // --- Function-bar panels (one open at a time) -------------------
  const [openPanel, setOpenPanel] = useState<PanelKind>(null);
  // (Bill Search, Nov 2026) The Searching-and-Printing screen — a
  // full overlay of its own (BillSearchScreen), not a function-bar
  // panel: it needs the whole width for the bill list + detail.
  const [billSearchOpen, setBillSearchOpen] = useState(false);
  // Recent Bills (owner Nov 29 ~05:34, KKR recent-orders
  // pattern): today's bills popup, F9 toggles it (F2/F4/F6/F7/F8
  // are taken; F9 is free on the retail counter). Ignored while
  // Bill Search or the add-customer form owns the screen.
  const [recentBillsOpen, setRecentBillsOpen] = useState(false);
  // The F9 listener itself sits below the delete-row state
  // (Dec 2, shortcut audit) so its popup guards can read every
  // popup flag without a TDZ trap.
  // Held-bill preview (owner report Nov 22): which held bill the
  // cashier is viewing before deciding Resume / Discard. Local to
  // the panel — cleared whenever the panel closes or switches.
  const [viewedHeldId, setViewedHeldId] = useState<string | null>(null);
  const togglePanel = (kind: Exclude<PanelKind, null>) =>
    setOpenPanel((p) => (p === kind ? null : kind));
  useEffect(() => {
    if (openPanel !== "held") setViewedHeldId(null);
    if (!openPanel) return;
    // DOM KeyboardEvent here (not React's synthetic one): this
    // listener hangs off window, not off a JSX element.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpenPanel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPanel]);
  // Alt+T Retrieve (Nov 30): toggle the held-bills panel through
  // the same open path as the Retrieve function-bar button.
  // Ignored while Bill Search / Recent Bills / the add-customer
  // form owns the screen, or while another function-bar panel is
  // open — Alt+T never stacks a second popup. When the held
  // panel is already open, Alt+T closes it (same as the button).
  useEffect(() => {
    if (retrieveSignal === prevRetrieveSignalRef.current) return;
    prevRetrieveSignalRef.current = retrieveSignal;
    if (!canHold && openPanel !== "held") return;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null && openPanel !== "held") return;
    togglePanel("held");
    // togglePanel only flips the panel state; the guards above
    // read the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retrieveSignal]);
  // Alt+R Return (Dec 1, Candela completion T6): opens the
  // Sales Return panel through the same open path as the Return
  // buttons — same guards as Alt+T (never stacks a popup).
  useEffect(() => {
    if (returnSignal === prevReturnSignalRef.current) return;
    prevReturnSignalRef.current = returnSignal;
    if (!canReturn) return;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null && openPanel !== "return") return;
    openReturnPanel();
    // openReturnPanel only flips the panel state + loads rows;
    // the guards above read the current popup states at press
    // time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnSignal]);
  // Home delete-row popup (Nov 30 ~20:30, owner order): type a
  // row serial number + Enter -> that line is deleted through
  // the grid's own onSetLineQty(key, 0) path. Invalid numbers
  // show a plain message and delete nothing; Esc / backdrop
  // close clean; focus returns to Barcode either way.
  const [deleteRowOpen, setDeleteRowOpen] = useState(false);
  const [deleteRowText, setDeleteRowText] = useState("");
  const [deleteRowError, setDeleteRowError] = useState<string | null>(null);
  // F9 Recent Bills listener (moved here Dec 2, shortcut audit,
  // so its guards can read every popup flag): same popup guards
  // as the signal consumers — F9 never toggles Recent Bills
  // behind Bill Search / the add-customer form / the delete-row
  // popup / the Product List / a function-bar panel.
  // (Dec 10, 2026 full-sweep fix) Alt/Ctrl/Meta+F9 is never
  // hijacked, and the shared dialog guard covers the popups the
  // state list missed: the checkout modal, Enter price, Day
  // Close / My Today, Till Money, the negative-stock popups.
  // Recent Bills alone on screen still toggles closed.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "F9") return;
      if (
        recentBillsF9Blocked({
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          openPopupLabels: openCounterPopupLabels(),
        }) ||
        billSearchOpen ||
        customerFormOpen ||
        deleteRowOpen ||
        productListOpen ||
        openPanel !== null
      ) {
        return;
      }
      e.preventDefault();
      setRecentBillsOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [billSearchOpen, customerFormOpen, deleteRowOpen, productListOpen, openPanel]);
  // (Dec 2, owner report — "product add krta hu list m product
  // ni araha") Enter commits a pending pick even when focus is
  // OUTSIDE the entry row (body after clicking the readout /
  // the grid area): those Enters reached no field handler, so
  // the item silently never landed. Field Enters keep their
  // own handlers (entry/Qty/Price above); buttons keep their
  // native click; the customer search keeps its attach-Enter
  // whenever it has a result to attach (with none, its Enter
  // is a no-op today, so the pick commits instead). Same
  // popup guards as the F9 listener — never behind a popup.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Enter" || e.defaultPrevented) return;
      if (!entryPick) return;
      if (
        billSearchOpen ||
        recentBillsOpen ||
        customerFormOpen ||
        deleteRowOpen ||
        productListOpen ||
        openPanel !== null
      ) {
        return;
      }
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName ?? "";
      const inCustomerSearch =
        t === customerSearchRef.current && customerResults.length === 0;
      const isField =
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        tag === "BUTTON" ||
        (t?.isContentEditable ?? false);
      if (isField && !inCustomerSearch) return;
      e.preventDefault();
      if (priceEditable) {
        priceRef.current?.focus();
        priceRef.current?.select();
      } else {
        addPick();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // addPick reads entryPick/rateMode/entryPriceText/pickQty —
    // the deps below keep this closure on the latest render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    entryPick,
    priceEditable,
    entryPriceText,
    entryQtyText,
    rateMode,
    billSearchOpen,
    recentBillsOpen,
    customerFormOpen,
    deleteRowOpen,
    productListOpen,
    openPanel,
    customerResults,
  ]);
  const closeDeleteRow = () => {
    setDeleteRowOpen(false);
    setDeleteRowText("");
    setDeleteRowError(null);
    entryRef.current?.focus();
  };
  const submitDeleteRow = () => {
    const n = Math.trunc(Number(deleteRowText));
    if (!Number.isFinite(n) || n < 1 || n > lines.length) {
      setDeleteRowError(
        lines.length === 0
          ? "The bill has no rows to delete."
          : `Enter a row number between 1 and ${lines.length}.`,
      );
      return;
    }
    onSetLineQty(lines[n - 1].key, 0);
    closeDeleteRow();
  };
  useEffect(() => {
    if (deleteRowSignal === prevDeleteRowSignalRef.current) return;
    prevDeleteRowSignalRef.current = deleteRowSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null) return;
    // (Dec 3, owner bug) Never on an empty bill ("1–0" is
    // nonsense) and never while a sale is completing — a Home
    // press that lands mid-completion must not leave the popup
    // sitting on the just-cleared bill.
    if (lines.length === 0 || busy) return;
    setDeleteRowText("");
    setDeleteRowError(null);
    setDeleteRowOpen(true);
    // Guards read the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteRowSignal]);
  useEffect(() => {
    if (!deleteRowOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") closeDeleteRow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // closeDeleteRow is stable enough for the popup's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteRowOpen]);
  // Page Up delete-last-line (Nov 30): remove the bill's last
  // line through the same onSetLineQty(key, 0) the grid's ×
  // button uses (totals recompute, the entry binding resets via
  // its own effect). Ignored while Bill Search / Recent Bills /
  // the add-customer form / any function-bar panel owns the
  // screen — a line is never deleted behind a popup. Empty bill
  // is a no-op (the resolver already requires a bill; this is
  // the belt-and-braces half).
  useEffect(() => {
    if (deleteLastSignal === prevDeleteLastSignalRef.current) return;
    prevDeleteLastSignalRef.current = deleteLastSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null) return;
    const last = lines[lines.length - 1];
    if (!last) return;
    onSetLineQty(last.key, 0);
    // onSetLineQty is CounterApp's stable setter; the guards read
    // the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteLastSignal]);
  // Slash cycle (Nov 30): Receipt Disc -> Cash Paid -> Receipt
  // Disc. From anywhere else it lands on Receipt Disc first.
  // (Dec 6, owner correction) The landing box is the Rs box,
  // not the % box — "/" goes to the Rs field, then Cash Paid,
  // then back to the Rs field. The % box stays usable by
  // click/Tab (and is disabled while "% Age Allowed" is off,
  // which the Rs landing also sidesteps). Ignored while a
  // popup/panel owns the screen.
  useEffect(() => {
    if (slashSignal === prevSlashSignalRef.current) return;
    prevSlashSignalRef.current = slashSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null) return;
    const active = document.activeElement;
    const target =
      active === discPercentRef.current || active === discRupeesRef.current
        ? cashPaidRef.current
        : discRupeesRef.current;
    // (Owner Jan 2 2027) Empty bill: the cycle never lands on
    // Cash Paid — the popup explains (bill is empty, add
    // items first) and focus stays on the Rs field.
    if (target === cashPaidRef.current && cashPaidEntryBlocked(lines.length)) {
      onCashPaidEmptyCart?.();
      discRupeesRef.current?.focus();
      discRupeesRef.current?.select();
      return;
    }
    target?.focus();
    target?.select();
    // The guards read the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashSignal]);
  // Minus cycle (Nov 30): Barcode -> Cash Paid -> Barcode. From
  // anywhere else it lands on Barcode first. The resolver fires
  // this from the barcode field (empty OR with text — Jan 2,
  // 2027, owner: "-" never types in the entry field anymore),
  // from Cash Paid, or from outside text entry. Ignored while a popup/panel owns the
  // screen. (Dec 2, owner order: the barcode and search-name
  // fields merged into ONE field — entryRef now sits on that
  // merged field, so Minus focuses it: "minus sy focus usi par
  // jay". The merged field keeps the "Barcode" aria-label
  // prefix the resolver reads; the target stays entryRef.)
  useEffect(() => {
    if (minusSignal === prevMinusSignalRef.current) return;
    prevMinusSignalRef.current = minusSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null) return;
    const active = document.activeElement;
    const target =
      active === entryRef.current
        ? cashPaidRef.current
        : entryRef.current;
    // (Owner Jan 2 2027) Empty bill: the cycle never lands on
    // Cash Paid — the popup explains (bill is empty, add
    // items first) and focus stays on the entry field.
    if (target === cashPaidRef.current && cashPaidEntryBlocked(lines.length)) {
      onCashPaidEmptyCart?.();
      entryRef.current?.focus();
      entryRef.current?.select();
      return;
    }
    target?.focus();
    target?.select();
    // The guards read the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minusSignal]);
  // Plus toggle (Dec 3 ~18:22, owner correction): search bar
  // <-> entry QTY. From the entry QTY field Plus returns to
  // the search bar (the typed pending qty stays standing in
  // the field); from anywhere else it lands on the entry
  // QTY, text selected — the field shows the PENDING
  // quantity for the next add (Dec 3 ~20:58: it no longer
  // loads the added line's qty; typing there never changes
  // an added line). Plus never changes any quantity by
  // itself. Ignored while a popup/panel owns the screen.
  useEffect(() => {
    if (plusFocusSignal === prevPlusFocusSignalRef.current) return;
    prevPlusFocusSignalRef.current = plusFocusSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen || productListOpen) return;
    if (openPanel !== null) return;
    if (document.activeElement === qtyRef.current) {
      // (Dec 3 ~21:22, owner: "aya pr cursor nzr ay k cursor
      // yaha agya h") Arrival on the search bar selects its
      // text too — highlighted text + the strong focus ring
      // make the cursor's home unmistakable. Double rAF like
      // the QTY arrival: the QTY blur commit re-renders the
      // controlled search input, and a synchronous select()
      // collapses to the end (staging drive F2b proved it).
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          entryRef.current?.focus();
          entryRef.current?.select();
        });
      });
      return;
    }
    // Focus + select (double rAF = a paint has happened, so
    // the selection survives any value commit): the typed
    // number must REPLACE the shown one, never append to it.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        qtyRef.current?.focus();
        qtyRef.current?.select();
      });
    });
    // The guards + lines read the current state at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plusFocusSignal]);
  // Entry focus guard (owner Dec 25, 2026 video: owner
  // session mein entry field par click ke bawajood cursor
  // nahi aaya, typing kahin nahi gayi — focus body par gir
  // gaya tha). Jab bhi focus kisi field/button se hat kar
  // KAHIN NAHI (document.body) jaye aur koi popup/panel/gate
  // screen par na ho, cursor khud entry field par wapas —
  // kisi asal focus holder (Qty/Price/customer/discount…)
  // se kabhi nahi ladhta. Faisla lib/retail-entry-focus
  // mein pin hai.
  useEffect(() => {
    const popupOpenNow = () =>
      openCounterPopupLabels().length > 0 ||
      openPanel !== null ||
      billSearchOpen ||
      recentBillsOpen ||
      customerFormOpen ||
      deleteRowOpen ||
      productListOpen;
    const onFocusOut = () => {
      requestAnimationFrame(() => {
        if (!entryRef.current) return;
        if (
          shouldReclaimEntryFocus({
            activeKind: classifyActiveElement(
              document.activeElement,
              entryRef.current,
            ),
            popupOpen: popupOpenNow(),
            gateBlocking: false,
            activeInsideDialog: elementInsideDialog(document.activeElement),
          })
        ) {
          entryRef.current.focus();
        }
      });
    };
    window.addEventListener("focusout", onFocusOut);
    // Focus watchdog (owner Dec 27, 2026 video: entry field
    // ka cursor click par bhi active hi nahi ho raha tha,
    // bilkul fail — aur screen bar bar refresh hoti rahi).
    // focusout guard unhi sooraton mein chalta hai jahan
    // focus kisi element se NIKLA ho; jo click renderer ke
    // busy honay par beech mein hi ruk jaye, field ka node
    // badal jaye, ya page recovery reload ho jaye, wahan
    // focusout aata hi nahi aur field mari hui reh jati hai.
    // Watchdog har 500ms wahi narrow faisla dohrata hai:
    // focus KAHIN NAHI hai, koi popup/panel nahi, window
    // focused hai, pointer daba hua nahi — tab hi cursor
    // entry par wapas. Kisi asal field/button se kabhi
    // nahi ladhta (faisla lib/retail-entry-focus mein pin).
    let pointerHeld = false;
    const onPointerDown = () => {
      pointerHeld = true;
    };
    const onPointerUp = () => {
      pointerHeld = false;
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    const watchdog = window.setInterval(() => {
      if (!entryRef.current) return;
      if (
        shouldWatchdogReclaimEntryFocus({
          activeKind: classifyActiveElement(
            document.activeElement,
            entryRef.current,
          ),
          popupOpen: popupOpenNow(),
          gateBlocking: false,
          activeInsideDialog: elementInsideDialog(document.activeElement),
          windowFocused: document.hasFocus(),
          pointerHeld,
        })
      ) {
        entryRef.current.focus();
      }
    }, 500);
    return () => {
      window.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.clearInterval(watchdog);
    };
  }, [
    openPanel,
    billSearchOpen,
    recentBillsOpen,
    customerFormOpen,
    deleteRowOpen,
    productListOpen,
    entryRef,
  ]);
  // Product List popup (Dec 1, Candela completion T3): the
  // on-demand stock-help list (Alt+L or the function-strip
  // button). A pick adds at once (addFromList — merge rules
  // and the floating-price Enter-price popup stay the
  // counter's own). The popup is its own overlay (wider than
  // the 480px function panels), so it carries its own open
  // state (declared with the entry state above); every other
  // signal effect above ignores presses while it owns the
  // screen.
  useEffect(() => {
    if (productListSignal === prevProductListSignalRef.current) return;
    prevProductListSignalRef.current = productListSignal;
    if (billSearchOpen || recentBillsOpen || customerFormOpen || deleteRowOpen) return;
    if (openPanel !== null) return;
    setProductListOpen((v) => !v);
    // The guards read the current popup states at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productListSignal]);

  // Resizable rail (owner report Nov 22): the bill grid / totals
  // rail split drags with the mouse — see the splitter between the
  // grid section and the aside below. Double-click the handle (or
  // the ⟲ button in the rail header) resets to the 400px default.
  const [railWidth, setRailWidth] = useState<number>(() =>
    readRailWidth(),
  );
  // Grid Settings (Dec 1, Candela completion T3): which optional
  // columns this device hides — the rail-width persistence
  // pattern. Default (nothing stored) = the Candela 6 columns
  // (Dec 2 owner order): Sr# | Item Name | Price | Qty | Disc |
  // Total, with Item ID / Unit / U.Dist / Disc % in the chooser.
  const [hiddenCols, setHiddenCols] = useState<Set<GridColumnId>>(() =>
    readHiddenGridColumns(),
  );
  const [columnsOpen, setColumnsOpen] = useState(false);
  // Grid columns (owner Dec 6): Esc closes it from anywhere —
  // the old backdrop onKeyDown only fired with focus inside.
  useEscapeClose(columnsOpen, () => setColumnsOpen(false));
  const toggleGridColumn = (id: GridColumnId) => {
    setHiddenCols((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(
          GRID_COLUMNS_KEY,
          JSON.stringify([...next]),
        );
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const visibleColumns = GRID_COLUMNS.filter(
    (c) =>
      !hiddenCols.has(c.id) &&
      // (188) The SP Code column exists only while the tenant's
      // item-wise salesperson setting is ON.
      (c.id !== "sp" || itemWiseSalesperson),
  );
  const gridTemplateColumns = visibleColumns.map((c) => c.width).join(" ");
  // (Dec 3, owner: wider default + drag-wider rail) The grid's
  // true minimum for the columns on show — the rail ceiling
  // leaves exactly this much for the grid (see gridMinWidthFor).
  const gridMinWidth = gridMinWidthFor(visibleColumns);
  // (Dec 2, owner add-on — "jaha ye name likh ho raha h ye
  // field choti kro discount tk ho field ye bsss" + "hold or
  // return wala button agy ho us k phr") The selected-item
  // name readout ends AT the grid's DISC column (its right
  // edge aligns with DISC's right edge) and Hold/Return sit
  // right after it. The entry section spans grid+rail while
  // the grid ends before the rail, so a trailing spacer after
  // Return absorbs the rail-side width: spacer = railWidth +
  // splitter/gaps (34) + DISC's offset from the grid's right
  // edge − the entry row's right padding/gaps (64) − Hold
  // (53) − Return (64), measured on staging Dec 2. DISC's
  // offset is computed from the visible columns so the
  // Columns chooser (Item ID on/off) keeps the alignment.
  const discColumnIndex = visibleColumns.findIndex((c) => c.id === "disc");
  const columnsAfterDisc =
    discColumnIndex === -1 ? [] : visibleColumns.slice(discColumnIndex + 1);
  const discRightOffset =
    8 +
    columnsAfterDisc.reduce((sum, c) => sum + (parseInt(c.width, 10) || 0), 0) +
    columnsAfterDisc.length * 4;
  const entrySpacerWidth = Math.max(
    0,
    railWidth + 34 + discRightOffset - 64 - 53 - 64,
  );
  const railWidthRef = useRef(railWidth);
  const gridMinWidthRef = useRef(gridMinWidth);
  const railRowRef = useRef<HTMLDivElement | null>(null);
  const railDragRef = useRef<{
    startX: number;
    startWidth: number;
    max: number;
  } | null>(null);
  const [railDragging, setRailDragging] = useState(false);
  useEffect(() => {
    railWidthRef.current = railWidth;
    gridMinWidthRef.current = gridMinWidth;
  });
  const getMaxRailWidth = (): number => {
    const rowWidth = railRowRef.current?.clientWidth ?? 1200;
    // Two gap-3 (12px + 12px) + splitter (10px) between grid and rail.
    // (Dec 3) The grid floor is the visible columns' true minimum
    // (gridMinWidthFor), not the old fixed 840px — that floor is
    // what capped the rail at 346px on a 1280 laptop.
    return Math.max(
      RAIL_WIDTH_MIN,
      Math.min(RAIL_WIDTH_MAX, rowWidth - gridMinWidthRef.current - 34),
    );
  };
  // ROUND 4: re-clamp whenever the ROW's own width changes — opening
  // the sidebar shrinks the row by the sidebar width (255px at 1280)
  // and a stored 360px rail then squeezes the grid to 571px (drive
  // F6, round 3). The old mount-only effect never saw it: it ran
  // once at 1366 (ceiling 432, no clamp) and the later resize to
  // 1280 kept the 360px rail. The observer restores the stored width
  // when space allows (sidebar closed again -> 346px at 1280) and
  // never persists the clamp — the stored preference survives a
  // sidebar toggle. Changing the rail never changes the row's own
  // width (the row is full-width of the root), so this cannot loop.
  useEffect(() => {
    const row = railRowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const reclamp = () => {
      setRailWidth(clampRailWidth(readRailWidth(), getMaxRailWidth()));
    };
    reclamp();
    const ro = new ResizeObserver(reclamp);
    ro.observe(row);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // (Dec 3) The grid floor moves with the visible columns —
  // turning Item ID on raises it by 120px, hiding columns frees
  // width. Re-clamp the rail whenever the floor changes so a
  // wide-dragged rail never clips the newly-wider grid (the
  // stored preference is untouched, same as the row observer).
  useEffect(() => {
    gridMinWidthRef.current = gridMinWidth;
    setRailWidth((w) => clampRailWidth(w, getMaxRailWidth()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridMinWidth]);
  const onRailDragMove = (e: MouseEvent) => {
    const drag = railDragRef.current;
    if (!drag) return;
    const next = clampRailWidth(
      drag.startWidth + (drag.startX - e.clientX),
      drag.max,
    );
    railWidthRef.current = next;
    setRailWidth(next);
  };
  const endRailDrag = () => {
    window.removeEventListener("mousemove", onRailDragMove);
    window.removeEventListener("mouseup", endRailDrag);
    window.removeEventListener("blur", endRailDrag);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    railDragRef.current = null;
    setRailDragging(false);
    try {
      window.localStorage.setItem(
        RAIL_WIDTH_KEY,
        String(railWidthRef.current),
      );
    } catch {
      /* ignore — the width still works for this session */
    }
  };
  const startRailDrag = (e: ReactMouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    railDragRef.current = {
      startX: e.clientX,
      startWidth: railWidthRef.current,
      max: getMaxRailWidth(),
    };
    setRailDragging(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onRailDragMove);
    window.addEventListener("mouseup", endRailDrag);
    window.addEventListener("blur", endRailDrag);
  };
  const resetRailWidth = () => {
    // Round 4: the default must respect the grid's floor too — the
    // clamp caps it at the live ceiling so a reset never squeezes
    // the grid below its visible columns' minimum (the mount
    // effect already clamps the stored width; the reset used to
    // set the default raw). (Dec 3: the floor is now the visible
    // columns' true minimum — 512px for the default six — so the
    // 400px default fits unclamped at 1280 and 1366; with the
    // sidebar open at 1280 the ceiling is 419px, still above it.)
    const next = clampRailWidth(RAIL_WIDTH_DEFAULT, getMaxRailWidth());
    railWidthRef.current = next;
    setRailWidth(next);
    try {
      window.localStorage.removeItem(RAIL_WIDTH_KEY);
    } catch {
      /* ignore */
    }
  };
  const onRailSplitterKeyDown = (e: KeyboardEvent) => {
    // Keyboard twin of the drag: Left widens the rail (the split
    // moves left), Right narrows it, 10px a press. Home resets.
    if (e.key === "Home") {
      e.preventDefault();
      resetRailWidth();
      return;
    }
    const step =
      e.key === "ArrowLeft" ? 10 : e.key === "ArrowRight" ? -10 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = clampRailWidth(
      railWidthRef.current + step,
      getMaxRailWidth(),
    );
    railWidthRef.current = next;
    setRailWidth(next);
    try {
      window.localStorage.setItem(RAIL_WIDTH_KEY, String(next));
    } catch {
      /* ignore */
    }
  };

  // Check Price: client-side lookup over the loaded catalog.
  const [priceQuery, setPriceQuery] = useState("");
  const priceResults = useMemo(() => {
    const q = priceQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    // (speed-2000, owner Dec 6) Early exit after 8 matches —
    // identical to filter().slice(0, 8) without walking the
    // whole catalog per keystroke at 2000 products.
    return filterRetailProductSearch(products, q).slice(0, 8);
  }, [priceQuery, products]);

  // Tr. Search: lookup by counter no. (real API) + today's recent
  // list with a text filter.
  const [trxCounter, setTrxCounter] = useState("");
  const [trxResults, setTrxResults] = useState<SaleRow[] | null>(null);
  const [trxBusy, setTrxBusy] = useState(false);
  const [trxFilter, setTrxFilter] = useState("");
  const searchTransactions = async () => {
    const n = Number(trxCounter.trim());
    if (!Number.isInteger(n) || n < 1) return;
    setTrxBusy(true);
    try {
      const res = await fetch(`/api/retail/sales?counterNo=${n}&limit=10`);
      const data = await res.json().catch(() => ({}));
      setTrxResults(res.ok ? (data.sales ?? []) : []);
    } catch {
      setTrxResults([]);
    } finally {
      setTrxBusy(false);
    }
  };
  const filteredRecent = useMemo(() => {
    const q = trxFilter.trim().toLowerCase();
    if (!q) return recentSales;
    return recentSales.filter(
      (s) =>
        String(s.counter_no).includes(q) ||
        s.payment_method.toLowerCase().includes(q) ||
        String(s.total_paisa).includes(q),
    );
  }, [trxFilter, recentSales]);

  // Ready Printer: configured routing from the settings API.
  // (237, owner Dec 14) Bill, Label and A4/Report printers, plus
  // whether AsanPrint is running on this PC right now.
  const [printerInfo, setPrinterInfo] = useState<{
    invoice: string | null;
    /** Bill printer koi naam se configured nahi, lekin is PC ki
     *  printer service khud real printer chunegi — panel usay
     *  "(auto)" ke sath dikhata hai, "Not configured" nahi
     *  (owner Dec 25, 2026: Counter 2 par printer laga hua tha
     *  phir bhi "Not configured" aaya). */
    invoiceAuto: boolean;
    label: string | null;
    report: string | null;
    asanPrint: boolean | null;
  } | null>(null);
  const [printerLoading, setPrinterLoading] = useState(false);
  const openPrinterPanel = () => {
    togglePanel("printer");
    if (printerInfo !== null || printerLoading) return;
    setPrinterLoading(true);
    const qs = branchId
      ? `?branchId=${encodeURIComponent(branchId)}`
      : "";
    void (async () => {
      try {
        const [d, asanPrint] = await Promise.all([
          fetch(`/api/settings/printers${qs}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          isAsanPrintRunning().catch(() => false),
        ]);
        // This PC's saved printers win over the shop defaults —
        // per name: a name this PC never set (empty local value)
        // falls back to the shop default, it never hides it
        // (owner Dec 25, 2026: live par Bill printer "Not
        // configured" jab ke server par POS-80 save tha).
        const local = readLocalPrinterSettings();
        let invoice =
          local?.billPrinter || d?.printers?.invoice_printer || invoicePrinter || null;
        let invoiceAuto = false;
        if (!invoice && asanPrint) {
          // Koi naam configured nahi — lekin is PC ki printer
          // service har slip ke liye khud real thermal printer
          // chunti hai (print path POS-80/auto par chalta hai).
          // Panel wahi asal printer dikhaye, "Not configured"
          // keh kar owner ko gumrah na kare.
          const auto = pickAutoBillPrinter(
            await asanPrintPrinters().catch(() => null),
          );
          if (auto) {
            invoice = auto;
            invoiceAuto = true;
          }
        }
        setPrinterInfo({
          invoice,
          invoiceAuto,
          label:
            local?.labelPrinter || d?.printers?.label_printer || labelPrinter || null,
          report:
            local?.reportPrinter || d?.printers?.report_printer || reportPrinter || null,
          asanPrint,
        });
      } finally {
        setPrinterLoading(false);
      }
    })();
  };

  // Sales Return — IN PLACE (Nov 2026 fix): the old button
  // navigated to /retail/sales and the cashier had to come back
  // via Dashboard → Counter, losing the flow. The return now
  // opens as a panel right here, reusing the sales page's own
  // endpoint (today's summary rows) and its PIN-void API — the
  // bill underneath stays intact and the counter is never left.
  const [returnRows, setReturnRows] = useState<RetailSaleSummaryRow[] | null>(null);
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnFilter, setReturnFilter] = useState("");
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnMsg, setReturnMsg] = useState<string | null>(null);
  const [voidTarget, setVoidTarget] = useState<RetailSaleSummaryRow | null>(null);
  const [voidPassword, setVoidPassword] = useState("");
  // (173, Candela C5) Void reason — required by the API (a void
  // without a reason is refused server-side).
  const [voidReason, setVoidReason] = useState("");
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const loadReturnRows = async () => {
    setReturnLoading(true);
    setReturnError(null);
    try {
      const today = todayInKarachi();
      const res = await fetch(
        `/api/retail/sales?summary=1&from=${today}&to=${today}&limit=50`,
      );
      const data = await res.json().catch(() => ({}));
      setReturnRows(res.ok ? (data.sales ?? []) : []);
      if (!res.ok) setReturnError("Could not load today's bills.");
    } catch {
      setReturnRows([]);
      setReturnError("Could not load today's bills. Check the connection.");
    } finally {
      setReturnLoading(false);
    }
  };
  const openReturnPanel = () => {
    if (!canReturn && openPanel !== "return") return;
    const opening = openPanel !== "return";
    togglePanel("return");
    if (opening) {
      setVoidTarget(null);
      setVoidPassword("");
      setVoidReason("");
      setVoidError(null);
      setReturnMsg(null);
      void loadReturnRows();
    }
  };
  const submitVoid = async () => {
    if (!canVoid || !voidTarget || voidPassword.trim() === "" || voidReason.trim() === "") return;
    setVoidBusy(true);
    setVoidError(null);
    try {
      const res = await fetch(`/api/retail/sales/${voidTarget.id}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: voidPassword, reason: voidReason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setVoidError(data?.error ?? "Voiding failed. Check the password and try again.");
        return;
      }
      setVoidTarget(null);
      setVoidPassword("");
      setVoidReason("");
      setReturnMsg(
        `Bill ${saleSlipRef(voidTarget)} voided — stock returned, bill reversed.`,
      );
      onRefreshRecentSales();
      // The void returns stock server-side, but the rail's On Hand
      // reads this counter's loaded catalog snapshot — without a
      // refresh it keeps showing the stale post-sale value until
      // the page is reloaded.
      onRefreshProducts();
      void loadReturnRows();
    } catch {
      setVoidError("Voiding failed. Check the connection and try again.");
    } finally {
      setVoidBusy(false);
    }
  };
  const filteredReturnRows = useMemo(() => {
    const list = returnRows ?? [];
    const q = returnFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        saleSlipRef(r).toLowerCase().includes(q) ||
        (r.customer_name ?? "").toLowerCase().includes(q) ||
        String(r.total_paisa).includes(q),
    );
  }, [returnRows, returnFilter]);

  // Leave guards: Exit navigates away, which drops the in-memory
  // open bill — confirm first while one is open. (Sales Return no
  // longer leaves the counter — it opens its panel in place.)
  const guardLeave = (target: string, label: string) => {
    if (
      billInProgress &&
      !window.confirm(
        `A bill is open on this counter. Leave to ${label}? The open bill will be lost unless it is held first (Hold).`,
      )
    ) {
      return;
    }
    setOpenPanel(null);
    router.push(target);
  };

  const barBtn =
    // Bottom-bar fit (owner Dec 13 ~22:27-22:28: "bottom sy ye
    // ku hila hua h… sb screen pr set kro" + sidebar-open shot
    // with Head Office / My Today / Shift Close / Exit scattered
    // on a second row): the strip is a CSS container and the
    // buttons size in cqw units, so they compact with the
    // strip's REAL width — sidebar open or closed, 1920/1366/
    // 1280 — instead of viewport breakpoints that cannot see
    // the sidebar. flex-nowrap + shrinkable basis: one line,
    // even gaps, Exit in line, never wrap/scatter.
    "flex-[1_1_auto] min-w-0 whitespace-nowrap rounded-lg border border-line bg-panel py-1 text-center font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 [font-size:clamp(8px,0.76cqw,12px)] [padding-inline:clamp(1px,0.2cqw,6px)]";
  // Compact row-button class for the held / sales-return panel lists
  // (layout batch Nov 18 2026 — KKR 79cd17d1: Recent Orders drawer rows
  // went 13px -> 12px, px-1.5 py-1, min-h-9; KKR's min-h-9 was
  // max-lg-only, but Classic is desktop-only here so it applies
  // unconditionally and matches the ~36px row height).
  // POPUP SWEEP (owner Nov 29 ~05:21-05:23: every counter popup
  // centred + small Candela-like fonts): panel rows go denser —
  // min-h-7 (28px) buttons, 12px fields at 28px height. The
  // shared inputCls/btnCls ride .field-inset/.btn-primary, which
  // the retail shell inflates to 48px/14px, so the panels use
  // these local compact classes instead (inline height beats any
  // shell min-height — the Classic entry pattern). The shared
  // ui.tsx classes stay untouched for every other screen.
  const panelBtn =
    "rounded-[5px] border border-line bg-panel px-1.5 py-0.5 text-xs font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 min-h-[26px]";
  const panelFieldCls =
    "w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition hover:border-line2 field-focus focus:ring-2";
  const panelFieldStyle = { height: 28, minHeight: 28, paddingTop: 0, paddingBottom: 0 } as const;
  const panelPrimaryBtn =
    "rounded-[5px] bg-grad-primary px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition active:scale-[0.98] disabled:opacity-50";
  const panelGhostBtn =
    "rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink2 shadow-sm transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:opacity-40";

  return (
    // ONE CARD (Dec 1, design train, owner order): the whole
    // counter sits in ONE clean card — the desktop-app Classic
    // structure. This root carries the ONLY hard border + card
    // background + shadow; the strips inside lost their panel
    // borders (hairline dividers / subtle tints only — ONE level
    // of definition, no box-in-box), and every field keeps its
    // clear 1px border. Geometry is preserved: the four stacked
    // strips traded 2px borders for 1px dividers (-4px) against
    // this card's 2px inset, so the fit (overBy 0 at 1366/1280)
    // is unchanged — re-proved by the drive.
    <div className="classic-counter-root flex min-h-0 flex-1 flex-col gap-0.5 rounded-[8px] border border-line2 bg-panel shadow-sm">
      {/* TOP BAR REMOVED (owner order Dec 2 ~22:31 — "live sale
          wala button hta do ... or is bar ki b hmy zrurt nai
          h"): the Candela C1 banner strip (back arrow + LIVE
          SALE pill | Cards/Classic switcher + "Sale and
          Return") is gone — pill and title text with it. Its
          two working controls moved into the Bill header strip
          below: the back arrow at its left end, the
          Cards/Classic switcher at its right end. The freed
          ~24px goes to the bill grid / rail. */}
      {/* Header strip — Candela order (C1): Salesperson /
          Invoice # / Date Time / Customer Display / Rate /
          Credit Limit / Prev. Bal on row one, Customer/Member
          on row two. Two DELIBERATE rows: one flex-wrap row
          cannot hold all eight fields at 1366 — they overflow
          and the Rate control paints over "+ Add customer"
          (seen on staging Nov 21). The old 3-column card was
          ~190px tall and starved the rail; two dense rows are
          ~56px and keep every field legible with no overlap.
          The customer block is `order-last basis-full` so it
          always takes its own row, whatever follows it in the
          DOM.
          HEADER-FIELDS (owner Nov 30 ~16:03, live screenshot:
          "ye field juri juri c hn abe b ... jasy ham ny desktop
          app ka bnaya tha kya ham wesa ni bna skty achaa sa"):
          the strip + entry row read stuck-together — py-0 left
          every control touching the panel borders and the eight
          fields ran as one unbroken line. Desktop-POS finish:
          py-1.5 breathing room on both sections, two hairline
          cluster dividers (bill identity | Rate | money), all
          header controls one height (24px — branch select
          140 -> 116px wide funds the dividers' width so row 1
          stays single-line at 1280), customer-row gaps 8 -> 12px,
          entry form gap-3 -> gap-4. Height funded from within
          (parent stays 6.5rem — no slack left): bottom-strip
          inputs 24 -> 22px + chips/print controls trimmed,
          function-bar buttons 28 -> 26px, rail NET band py-2 ->
          py-1.5 + pay buttons py-1 -> py-[3px] + divider/aside
          trims, back arrow 24 -> 22px. The fit (overBy 0,
          function bar painted, 1366 + 1280, both themes) is
          re-measured by the drive.
          HEADER-FIT (owner Dec 3 ~01:08, laptop screenshot:
          search bar too small, header buttons dropping to a
          second line): row 1 tightened so it stays single-line
          at 1280 — gap-x-4 -> gap-x-3, px-4 -> px-3, Branch
          select 116 -> 104, Rate + Cards/Classic buttons
          px-2.5 -> px-2, Salesperson select 110 -> 100. Entry
          row: the search field keeps a 300px minimum (the full
          placeholder stays readable) and the trailing spacer
          shrinks first instead of starving the search field. */}
      <section
        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1 text-xs"
        aria-label="Bill header"
      >
        {/* Back arrow (owner rule, 9 Nov 2026): reopens the
            sidebar IN PLACE — same page, no navigation, never a
            link to the Dashboard. Moved here from the removed
            top bar (Dec 2 ~22:31 owner order): left end of the
            header strip, before Salesperson. */}
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label="Open sidebar"
          title="Open sidebar"
          className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#414b58] text-white shadow-sm ring-1 ring-inset ring-white/20 transition duration-200 hover:bg-[#4d5969] hover:shadow active:scale-95"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-x-px"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        {/* (173, Candela C5) Salesperson master — the picker,
            synced with the checkout modal's picker (one
            CounterApp state). "—" = no salesperson on this bill;
            the sale still records the cashier separately. */}
        <p className="flex shrink-0 items-center gap-2">
          <span className="text-muted">Salesperson</span>
          {onCreateSalesperson ? (
            <SalespersonPicker
              compact
              salespersons={salespersons}
              value={salespersonId}
              onChange={(id) => onSalespersonIdChange?.(id)}
              onCreate={onCreateSalesperson}
            />
          ) : (
            <span
              className="max-w-[90px] truncate font-semibold text-ink"
              title={cashierName ?? undefined}
            >
              {cashierName ?? "—"}
            </span>
          )}
        </p>
        <p className="flex shrink-0 items-center gap-2">
          <span
            className="tnum font-bold text-ink"
            title="Counter number — the sale is numbered by its counter when completed"
          >
            {tillLabel(counterNo)}
          </span>
        </p>
        {/* Branch select (moved here from the toolbar, Nov 22 —
            owner report: the toolbar does not render in Classic,
            but the counter is branch-scoped so the select must
            stay). Deliberately NOT inputCls: its `.field-inset`
            padding (12px top/bottom under `.retail-shell`) clipped
            the 12px text to a 6px middle slice at height 32, so
            "Main Branch" read as "... - ." — the Nov 22
            branch-display fix is the inline padding 0 6px here
            (and 0 8px on the toolbar's own select, same defect). */}
        <a
          href="/retail/counter/display"
          target="_blank"
          rel="noreferrer"
          className="shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
          title="Open the customer display in a new window (for a second screen on this device)"
        >
          Customer Display
        </a>
        {/* Cluster divider (Nov 30 header-fields pass): the strip
            reads as groups — bill identity | Rate | money — not
            one stuck-together run (owner: "ye field juri juri c
            hn abe b"). */}
        <span aria-hidden="true" className="h-6 w-px shrink-0 bg-line2" />
        <div className="relative order-last flex min-w-0 basis-full items-center gap-3">
          <span className="shrink-0 text-muted">Customer/Member</span>
          {/* (owner Dec 22, 2026) The running invoice number
              beside Customer — exact next number for this
              branch + counter from the server. */}
          {nextInvoiceNo !== null && (
            <span
              className="tnum shrink-0 font-bold text-ink"
              title="Next invoice number for this counter"
            >
              {nextInvoiceLabel(nextInvoiceNo)}
            </span>
          )}
          {selectedCustomer ? (
            <span className="inline-flex min-w-0 items-center gap-3">
              <span
                className="min-w-0 truncate font-bold uppercase text-ink"
                title={`${selectedCustomer.name} · ${selectedCustomer.phone || "no phone"} · Cust ${selectedCustomer.id.slice(0, 8)}`}
              >
                {selectedCustomer.name}
              </span>
              <span className="shrink-0 font-semibold text-ink">
                {selectedCustomer.phone || "—"}
              </span>
              <span className="shrink-0 text-faint">
                {selectedCustomer.customer_type === "wholesale"
                  ? "Wholesale"
                  : selectedCustomer.customer_type === "distributor"
                    ? "Distributor"
                    : selectedCustomer.customer_type === "none"
                      ? "None"
                      : "Retail"}
              </span>
              {wholesaleApplied && (
                <span
                  className="shrink-0 font-semibold text-amber-200"
                  title="Wholesale rate applied"
                >
                  Wholesale rate
                </span>
              )}
              {customerPricesCount > 0 && (
                <span
                  className="shrink-0 font-semibold text-emerald-300"
                  title={`Customer prices applied (${customerPricesCount} override${customerPricesCount === 1 ? "" : "s"})`}
                >
                  {customerPricesCount} price override
                  {customerPricesCount === 1 ? "" : "s"}
                </span>
              )}
              <button
                ref={customerChangeRef}
                type="button"
                className="shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                onClick={onClearCustomer}
              >
                Change
              </button>
              {/* (190, Candela J21) Credit details popup for the
                  attached customer — read-only. */}
              {onShowCreditInfo && (
                <button
                  type="button"
                  className="shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                  onClick={onShowCreditInfo}
                  title="Credit limit, outstanding, ageing and last payments"
                >
                  Credit
                </button>
              )}
            </span>
          ) : (
            <span className="inline-flex items-center gap-3">
              {/* (182) Editable walk-in name (owner order Nov 27:
                  "Walking Customer" must not be fixed) — type any
                  name for this bill; it prints on the receipt and
                  never creates a customer record. Blank = Walking
                  Customer, exactly as before. (Nov 29 ~03:48: the
                  field comes pre-filled with "Walking Customer"
                  as its value — CounterApp owns the default.) */}
              <input
                className={inputCls}
                style={{
                  marginTop: 0,
                  height: 24,
                  minHeight: 24,
                  paddingTop: 0,
                  paddingBottom: 0,
                  fontSize: 12,
                  fontWeight: 700,
                  width: 140,
                }}
                type="text"
                placeholder="Walking Customer"
                value={walkInName}
                onChange={(e) => onWalkInNameChange(e.target.value)}
                aria-label="Walk-in customer name for this bill (optional)"
              />
              <input
                ref={customerSearchRef}
                className={inputCls}
                style={{
                  marginTop: 0,
                  height: 24,
                  minHeight: 24,
                  paddingTop: 0,
                  paddingBottom: 0,
                  fontSize: 12,
                  width: 150,
                }}
                type="text"
                placeholder="Search customers by name or phone"
                value={customerQuery}
                onChange={(e) => {
                  onCustomerQueryChange(e.target.value);
                  setCustomerHighlight(0);
                }}
                onKeyDown={(e) => {
                  // Candela-style list keys (Nov 30): arrows move
                  // the highlight, Enter attaches the highlighted
                  // customer. The global F4 cycle is untouched.
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setCustomerHighlight((i) =>
                      Math.min(i + 1, customerResults.length - 1),
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setCustomerHighlight((i) => Math.max(i - 1, 0));
                  } else if (e.key === "Enter") {
                    const c = customerResults[customerHighlight];
                    if (c) {
                      e.preventDefault();
                      onSelectCustomer(c);
                    }
                  }
                }}
                aria-label="Search customers by name or phone"
              />
              {canAddCustomer && (
              <button
                type="button"
                className="shrink-0 font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                onClick={() => openCustomerForm()}
              >
                + Add customer
              </button>
              )}
            </span>
          )}
          {customerNoMatch && !selectedCustomer && (
            <p className="absolute inset-x-0 top-full z-20 mt-1 rounded-[5px] border border-line bg-panel px-2 py-1.5 text-xs text-muted shadow-xl">
              No customer found
            </p>
          )}
          {customerResults.length > 0 && !selectedCustomer && (
            <ul className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-[5px] border border-line bg-panel shadow-xl">
              {customerResults.map((c, i) => {
                // (185) Security On: names hidden — card + phone tail.
                const label = customerListLabel(c, customerSecurityOn);
                return (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-raised ${
                      i === customerHighlight ? "bg-raised" : ""
                    }`}
                    onClick={() => onSelectCustomer(c)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-ink">
                        {label.title}
                      </span>
                      <span className="block text-[11px] text-muted">
                        {label.subtitle}
                      </span>
                    </span>
                    <span className="text-right text-[11px] text-muted">
                      <span className="block">
                        Bal {formatPaisa(c.khata_balance_paisa ?? 0)}
                      </span>
                      {(c.credit_limit_paisa ?? 0) > 0 && (
                        <span className="block">
                          Limit {formatPaisa(c.credit_limit_paisa ?? 0)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
                );
              })}
            </ul>
          )}
          {/* Live clock (owner Dec 22, 2026): date + time in the
              till header, updating every second — the shared
              TillClock Cards also renders in its toolbar, so
              owner and counter see it in either view. It sits at
              the right end of this Customer/Member row (ml-auto)
              inside the Bill header strip: row one is already
              single-line-full at 1366/1280 and a new row would
              break the one-screen fit, while this row has the
              free width and the clock (text-xs, tabular,
              nowrap) adds no height. With a customer attached
              the name truncates first — the clock never wraps. */}
          <TillClock className="ml-auto text-xs" />
        </div>
        {/* Rate toggle (Cards/List parity): Auto follows the
            customer (wholesale customers bill wholesale); an
            explicit pin overrides it for this bill. Compact
            (C1): 11px buttons, one row in the header strip. */}
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-muted" id="classic-rate-label">
            Rate
          </span>
          <div
            className="flex shrink-0 rounded-[5px] border border-line bg-panel p-0.5 shadow-sm"
            role="group"
            aria-labelledby="classic-rate-label"
          >
            {(
              [
                ["retail", "Retail"],
                ["wholesale", "Wholesale"],
              ] as [RetailCounterRate, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => onRateModeChange?.(value)}
                aria-pressed={rateMode === value}
                title={`${label} rate for this bill (F7 toggles)`}
                className={
                  rateMode === value
                    ? value === "wholesale"
                      ? // (Dec 3 ~01:50, owner: "wholesale pr
                        // button ka colror red kr do") Wholesale
                        // active is RED — obvious at a glance
                        // the bill is wholesale. Retail active
                        // stays the green primary.
                        "rounded-lg bg-red-600 px-2 py-[3px] text-[11px] font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 hover:bg-red-500 active:scale-[0.97]"
                      : "rounded-lg bg-grad-primary px-2 py-[3px] text-[11px] font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                    : "rounded-lg px-2 py-[3px] text-[11px] font-semibold text-muted transition hover:text-ink active:scale-[0.97]"
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <span aria-hidden="true" className="h-6 w-px shrink-0 bg-line2" />
        <p className="flex shrink-0 items-center gap-2">
          <span className="text-muted">Credit Limit</span>
          <span
            className="tnum font-bold text-ink"
            title={
              selectedCustomer
                ? `Credit limit for ${selectedCustomer.name}`
                : "Attach a customer to see their credit limit"
            }
          >
            {selectedCustomer
              ? formatPaisa(selectedCustomer.credit_limit_paisa ?? 0)
              : "—"}
          </span>
        </p>
        {/* (Dec 2, owner order) ONE balance figure, Candela-style:
            "Prev. Bal" = the attached customer's outstanding
            khata balance (Rs 0 for a Walking Customer). Replaces
            the Nov 30 Receivable + Payable pair, which showed
            the same figure twice and confused. */}
        <p className="flex shrink-0 items-center gap-2">
          <span className="text-muted">Prev. Bal</span>
          <span
            className="tnum font-bold text-ink"
            title={
              selectedCustomer
                ? `Previous balance (amount due) for ${selectedCustomer.name}`
                : "Walking Customer — no previous balance"
            }
          >
            {formatPaisa(prevBalPaisa)}
          </span>
        </p>
        {/* Cards / Classic switcher — the device's preference,
            remembered in localStorage. (Dec 1, design train:
            the List view is removed — Cards + Classic only.)
            Moved here from the removed top bar (Dec 2 ~22:31
            owner order: "classic or card ka button nechy wali
            stripe bar m right m lga do") — right end of this
            header strip via ml-auto; without it the cashier
            could never leave Classic. Classic is desktop-only:
            the button hides below lg and a stored "classic"
            renders the card grid there. */}
        <div
          className="ml-auto flex shrink-0 rounded-[5px] border border-line bg-inset p-0 shadow-sm"
          role="group"
          aria-label="Product view"
        >
          {(
            [
              ["cards", "Cards"],
              ["classic", "Classic"],
            ] as [RetailCounterView, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => onViewChange(value)}
              aria-pressed={view === value}
              title={
                value === "classic"
                  ? "Classic billing screen — Product (SKU) entry, bill grid, totals rail (desktop only)"
                  : undefined
              }
              className={`${value === "classic" ? "max-lg:hidden " : ""}${
                view === value
                  ? "rounded-md bg-grad-primary px-2 py-0.5 text-[11px] font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                  : "rounded-md px-2 py-0.5 text-[11px] font-semibold text-muted transition duration-200 hover:text-ink active:scale-[0.97]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Entry row (Dec 2, owner order — Candela flow): ONE
          entry field / Qty / Price. Flow: Enter in the entry
          field SELECTS the resolved item and moves to Qty;
          Enter in Qty moves to Price in Wholesale (type the
          price manually) or ADDS at once in Retail (default
          price); Enter in Price adds. Focus returns to the
          entry field after the add; typing the next item
          clears the selection. The selected item's name reads
          out after Price — a display, not a fourth input. QTY
          and PRICE keep their inline labels (one row: labels
          stacked above the inputs made this section ~86px tall
          and starved the rail, staging Nov 21); the entry
          field's placeholder says it (Nov 30 order). (Dec 3,
          owner order — "search field ki height thori c or bre
          honi chahye": every control in the row stands 40px
          tall; the section's py-1 -> py-0.5 funds 4 of the 6
          extra px so the grid/rail below loses only 2px.) */}
      <section className="relative border-b border-line px-3 py-0.5">
        <form
          className="flex items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submitEntryForm();
          }}
        >
          {/* ENTRY (Dec 2, owner order): the ONE field — barcode
              scan, typed code and name search all live here
              ("Item barcode aur search-name wali field EK hi
              kar do"). entryRef — every existing focus call
              lands here. Enter selects the resolved item (exact
              code → highlighted name match → scale layout) and
              moves to Qty. No visible label (Nov 30, owner
              order): the placeholder says it; the aria-label
              carries the name (and keeps the "Barcode" prefix
              the minus/End key rules read).
              (Dec 2, owner add-on — "search wali field bht lmbi
              h ... field b half lmbi honi chahye ... height b
              thori c bre honi chahye") The field is HALF its old
              width. (Dec 3, owner order — "search field ki
              height thori c or bre honi chahye": the field stands
              40px tall, and Qty + Price + the name readout +
              Hold + Return match it at 40px so the row reads
              uniform.) (Dec 2 later add-on: the readout is a
              fixed 200px ending at the grid's DISC column; this
              field absorbs the remaining free space — see
              entrySpacerWidth.) */}
          <input
            ref={entryRef}
            className={`${inputCls} counter-entry-focus min-w-0 flex-1`}
            style={{ marginTop: 0, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0, minWidth: 300 }}
            type="text"
            autoFocus
            placeholder="Scan barcode or search by name"
            value={search}
            onChange={(e) => {
              setEntryError(null);
              // Typing a new item starts a fresh entry: the
              // selection lets go and Qty/Price reset.
              if (entryPick) {
                setEntryPick(null);
                resetEntryQty();
                setEntryPriceText(null);
              }
              onSearchChange(e.target.value);
            }}
            onClick={(e) => {
              // Click insurance (owner Dec 27, 2026): click
              // ke bawajood cursor active na honay ki soorat
              // mein — mousedown kahin ruk jaye to click phir
              // bhi aata hai; field focused na ho to yahin
              // focus pakka kar do. Pehle se focused ho to
              // click ko bilkul nahi chherte (caret/selection
              // apni jagah rehti hai).
              if (
                shouldFocusEntryAfterClick(
                  document.activeElement,
                  e.currentTarget,
                )
              ) {
                e.currentTarget.focus();
              }
            }}
            onKeyDown={onEntryKeyDown}
            aria-label="Barcode or name — scan, type a code or search by name, Enter adds the item"
            aria-expanded={!entryPick && nameMatches.length > 0}
            aria-controls="classic-entry-matches"
            role="combobox"
            aria-autocomplete="list"
          />
          {/* QTY: compact, default 1, decimals allowed for weight
              goods. (Dec 2, Candela flow) The selected item's
              quantity BEFORE the add; the add reads it
              (invalid/empty = 1). Enter moves to Price in
              Wholesale, adds in Retail.
              (Dec 2, owner add-on — "quantity field k arrow ni
              arahy") A NUMBER input with always-visible native
              spinner arrows (opacity-100 — Chrome otherwise shows
              them only on hover). UNCONTROLLED (defaultValue) so
              a leading "." survives for fractional kg/litre qty
              ".25" — a controlled number input sanitises "." to
              "" and ".25" became 25 (T1 drive A3); the DOM owns
              the text here and entryQtyText mirrors it for the
              readout (resetEntryQty resets both). step="any"
              keeps any decimal valid; the spinner steps by 1. */}
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-faint">
            Qty
            <input
              ref={qtyRef}
              className={`${inputCls} counter-entry-focus [&::-webkit-inner-spin-button]:opacity-100 [&::-webkit-outer-spin-button]:opacity-100`}
              style={{ marginTop: 0, width: 72, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}
              type="number"
              step="any"
              min="0"
              defaultValue="1"
              onChange={(e) => setEntryQtyText(e.target.value)}
              onKeyDown={onQtyKeyDown}
              aria-label="Quantity of the next item — type it first, then search and press Enter to add"
            />
          </label>
          {/* PRICE (Dec 2, owner order): the ONE price field —
              the T1 Amt Rs sell-by-amount box is gone ("Price
              ki EK hi field ho"). ON only in Wholesale ("Price
              field sirf tab ON hoti hai jab WHOLESALE select
              ho") — the cashier types the price manually and
              Enter adds at it (the grid Rate cell's override,
              same Allow-price-change + price-edit gates). In
              Retail it is a read-only readout: the default
              price applies automatically. Blank with no
              selection (and for a floating-price item, whose
              price comes from the typed Wholesale price or the
              User Price popup).
              (Dec 2, owner order — one-price wholesale) In
              Wholesale with an editable price the field starts
              EMPTY: no wholesale rate is pre-filled (the product
              has one price; the cashier types the wholesale
              price himself — Enter with an empty price adds
              nothing, see addPick). A locked price (flag OFF /
              no right) stays a read-only readout of the
              product's one price (priceFor at the typed qty). */}
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-faint">
            Price
            <input
              ref={priceRef}
              className={inputCls}
              style={{ marginTop: 0, width: 108, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}
              type="text"
              inputMode="decimal"
              placeholder={priceEditable ? "Type price" : "—"}
              readOnly={!priceEditable}
              value={
                entryPriceText ??
                (priceEditable
                  ? ""
                  : pickRatePaisa !== null
                    ? String(pickRatePaisa / 100)
                    : "")
              }
              onChange={(e) => setEntryPriceText(e.target.value)}
              onKeyDown={onPriceKeyDown}
              aria-label={
                priceEditable
                  ? "Price in rupees for the selected item — type to change, Enter adds the item"
                  : "Price of the selected item — set automatically in Retail"
              }
            />
          </label>
          {/* Selected-item readout (display only): confirms
              WHICH item Qty/Price are about to add. (Dec 2,
              owner add-on — "ye field choti kro discount tk ho
              field") Fixed 200px: its right edge lands on the
              grid's DISC column (the trailing spacer after
              Return absorbs the rail-side width — see
              entrySpacerWidth). Truncated with ellipsis, full
              name on hover. */}
          <span
            className="block h-[40px] min-w-0 shrink-0 truncate rounded-[5px] border border-line2 bg-inset/60 px-2.5 text-sm font-semibold leading-[38px] text-ink"
            style={{ width: 200 }}
            title={entryPick ? entryPick.product.name : undefined}
            aria-label={entryPick ? `Selected: ${entryPick.product.name}` : undefined}
          >
            {entryPick
              ? `${entryPick.product.name}${entryPick.unit ? ` · ${entryPick.unit.unit_name}` : ""}`
              : "—"}
          </span>
          <button
            type="button"
            className="h-[40px] rounded-xl border border-line bg-panel px-3 text-xs font-bold text-ink transition hover:bg-raised active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
            disabled={lines.length === 0 || !canHold}
            onClick={onHold}
            title="Hold this bill — shared with this shop's counters (Alt+G)"
          >
            Hold
          </button>
          {/* (173, Candela C5) Return — opens the Sales Return
              panel (today's bills), where each bill offers a
              line return with a reason. The reason lives in the
              return form, not here. */}
          <button
            type="button"
            className="h-[40px] rounded-xl border border-line bg-raised px-3 text-xs font-bold text-ink hover:bg-panel"
            disabled={!canReturn} onClick={() => openReturnPanel()}
            title="Return items from a completed bill (with reason)"
          >
            Return
          </button>
          {/* (Dec 2, owner add-on) Trailing spacer: absorbs the
              rail-side width so the name readout above ends at
              the grid's DISC column and Hold/Return sit right
              after it (see entrySpacerWidth). */}
          <div
            aria-hidden="true"
            className="min-w-0 shrink"
            style={{ width: entrySpacerWidth }}
          />
        </form>
        {/* Name matches — the entry field's own lookup
            (≥2 chars). Not a catalog: it only appears while
            typing, shows at most 8, and picking one SELECTS it
            (the flow continues in Qty). Hidden once an item is
            selected. */}
        {/* (Dec 14, owner: code likhne se item foran ana chahye)
            An exact code match shows as a visible row the moment
            it resolves — before this the exact match rendered
            nothing at all (no dropdown, readout only after a
            pick), so a typed code looked like it had not loaded
            until Enter. Enter/click adds exactly as before. */}
        {!entryPick &&
          entryMatch &&
          (() => {
            const unit =
              entryMatch.units.find(
                (u) => u.barcode === (entryMatchInfo?.code ?? search.trim()),
              ) ?? null;
            const grossPrice = priceFor(entryMatch, unit, 1).unitPricePaisa;
            const saving =
              rateMode === "wholesale"
                ? 0
                : defaultDiscountUnitSavingPaisa(
                    grossPrice,
                    defaultDiscountValueFromPayload(entryMatch.default_discount),
                    unit?.factor_to_base ?? 1,
                  );
            const displayName =
              unit && unit.unit_name && unit.unit_name !== entryMatch.name
                ? unit.unit_name
                : entryMatch.name;
            return (
              <ul
                id="classic-entry-exact"
                role="listbox"
                aria-label="Exact code match"
                className="absolute inset-x-4 top-full z-30 mt-1 overflow-hidden rounded-[5px] border border-line bg-panel shadow-xl"
              >
                <li role="option" aria-selected="true">
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 bg-sky-500/[0.12] px-2 py-1.5 text-left text-xs"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      resolveEntryText();
                    }}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-ink">
                        {displayName}
                      </span>
                      <span className="block font-mono text-[11px] text-muted">
                        {search.trim()}
                      </span>
                    </span>
                    <span className="tnum shrink-0 text-right">
                      <span className="block text-xs font-bold text-ink">
                        {formatPaisa(grossPrice - saving)}
                      </span>
                      {saving > 0 && (
                        <span className="block text-[10px] font-semibold text-emerald-400">
                          −{formatPaisa(saving)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              </ul>
            );
          })()}
        {!entryPick && nameMatches.length > 0 && (
          <ul
            id="classic-entry-matches"
            role="listbox"
            aria-label="Matching items"
            className="absolute inset-x-4 top-full z-30 mt-1 overflow-hidden rounded-[5px] border border-line bg-panel shadow-xl"
          >
            {nameMatches.map((p, i) => {
              // (owner Dec 6) The dropdown price is what the
              // customer pays for one piece — net of the item's
              // Default Discount, with the saving shown small.
              const grossPrice = priceFor(p, null, 1).unitPricePaisa;
              const saving =
                rateMode === "wholesale"
                  ? 0
                  : defaultDiscountUnitSavingPaisa(
                      grossPrice,
                      defaultDiscountValueFromPayload(p.default_discount),
                    );
              return (
              <li key={p.id ?? p.sku ?? p.name} role="option" aria-selected={i === highlight}>
                <button
                  type="button"
                  className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs ${
                    i === highlight ? "bg-sky-500/[0.12]" : "hover:bg-raised"
                  }`}
                  onMouseDown={(e) => {
                    // MouseDown fires before the input blurs, so
                    // the pick lands before the dropdown closes.
                    // A pick SELECTS the item (Dec 2, Candela
                    // flow) and moves focus to Qty.
                    e.preventDefault();
                    pickEntry(p, null, entryCodeFor(p));
                  }}
                  onMouseEnter={() => setHighlight(i)}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-ink">
                      {p.name}
                    </span>
                    <span className="block font-mono text-[11px] text-muted">
                      {(() => { const q = search.trim().toLowerCase(); const u = p.units?.find((x) => x.barcode?.toLowerCase() === q || x.unit_name.toLowerCase().includes(q)); return u?.barcode ?? p.barcode ?? p.sku; })()}
                    </span>
                  </span>
                  <span className="tnum shrink-0 text-right">
                    <span className="block text-xs font-bold text-ink">
                      {formatPaisa(grossPrice - saving)}
                    </span>
                    {saving > 0 && (
                      <span className="block text-[10px] font-semibold text-emerald-400">
                        −{formatPaisa(saving)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
              );
            })}
          </ul>
        )}
        {search.trim().length >= 2 &&
          !entryMatch &&
          nameMatches.length === 0 && (
            <p className="mt-1.5 text-xs text-muted">
              {searchPending
                ? "Searching…"
                : `No items match “${search.trim()}” — check the spelling or try a code.`}
            </p>
          )}
      </section>

      {(errorMsg || notice || entryError) && (
        <div
          className={`flex items-start justify-between gap-2 rounded-[5px] border px-3 py-1 text-xs ${
            errorMsg || entryError
              ? "border-red-500/30 bg-red-500/[0.06] text-red-200"
              : "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200"
          }`}
          role={errorMsg || entryError ? "alert" : "status"}
        >
          <span className="min-w-0 flex-1">
            {errorMsg ?? entryError ?? notice}
          </span>
          {/* × (owner Nov 22 notice; owner Dec 3 — EVERY bar
              carries a cross, errors included): one tap closes
              this bar instance. Notices also auto-dismiss after
              8s (timer in CounterApp). Dismissing changes no
              state — a fresh error/notice shows again. */}
          <button
            type="button"
            onClick={() => {
              if (errorMsg) onDismissError?.();
              else if (entryError) setEntryError(null);
              else onDismissNotice();
            }}
            aria-label="Dismiss message"
            title="Dismiss"
            className={`shrink-0 rounded-md px-1 text-sm leading-none transition ${
              errorMsg || entryError
                ? "text-red-200/70 hover:bg-red-500/10 hover:text-red-200"
                : "text-emerald-200/70 hover:bg-emerald-500/10 hover:text-emerald-200"
            }`}
          >
            ×
          </button>
        </div>
      )}

      {/* Middle: bill grid + right rail */}
      <div ref={railRowRef} className="flex min-h-0 flex-1 gap-3">
        <section
          className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[5px] bg-inset/40"
          aria-label="Current bill"
        >
          <div
            className="grid items-center gap-1 border-b border-line2 bg-inset px-2 py-1"
            style={{ gridTemplateColumns }}
            aria-hidden="true"
          >
            {visibleColumns.map((c) => (
              <span
                key={c.id}
                // (Dec 2 ~22:43) The Delete header is visually
                // hidden: "DELETE" at 10px needs ~40px but the
                // × column is 28px, so it rendered as a broken
                // "DE..." at the grid's right edge (owner
                // screenshot). The × button needs no label;
                // the label stays in GRID_COLUMNS for the
                // Columns chooser / tests.
                className={
                  c.id === "delete"
                    ? "sr-only"
                    : `truncate whitespace-nowrap text-[10px] font-bold uppercase tracking-[0.02em] text-muted ${
                        c.alignRight ? "text-right" : ""
                      } ${c.id === "name" ? "pl-1" : ""}`
                }
              >
                {c.label}
              </span>
            ))}
          </div>
          <div
            ref={billGridRef}
            className="min-h-0 flex-1 overflow-y-auto"
            role="grid"
            aria-label="Bill lines — Up/Down moves the selection"
          >
            {lines.length === 0 && returnLines.length === 0 ? (
              <p className="px-4 py-8 text-sm text-muted">
                No items yet. Scan a barcode, type a code, or search by name above.
              </p>
            ) : (
              <>
              {lines.map((line, lineIndex) => {
                const step = qtyStepForBaseUnit(line.baseUnit);
                const product = productById.get(line.productId);
                const code = lineDisplayCode(product, line.unitId);
                // (194, owner Dec 3) The line's scheme /
                // Default-Discount saving — the grid DISC shows
                // manual + scheme and TOTAL is fully net, the
                // Candela way (RATE 340, DISC 40, TOTAL 300).
                // lineMoney itself is untouched (rail figures
                // derive from it as before).
                // (owner Dec 6 ~17:18) A RETURN line carries its
                // Default-Discount saving too (the overlay in
                // CounterApp): DISC shows it and TOTAL is
                // −(net × |qty|) — the saving ADDS back to the
                // negative total, and the manual Dis% magnitude
                // (lineMoney carries it negative on a return
                // line) joins the DISC figure. abs is identity
                // on a sale line.
                const schemeDiscPaisa =
                  lineSchemeDiscountsPaisa[lineIndex] ?? 0;
                const netTotal =
                  (lineMoney[lineIndex]?.totalPaisa ??
                    computeLineTotalPaisa(line.unitPricePaisa, line.qty)) +
                  (line.qty < 0 ? schemeDiscPaisa : -schemeDiscPaisa);
                // U.Dist (Candela): per-unit discount amount on
                // this line — the line's discount paisa spread
                // over its quantity. Typeable since Dec 1 (T3):
                // typing rupees-per-unit sets the line discount
                // (U.Dist × qty) through onSetLineUnitDiscount.
                const lineDiscPaisa =
                  Math.abs(lineMoney[lineIndex]?.discountPaisa ?? 0) +
                  schemeDiscPaisa;
                const unitDiscPaisa =
                  line.qty !== 0 && lineDiscPaisa > 0
                    ? lineDiscPaisa / Math.abs(line.qty)
                    : 0;
                const selected = selectedLineKey === line.key;
                // (Dec 3, owner order) A negative-qty line is a
                // RETURN line on this bill — red row, red
                // figures, the T6 return rows' treatment.
                const isReturn = line.qty < 0;
                return (
                  <div
                    key={line.key}
                    data-line-key={line.key}
                    role="row"
                    aria-selected={selected}
                    onClick={() => onSelectLine(line.key)}
                    className={`grid am-row-in cursor-pointer items-center gap-1 border-b border-line px-2 py-0 ${
                      selected
                        ? "bg-sky-500/[0.07]"
                        : isReturn
                          ? "bg-red-500/[0.04] hover:bg-red-500/[0.07]"
                          : lineIndex % 2 === 1
                            ? "bg-inset/40 hover:bg-raised/60"
                            : "hover:bg-raised/60"
                    }`}
                    style={{ gridTemplateColumns }}
                  >
                    {/* (188, Candela D3/I3) SP Code — the line's own
                        salesperson. Empty = the bill-level
                        salesperson (the header strip picker). The
                        select stops propagation so opening it never
                        re-selects the row (the Unit picker's rule). */}
                    {itemWiseSalesperson && (
                      <select
                        className="h-[22px] w-full min-w-0 rounded-lg border border-line bg-panel px-1 text-xs font-semibold text-ink outline-none"
                        value={line.salespersonId ?? ""}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          onSetLineSalesperson?.(line.key, e.target.value || null)
                        }
                        aria-label={`Salesperson for ${line.name}`}
                        title="Salesperson for this line (blank = bill salesperson)"
                      >
                        <option value="">—</option>
                        {salespersons
                          .filter((s) => s.is_active)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.code ?? s.name}
                            </option>
                          ))}
                      </select>
                    )}
                    <span className="tnum text-xs text-muted">
                      {lineIndex + 1}
                    </span>
                    {/* (Dec 1 ~21:30, owner: code glued to the
                        name) pl-1 keeps clear air before the
                        name; (Dec 2) Item ID now sits after
                        Total, so this is just the name's inset. */}
                    <span className="min-w-0 pl-1">
                      {/* (Nov 30, owner order) Desktop-app rows:
                          single-line name, no Stock sub-line — the
                          stock figure lives in the rail / Check
                          Price, not as a second line per row. */}
                      <span className="block truncate text-sm font-semibold leading-[18px] text-ink">
                        {line.name}
                        {line.parentName && (
                          <span className="ml-1.5 rounded-[5px] bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-300">
                            Child of {line.parentName}
                          </span>
                        )}
                        {isReturn && (
                          <span className="ml-1.5 rounded-[5px] bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                            Return
                          </span>
                        )}
                        {line.isTierPrice && (
                          <span className="ml-1.5 rounded-[5px] bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-300">
                            Tier price
                          </span>
                        )}
                        {/* (Dec 2) This line's scheme discount —
                            the Default Discount / promotion saving
                            on THIS item, beside the item itself. */}
                        {(lineSchemeDiscountsPaisa[lineIndex] ?? 0) > 0 && (
                          <span
                            className="ml-1.5 rounded-[5px] bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-300"
                            title="Scheme discount on this line"
                          >
                            Discount −{formatPaisa(lineSchemeDiscountsPaisa[lineIndex])}
                          </span>
                        )}
                        {line.fromScale && (
                          <span className="ml-1.5 rounded-[5px] bg-sky-500/15 px-1.5 py-px text-[10px] font-bold text-sky-300">
                            Scale
                          </span>
                        )}
                        {/* (170, Candela C2) Flag tags on the line. */}
                        {product?.not_for_discount === true && (
                          <span className="ml-1.5 rounded-[5px] bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                            No discount
                          </span>
                        )}
                        {product?.floating_price === true &&
                          line.priceOverridePaisa === null && (
                            <span className="ml-1.5 rounded-[5px] bg-amber-500/15 px-1.5 py-px text-[10px] font-bold text-amber-300">
                              Set price
                            </span>
                          )}
                        {/* (190, Candela J19) Batch details for the
                            selected line's product — read-only
                            popup, CounterApp owns it. */}
                        {selected && onShowBatches && (
                          <button
                            type="button"
                            className="ml-1.5 rounded-[5px] bg-sky-500/15 px-1.5 py-px text-[10px] font-bold text-sky-300 hover:bg-sky-500/25"
                            onClick={(e) => {
                              e.stopPropagation();
                              onShowBatches(line.productId);
                            }}
                            title="Batch details for this product at this branch"
                          >
                            Batches
                          </button>
                        )}
                      </span>
                      {/* (Dec 2 ~22:29, owner) The F6 cost readout
                          no longer sits under every item name —
                          the selected line's unit cost shows below
                          Balance in the rail, digits only. */}
                    </span>
                    {/* Unit (T1): a product with pack units gets a
                        picker — changing it re-expresses the line
                        at the same base quantity (onSetLineUnit).
                        Products without units keep the plain
                        readout. The select stops propagation so
                        opening it never re-selects the row. */}
                    {!hiddenCols.has("unit") &&
                      (product && product.units.length > 0 && onSetLineUnit ? (
                        <select
                          className="h-[22px] w-full min-w-0 rounded-lg border border-line bg-panel px-1 text-xs font-semibold text-ink outline-none"
                          value={line.unitId ?? ""}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            onSetLineUnit(line.key, e.target.value || null)
                          }
                          aria-label={`Unit for ${line.name}`}
                          title="Change unit — quantity converts, stock stays in base units"
                        >
                          <option value="">{retailUnitLabel(product.base_unit)}</option>
                          {product.units.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.unit_name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="truncate text-xs text-muted">
                          {line.unitName || "—"}
                        </span>
                      ))}
                    <label className="flex justify-end">
                      <span className="sr-only">Price in rupees</span>
                      <input
                        className="tnum h-[22px] w-full rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none disabled:opacity-40"
                        type="text"
                        inputMode="decimal"
                        value={String(
                          (line.priceOverridePaisa ?? line.unitPricePaisa) / 100,
                        )}
                        onChange={(e) =>
                          onSetLinePriceOverride(line.key, e.target.value)
                        }
                        aria-label={`Price in rupees for ${line.name}`}
                        title={
                          product?.allow_price_change === false &&
                          product?.floating_price !== true
                            ? "This product does not allow a price change"
                            : !canEditPrice && product?.floating_price !== true
                              ? "Price changes are not allowed for cashiers — ask a supervisor"
                              : undefined
                        }
                        disabled={
                          (product?.allow_price_change === false || !canEditPrice) &&
                          product?.floating_price !== true
                        }
                      />
                    </label>
                    <GridQtyInput
                      qty={line.qty}
                      onQty={(n) => onSetLineQty(line.key, n)}
                      ariaLabel={`Quantity for ${line.name}`}
                      onEnter={() => entryRef.current?.focus()}
                      allowNegative
                    />
                    {/* Disc (Dec 2, Candela grid columns): the
                        line's discount AMOUNT in rupees — the
                        typed total converts to the line's
                        discount percent (the percent the server
                        recomputes from). Per-unit entry stays in
                        U.Dist, percent entry in Disc % (both in
                        the Columns chooser, off by default).
                        (194, owner Dec 3) The figure shown is the
                        TOTAL line discount (manual + scheme /
                        Default Discount); typing sets that total
                        — the manual slice is what remains after
                        the scheme slice, never below 0. Clearing
                        removes only the manual slice (the scheme
                        saving still shows). */}
                    <label className="flex justify-end">
                      <span className="sr-only">Discount in rupees</span>
                      <LineDiscountAmountInput
                        lineDiscPaisa={lineDiscPaisa}
                        onInput={(input) => {
                          const trimmed = input.trim();
                          if (trimmed === "") {
                            return onSetLineDiscountPercent(line.key, "");
                          }
                          const paisa = rupeesToPaisa(trimmed);
                          const grossPaisa =
                            (line.priceOverridePaisa ?? line.unitPricePaisa) *
                            line.qty;
                          if (paisa === null || paisa < 0 || grossPaisa <= 0)
                            return false;
                          const pct = Math.min(
                            (paisa / grossPaisa) * 100,
                            100,
                          );
                          return onSetLineDiscountPercent(line.key, String(pct));
                        }}
                        ariaLabel={`Discount in rupees for ${line.name}`}
                        title={
                          product?.not_for_discount === true
                            ? "No discount on this product"
                            : "Discount on this line in rupees — empty means no discount"
                        }
                        disabled={product?.not_for_discount === true || !canDiscount}
                        className="tnum h-[22px] w-full rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none disabled:opacity-40"
                      />
                    </label>
                    {!hiddenCols.has("udist") && (
                      <label className="flex justify-end">
                        <span className="sr-only">Unit discount in rupees</span>
                        <UnitDiscountInput
                          unitDiscPaisa={unitDiscPaisa}
                          onInput={(input) =>
                            onSetLineUnitDiscount?.(line.key, input)
                          }
                          ariaLabel={`Unit discount in rupees for ${line.name}`}
                          title={
                            product?.not_for_discount === true
                              ? "No discount on this product"
                              : "Discount per unit in rupees — the line discount becomes U.Dist × qty"
                          }
                          disabled={product?.not_for_discount === true || !canDiscount}
                          className="tnum h-[22px] w-full rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none disabled:opacity-40"
                        />
                      </label>
                    )}
                    {!hiddenCols.has("discount") && (
                      <label className="flex justify-end">
                        <span className="sr-only">Discount percent</span>
                        <LineDiscountPercentInput
                          className="tnum h-[22px] w-full rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none disabled:opacity-40"
                          totalPercent={totalDiscountPercent({
                            lineDiscPaisa: lineDiscPaisa,
                            unitPricePaisa:
                              line.priceOverridePaisa ?? line.unitPricePaisa,
                            qty: line.qty,
                          })}
                          onInput={(input) =>
                            onSetLineDiscountPercent(line.key, input)
                          }
                          ariaLabel={`Discount percent for ${line.name}`}
                          placeholder="0"
                          title={
                            product?.not_for_discount === true
                              ? "No discount on this product"
                              : undefined
                          }
                          disabled={product?.not_for_discount === true || !canDiscount}
                        />
                      </label>
                    )}
                    <span
                      className={`tnum whitespace-nowrap text-right text-sm font-bold ${
                        isReturn ? "text-red-300" : "text-ink"
                      }`}
                    >
                      {formatPaisa(netTotal)}
                    </span>
                    {/* Item ID (Dec 2, Candela grid columns): the
                        old Product Code, after Total like the
                        owner's Candela photo; off by default,
                        on from the Columns chooser. (Dec 2
                        ~22:43) Right-aligned like the other
                        numeric columns with pr-2 air before the
                        × — the left-aligned code read glued to
                        Total's value ("Rs 560 10008"). */}
                    {!hiddenCols.has("code") && (
                      <span
                        className="truncate pr-2 text-right font-mono text-[11px] text-muted"
                        title={code}
                      >
                        {code}
                      </span>
                    )}
                    <button
                      type="button"
                      className="grid h-6 w-6 place-items-center rounded-[5px] text-lg leading-none text-muted transition hover:bg-red-500/10 hover:text-red-300"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetLineQty(line.key, 0);
                      }}
                      aria-label={`Remove ${line.name} from the bill`}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
              {/* (189, Candela completion T6) Return lines riding
                  this bill — negative rows after the sale rows:
                  the goods come back, their value comes off the
                  total. The rate is the original line's (read
                  only — a return refunds what was paid); qty
                  edits clamp to what is still returnable; ×
                  removes the line. */}
              {returnLines.map((rl, ri) => (
                <div
                  key={rl.key}
                  role="row"
                  className="grid items-center gap-1 border-b border-line bg-red-500/[0.04] px-2 py-0"
                  style={{ gridTemplateColumns }}
                >
                  {itemWiseSalesperson && <span />}
                  <span className="tnum text-xs text-muted">
                    {lines.length + ri + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold leading-[18px] text-ink">
                      {rl.name}
                      <span className="ml-1.5 rounded-[5px] bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                        Return
                      </span>
                    </span>
                  </span>
                  {!hiddenCols.has("unit") && (
                    <span className="truncate text-xs text-muted">
                      {rl.unitName || "—"}
                    </span>
                  )}
                  <span className="tnum whitespace-nowrap text-right text-sm font-semibold text-ink2">
                    {formatPaisa(rl.unitPricePaisa, "")}
                  </span>
                  <GridQtyInput
                    qty={rl.qty}
                    onQty={(n) => onSetReturnLineQty?.(rl.key, n)}
                    ariaLabel={`Return quantity for ${rl.name}`}
                  />
                  {/* Disc (Dec 2): a return line carries no
                      discount — empty cell keeps the grid aligned. */}
                  <span />
                  {!hiddenCols.has("udist") && <span />}
                  {!hiddenCols.has("discount") && <span />}
                  <span className="tnum whitespace-nowrap text-right text-sm font-bold text-red-300">
                    −{formatPaisa(returnLineAmounts[ri] ?? 0)}
                  </span>
                  {!hiddenCols.has("code") && <span />}
                  <button
                    type="button"
                    className="grid h-6 w-6 place-items-center rounded-[5px] text-lg leading-none text-muted transition hover:bg-red-500/10 hover:text-red-300"
                    onClick={() => onRemoveReturnLine?.(rl.key)}
                    aria-label={`Remove return of ${rl.name} from the bill`}
                  >
                    ×
                  </button>
                </div>
              ))}
              </>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-line bg-inset px-3 py-1.5 text-sm">
            <span className="flex items-center gap-2">
              <span className="text-muted">
                {lines.length} line{lines.length === 1 ? "" : "s"} ·{" "}
                {formatBillQty(totalUnits)} units
                {/* Grid footer totals (Dec 1, Candela completion
                    T3): the summed line discounts beside the
                    qty sum — shown only when a discount exists,
                    so the quiet footer stays quiet. */}
                {lineDiscountPaisa > 0 && (
                  <>
                    {" · Discount "}
                    <span className="tnum font-semibold text-ink">
                      {formatPaisa(lineDiscountPaisa)}
                    </span>
                  </>
                )}
              </span>
              <button
                type="button"
                className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-bold text-muted transition hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                disabled={lines.length === 0}
                onClick={onClearBill}
                title="Clear the bill — lines and discount go, the attached customer stays"
              >
                Clear (Ctrl + D)
              </button>
              {/* Grid Settings (Dec 1, Candela completion T3):
                  show/hide the optional columns — remembered
                  on this device. */}
              <button
                type="button"
                className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-bold text-muted transition hover:bg-raised hover:text-ink"
                onClick={() => setColumnsOpen(true)}
                aria-pressed={columnsOpen}
                title="Choose which grid columns to show"
              >
                Columns
              </button>
            </span>
            {/* (Dec 1, owner: the total repeated 4x) No footer
                total here — the rail's NET TOTAL is THE total
                (the Cash button carries the same amount for the
                pay action); this line only duplicated it. */}
          </div>
        </section>

        {/* Rail splitter (owner report Nov 22): a visible drag
            handle between the bill grid and the totals rail — drag
            with the mouse to make the rail narrower/wider (grid
            takes the rest), double-click to reset to the 400px
            default. The grip bar + col-resize cursor are the
            affordance; the width persists per device. Keyboard:
            Left/Right arrows resize 10px, Home resets. */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize totals panel — drag to change width, double-click to reset"
          aria-valuenow={railWidth}
          aria-valuemin={RAIL_WIDTH_MIN}
          aria-valuemax={RAIL_WIDTH_MAX}
          title="Drag to resize the totals panel — double-click to reset"
          tabIndex={0}
          onMouseDown={startRailDrag}
          onDoubleClick={resetRailWidth}
          onKeyDown={onRailSplitterKeyDown}
          className={`group flex w-[10px] shrink-0 cursor-col-resize items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
            railDragging ? "bg-emerald-500/10" : ""
          }`}
        >
          <span
            className={`h-16 w-1 rounded-full transition ${
              railDragging
                ? "bg-emerald-400"
                : "bg-line group-hover:bg-emerald-400 group-focus-visible:bg-emerald-400"
            }`}
          />
        </div>

        {/* Right rail — Candela order (C1): one-line stock
            summary + totals (Gross → Customer Disc → Receipt
            Disc → Net Gross → Adjustment slot → Sales Tax →
            Net Total big → Cash/Change); the Pay row pins to
            the rail BOTTOM (Dec 2 ~15:11, owner: "cash split
            wala button nechy e achaa lg raha tha jaha phly
            tha" — supersedes the Dec 2 spacing redesign's
            top-anchored block): the scroll area stretches
            (flex-1) with the totals at the top, spare panel
            height falls between Balance and the buttons, and
            the Pay row (mt-auto, outside the scroll area)
            stays visible in every state.
            Payment chips, comments,
            print controls and the holding strip live in the
            bottom strip under the grid (Candela's bottom
            strip), not in the rail — together with the
            two-row header, the one-row entry and the tightened
            rail rows, that is what makes the rail fit
            1366×768 with no scrolling (the bottom strip alone
            did NOT fit it — staging Nov 21). The scroll
            container stays only as a safety net for
            conditional rows (loyalty / scheme / scale). */}
        <aside
          style={{ width: railWidth }}
          className={`flex shrink-0 flex-col gap-0 overflow-hidden rounded-[5px] bg-inset/40 px-4 pb-1 ${
            // (Dec 3, owner: "split ko asy set kro scrolling na
            // ay") With the split open the rail tightens a hair
            // (top padding, stat gaps, totals row pitch) so the
            // whole rail fits without scrolling at 1280×720 too;
            // closed-split spacing is untouched.
            splitOpen ? "pt-0.5" : "pt-1"
          }`}
          aria-label="Totals and payment"
        >
          {/* (Dec 2 ~15:11, owner order — "cash split wala button
              nechy e achaa lg raha tha jaha phly tha") flex-1 is
              back: the scroll area stretches so the Pay row pins
              to the rail BOTTOM (the rail-premium position). The
              Dec 2 spacing redesign's top-anchored unit is
              superseded by this order; min-h-0 + overflow-y-auto
              keep the totals shrinking/scrolling internally when
              conditional rows (loyalty / coupon / scheme /
              returns) make the block taller than the rail. */}
          <div className="flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto">
          {/* (Dec 2 ~22:14, owner order — "inka dakho or apna
              dakho" + "side cart k design ka b khyal rkhna")
              Candela's rail top, in Candela's own order: the
              three ticks (Allowed / % Age Allowed / Print
              Balance) in their own row at the top, then the
              selected item's name, then the five stock fields
              as proper label + value boxes (On Hand Qty,
              MultiSum Qty, MultiSum Price, Pieces / Carton,
              Items Disc) in a compact two-column grid —
              replacing the one-line summary. One type scale
              (12px), one value-box style, air between every row
              (nothing glued); the density is Candela's so the
              taller rail still fits 1366×768 + 1280×720 with
              no scrolling (the totals below run the same
              compact pitch). The ⟲ at the name row's right end
              resets the rail width to the 400px default (same
              as double-clicking the splitter). MultiSum maths +
              the red On Hand flag are the existing ones,
              untouched.
              (Dec 3 ~01:34, owner: "side cart m dakho jura jura
              sa feel na ho hmy premium look chahye") Premium
              spacing pass on the wider default rail: ticks/name
              rows 22/20px, field boxes wider (72px) with air
              (px-2.5 py-0.5, gap-x-4 gap-y-0.5), air above the
              totals group (mt-1) and around Cash Paid/figures;
              funded by the one-line Pay row below (Print + Split
              + Cash in one line saves ~12px) so the no-scroll
              fit at 1366×768 + 1280×720 still holds. */}
          <div className="space-y-0.5">
            <div className="flex min-h-[22px] flex-wrap items-center gap-x-4 gap-y-0.5">
              {/* (Dec 3, Candela per-bill ticks) All three ticks
                  are bill-level and tickable on any bill —
                  Walking Customer included. "Allowed" gates
                  this bill's credit path only; it writes
                  nothing to the customer record. */}
              <label
                className={`flex items-center gap-1.5 text-xs font-semibold text-muted ${
                  !onCreditAllowedChange ? "opacity-50" : ""
                }`}
                title="Allow this bill to be sold on credit"
              >
                <input
                  type="checkbox"
                  className="disabled:cursor-not-allowed"
                  checked={creditAllowed}
                  disabled={!onCreditAllowedChange}
                  onChange={(e) => onCreditAllowedChange?.(e.target.checked)}
                  aria-label="Allowed (this bill may be sold on credit)"
                />
                Allowed
              </label>
              <label
                className={`flex items-center gap-1.5 text-xs font-semibold text-muted ${
                  !onCustomerDiscountAllowedChange ? "opacity-50" : ""
                }`}
                title="Percentage discounts (customer % and Receipt Disc %) apply to this bill"
              >
                <input
                  type="checkbox"
                  className="disabled:cursor-not-allowed"
                  checked={customerDiscountAllowed}
                  disabled={!onCustomerDiscountAllowedChange}
                  onChange={(e) =>
                    onCustomerDiscountAllowedChange?.(e.target.checked)
                  }
                  aria-label="% Age Allowed (percentage discounts apply to this bill)"
                />
                % Age Allowed
              </label>
              <label
                className={`flex items-center gap-1.5 text-xs font-semibold text-muted ${
                  !onPrintBalanceChange ? "opacity-50" : ""
                }`}
                title="Print the customer's balance (Outstanding Balance / Balance on Credit) on the slip"
              >
                <input
                  type="checkbox"
                  className="disabled:cursor-not-allowed"
                  checked={printBalance}
                  disabled={!onPrintBalanceChange}
                  onChange={(e) => onPrintBalanceChange?.(e.target.checked)}
                  aria-label="Print Balance (print the customer's balance on the slip)"
                />
                Print Balance
              </label>
            </div>
            <div
              className={`flex items-center justify-between gap-2 ${
                splitOpen ? "min-h-[18px]" : "min-h-[20px]"
              }`}
            >
              <p
                className="min-w-0 flex-1 truncate text-xs font-semibold text-ink"
                title={selectedProduct ? selectedProduct.name : "No item selected"}
              >
                {selectedProduct ? (
                  selectedProduct.name
                ) : (
                  <span className="font-normal text-faint">No item selected</span>
                )}
              </p>
              <button
                type="button"
                onClick={resetRailWidth}
                aria-label="Reset totals panel width"
                title="Reset totals panel width to default (400px)"
                className="shrink-0 rounded-md px-1 text-sm leading-none text-muted transition hover:bg-raised hover:text-ink"
              >
                ⟲
              </button>
            </div>
            <dl
              className={`grid grid-cols-2 gap-x-4 ${
                splitOpen ? "gap-y-0" : "gap-y-0.5"
              }`}
            >
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">On Hand Qty</dt>
                <dd
                  className={`tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold ${
                    selectedProduct &&
                    (selectedProduct.stock_qty < 0 || selectedShort)
                      ? "text-red-300"
                      : "text-ink"
                  }`}
                  title={
                    selectedProduct
                      ? `${selectedProduct.name} — On Hand ${formatBillQty(selectedProduct.stock_qty)}`
                      : "No item selected"
                  }
                >
                  {selectedProduct
                    ? formatBillQty(selectedProduct.stock_qty)
                    : "—"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">MultiSum Qty</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title={
                    multiSum && multiSum.lineCount >= 2 && selectedProduct
                      ? `${selectedProduct.name} — MultiSum Qty ${formatBillQty(multiSum.baseQty)} ${selectedProduct.base_unit} (${multiSum.lineCount} lines)`
                      : "The selected item's combined quantity when it is on 2+ bill lines"
                  }
                >
                  {multiSum && multiSum.lineCount >= 2 && selectedProduct
                    ? `${formatBillQty(multiSum.baseQty)} ${selectedProduct.base_unit}`
                    : "0"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">MultiSum Price</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title={
                    multiSum && multiSum.lineCount >= 2 && selectedProduct
                      ? `${selectedProduct.name} — MultiSum Price ${formatPaisa(multiSum.totalPaisa)} (${multiSum.lineCount} lines)`
                      : "The selected item's combined price when it is on 2+ bill lines"
                  }
                >
                  {multiSum && multiSum.lineCount >= 2
                    ? formatPaisa(multiSum.totalPaisa)
                    : formatPaisa(0)}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">Pieces / Carton</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title={
                    selectedProduct
                      ? `${selectedProduct.name} — ${piecesPerCarton} pieces per ${cartonUnit ? cartonUnit.unit_name : "carton"}`
                      : "No item selected"
                  }
                >
                  {selectedProduct
                    ? `${piecesPerCarton}${cartonUnit ? ` / ${cartonUnit.unit_name}` : ""}`
                    : "—"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">Items Disc</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title="The selected item's discount on this line (line discount + product discount)"
                >
                  {formatPaisa(selectedLineDiscPaisa)}
                </dd>
              </div>
            </dl>
          </div>

          {/* Totals rows — de-congested ROUND 3 (owner report Nov 22,
              live screenshot Rs 182,150): round 2's 2px gaps were too
              subtle — the rows still sat at ~20px pitch. Every totals
              row is now min-h-[34px] with its content vertically
              (rail polish Nov 29 ~05:16: 32 -> 34px pitch)
              centred (12px text kept, so the air is padding, not
              font), and a 1px hairline separates the groups:
              (Gross / Customer Disc / Receipt Disc) | (Net Gross /
              Adjustment / Sales Tax) | NET TOTAL band | (Cash
              Paid / Balance). The hairlines cost 0px — border-box
              inside the 30px rows. The NET TOTAL band keeps its
              28px number with 6px vertical padding (40px band —
              round 3's 14px padding made it 56px and broke the
              fit); Receipt Disc inputs are h-7 (28px), each >= 64px
              wide; Cash Paid is h-7 (28px, was h-8); Balance holds
              the same 30px pitch. ROUND 4 height funding: the root
              must fit INSIDE its 656px overflow-hidden parent, so
              the rail's height is funded from within — parent
              8rem -> 7rem (+16px), root gaps 4px -> 2px, header /
              bill-header / entry / strip / function-bar paddings
              tightened, NET TOTAL band 56 -> 40px, Cash Paid 32 ->
              30px, scale box 32 -> 30px, buttons divider pt-2 ->
              pt-1. The C1 fit (overBy 0 at 1366 + 1280) is re-proved
              by the drive, not by this comment.
              DECONGEST (owner Nov 29 ~03:48–03:49: "abe b filed
              conjuusted c hai" + "ye cart b text jura jura sa h
              professional ni lg raga"): rows 30 -> 32px pitch,
              dl leading 18 -> 20px, rail padding p-1 -> p-1.5, a
              hairline now also separates Receipt Disc from the
              totals group above it, Receipt Disc / Adjustment /
              Cash Paid inputs h-7 -> h-8 and wider. The header
              strip + entry row gained air in the same pass (32px
              entry controls, wider gaps); the height is funded
              from the header strip (row 1 unwraps at 1280),
              section paddings and the root gaps — measured on
              staging: the first pass left the rail scrolling
              40-60px, the funding trim brought it back to
              overBy 0. The C1 fit (overBy 0, function bar
              painted, 1366 + 1280, both themes) is re-measured
              by the drive.
              RAIL POLISH (owner Nov 29 ~05:16, live screenshot of
              the decongested rail: "side cart abe b wesy ka wesa
              h text left right top jura jura sa lg raha conjusted
              sa ajeeb sa lg raha cart ka design ka ab b mzaa ni
              aya look ni h professional"): the rail's p-1 (4px)
              padding left every label hugging the left edge and
              every value/input hugging the right. The aside now
              carries px-4 (16px) + pt-3 (12px) + pb-2, rows
              32 -> 34px pitch, rail inputs h-8 -> h-9, the NET
              TOTAL band py-[6px] -> py-2 (28px number kept).
              Height funded from within (measured on staging,
              slack was 0): parent 7rem -> 6.5rem (+8px, wrapper
              still ends inside the viewport), the five section
              containers py-0.5 -> py-0, bill-header gap-y-1 ->
              gap-y-0.5, switcher p-0.5 -> p-0, entry controls
              32 -> 30px, buttons divider pt-1.5 -> pt-1. The
              fit (overBy 0, function bar painted, 1366 + 1280,
              both themes) is re-measured by the drive. */}
          <dl
            className={`mt-1 border-t border-line text-xs leading-[20px] ${
              splitOpen ? "[&>div]:min-h-[26px]" : ""
            }`}
          >
            {/* (Dec 1, owner: the total still repeated 3x) Gross
                Total hides on a plain bill — gross == NET TOTAL
                with no discount between them, so the band below
                carries the figure alone (the Cash button keeps
                it: its job is "pay this"). With a discount it
                shows as the anchor. It carries no hairline of
                its own (the <dl> border-t opens group 1), so
                hiding it orphans no divider. */}
            {showGrossTotal && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="shrink-0 text-faint">Gross Total</dt>
                <dd className="tnum whitespace-nowrap font-semibold text-ink">
                  {formatPaisa(subtotal)}
                </dd>
              </div>
            )}
            {/* (Dec 2, owner: "side cart abe b achaa ni lg raha")
                Read-only zero rows no longer take a full row: the
                Customer Discount figure renders only when the
                attached customer's discount actually took money
                off. Input rows (Receipt Disc, Adjustment) always
                stay. Presentation only. */}
            {customerDiscPaisa > 0 && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt
                  className="shrink-0 text-faint"
                  title={
                    schemeNames.length > 0 || schemeFreeValuePaisa > 0
                      ? `Includes scheme savings${schemeNames.length > 0 ? `: ${schemeNames.join(", ")}` : ""}${schemeFreeValuePaisa > 0 ? ` · free items worth ${formatPaisa(schemeFreeValuePaisa)}` : ""}`
                      : "Line discounts + scheme savings + loyalty points value"
                  }
                >
                  Customer Discount
                </dt>
                <dd className="tnum whitespace-nowrap font-semibold text-emerald-300">
                  −{formatPaisa(customerDiscPaisa)}
                </dd>
              </div>
            )}
            {happyHoursNames.length > 0 && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="min-w-0 flex-1 truncate font-semibold text-amber-300" title={happyHoursNames.join(", ")}>
                  Happy Hours live: {happyHoursNames.join(", ")}
                </dt>
                <dd className="shrink-0 whitespace-nowrap font-semibold text-amber-300">ON</dd>
              </div>
            )}
            {schemeFreeLines.map((f, i) => (
              <div key={`${f.productId}-${i}`} className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="min-w-0 flex-1 truncate text-faint" title={f.schemeName ?? undefined}>
                  Free: {lines.find((l) => l.productId === f.productId)?.name ?? "Item"} × {f.qty}
                  {f.schemeName ? ` (${f.schemeName})` : ""}
                </dt>
                <dd className="shrink-0 whitespace-nowrap font-semibold text-emerald-300">FREE</dd>
              </div>
            ))}
            {loyaltyEnabled && selectedCustomer && (
              <>
                <div className="flex min-h-[30px] items-center justify-between gap-2">
                  <dt className="shrink-0 text-faint">Loyalty points balance</dt>
                  <dd className="tnum whitespace-nowrap font-semibold text-ink">
                    {loyaltyBalance === null ? "…" : `${loyaltyBalance} pts`}
                  </dd>
                </div>
                <div className="flex min-h-[30px] items-center justify-between gap-2 py-[2px]">
                  <dt className="shrink-0 text-faint">Redeem points</dt>
                  <dd>
                    <input
                      className="tnum h-8 w-[110px] rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none"
                      type="text"
                      inputMode="numeric"
                      placeholder="0"
                      value={redeemPoints}
                      onChange={(e) => onRedeemPointsChange?.(e.target.value)}
                      aria-label="Loyalty points to redeem"
                    />
                  </dd>
                </div>
                {redeemPaisa > 0 && (
                  <div className="flex min-h-[30px] items-center justify-between gap-2">
                    <dt className="shrink-0 text-faint">Points value</dt>
                    <dd className="tnum whitespace-nowrap font-semibold text-emerald-300">
                      −{formatPaisa(redeemPaisa)}
                    </dd>
                  </div>
                )}
              </>
            )}
            {/* (Dec 2 spacing redesign, owner: "chezain jur gai hn"
                — the 36px inputs filled their 34px rows edge to
                edge and the 6px gaps read glued) Input rows carry
                py-[2px] so every input has air above and below
                (Dec 2 ~22:14 Candela-fields fit pass: inputs
                h-9 -> h-8, rows 34 -> 30px pitch, so the taller
                rail still fits 1366/1280 with no scrolling); the
                Receipt Disc inputs sit 10px apart and shrink
                gracefully (min-w-0) at narrow rail widths instead
                of clipping the figure slot. */}
            <div className="flex min-h-[30px] items-center justify-between gap-2 border-t border-line py-[2px]">
              <dt className="shrink-0 text-faint">Receipt Disc</dt>
              {/* (Dec 2, owner: the computed "−Rs X" floated as
                  small green text beside the inputs) The figure
                  now sits in the rail's one figure column — a
                  reserved right-aligned slot styled like every
                  other figure ("−Rs X" emerald, "Rs 0" faint), so
                  the inputs never jump and the discount reads as
                  the row's figure, not a stray fragment. */}
              <dd className="flex min-w-0 items-center gap-2.5">
                <input
                  ref={discPercentRef}
                  className="tnum h-8 w-[72px] min-w-0 rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none disabled:opacity-50"
                  type="text"
                  inputMode="decimal"
                  placeholder="0%"
                  value={discountMode === "percent" ? discountInput : ""}
                  disabled={!customerDiscountAllowed}
                  onChange={(e) => {
                    if (!customerDiscountAllowed) return;
                    onDiscountModeChange("percent");
                    onDiscountInputChange(e.target.value);
                  }}
                  onKeyDown={railEnterNext(() => discRupeesRef.current)}
                  aria-label="Bill discount in percent"
                />
                <input
                  ref={discRupeesRef}
                  className="tnum h-8 w-[84px] min-w-0 rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none"
                  type="text"
                  inputMode="decimal"
                  placeholder="Rs 0"
                  value={discountMode === "rupees" ? discountInput : ""}
                  disabled={!canDiscount}
                  onChange={(e) => {
                    onDiscountModeChange("rupees");
                    onDiscountInputChange(e.target.value);
                  }}
                  onKeyDown={railEnterNext(() => adjustmentRef.current)}
                  aria-label="Bill discount in rupees"
                />
                <span
                  className={`tnum min-w-[64px] shrink-0 whitespace-nowrap text-right font-semibold ${
                    discountPaisa > 0 ? "text-emerald-300" : "text-faint"
                  }`}
                >
                  {discountPaisa > 0
                    ? `−${formatPaisa(discountPaisa)}`
                    : formatPaisa(0)}
                </span>
              </dd>
            </div>
            {/* (190, Candela completion T7 — Candela J24) Gift
                coupon: type the code, Apply, the preview figure
                shows at the row's right like Receipt Disc. The
                row renders only when the tenant has active
                coupons, so a coupon-less shop's rail is
                unchanged. Enter applies (the key map is
                untouched — Enter inside this field only). */}
            {couponsAvailable && (
              <div className="flex min-h-[30px] items-center justify-between gap-2 py-[2px]">
                <dt className="shrink-0 text-faint">Coupon</dt>
                {/* (Dec 2) Same figure-column slot as Receipt Disc:
                    the applied coupon's "−Rs X" is the row's
                    figure ("Rs 0" faint until one applies). */}
                <dd className="flex min-w-0 items-center gap-2.5">
                  <input
                    className="h-8 w-[110px] min-w-0 rounded-lg border border-line bg-panel px-2 text-sm font-semibold uppercase text-ink outline-none"
                    type="text"
                    placeholder="Code"
                    value={couponInput}
                    onChange={(e) => onCouponInputChange?.(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        onApplyCoupon?.();
                      }
                    }}
                    aria-label="Gift coupon code"
                  />
                  {appliedCouponCode ? (
                    <button
                      type="button"
                      className="rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-muted hover:text-ink"
                      onClick={() => onRemoveCoupon?.()}
                    >
                      Remove
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-muted hover:text-ink"
                      onClick={() => onApplyCoupon?.()}
                    >
                      Apply
                    </button>
                  )}
                  <span
                    className={`tnum min-w-[64px] shrink-0 whitespace-nowrap text-right font-semibold ${
                      couponDiscountPaisa > 0 ? "text-emerald-300" : "text-faint"
                    }`}
                  >
                    {couponDiscountPaisa > 0
                      ? `−${formatPaisa(couponDiscountPaisa)}`
                      : formatPaisa(0)}
                  </span>
                </dd>
              </div>
            )}
            {couponsAvailable && couponNote && (
              <div className="flex min-h-[20px] items-center justify-end">
                <span className="text-[11px] font-semibold text-red-300">{couponNote}</span>
              </div>
            )}
            {/* (Dec 1, owner: the total repeated 4x, then 3x with
                a discount) Net Gross Total only earns its row
                when it differs from BOTH totals around it: from
                Gross Total (a discount exists) AND from NET
                TOTAL (an adjustment or exclusive tax sits
                between them). With a discount but no adjustment
                or tax it equals NET TOTAL, so the row hides and
                the band carries the figure alone. The group-2
                hairline moves to Adjustment while it hides. */}
            {showNetGrossTotal && (
              <div className="flex min-h-[30px] items-center justify-between gap-2 border-t border-line">
                <dt className="shrink-0 text-faint">Net Gross Total</dt>
                <dd className="tnum whitespace-nowrap font-semibold text-ink">
                  {formatPaisa(netGrossPaisa)}
                </dd>
              </div>
            )}
            {/* (173, Candela C5) Receipt adjustment — a signed
                rupees tweak on the bill, applied after tax. The
                reason is typed in the checkout modal. The input
                parses on checkout; garbage refuses plainly there. */}
            <div
              className={`flex min-h-[30px] items-center justify-between gap-2 py-[2px] ${
                !showNetGrossTotal ? "border-t border-line" : ""
              }`}
              title="Receipt adjustment — a signed amount, like -50 or 25, applied after tax"
            >
              <dt className="shrink-0 text-faint">Adjustment</dt>
              {/* (Dec 2, owner: the "Rs" label floated left of the
                  input) The input IS the row's figure in the
                  figure column — no floating fragment (the
                  title + aria-label still say rupees). */}
              <dd>
                <input
                  ref={adjustmentRef}
                  className="tnum h-8 w-[80px] rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none"
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={adjustmentInput}
                  onChange={(e) => onAdjustmentInputChange?.(e.target.value)}
                  onKeyDown={(e) => {
                    // (Dec 6, owner) The adjustment is signed —
                    // "-" types the minus character here ("-10"
                    // lowers the bill); everywhere else the
                    // Minus key keeps its shortcut. Stopping
                    // propagation is the whole mechanism, the
                    // same one the grid qty boxes use. Enter
                    // moves to the next rail field (Cash Paid,
                    // or the first split field while split open).
                    if (e.key === "-") {
                      e.stopPropagation();
                      return;
                    }
                    railEnterNext(() =>
                      splitOpen
                        ? (document.getElementById(
                            `split-amount-${offeredTenders[0]}`,
                          ) as HTMLInputElement | null)
                        : cashPaidRef.current,
                    )(e);
                  }}
                  aria-label="Receipt adjustment in rupees (negative lowers the total)"
                />
              </dd>
            </div>
            {/* (Dec 2) Read-only zero rows hide: Sales Tax shows
                only when tax actually applies (exclusive GST, or
                the inclusive-GST portion line). */}
            {gstPaisa > 0 && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="shrink-0 text-faint">{gstLabel ?? "Sales Tax"}</dt>
                <dd className="tnum whitespace-nowrap font-semibold text-ink">
                  {formatPaisa(gstPaisa)}
                </dd>
              </div>
            )}
            {/* (189) Mixed bill: what the carried returns take
                off — the Net Total below is already net of it. */}
            {returnsPaisa > 0 && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="shrink-0 text-faint">Returns</dt>
                <dd className="tnum whitespace-nowrap font-semibold text-red-300">
                  −{formatPaisa(returnsPaisa)}
                </dd>
              </div>
            )}
            {/* Net Total (owner report Nov 22): the most important
                number on the screen — substantially larger than
                own highlighted emerald band, not a plain row like
                Gross Total. Tabular numerals, one line, no wrap:
                a big total like Rs 314,204 is ~165px at 28px
                Manrope in a ~300px band (formatPaisa drops ".00",
                so even Rs 12,345,678 fits). The band costs ~4px
                of rail height (py-0.5, leading-none); the rail's own
                slack + the toolbar row freed Nov 22 absorb it — the
                bill grid is untouched and the C1 fit holds. (Drive
                Nov 22: the 28px band at py-1 + the 14px rows left
                the rail 13px over in the fresh state — the weighing-
                scale box, 50px, is the fat row — so the reclaim is
                dl leading 18px + band py-0.5 + scroll gap-0 + Pay
                space-y-1; the fit is re-proved by the drive, not
                by this comment.) */}
            {/* (Dec 3, owner order) When the returns outweigh
                the sale the band turns red and carries the
                SIGNED negative net — "net total mn red color m
                numbering likhi ay". The Cash refund row below
                carries what goes back; the tender still settles
                the net payable (never below 0). */}
            <div
              className={`flex min-h-[30px] items-center justify-between gap-2 rounded-[5px] border px-3 ${
                splitOpen ? "py-0.5" : "py-1"
              } ${
                signedTotalPaisa !== undefined && signedTotalPaisa < 0
                  ? "border-red-500/40 bg-red-500/10"
                  : "net-total-band"
              }`}
            >
              <dt
                className={`text-[11px] font-extrabold uppercase tracking-[0.12em] ${
                  signedTotalPaisa !== undefined && signedTotalPaisa < 0
                    ? "text-red-300"
                    : "net-total-band-text"
                }`}
              >
                Net Total
              </dt>
              {/* (Dec 2 ~22:27, owner) The F8 profit figure no
                  longer sits inside this band — it (and the F6
                  cost figure) moved below the Balance line,
                  right-aligned, digits only. The band is now one
                  fixed shape: 28px total + py-1 in every state
                  (py-1 from the Dec 2 ~22:14 Candela-fields fit
                  pass). */}
              <dd
                className={`tnum whitespace-nowrap font-display text-[28px] font-extrabold leading-none tracking-tight ${
                  signedTotalPaisa !== undefined && signedTotalPaisa < 0
                    ? "text-red-300"
                    : "net-total-band-text"
                }`}
              >
                {/* (Dec 2026, Asan Motion) The figure remounts on
                    a keyed span when the total changes, so the pop
                    plays per change — visual only, never blocks
                    the next scan or keypress. */}
                <span
                  key={
                    signedTotalPaisa !== undefined && signedTotalPaisa < 0
                      ? signedTotalPaisa
                      : total
                  }
                  className="am-value-pop"
                >
                  {formatPaisa(
                    signedTotalPaisa !== undefined && signedTotalPaisa < 0
                      ? signedTotalPaisa
                      : total,
                  )}
                </span>
              </dd>
            </div>
            {/* (189) A mixed bill whose returns outweigh the
                sale: the excess goes back in cash. */}
            {cashRefundPaisa > 0 && (
              <div className="flex min-h-[30px] items-center justify-between gap-2">
                <dt className="shrink-0 text-faint">Cash refund</dt>
                <dd className="tnum whitespace-nowrap font-semibold text-red-300">
                  {formatPaisa(cashRefundPaisa)}
                </dd>
              </div>
            )}
            {/* (Dec 3, rail split) With the split section open the
                Cash Paid / Balance pair hides — the split's own
                Remaining line carries the live figure. */}
            {!splitOpen && (
            <>
            {/* (Dec 1, owner: the Cash Paid box sat stuck to the
                NET TOTAL band) mt-1 separates the payment group
                from the band above it (was mt-2; the Dec 2
                ~22:14 Candela-fields fit pass reclaimed 4px —
                the hairline + 4px still read as a group break);
                funded by the Net Gross row hiding when it
                duplicates Gross Total. */}
            <div className="flex min-h-[30px] items-center justify-between gap-2 border-t border-line mt-1.5 py-[2px]">
              <dt className="shrink-0 text-faint">Cash Paid</dt>
              <dd>
                <input
                  ref={cashPaidRef}
                  className="tnum h-8 w-[150px] rounded-lg border border-line bg-panel px-2 text-right text-sm font-semibold text-ink outline-none"
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={receivedRupees}
                  onFocus={() => {
                    // (Owner Jan 2 2027) Empty bill: Cash Paid
                    // takes no typing — the popup explains and
                    // focus returns to the entry field. This
                    // focus guard is the catch-all for every
                    // arrival route (click, Tab, rail Enter).
                    if (cashPaidEntryBlocked(lines.length)) {
                      onCashPaidEmptyCart?.();
                      entryRef.current?.focus();
                    }
                  }}
                  onChange={(e) => {
                    // Focus can already sit in the field when
                    // the last line leaves the bill — the
                    // keystroke still never lands.
                    if (cashPaidEntryBlocked(lines.length)) {
                      onCashPaidEmptyCart?.();
                      return;
                    }
                    onReceivedRupeesChange(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    // (Dec 22, 2026, owner) End in the Cash Paid
                    // field completes the sale (pay + print)
                    // through the same onCashPay path as the Pay
                    // button, with the same short/over validation.
                    // Handled on the field itself so it never
                    // depends on the global key handler classifying
                    // this input; propagation stops so the global
                    // handler cannot pay a second time. A popup on
                    // screen (Payment short / too much) blocks it,
                    // and auto-repeat End is ignored. Enter keeps
                    // its stay-put behaviour below.
                    if (shouldPayOnCashPaidEnd(e)) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (openCounterPopupLabels().length === 0) {
                        onCashPay();
                      }
                      return;
                    }
                    railEnterNext(() => null)(e);
                  }}
                  data-cash-paid="1"
                  aria-label="Cash paid in rupees"
                />
              </dd>
            </div>
            {/* (Dec 2, owner: a large empty gap sat between
                Balance and the Cash button) The totals block
                closes with its own hairline under Balance; the
                spacing redesign the same day also moved the Pay
                row directly below it (no pinned-bottom void). */}
            <div className="flex min-h-[30px] items-center justify-between gap-2 border-b border-line">
              <dt className="shrink-0 text-faint">Balance</dt>
              {/* (Dec 1, owner: "Change Rs X" was too small to
                  read) The change/due figure is the one number
                  the cashier acts on — 15px extrabold so it
                  stands out at a glance (Candela-like), still
                  inside the 34px row. */}
              <dd
                className={`tnum whitespace-nowrap text-[15px] font-extrabold ${
                  balancePaisa === null
                    ? "text-ink"
                    : balancePaisa >= 0
                      ? "text-emerald-300"
                      : "text-red-300"
                }`}
              >
                {balancePaisa === null
                  ? "—"
                  : balancePaisa >= 0
                    ? `Change ${formatPaisa(balancePaisa)}`
                    : `Due ${formatPaisa(-balancePaisa)}`}
              </dd>
            </div>
            </>
            )}
            {/* (Dec 3, rail split) The split amounts live HERE in
                the rail — no popup (owner order). Pay/End
                completes when Remaining reads Settled. */}
            {splitOpen && (
              <SplitRailSection
                tenders={offeredTenders}
                amounts={splitAmounts}
                onAmountChange={onSplitAmountChange}
                banks={splitBanks}
                bankIds={splitBankIds}
                onBankChange={onSplitBankChange}
                onCreateBank={onCreateBank}
                totalPaisa={total}
                legsTotalPaisa={splitLegsTotalPaisa}
                hasCustomer={hasCustomer}
                creditAllowed={creditAllowed}
                error={splitError}
                onDismissError={onDismissSplitError}
              />
            )}
            {/* (Dec 2 ~22:27 + ~22:29, owner) F8 profit + F6 cost
                figures BELOW the Balance line, digits only (no
                "Profit"/"Cost"/"Rs" words), slightly bigger type
                on one row. Supersedes the Nov 30 in-band profit
                placement and the per-line "Cost Rs X" under item
                names. Owner/supervisor only (billProfitPaisa +
                cost_paisa are null for a cashier). The row keeps
                its height while F6/F8 are off (invisible), so
                toggling never shifts the rail.
                (Dec 3 ~00:13, owner) The F6 cost figure is FULL
                LEFT — flush to the rail's left edge like the
                labels above — in sky blue, a colour of its own so
                it never reads as the F8 profit figure; F8 stays
                right-aligned (emerald/red, unchanged). */}
            {billProfitPaisa !== null && (
              <div className="flex min-h-[18px] items-center justify-between gap-3 pt-1">
                <span
                  className={`tnum text-sm font-semibold leading-none text-sky-300${
                    railCostShown && selectedUnitCostPaisa !== null
                      ? ""
                      : " invisible"
                  }`}
                  title={
                    entryPickUnitCostPaisa !== null
                      ? `Item cost ${formatPaisa(Math.round(entryPickUnitCostPaisa * pickQty))} — F6 hides cost`
                      : selectedUnitCostPaisa !== null && selectedLine
                        ? `Line cost ${formatPaisa(Math.round(selectedUnitCostPaisa * selectedLine.qty))} — F6 hides cost`
                        : undefined
                  }
                >
                  {formatPaisaDigits(selectedUnitCostPaisa ?? 0)}
                </span>
                <span
                  className={`tnum text-sm font-bold leading-none ${
                    ((railProfitMode === "all" ? billProfitPaisa : selectedProfitPaisa) ?? 0) < 0 ? "text-red-300" : "text-emerald-200"
                  }${railProfitMode !== "hidden" ? "" : " invisible"}`}
                  title={
                    railProfitMode === "all"
                      ? "Profit of all bill items (bill total minus item costs) — F8 shows selected item profit"
                      : "Selected item profit (selected line total minus its cost) — F8 again shows profit of all bill items"
                  }
                >
                  {formatPaisaDigits((railProfitMode === "all" ? billProfitPaisa : selectedProfitPaisa) ?? 0)}
                </span>
              </div>
            )}
          </dl>
          </div>

          {/* (Dec 2 ~15:11, owner order — "cash split wala button
              nechy e achaa lg raha tha jaha phly tha") The Pay row
              is pinned back to the rail BOTTOM (mt-auto, the
              rail-premium position): totals at the top, spare
              space between Balance and the buttons. Supersedes
              the Dec 2 spacing redesign's directly-below-Balance
              placement (owner's later word wins). shrink-0 +
              outside the scroll area keeps the buttons visible
              in every state. */}
          {/* (Dec 3 ~01:39, owner: "ye 3 no ak line m kro ....
              phly print tick, phr split phr cash wala button but
              cash wala button ki height brhao thori c") The three
              bottom controls sit in ONE line, in his order: Print
              tick, then Split, then the Cash button — Cash stays
              the primary wide button (flex-1) and a touch taller
              (py-2). The single row is also ~12px shorter than
              the old two-row block, which funds the premium
              spacing above. Bottom pin (mt-auto) unchanged. */}
          <div className="mt-auto shrink-0 border-t border-line pt-1.5">
            <div className="flex items-center gap-2">
              {/* Print on/off (Nov 30 ~19:12, owner order — "is pr
                  just print likha ho or isy site cart m adjust krna
                  h"): labelled just "Print", in the side cart by
                  the Pay row. F12 flips the same state (F3 is the Product List). */}
              <label
                className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-muted"
                title="Print the receipt when the sale completes (F12 toggles)"
              >
                <input
                  type="checkbox"
                  checked={printReceipt}
                  onChange={(e) => onPrintReceiptChange(e.target.checked)}
                />
                Print
              </label>
              {/* Split payment (Dec 3, owner: "split ka popup ni
                  chahye"): the button toggles the split amount
                  fields in the rail above — set the split there
                  and Pay completes it, no popup. Between the
                  Print tick and the Pay button — one row, so
                  the rail stays short enough to fit 1366×768. */}
              <button
                type="button"
                className={`shrink-0 rounded-xl border px-3 py-[5px] text-sm font-bold transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50 ${
                  splitOpen
                    ? "border-[#414b58] bg-[#414b58] text-white"
                    : "border-line bg-inset text-ink hover:bg-raised"
                }`}
                disabled={lines.length === 0}
                onClick={onToggleSplit}
                aria-pressed={splitOpen}
                title="Split this bill across payment methods — set the amounts in the rail, no popup"
              >
                Split
              </button>
              <button
                type="button"
                className="min-w-0 flex-1 truncate rounded-xl bg-[#414b58] px-3 py-2 text-sm font-bold text-white shadow transition hover:bg-[#4d5969] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={lines.length === 0}
                onClick={onCashPay}
                title={
                  splitOpen
                    ? "Complete the split payment now (End) — amounts set in the rail above"
                    : checkoutMethod === "cash"
                      ? "Complete the cash sale now (End) — no popup"
                      : checkoutMethod === "udhaar"
                        ? receivedPaisa !== null &&
                          receivedPaisa > 0 &&
                          receivedPaisa < total
                          ? "Split this credit order (End) — Cash Paid goes in the drawer, the balance goes on the customer's credit"
                          : "Put this bill on the customer's credit account (End) — type Cash Paid to take part in cash and put only the balance on credit"
                        : "Pay now (End) — no popup"
                }
              >
                {splitOpen
                  ? `Split — ${formatPaisa(total)}`
                  : checkoutMethod === "udhaar" &&
                      receivedPaisa !== null &&
                      receivedPaisa > 0 &&
                      receivedPaisa < total
                    ? // (Owner Dec 10) Credit order + Cash Paid =
                      // split, and the button says the split.
                      `Cash ${formatPaisa(receivedPaisa)} + Credit ${formatPaisa(total - receivedPaisa)}`
                    : `${COUNTER_TENDER_LABELS[checkoutMethod]} — ${formatPaisa(total)}`}
              </button>
            </div>
            {/* (Nov 30, owner order) The separate "Put on credit"
                button is gone — Pay itself carries credit: with
                the Credit mode selected (auto-selected when a
                credit-ready customer attaches), Pay reads
                "Credit — Rs X" and settles on khata. One rule:
                the payment mode is the single source of truth;
                F1/chips move it, Pay follows it. */}
          </div>
        </aside>
      </div>

      {/* ONE strip (Nov 30 ~19:03, owner order — "nechy wali
          stripe k button upar ly ana ak e stripe m"): Holding,
          Payment Mode, print copies/type/stickers AND
          all the function-bar buttons live in this single strip
          under the grid. Comments fields removed (filhal);
          pl-24 clears the Asan companion docked bottom-left
          (Dec 10: pl-28 left side space empty while buttons
          wrapped — 96px still clears the ~88px dock, and
          justify-between spends the side space across the
          strip so every button holds one line). */}
      <section
        className="@container flex flex-col gap-y-1 border-t border-line py-0 pl-[76px] pr-2 text-xs"
        aria-label="Payment, print and counter shortcuts"
      >
        <div className="flex w-full flex-nowrap items-center justify-between gap-x-2 [font-size:clamp(10px,0.85cqw,12px)]">
        <p className="flex shrink-0 items-center gap-1.5">
          <span className="text-muted">Holding</span>
          <span
            className="tnum font-bold text-ink"
            title="Held bills — shared across this shop's counters, at most 5 at a time"
          >
            [{held.length} / 5]
          </span>
        </p>
        {/* Tender chips (batch (a), KKR `60169d19`): one chip
            per offered tender, only when more than one is
            offered. Pay settles with the selected chip. Udhaar
            is disabled until a customer is attached — credit
            needs a customer, and a disabled chip says so
            instead of letting the sale fail at completion. */}
        {offeredTenders.length > 1 && (
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 text-muted">Payment Mode</span>
            <div
              className="flex flex-nowrap gap-1"
              role="group"
              aria-label="Payment method"
              title="Payment mode — F1 cycles (Alt+M too)"
            >
              {offeredTenders.map((t) => {
                const usable = canUseTender(t, {
                  hasCustomer: selectedCustomer !== null,
                });
                return (
                  <button
                    key={t}
                    type="button"
                    disabled={!usable}
                    title={
                      usable
                        ? undefined
                        : "Attach a customer to sell on credit"
                    }
                    onClick={() => onCheckoutMethodChange(t)}
                    aria-pressed={checkoutMethod === t}
                    className={
                      checkoutMethod === t
                        ? "whitespace-nowrap rounded-lg bg-[#414b58] py-[3px] font-bold text-white shadow ring-1 ring-inset ring-white/20 transition active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 [font-size:clamp(9.5px,0.78cqw,11px)] [padding-inline:clamp(4px,0.45cqw,8px)]"
                        : "whitespace-nowrap rounded-lg border border-line bg-inset py-[3px] font-bold text-muted transition hover:text-ink active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 [font-size:clamp(9.5px,0.78cqw,11px)] [padding-inline:clamp(4px,0.45cqw,8px)]"
                    }
                  >
                    {COUNTER_TENDER_LABELS[t]}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {/* Comments + Additional Comments REMOVED from the
            Classic strip Nov 30 ~19:03 (owner: "inki b ni zrurt
            hmy filhal ye b hta dyna") — UI only; the note state
            + storage + receipt printing stay untouched so the
            fields can return. */}
        {/* Print group (copies / type / stickers) — flows inline
            in the ONE strip since the Nov 30 ~19:03 merge. The
            Print on/off checkbox moved into the side cart
            (rail) Nov 30 ~19:12, labelled just "Print". */}
        <div className="flex flex-nowrap items-center gap-x-3">
        {/* (173, Candela C5) Receipt copies (1–5) + receipt type
            + stickers with receipt. The copies count is how many
            times the print path sends the slip; the type marks
            this receipt Primary or Duplicate. */}
        <p className="flex shrink-0 items-center gap-1.5">
          <span className="text-muted">No. of Copies</span>
          {/* Always-visible spinner arrows (Nov 30 ~19:07, owner
              order — the native number arrows only show on
              hover). Typing still works; the cap stays 1–5. */}
          <span className="flex h-[22px] items-stretch overflow-hidden rounded-lg border border-line bg-panel">
            <input
              className="tnum w-[30px] bg-transparent px-1 text-center text-xs font-bold text-ink outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              type="number"
              min={1}
              max={5}
              step={1}
              value={receiptCopies}
              onChange={(e) => {
                const n = Math.trunc(Number(e.target.value));
                if (Number.isFinite(n)) {
                  onReceiptCopiesChange?.(Math.max(1, Math.min(5, n)));
                }
              }}
              aria-label="Number of receipt copies to print (1 to 5)"
              title="How many copies of the receipt to print (1–5)"
            />
            <span className="flex flex-col border-l border-line">
              <button
                type="button"
                className="flex h-[11px] w-[14px] items-center justify-center text-muted transition hover:bg-raised hover:text-ink"
                onClick={() =>
                  onReceiptCopiesChange?.(Math.min(5, receiptCopies + 1))
                }
                aria-label="More copies"
                title="More copies"
              >
                <svg aria-hidden="true" className="h-2 w-2" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m2 6.5 3-3 3 3" />
                </svg>
              </button>
              <button
                type="button"
                className="flex h-[11px] w-[14px] items-center justify-center border-t border-line text-muted transition hover:bg-raised hover:text-ink"
                onClick={() =>
                  onReceiptCopiesChange?.(Math.max(1, receiptCopies - 1))
                }
                aria-label="Fewer copies"
                title="Fewer copies"
              >
                <svg aria-hidden="true" className="h-2 w-2" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m2 3.5 3 3 3-3" />
                </svg>
              </button>
            </span>
          </span>
        </p>
        <label className="flex shrink-0 items-center gap-1.5">
          <span className="text-muted">Receipt Type</span>
          <select
            className="h-[22px] rounded-lg border border-line bg-panel px-1 text-xs font-semibold text-ink outline-none"
            value={receiptType}
            onChange={(e) =>
              onReceiptTypeChange?.(
                e.target.value === "duplicate" ? "duplicate" : "primary",
              )
            }
            aria-label="Receipt type"
            title="Primary Receipt for a first receipt, Duplicate Receipt for a re-issued one (reprints always force Duplicate Receipt)"
          >
            <option value="primary">Primary Receipt</option>
            <option value="duplicate">Duplicate Receipt</option>
          </select>
        </label>
        <label
          className="flex shrink-0 items-center gap-1.5 font-semibold text-muted"
          title="Print barcode labels for this bill's items with the receipt"
        >
          <input
            type="checkbox"
            checked={printStickers}
            onChange={(e) => onPrintStickersChange?.(e.target.checked)}
          />
          Stickers
        </label>
        </div>
        </div>
        {/* Function-bar buttons (Nov 30 ~19:03, owner order):
            the old second row merged into this ONE strip —
            every button reachable here, nothing dropped.
            flex-nowrap (Dec 13): one line at every width,
            sidebar open or closed. */}
        <div
          className="flex w-full flex-nowrap items-stretch gap-[2px]"
          role="toolbar"
          aria-label="Counter shortcuts"
        >
          <button type="button" className={barBtn} disabled={lines.length === 0} onClick={() => moveSelection(-1)} title="Move the bill selection up (Arrow Up)">
            Up
          </button>
          <button type="button" className={barBtn} disabled={lines.length === 0} onClick={() => moveSelection(1)} title="Move the bill selection down (Arrow Down)">
            Down
          </button>
          <button type="button" className={barBtn} onClick={openPrinterPanel} aria-pressed={openPanel === "printer"} title="Show the configured printers and their status">
            Ready Printer
          </button>
          <button type="button" className={barBtn} disabled={!canPrintLast} onClick={onPrintLast} title="Reprint the last completed bill (F10 / Alt+P)">
            Print Last{" "}
            {/* F10 hint hides below 1700px: the strip must
                stay one line at laptop widths. Title keeps
                both keys (F10 / Alt+P). */}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              F10
            </kbd>
          </button>
          {/* A4 Sales Invoice (owner Dec 12, 2026 — Nimbus-style
              A4): the last bill as an office invoice. */}
          <button type="button" className={barBtn} disabled={!canPrintLast} onClick={onA4Last} title="Preview the last bill as an A4 Sales Invoice">
            A4 Invoice
          </button>
          <button type="button" className={barBtn} onClick={() => togglePanel("price")} aria-pressed={openPanel === "price"} title="Look up an item's price and stock">
            Check Price
          </button>
          <button type="button" className={barBtn} onClick={() => setProductListOpen(true)} aria-pressed={productListOpen} title="Open the product list — search, check stock, add items (F3 / Alt+L)">
            Product List{" "}
            {/* Owner Dec 15: label is F3 (Alt+L also works,
                title keeps both). Hint hides below 1700px so
                the strip stays one line at laptop widths. */}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              F3
            </kbd>
          </button>
          <button type="button" className={barBtn} onClick={() => togglePanel("trx")} aria-pressed={openPanel === "trx"} title="Search past receipts by counter number">
            Search Receipt
          </button>
          <button type="button" className={barBtn} onClick={() => setBillSearchOpen(true)} aria-pressed={billSearchOpen} title="Search and print past bills — date range, transaction ID, item">
            <svg aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 align-[-2px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.8-3.8" />
            </svg>
            Bill Search
          </button>
          <button type="button" className={barBtn} onClick={() => setRecentBillsOpen(true)} aria-pressed={recentBillsOpen} title="Today's bills, newest first — view, reprint, return, void (F9)">
            Recent Bills{" "}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              F9
            </kbd>
          </button>
          <button type="button" className={barBtn} disabled={lines.length === 0 || !canHold} onClick={onHold} title="Hold this bill — shared with this shop's counters (Alt+G)">
            Hold{" "}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              Alt+G
            </kbd>
          </button>
          <button type="button" className={barBtn} disabled={!canHold} onClick={() => togglePanel("held")} aria-pressed={openPanel === "held"} title="Retrieve a held bill (Alt+T)">
            Retrieve{" "}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              Alt+T
            </kbd>
          </button>
          <button type="button" className={barBtn} disabled={!canReturn} onClick={openReturnPanel} aria-pressed={openPanel === "return"} title="Return / void a bill — opens here on the counter, the open bill stays (Alt+R)">
            Return{" "}
            <kbd className="hidden rounded border border-line bg-inset px-0.5 text-[9px] font-bold min-[1700px]:inline">
              Alt+R
            </kbd>
          </button>
          {/* Search button jagah Payment (owner Dec 16): cashier
              kisi supplier ko yahin se pay kare; top search + F2 stay. */}
          {onOpenTillPayment && (
            <button type="button" className={barBtn} onClick={onOpenTillPayment} title="Pay a supplier from this counter — ledger, drawer, My Today and Day Close update exactly">
              Payment
            </button>
          )}
          {onOpenTillExpense && (
            <button type="button" className={barBtn} onClick={onOpenTillExpense} title="Add an expense at this counter — a Cash expense reduces today's expected cash">
              Expense
            </button>
          )}
          {onOpenTillReceiving && (
            <button type="button" className={barBtn} onClick={onOpenTillReceiving} title="Cash received at this counter without a bill or credit — increases today's expected cash">
              Receiving
            </button>
          )}
          {onOpenTillOwnerOut && (
            <button type="button" className={barBtn} onClick={onOpenTillOwnerOut} title="Cash paid to the Head Office account from this counter — reduces today's expected cash">
              Head Office
            </button>
          )}
          {onOpenMyToday && (
            <button type="button" className={barBtn} onClick={onOpenMyToday} title="Today's sale summary — cash, card, credit, returns, expenses">
              My Today
            </button>
          )}
          {onOpenDayClose && (
            <button type="button" className={barBtn} onClick={onOpenDayClose} title="Close the day — count the cash, write it, press Shift Close">
              Shift Close
            </button>
          )}
          <button type="button" className={barBtn} onClick={() => guardLeave("/retail/dashboard", "the Dashboard")} title="Exit to the Dashboard">
            Exit
          </button>
        </div>
      </section>

      {/* Function bar — all 11 shortcuts from the reference.
          pl-28 clears the Asan companion, which docks fixed
          bottom-left (left-4, ~72px figure) on every page: without
          the clearance it covers this bar's first button (Up)
          outright — found by the staging drive, Nov 14. */}
      <div className="relative">
        {/* POPUP SWEEP (owner Nov 29 ~05:22-05:23: "ye center m
            ana chaye ... like candela" + "ye return ka b" + "asy e
            baki b check kro"): the five function-bar panels (Check
            Price / Search Receipt / Receipt Holding / Return /
            Ready Printer) open as ONE centred modal with a
            backdrop — no longer a card stuck to the bottom-right
            corner above the function bar. Backdrop click closes
            (the x button still closes too); the bill underneath
            is untouched. */}
        {openPanel && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={
              openPanel === "price"
                ? "Check price"
                : openPanel === "trx"
                  ? "Search transactions"
                  : openPanel === "held"
                    ? "Held bills"
                    : openPanel === "return"
                      ? "Sales return"
                      : "Printer status"
            }
            onClick={() => setOpenPanel(null)}
          >
            <div
              className={`max-h-[85vh] overflow-y-auto rounded-[5px] border border-line bg-panel p-3 shadow-2xl ${
                // (192, owner Dec 2: "return wala popup b bra kro")
                // The Return panel gets its own wide shell (the
                // same 860px as Cards' Recent Bills); every other
                // panel keeps the compact 480px shell.
                openPanel === "return"
                  ? "w-[min(860px,94vw)]"
                  : "w-[min(480px,94vw)]"
              }`}
              onClick={(e) => e.stopPropagation()}
            >
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-bold text-ink">
                {openPanel === "price"
                  ? "Check Price"
                  : openPanel === "trx"
                    ? "Search Receipt"
                    : openPanel === "held"
                      ? "Holding"
                      : openPanel === "return"
                        ? "Return"
                        : "Ready Printer"}
              </h3>
              <DialogCloseButton
                onClose={() => setOpenPanel(null)}
                label="Close panel"
              />
            </div>
            {openPanel === "price" && (
              <div>
                <input
                  className={panelFieldCls}
                  style={panelFieldStyle}
                  type="text"
                  autoFocus
                  placeholder="Type item name, code or barcode"
                  value={priceQuery}
                  onChange={(e) => setPriceQuery(e.target.value)}
                  aria-label="Search items to check price"
                />
                {priceQuery.trim().length >= 2 && priceResults.length === 0 && (
                  <p className="mt-2 text-xs text-muted">
                    No items match that search.
                  </p>
                )}
                <ul className="mt-2 space-y-1.5">
                  {priceResults.map((p) => {
                    // (owner Dec 6) Check Price answers what the
                    // customer pays — net of the item's Default
                    // Discount, saving shown small (units too).
                    const dd =
                      rateMode === "wholesale"
                        ? undefined
                        : defaultDiscountValueFromPayload(p.default_discount);
                    const grossPrice = priceFor(p, null, 1).unitPricePaisa;
                    const saving = defaultDiscountUnitSavingPaisa(
                      grossPrice,
                      dd,
                    );
                    return (
                    <li
                      key={p.id}
                      className="rounded-[5px] border border-line px-2 py-1.5"
                    >
                      <p className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 break-words text-xs font-semibold text-ink">
                          {p.name}
                        </span>
                        <span className="tnum shrink-0 text-xs font-bold text-ink">
                          {formatPaisa(grossPrice - saving)}
                          {saving > 0 && (
                            <span className="ml-1 text-[10px] font-semibold text-emerald-400">
                              −{formatPaisa(saving)}
                            </span>
                          )}
                        </span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {p.barcode ?? p.sku} · Stock{" "}
                        {formatBillQty(p.stock_qty)}
                        {p.units.length > 0 &&
                          ` · ${p.units
                            .map((u) => {
                              const unitGross = priceFor(p, u, 1).unitPricePaisa;
                              return `${u.unit_name} ${formatPaisa(
                                unitGross -
                                  defaultDiscountUnitSavingPaisa(
                                    unitGross,
                                    dd,
                                    Number(u.factor_to_base),
                                  ),
                              )}`;
                            })
                            .join(" · ")}`}
                      </p>
                    </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {openPanel === "trx" && (
              <div>
                <div className="flex gap-2">
                  <input
                    className={panelFieldCls}
                    style={panelFieldStyle}
                    type="number"
                    min={1}
                    placeholder="Counter no."
                    value={trxCounter}
                    onChange={(e) => setTrxCounter(e.target.value)}
                    aria-label="Counter number to search"
                  />
                  <button
                    type="button"
                    className={`${panelPrimaryBtn} shrink-0`}
                    disabled={trxBusy}
                    onClick={() => void searchTransactions()}
                  >
                    {trxBusy ? "Searching…" : "Search"}
                  </button>
                </div>
                {trxResults !== null && (
                  <div className="mt-2">
                    {trxResults.length === 0 ? (
                      <p className="text-xs text-muted">
                        No bills found for that counter.
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {trxResults.map((s) => (
                          <li
                            key={s.id}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="text-ink2">
                              {tillLabel(s.counter_no)} · {saleMethodDisplayLabel(s.payment_method)} ·{" "}
                              {formatPaisa(s.total_paisa)}
                            </span>
                            <span className="flex shrink-0 gap-1.5">
                              <button
                                type="button"
                                className={panelBtn}
                                onClick={() => void onReprintSale(s.id)}
                              >
                                Print
                              </button>
                              <button
                                type="button"
                                className={panelBtn}
                                onClick={() => void onA4Sale(s.id)}
                                title="Preview this bill as an A4 Sales Invoice"
                              >
                                A4
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                <input
                  className={`${panelFieldCls} mt-2`}
                  style={panelFieldStyle}
                  type="text"
                  placeholder="Filter today's bills (counter, method, amount)"
                  value={trxFilter}
                  onChange={(e) => setTrxFilter(e.target.value)}
                  aria-label="Filter today's bills"
                />
                <ul className="mt-2 max-h-[160px] space-y-1.5 overflow-y-auto text-xs">
                  {filteredRecent.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="text-ink2">
                        {tillLabel(s.counter_no)} · {saleMethodDisplayLabel(s.payment_method)} ·{" "}
                        {new Date(s.created_at).toLocaleTimeString("en-PK", {
                          timeZone: "Asia/Karachi",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="tnum font-semibold text-ink">
                          {formatPaisa(s.total_paisa)}
                        </span>
                        <button
                          type="button"
                          className={panelBtn}
                          onClick={() => void onReprintSale(s.id)}
                        >
                          Print
                        </button>
                        <button
                          type="button"
                          className={panelBtn}
                          onClick={() => void onA4Sale(s.id)}
                          title="Preview this bill as an A4 Sales Invoice"
                        >
                          A4
                        </button>
                      </span>
                    </li>
                  ))}
                  {filteredRecent.length === 0 && (
                    <li className="text-muted">No bills match.</li>
                  )}
                </ul>
              </div>
            )}
            {openPanel === "held" && (
              <div>
                {held.length === 0 ? (
                  <p className="text-xs text-muted">
                    No held bills.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {held.map((bill) => {
                      const heldTotal = bill.lines.reduce(
                        (a, l) =>
                          a +
                          computeCheckoutLinePaisa({
                            unitPricePaisa: l.unitPricePaisa,
                            qty: l.qty,
                            discountPercent: l.discountPercent ?? 0,
                          }).totalPaisa,
                        0,
                      );
                      return (
                        <li
                          key={bill.id}
                          className="rounded-[5px] border border-line px-2 py-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-ink2">
                              {bill.lines.length} item(s) ·{" "}
                              {formatPaisa(heldTotal)}
                              {bill.customer ? ` · ${bill.customer.name}` : ""} ·{" "}
                              {new Date(bill.savedAt).toLocaleTimeString("en-PK", {
                                timeZone: "Asia/Karachi",
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                              {bill.pendingSync ? " · pending sync" : ""}
                            </span>
                            <span className="flex gap-1.5">
                              {/* View (owner report Nov 22): read-only
                                  preview of this bill's items first —
                                  names, qty, rate, line totals, bill
                                  total — then decide Resume / Discard
                                  from the same row. Inline expand,
                                  inside the same popup; the bill,
                                  the hold and the resume/discard
                                  behaviour are untouched. */}
                              <button
                                type="button"
                                className={panelBtn}
                                aria-expanded={viewedHeldId === bill.id}
                                onClick={() =>
                                  setViewedHeldId((v) =>
                                    v === bill.id ? null : bill.id,
                                  )
                                }
                              >
                                {viewedHeldId === bill.id ? "Hide" : "View"}
                              </button>
                              <button
                                type="button"
                                className={panelBtn}
                                disabled={!canHold}
                                onClick={() => {
                                  onResumeHeld(bill);
                                  setOpenPanel(null);
                                }}
                              >
                                Resume
                              </button>
                              <button
                                type="button"
                                className={panelBtn}
                                disabled={!canHold}
                                onClick={() => onDiscardHeld(bill)}
                              >
                                Discard
                              </button>
                            </span>
                          </div>
                          {viewedHeldId === bill.id && (
                            <div
                              className="mt-2 border-t border-line pt-2"
                              aria-label="Held bill preview"
                            >
                              <ul className="space-y-1">
                                {bill.lines.map((l) => {
                                  const lineTotal =
                                    computeCheckoutLinePaisa({
                                      unitPricePaisa: l.unitPricePaisa,
                                      qty: l.qty,
                                      discountPercent: l.discountPercent ?? 0,
                                    }).totalPaisa;
                                  return (
                                    <li
                                      key={l.key}
                                      className="flex items-baseline justify-between gap-2 text-xs"
                                    >
                                      <span className="min-w-0 break-words font-semibold text-ink">
                                        {l.name}
                                        {slipUnitSuffix(l.name, l.unitName)}
                                      </span>
                                      <span className="shrink-0 text-muted">
                                        {formatBillQty(l.qty)} ×{" "}
                                        {formatPaisa(l.unitPricePaisa)}
                                      </span>
                                      <span className="tnum shrink-0 text-xs font-bold text-ink">
                                        {formatPaisa(lineTotal)}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                              <p className="mt-1.5 flex items-baseline justify-between border-t border-line pt-1.5 text-xs">
                                <span className="font-semibold text-muted">
                                  Total
                                </span>
                                <span className="tnum font-bold text-ink">
                                  {formatPaisa(heldTotal)}
                                </span>
                              </p>
                              {bill.discountInput.trim() !== "" && (
                                <p className="mt-1 text-[11px] text-muted">
                                  Bill discount {bill.discountInput}
                                  {bill.discountMode === "percent" ? "%" : ""}{" "}
                                  applies on resume.
                                </p>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            {openPanel === "return" && (
              <div className="text-xs">
                <p className="text-muted">
                  Today&apos;s bills — return some lines of a bill, or
                  void one here, without leaving the counter. A return
                  puts the stock back and records the reason; voiding
                  reverses the whole bill. The open bill above stays
                  exactly as it is.
                </p>
                {canReturn && onOpenManualReturn && (
                  <button
                    type="button"
                    className={`${panelBtn} mt-2`}
                    onClick={() => {
                      setOpenPanel(null);
                      onOpenManualReturn();
                    }}
                    title="Return items without an original bill — add them by search or scan (reason required)"
                  >
                    Return without a bill
                  </button>
                )}
                <input
                  className={`${panelFieldCls} mt-2`}
                  style={panelFieldStyle}
                  type="text"
                  placeholder="Filter by counter, customer or amount"
                  value={returnFilter}
                  onChange={(e) => setReturnFilter(e.target.value)}
                  aria-label="Filter today's bills"
                />
                {returnLoading && (
                  <p className="mt-2 text-muted">Loading today&apos;s bills…</p>
                )}
                {returnError && (
                  <p className="mt-2 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-red-200" role="alert">
                    <span className="min-w-0 flex-1">{returnError}</span>
                    <button
                      type="button"
                      onClick={() => setReturnError(null)}
                      aria-label="Dismiss message"
                      title="Dismiss"
                      className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
                    >
                      ×
                    </button>
                  </p>
                )}
                {returnMsg && (
                  <p className="mt-2 flex items-start justify-between gap-2 rounded-[5px] border border-emerald-500/30 bg-emerald-500/[0.06] px-2 py-1.5 text-emerald-200" role="status">
                    <span className="min-w-0 flex-1">{returnMsg}</span>
                    <button
                      type="button"
                      onClick={() => setReturnMsg(null)}
                      aria-label="Dismiss message"
                      title="Dismiss"
                      className="shrink-0 rounded-md px-1 text-sm leading-none text-emerald-200/70 transition hover:bg-emerald-500/10 hover:text-emerald-200"
                    >
                      ×
                    </button>
                  </p>
                )}
                {!returnLoading && filteredReturnRows.length === 0 && (
                  <p className="mt-2 text-muted">
                    {returnRows === null ? "" : "No bills match."}
                  </p>
                )}
                <ul className="mt-2 max-h-[320px] space-y-1.5 overflow-y-auto">
                  {filteredReturnRows.map((s) => {
                    const voided = s.status === "void";
                    return (
                      <li
                        key={s.id}
                        className={`flex items-center justify-between gap-2 rounded-[5px] border border-line px-2 py-1.5 ${
                          voided ? "opacity-60" : ""
                        }`}
                      >
                        <span className="min-w-0 text-ink2">
                          <span className="block truncate">
                            Bill {saleSlipRef(s)} · {s.customer_name ?? "Walk-in"} ·{" "}
                            {s.item_count} item(s)
                          </span>
                          <span className="tnum block text-xs text-muted">
                            {saleMethodDisplayLabel(s.payment_method)} · {formatPaisa(s.total_paisa)}
                          </span>
                        </span>
                        <span className="flex shrink-0 gap-1.5">
                          <button
                            type="button"
                            className={panelBtn}
                            onClick={() => void onReprintSale(s.id)}
                          >
                            Print
                          </button>
                          {voided ? (
                            <span className="px-2 py-1 text-xs font-semibold text-muted">
                              Voided
                            </span>
                          ) : (
                            <>
                              {canReturn && (
                              <button
                                type="button"
                                className={panelBtn}
                                onClick={() => onReturnSale(s)}
                                title="Return some lines of this bill (reason required)"
                              >
                                Return
                              </button>
                              )}
                              {canReturn && onAddReturnToBill && (
                                <button
                                  type="button"
                                  className={panelBtn}
                                  onClick={() => onAddReturnToBill(s)}
                                  title="Add return lines from this bill to the open bill — their value comes off the total"
                                >
                                  Add to bill
                                </button>
                              )}
                              {canVoid && (
                              <button
                                type="button"
                                className={panelBtn}
                                onClick={() => {
                                  setVoidTarget(s);
                                  setVoidPassword("");
                                  setVoidReason("");
                                  setVoidError(null);
                                }}
                              >
                                Void
                              </button>
                              )}
                            </>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {canVoid && voidTarget && (
                  <div className="mt-2 rounded-[5px] border border-line bg-inset/40 p-2">
                    <p className="font-semibold text-ink">
                      Void bill {saleSlipRef(voidTarget)} (
                      {formatPaisa(voidTarget.total_paisa)}
                      {voidTarget.customer_name ? `, ${voidTarget.customer_name}` : ""})
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Voiding returns the stock and reverses the bill.
                      Enter the reason and your supervisor password to confirm.
                    </p>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <label className="text-muted">
                        Reason
                        <input
                          type="text"
                          className={panelFieldCls}
                          style={{ ...panelFieldStyle, marginTop: 4 }}
                          placeholder="Why is this bill voided?"
                          maxLength={500}
                          value={voidReason}
                          onChange={(e) => setVoidReason(e.target.value)}
                          onKeyDown={(e) => {
                            // (Dec 6) Enter moves to the PIN field;
                            // Enter there confirms, as before.
                            if (e.key !== "Enter") return;
                            e.preventDefault();
                            e.stopPropagation();
                            voidPasswordRef.current?.focus();
                            voidPasswordRef.current?.select();
                          }}
                          aria-label="Reason for voiding the bill"
                        />
                      </label>
                      <label className="text-muted">
                        Supervisor password
                        <input
                          ref={voidPasswordRef}
                          type="password"
                          className={panelFieldCls}
                          style={{ ...panelFieldStyle, marginTop: 4 }}
                          value={voidPassword}
                          autoFocus
                          onChange={(e) => setVoidPassword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void submitVoid();
                            }
                          }}
                          aria-label="Supervisor password to void the bill"
                        />
                      </label>
                      <button
                        type="button"
                        className={panelPrimaryBtn}
                        disabled={voidBusy || voidPassword.trim() === "" || voidReason.trim() === ""}
                        onClick={() => void submitVoid()}
                      >
                        {voidBusy ? "Voiding…" : "Void bill"}
                      </button>
                      <button
                        type="button"
                        className={panelBtn}
                        disabled={voidBusy}
                        onClick={() => setVoidTarget(null)}
                      >
                        Cancel
                      </button>
                    </div>
                    {voidError && (
                      <p className="mt-2 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-red-200" role="alert">
                        <span className="min-w-0 flex-1">{voidError}</span>
                        <button
                          type="button"
                          onClick={() => setVoidError(null)}
                          aria-label="Dismiss message"
                          title="Dismiss"
                          className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
                        >
                          ×
                        </button>
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
            {openPanel === "printer" && (
              <div className="text-xs">
                {printerLoading ? (
                  <p className="text-muted">Checking printers…</p>
                ) : (
                  <>
                    {(
                      [
                        ["Bill printer", printerInfo?.invoice ?? invoicePrinter],
                        ["Label printer", printerInfo?.label ?? labelPrinter],
                        ["A4 / Report printer", printerInfo?.report ?? reportPrinter],
                      ] as const
                    ).map(([label, name]) => (
                      <p key={label} className="flex justify-between gap-2">
                        <span className="text-muted">{label}</span>
                        <span className="font-semibold text-ink">
                          {name
                            ? label === "Bill printer" && printerInfo?.invoiceAuto
                              ? `${name} (auto)`
                              : name
                            : "Not configured"}
                        </span>
                      </p>
                    ))}
                    <p
                      className={`mt-2 font-semibold ${
                        printerInfo?.asanPrint
                          ? "text-emerald-300"
                          : "text-amber-300"
                      }`}
                    >
                      {printerInfo?.asanPrint
                        ? "AsanPrint is running — bills print directly, no dialog."
                        : "Printer service is not answering on this PC — close and reopen this POS app, then check Printers."}
                    </p>
                    <a
                      href="/retail/printers"
                      target="_blank"
                      rel="noreferrer"
                      title="Opens printer settings in a new tab — this counter and its bill stay open"
                      className="mt-2 inline-block font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                    >
                      Open printer settings
                    </a>
                  </>
                )}
              </div>
            )}
            </div>
          </div>
        )}
      </div>

      {/* Bill Search (Nov 2026) — the Searching-and-Printing
          screen as a full overlay: the URL stays on
          /retail/counter and the open bill is untouched. */}
      {billSearchOpen && (
        <BillSearchScreen
          onClose={() => setBillSearchOpen(false)}
          onReprintSale={onReprintSale}
          products={products}
        />
      )}

      {/* Recent Bills (owner Nov 29 ~05:34) — today's bills over
          the counter; Return opens the line-level form and Void
          opens the Return panel's void form for that bill, both
          existing surfaces. */}
      {recentBillsOpen && (
        <RecentBillsScreen
          canReturn={canReturn}
          canVoid={canVoid}
          onClose={() => setRecentBillsOpen(false)}
          onReprintSale={onReprintSale}
          onA4Sale={onA4Sale}
          onReturnSale={(row) => {
            setRecentBillsOpen(false);
            onReturnSale(row);
          }}
          onOpenManualReturn={() => {
            setRecentBillsOpen(false);
            onOpenManualReturn?.();
          }}
          onVoidSale={(row) => {
            setRecentBillsOpen(false);
            setOpenPanel("return");
            setVoidTarget(row);
            setVoidPassword("");
            setVoidReason("");
            setVoidError(null);
            setReturnMsg(null);
            void loadReturnRows();
          }}
        />
      )}

      {/* Delete row (Nov 30 ~20:30, Home key): type the row
          serial number + Enter -> that line is deleted. */}
      {deleteRowOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Delete row"
          onClick={closeDeleteRow}
        >
          <div
            className="w-[min(320px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Delete row</h2>
              <DialogCloseButton onClose={closeDeleteRow} label="Close delete row" />
            </div>
            <p className="mt-1 text-xs text-muted">
              Type the row serial number (1–{lines.length}) and press
              Enter — that line is deleted.
            </p>
            <input
              className={panelFieldCls}
              style={panelFieldStyle}
              type="number"
              min={1}
              step={1}
              autoFocus
              value={deleteRowText}
              onChange={(e) => {
                setDeleteRowText(e.target.value);
                setDeleteRowError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitDeleteRow();
                }
              }}
              aria-label="Row serial number to delete"
              placeholder="Row number"
            />
            {deleteRowError && (
              <p className="mt-2 text-xs font-semibold text-red-400">
                {deleteRowError}
              </p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={closeDeleteRow}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969]"
                onClick={submitDeleteRow}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Product List (Dec 1, Candela completion T3): the
          on-demand stock-help popup — Alt+L or the function-
          strip button. A pick adds at once (addFromList —
          qty 1, merge rules, floating-price parking, focus
          back to the entry field on close). */}
      {productListOpen && (
        <ProductListPopup
          products={products}
          priceFor={priceFor}
          canViewCost={canViewCost}
          wholesale={rateMode === "wholesale"}
          fetchRemoteProducts={onSearchProducts}
          onPick={(p) => addFromList(p)}
          onClose={() => {
            setProductListOpen(false);
            entryRef.current?.focus();
          }}
          onRecordMissedSale={onRecordMissedSale ?? (async () => false)}
        />
      )}

      {/* Grid Settings — Columns (Dec 1, Candela completion
          T3): show/hide the optional grid columns; the choice
          persists on this device (localStorage, the rail-width
          pattern). The fixed columns (Sr#, Item Name, Price,
          Qty, Disc, Total, Delete) always show; Item ID, Unit,
          U.Dist and Disc % start off (Dec 2 owner order). */}
      {columnsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Grid columns"
          onClick={() => setColumnsOpen(false)}
        >
          <div
            className="w-[min(320px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Grid columns</h2>
              <DialogCloseButton
                onClose={() => setColumnsOpen(false)}
                label="Close grid columns"
              />
            </div>
            <p className="mt-1 text-xs text-muted">
              Choose which columns the bill grid shows. The choice
              is remembered on this device.
            </p>
            <div className="mt-3 space-y-2">
              {GRID_COLUMNS.filter((c) => c.optional).map((c) => (
                <label
                  key={c.id}
                  className="flex items-center gap-2 text-xs font-semibold text-ink"
                >
                  <input
                    type="checkbox"
                    checked={!hiddenCols.has(c.id)}
                    onChange={() => toggleGridColumn(c.id)}
                    aria-label={`Show ${c.label} column`}
                  />
                  {c.label}
                </label>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969]"
                onClick={() => setColumnsOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add customer (Nov 2026, Classic parity) — a popup over the
          counter: the URL stays on /retail/counter and the bill is
          untouched. Same fields as the Customers page form; the new
          customer is selected on the bill as soon as it is created. */}
      <AddCustomerPopup
        open={customerFormOpen && canAddCustomer}
        initialName={customerFormInitialName}
        canSetCredit={canSetCredit}
        customerTypes={customerTypes}
        onClose={closeCustomerForm}
        onCreated={handleCustomerCreated}
      />
    </div>
  );
}
