"use client";

// Retail Counter (037, Retail POS C1) — AsanTech Retail POS.
// Search-first selling surface: scan a barcode or search by name,
// pick from the Style C product grid, and complete the bill on the
// right rail. All totals shown here are a preview only — the server
// recomputes every price and total at completion (lib/retail-sale.ts
// is shared by both sides so the preview matches the server's rules).
//
// Held bills are a THIS-PHASE convenience held in this browser's
// localStorage, labelled as such on screen; there are no server holds.
// A held bill keeps the customer, the rate choice, the tender, the
// discount and the amount given — and on resume its lines are
// repriced against the live catalog, so a price changed while the
// bill was held is honoured instead of silently kept stale.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatPaisa, formatPaisaDigits, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import { lineDisplayCode, nestedDisplayName } from "@/lib/retail-barcodes";
import {
  codeLookupCandidates,
  filterRetailProductSearch,
} from "@/lib/retail-product-search";
import { toggleRetailSidebar } from "@/lib/retail-shell-nav";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import {
  COUNTER_LOAD_RETRY_DELAY_MS,
  counterLoadFatalMessage,
  counterLoadPrimaryAction,
  shouldRetryCounterLoad,
} from "@/lib/counter-load-recovery";
import { useUnsavedWorkProbe } from "@/lib/unsaved-work";
import {
  computeLineTotalPaisa,
  qtyStepForBaseUnit,
  resolveUnitPricePaisa,
  stockShortfalls,
  todayInKarachi,
  type RateType,
} from "@/lib/retail-sale";
import {
  resolveDefaultSalesperson,
  resolveRetailCounterSettings,
  type RetailCounterSettings,
} from "@/lib/retail-counter-settings";
import {
  negativeStockAddDecision,
  punchApprovalsCover,
} from "@/lib/retail-negative-stock-popup";
import {
  isExactCodeLookup,
  productNotFoundMessage,
} from "@/lib/retail-product-not-found";
import {
  CASH_PAID_EMPTY_CART_MESSAGE,
  CASH_PAID_EMPTY_CART_TITLE,
  cashPaidEntryBlocked,
} from "@/lib/retail-cash-paid-guard";
import {
  MAX_COUNTER_NO,
  parseDeviceCounterNo,
  readDeviceCounterNo,
  tillLabel,
  writeDeviceCounterNo,
} from "@/lib/retail-device-counter";
import {
  nextInvoiceForScope,
  nextInvoiceLabel,
  parseNextInvoiceState,
  type NextInvoiceState,
} from "@/lib/retail-next-invoice";
import {
  defaultBillCreditAllowed,
  isWholesaleCustomerType,
} from "@/lib/retail-credit";
import {
  resolveTierAwarePrice,
  type PriceTier,
} from "@/lib/retail-tiers";
import {
  activeHappyHours,
  alignLineSchemeDiscounts,
  billReturnLineSavingPaisa,
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
  evaluateSchemes,
  netUnitPriceAfterDefaultDiscount,
  netUnitPriceAfterManualAndDefaultDiscount,
  type RetailScheme,
} from "@/lib/retail-schemes";
import { maxRedeemablePoints } from "@/lib/retail-loyalty";
import {
  computeCustomerDiscountPaisa,
  customerListLabel,
  effectiveCustomerDiscountPercent,
  resolveCustomerDiscountPercent,
  type RetailCustomerType,
} from "@/lib/retail-customer-types";
import {
  computeCouponDiscountPaisa,
  normalizeCouponCode,
  type RetailCoupon,
} from "@/lib/retail-coupons";
import {
  findScaleBarcodeProduct,
  parseScaleBarcode,
} from "@/lib/retail-scale-barcode";
import {
  connectSerialScale,
  isWebSerialAvailable,
  type ScaleConnection,
} from "@/lib/retail-scale-serial";
import {
  allocateBillLevelDiscountPaisa,
  billLevelDiscountPaisa,
  computeRetailTax,
} from "@/lib/retail-tax";
import { belowCostViolation } from "@/lib/retail-below-cost";
import {
  belowCostViolations,
  discountableGrossPaisa,
  floatingPriceMissing,
  PRICE_BELOW_COST_ERROR,
  resolveProductSalesTax,
  typedPriceBelowCost,
} from "@/lib/retail-candela-c2-flags";
import {
  RetailLocalStorageAdapter,
  RetailOutbox,
  classifyRetailSyncResponse,
  newRetailClientRef,
  type QueuedRetailSale,
  type ConfirmedRetailSale,
  type RetailOfflineSaleOp,
} from "@/lib/retail-offline";
import {
  cheapestPriceCandidate,
  retailTileDisabled,
  retailUnitLabel,
} from "@/lib/retail-card";
import {
  parseRetailCounterView,
  RETAIL_COUNTER_VIEW_KEY,
  type RetailCounterView,
} from "@/lib/retail-counter-view";
import {
  parseRetailCounterRate,
  RETAIL_COUNTER_RATE_KEY,
  type RetailCounterRate,
} from "@/lib/retail-counter-rate";
import {
  canHoldMore,
  mergeHeldEntries,
  splitKnownServerHolds,
  type KnownServerHold,
  type ServerHeldReceipt,
} from "@/lib/retail-held-receipts";
import {
  buildResumedHeldLines,
  heldResumeMissingIds,
} from "@/lib/retail-held-resume";
import {
  COUNTER_TENDER_LABELS,
  canPutOnCredit,
  canUseTender,
  counterTenderToSaleMethod,
  bankIdForTender,
  cardBankId,
  defaultBankId,
  enabledCounterTenders,
  tenderCompletesDirectlyOnEndInView,
  putOnCreditDisabledReason,
  refusedCreditPickBlocksPay,
  resolveCheckoutPreselect,
  resolveResumeTender,
  type CounterTender,
} from "@/lib/retail-counter-payments";
import {
  resolveRetailPaymentSettings,
  type RetailPaymentSettings,
} from "@/lib/retail-payment-settings";
import {
  buildCustomerPriceMap,
  lookupCustomerPrice,
  resolveCustomerPricePaisa,
} from "@/lib/retail-customer-prices";
import {
  buildBranchPriceMap,
  lookupBranchPrice,
  resolveBranchPricePaisa,
  type BranchPriceMap,
} from "@/lib/retail-branch-prices";
import {
  addBillLine,
  duplicateRateLine,
  computeBillDiscountPaisa,
  convertLineUnitQty,
  formatBillQty,
  isQtyTextAllowed,
  multiSumForProduct,
  parseBillDiscountInput,
  qtyFromAmountPaisa,
  qtyFromText,
  receiptPercentBasePaisa,
  roundQty,
  totalBillUnits,
  updateBillLineQty,
  type BillDiscountMode,
  type BillLineIdentity,
} from "@/lib/retail-bill";
import {
  checkoutProfitItems,
  computeCheckoutLinePaisa,
  discountPercentFromUnitDiscountPaisa,
  manualDiscountPercentFromTotal,
  totalDiscountPercent,
  isValidCheckoutSaleDate,
  parseReceiptAdjustmentPaisa,
  resolveCreditCashSplit,
  validateCheckoutCompletion,
  type CheckoutPaymentStatus,
} from "@/lib/retail-checkout";
import {
  railSplitTypedTotalPaisa,
  saleMethodDisplayLabel,
  splitBreakdownText,
  validateRailSplit,
} from "@/lib/retail-split";
import { grossProfitEstimatePaisa, selectedLineProfitPaisa } from "@/lib/retail-dashboard";
import { nextF8ProfitMode, type F8ProfitMode } from "@/lib/retail-f8-profit-cycle";
import {
  isCashOverPaid,
  isCashPaidMissing,
  isCashShortPaid,
  paymentOverPaisa,
  paymentShortPaisa,
  splitOverPaisa,
  splitShortPaisa,
} from "@/lib/retail-cash-short";
import { playPaymentShortSound } from "@/app/components/alerts";
import {
  buildStickerLabels,
  retailStickersHtml,
} from "@/lib/retail-stickers";
import { RetailProductCard } from "../components/RetailProductCard";
import { BANKED_TENDERS } from "@/lib/retail-counter-payments";
import { SplitRailSection } from "./SplitRailSection";
import ClassicCounterView from "./ClassicCounterView";
import TillClock from "./TillClock";
import { DayClosePopup, SessionCard } from "../day-close/EasyDayClose";
import TillMoneyPopup, { type TillMoneyMode } from "./TillMoneyPopup";
import {
  effectiveSessionState,
  sessionGateVisible,
  sessionInputBlocked,
  sessionScopeKey,
  shouldOpenSessionPopupFromPill,
  type ScopedCashSession,
} from "@/lib/retail-session-prompt";
import { OFFLINE_BROWSER_GRACE_MS } from "@/lib/connectivity";
import AddCustomerPopup from "./AddCustomerPopup";
import BatchDetailsPopup from "./BatchDetailsPopup";
import CreditInfoPopup from "./CreditInfoPopup";
import ProductListPopup, {
  type MissedSaleRecordInput,
} from "./ProductListPopup";
import UnitDiscountInput from "./UnitDiscountInput";
import LineDiscountPercentInput from "./LineDiscountPercentInput";
import type { SalespersonOption } from "./SalespersonPicker";
import type { BankOption } from "./BankPicker";
import { RecentBillsScreen } from "./RecentBillsScreen";
import { RetailReceipt } from "../components/RetailReceipt";
import { RetailA4Invoice } from "../components/RetailA4Invoice";
import {
  shapeManualReturnReceipt,
  shapeRetailReceipt,
  shapeReturnReceipt,
  type RawRetailSale,
  type RetailReceipt as RetailReceiptData,
} from "@/lib/retail-receipt";
import { saleSlipRef, saleMethodDisplay, type RetailSaleSummaryRow } from "@/lib/retail-sales-page";
import {
  ManualReturnModal,
  ReturnModal,
  type ManualReturnSubmitLine,
  type ReturnModalLine,
} from "./ReturnModal";
// (189, Candela completion T6) The refund-share maths — the same
// pure function the server runs, so the counter's estimate of a
// mixed bill's net payable matches the stored figures.
import {
  computeSaleReturn,
  type ReturnSaleInput,
} from "@/lib/retail-sale-returns";
// (Dec 8, 2026 — Asan voice) The completed-sale announcement event
// (AvatarCompanion speaks it; no notification row is created).
import {
  RETAIL_SALE_COMPLETED_EVENT,
  type RetailSaleCompletedDetail,
} from "@/lib/voice-announcements";
import type { RetailReceiptSettings } from "@/lib/retail-receipt-settings";
import {
  resolveRetailCashSettings,
  type RetailCashSettings,
} from "@/lib/retail-cash-settings";
import { shouldKickDrawer } from "@/lib/retail-drawer";
import { idleLockDue } from "@/lib/retail-idle-lock";
import { kickCashDrawer } from "@/lib/qz-client";
import {
  sendRetailBillDirect,
  sendRetailHtmlDirect,
  effectivePrinterSettings,
} from "@/lib/retail-direct-print";
import { retailReceiptHtml } from "@/lib/retail-slip-html";
import { warmAsanPrint } from "@/lib/asanprint-client";
import { apiGet, type ReceiptData } from "@/lib/client";
import {
  counterPopupBlocksKeyAction,
  openCounterPopupLabels,
  recentBillsF9Blocked,
  resolveClassicKey,
  retailReceiptToReceiptData,
  shouldPayOnCashPaidEnd,
} from "@/lib/retail-classic-print";
import {
  classifyActiveElement,
  elementInsideDialog,
  shouldFocusEntryAfterClick,
  shouldReclaimEntryFocus,
  shouldWatchdogReclaimEntryFocus,
} from "@/lib/retail-entry-focus";
import {
  btnCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  useEscapeClose,
} from "../../components/ui";

export interface UnitRow {
  id: string;
  product_id: string;
  unit_name: string;
  factor_to_base: number;
  barcode: string | null;
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
}
export interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string | null;
  /** (155) Department link — null = General. */
  department_id: string | null;  /** Current cost per base unit — the counter catalog selects it
   *  (fetchCounterCatalog) for the checkout's Show Profit estimate.
   *  (173, Candela C5) Null for a cashier-role browser: the server
   *  never sends cost data to cashiers (margin gate). */
  cost_paisa: number | null;  retail_price_paisa: number;
  wholesale_price_paisa: number;
  base_unit: string;
  photo_url: string | null;
  stock_qty: number;
  /** Near-expiry markdown percent of the FEFO batch (167,
   *  Phase 1) — null = no markdown on this product right now. */
  markdown_percent?: number | null;
  /** (170, Candela C2) Product-master flags + per-product tax,
   *  from the counter catalog (fetchCounterCatalog). All optional
   *  — an older catalog payload simply lacks them and the safe
   *  defaults apply (discounts allowed, price change allowed,
   *  below-cost allowed, tenant GST). */
  not_for_discount?: boolean;
  allow_price_change?: boolean;
  allow_below_cost_sale?: boolean;
  floating_price?: boolean;
  user_price?: boolean;
  /** (173, Candela C5) No Barcode Print — the product is never
   *  printed on a label sheet (stickers with receipt skip it). */
  no_barcode_print?: boolean;
  sales_tax_mode?: string | null;
  sales_tax_percent?: number | string | null;
  sales_tax_value_paisa?: number | null;
  units: UnitRow[];
  tiers?: PriceTier[];
  /** (171, Candela C3) Alternate barcodes, from the counter catalog
   *  (fetchCounterCatalog). Optional — an older catalog payload
   *  simply lacks them and only the primary + unit barcodes scan. */
  altBarcodes?: string[];
  /** (owner Dec 6) The product's standing Default Discount, from
   *  the counter catalog — every price display shows the net
   *  (discounted) price for such an item. Null/absent = none. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** (owner Dec 15) Last sale rate per unit (key = unit id, ""
   *  = base unit) — net paid per piece on the most recent sale.
   *  The no-bill return starts at this rate. */
  last_sale_rates?: Record<string, number>;
}
/** (155) Department row for the counter's filter chips. */
interface DepartmentRow {
  id: string;
  branch_id: string | null;
  name: string;
  code: string | null;
  is_active: boolean;
}
export interface BranchRow {
  id: string;
  name: string;
  code: string | null;
  /** (Dec 2, slip design) Printed under the shop name on the slip. */
  address?: string | null;
  phone?: string | null;
}
export interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  credit_limit_paisa: number;
  /** Prev. Bal (Classic header) — the khata balance carried by the
   *  /api/customers record; absent on older shapes, hence optional. */
  khata_balance_paisa?: number;
  address?: string | null;
  /** (185, Candela completion T2) Discount type + per-customer
   *  override percent + group + member card, from
   *  CUSTOMER_COLUMNS. discount_percent / type_discount_percent
   *  arrive as strings (pg numeric); the effective percent is
   *  resolveCustomerDiscountPercent's job. */
  customer_type_id?: string | null;
  discount_percent?: number | string | null;
  type_discount_percent?: number | string | null;
  customer_type_name?: string | null;
  group_name?: string | null;
  card_no?: string | null;
}
export interface CartLine {
  key: string;
  productId: string;
  unitId: string | null;
  name: string;
  /** Parent product name when this line is a nested child with
   *  its own name (owner Dec 14) — shown as a small badge. */
  parentName?: string | null;
  unitName: string | null;
  baseUnit: string;
  unitPricePaisa: number;
  qty: number;
  isTierPrice?: boolean;
  /** Per-line Dis% from the bill card (0–100, default 0) — the
   *  discount is that percent of the line's gross, computed by
   *  lib/retail-checkout.ts on both sides. */
  discountPercent: number;
  /** Per-line Price override from the bill card (integer paisa,
   *  null = the resolved catalog / customer / tier price). A set
   *  override wins outright: no tier, rate or customer reprice
   *  touches the line until the cashier clears it. */
  priceOverridePaisa: number | null;
  /** Added from a weight-embedded scale barcode or a live scale
   *  reading (Wave 3 g2) — shown as a small "Scale" marker. */
  fromScale?: boolean;
  /** (188, Candela D3/I3) The line's own salesperson (SP Code).
   *  Null/absent = the line follows the bill-level salesperson.
   *  Only settable while the tenant's item-wise salesperson
   *  setting is ON; old held bills lack it and resume as none. */
  salespersonId?: string | null;
  /** Line ka apna mode (owner Dec 16): F7 wholesale par add hui
   *  line wholesale hi rehti hai — retail par naya item add ho to
   *  pehle wholesale line par Default Discount nahi lagta, price
   *  bhi nahi badalta. Absent (purani held bill) = bill mode. */
  rateMode?: RetailCounterRate;
  /** Net unit price after discount — duplicate merge identity. */
  netUnitPricePaisa?: number;
}
/** (189, Candela completion T6) One return line riding the open
 *  bill (Candela L1): a line of a COMPLETED bill being taken
 *  back on this bill. The qty is positive (how much comes back);
 *  the amount it credits is derived from the original sale's
 *  stored figures (returnSaleContext) by computeSaleReturn — the
 *  same maths the server runs at completion. */
export interface ReturnBillLine {
  key: string;
  /** retail_sale_items.id on the original bill. */
  saleItemId: string;
  name: string;
  unitName: string | null;
  /** The original line's unit price (display only). */
  unitPricePaisa: number;
  /** Qty being returned on this bill (positive, ≤ remainingQty). */
  qty: number;
  /** Qty still returnable on the original line when picked. */
  remainingQty: number;
}
export interface HeldBill {
  id: string;
  savedAt: string;
  lines: CartLine[];
  /** (189) Mixed bill: the return lines riding this bill, the
   *  original bill they reference, the reason, and the original
   *  sale's figures the refund estimate runs on. Older held
   *  bills lack them and resume with no returns. */
  returnLines?: ReturnBillLine[];
  returnReason?: string;
  returnSaleId?: string | null;
  returnBillRef?: string;
  returnCustomerId?: string | null;
  returnSaleContext?: ReturnSaleInput | null;
  discountInput: string;
  /** Added in the Phase 2 (139) hold format; older held bills
   *  (v1) lack these and readHeld fills the defaults below. */
  discountMode?: BillDiscountMode;
  counterNo: number;
  customer?: CustomerRow | null;
  /** (182) Typed walk-in name for a no-customer bill — rides the
   *  hold so a resumed bill keeps its label. Older held bills lack
   *  it and resume blank. */
  walkInName?: string;
  rateMode?: RetailCounterRate;
  tender?: CounterTender;
  /** Checkout Payment Status at hold time (145); an old held bill
   *  has none and resumes as PAID. */
  paymentStatus?: CheckoutPaymentStatus;
  givenRupees?: string;
  /** (173, Candela C5) The new bill fields ride the hold so a
   *  resumed bill is the same bill it was. Older held bills lack
   *  them and resume with the defaults. */
  salespersonId?: string | null;
  /** A bare typed name with no master row (the same fallback the
   *  bill body uses). */
  salesperson?: string;
  /** (175, Candela C6) Which bank a card / bank-transfer payment
   *  lands in. Rides the hold like the salesperson id, so a resumed
   *  bill is the same bill it was. Split legs are not held (split
   *  mode itself is not held either), so their banks reset. */
  paymentBankId?: string | null;
  additionalNote?: string;
  receiptAdjustmentInput?: string;
  receiptAdjustmentNote?: string;
  receiptType?: "primary" | "duplicate";
  receiptCopies?: number;
  printStickers?: boolean;
  /** (190, Candela completion T7) The applied gift-coupon code
   *  rides the hold so a resumed bill keeps its coupon. Older
   *  held bills lack it and resume with none. */
  couponCode?: string | null;
  /** (Dec 2, Candela rail) The "% Age Allowed" tick rides the
   *  hold so a resumed bill keeps its customer-% choice. Older
   *  held bills lack it and resume ticked. */
  customerDiscountAllowed?: boolean;
  /** (Dec 3, Candela per-bill ticks) The "Allowed" tick rides
   *  the hold so a resumed bill keeps its credit choice. Older
   *  held bills lack it and re-derive on resume (a held credit
   *  bill resumes allowed; otherwise the held customer's
   *  credit line decides). */
  creditAllowed?: boolean;
  /** (179, Candela final) Server-shared holding: the server row id
   *  when this entry came from (or was pushed to) the server, else
   *  null. `pendingSync` marks a hold that lives only on this device
   *  so far — it is pushed to the server on load / on `online`.
   *  Neither field is part of the bill the server stores. */
  serverId?: string | null;
  pendingSync?: boolean;
}
export interface SaleRow {
  id: string;
  counter_no: number;
  payment_method: string;
  /** (Dec 3, split clarity) Per-tender legs of a split bill
   *  (raw stored JSONB — camelCase keys). */
  split_legs?: { method: string; amountPaisa: number }[] | null;
  total_paisa: number;
  change_paisa: number;
  created_at: string;
  items?: { product_name: string; qty: number }[];
}

const HELD_KEY = "asantech.retail.held-bills.v1";
// The counter number is per-system (localStorage) — its key + helpers
// live in lib/retail-device-counter so Settings -> Counter Behaviour
// writes the very same value this counter reads.
// (179, Candela final) Stable per-browser device key, sent with a
// server hold so the strip can say which counter held it. It is a
// random id, not a user or tenant identifier.
const HELD_DEVICE_KEY = "asantech.retail.device-key.v1";
function getDeviceKey(): string {
  try {
    let key = localStorage.getItem(HELD_DEVICE_KEY);
    if (!key) {
      key = `counter-${crypto.randomUUID()}`;
      localStorage.setItem(HELD_DEVICE_KEY, key);
    }
    return key;
  } catch {
    return "counter-unknown";
  }
}

/** Fill the defaults an old (or server-round-tripped) held bill
 *  lacks, so it still resumes instead of being lost. Shared by
 *  readHeld (local) and the server merge below. */
function normalizeHeldBill(b: HeldBill): HeldBill {
  return {
    ...b,
    lines: (b.lines ?? []).map((l) => ({
      ...l,
      discountPercent: l.discountPercent ?? 0,
      priceOverridePaisa: l.priceOverridePaisa ?? null,
      salespersonId: l.salespersonId ?? null,
      rateMode:
        l.rateMode === "retail" || l.rateMode === "wholesale"
          ? l.rateMode
          : b.rateMode === "retail" || b.rateMode === "wholesale"
            ? b.rateMode
            : "retail",
    })),
    discountInput: b.discountInput ?? (b as { discountRupees?: string }).discountRupees ?? "",
    discountMode: b.discountMode === "percent" ? "percent" : "rupees",
    customer: b.customer ?? null,
    walkInName: b.walkInName ?? "",
    // (Nov 30: Auto removed.) A legacy held bill's "auto" (or a
    // missing rate) resolves the way Auto did — wholesale when
    // the bill's customer is wholesale/distributor type.
    rateMode:
      b.rateMode === "retail" || b.rateMode === "wholesale"
        ? b.rateMode
        : b.customer && isWholesaleCustomerType(b.customer.customer_type)
          ? "wholesale"
          : "retail",
    tender: b.tender ?? "cash",
    givenRupees: b.givenRupees ?? "",
    // (189) Mixed bill: return lines resume only with their
    // original-sale context + sale id — a partial group (an old
    // or hand-edited hold) resumes as a plain bill rather than
    // showing return lines it cannot price.
    returnLines:
      b.returnSaleId && b.returnSaleContext ? (b.returnLines ?? []) : [],
    returnReason: b.returnReason ?? "",
    returnSaleId: b.returnSaleId ?? null,
    returnBillRef: b.returnBillRef ?? "",
    returnCustomerId: b.returnCustomerId ?? null,
    returnSaleContext: b.returnSaleContext ?? null,
  };
}

function readHeld(): HeldBill[] {
  try {
    const raw = localStorage.getItem(HELD_KEY);
    const parsed = raw ? (JSON.parse(raw) as HeldBill[]) : [];
    if (!Array.isArray(parsed)) return [];
    // Everything in localStorage is local by definition: it lives
    // only on this device until syncHolds pushes it to the server.
    return parsed.map((b) => ({ ...normalizeHeldBill(b), pendingSync: true }));
  } catch {
    return [];
  }
}
function writeHeld(bills: HeldBill[]) {
  // Only LOCAL (pending-sync) holds are persisted: server holds
  // live on the server and are re-fetched on load — writing them
  // here would resurrect a hold another counter already discarded.
  const local = bills.filter((b) => !b.serverId);
  try {
    localStorage.setItem(
      HELD_KEY,
      JSON.stringify(
        local.map(({ serverId: _serverId, pendingSync: _pendingSync, ...rest }) => rest),
      ),
    );
  } catch {
    /* quota — held bills are a convenience, never the record */
  }
}

let lineSeq = 0;
const nextKey = () => `l${++lineSeq}`;

// Offline sale outbox (Wave 3 j1, lib/retail-offline.ts) — one
// queue for this device, in this browser, mirroring the till's.
const retailOutbox = new RetailOutbox(new RetailLocalStorageAdapter());

/** Line qty box (T1): raw text while focused so fractional
 *  kg/litre quantities type cleanly (".25", "0.25", "1.5") —
 *  a number input sanitises a leading "." away and a per-
 *  keystroke commit of 0 removed the line mid-typing. Commits
 *  only a complete positive number; a deliberate 0 removes the
 *  line on blur; blur resyncs to the line's live qty.
 *  (Dec 3, owner order) Sale lines pass allowNegative: the
 *  Minus key types "-" here (the global Minus shortcut is
 *  stopped, exactly as Plus is stopped in the Classic grid)
 *  and a negative qty commits — the line becomes a RETURN line
 *  on the same bill, shown red. T6 return-line boxes keep the
 *  positive-only rule (their qty is a return amount already). */
function LineQtyInput({
  qty,
  onQty,
  ariaLabel,
  allowNegative = false,
}: {
  qty: number;
  onQty: (qty: number) => void;
  ariaLabel: string;
  allowNegative?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      className={`h-8 w-10 bg-transparent text-center text-xs font-semibold outline-none max-lg:h-11 ${
        qty < 0 ? "text-red-300" : "text-ink"
      }`}
      type="text"
      inputMode="decimal"
      value={text ?? String(qty)}
      onFocus={() => setText(String(qty))}
      onBlur={() => {
        if (text !== null && text.trim() !== "") {
          const n = qtyFromText(text);
          if (n !== null && n === 0) onQty(0);
        }
        setText(null);
      }}
      onChange={(e) => {
        // (Dec 30, 2026) Same 3-decimal text guard as the
        // Classic grid cell: a 4th decimal digit is refused at
        // the keystroke, so the typed quantity is exactly the
        // committed quantity — never silently rounded into a
        // different one (owner: miqdar kahin badle nahi).
        if (!isQtyTextAllowed(e.target.value, allowNegative)) return;
        setText(e.target.value);
        const n = qtyFromText(e.target.value);
        if (n !== null && (allowNegative ? n !== 0 : n > 0)) onQty(n);
      }}
      onKeyDown={(e) => {
        // The Minus KEY types "-" in a sale line's qty box —
        // everywhere else it keeps its shortcut (search ↔ Cash
        // Paid). Stopping propagation is the whole mechanism,
        // the same one Plus uses in the Classic grid.
        if (allowNegative && e.key === "-") e.stopPropagation();
      }}
      aria-label={ariaLabel}
    />
  );
}

export default function CounterApp() {
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Notice auto-dismiss (owner report Nov 22): every notice — the
  // held-bill banner included — dismisses itself after 8 seconds
  // (long enough to read, then gone on its own) and carries a × so
  // one tap dismisses it sooner. The timer resets whenever a new
  // notice appears; a dismissed notice never reappears for the
  // same event because nothing re-sets it (hold sets it once,
  // resume/discard clear it — see resumeHeld / discardHeld).
  // Errors (errorMsg) are NOT auto-dismissed; since Dec 3 they
  // carry a × like every other bar (owner order).
  // Printer warm-up: detection paid at till load, never at End.
  useEffect(() => { warmAsanPrint(); }, []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [belowCostPopup, setBelowCostPopup] = useState<{ title: string; message?: string } | null>(null);
  // Discount popup OK (owner Dec 16): field khali na ho — purani
  // value wapas dikhe aur focus usi field par jaye.
  const belowCostReturnFocusRef = useRef<HTMLInputElement | null>(null);
  const openBelowCostPopup = (msg: string, title = "Discount blocked") => {
    const active = document.activeElement;
    belowCostReturnFocusRef.current =
      active instanceof HTMLInputElement ? active : null;
    setBelowCostPopup(title === "Discount blocked" ? { title, message: msg } : { title });
  };
  const closeBelowCostPopup = () => {
    setBelowCostPopup(null);
    const field = belowCostReturnFocusRef.current;
    belowCostReturnFocusRef.current = null;
    requestAnimationFrame(() => {
      field?.focus();
      field?.select();
    });
  };
  const [busy, setBusy] = useState(false);
  // (Audit fix Dec 15, duplicate bill guard) `busy` is state — it
  // flips only on re-render, so a double End in the same tick ran
  // completeCheckoutSale twice and each run minted a FRESH
  // clientRef: two bills, stock deducted twice. The in-flight ref
  // flips synchronously, and the pending clientRef is minted ONCE
  // per bill and reused by every retry (PIN approval, negative-
  // stock confirm, resubmit after a failure) until the bill
  // completes or queues offline (afterSale clears it) — an
  // identical resubmit then returns the SAME bill server-side.
  const saleInFlightRef = useRef(false);
  const pendingClientRef = useRef<string | null>(null);

  const [products, setProducts] = useState<ProductRow[]>([]);
  // (speed-46810, owner Dec 8) The counter no longer loads the
  // whole catalog (46,810 products ≈ 30 MB / ~20 s). `products`
  // is now only the CURRENT slice — the browse set on open, or
  // the last server search's results. Every product ever fetched
  // accumulates in this cache so the scan index, the billed-line
  // lookups and the scale-barcode lookup keep working after the
  // slice changes. A cached stock figure is a preview only — the
  // sale transaction re-reads stock server-side, exactly as the
  // full catalog was. `browseRef` is the open-time shelf (first
  // 240 by name) the grid returns to when the search clears;
  // `catalogSeq` re-runs the search effect after a reload (a
  // post-sale load must not leave a stale search's grid empty).
  const [productCache, setProductCache] = useState<Map<string, ProductRow>>(new Map());
  const productCacheRef = useRef(productCache);
  productCacheRef.current = productCache;
  const browseRef = useRef<ProductRow[]>([]);
  const [catalogSeq, setCatalogSeq] = useState(0);
  // (speed Dec 18) Scope of the last catalog load actually
  // requested, "<branchId>|<counterNo>" ("*" = the server resolved
  // the branch, first open). The branch/counter effect compares
  // against it so one open loads once and only a genuine
  // branch/counter switch reloads — the old mount effect depended
  // on loadRecent, whose identity changed when the branch
  // resolved, so opening the till fired the whole load storm
  // again (catalog with NO branch args, recent, salespersons,
  // banks, focus steal).
  const loadedScopeRef = useRef<string | null>(null);
  // (Dec 14, owner: code search late load hota hai) Exact-code
  // mirror of the cache for the search effect: a code fetched
  // before resolves from here in the same keystroke, before any
  // server round-trip. First-wins per code, same precedence as
  // codeIndex (barcode/unit/alt before SKU is applied at lookup).
  const exactCodeCacheRef = useRef({
    byBarcode: new Map<string, ProductRow>(),
    bySku: new Map<string, ProductRow>(),
  });
  const accumulateProducts = useCallback((list: ProductRow[]) => {
    if (list.length === 0) return;
    for (const p of list) {
      const codes = [
        p.barcode,
        ...p.units.map((u) => u.barcode),
        ...(p.altBarcodes ?? []),
      ];
      for (const c of codes) {
        if (c && !exactCodeCacheRef.current.byBarcode.has(c)) {
          exactCodeCacheRef.current.byBarcode.set(c, p);
        }
      }
      if (!exactCodeCacheRef.current.bySku.has(p.sku)) {
        exactCodeCacheRef.current.bySku.set(p.sku, p);
      }
    }
    setProductCache((prev) => {
      const next = new Map(prev);
      for (const p of list) next.set(p.id, p);
      return next;
    });
  }, []);
  // (speed Dec 18) Local stock preview after a completed sale:
  // decrement the cached stock_qty for the sold lines instead of
  // refetching the whole counter after every bill. Preview only —
  // the sale transaction re-reads stock server-side, and the next
  // search/scan slice for a product carries its fresh figure.
  // Deltas are in base units (qty x factor_to_base); a negative
  // typed return line therefore puts stock back.
  const applyLocalStockDelta = useCallback((deltas: Map<string, number>) => {
    if (deltas.size === 0) return;
    const updated = new Map<string, ProductRow>();
    for (const [id, delta] of deltas) {
      const p = productCacheRef.current.get(id);
      if (p && delta !== 0) {
        updated.set(id, { ...p, stock_qty: p.stock_qty - delta });
      }
    }
    if (updated.size === 0) return;
    setProductCache((prev) => {
      const next = new Map(prev);
      for (const [id, p] of updated) if (next.has(id)) next.set(id, p);
      return next;
    });
    setProducts((prev) => prev.map((p) => updated.get(p.id) ?? p));
    browseRef.current = browseRef.current.map((p) => updated.get(p.id) ?? p);
    for (const map of [
      exactCodeCacheRef.current.byBarcode,
      exactCodeCacheRef.current.bySku,
    ]) {
      for (const [code, p] of map) {
        const u = updated.get(p.id);
        if (u) map.set(code, u);
      }
    }
  }, []);
  const cachedProducts = useMemo(
    () => [...productCache.values()],
    [productCache],
  );
  // (155) Departments for the filter chips below the search bar.
  // "all" = every department, "general" = products with no
  // department, otherwise one department's id. Chips render only
  // when the tenant has departments (retail has none).
  const [departments, setDepartments] = useState<DepartmentRow[]>([]);
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [tierPricingEnabled, setTierPricingEnabled] = useState(true);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState<string>("");
  // True once the catalog load has settled which branch this
  // counter sells from (owner Dec 13 session-popup flash: the
  // session verdict must never be fetched for the unresolved
  // branch-less scope — it reads "not_open" while Branch 1's
  // session is open, flashing the gate).
  const [branchResolved, setBranchResolved] = useState(false);
  const [counterNo, setCounterNo] = useState<number>(1);
  // User ki apni till identity (owner 99, Owner 2 98, Counter 1
  // user 1...) — server se aati hai, device counter se upar hai.
  const [myTillCounterNo, setMyTillCounterNo] = useState<number | null>(null);
  // (owner Dec 22, 2026) The next invoice number for this till,
  // shown beside the Customer button in Classic + Cards. Server
  // truth only, scope-tagged (branch + counter): the display
  // reads it through nextInvoiceForScope, so a branch/counter/
  // session change or a stale response never paints another
  // counter's number, and unknown shows nothing. The seq guard
  // drops any load/refresh that was issued before a newer
  // refresh (e.g. a catalog load landing after a sale).
  const [nextInvoice, setNextInvoice] = useState<NextInvoiceState | null>(
    null,
  );
  const nextInvoiceSeqRef = useRef(0);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // (speed Dec 18) Mirrors for async completions: a catalog load
  // landing mid-typing must not overwrite the search grid with
  // the browse shelf, and the search effect's cleanup uses the
  // scope to tell a catalogSeq-only re-run (same query/branch/
  // counter — keep the pending search alive) from a real query
  // change (abort the stale one).
  const searchValueRef = useRef("");
  searchValueRef.current = search;
  const searchScopeRef = useRef("");
  searchScopeRef.current = `${branchId}|${counterNo}|${search.trim()}`;
  // Cards key parity (Dec 1, design train): the Cards rail fields
  // the F4 / Slash / Minus cycles move focus between — the
  // customer search input (F4's first landing), the attached-
  // customer Clear button (F4's landing when a customer is on
  // the bill, mirroring Classic's Change button), and the rail
  // Discount input (the Cards Receipt Disc).
  // (Dec 8 ~19:45, owner Wholesale F7 flow) Cards parity for
  // the Classic sequence: in Wholesale a search Enter / tile
  // pick only SELECTS the item into this pending strip —
  // Qty Enter -> Price, Price Enter adds, cursor back to the
  // search bar. Retail Cards behaviour is unchanged.
  const [cardsWholesalePick, setCardsWholesalePick] = useState<{
    product: ProductRow;
    unit: ProductRow["units"][number] | null;
  } | null>(null);
  const [cardsWholesaleQtyText, setCardsWholesaleQtyText] = useState("1");
  const [cardsWholesalePriceText, setCardsWholesalePriceText] = useState("");
  const [cardsWholesaleError, setCardsWholesaleError] = useState<string | null>(null);
  const cardsWholesaleQtyRef = useRef<HTMLInputElement>(null);
  const cardsWholesalePriceRef = useRef<HTMLInputElement>(null);
  const cardsCustomerSearchRef = useRef<HTMLInputElement>(null);
  const cardsCustomerClearRef = useRef<HTMLButtonElement>(null);
  const cardsDiscountRef = useRef<HTMLInputElement>(null);

  // Bill tally scroll: the lines list is a scroll region; after a
  // scan/add the last line (the one just touched — the tally rule
  // keeps it at the bottom) must be visible. addLine sets the flag;
  // the effect below scrolls once the new state has rendered.
  // Stepper edits and removals do NOT set it, so checking a line
  // further up is never yanked away.
  const billListRef = useRef<HTMLDivElement>(null);
  // (Dec 6, owner: a re-scanned item "end pr ay update ho k") The
  // Classic grid's scroll container — the same scroll-to-bottom
  // the Cards list gets, so the just-touched (bottom) line is
  // visible in Classic too.
  const classicGridRef = useRef<HTMLDivElement>(null);
  const billRailRef = useRef<HTMLElement>(null);
  const billTouchedRef = useRef(false);
  // (Dec 6, owner) Set by addLine alongside billTouchedRef: the
  // just-added / re-scanned line (always last after an add —
  // append or merge-move) becomes the SELECTED line, so the
  // highlight and the rail panel (Items Disc, F6 cost, F8
  // profit, On Hand) follow the item the cashier just scanned
  // instead of staying pinned to a line clicked earlier.
  const selectTouchedLineRef = useRef(false);
  const publishDisplayRef = useRef<((state: "bill" | "completed") => void) | null>(null);

  // Product view (Oct 2026): the card grid or the compact list,
  // switched by the Cards/List toggle next to the search field.
  // The choice is this device's preference (localStorage, like the
  // counter number); default is "cards" — the grid as before.
  const [view, setView] = useState<RetailCounterView>("cards");
  const changeView = (next: RetailCounterView) => {
    setView(next);
    try {
      localStorage.setItem(RETAIL_COUNTER_VIEW_KEY, next);
    } catch {
      /* ignore — the toggle still works for this session */
    }
  };
  // Classic is desktop-only (Nov 2026): below lg the option is
  // hidden from the toggle and a stored "classic" renders the card
  // grid instead, so the mobile counter is untouched.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const isClassic = view === "classic" && isDesktop;
  const classicModeRef = useRef(false);
  classicModeRef.current = isClassic;
  const classicEntryRef = useRef<HTMLInputElement>(null);
  // Classic Print checkbox: when on, the receipt auto-prints after
  // a completed sale (Classic only — the card/list flow keeps its
  // manual Print Receipt button).
  const [printReceipt, setPrintReceipt] = useState(true);
  // (Dec 2, Candela rail — owner: "inka dakho or apna dakho";
  // Dec 3 ~00:18: "hamra b candela jesa e hona chahye") The
  // rail's three Candela ticks — all BILL-level, tickable on
  // any bill including a Walking Customer bill, exactly as
  // Candela's header checkboxes are. "% Age Allowed": EVERY
  // percentage discount applies to this bill — the attached
  // customer's discount % AND a % typed in the Receipt Disc box
  // (Dec 3, owner: "% allowed m off kia tha but phr b lga" —
  // unticked, the % box is dead and any typed % clears; a flat
  // Rs discount still works). Default on — today's behaviour;
  // resets on attach/clear, rides the hold. "Print Balance": the slip carries the
  // customer's balance lines (default on — today's slip;
  // per-session state, no tenant_settings column exists for
  // it). "Allowed": THIS bill may be sold on credit — a
  // per-bill flag, never a customer-record write (the Dec 2
  // PATCH-the-limit wiring is superseded). A fresh bill
  // defaults it ON when the attached customer has a credit
  // line, OFF otherwise (defaultBillCreditAllowed); the credit
  // paths below refuse while it is OFF, and the server's own
  // limit + supervisor-PIN rules still guard the sale itself.
  const [customerDiscountAllowed, setCustomerDiscountAllowed] = useState(true);
  // (Dec 3 ~01:49, owner: "print balance by default off rhna
  // chahye") Print Balance starts OFF — a fresh session/bill is
  // unticked; the cashier ticks it when the balance should print.
  const [printBalance, setPrintBalance] = useState(false);
  const [creditAllowed, setCreditAllowed] = useState(false);
  const creditAllowedRef = useRef(false);
  creditAllowedRef.current = creditAllowed;
  // (Audit fix, Dec 6, 2026) Set when a Credit pick is refused
  // because "Allowed" is OFF: the next pay attempt (End, Cash
  // button, modal Complete) refuses once with the same notice
  // instead of silently completing as cash (see
  // refusedCreditPickBlocksPay). Cleared by an explicit tender
  // pick, by ticking Allowed ON, by a customer change / fresh
  // bill (deriveCreditAllowed), and by the refusal itself.
  const creditPickRefusedRef = useRef(false);
  // Re-derive the bill's Allowed default from a customer (or
  // none) — attach / detach / fresh bill / hold-clear / sale.
  // The ref moves synchronously so the tender gates below see
  // the fresh value in the same handler (attach selects the
  // Credit mode right after deriving).
  const deriveCreditAllowed = (c: CustomerRow | null) => {
    const next = defaultBillCreditAllowed(c?.credit_limit_paisa);
    creditAllowedRef.current = next;
    setCreditAllowed(next);
    // A customer change / fresh bill ends any refused-Credit-pick
    // intent from the previous bill state.
    creditPickRefusedRef.current = false;
  };

  // Draft safe (owner Dec 16): bill lines is device par autosave,
  // disconnect/reload par wahi draft wapas (12 ghante tak). Bill
  // complete/clear par draft khud saaf. Order queue clientRef
  // idempotent hai — duplicate/miss/mix nahi.
  const [lines, setLines] = useState<CartLine[]>(() => {
    try {
      const raw = window.localStorage.getItem("asantech.counter-draft.v1");
      if (!raw) return [];
      const draft = JSON.parse(raw) as { at?: number; lines?: CartLine[] };
      if (!draft.at || Date.now() - draft.at > 12 * 60 * 60 * 1000) return [];
      return Array.isArray(draft.lines) ? draft.lines : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      if (lines.length === 0) {
        window.localStorage.removeItem("asantech.counter-draft.v1");
      } else {
        window.localStorage.setItem(
          "asantech.counter-draft.v1",
          JSON.stringify({ at: Date.now(), lines }),
        );
      }
    } catch { /* storage full/blocked: bill screen par hai */ }
  }, [lines]);
  const [discountInput, setDiscountInput] = useState("");
  const [discountMode, setDiscountMode] = useState<BillDiscountMode>("rupees");
  // (Dec 3, % Age gate) The ONE funnel for the "% Age Allowed"
  // tick and the discount fields: unticking clears a typed %
  // discount on the spot (no stale % survives the tick), and the
  // % mode/input refuse while the tick is off — the flat Rs
  // discount is never gated. Every surface (Classic rail, Cards
  // totals, checkout modal) drives these same handlers.
  const changeCustomerDiscountAllowed = (next: boolean) => {
    setCustomerDiscountAllowed(next);
    if (!next && discountMode === "percent") {
      setDiscountInput("");
      setDiscountMode("rupees");
    }
  };
  const changeDiscountMode = (mode: BillDiscountMode) => {
    if (!canDo("discount")) return;
    if (mode === "percent" && !customerDiscountAllowed) return;
    setDiscountMode(mode);
  };
  // Checkout modal (145, Xona parity Nov 2026): the tender, the
  // payment status, the amount received, the sale date, the sales
  // person and the note live HERE, in the modal — the bill rail no
  // longer completes a bill inline. Cash is the default method; the
  // sales person persists across sales in the session (it is the
  // same person all day), while the note and the received amount
  // reset with every sale.
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  // User Price popup (T1, Candela completion): a floating-price
  // product added without a price parks here until the cashier
  // types its price (Enter loads the line at that price; Esc /
  // backdrop cancels the add — no line lands). The pending add
  // carries everything addLine needs to replay it.
  const [pendingFloating, setPendingFloating] = useState<{
    product: ProductRow;
    unit: UnitRow | null;
    qty: number;
    fromScale: boolean;
  } | null>(null);
  const [floatingPriceText, setFloatingPriceText] = useState("");
  const [floatingPriceError, setFloatingPriceError] = useState<string | null>(null);
  const pendingFloatingRef = useRef(false);
  pendingFloatingRef.current = pendingFloating !== null;
  const [checkoutMethod, setCheckoutMethod] = useState<CounterTender>("cash");
  const [checkoutStatus, setCheckoutStatus] = useState<CheckoutPaymentStatus>("paid");
  // Split payment (Dec 3, 2026 — owner: "split ka popup ni
  // chahye split udr e side cart m set kr k pay kr skyn"): the
  // split is set in the side rail — one amount field per
  // tender, legs must sum to the NET TOTAL, Pay/End completes
  // from the rail. No popup. A Credit leg needs an attached
  // customer + the Allowed tick and posts to the khata.
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<
    Partial<Record<CounterTender, string>>
  >({});
  const [splitBanks, setSplitBanks] = useState<
    Partial<Record<CounterTender, string | null>>
  >({});
  // The rail split's validation message — shown in the section
  // only after a pay attempt (typing never nags).
  const [splitError, setSplitError] = useState<string | null>(null);
  // (Dec 3, owner: every bar carries a ×) A split failure sets
  // the SAME message in the split section and the top bar —
  // dismissing either × clears both copies of that one message
  // (a different top-bar error is never touched).
  const dismissSplitError = () => {
    if (splitError && errorMsg === splitError) setErrorMsg(null);
    setSplitError(null);
  };
  const dismissTopError = () => {
    if (errorMsg && splitError === errorMsg) setSplitError(null);
    setErrorMsg(null);
  };
  // Resumed-credit intent (batch (a) fix, found by the staging
  // drive Nov 18 2026): resumeHeld restores a held Udhaar bill as
  // cash + UNPAID (the 145 rule), but openCheckout used to reset
  // the status to PAID on every open — so the resumed credit intent
  // died the moment the modal opened and the bill would have paid
  // as cash. This ref carries the intent across the open (and
  // across a cancel + reopen). An explicit tender pick, a fresh
  // bill, a hold, a detach or a completed sale clears it, so it
  // can never leak into the next bill.
  const resumedCreditRef = useRef(false);
  const [receivedRupees, setReceivedRupees] = useState("");
  const [saleDate, setSaleDate] = useState(() => todayInKarachi());
  const [salesperson, setSalesperson] = useState("");
  // (173, Candela C5) Salesperson master — one id + name state,
  // shared by the header strip picker and the checkout modal
  // picker. The bare name stays for older bills / a typed name
  // with no master row (the server resolves the id first).
  const [salespersonId, setSalespersonId] = useState<string | null>(null);
  const [salespersons, setSalespersons] = useState<SalespersonOption[]>([]);
  // (175, Candela C6) Bank master — one list + the picked bank for
  // the single tender and for each split leg. The bank is required
  // only when the tenant has at least one bank; with no banks the
  // sale completes unassigned (see the Complete gate below).
  const [banks, setBanks] = useState<BankOption[]>([]);
  const [paymentBankId, setPaymentBankId] = useState<string | null>(null);
  // (173, Candela C5) Additional Comments (bottom strip), receipt
  // adjustment (rail, rupees text) + its reason (modal), receipt
  // type + copies (bottom strip), stickers with receipt, and the
  // server's margin gate (owner / supervisor only).
  const [additionalNote, setAdditionalNote] = useState("");
  const [receiptAdjustmentInput, setReceiptAdjustmentInput] = useState("");
  const [receiptAdjustmentNote, setReceiptAdjustmentNote] = useState("");
  const [receiptType, setReceiptType] = useState<"primary" | "duplicate">("primary");
  const [receiptCopies, setReceiptCopies] = useState(1);
  const [printStickers, setPrintStickers] = useState(false);
  const [canViewMargin, setCanViewMargin] = useState(false);
  // Per-user permission ticks (Dec 9): fail closed until the
  // counter load answers (owner Dec 19, 2026: money/admin till
  // buttons must not flash for a counter before ticks arrive);
  // unticked work hides here and 403s at the API regardless.
  const [myPermissions, setMyPermissions] = useState<string[] | null>(null);
  const canDo = (key: string) =>
    myPermissions !== null && myPermissions.includes(key);
  const myPermissionsRef = useRef<string[] | null>(null);
  myPermissionsRef.current = myPermissions;
  const canAddCustomer = canDo("customers_manage");
  // Branch lock: only the owner can switch branch at the counter.
  const [canSwitchBranch, setCanSwitchBranch] = useState(false);
  const [checkoutNote, setCheckoutNote] = useState("");
  // (173, Candela C5) Line return — the modal's target: the bill
  // + its lines with the still-returnable quantity each. Voided
  // bills never open it (nothing left to return).
  // (189, Candela completion T6) The target also carries the
  // mode: "return" records a standalone return (today's flow);
  // "mixed" adds the picked lines to the OPEN bill as return
  // lines (Candela L1). The mixed mode needs the original
  // bill's customer + its stored figures (the refund estimate
  // runs computeSaleReturn on them, the server's own maths).
  const [returnTarget, setReturnTarget] = useState<{
    saleId: string;
    billRef: string;
    totalPaisa: number;
    lines: ReturnModalLine[];
    mode: "return" | "mixed";
    customerId: string | null;
    customerName: string | null;
    saleContext: ReturnSaleInput;
  } | null>(null);
  const [returnLoading, setReturnLoading] = useState(false);
  // (192) Manual (bill-less) return form — opened from the
  // Classic Return panel / Cards Recent Bills ("Return without
  // a bill"). Same submit+print flow as a bill return, minus
  // the bill.
  const [manualReturnOpen, setManualReturnOpen] = useState(false);
  // (189) The open bill's return lines (mixed bill): lines of
  // ONE completed bill being taken back on this bill, the
  // reason, and the original sale's figures. Empty = a plain
  // bill, exactly as before.
  const [returnLines, setReturnLines] = useState<ReturnBillLine[]>([]);
  const [returnReason, setReturnReason] = useState("");
  const [returnSaleId, setReturnSaleId] = useState<string | null>(null);
  const [returnBillRef, setReturnBillRef] = useState("");
  const [returnCustomerId, setReturnCustomerId] = useState<string | null>(null);
  const [returnSaleContext, setReturnSaleContext] =
    useState<ReturnSaleInput | null>(null);
  // (189) Alt+R signal for Classic's return panel (the
  // retrieveSignal pattern).
  const [returnSignal, setReturnSignal] = useState(0);
  const [showProfit, setShowProfit] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [paymentSettings, setPaymentSettings] = useState<RetailPaymentSettings>({
    retail_card_payments_enabled: false,
    retail_jazzcash_enabled: false,
    retail_easypaisa_enabled: false,
  });
  const [held, setHeld] = useState<HeldBill[]>([]);
  // (179) The merged strip: server holds + pending local holds.
  // heldRef only updates when React renders — a merge running
  // between a hold's POST and the next render reads a STALE ref, so
  // it cannot be the merge's source of known-server holds (drive
  // runs 2-3: server row exists, strip drops to [0/2]). The holds
  // THIS counter created live in serverHeldRef instead, updated
  // synchronously in the same block as setHeld.
  const heldRef = useRef(held);
  heldRef.current = held;
  // (179) Server holds this counter created, tracked synchronously
  // (see splitKnownServerHolds): added in holdCurrent the moment
  // the POST returns 201, removed in resumeHeld / discardHeld the
  // moment the bill leaves the strip — both before any render.
  const serverHeldRef = useRef<KnownServerHold[]>([]);
  // (Dec 8, owner hold-limit bug) Strip vs server desync guard:
  // the strip merged server holds only on mount/online/refresh,
  // so holds made since (another tab/counter, or a stale merge)
  // were invisible — strip read [1/5] while the server cap check
  // correctly counted 5 rows and refused the hold. Only the
  // LATEST sync may apply its merge; a slow stale GET resolving
  // after a newer sync must never overwrite fresher state.
  const syncHoldsSeqRef = useRef(0);
  const [recentSales, setRecentSales] = useState<SaleRow[]>([]);

  // Receipt printing: the shop / cashier names come from /api/me
  // (the CreditApp pattern); lastReceipt is the armed slip — set at
  // completion time from the POST response (never refetched) and by
  // the Recent Bills reprint from GET /api/retail/sales/[id].
  const [shopName, setShopName] = useState<string | null>(null);
  const [cashierName, setCashierName] = useState<string | null>(null);
  const [myUserId, setMyUserId] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<RetailReceiptData | null>(null);
  // A4 Sales Invoice preview (owner Dec 12, 2026 — Nimbus-style
  // A4): the receipt the preview modal shows + prints. Null =
  // no preview open; opening it never disturbs the armed thermal
  // receipt above.
  const [a4Receipt, setA4Receipt] = useState<RetailReceiptData | null>(null);
  // Receipt customisation (092, Xona parity Phase 6): the tenant's
  // logo / thank-you note / "Scan to Pay" QR, loaded once with the
  // counter and passed to every receipt shaping call — fresh sale,
  // credit sale, offline queue and reprint all print the same slip.
  const [receiptSettings, setReceiptSettings] =
    useState<RetailReceiptSettings | null>(null);

  // Cash truth (165, Phase 2): the drawer-kick + idle-lock
  // settings and the invoice printer name, loaded once with the
  // counter. Defaults are the safe ones (drawer off, never locks)
  // until the owner switches them on in System Configuration.
  const [cashSettings, setCashSettings] = useState<RetailCashSettings>(() =>
    resolveRetailCashSettings(null),
  );
  const [invoicePrinter, setInvoicePrinter] = useState<string | null>(null);
  // (237, owner Dec 14) Label + A4/Report printer names ride the
  // same counter payload for direct printing.
  const [labelPrinter, setLabelPrinter] = useState<string | null>(null);
  const [reportPrinter, setReportPrinter] = useState<string | null>(null);
  // Idle auto-lock (165): the till locks after the owner's
  // configured idle minutes. The bill is KEPT — locking never
  // clears work in progress — and the sign-in PIN unlocks it.
  const lastActivityRef = useRef(Date.now());
  const [locked, setLocked] = useState(false);
  const [unlockPassword, setUnlockPin] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // Customer + rate (039, C2): the picker searches the shared
  // customer database. (Nov 30: Auto removed.) The rate toggle
  // follows the attached customer (wholesale / distributor
  // customers bill wholesale — attachCustomer below) and the
  // cashier can override it per bill (F7 / click); the chosen
  // mode is sent to the server, which applies it verbatim and
  // remains the source of truth. Credit sales need a customer.
  const [customerQuery, setCustomerQuery] = useState("");
  // (182) Typed walk-in name for a no-customer bill (owner order
  // Nov 27: "Walking Customer" must not be fixed) — a per-bill
  // label printed on the receipt; typing it never creates a
  // customer record. Sent only when no customer is attached.
  // (Owner order Nov 29 ~03:48: "walking custimer by default
  // value m likha ay") The field comes PRE-FILLED with the text
  // "Walking Customer" as its actual value on every fresh bill —
  // the cashier overwrites it with any name; clearing it falls
  // back to "Walking Customer" exactly as before (blank is never
  // sent, the server coalesce prints the same words).
  const [walkInName, setWalkInName] = useState("Walking Customer");
  const [customerResults, setCustomerResults] = useState<CustomerRow[]>([]);
  // The query the last customer search actually answered (Nov 30):
  // the "No customer found" line shows only once the search for
  // the CURRENT query has settled empty — never as a pre-fetch
  // flash while results are still on their way.
  const [customerSearchedQuery, setCustomerSearchedQuery] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRow | null>(null);
  // Settled-empty customer search (Nov 30): true only when the
  // search for the current query has answered with no matches —
  // drives the "No customer found" line on every search surface.
  const customerNoMatch =
    customerSearchedQuery !== "" &&
    customerSearchedQuery === customerQuery.trim() &&
    customerResults.length === 0 &&
    !selectedCustomer;
  const selectedCustomerRef = useRef<CustomerRow | null>(null);
  selectedCustomerRef.current = selectedCustomer;
  // Attaching a saved customer supersedes the typed walk-in label
  // (the customer's own name is the identity from then on).
  useEffect(() => {
    if (selectedCustomer) setWalkInName("");
  }, [selectedCustomer]);
  // (Dec 2, owner order) The counter header shows ONE balance
  // figure, Candela-style: "Prev. Bal" = the attached customer's
  // outstanding khata balance (Rs 0 for a Walking Customer).
  // Supersedes the Nov 30 Receivable + Payable pair, which
  // showed the same figure twice and confused. (The counter API
  // still returns payable_paisa for other surfaces; the A-05
  // Receivable and Payable Report is untouched.)
  // Wave 2 (b4/b6): schemes for the bill preview + loyalty state.
  // The preview uses the same pure evaluation as the server; the
  // sale transaction re-evaluates and remains the source of truth.
  const [schemes, setSchemes] = useState<RetailScheme[]>([]);
  // (speed-46810) Slice loads carry only their own schemes (the
  // full ~27k list made every counter response ~8.5 MB). Merge by
  // id so an item found by search/scan keeps its default discount
  // in the preview; never replace with a smaller slice set.
  const mergeSchemes = useCallback((incoming: RetailScheme[] | undefined) => {
    if (!incoming || incoming.length === 0) return;
    setSchemes((prev) => {
      const byId = new Map(prev.map((s) => [s.id, s]));
      for (const s of incoming) byId.set(s.id, s);
      return [...byId.values()];
    });
  }, []);
  // (Audit fix Dec 15) Search slices carry only their own
  // products' branch-price overrides (the whole branch set on
  // every keystroke was part of the 18-24s search) — merge them
  // into the map the full load built, like mergeSchemes.
  const mergeBranchPriceOverrides = useCallback(
    (
      incoming:
        | {
            branch_id: string;
            product_id: string;
            unit_id: string | null;
            retail_price_paisa: number | null;
            wholesale_price_paisa: number | null;
          }[]
        | undefined,
    ) => {
      if (!incoming || incoming.length === 0) return;
      const sliceMap = buildBranchPriceMap(incoming);
      setBranchPrices((prev) =>
        prev ? new Map([...prev, ...sliceMap]) : sliceMap,
      );
    },
    [],
  );
  // (speed Dec 18) One in-flight counter slice per
  // branch|counter|param|value, shared by the search effect,
  // addByCodeRemote, lookupByCodeRemote and searchCounterProducts:
  // pressing Enter on a code whose search fetch is already flying
  // joins that promise instead of firing a second identical
  // request. Accumulate/merge runs once, inside the shared
  // promise. The AbortController is waiter-counted — a caller
  // that no longer needs the slice releases it, and the fetch is
  // aborted (on a microtask, so an immediate re-acquire of the
  // same key cancels the abort) only when the last waiter leaves.
  type CounterSlice = {
    list: ProductRow[];
    schemes?: RetailScheme[];
    branchPriceOverrides?: Parameters<typeof mergeBranchPriceOverrides>[0];
  };
  const sliceInFlightRef = useRef(
    new Map<
      string,
      {
        promise: Promise<CounterSlice>;
        controller: AbortController;
        waiters: number;
        settled: boolean;
      }
    >(),
  );
  const fetchCounterSlice = useCallback(
    (
      param: "barcode" | "q" | "ids",
      value: string,
      opts?: { rates?: boolean },
    ) => {
      // (speed Dec 18) A rates slice carries last_sale_rates
      // (manual-return default rate); it must never join a
      // plain in-flight slice for the same code, which lacks
      // them — the rates flag is part of the sharing key.
      const key = `${branchId}|${counterNo}|${param}|${value}|${opts?.rates ? "rates" : ""}`;
      let entry = sliceInFlightRef.current.get(key);
      if (!entry) {
        const controller = new AbortController();
        // Search slice timeout: a hung main must clear
        // "Searching…" (owner Dec 23 mouse load icon).
        const sliceTimer = setTimeout(() => controller.abort(), 10_000);
        const promise = (async (): Promise<CounterSlice> => {
          const params = new URLSearchParams();
          if (branchId) params.set("branchId", branchId);
          params.set("counterNo", String(counterNo));
          params.set(param, value);
          if (opts?.rates) params.set("rates", "1");
          const res = await fetch(`/api/retail/counter?${params.toString()}`, {
            signal: controller.signal,
          });
          const data = await res.json().catch(() => ({}));
          const list = (data.products ?? []) as ProductRow[];
          accumulateProducts(list);
          mergeSchemes(data.schemes);
          mergeBranchPriceOverrides(data.branchPriceOverrides);
          return {
            list,
            schemes: data.schemes,
            branchPriceOverrides: data.branchPriceOverrides,
          };
        })();
        entry = { promise, controller, waiters: 0, settled: false };
        sliceInFlightRef.current.set(key, entry);
        const done = () => {
          clearTimeout(sliceTimer);
          entry!.settled = true;
          if (sliceInFlightRef.current.get(key) === entry) {
            sliceInFlightRef.current.delete(key);
          }
        };
        void promise.then(done, done);
      }
      entry.waiters += 1;
      let released = false;
      return {
        promise: entry.promise,
        release: (abortIfLast: boolean) => {
          if (released) return;
          released = true;
          entry!.waiters -= 1;
          if (abortIfLast && entry!.waiters <= 0 && !entry!.settled) {
            queueMicrotask(() => {
              if (entry!.waiters <= 0 && !entry!.settled) {
                entry!.controller.abort();
                if (sliceInFlightRef.current.get(key) === entry) {
                  sliceInFlightRef.current.delete(key);
                }
              }
            });
          }
        },
      };
    },
    [branchId, counterNo, accumulateProducts, mergeSchemes, mergeBranchPriceOverrides],
  );
  // (speed Dec 18) Pending add-by-code guard: a double Enter (or
  // Enter + scan of the same code) while the remote lookup is in
  // flight joins the first add instead of adding the item twice.
  // Cleared on settle, so a deliberate second scan afterwards
  // still adds again.
  const addByCodeInFlightRef = useRef(new Map<string, Promise<boolean>>());
  const [loyaltySettings, setLoyaltySettings] = useState<{
    enabled: boolean;
    pointsPer100Rs: number;
    paisaPerPoint: number;
  }>({ enabled: false, pointsPer100Rs: 1, paisaPerPoint: 100 });
  // (185, Candela completion T2) Customer types (the add-customer
  // popup's picker) + Security On (hide names in customer search).
  const [customerTypes, setCustomerTypes] = useState<RetailCustomerType[]>([]);
  const [customerSecurityOn, setCustomerSecurityOn] = useState(false);
  // (187, Candela completion T4) Counter behaviour settings +
  // THIS user's price-edit right, both resolved server-side in
  // the counter payload (the sale transaction enforces them
  // again). Defaults = pre-T4 behaviour until the payload lands.
  const [counterSettings, setCounterSettings] = useState<RetailCounterSettings>(() =>
    resolveRetailCounterSettings(null),
  );
  const [canEditPrice, setCanEditPrice] = useState(false);
  // (190, Candela completion T7) Gift coupons (J24): the active
  // list from the counter payload (preview only — the sale
  // transaction re-evaluates the typed code), the typed input,
  // and the applied code. A failed apply (unknown code) shows
  // its note under the field and applies nothing.
  const [coupons, setCoupons] = useState<RetailCoupon[]>([]);
  const [couponInput, setCouponInput] = useState("");
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [couponNote, setCouponNote] = useState<string | null>(null);
  // (190, Candela O3) THIS user's back-date right, resolved
  // server-side in the counter payload.
  const [canBackdate, setCanBackdate] = useState(true);
  // (190, Candela J19/J21) The two read-only popups: batch
  // details for a product, credit details for the attached
  // customer.
  const [batchPopupProductId, setBatchPopupProductId] = useState<string | null>(null);
  const [creditInfoOpen, setCreditInfoOpen] = useState(false);
  // clearBill is a stable useCallback — it reads the auto-hold
  // switch through this ref, never a stale closure.
  const counterSettingsRef = useRef<RetailCounterSettings>(counterSettings);
  counterSettingsRef.current = counterSettings;
  // (187) Warn-mode negative-stock confirm: the popup state, the
  // one-shot confirmed flag the next completion carries, and the
  // completion arguments to replay on "Sell anyway".
  const [negativeStockConfirm, setNegativeStockConfirm] = useState<{
    shortfalls: { productId: string; name: string; available: number; required: number }[];
    // The server's own words when its 409 opened the popup
    // (stock moved since the catalog loaded).
    message?: string;
    pending: {
      approvalPassword?: string;
      overrides?: {
        method?: CounterTender;
        paymentStatus?: CheckoutPaymentStatus;
        receivedPaisa?: number;
        saleDate?: string;
      };
      /** (Dec 3, rail split) Replay keeps the rail error routing. */
      fromRail?: boolean;
    };
  } | null>(null);
  const negativeStockConfirmedRef = useRef(false);
  // (Owner Jan 1 2027) Product-not-found popup: a submitted code
  // (scan / typed Item ID) that exists nowhere in Products used
  // to fail silently — now the popup names the code and says the
  // item was not added. Holds the submitted code while open.
  const [productNotFoundCode, setProductNotFoundCode] = useState<string | null>(null);
  // (Owner Jan 2 2027) Cash Paid on an empty bill: the field
  // must not accept typing while the cart is empty — every
  // route into it (click, Classic Slash / Minus cycle, Tab /
  // rail navigation) checks lib/retail-cash-paid-guard and
  // lands here instead: a plain-English popup says the bill
  // is empty and to add items first. Nothing is typed.
  const [cashPaidEmptyOpen, setCashPaidEmptyOpen] = useState(false);
  // (Owner Dec 15, 2026) Cash-short block popup: cash kam par bill
  // End nahi hoga — "Payment short" popup WITH SOUND, short amount
  // saaf, KOI button nahi; Esc / click outside band, cashier cash
  // theek kare. No rounding tolerance.
  const [cashShortPopup, setCashShortPopup] = useState<{
    kind: "short" | "over" | "missing";
    amountPaisa: number;
    totalPaisa: number;
    receivedPaisa: number;
  } | null>(null);
  const showCashShortPopup = (totalPaisa: number, receivedPaisa: number) => {
    setCashShortPopup({
      kind: "short",
      amountPaisa: paymentShortPaisa(totalPaisa, receivedPaisa),
      totalPaisa,
      receivedPaisa,
    });
    playPaymentShortSound();
  };
  // Cash zyada diff Rs 4,999 se zyada — same popup, same sound,
  // no button (owner Dec 15, 2026).
  const showCashOverPopup = (totalPaisa: number, receivedPaisa: number) => {
    setCashShortPopup({
      kind: "over",
      amountPaisa: paymentOverPaisa(totalPaisa, receivedPaisa),
      totalPaisa,
      receivedPaisa,
    });
    playPaymentShortSound();
  };
  // (Owner Dec 22, 2026) Cash Paid khaali ho to End/Pay sale
  // nahi karega — plain English popup, koi button nahi, band
  // karne par focus Cash Paid field par wapas.
  const showCashPaidMissingPopup = (totalPaisa: number) => {
    setCashShortPopup({
      kind: "missing",
      amountPaisa: totalPaisa,
      totalPaisa,
      receivedPaisa: 0,
    });
    playPaymentShortSound();
  };
  const closeCashShortPopup = () => {
    const wasMissing = cashShortPopup?.kind === "missing";
    setCashShortPopup(null);
    if (wasMissing) {
      window.setTimeout(() => {
        const fields = document.querySelectorAll<HTMLInputElement>(
          'input[data-cash-paid="1"]',
        );
        (Array.from(fields).find((f) => f.offsetParent !== null) ??
          fields[0])?.focus();
      }, 0);
    }
  };
  // (Owner Dec 9 2026 ~08:38, Nimbus-style) Punch-time Yes/No:
  // an add that takes the bill past the branch on-hand parks
  // here until the cashier answers. Yes replays the exact add;
  // No/Esc adds nothing. Approvals remember the required qty
  // per product so the completion warn confirm never asks a
  // second time for the same shortfall (one decision only).
  const [pendingNegativeAdd, setPendingNegativeAdd] = useState<{
    product: ProductRow;
    unit: UnitRow | null;
    qty: number;
    fromScale: boolean;
    priceOverridePaisa: number | null;
    available: number;
    required: number;
  } | null>(null);
  const punchApprovedNegativeRef = useRef(new Map<string, number>());
  // (187) The default salesperson is applied once on open (after
  // the list + settings land), then at every new-bill reset.
  const defaultSalespersonAppliedRef = useRef(false);
  const [counterSettingsLoaded, setCounterSettingsLoaded] = useState(false);

  // (187, Candela completion T4 — Candela I2) Put the picker on
  // the tenant's default salesperson (or "—" when none is set or
  // the default was deactivated). Used on open + at every
  // new-bill reset, so a fresh bill never starts on the previous
  // bill's salesperson.
  const applyDefaultSalesperson = useCallback(() => {
    // (Owner Dec 2 2026 "sale person b by deafult lga ho") The
    // resolution lives in lib/retail-counter-settings
    // (resolveDefaultSalesperson, test-pinned): the tenant's
    // default while it is still an ACTIVE salesperson, else
    // null — the picker starts on "—" exactly as before. The
    // cashier can still change it per bill; that never writes
    // back to the tenant default.
    const found = resolveDefaultSalesperson(counterSettingsRef.current, salespersons);
    setSalesperson(found?.name ?? "");
    setSalespersonId(found?.id ?? null);
  }, [salespersons]);
  // clearBill is a stable useCallback ([] deps) — it reaches the
  // freshest applyDefaultSalesperson through this ref, never a
  // stale first-render closure (whose salespersons list is []).
  const applyDefaultSalespersonRef = useRef(applyDefaultSalesperson);
  applyDefaultSalespersonRef.current = applyDefaultSalesperson;

  // (187) Apply the default once, when both the settings and the
  // salesperson list have landed and nothing is picked yet.
  useEffect(() => {
    if (!counterSettingsLoaded || defaultSalespersonAppliedRef.current) return;
    if (salespersons.length === 0) return;
    defaultSalespersonAppliedRef.current = true;
    if (salespersonId === null) applyDefaultSalesperson();
  }, [counterSettingsLoaded, salespersons, salespersonId, applyDefaultSalesperson]);
  // (185) Cards add-customer popup — Classic had it, Cards did
  // not; one shared popup now serves both views.
  const [cardsCustomerFormOpen, setCardsCustomerFormOpen] = useState(false);
  const [loyaltyBalance, setLoyaltyBalance] = useState<number | null>(null);
  const [redeemPoints, setRedeemPoints] = useState("");
  // Rate toggle (088, Phase 2): Retail / Wholesale, kept on THIS
  // device (localStorage, like the counter view) — default Retail.
  // (Nov 30, owner order: "auto wala word hta do" + F7 shortcut.)
  // The old third mode "auto" (rate resolved from the attached
  // customer) is gone; its customer-following behaviour now lives
  // in attachCustomer below: attaching a wholesale/distributor
  // customer switches the toggle to Wholesale, a retail customer
  // (or detaching, or a fresh bill) switches it to Retail — the
  // default flow prices exactly as Auto did, but the toggle always
  // shows the true mode. F7 / a click overrides it for the bill.
  // The chosen mode is always sent to the server as rateType,
  // which applies it verbatim.
  const [rateMode, setRateMode] = useState<RetailCounterRate>("retail");
  const changeRateMode = (next: RetailCounterRate) => {
    setRateMode(next);
    try {
      localStorage.setItem(RETAIL_COUNTER_RATE_KEY, next);
    } catch {
      /* ignore — the toggle still works for this session */
    }
  };
  // (Dec 8 ~19:45, owner Wholesale F7 flow — supersedes the
  // Dec 2 "price field m cursor" order) A USER rate switch
  // (F7 / the header toggle) bumps this signal; the cursor
  // lands in the item SEARCH BAR in EVERY case (Classic entry
  // field / Cards search box) — Wholesale then runs search ->
  // Enter -> Qty -> Enter -> Price -> Enter adds. Customer
  // attach and fresh-bill resets call changeRateMode directly
  // and never bump it, so focus is never stolen from a
  // scan/search in progress.
  const [rateFocusSignal, setRateFocusSignal] = useState(0);
  const userChangeRateMode = (next: RetailCounterRate) => {
    changeRateMode(next);
    setRateFocusSignal((s) => s + 1);
  };
  // The rate a customer bills at (the old Auto resolution, 039):
  // wholesale/distributor customers bill wholesale, everyone else
  // (and no customer) bills retail.
  const rateForCustomer = (c: CustomerRow | null): RetailCounterRate =>
    c && isWholesaleCustomerType(c.customer_type) ? "wholesale" : "retail";
  // Attach a customer (every attach surface funnels here — Classic
  // header, Cards list, checkout modal): the toggle follows the
  // customer's type, exactly what Auto resolved to. Held-bill
  // resume does NOT come through here — a resumed bill keeps the
  // rate it was held at.
  const attachCustomer = (c: CustomerRow) => {
    setSelectedCustomer(c);
    // (Dec 2, Candela rail) A newly attached customer starts
    // with "% Age Allowed" ticked — the tick is per-bill, never
    // carried across customers.
    setCustomerDiscountAllowed(true);
    // (Dec 3, Candela per-bill ticks) "Allowed" re-derives from
    // the newly attached customer: ON with a credit line, OFF
    // without (still tickable either way). Synchronous ref
    // first — the Credit-mode select below reads it.
    deriveCreditAllowed(c);
    changeRateMode(rateForCustomer(c));
    // Pay carries credit (Nov 30, owner order): attaching a
    // credit-ready customer (credit limit > 0) selects the
    // Credit payment mode, so the rail Pay button reads
    // "Credit — Rs X" and Pay/F6 settles on khata. F1/chips can
    // move the mode back to Cash/Card/etc. at any time. A
    // non-credit customer cannot stay on Credit (the server
    // refuses a 0-limit credit sale outright), so that mode
    // falls back to Cash. changeCheckoutMethodRef is assigned
    // further down; attach only ever runs from a user action.
    if ((c.credit_limit_paisa ?? 0) > 0) {
      changeCheckoutMethodRef.current("udhaar");
    } else if (checkoutMethodRef.current === "udhaar") {
      changeCheckoutMethodRef.current("cash");
    }
  };
  // (Dec 3, Candela per-bill ticks) The "Allowed" tick: a
  // per-bill flag — tickable on every bill (Walking Customer
  // included), cashier-usable, and it writes NOTHING to the
  // customer record (the Dec 2 PATCH-the-limit wiring is
  // superseded by the owner's "hamra b candela jesa e hona
  // chahye"). Unticking while the Credit mode is selected
  // falls back to Cash — a bill that may not go on credit
  // can't stay armed on Credit. (Dec 3, owner bug) Re-ticking
  // with a credit customer attached arms Credit again — the
  // button reads "Credit — Rs N" — exactly like the attach
  // path; with no credit customer attached the tender stays
  // Cash (credit still needs a customer). The credit paths
  // themselves (changeCheckoutMethod, putOnCredit,
  // completeCheckoutSale) refuse while the tick is OFF; the
  // server's limit + PIN rules still guard the sale when it
  // is ON.
  const changeCreditAllowed = (next: boolean) => {
    creditAllowedRef.current = next;
    setCreditAllowed(next);
    // Ticking Allowed ON satisfies the refused Credit pick.
    if (next) creditPickRefusedRef.current = false;
    if (!next && checkoutMethodRef.current === "udhaar") {
      changeCheckoutMethodRef.current("cash");
    } else if (
      next &&
      (selectedCustomerRef.current?.credit_limit_paisa ?? 0) > 0
    ) {
      changeCheckoutMethodRef.current("udhaar");
    }
  };
  // F7 (Nov 30): flip Retail <-> Wholesale. A ref keeps the one
  // window key listener fresh without re-subscribing.
  const rateModeRef = useRef<RetailCounterRate>("retail");
  rateModeRef.current = rateMode;
  const toggleRateMode = () =>
    userChangeRateMode(rateModeRef.current === "wholesale" ? "retail" : "wholesale");
  // (Dec 8 ~19:45, owner Wholesale F7 flow) Cards half of the
  // F7 landing: a USER rate switch puts the cursor in the
  // Cards item SEARCH BAR (Classic lands in its entry field
  // via its own signal effect). Seen-signal guard: never
  // fires on mount / view switch with an old signal value.
  const prevCardsRateFocusSignalRef = useRef(rateFocusSignal);
  useEffect(() => {
    if (rateFocusSignal === prevCardsRateFocusSignalRef.current) return;
    prevCardsRateFocusSignalRef.current = rateFocusSignal;
    if (!classicModeRef.current) {
      searchRef.current?.focus();
      if (rateMode === "wholesale") searchRef.current?.select();
    }
  }, [rateFocusSignal, rateMode]);
  // (Dec 8 ~19:45) A pending Cards Wholesale pick never leaks
  // into Retail — switching back drops it without adding.
  useEffect(() => {
    if (rateMode === "retail") {
      setCardsWholesalePick(null);
      setCardsWholesalePriceText("");
      setCardsWholesaleError(null);
    }
  }, [rateMode]);
  // F8 rail profit readout (Nov 30): hidden by default, reset on
  // every fresh bill. Owner/supervisor only — canViewMargin gates
  // both the toggle and the figure (a cashier's catalog carries
  // cost_paisa: null from the server, so no cost data exists on a
  // cashier client at all).
  const [railProfitMode, setRailProfitMode] = useState<F8ProfitMode>("hidden");
  // F6 cost readout (Nov 30 ~20:28, owner order): per-line cost
  // in the Classic grid — owner/supervisor only, hidden by
  // default, reset on every fresh bill (mirrors F8 profit).
  const [railCostShown, setRailCostShown] = useState(false);
  const canViewMarginRef = useRef(false);
  const canSwitchBranchRef = useRef(false);
  canSwitchBranchRef.current = canSwitchBranch;
  canViewMarginRef.current = canViewMargin;
  const [creditPassword, setCreditPin] = useState("");
  const [creditApprovalNeeded, setCreditApprovalNeeded] = useState(false);
  // (Owner Dec 17, 2026) Checkout popup counter par nahi aaye,
  // all paths. Over-limit credit asks ONLY a small supervisor
  // PIN popup; the pending completion rides here so the PIN
  // retry completes the exact same sale (split / partial /
  // credit), never the checkout modal.
  const pendingCreditApprovalRef = useRef<{
    overrides?: {
      method?: CounterTender;
      paymentStatus?: CheckoutPaymentStatus;
      receivedPaisa?: number;
      saleDate?: string;
    };
    fromRail?: boolean;
  } | null>(null);

  // Wave 3 state: scale barcodes (g2a), live serial scale (g2b),
  // GST preview (i1) and the offline outbox (j1).
  const [scaleBarcode, setScaleBarcode] = useState<{ enabled: boolean; prefix: string }>({
    enabled: false,
    prefix: "22",
  });
  const [gst, setGst] = useState<{
    enabled: boolean;
    ratePercent: number;
    inclusive: boolean;
    authority: string;
  }>({ enabled: false, ratePercent: 0, inclusive: false, authority: "FBR" });
  const [serialAvailable, setSerialAvailable] = useState(false);
  const [scaleConn, setScaleConn] = useState<ScaleConnection | null>(null);
  const [liveWeightKg, setLiveWeightKg] = useState<number | null>(null);
  const [selectedLineKey, setSelectedLineKey] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [outboxCounts, setOutboxCounts] = useState({ pending: 0, failed: 0, total: 0, totalPaisa: 0 });
  const [attention, setAttention] = useState<QueuedRetailSale[]>([]);
  const [confirmed, setConfirmed] = useState<ConfirmedRetailSale[]>([]);

  const load = useCallback(async (branchIdArg?: string, counterNoArg?: number, attempt = 0) => {
    // A newer next-invoice refresh (sale/hold/retrieve/return)
    // issued while this load is in flight wins over the number
    // this payload carries — see nextInvoiceSeqRef.
    const nextInvoiceSeqAtStart = nextInvoiceSeqRef.current;
    loadedScopeRef.current = `${branchIdArg ?? "*"}|${counterNoArg ?? ""}`;
    const params = new URLSearchParams();
    if (branchIdArg) params.set("branchId", branchIdArg);
    if (counterNoArg !== undefined) params.set("counterNo", String(counterNoArg));
    // (speed-46810) Browse set only: the first 240 by name for
    // the Cards shelf. Search/scan resolve server-side (see the
    // search effect + addByCodeRemote below), so the till opens
    // in ~0.3 s instead of ~20 s at 46,810 products.
    params.set("limit", "240");
    const query = params.toString();
    let res: Response;
    try {
      res = await fetch(`/api/retail/counter${query ? `?${query}` : ""}`, {
        // Hung main = retry path below, never a forever spinner.
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Main computer momentarily unreachable (restart/update):
      // retry by itself, never a dead screen (owner Dec 18-19).
      // Decision pinned in lib/counter-load-recovery.ts + tests.
      if (shouldRetryCounterLoad({ status: null, attempt })) {
        await new Promise((r) => setTimeout(r, COUNTER_LOAD_RETRY_DELAY_MS));
        return load(branchIdArg, counterNoArg, attempt + 1);
      }
      setFatal(counterLoadFatalMessage({ status: null }));
      setLoading(false);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 5xx retries like a network blip; 401 "Not signed in" does
      // NOT retry — only Sign in again fixes a dead session.
      if (shouldRetryCounterLoad({ status: res.status, attempt })) {
        await new Promise((r) => setTimeout(r, COUNTER_LOAD_RETRY_DELAY_MS));
        return load(branchIdArg, counterNoArg, attempt + 1);
      }
      // Branch guard (owner Dec 16): a stale branch id must never
      // leave a khali till — clear the stored selection and retry
      // once on the default Branch 1.
      if (branchIdArg && /branch/i.test(String(data.error ?? ""))) {
        try { window.localStorage.removeItem("asantech.retail.branch.v1"); } catch { /* ignore */ }
        setBranchId("");
        void load(undefined, counterNoArg);
        return;
      }
      setFatal(
        counterLoadFatalMessage({ status: res.status, serverError: data.error }),
      );
      setLoading(false);
      return;
    }
    const list = (data.products ?? []) as ProductRow[];
    // (speed Dec 18) A load landing while the cashier is typing
    // must not overwrite the search grid with the browse shelf;
    // the shelf/cache still refresh, and the search effect's
    // same-query guard keeps the live search as it is.
    if (!searchValueRef.current.trim()) setProducts(list);
    accumulateProducts(list);
    browseRef.current = list;
    setCatalogSeq((s) => s + 1);
    // (173, Candela C5) Margin gate — the server's verdict on
    // whether this session may see cost / margin at all.
    setCanViewMargin(data.canViewMargin === true);
    if (typeof data.tillCounterNo === "number") {
      setMyTillCounterNo(data.tillCounterNo);
      setCounterNo(data.tillCounterNo);
      // The server-assigned till identity is part of the loaded
      // scope — adopting it on open is not a counter switch and
      // must not reload the catalog a second time.
      loadedScopeRef.current = `${branchIdArg ?? "*"}|${data.tillCounterNo}`;
    }
    if (Array.isArray(data.permissions)) setMyPermissions(data.permissions);
    setCanSwitchBranch(data.canSwitchBranch === true);
    setDepartments((data.departments ?? []).filter((d: DepartmentRow) => d.is_active !== false));
    mergeSchemes(data.schemes ?? []);
    if (data.loyalty) setLoyaltySettings(data.loyalty);
    setCustomerTypes(data.customerTypes ?? []);
    setCustomerSecurityOn(data.customerSecurityOn === true);
    // (187, Candela completion T4) Counter behaviour + this
    // user's price-edit right.
    if (data.counterSettings) {
      setCounterSettings(resolveRetailCounterSettings(data.counterSettings));
    }
    setCounterSettingsLoaded(true);
    setCanEditPrice(data.canEditPrice !== false);
    // (190, Candela completion T7) Active gift coupons for the
    // preview + this user's back-date right (O3).
    setCoupons(data.coupons ?? []);
    setCanBackdate(data.canBackdate !== false);
    if (data.payments) setPaymentSettings(resolveRetailPaymentSettings(data.payments));
    if (data.scaleBarcode) setScaleBarcode(data.scaleBarcode);
    if (data.gst) setGst(data.gst);
    if (data.receipt) setReceiptSettings(data.receipt);
    if (data.cash) setCashSettings(resolveRetailCashSettings(data.cash));
    if (data.printer) {
      setInvoicePrinter(data.printer.invoice ?? null);
      setLabelPrinter(data.printer.label ?? null);
      setReportPrinter(data.printer.report ?? null);
    }
    setTierPricingEnabled(data.tierPricingEnabled !== false);
    setBranches(data.branches ?? []);
    // Branch (Dec 8, 2026 — Branch Switcher): the header switcher's
    // shared selection wins when it names a real branch ("all" is
    // never valid at the counter — a sale needs ONE branch, so it
    // falls through); else the user's own branch, else the first
    // branch (Branch 1).
    setBranchId((prev) => {
      // Branch lock: staff always sell from their own branch —
      // stored/URL selection never moves them.
      if (data.canSwitchBranch === false && data.userBranchId) {
        return data.userBranchId;
      }
      if (prev) return prev;
      const url =
        typeof window === "undefined"
          ? null
          : new URLSearchParams(window.location.search).get("branch");
      const stored = url ?? readStoredRetailBranch();
      const list = (data.branches ?? []) as { id: string }[];
      if (stored && stored !== "all" && list.some((b) => b.id === stored)) {
        return stored;
      }
      return data.userBranchId || data.branches?.[0]?.id || "";
    });
    setBranchResolved(true);
    // Phase 4 (168): branch overrides for the preview branch + the
    // department this counter is bound to (null when unbound).
    setBranchPrices(
      Array.isArray(data.branchPriceOverrides) && data.branchPriceOverrides.length > 0
        ? buildBranchPriceMap(
            data.branchPriceOverrides.map((o: { branch_id: string; product_id: string; unit_id: string | null; retail_price_paisa: number | null; wholesale_price_paisa: number | null }) => ({
              branch_id: o.branch_id,
              product_id: o.product_id,
              unit_id: o.unit_id,
              retail_price_paisa: o.retail_price_paisa,
              wholesale_price_paisa: o.wholesale_price_paisa,
            })),
          )
        : null,
    );
    setDepartmentTill(data.departmentTill ?? null);
    // (owner Dec 22, 2026) Next invoice number beside the
    // Customer button — from this payload, scope-tagged, and
    // only when no newer refresh superseded this load.
    if (nextInvoiceSeqRef.current === nextInvoiceSeqAtStart) {
      setNextInvoice(parseNextInvoiceState(data));
    }
    setLoading(false);
  }, [accumulateProducts]);

  // (speed-46810, owner Dec 8) Server-side search: the counter no
  // longer holds the whole catalog, so typing searches the server
  // instead of the client list. Clearing the search returns the
  // browse shelf. Re-runs after a reload (catalogSeq) so a
  // post-sale load never leaves a live search's grid empty.
  // (Dec 14, owner: "ye code search krta hu but ye late load hota
  // h foran ku ni ata") The old path waited a flat 250 ms
  // debounce, then ran the substring ILIKE search, and showed a
  // false "No items match" the whole time. Now: an exact code
  // already in the cache shows in the same keystroke; a
  // digits-only code goes straight to the exact `barcode=`
  // equality lookup (unique-indexed, incl. nested unit and
  // alternate barcodes) with a 35 ms debounce (speed Dec 18 —
  // coalesces a scanner's burst / fast typing into one lookup
  // instead of one per digit, still feels instant); other text
  // debounces 120 ms and only searches the server from 2
  // characters (a 1-character name filters the browse shelf
  // locally). `searchPending` drives "Searching…" so a loading
  // search never reads as no-match. Stale responses are aborted
  // and seq-dropped; an in-flight slice is shared with Enter
  // (fetchCounterSlice), so Enter never double-fetches.
  const searchSeqRef = useRef(0);
  // (speed Dec 18) The branch|counter|query scope the search
  // effect last ran for. A catalogSeq bump (catalog reload) with
  // the same scope must not re-run the search or overwrite the
  // grid mid-typing; a genuine query/branch/counter change has a
  // different scope and runs as before.
  const lastSearchScopeRef = useRef<string | null>(null);
  const [searchPending, setSearchPending] = useState(false);
  // The last query whose results are actually on screen. Until
  // the current query settles, the UI must read "Searching…" —
  // the effect below runs after the first render of a keystroke,
  // so `searchPending` alone leaves one frame of false
  // "No items match" (drive-proven Dec 14).
  const [settledSearch, setSettledSearch] = useState("");
  const searchPendingEffective =
    searchPending ||
    (search.trim().length >= 2 && settledSearch !== search.trim());
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      lastSearchScopeRef.current = null;
      searchSeqRef.current += 1;
      setSearchPending(false);
      setSettledSearch("");
      setProducts(browseRef.current);
      return;
    }
    const scope = `${branchId}|${counterNo}|${q}`;
    if (lastSearchScopeRef.current === scope) {
      // Catalog reload with the same query/branch/counter: the
      // pending or settled search for this scope stays exactly
      // as it is (the previous run's cleanup saw the unchanged
      // scope and left its timer/fetch alive).
      return;
    }
    lastSearchScopeRef.current = scope;
    const seq = ++searchSeqRef.current;
    const cachedExact =
      exactCodeCacheRef.current.byBarcode.get(q) ??
      exactCodeCacheRef.current.bySku.get(q) ??
      null;
    if (cachedExact) {
      // Instant: the dropdown/grid shows the exact item now; the
      // server confirm below only refreshes stock/price.
      setProducts([cachedExact]);
      setSearchPending(false);
      setSettledSearch(q);
    } else {
      setSearchPending(true);
    }
    const digitsOnly = /^\d+$/.test(q);
    if (!digitsOnly && q.length < 2 && !cachedExact) {
      // (speed Dec 18) A 1-character name never hits the server
      // substring search — the browse shelf filters locally
      // (visibleProducts) until the second character lands.
      setProducts(browseRef.current);
      setSearchPending(false);
      setSettledSearch(q);
      return;
    }
    const releases: Array<(abortIfLast: boolean) => void> = [];
    const fetchSlice = async (param: "barcode" | "q") => {
      const slice = fetchCounterSlice(param, q);
      releases.push(slice.release);
      try {
        return await slice.promise;
      } finally {
        slice.release(false);
      }
    };
    const run = async () => {
      try {
        // Exact code first for digits: one indexed equality read.
        // A miss (partial code typed by hand) falls through to
        // the substring search so partial codes still narrow —
        // from 2 characters; a single digit is exact-only.
        let result = digitsOnly ? await fetchSlice("barcode") : null;
        if ((!result || result.list.length === 0) && q.length >= 2) {
          if (seq !== searchSeqRef.current) return;
          result = await fetchSlice("q");
        }
        if (seq !== searchSeqRef.current) return;
        // accumulate/merge already ran inside fetchCounterSlice.
        setProducts(result?.list ?? []);
        setSearchPending(false);
        setSettledSearch(q);
      } catch {
        if (seq === searchSeqRef.current) {
          setSearchPending(false);
          setSettledSearch(q);
        }
      }
    };
    const t = setTimeout(() => void run(), digitsOnly ? 35 : 120);
    return () => {
      // Same scope as the live search = a catalogSeq-only re-run:
      // leave this run's timer/fetch alive; the re-run's guard
      // returns without touching it. A real query/branch/counter
      // change aborts the stale slice (unless Enter joined it).
      if (searchScopeRef.current === scope) return;
      clearTimeout(t);
      for (const release of releases) release(true);
    };
  }, [search, branchId, counterNo, catalogSeq, fetchCounterSlice]);

  const loadRecent = useCallback(async () => {
    const query = branchId
      ? `?limit=10&branch=${encodeURIComponent(branchId)}`
      : "?limit=10";
    const res = await fetch(`/api/retail/sales${query}`);
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    setRecentSales(data.sales ?? []);
  }, [branchId]);

  // Branch switch (Dec 8, 2026 — Branch Switcher): the header
  // switcher broadcasts the new branch; the counter follows it at
  // once (catalog + recent bills reload via the branch effect).
  // A cashier never receives another branch here — the switcher
  // only ever writes their own branch for them.
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "" && detail !== "all") {
        // Staff follow only their own branch (the switcher writes
        // it for them); the owner follows every switch.
        setBranchId((prev) => (canSwitchBranchRef.current || !prev ? detail : prev));
      }
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  // (173, Candela C5) Salesperson master — the list behind both
  // pickers (header strip + checkout modal). Loaded once with the
  // counter; a failed load leaves an empty list (the picker still
  // offers "+ New" — the list is a convenience, never a gate).
  const loadSalespersons = useCallback(async () => {
    const res = await fetch("/api/retail/salespersons");
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    setSalespersons(data.salespersons ?? []);
  }, []);

  // (173, Candela C5) Create a salesperson from a picker ("+ New")
  // and select the new row at once. Returns null on failure (the
  // picker shows the plain error); a duplicate name is a 409 the
  // server explains.
  const createSalesperson = useCallback(
    async (name: string, phone: string, code: string): Promise<SalespersonOption | null> => {
      const res = await fetch("/api/retail/salespersons", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, ...(phone ? { phone } : {}), ...(code ? { code } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error ?? "Could not add the salesperson.");
        return null;
      }
      const created = data.salesperson as SalespersonOption;
      setSalespersons((prev) =>
        [...prev, created].sort((a, b) => a.name.localeCompare(b.name)),
      );
      return created;
    },
    [],
  );

  // (175, Candela C6) Bank master — the list behind the checkout
  // pickers (single tender + split legs) and the cash movements
  // form. Loaded once with the counter; a failed load leaves an
  // empty list (the picker still offers "+ New" — the list is a
  // convenience, never a gate).
  const loadBanks = useCallback(async () => {
    const res = await fetch("/api/retail/banks");
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    setBanks(data.banks ?? []);
  }, []);

  // (175, Candela C6) Create a bank from a picker ("+ New") and
  // select the new row at once. Returns null on failure (the
  // picker shows the plain error); a duplicate name is a 409 the
  // server explains.
  const createBank = useCallback(
    async (name: string, accountNo: string): Promise<BankOption | null> => {
      const res = await fetch("/api/retail/banks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, ...(accountNo ? { account_no: accountNo } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error ?? "Could not add the bank.");
        return null;
      }
      const created = data.bank as BankOption;
      setBanks((prev) =>
        [...prev, created].sort((a, b) => a.name.localeCompare(b.name)),
      );
      return created;
    },
    [],
  );

  // (179, Candela final) Server-shared receipt holding: pull the
  // tenant's server holds, push this device's pending local holds
  // while the server has room, and merge both into one strip
  // (server first, then pending local — mergeHeldEntries). Runs on
  // counter load and on the `online` event. Offline-safe by
  // construction: a failed fetch leaves the local holds exactly
  // where they were, and a full server (2 already) keeps the local
  // hold local with a plain notice instead of dropping it.
  const syncHolds = useCallback(async () => {
    const seq = ++syncHoldsSeqRef.current;
    const fetchServerHolds = async (): Promise<ServerHeldReceipt[]> => {
      try {
        // Never a cached list: the strip must show the server's
        // actual holds, or the cap alert fires against a count
        // the cashier cannot see (owner Dec 8: [1/5] + full alert).
        const res = await fetch("/api/retail/counter/holds", {
          cache: "no-store",
        });
        if (!res.ok) return [];
        const data = await res.json().catch(() => ({}));
        return Array.isArray(data.holds) ? data.holds : [];
      } catch {
        return [];
      }
    };
    // (179) The GET snapshot's send time — the bound for
    // splitKnownServerHolds (see lib/retail-held-receipts.ts). It
    // MUST be captured BEFORE the fetch: a hold whose POST returns
    // while this GET is in flight has createdAtMs after the send
    // time (so the merge forces it in) but before the resolve time
    // (so a post-fetch capture would wrongly prune it — that is
    // exactly the drive-runs-2/3 failure).
    const getSentAtMs = Date.now();
    let server = await fetchServerHolds();
    // Local holds = storage + anything held in state while a sync
    // was in flight (deduped by bill id; the state copy wins).
    const byId = new Map<string, HeldBill>();
    for (const b of readHeld()) byId.set(b.id, b);
    for (const b of heldRef.current) {
      if (!b.serverId) byId.set(b.id, { ...b, pendingSync: true });
    }
    const local = [...byId.values()];
    let serverFullNotice = false;
    const pushedIds = new Set<string>();
    for (const bill of local) {
      if (!canHoldMore(server.length + pushedIds.size)) {
        serverFullNotice = true;
        break;
      }
      try {
        const res = await fetch("/api/retail/counter/holds", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            bill,
            ...(branchId ? { branchId } : {}),
            deviceKey: getDeviceKey(),
          }),
        });
        // (181) A 200 is a deduped retry — the row already exists
        // (the first POST's response was lost) — and counts as
        // pushed exactly like a 201.
        if (res.status === 201 || res.status === 200) {
          pushedIds.add(bill.id);
          continue;
        }
        if (res.status === 409) {
          serverFullNotice = true;
          break;
        }
        break; // any other failure: keep local, retry next sync
      } catch {
        break; // offline mid-push — the rest stay local
      }
    }
    // A push that landed after the first GET is only visible after
    // a re-fetch — do it when anything was pushed, so the strip
    // shows the pushed hold under its server id at once; the merge
    // then drops the local copy by bill id.
    if (pushedIds.size > 0) {
      server = await fetchServerHolds();
    }
    const stillLocal = local.filter(
      (b) =>
        !pushedIds.has(b.id) &&
        !server.some((s) => (s.bill as { id?: unknown }).id === b.id),
    );
    writeHeld(stillLocal);
    // (179) Holds this counter made while this sync was in flight
    // are on the server but absent from the GET snapshot — force
    // them into the merge from the SYNCHRONOUS ref (never heldRef:
    // it only updates on render, so a merge running between the
    // POST and the next render read it stale and dropped the
    // just-made hold to [0/2] — drive runs 2-3). Entries this
    // counter's GET already contains are deduped by bill id inside
    // the merge; entries deleted on another counter are pruned by
    // splitKnownServerHolds, never resurrected.
    const { kept, force: knownServer } = splitKnownServerHolds(
      serverHeldRef.current,
      server,
      getSentAtMs,
    );
    serverHeldRef.current = kept;
    // A newer sync started while this one was in flight — its
    // merge is fresher; this stale snapshot must not overwrite it.
    if (seq !== syncHoldsSeqRef.current) return;
    const mergedHeld = mergeHeldEntries(
      server,
      stillLocal.map((b) => normalizeHeldBill(b)),
      knownServer,
    ).map((e) => ({
      ...e.bill,
      serverId: e.serverId,
      pendingSync: e.pendingSync,
    }));
    // (speed Dec 18) The 15 s poll re-renders the whole till when
    // setHeld lands a fresh array for the same holds — skip the
    // state write when the merged strip is identical (id +
    // savedAt + server/pending flags) to what is already shown.
    const heldSignature = (list: HeldBill[]) =>
      list
        .map(
          (b) =>
            `${b.id}|${b.savedAt}|${b.serverId ?? ""}|${b.pendingSync ? 1 : 0}`,
        )
        .join(";");
    if (heldSignature(mergedHeld) !== heldSignature(heldRef.current)) {
      setHeld(mergedHeld);
    }
    if (serverFullNotice && stillLocal.length > 0) {
      setNotice(
        "The server already holds 5 bills — this bill stays on this device until one is resumed or discarded.",
      );
    }
  }, [branchId]);

  // (179) Sync once on mount and whenever the browser comes back
  // online. The ref indirection keeps this effect mount-only even
  // though syncHolds follows the picked branch.
  const syncHoldsRef = useRef(syncHolds);
  syncHoldsRef.current = syncHolds;
  useEffect(() => {
    void syncHoldsRef.current();
    const onOnline = () => void syncHoldsRef.current();
    window.addEventListener("online", onOnline);
    // (Dec 8, owner hold-limit bug) Keep the strip honest while
    // the counter stays open: holds made/resumed on another
    // counter or tab must appear here without a reload, or the
    // [n/5] count and the server cap disagree and the full alert
    // fires against invisible bills. 15s poll + window focus.
    const onFocus = () => void syncHoldsRef.current();
    window.addEventListener("focus", onFocus);
    // (speed Dec 18) A hidden tab does not poll — the focus sync
    // above catches the strip up the moment it is visible again.
    const t = setInterval(() => {
      if (!document.hidden) void syncHoldsRef.current();
    }, 15_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      clearInterval(t);
    };
  }, []);

  // Catalog refresh for the Classic view's in-place void: the void
  // returns stock server-side, but the counter's loaded catalog
  // snapshot keeps the pre-void stock_qty — the rail's On Hand
  // would show stale until a reload. Same full reload afterSale
  // already does after every sale (and the branch/counter switch
  // effect does on branch or counter change).
  const refreshCatalog = useCallback(() => {
    void load(branchId, counterNo);
  }, [branchId, counterNo, load]);
  // F6 cost / F8 profit dynamic (owner Dec 16): toggle par fresh
  // catalog, stale cache price/cost nahi.
  const refreshCatalogRef = useRef(refreshCatalog);
  refreshCatalogRef.current = refreshCatalog;

  // Header refresh button (Dec 5 2026): data-only refetch —
  // catalog/settings, recent sales, salespersons, banks and the
  // held-bills sync. Deliberately NEVER touches lines, the
  // attached customer or the ticks, so an in-progress bill
  // always survives a refresh (and the bus handler's
  // preventDefault keeps the shell from falling back to a page
  // reload on this screen).
  useRetailRefresh(() => {
    refreshCatalog();
    void loadRecent();
    void loadSalespersons();
    void loadBanks();
    void syncHoldsRef.current();
  });

  // Header Logout (Dec 6 2026): the working bill lives only in
  // memory, so report it as unsaved work — the shell asks before
  // a logout clears it. Held bills are already safe (server holds
  // / localStorage) and are not part of this probe.
  useUnsavedWorkProbe(() => lines.length > 0 || returnLines.length > 0);

  // (speed Dec 18) Mount loads ONCE: every dep is a stable
  // callback. loadRecent is deliberately not here — its identity
  // follows branchId, which used to re-fire this whole effect
  // (a second branch-less catalog load, salespersons, banks and
  // a focus steal) the moment the branch resolved. Recent bills
  // load from the branch effect below, once per branch.
  useEffect(() => {
    // The counter number is this device's (localStorage) — restore
    // it BEFORE the first catalog load, so the load already follows
    // this counter (a department till filters the catalog). The
    // stored/URL branch rides the first load too, so its preview
    // (branch stock/prices) is already the selling branch's and
    // the branch effect has nothing to redo when it resolves.
    const savedCounter = readDeviceCounterNo();
    setCounterNo(savedCounter);
    const urlBranch = new URLSearchParams(window.location.search).get("branch");
    const storedBranch = urlBranch ?? readStoredRetailBranch();
    void load(
      storedBranch && storedBranch !== "all" ? storedBranch : undefined,
      savedCounter,
    );
    void loadSalespersons();
    void loadBanks();
    setHeld(readHeld());
    try {
      setView(parseRetailCounterView(localStorage.getItem(RETAIL_COUNTER_VIEW_KEY)));
    } catch {
      /* ignore — default "cards" */
    }
    try {
      setRateMode(parseRetailCounterRate(localStorage.getItem(RETAIL_COUNTER_RATE_KEY)));
    } catch {
      /* ignore — default "retail" */
    }
    searchRef.current?.focus();
  }, [load, loadSalespersons, loadBanks]);

  // Phase 4 (168): when the cashier switches branch or counter, the
  // catalog reloads so the preview follows — branch prices for the
  // new branch, department filter for the new counter.
  // (speed Dec 18) Deduped by loadedScopeRef: the branch resolving
  // on open (or the server till identity landing) is the scope
  // already loaded, never a second load; only a genuine switch
  // reloads. A counter-only change debounces 350 ms so typing the
  // Counter No. loads once, for the settled number. Recent bills
  // reload once per branch (first resolution included).
  const recentLoadedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!branchId) return;
    if (recentLoadedForRef.current !== branchId) {
      recentLoadedForRef.current = branchId;
      void loadRecent();
    }
    const scope = `${branchId}|${counterNo}`;
    if (loadedScopeRef.current === scope) return;
    if (loadedScopeRef.current === `*|${counterNo}`) {
      // First open: the server resolved this branch for the
      // branch-less load — adopt it as the loaded scope.
      loadedScopeRef.current = scope;
      return;
    }
    if (loadedScopeRef.current?.startsWith(`${branchId}|`)) {
      const t = window.setTimeout(() => {
        loadedScopeRef.current = scope;
        void load(branchId, counterNo);
      }, 350);
      return () => window.clearTimeout(t);
    }
    loadedScopeRef.current = scope;
    void load(branchId, counterNo);
  }, [branchId, counterNo, load, loadRecent]);

  useEffect(() => {
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tenant?.name) setShopName(d.tenant.name);
        if (d?.user?.full_name) setCashierName(d.user.full_name);
        if (d?.user?.id) setMyUserId(String(d.user.id));
        if (d?.role) {
          setMyRole(String(d.role).toLowerCase());
        }
      })
      .catch(() => {});
  }, []);

  // Idle auto-lock (165, Phase 2): when the owner configured idle
  // minutes (> 0), any pointer/key/touch activity resets the clock
  // and a 15-second ticker locks the till once the idle time is
  // reached. Off by default — a tenant that never sets the minutes
  // never sees the lock. The lock overlay keeps the bill intact.
  useEffect(() => {
    const minutes = cashSettings.retail_idle_lock_minutes;
    if (!minutes || minutes <= 0) return;
    lastActivityRef.current = Date.now();
    const bump = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "touchstart", "wheel"] as const;
    for (const e of events) window.addEventListener(e, bump, { passive: true });
    const onVisible = () => {
      if (!document.hidden) lastActivityRef.current = Date.now();
    };
    document.addEventListener("visibilitychange", onVisible);
    const t = setInterval(() => {
      if (idleLockDue(lastActivityRef.current, minutes, Date.now())) setLocked(true);
    }, 15_000);
    return () => {
      for (const e of events) window.removeEventListener(e, bump);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(t);
    };
  }, [cashSettings.retail_idle_lock_minutes]);

  async function unlockTill(e: FormEvent) {
    e.preventDefault();
    if (!unlockPassword) {
      setUnlockError("Enter your password to unlock the till.");
      return;
    }
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const res = await fetch("/api/auth/verify-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: unlockPassword }),
      });
      if (!res.ok) {
        setUnlockError("That password did not unlock the till. Try again.");
        return;
      }
      setUnlockPin("");
      lastActivityRef.current = Date.now();
      setLocked(false);
      searchRef.current?.focus();
    } catch {
      setUnlockError("The till could not be unlocked. Check the connection and try again.");
    } finally {
      setUnlockBusy(false);
    }
  }

  // Keyboard (088 F2 + Ctrl+D, Nov 2026): F2 focuses
  // the barcode/scan box; End pays (in Classic with Cash
  // picked it completes straight from the rail — no modal;
  // otherwise it opens the checkout modal — see payNow; F6 is
  // the cost readout); Ctrl+D
  // clears the bill. (Nov 30, owner orders) F4 is the customer
  // cycle in Classic (focus customer field -> Add customer) and
  // the old F4 print moved to F10; F7 toggles the rate, F8 the
  // rail profit readout, F12 print on/off (F3 = Product List),
  // Alt+G holds the bill (plain G types normally), Alt+T opens
  // Retrieve (the
  // held-bills popup) and Alt+P is Print Last (the exact F10
  // action; F10 stays as its twin) — Alt combos insert no text,
  // so they work from the entry field too. + toggles focus
  // search bar <-> entry QTY and NEVER increments (Dec 3
  // ~18:22, owner correction; Cards: + focuses the search bar)
  // and Page Up deletes the last line (both typing-guarded
  // like G; Page Up also ignores presses while a popup owns
  // the screen). In the
  // card/list view F4
  // keeps its old job (open checkout). The modal's own keys (F8
  // complete, ESC cancel) are untouched, and this handler stays
  // silent while the modal is open. F-keys never type into an
  // input, so they work from the search box too — the cashier's
  // focus is usually there. Alt/Ctrl/Meta + an F-key is never
  // hijacked. The refs keep this one listener fresh without
  // re-subscribing on every keystroke.
  const checkoutOpenRef = useRef(false);
  checkoutOpenRef.current = checkoutOpen;
  const openCheckoutRef = useRef<() => void>(() => {});
  const clearBillRef = useRef<() => void>(() => {});
  // (Dec 3 ~03:50, owner) A fresh bill starts on the Walking
  // Customer — clearBill is a stable useCallback defined above
  // clearCustomer, so it reaches the detach through this ref
  // (the applyDefaultSalespersonRef pattern).
  const clearCustomerRef = useRef<() => void>(() => {});
  const toggleRateRef = useRef<() => void>(() => {});
  toggleRateRef.current = toggleRateMode;
  const holdCurrentRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  // F4 customer cycle (Nov 30): an incrementing signal — each F4
  // press bumps it and ClassicCounterView runs the cycle (focus
  // the customer search field, or open Add customer when focus
  // is already there).
  const [customerFocusSignal, setCustomerFocusSignal] = useState(0);
  // Alt+T Retrieve (Nov 30): same signal pattern — each Alt+T
  // press bumps it and ClassicCounterView toggles the held-bills
  // (Retrieve) panel through the same open path as the Retrieve
  // function-bar button.
  const [retrieveSignal, setRetrieveSignal] = useState(0);
  // Home delete-row prompt (Nov 30 ~20:30): bumped on Home;
  // Classic opens the serial-number popup.
  const [deleteRowSignal, setDeleteRowSignal] = useState(0);
  // Page Up delete-last-line (Nov 30): same signal pattern —
  // ClassicCounterView removes the last line through the grid's
  // own removal path, and ignores the press while any popup or
  // panel owns the screen.
  const [deleteLastSignal, setDeleteLastSignal] = useState(0);
  // Slash / minus focus cycles (Nov 30): same signal pattern —
  // ClassicCounterView moves focus between the rail fields
  // (Receipt Disc <-> Cash Paid for /, Barcode <-> Cash Paid
  // for -) and ignores presses while a popup owns the screen.
  const [slashSignal, setSlashSignal] = useState(0);
  const [minusSignal, setMinusSignal] = useState(0);
  // Plus focus toggle (Dec 3 ~18:22, owner correction): same
  // signal pattern — ClassicCounterView toggles focus search
  // bar <-> entry QTY; in Cards the consumer below focuses the
  // search bar. Plus never increments any quantity.
  const [plusFocusSignal, setPlusFocusSignal] = useState(0);
  // Alt+L Product List (Dec 1, Candela completion T3): same
  // signal pattern — each Alt+L press bumps it and
  // ClassicCounterView toggles the Product List popup through
  // the same open path as its function-strip button.
  const [productListSignal, setProductListSignal] = useState(0);
  // Cards view's own Product List popup (the toolbar button) —
  // the same shared popup Classic opens with Alt+L.
  const [cardsProductListOpen, setCardsProductListOpen] = useState(false);
  // Shift Close / My Today popups (Dec 3 ~18:42, owner: "D.Close ka
  // button ap classic m b lga do popup m ay ... or my today ka
  // b"): in-place popups over the counter — the open bill is
  // untouched. Classic opens them from its function bar, Cards
  // from its toolbar; both render here.
  const [dayClosePopup, setDayClosePopup] = useState<null | "close" | "today">(null);
  // (223, owner Dec 10) Till Expense / Receiving popups on the
  // counter — counter money in/out recorded without leaving the
  // till; the open bill is untouched.
  const [tillMoneyPopup, setTillMoneyPopup] = useState<TillMoneyMode | null>(null);
  // (213, owner Dec 9; Dec 10 gate) Session open/close:
  // opening float first, then session ON for the day. Owner
  // Dec 10: no "Later" — punching does not start until the
  // session is open (float or Rs 0). While the server says
  // not_open / closed, the session popup blocks the counter
  // (Classic + Cards, mouse and shortcuts alike). Session ON
  // never pops up — the header pill is enough.
  const [scopedSession, setScopedSession] =
    useState<ScopedCashSession | null>(null);
  const tillCounterNo = myTillCounterNo ?? counterNo;
  const sessionScope = sessionScopeKey(
    branchId,
    tillCounterNo,
    branchResolved && myTillCounterNo !== null,
  );
  const sessionState = effectiveSessionState(scopedSession, sessionScope);
  const sessionFloatPaisa =
    scopedSession && sessionScope && scopedSession.scope === sessionScope
      ? scopedSession.floatPaisa
      : 0;
  // (owner Dec 22, 2026) "Invoice # N" beside the Customer
  // button: the exact next number for the branch + counter on
  // screen, or null (show nothing) while the held value belongs
  // to another scope. Refreshed from the server after every
  // sale / hold / retrieve / return and on branch, counter or
  // session change — never guessed from the last bill.
  const nextInvoiceNo = nextInvoiceForScope(
    nextInvoice,
    branchId,
    tillCounterNo,
  );
  const refreshNextInvoice = useCallback(async () => {
    if (!branchId || myTillCounterNo === null) return;
    const seq = ++nextInvoiceSeqRef.current;
    try {
      const res = await fetch(
        `/api/retail/counter/next-invoice?branchId=${encodeURIComponent(branchId)}`,
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      // Only the latest refresh may paint — an older response
      // landing late must never rewind the number.
      if (nextInvoiceSeqRef.current === seq) {
        setNextInvoice(parseNextInvoiceState(data));
      }
    } catch {
      // Server unreachable: keep the last server number for
      // this scope; the next trigger re-reads it.
    }
  }, [branchId, myTillCounterNo]);
  const refreshNextInvoiceRef = useRef(refreshNextInvoice);
  refreshNextInvoiceRef.current = refreshNextInvoice;
  useEffect(() => {
    if (!branchResolved || myTillCounterNo === null || !branchId) return;
    void refreshNextInvoice();
    // sessionState: opening/closing the session re-reads the
    // number for the scope that just became (in)active.
  }, [branchResolved, branchId, myTillCounterNo, sessionState, refreshNextInvoice]);
  // Gate popup: confirmed not-open/closed for THIS branch+counter
  // only. Unknown (branch unresolved / fetch in flight) shows
  // nothing — no flash when the session is already open — while
  // input stays held until "open" is confirmed for this scope.
  const sessionBlocking = sessionGateVisible(sessionState);
  const sessionInputHeld = sessionInputBlocked(sessionState);
  const sessionBlockingRef = useRef(true);
  sessionBlockingRef.current = sessionInputHeld;
  // No client date for the session gate (Dec 19, 2026): the
  // card used the calendar date while the gate used the server
  // shift date, so between midnight and shift end a session
  // opened on next day and punching stayed blocked. The server
  // resolves the one shift date for both.
  // Stale-response guard: counter/branch restore fires several
  // session fetches; an older counter's "open" must never overwrite
  // this counter's closed gate (drive-proven race, Dec 12).
  const sessionReqRef = useRef(0);
  const sessionRetryRef = useRef<number | null>(null);
  const loadSessionRef = useRef<() => Promise<void>>(async () => {});
  const loadSession = useCallback(async () => {
    // No verdict for an unresolved branch — that branch-less
    // scope is exactly what flashed the gate (Dec 13).
    if (!sessionScope) return;
    const scope = sessionScope;
    const req = ++sessionReqRef.current;
    try {
      const query = new URLSearchParams({ counter: String(tillCounterNo) });
      if (branchId) query.set("branch", branchId);
      const res = await apiGet<{
        session: { state: "not_open" | "open" | "closed"; float_paisa: number };
      }>(`/api/retail/day-close/session?${query.toString()}`);
      if (req !== sessionReqRef.current) return;
      if (sessionRetryRef.current !== null) {
        window.clearTimeout(sessionRetryRef.current);
        sessionRetryRef.current = null;
      }
      setScopedSession({
        scope,
        state: res.session.state,
        floatPaisa: res.session.float_paisa,
      });
    } catch {
      // State unknown — popup stays down, input stays held, and
      // the verdict is re-fetched until the server answers.
      if (req !== sessionReqRef.current) return;
      if (sessionRetryRef.current === null) {
        sessionRetryRef.current = window.setTimeout(() => {
          sessionRetryRef.current = null;
          void loadSessionRef.current();
        }, 5000);
      }
    }
  }, [tillCounterNo, branchId, sessionScope]);
  loadSessionRef.current = loadSession;
  useEffect(() => {
    void loadSession();
  }, [loadSession]);
  useEffect(
    () => () => {
      if (sessionRetryRef.current !== null) {
        window.clearTimeout(sessionRetryRef.current);
      }
    },
    [],
  );
  // Session popup Back/Close (owner Dec 15, offline Sale page):
  // leaving the gate must always be possible without opening a
  // session — Back/Close/Esc go to the Dashboard. Punching stays
  // blocked until a session is open (gate returns on Sale).
  const leaveSessionGate = useCallback(() => {
    // Close -> Dashboard could not load (owner Dec 19 Counter2):
    // counter ko Dashboard/See reports allowed nahi, Back usay
    // band screen par bhej raha tha. Counter apni Shift Close /
    // My Today screen par jaye; owner/supervisor Dashboard par.
    window.location.href =
      myRole === "counter" || myRole === "cashier"
        ? "/retail/day-close"
        : "/retail/dashboard";
  }, [myRole]);
  useEffect(() => {
    if (!sessionBlocking) return;
    // Session doosri jagah (main Counter History) se ON ho jaye
    // to popup khud gaib — har 5 second verdict refresh.
    const timer = window.setInterval(() => { void loadSessionRef.current(); }, 5000);
    return () => window.clearInterval(timer);
  }, [sessionBlocking]);
  useEffect(() => {
    if (!sessionBlocking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        leaveSessionGate();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sessionBlocking, leaveSessionGate]);
  // Mirror for the global key handler: while either popup is
  // open, no counter shortcut fires behind it (End must not pay
  // the bill underneath).
  const dayClosePopupRef = useRef<null | "close" | "today">(null);
  dayClosePopupRef.current = dayClosePopup;
  const tillMoneyPopupRef = useRef<TillMoneyMode | null>(null);
  tillMoneyPopupRef.current = tillMoneyPopup;
  // (Dec 2, owner: "product add kr raha hu product list m ni
  // aaraha") Same refresh as Classic: the popup renders the
  // catalog loaded at counter open, so a product added while this
  // counter sat open never appeared. Reload on open; the bill is
  // untouched by the reload.
  useEffect(() => {
    if (cardsProductListOpen) refreshCatalog();
  }, [cardsProductListOpen, refreshCatalog]);
  // Cards key parity (Dec 1, design train): the Cards copies of
  // the Classic key surfaces — Home delete-row popup, Alt+T
  // Retrieve (held bills) popup, F9 Recent Bills popup, and the
  // void form the Recent Bills popup opens (same API + rules as
  // Classic's Return-panel void). One open at a time; the
  // consumers below guard on each other's state, like Classic's
  // panel guards.
  const [cardsDeleteRowOpen, setCardsDeleteRowOpen] = useState(false);
  const [cardsDeleteRowText, setCardsDeleteRowText] = useState("");
  const [cardsDeleteRowError, setCardsDeleteRowError] = useState<string | null>(null);
  const [cardsRetrieveOpen, setCardsRetrieveOpen] = useState(false);
  const [cardsRecentBillsOpen, setCardsRecentBillsOpen] = useState(false);
  const [cardsVoidTarget, setCardsVoidTarget] = useState<RetailSaleSummaryRow | null>(null);
  const [cardsVoidPassword, setCardsVoidPin] = useState("");
  const [cardsVoidReason, setCardsVoidReason] = useState("");
  const [cardsVoidError, setCardsVoidError] = useState<string | null>(null);
  const [cardsVoidBusy, setCardsVoidBusy] = useState(false);
  const printLastRef = useRef<() => void>(() => {});
  const printStateRef = useRef({
    hasBill: false,
    hasLastReceipt: false,
    hasRecentSale: false,
  });
  printStateRef.current = {
    hasBill: lines.length > 0,
    hasLastReceipt: lastReceipt !== null,
    hasRecentSale: recentSales.length > 0,
  };
  // Key-handler refs (Nov 30): the handler + the Cards key
  // consumers need the live lines + selection + the qty setter
  // without re-subscribing. (Plus no longer uses them — Dec 3
  // ~18:22 it only toggles focus.)
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const selectedLineKeyRef = useRef(selectedLineKey);
  selectedLineKeyRef.current = selectedLineKey;
  const setLineQtyRef = useRef<(key: string, qty: number) => void>(() => {});
  // F1 payment-mode cycle (Nov 30): the key handler needs the
  // offered tenders + current pick + customer presence + the
  // chip-click handler without re-subscribing. offeredTenders is
  // derived further down; its ref is assigned there.
  const offeredTendersRef = useRef<CounterTender[]>([]);
  const checkoutMethodRef = useRef(checkoutMethod);
  checkoutMethodRef.current = checkoutMethod;
  const hasCustomerRef = useRef(false);
  hasCustomerRef.current = selectedCustomer !== null;
  const changeCheckoutMethodRef = useRef<(m: CounterTender) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // User Price popup open (T1): no counter shortcut fires
      // behind it (End must not pay a bill whose line is still
      // waiting for its price). The popup's own input handlers
      // (Enter/Esc) are separate React listeners and still run.
      if (pendingFloatingRef.current) return;
      // Shift Close / My Today popup open (Dec 3 ~18:42): same
      // rule — no shortcut acts behind the popup.
      if (dayClosePopupRef.current) return;
      if (tillMoneyPopupRef.current) return;
      // Session gate (owner Dec 10): no shortcut fires behind
      // the blocking session popup — punching starts only
      // after the session is open.
      if (sessionBlockingRef.current) return;
      // (Dec 6, arrow-key selection) An open dropdown owns the
      // arrows first: the Classic entry name-match list, the
      // customer search list and the Product List popup move
      // their own highlight on ArrowUp/ArrowDown and
      // preventDefault — the bill selection must not also move
      // behind them.
      if (
        (e.key === "ArrowUp" || e.key === "ArrowDown") &&
        e.defaultPrevented
      ) {
        return;
      }
      // G = Hold must never hijack typing (Nov 30): a letter key
      // types normally while focus is in any text field.
      const active = document.activeElement as HTMLElement | null;
      const typingInField =
        !!active &&
        (active.tagName === "INPUT" ||
          active.tagName === "TEXTAREA" ||
          active.tagName === "SELECT" ||
          active.isContentEditable);
      // + = focus toggle (Dec 3 ~18:22, owner correction): Plus
      // never increments. In a quantity field it toggles focus
      // (entry QTY -> search bar; a line qty box -> entry QTY /
      // Cards search) instead of typing. The Cards line-card
      // qty inputs ("Quantity for …") count as qty fields too.
      const activeLabel = active?.getAttribute("aria-label") ?? "";
      const qtyFieldFocused =
        typingInField &&
        // (Dec 2, Candela entry flow) The entry QTY label is
        // "Quantity of the selected item" after the field merge
        // ("just-added" before it) — "Quantity of the" covers
        // both, so + keeps working across the rebase.
        (activeLabel.startsWith("Quantity of the") ||
          activeLabel.startsWith("Quantity for "));
      // Slash / minus cycles (Nov 30): which rail/entry field
      // owns focus decides whether "/" and "-" cycle or type.
      // Codes carry hyphens (SUGAR-1KG): "-" jumps only from an
      // EMPTY barcode field. (Dec 1, Cards parity) The Cards
      // rail's Discount input ("Discount in …") is its Receipt
      // Disc field, and the Cards search box is its Barcode
      // field — the cycles run Search <-> Discount there. (Dec
      // 22, 2026) Cards now carries the same Cash Paid field as
      // Classic ("Cash paid in rupees"), so End pays from it in
      // both views; the slash/minus landings are unchanged.
      const discFieldFocused =
        typingInField &&
        (activeLabel === "Bill discount in percent" ||
          activeLabel === "Bill discount in rupees" ||
          activeLabel === "Discount in percent" ||
          activeLabel === "Discount in rupees");
      const cashPaidFieldFocused =
        typingInField && activeLabel === "Cash paid in rupees";
      // (Dec 6, owner) The rail Adjustment field is a signed
      // amount ("-10" lowers the bill) — "-" must type there,
      // not jump focus; the resolver guards on this flag.
      const adjustmentFieldFocused =
        typingInField &&
        activeLabel.startsWith("Receipt adjustment in rupees");
      const barcodeFieldFocused =
        typingInField &&
        (activeLabel.startsWith("Barcode") ||
          active === searchRef.current ||
          // (Dec 2, shortcut audit) The Classic entry field by
          // ref too — label-proof, so End / the empty-field
          // rules survive any entry-row relabelling.
          active === classicEntryRef.current);
      const barcodeEmpty =
        barcodeFieldFocused &&
        (active as HTMLInputElement | null)?.value === "";
      // (Dec 2, shortcut audit) The counter's WORKING fields —
      // entry row, grid/line inputs, rail inputs. End / Home /
      // Page Up fire from these (caret-to-end/start in a
      // one-line working field is useless, and the cashier's
      // focus rests in the entry field). Popup inputs (delete-
      // row serial, void reason/PIN, customer form) and the
      // customer search / walk-in name are NOT working fields:
      // End keeps caret-to-end there.
      const counterFieldFocused =
        typingInField &&
        (active === classicEntryRef.current ||
          active === searchRef.current ||
          activeLabel.startsWith("Barcode") ||
          activeLabel.startsWith("Name or code") ||
          activeLabel.startsWith("Quantity of the") ||
          activeLabel.startsWith("Quantity for ") ||
          activeLabel.startsWith("Amount in rupees for ") ||
          activeLabel.startsWith("Rate of the just-added item") ||
          // (Dec 2, Candela entry flow) The merged entry row's
          // price field: wholesale "Price in rupees for the
          // selected item" (covered by the grid prefix below),
          // retail readout "Price of the selected item".
          activeLabel.startsWith("Price of the selected item") ||
          activeLabel.startsWith("Price in rupees for ") ||
          activeLabel.startsWith("Discount percent for ") ||
          activeLabel.startsWith("Unit discount in rupees for ") ||
          activeLabel.startsWith("Unit for ") ||
          activeLabel.startsWith("Salesperson for ") ||
          activeLabel.startsWith("Receipt adjustment in rupees") ||
          // (Dec 3, rail split) The split amount fields are
          // working fields too — End pays the split from them.
          activeLabel.endsWith("amount in rupees") ||
          activeLabel === "Gift coupon code" ||
          activeLabel === "Loyalty points to redeem" ||
          discFieldFocused ||
          cashPaidFieldFocused);
      // (Dec 6, arrow-key selection) A <select> (Unit /
      // Salesperson pickers, Branch) keeps its native
      // ArrowUp/ArrowDown option change — the resolver never
      // turns those arrows into a bill-selection move.
      const selectFieldFocused =
        typingInField && active?.tagName === "SELECT";
      const action = resolveClassicKey({
        key: e.key,
        ctrlOrMeta: e.ctrlKey || e.metaKey,
        alt: e.altKey,
        classic: classicModeRef.current,
        // (Dec 1, design train, owner order) Cards key parity:
        // the SAME key map resolves in Cards with the SAME
        // meanings. The Cards consumers of the signals live
        // below (search "Cards key parity").
        cardsParity: !classicModeRef.current,
        checkoutOpen: checkoutOpenRef.current,
        hasBill: printStateRef.current.hasBill,
        hasLastReceipt: printStateRef.current.hasLastReceipt,
        hasRecentSale: printStateRef.current.hasRecentSale,
        typingInField,
        qtyFieldFocused,
        discFieldFocused,
        cashPaidFieldFocused,
        adjustmentFieldFocused,
        barcodeFieldFocused,
        barcodeEmpty,
        counterFieldFocused,
        selectFieldFocused,
      });
      if (!action) return;
      // (Dec 10, 2026 full-sweep fix) No direct shortcut fires
      // behind an open popup: with the Product List / Recent
      // Bills / negative-stock / any modal dialog on screen, End
      // must not pay, Alt+G must not hold, Ctrl+D must not clear,
      // F1/F7/F12/Alt+P stand down — only a toggle key closing
      // its own sole popup (F3, Alt+T, Alt+R) passes. The popup's
      // own arrows/Esc/Enter are separate listeners, untouched.
      // preventDefault still runs so F1/F12/Ctrl+D never fall
      // through to the browser behind the popup.
      if (counterPopupBlocksKeyAction(action, openCounterPopupLabels())) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if (action === "focus-entry") {
        const target = classicModeRef.current
          ? classicEntryRef.current
          : searchRef.current;
        target?.focus();
        target?.select();
        return;
      }
      if (action === "open-checkout") {
        openCheckoutRef.current();
        return;
      }
      if (action === "select-prev-line" || action === "select-next-line") {
        // (Dec 6, owner report) ArrowUp/ArrowDown move the
        // selected bill line, Candela-style — stop at the ends,
        // never wrap. The selection drives F6 cost / F8 profit /
        // Items Disc exactly like a row click; the newly
        // selected line scrolls into view so the highlight is
        // always visible while arrowing. Same math as the
        // Classic bottom-bar Up/Down buttons (moveSelection).
        const dir = action === "select-next-line" ? 1 : -1;
        const ls = linesRef.current;
        if (ls.length === 0) return;
        const idx = ls.findIndex((l) => l.key === selectedLineKeyRef.current);
        const next =
          idx === -1
            ? dir === 1
              ? 0
              : ls.length - 1
            : Math.min(ls.length - 1, Math.max(0, idx + dir));
        const key = ls[next].key;
        setSelectedLineKey(key);
        requestAnimationFrame(() => {
          document
            .querySelector(`[data-line-key="${CSS.escape(key)}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
        return;
      }
      if (action === "clear-bill") {
        clearBillRef.current();
        return;
      }
      if (action === "toggle-rate") {
        toggleRateRef.current();
        return;
      }
      if (action === "toggle-profit") {
        // Owner/supervisor only (canViewMargin): for a cashier F8
        // does nothing — no cost data exists on their client.
        if (canViewMarginRef.current) { setRailProfitMode((m) => nextF8ProfitMode(m)); refreshCatalogRef.current(); }
        return;
      }
      if (action === "delete-row-prompt") {
        setDeleteRowSignal((v) => v + 1);
        return;
      }
      if (action === "toggle-cost") {
        // F6 (Nov 30 ~20:28): cost readout — same margin gate as
        // F8; a cashier's F6 does nothing.
        if (canViewMarginRef.current) { setRailCostShown((v) => !v); refreshCatalogRef.current(); }
        return;
      }
      if (action === "toggle-print") {
        // F12 (Nov 30): flip the same printReceipt state the
        // Classic bottom-strip checkbox controls — the checkbox
        // reflects it instantly.
        setPrintReceipt((v) => !v);
        return;
      }
      if (action === "focus-customer") {
        // F4 (Nov 30): ClassicCounterView runs the two-step
        // cycle on this signal (focus customer field -> Add
        // customer popup).
        setCustomerFocusSignal((s) => s + 1);
        return;
      }
      if (action === "hold-bill") {
        // G (Nov 30) / Alt+G (Dec 8 ~21:33, owner order): hold
        // the current bill — the same handler as the Hold
        // button (server-shared holding, cap 2).
        holdCurrentRef.current();
        return;
      }
      if (action === "open-retrieve") {
        if (!myPermissionsRef.current?.includes("hold_bills")) return;
        // Alt+T (Nov 30): ClassicCounterView toggles the
        // held-bills (Retrieve) panel on this signal — the same
        // open path as the Retrieve function-bar button.
        void syncHoldsRef.current();
        setRetrieveSignal((s) => s + 1);
        return;
      }
      if (action === "open-product-list") {
        // Alt+L (Dec 1, Candela completion T3) / F3 (Dec 2 ~17:35,
        // owner: F3 brings up ALL items): ClassicCounterView
        // toggles the Product List popup on this signal — the
        // same open path as the Product List function-bar button.
        setProductListSignal((s) => s + 1);
        return;
      }
      if (action === "open-return") {
        if (!myPermissionsRef.current?.includes("returns")) return;
        // Alt+R (Dec 1, Candela completion T6): Classic opens
        // the Sales Return panel on this signal; Cards opens
        // Recent Bills — the same surfaces the Return buttons
        // open, where return lines can be added to the open
        // bill (mixed) or returned standalone.
        if (classicModeRef.current) setReturnSignal((s) => s + 1);
        else setCardsRecentBillsOpen(true);
        return;
      }
      if (action === "plus-focus") {
        // + (Dec 3 ~18:22, owner correction): focus toggle only
        // — search bar <-> entry QTY in Classic (the consumer
        // lives in ClassicCounterView); in Cards, focus the
        // search bar (the consumer below). Plus NEVER changes
        // any quantity; quantity is typed manually.
        setPlusFocusSignal((s) => s + 1);
        return;
      }
      if (action === "delete-last-line") {
        // Page Up (Nov 30): ClassicCounterView removes the last
        // line on this signal (grid removal path), ignoring the
        // press while a popup/panel owns the screen.
        setDeleteLastSignal((s) => s + 1);
        return;
      }
      if (action === "slash-cycle") {
        // / (Nov 30): ClassicCounterView cycles focus Receipt
        // Disc <-> Cash Paid on this signal.
        setSlashSignal((s) => s + 1);
        return;
      }
      if (action === "minus-cycle") {
        // - (Nov 30): ClassicCounterView cycles focus Barcode
        // <-> Cash Paid on this signal. (Jan 2, 2027, owner:
        // the entry field cycles even with text in it — "-"
        // never types there anymore.)
        setMinusSignal((s) => s + 1);
        return;
      }
      if (action === "cycle-payment-mode") {
        // F1 / Alt+M (Nov 30): next offered tender, wrapping,
        // through the chips' own changeCheckoutMethod — the
        // sale completes on the F1 pick exactly as if clicked.
        // Tenders not usable right now (Udhaar without a
        // customer, or with the bill's Allowed tick OFF) are
        // skipped, same as the disabled chip.
        const usable = offeredTendersRef.current.filter(
          (t) =>
            canUseTender(t, { hasCustomer: hasCustomerRef.current }) &&
            (t !== "udhaar" || creditAllowedRef.current),
        );
        if (usable.length > 1) {
          const idx = usable.indexOf(checkoutMethodRef.current);
          changeCheckoutMethodRef.current(usable[(idx + 1) % usable.length]);
        }
        return;
      }
      printLastRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- Cards key parity consumers (Dec 1, design train) --------
  // The resolver now resolves the Classic key map in Cards too
  // (cardsParity, owner order "card waly mn b same shortcut keys
  // sath kam ho jo ham ny classsic m set ki"). The signal actions
  // are consumed by ClassicCounterView in Classic; in Cards these
  // effects run the same surfaces here. Each guards on the Cards
  // popups being closed — a key never acts behind a popup, the
  // same rule Classic's panel guards enforce. Classic never runs
  // these (isClassic short-circuits), so Classic is untouched.
  const cardsPopupOpen =
    cardsProductListOpen ||
    cardsCustomerFormOpen ||
    cardsDeleteRowOpen ||
    cardsRetrieveOpen ||
    cardsRecentBillsOpen ||
    cardsVoidTarget !== null ||
    dayClosePopup !== null ||
    tillMoneyPopup !== null;
  // F4 customer cycle (Cards): 1st press focuses the rail's
  // customer search field (typing opens the results list under
  // it, as in Classic); 2nd press — focus already there — opens
  // Add customer. A customer already attached: 1st press lands
  // on the Clear button (Classic's Change-button landing) and
  // the 2nd press — focus already there — opens Add customer
  // too (Dec 10, 2026 full-sweep fix: Add was unreachable by F4
  // until the customer was cleared).
  useEffect(() => {
    if (!customerFocusSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    const input = cardsCustomerSearchRef.current;
    if (input) {
      if (document.activeElement === input) {
        if (canAddCustomer) setCardsCustomerFormOpen(true);
      } else {
        input.focus();
        input.select();
      }
    } else if (document.activeElement === cardsCustomerClearRef.current) {
      if (canAddCustomer) setCardsCustomerFormOpen(true);
    } else {
      cardsCustomerClearRef.current?.focus();
    }
    // The cycle must run ONLY on an F4 press, never on typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerFocusSignal]);
  // Alt+L (Cards): toggle the Product List popup — the same open
  // path as the toolbar button.
  useEffect(() => {
    if (!productListSignal || isClassic) return;
    if (
      checkoutOpen ||
      cardsCustomerFormOpen ||
      cardsDeleteRowOpen ||
      cardsRetrieveOpen ||
      cardsRecentBillsOpen ||
      cardsVoidTarget
    )
      return;
    setCardsProductListOpen((v) => !v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productListSignal]);
  // Page Up (Cards): delete the last line through the same
  // setLineQty(key, 0) the line card's × button uses.
  useEffect(() => {
    if (!deleteLastSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    const ls = linesRef.current;
    const last = ls[ls.length - 1];
    if (last) setLineQtyRef.current(last.key, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteLastSignal]);
  // Home (Cards): open the delete-row popup (serial number ->
  // that line deleted, the Classic Home behaviour). (Dec 3,
  // owner bug) Never on an empty bill and never while a sale is
  // completing — the Classic consumer's guards, mirrored.
  useEffect(() => {
    if (!deleteRowSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    if (linesRef.current.length === 0 || busy) return;
    setCardsDeleteRowText("");
    setCardsDeleteRowError(null);
    setCardsDeleteRowOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteRowSignal]);
  const closeCardsDeleteRow = () => {
    setCardsDeleteRowOpen(false);
    setCardsDeleteRowText("");
    setCardsDeleteRowError(null);
    searchRef.current?.focus();
  };
  // Cards popups (owner Dec 6): Esc closes the topmost popup
  // from anywhere — the old input-only Esc handlers missed
  // whenever focus sat outside the one wired field.
  useEscapeClose(cardsDeleteRowOpen, closeCardsDeleteRow);
  useEscapeClose(cardsRetrieveOpen, () => setCardsRetrieveOpen(false));
  useEscapeClose(cardsVoidTarget !== null, () => setCardsVoidTarget(null));
  useEscapeClose(negativeStockConfirm !== null, () =>
    setNegativeStockConfirm(null),
  );
  useEscapeClose(productNotFoundCode !== null, () =>
    setProductNotFoundCode(null),
  );
  useEscapeClose(cashPaidEmptyOpen, () => setCashPaidEmptyOpen(false));
  useEscapeClose(cashShortPopup !== null, closeCashShortPopup);
  // Price/cost + discount popup (owner Dec 16): focus OK par,
  // Enter aur Esc dono band karein — Esc shared stack se,
  // Enter OK button ka native click (PopupArrowKeys alertdialog
  // ko bhi focus karta hai). Cash-short popup mein button nahi
  // (owner rule) — wahan Enter bhi Esc ki tarah band kare,
  // peeche bill par Enter na jaye.
  useEscapeClose(belowCostPopup !== null, closeBelowCostPopup);
  useEffect(() => {
    if (cashShortPopup === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      closeCashShortPopup();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cashShortPopup]);
  const submitCardsDeleteRow = () => {
    const ls = linesRef.current;
    const n = Math.trunc(Number(cardsDeleteRowText));
    if (!Number.isFinite(n) || n < 1 || n > ls.length) {
      setCardsDeleteRowError(
        ls.length === 0
          ? "The bill has no rows to delete."
          : `Enter a row number between 1 and ${ls.length}.`,
      );
      return;
    }
    setLineQtyRef.current(ls[n - 1].key, 0);
    closeCardsDeleteRow();
  };
  // Slash / Minus (Cards): focus cycles between the search box
  // (the Cards Barcode field) and the rail Discount input (the
  // Cards Receipt Disc) — Slash lands on Discount from anywhere
  // else, Minus lands on Search (Classic's Entry landing); the
  // resolver already decided the press is a jump, not typing
  // (hyphens in codes still type). The Cards Cash Paid field
  // (Dec 22, 2026) does not change these landings.
  useEffect(() => {
    if (!slashSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    if (document.activeElement === cardsDiscountRef.current) {
      searchRef.current?.focus();
      searchRef.current?.select();
    } else {
      // (Dec 6, owner correction) Slash lands on the Rs field:
      // Cards has ONE Discount input with a Rs/% toggle, so put
      // it in rupees mode first — a typed % discount converts
      // to its rupee amount, so the figure never changes, only
      // the unit the cashier types in.
      if (discountMode === "percent") {
        setDiscountInput(
          discountPaisa > 0 ? paisaToRupeesInput(discountPaisa) : "",
        );
        setDiscountMode("rupees");
      }
      cardsDiscountRef.current?.focus();
      cardsDiscountRef.current?.select();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashSignal]);
  useEffect(() => {
    if (!minusSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    // (Dec 3, Cards shortcut parity) Classic's minus lands on
    // the ENTRY field from anywhere else (Entry -> Cash Paid ->
    // Entry). The Cards pair is Search <-> Discount, so minus
    // lands on Search from anywhere else (line inputs, rail
    // fields, body) and jumps Search -> Discount. Slash keeps
    // the opposite landing (anywhere else -> Discount), exactly
    // like Classic's Receipt Disc.
    if (document.activeElement === searchRef.current) {
      cardsDiscountRef.current?.focus();
      cardsDiscountRef.current?.select();
    } else {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minusSignal]);
  // Search focus guard (Cards twin of the Classic guard,
  // owner Dec 25, 2026): focus body par gir jaye aur koi
  // popup/gate/lock screen par na ho to cursor khud search
  // box par wapas; kisi asal field/button se kabhi nahi
  // ladhta. Faisla lib/retail-entry-focus mein pin hai.
  useEffect(() => {
    if (isClassic) return;
    const snapshot = () => ({
      activeKind: classifyActiveElement(
        document.activeElement,
        searchRef.current,
      ),
      // (Owner Dec 27, 2026) Shift Close / My Today popup state
      // rides along with the DOM dialog scan, and focus inside
      // ANY dialog is a real holder (lib pin) — the counted-cash
      // field must never lose the cursor to this guard.
      popupOpen:
        openCounterPopupLabels().length > 0 ||
        dayClosePopupRef.current !== null,
      gateBlocking: sessionBlocking || locked,
      activeInsideDialog: elementInsideDialog(document.activeElement),
    });
    const onFocusOut = () => {
      requestAnimationFrame(() => {
        if (!searchRef.current) return;
        if (shouldReclaimEntryFocus(snapshot())) {
          searchRef.current.focus();
        }
      });
    };
    window.addEventListener("focusout", onFocusOut);
    // Focus watchdog (owner Dec 27, 2026 — Classic twin):
    // focusout guard sirf tab chalta hai jab focus kahin se
    // nikle; click beech mein ruk jaye, field ka node badal
    // jaye ya page reload ho jaye to focusout aata hi nahi
    // aur search box mari rehti hai. Watchdog har 500ms wahi
    // narrow faisla dohrata hai — focus kahin nahi, koi
    // popup/gate nahi, window focused, pointer free — tab
    // hi cursor search par wapas. Asal focus holder se
    // kabhi nahi ladhta (lib/retail-entry-focus pin).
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
      if (!searchRef.current) return;
      if (
        shouldWatchdogReclaimEntryFocus({
          ...snapshot(),
          windowFocused: document.hasFocus(),
          pointerHeld,
        })
      ) {
        searchRef.current.focus();
      }
    }, 500);
    return () => {
      window.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.clearInterval(watchdog);
    };
  }, [isClassic, sessionBlocking, locked]);
  // Plus (Cards, Dec 3 ~18:22): Cards has no entry QTY field —
  // Plus focuses the search bar (and never increments; the
  // line qty is typed in the cart rows).
  useEffect(() => {
    if (!plusFocusSignal || isClassic) return;
    if (checkoutOpen || cardsPopupOpen) return;
    searchRef.current?.focus();
    searchRef.current?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plusFocusSignal]);
  // Alt+T (Cards): toggle the Retrieve (held bills) popup.
  useEffect(() => {
    if (!retrieveSignal || isClassic) return;
    if (!canDo("hold_bills") && !cardsRetrieveOpen) return;
    if (checkoutOpen) return;
    if (
      cardsProductListOpen ||
      cardsCustomerFormOpen ||
      cardsDeleteRowOpen ||
      cardsRecentBillsOpen ||
      cardsVoidTarget
    )
      return;
    setCardsRetrieveOpen((v) => !v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retrieveSignal]);
  // F9 (Cards): Recent Bills popup — ClassicCounterView owns the
  // Classic F9 listener; this is the Cards one. Ignored while
  // the checkout modal, the price popup or the add-customer form
  // owns the screen.
  useEffect(() => {
    if (isClassic) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F9") return;
      // (Dec 3, Cards shortcut parity) The same popup guards
      // Classic's F9 listener carries — F9 never toggles
      // Recent Bills behind the Product List / delete-row /
      // Retrieve popups or the void form. Recent Bills itself
      // is NOT guarded: F9 still toggles it closed.
      // (Dec 10, 2026 full-sweep fix) Alt/Ctrl/Meta+F9 is never
      // hijacked, and the shared dialog guard covers the popups
      // the state list missed: Shift Close / My Today, Till Money,
      // the negative-stock popups, session, batch/credit details.
      if (
        recentBillsF9Blocked({
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          openPopupLabels: openCounterPopupLabels(),
        }) ||
        checkoutOpenRef.current ||
        pendingFloatingRef.current ||
        cardsCustomerFormOpen ||
        cardsProductListOpen ||
        cardsDeleteRowOpen ||
        cardsRetrieveOpen ||
        cardsVoidTarget !== null
      )
        return;
      e.preventDefault();
      setCardsRecentBillsOpen((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    isClassic,
    cardsCustomerFormOpen,
    cardsProductListOpen,
    cardsDeleteRowOpen,
    cardsRetrieveOpen,
    cardsVoidTarget,
  ]);
  // Cards void (from the Recent Bills popup): the same POST +
  // rules as Classic's Return-panel void (reason + supervisor
  // PIN; stock returned server-side, so refresh the catalog).
  const submitCardsVoid = async () => {
    if (!canDo("void_bill")) return;
    if (!cardsVoidTarget || cardsVoidPassword.trim() === "" || cardsVoidReason.trim() === "")
      return;
    setCardsVoidBusy(true);
    setCardsVoidError(null);
    try {
      const res = await fetch(`/api/retail/sales/${cardsVoidTarget.id}/void`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: cardsVoidPassword, reason: cardsVoidReason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCardsVoidError(data?.error ?? "Voiding failed. Check the password and try again.");
        return;
      }
      const ref = saleSlipRef(cardsVoidTarget);
      setCardsVoidTarget(null);
      setCardsVoidPin("");
      setCardsVoidReason("");
      setNotice(`Bill ${ref} voided — stock returned, bill reversed.`);
      void loadRecent();
      refreshCatalog();
    } catch {
      setCardsVoidError("Voiding failed. Check the connection and try again.");
    } finally {
      setCardsVoidBusy(false);
    }
  };

  // Owner Dec 16: slip kabhi browser/PDF dialog mein nahi jayegi
  // (Windows Print to PDF Documents mein PDF save kar ke memory
  // bharta tha) — seedha real printer, warna saaf notice.

  // Direct print (Nov 2026; chain completed Dec 14, 2026): the
  // silent send for a Classic/Cards receipt or bill, on the Bill
  // printer. Returns the printer name when the slip was sent,
  // null on any failure — the caller falls back to the browser
  // dialog; a print failure never throws, never blocks the sale.
  // Chain (lib/retail-direct-print.ts): AsanPrint text first (the
  // restaurant chain), then QZ Tray HTML, then the browser.
  // (173, Candela C5) Receipt copies: the slip is sent once per
  // copy (receipt.copies, 1–5). A failed copy aborts the rest and
  // returns null so the caller falls back to the browser dialog
  // (which prints once — the operator re-prints from there).
  const tryDirectPrint = useCallback(
    async (receipt: ReceiptData, bill: boolean): Promise<string | null> => {
      // No printer configured still tries direct: the embedded
      // printer service finds the real thermal printer itself
      // (owner Dec 16: seedha printer, PDF file kabhi nahi).
      try {
        // Copies (Settings on this PC + per-bill count, higher
        // wins) loop inside the direct chain — one call here.
        return await sendRetailBillDirect({
          receipt,
          bill,
          printer: invoicePrinter,
          copies: receipt.copies ?? 1,
          // (Dec 2, Candela rail) "Print Balance" rides every
          // direct print (sale, reprint, bill).
          printBalance,
        });
      } catch {
        return null;
      }
    },
    [invoicePrinter, printBalance],
  );

  // After a scan/add, scroll the bill list so the just-touched
  // (bottom) line is visible, and make that line the selected
  // one (Dec 6, owner: a re-scanned item comes to the end
  // updated — the highlight and the rail panel follow it). The
  // touched line is always last after an add (append or
  // merge-move in addBillLine), so selecting the last line is
  // exact for every add path; a merge that cancels a line out
  // (qty lands on zero) selects the new last line instead.
  useEffect(() => {
    if (selectTouchedLineRef.current) {
      selectTouchedLineRef.current = false;
      setSelectedLineKey(
        lines.length > 0 ? lines[lines.length - 1].key : null,
      );
    }
    if (!billTouchedRef.current) return;
    billTouchedRef.current = false;
    const el = billListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    const grid = classicGridRef.current;
    if (grid) grid.scrollTop = grid.scrollHeight;
  }, [lines]);

  const productById = useMemo(
    () => new Map(cachedProducts.map((p) => [p.id, p])),
    [cachedProducts],
  );

  // (187, Candela completion T4) Products whose bill quantity
  // exceeds the catalog on-hand — the Cards stock readout flags
  // them red in warn mode (Classic flags its On Hand the same
  // way). Empty in block/allow modes.
  const shortProductIds = useMemo(() => {
    if (counterSettings.retail_negative_stock_mode !== "warn") return new Set<string>();
    const requiredByProduct = new Map<string, number>();
    for (const l of lines) {
      const p = productById.get(l.productId);
      const unit = p?.units.find((u) => u.id === l.unitId) ?? null;
      const factor = unit ? Number(unit.factor_to_base) : 1;
      requiredByProduct.set(
        l.productId,
        (requiredByProduct.get(l.productId) ?? 0) + l.qty * factor,
      );
    }
    const availableByProduct = new Map<string, number>(
      [...requiredByProduct.keys()].map((id) => [
        id,
        productById.get(id)?.stock_qty ?? 0,
      ]),
    );
    return new Set(
      stockShortfalls(requiredByProduct, availableByProduct).map((s) => s.productId),
    );
  }, [counterSettings.retail_negative_stock_mode, lines, productById]);

  // (Nov 30: Auto removed.) The toggle IS the rate — attach /
  // detach / fresh-bill resets keep it matched to the customer
  // (see attachCustomer), and F7 / a click overrides it.
  const effectiveRate: RateType = rateMode;

  // Per-customer prices (088, Phase 2): the attached customer's
  // overrides, fetched when the customer changes and cleared when
  // the customer is cleared. An override replaces the catalog price
  // as the line's fallback before tiers — the same order the server
  // applies, so the preview and the stored bill agree.
  const [customerPrices, setCustomerPrices] = useState<Map<string, number> | null>(null);
  // Phase 4 (168): branch price overrides for the preview branch
  // and the department this counter is bound to (null when the
  // feature is off or the counter is unbound). The branch override
  // sits BELOW the customer override in the preview order, exactly
  // as the server resolves it.
  const [branchPrices, setBranchPrices] = useState<BranchPriceMap | null>(null);
  const [departmentTill, setDepartmentTill] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    setCustomerPrices(null);
    if (!selectedCustomer) return;
    let live = true;
    fetch(`/api/retail/customers/${selectedCustomer.id}/prices`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d) {
          setCustomerPrices(
            buildCustomerPriceMap(
              (d.overrides ?? []).map((o: { productId: string; unitId: string | null; pricePaisa: number }) => ({
                customer_id: selectedCustomer.id,
                product_id: o.productId,
                unit_id: o.unitId,
                price_paisa: o.pricePaisa,
              })),
            ),
          );
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [selectedCustomer]);

  // Tier-aware price preview (056): the same rule the server applies
  // in the sale transaction — when the line qty reaches a tier, the
  // tier price replaces the catalog price for that line. Resolution
  // order (168): customer override → branch override → catalog → tier.
  const priceForMode = useCallback(
    (product: ProductRow, unit: UnitRow | null, qty: number, mode: RetailCounterRate) => {
      // (170, Candela C2) A product with user_price OFF ignores the
      // attached customer's per-customer price override entirely.
      const customerOverride =
        product.user_price === false
          ? null
          : lookupCustomerPrice(customerPrices, product.id, unit?.id ?? null);
      const branchOverride = lookupBranchPrice(branchPrices, branchId, product.id, unit?.id ?? null);
      // The branch override's retail side feeds the retail fallback
      // and its wholesale side the wholesale fallback (a missing side
      // falls back to its central price) — same as the server.
      const branchRetail = branchOverride?.retail ?? null;
      const branchWholesale = branchOverride?.wholesale ?? null;
      return resolveTierAwarePrice({
        fallbackPaisa: resolveCustomerPricePaisa({
          fallbackPaisa: resolveBranchPricePaisa({
            fallbackPaisa: resolveUnitPricePaisa(product, unit, mode),
            overridePaisa: mode === "wholesale" ? branchWholesale : branchRetail,
          }),
          overridePaisa: customerOverride,
        }),
        fallbackWholesalePaisa: resolveCustomerPricePaisa({
          fallbackPaisa: resolveBranchPricePaisa({
            fallbackPaisa: resolveUnitPricePaisa(product, unit, "wholesale"),
            overridePaisa: branchWholesale,
          }),
          overridePaisa: customerOverride,
        }),
        tiers: product.tiers ?? [],
        unitId: unit?.id ?? null,
        qty,
        rateType: mode,
        enabled: tierPricingEnabled,
      });
    },
    [tierPricingEnabled, customerPrices, branchPrices, branchId],
  );
  const priceFor = useCallback(
    (product: ProductRow, unit: UnitRow | null, qty: number) =>
      priceForMode(product, unit, qty, effectiveRate),
    [priceForMode, effectiveRate],
  );

  // Customer search against the shared customer database (the same
  // /api/customers lookup the till uses — one database, no dupes).
  useEffect(() => {
    const q = customerQuery.trim();
    if (selectedCustomer || q.length < 2) {
      setCustomerResults([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      fetch(`/api/customers?q=${encodeURIComponent(q)}&limit=8`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (live && d) {
            setCustomerResults(d.customers ?? []);
            setCustomerSearchedQuery(q);
          }
        })
        .catch(() => {});
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [customerQuery, selectedCustomer]);

  // Reprice one line at its current qty (145): a set Price
  // override wins outright — no tier, rate or customer reprice
  // touches the line until the cashier clears it. Without one,
  // the catalog / customer / tier price applies. Every reprice
  // path (rate change, qty edit, merge, held-bill resume) funnels
  // through here, so an override can never be silently lost.
  const repriceLine = useCallback(
    (l: CartLine): CartLine => {
      if (l.priceOverridePaisa !== null) {
        return { ...l, unitPricePaisa: l.priceOverridePaisa, isTierPrice: false };
      }
      const product = productById.get(l.productId);
      if (!product) return l;
      const unit = product.units.find((u) => u.id === l.unitId) ?? null;
      const priced = priceForMode(product, unit, l.qty, l.rateMode ?? effectiveRate);
      return { ...l, unitPricePaisa: priced.unitPricePaisa, isTierPrice: priced.isTierPrice };
    },
    [priceForMode, effectiveRate, productById],
  );

  // Customer price overrides arrive: reprice har line apne mode
  // par. F7 rate switch existing lines ko NAHI chhedta (owner
  // Dec 16) — wholesale line wholesale, retail line retail.
  useEffect(() => {
    setLines((prev) => prev.map((l) => repriceLine(l)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerPrices]);

  const addLine = useCallback(
    (
      product: ProductRow,
      unit: UnitRow | null,
      qty: number,
      fromScale = false,
      priceOverridePaisa: number | null = null,
      stockApproved = false,
    ) => {
      // Session gate (owner Dec 10 + Dec 13 flash fix): no line
      // is punched until the session is CONFIRMED open for this
      // branch+counter. While the verdict is still loading the
      // add is held silently — the popup only appears on a
      // confirmed not-open/closed verdict.
      if (sessionBlockingRef.current) return;
      // The tally rule (lib/retail-bill.ts) lives in addBillLine:
      // a new product+unit appends at the bottom; one already in
      // the bill merges (qty grows) and MOVES to the bottom, so
      // the most recently scanned line is always last. Every add
      // path — scanner, card, list — funnels through here.
      // User Price (T1, Candela completion): a floating-price
      // product has no catalog rate — adding it without a price
      // parks the add in the Enter-price popup instead of
      // landing a priceless line (the completion-time 400 stays
      // as the server backstop). Every add path funnels through
      // here, so scan / entry / card / scale all prompt alike.
      // The popup's Enter replays this call WITH the typed price.
      if (product.floating_price === true && priceOverridePaisa === null) {
        setFloatingPriceText("");
        setFloatingPriceError(null);
        setPendingFloating({ product, unit, qty, fromScale });
        return;
      }
      // (Owner Dec 9 2026 ~08:38, Nimbus-style Yes/No) Punch-time
      // negative-stock decision, at this one funnel so scan /
      // search Enter / dropdown / Product List / Cards tile /
      // Wholesale F7 add all ask alike. The bill total after
      // this add vs the branch on-hand decides (lib
      // retail-negative-stock-popup): within stock adds silently
      // exactly as before; short + Sell without stock OFF
      // (block) refuses with a clear message; short + ON
      // (allow/warn) parks the add in the Yes/No popup — Yes
      // replays this call with stockApproved, No adds nothing.
      if (!stockApproved && qty > 0) {
        const factor = unit ? Number(unit.factor_to_base) : 1;
        let alreadyInBill = 0;
        for (const l of linesRef.current) {
          if (l.productId !== product.id || l.qty <= 0) continue;
          const lineUnit =
            product.units.find((u) => u.id === l.unitId) ?? null;
          alreadyInBill +=
            l.qty * (lineUnit ? Number(lineUnit.factor_to_base) : 1);
        }
        const decision = negativeStockAddDecision({
          mode: counterSettingsRef.current.retail_negative_stock_mode,
          popupEnabled:
            counterSettingsRef.current.retail_negative_stock_popup_enabled,
          stockQty: product.stock_qty,
          alreadyInBillBaseQty: alreadyInBill,
          addBaseQty: qty * factor,
        });
        if (decision.action === "refuse") {
          setErrorMsg(
            decision.available <= 0
              ? `"${product.name}" is out of stock (stock ${formatBillQty(decision.available)}). Sell without stock is off in Settings, so this item cannot be added.`
              : `"${product.name}" has only ${formatBillQty(decision.available)} in stock — this bill needs ${formatBillQty(decision.required)}. Sell without stock is off in Settings, so this item cannot be added.`,
          );
          return;
        }
        if (decision.action === "ask") {
          setPendingNegativeAdd({
            product,
            unit,
            qty,
            fromScale,
            priceOverridePaisa,
            available: decision.available,
            required: decision.required,
          });
          return;
        }
        // (269, owner Jan 1 2027) Popup OFF in Settings: a short
        // add lands directly, exactly as a Yes would — record the
        // same punch approval a Yes records, so the completion
        // confirm stays silent for it too (one decision, not two).
        if (
          decision.action === "add" &&
          decision.shortfall > 0 &&
          counterSettingsRef.current.retail_negative_stock_popup_enabled ===
            false
        ) {
          const prev =
            punchApprovedNegativeRef.current.get(product.id) ?? 0;
          punchApprovedNegativeRef.current.set(
            product.id,
            Math.max(prev, decision.required),
          );
        }
      }
      // (Entry row, Nov 27) A custom price typed in the Classic
      // entry row's Price field arrives as priceOverridePaisa —
      // the same line rate override the grid's Rate box sets. A
      // product with Allow price change OFF ignores it outright
      // (the setLinePriceOverride gate, at the funnel) — except a
      // floating-price product, whose entered price is REQUIRED
      // (T1: the flag pair would otherwise make it unsellable;
      // the server applies the same exception).
      const overridePaisa =
        product.allow_price_change === false && product.floating_price !== true
          ? null
          : priceOverridePaisa;
      // (owner Dec 15) Typed price cost se kam nahi — wholesale
      // and retail alike, cost-equal allowed. A cashier's
      // catalog carries no cost, so there the server block is
      // the word (same English error, no cost figure shown).
      if (
        overridePaisa !== null &&
        typedPriceBelowCost({
          pricePaisa: overridePaisa,
          factorToBase: unit ? Number(unit.factor_to_base) : 1,
          costPaisa: product.cost_paisa ?? 0,
        })
      ) {
        openBelowCostPopup("", "Price cannot be less than cost.");
        return;
      }
      // Wholesale typed phir retail same item (owner Dec 16):
      // price same ho to qty merge (addBillLine), price alag ho
      // to warning + separate line, net exact (average nahi).
      const incomingPricePaisa =
        overridePaisa ?? priceFor(product, unit, qty).unitPricePaisa;
      // Net unit price dono taraf (owner Dec 16, 05 CABLE):
      // retail Rs 220 - Rs 20 Default Discount = Rs 200 net;
      // wholesale typed Rs 200 = Rs 200 net. Net same ho to
      // qty merge, duplicate line nahi — retail->wholesale aur
      // wholesale->retail dono. Net alag ho to warning +
      // separate line, total exact (average nahi).
      const netUnitFor = (
        pricePaisa: number,
        mode: RetailCounterRate,
        discountPercent: number,
      ) => {
        const afterManual = Math.round(
          (pricePaisa * (100 - Math.min(Math.max(discountPercent, 0), 100))) / 100,
        );
        if (mode === "wholesale" || product.not_for_discount) return afterManual;
        return netUnitPriceAfterManualAndDefaultDiscount({
          unitPricePaisa: pricePaisa,
          manualDiscountPercent: discountPercent,
          value: defaultDiscountValueFromPayload(product.default_discount),
          factorToBase: unit ? Number(unit.factor_to_base) : 1,
        });
      };
      const incomingDiscountPercent = product.not_for_discount
        ? 0
        : (product.markdown_percent ?? 0);
      const incomingNetPaisa = netUnitFor(
        incomingPricePaisa,
        effectiveRate,
        incomingDiscountPercent,
      );
      const linesWithNet = linesRef.current.map((l) => ({
        ...l,
        netUnitPricePaisa:
          l.productId === product.id
            ? netUnitFor(
                l.priceOverridePaisa ?? l.unitPricePaisa,
                l.rateMode ?? "retail",
                l.discountPercent ?? 0,
              )
            : undefined,
      }));
      const dupRate = counterSettingsRef.current.retail_separate_line_per_scan
        ? null
        : duplicateRateLine<BillLineIdentity>(linesWithNet, {
            key: "incoming",
            productId: product.id,
            unitId: unit?.id ?? null,
            qty,
            salespersonId: null,
            rateMode: effectiveRate,
            unitPricePaisa: incomingPricePaisa,
            netUnitPricePaisa: incomingNetPaisa,
          });
      if (dupRate) {
        setNotice(
          `"${product.name}" is already on this bill at ${formatPaisa(dupRate.netUnitPricePaisa ?? dupRate.unitPricePaisa ?? 0)} net. Added as a separate line at ${formatPaisa(incomingNetPaisa)} net so the total stays exact.`,
        );
      }
      billTouchedRef.current = true;
      selectTouchedLineRef.current = true;
      setLines((prev) => {
        const incoming = {
          key: nextKey(),
          productId: product.id,
          unitId: unit?.id ?? null,
          name: nestedDisplayName(product.name, unit?.unit_name),
          parentName:
            nestedDisplayName(product.name, unit?.unit_name) !== product.name
              ? product.name
              : null,
          unitName: unit?.unit_name ?? null,
          baseUnit: product.base_unit,
          unitPricePaisa:
            overridePaisa ?? priceFor(product, unit, qty).unitPricePaisa,
          qty,
          // (167, Phase 1) A marked-down product starts its line
          // at the markdown percent — the sale applies it through
          // the normal per-line discount. A merge keeps the
          // existing line's Dis% (addBillLine), so a cashier's
          // change to the discount is never overwritten by a
          // re-scan. (170, Candela C2) A Not For Discount product
          // never starts at the markdown percent.
          discountPercent: product.not_for_discount ? 0 : (product.markdown_percent ?? 0),
          priceOverridePaisa: overridePaisa,
          fromScale,
          // (188) A fresh line follows the bill-level salesperson
          // until the cashier picks one in the SP Code column.
          salespersonId: null,
          rateMode: effectiveRate,
          netUnitPricePaisa: incomingNetPaisa,
        };
        // (190, Candela completion T7 — Candela D13) "Separate
        // line per scan": every add is its own line, never a
        // merge — the custom-rate merge below is skipped too.
        // OFF (the default) keeps today's tally exactly.
        const separatePerScan =
          counterSettingsRef.current.retail_separate_line_per_scan;
        if (overridePaisa !== null && !separatePerScan) {
          // Custom rate: merge ONLY into a line already at this
          // exact rate (the tally rule, rate-scoped). A different
          // rate gets its own line — already-punched qty is never
          // silently repriced by a later custom-price add. (188)
          // The line must also carry no salesperson of its own —
          // the fresh add follows the bill-level SP, and merging
          // into an SP-carrying line would misattribute the qty.
          const customMatch = (l: CartLine) =>
            l.productId === product.id &&
            l.unitId === (unit?.id ?? null) &&
            (l.priceOverridePaisa === overridePaisa ||
              l.unitPricePaisa === overridePaisa ||
              netUnitFor(
                l.priceOverridePaisa ?? l.unitPricePaisa,
                l.rateMode ?? "retail",
                l.discountPercent ?? 0,
              ) === incomingNetPaisa) &&
            ((l.rateMode ?? "retail") === effectiveRate ||
              l.unitPricePaisa === overridePaisa ||
              netUnitFor(
                l.priceOverridePaisa ?? l.unitPricePaisa,
                l.rateMode ?? "retail",
                l.discountPercent ?? 0,
              ) === incomingNetPaisa) &&
            (l.salespersonId ?? null) === null;
          // Merge PER MODE pehle (owner Dec 16): wholesale add
          // wholesale line mein hi merge ho — bill par retail
          // line pehle ho to uski qty/DISC nahi barhega.
          let idx = prev.findIndex(
            (l) => customMatch(l) && (l.rateMode ?? "retail") === effectiveRate,
          );
          if (idx === -1) idx = prev.findIndex(customMatch);
          if (idx === -1) return [...prev, incoming];
          const existing = prev[idx];
          // Cross-mode same-net merge (220 qty3 disc60): merged
          // line incoming mode/price leti hai — wholesale typed
          // 200 par DISC 0, net exact wahi. Same-mode merge
          // purani line waisi ki waisi.
          const mergedLine =
            (existing.rateMode ?? "retail") !== effectiveRate
              ? {
                  ...existing,
                  qty: roundQty(existing.qty + qty),
                  rateMode: effectiveRate,
                  unitPricePaisa: overridePaisa,
                  priceOverridePaisa: overridePaisa,
                  discountPercent: incoming.discountPercent,
                  netUnitPricePaisa: incomingNetPaisa,
                  fromScale: existing.fromScale || fromScale,
                }
              : {
                  ...existing,
                  qty: roundQty(existing.qty + qty),
                  fromScale: existing.fromScale || fromScale,
                };
          return [...prev.slice(0, idx), ...prev.slice(idx + 1), mergedLine];
        }
        const prevWithNet = prev.map((l) => ({
          ...l,
          netUnitPricePaisa:
            l.productId === product.id
              ? netUnitFor(
                  l.priceOverridePaisa ?? l.unitPricePaisa,
                  l.rateMode ?? "retail",
                  l.discountPercent ?? 0,
                )
              : undefined,
        }));
        const merged = addBillLine(prevWithNet, incoming, { separatePerScan });
        // A merge grows the qty — reprice the merged line at its new
        // qty so a tier reached by merging applies immediately. A
        // set Price override survives the merge (repriceLine keeps
        // it); the merged line keeps its own Dis%.
        return merged.map((l) => {
          if (l.productId !== product.id || l.unitId !== (unit?.id ?? null)) return l;
          if ((l.rateMode ?? "retail") !== effectiveRate) return l;
          const repriced = repriceLine(l);
          return { ...repriced, fromScale: repriced.fromScale || fromScale };
        });
      });
    },
    [priceFor, repriceLine],
  );

  // (Owner Dec 9 2026 ~08:38) Yes/No answers for the parked
  // punch-time add. Yes records the approved required qty (the
  // completion warn confirm then stays silent for it) and
  // replays the exact add; No/Esc/× adds nothing. Either way
  // the cursor returns to the search bar, scanner-ready.
  const answerPendingNegativeAdd = useCallback(
    (yes: boolean) => {
      const pending = pendingNegativeAdd;
      setPendingNegativeAdd(null);
      if (pending && yes) {
        const prev =
          punchApprovedNegativeRef.current.get(pending.product.id) ?? 0;
        punchApprovedNegativeRef.current.set(
          pending.product.id,
          Math.max(prev, pending.required),
        );
        addLine(
          pending.product,
          pending.unit,
          pending.qty,
          pending.fromScale,
          pending.priceOverridePaisa,
          true,
        );
      }
      requestAnimationFrame(() => {
        (classicEntryRef.current ?? searchRef.current)?.focus();
      });
    },
    [pendingNegativeAdd, addLine],
  );
  useEscapeClose(pendingNegativeAdd !== null, () =>
    answerPendingNegativeAdd(false),
  );

  /** Barcode rule as a reusable add (the Classic entry uses it
   *  with its own quantity): an exact barcode match adds
   *  immediately — the product's own barcode adds base units; a
   *  unit's barcode adds that unit; (171, Candela C3) an alternate
   *  barcode adds base units; a typed SKU (the Item ID)
   *  adds one base unit. Returns true when a line was added;
   *  false means the text is a name search instead. */
  // (speed-2000, owner Dec 6) Scan lookup index: the old addByCode
  // walked the whole catalog per scan (product barcode → unit
  // barcode → alternate barcode per product, then a second SKU
  // walk). At 2000 products that is up to ~4000 comparisons per
  // scan. These Maps are built once per catalog load in the SAME
  // product order with first-wins semantics, so a code resolves
  // to exactly the product/unit the walks found — same precedence
  // (barcode beats SKU globally; within a product: own barcode,
  // then pack-unit barcodes, then alternate barcodes; an earlier
  // product's alternate barcode still beats a later product's
  // own barcode, exactly as the interleaved walk did).
  // (speed-46810) The index is built from the accumulated cache,
  // not the current slice, so a code scanned after the slice
  // changed still resolves; a code never fetched resolves via
  // addByCodeRemote below.
  const codeIndex = useMemo(() => {
    const byBarcode = new Map<
      string,
      { product: ProductRow; unit: ProductRow["units"][number] | null }
    >();
    const bySku = new Map<string, ProductRow>();
    for (const product of cachedProducts) {
      if (product.barcode && !byBarcode.has(product.barcode)) {
        byBarcode.set(product.barcode, { product, unit: null });
      }
      for (const u of product.units) {
        if (u.barcode && !byBarcode.has(u.barcode)) {
          byBarcode.set(u.barcode, { product, unit: u });
        }
      }
      for (const b of product.altBarcodes ?? []) {
        if (!byBarcode.has(b)) byBarcode.set(b, { product, unit: null });
      }
      if (!bySku.has(product.sku)) bySku.set(product.sku, product);
    }
    return { byBarcode, bySku };
  }, [cachedProducts]);

  const addByCode = useCallback(
    (
      codeRaw: string,
      qty: number,
      priceOverridePaisa: number | null = null,
    ): boolean => {
      const code = codeRaw.trim();
      if (!code) return false;
      // Weight-embedded scale barcode (Wave 3 g2a): when enabled and
      // the code matches the tenant's prefix + the documented layout,
      // the item part selects the product and the weight part becomes
      // the (fractional) quantity at the product's own rate.
      const scaleParsed = parseScaleBarcode(code, scaleBarcode);
      if (scaleParsed) {
        const product = findScaleBarcodeProduct(cachedProducts, scaleParsed);
        if (!product) {
          setErrorMsg(
            `Scale barcode item code ${scaleParsed.itemCode} does not match any product's barcode or SKU.`,
          );
          return false;
        }
        addLine(product, null, scaleParsed.weightKg, true);
        setNotice(
          `Scale barcode: ${product.name} — ${formatBillQty(scaleParsed.weightKg)} kg added.`,
        );
        return true;
      }
      // (speed-2000) Indexed lookup — same precedence as the old
      // catalog walks (see codeIndex): any barcode (own, pack-unit
      // or alternate) beats a typed SKU, so a code that is both an
      // alternate barcode and an SKU still scans as a barcode.
      // (Owner Jan 2, 2027) The shared scan candidates run in
      // order: the full code first, then the digits-only fallback
      // for a letter-prefixed box barcode (FN368463427505 ->
      // 368463427505) — per candidate the barcode-beats-SKU order
      // is unchanged, so a full-code hit always wins.
      for (const candidate of codeLookupCandidates(code)) {
        const hit = codeIndex.byBarcode.get(candidate);
        if (hit) {
          addLine(hit.product, hit.unit, qty, false, priceOverridePaisa);
          return true;
        }
        // Item ID typed (the SKU) — the Classic entry's Item ID field.
        const bySku = codeIndex.bySku.get(candidate);
        if (bySku) {
          addLine(bySku, null, qty, false, priceOverridePaisa);
          return true;
        }
      }
      return false;
    },
    [cachedProducts, codeIndex, scaleBarcode, addLine],
  );

  // (speed-46810, owner Dec 8) A code the cache has never seen —
  // a product the cashier never searched — resolves server-side:
  // one exact-code lookup, same precedence as the local index
  // (barcode beats SKU; within a product: own barcode, pack-unit
  // barcodes, alternate barcodes). A scale barcode looks its item
  // code up the same way. Returns true when a line was added.
  const addByCodeRemote = useCallback(
    (
      codeRaw: string,
      qty: number,
      priceOverridePaisa: number | null = null,
    ): Promise<boolean> => {
      const code = codeRaw.trim();
      if (!code) return Promise.resolve(false);
      // (speed Dec 18) Pending-code guard: a double Enter while
      // this lookup is in flight joins the first add — the item
      // can never land twice from one press pair. The slice fetch
      // itself is shared with the search effect, so Enter on a
      // code already being searched does not double-fetch either.
      const pendingKey = `${branchId}|${counterNo}|${code}`;
      const pending = addByCodeInFlightRef.current.get(pendingKey);
      if (pending) return pending;
      const promise = (async (): Promise<boolean> => {
        const scaleParsed = parseScaleBarcode(code, scaleBarcode);
        if (scaleParsed) {
          const slice = fetchCounterSlice("barcode", scaleParsed.itemCode);
          try {
            const { list } = await slice.promise;
            if (list.length === 0) return false;
            const product = list[0];
            addLine(product, null, scaleParsed.weightKg, true);
            setNotice(
              `Scale barcode: ${product.name} — ${formatBillQty(scaleParsed.weightKg)} kg added.`,
            );
            return true;
          } catch {
            return false;
          } finally {
            slice.release(false);
          }
        }
        // (Owner Jan 2, 2027) The shared scan candidates, in
        // order: full code first, digits-only fallback for a
        // letter-prefixed box barcode. Each candidate is verified
        // against the product's own fields exactly as the single
        // code was before.
        for (const candidate of codeLookupCandidates(code)) {
          const slice = fetchCounterSlice("barcode", candidate);
          try {
            const { list } = await slice.promise;
            if (list.length === 0) continue;
            const product = list[0];
            if (product.barcode === candidate) {
              addLine(product, null, qty, false, priceOverridePaisa);
              return true;
            }
            const unit =
              product.units.find((u) => u.barcode === candidate) ?? null;
            if (unit) {
              addLine(product, unit, qty, false, priceOverridePaisa);
              return true;
            }
            if ((product.altBarcodes ?? []).includes(candidate)) {
              addLine(product, null, qty, false, priceOverridePaisa);
              return true;
            }
            if (product.sku === candidate) {
              addLine(product, null, qty, false, priceOverridePaisa);
              return true;
            }
          } catch {
            return false;
          } finally {
            slice.release(false);
          }
        }
        return false;
      })();
      addByCodeInFlightRef.current.set(pendingKey, promise);
      void promise.finally(() => {
        if (addByCodeInFlightRef.current.get(pendingKey) === promise) {
          addByCodeInFlightRef.current.delete(pendingKey);
        }
      });
      return promise;
    },
    [branchId, counterNo, scaleBarcode, fetchCounterSlice, addLine],
  );

  // (speed-46810) Shared server search for the popups (Product
  // List F3, manual return): the same slice the search effect
  // fetches, returned to the caller instead of replacing the
  // grid. Results accumulate into the cache, so a picked product
  // is resolvable everywhere afterwards.
  const searchCounterProducts = useCallback(
    async (
      qRaw: string,
      opts?: { rates?: boolean },
    ): Promise<ProductRow[]> => {
      const q = qRaw.trim();
      const digitsOnly = /^\d+$/.test(q);
      // (speed Dec 18) Name search starts at 2 characters; a
      // digits code is exact at any length.
      if (!q || (!digitsOnly && q.length < 2)) return [];
      const releases: Array<(abortIfLast: boolean) => void> = [];
      const fetchSlice = async (param: "barcode" | "q") => {
        const slice = fetchCounterSlice(param, q, opts);
        releases.push(slice.release);
        try {
          return await slice.promise;
        } finally {
          slice.release(false);
        }
      };
      try {
        // (Dec 14) Digits-only = exact code first (indexed
        // equality incl. nested/alternate barcodes); a miss
        // falls through to the substring search from 2 chars.
        let result = digitsOnly ? await fetchSlice("barcode") : null;
        if ((!result || result.list.length === 0) && q.length >= 2) {
          result = await fetchSlice("q");
        }
        return result?.list ?? [];
      } catch {
        return [];
      }
    },
    [fetchCounterSlice],
  );
  // (speed Dec 18) Manual-return remote search ONLY: q/barcode
  // slices carry last_sale_rates only with ?rates=1 (the browse
  // load always carries them), and the return modal's default
  // rate is the last sale rate — so its search asks for rates.
  // Product List / counter search stay plain. Stable identity:
  // the modal's search effect depends on the fetcher.
  const searchCounterProductsWithRates = useCallback(
    (q: string) => searchCounterProducts(q, { rates: true }),
    [searchCounterProducts],
  );

  // The Classic entry's submit: the cached lookup only (sync
  // boolean — the contract the Classic entry pin requires: the
  // typed code reaches addByCode unchanged). A miss is NOT an
  // error yet — the caller tries the remote fallback below.
  const onEntrySubmit = useCallback(
    (
      code: string,
      qty: number,
      priceOverridePaisa?: number | null,
    ): boolean => {
      return addByCode(code, qty, priceOverridePaisa ?? null);
    },
    [addByCode],
  );

  // (speed-46810) Remote fallback for a code the counter has
  // never fetched: the `?barcode=` lookup, same add as the sync
  // path once the product lands.
  const onEntrySubmitRemote = useCallback(
    (
      code: string,
      qty: number,
      priceOverridePaisa?: number | null,
    ): Promise<boolean> => {
      return addByCodeRemote(code, qty, priceOverridePaisa ?? null);
    },
    [addByCodeRemote],
  );

  // (Dec 8 ~19:45, owner Wholesale F7 flow) Lookup-only remote
  // resolve: same exact-code precedence as addByCodeRemote
  // (barcode beats SKU; pack-unit and alternate barcodes; a
  // scale barcode returns its parsed weight as qty) but it
  // NEVER adds — Wholesale Enter only selects the item into
  // the Qty -> Price sequence (Classic entry + Cards strip).
  const lookupByCodeRemote = useCallback(
    async (
      codeRaw: string,
    ): Promise<{
      product: ProductRow;
      unit: ProductRow["units"][number] | null;
      qty?: number;
    } | null> => {
      const code = codeRaw.trim();
      if (!code) return null;
      const scaleParsed = parseScaleBarcode(code, scaleBarcode);
      if (scaleParsed) {
        const slice = fetchCounterSlice("barcode", scaleParsed.itemCode);
        try {
          const { list } = await slice.promise;
          if (list.length === 0) return null;
          return {
            product: list[0],
            unit: null,
            qty: scaleParsed.weightKg,
          };
        } catch {
          return null;
        } finally {
          slice.release(false);
        }
      }
      // (Owner Jan 2, 2027) The shared scan candidates, in order
      // — same rule as addByCodeRemote, lookup-only.
      for (const candidate of codeLookupCandidates(code)) {
        const slice = fetchCounterSlice("barcode", candidate);
        try {
          const { list } = await slice.promise;
          if (list.length === 0) continue;
          const product = list[0];
          if (product.barcode === candidate) return { product, unit: null };
          const unit =
            product.units.find((u) => u.barcode === candidate) ?? null;
          if (unit) return { product, unit };
          if ((product.altBarcodes ?? []).includes(candidate)) {
            return { product, unit: null };
          }
          if (product.sku === candidate) return { product, unit: null };
        } catch {
          return null;
        } finally {
          slice.release(false);
        }
      }
      return null;
    },
    [scaleBarcode, fetchCounterSlice],
  );

  const onSearchEnter = () => {
    const code = search.trim();
    if (!code) return;
    if (addByCode(code, 1)) {
      setSearch("");
      return;
    }
    // No exact barcode in the cache — resolve it server-side; a
    // name search stays in place when that finds nothing either.
    // (Owner Jan 1 2027) A CODE that exists nowhere is no longer
    // silent: the not-found popup names it. Names never popup —
    // the dropdown already answers a name search.
    void addByCodeRemote(code, 1).then((added) => {
      if (added) setSearch("");
      else if (isExactCodeLookup(code)) setProductNotFoundCode(code);
    });
  };

  const visibleProducts = useMemo(() => {
    // (155) Department filter first, then the text search — a chip
    // never hides the search box's job, it narrows the shelf.
    const inDept =
      deptFilter === "all"
        ? products
        : deptFilter === "general"
          ? products.filter((p) => !p.department_id)
          : products.filter((p) => p.department_id === deptFilter);
    const q = search.trim();
    if (!q) return inDept;
    // Owner Dec 23: digits are barcode/code exact-or-prefix only;
    // text keeps name substring search (nested child names too).
    return filterRetailProductSearch(inDept, q);
  }, [products, search, deptFilter]);

  const inCartQty = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of lines) {
      map.set(l.productId, (map.get(l.productId) ?? 0) + l.qty);
    }
    return map;
  }, [lines]);

  /** Hero price: the cheapest way in across the base unit and the
   *  pack units (the card's "from" price), with the winning unit as
   *  the suffix. Shared by the card grid and the list rows so the
   *  two views always show the same figure. */
  const heroFor = useCallback((product: ProductRow) => {
    // (owner Dec 6) The card shows what the customer actually
    // pays — a Default-Discount item's hero price is net of its
    // standing discount, with the saving shown on the card.
    // (owner Dec 15) Wholesale typed price is already reduced —
    // the card hero never nets the Default Discount off it.
    const dd =
      effectiveRate === "wholesale"
        ? undefined
        : defaultDiscountValueFromPayload(product.default_discount);
    const hero = cheapestPriceCandidate([
      {
        label: retailUnitLabel(product.base_unit),
        // (Dec 2, one-price wholesale) The product has ONE price —
        // the card shows it in both rate modes; a Wholesale price
        // is typed by the cashier at the counter, never auto-loaded.
        pricePaisa: netUnitPriceAfterDefaultDiscount(
          product.retail_price_paisa,
          dd,
        ),
        grossPaisa: product.retail_price_paisa,
      },
      ...product.units.map((u) => {
        const gross = resolveUnitPricePaisa(product, u, effectiveRate);
        return {
          label: u.unit_name,
          pricePaisa: netUnitPriceAfterDefaultDiscount(
            gross,
            dd,
            Number(u.factor_to_base),
          ),
          grossPaisa: gross,
        };
      }),
    ]);
    return {
      pricePaisa: hero?.pricePaisa ?? 0,
      priceSuffix: hero ? `/ ${hero.label}` : null,
      fromLabel: product.units.length > 0,
      // The winning candidate's saving (0 = no default discount).
      discountPaisa: hero
        ? (hero.grossPaisa ?? hero.pricePaisa) - hero.pricePaisa
        : 0,
    };
  }, [effectiveRate]);

  // (speed-2000, owner Dec 6) Hero prices for the whole catalog,
  // computed once per catalog/rate change. The Cards grid used to
  // call heroFor per tile on EVERY render (every keystroke), which
  // at 2000 products is 2000 cheapest-price computations per
  // frame. Same figures — just computed once.
  const heroByProduct = useMemo(() => {
    const m = new Map<string, ReturnType<typeof heroFor>>();
    for (const p of products) m.set(p.id, heroFor(p));
    return m;
  }, [products, heroFor]);

  // (Dec 8 ~19:45, owner Wholesale F7 flow) Cards pending
  // strip handlers. The price gate mirrors Classic exactly: a
  // floating-price product or Allow-price-change + the price
  // right makes Price editable (typed price required, never
  // writes back); a locked price skips the Price step — Qty
  // Enter adds at the product's one price, so the cashier is
  // never trapped in a read-only field.
  const cardsWholesalePriceEditable =
    cardsWholesalePick !== null &&
    (cardsWholesalePick.product.floating_price === true ||
      (cardsWholesalePick.product.allow_price_change !== false && canEditPrice));
  const startCardsWholesalePick = (
    product: ProductRow,
    unit: ProductRow["units"][number] | null,
    qty?: number,
  ) => {
    setCardsWholesalePick({ product, unit });
    setCardsWholesaleQtyText(qty !== undefined && qty > 0 ? String(qty) : "1");
    setCardsWholesalePriceText("");
    setCardsWholesaleError(null);
    setSearch("");
    requestAnimationFrame(() => {
      cardsWholesaleQtyRef.current?.focus();
      cardsWholesaleQtyRef.current?.select();
    });
  };
  const cancelCardsWholesalePick = () => {
    setCardsWholesalePick(null);
    setCardsWholesaleQtyText("1");
    setCardsWholesalePriceText("");
    setCardsWholesaleError(null);
    searchRef.current?.focus();
  };
  const commitCardsWholesalePick = () => {
    if (!cardsWholesalePick) return;
    const qtyNum = Number(cardsWholesaleQtyText);
    const qty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1;
    let pricePaisa: number | null = null;
    if (
      cardsWholesalePriceEditable &&
      cardsWholesalePick.product.floating_price !== true
    ) {
      const parsed = rupeesToPaisa(cardsWholesalePriceText.trim());
      if (parsed === null || parsed <= 0) {
        setCardsWholesaleError("Type the wholesale price, then press Enter.");
        cardsWholesalePriceRef.current?.focus();
        return;
      }
      pricePaisa = parsed;
    } else if (cardsWholesalePriceText.trim() !== "") {
      const parsed = rupeesToPaisa(cardsWholesalePriceText.trim());
      if (parsed !== null && parsed > 0) pricePaisa = parsed;
    }
    addLine(cardsWholesalePick.product, cardsWholesalePick.unit, qty, false, pricePaisa);
    setCardsWholesalePick(null);
    setCardsWholesaleQtyText("1");
    setCardsWholesalePriceText("");
    setCardsWholesaleError(null);
    setSearch("");
    searchRef.current?.focus();
  };
  // Cards search Enter: Retail adds at once (onSearchEnter,
  // unchanged); Wholesale only SELECTS — exact cached code
  // first, then the first shelf match for a name search, then
  // the server lookup for a code never fetched.
  const onCardsSearchEnter = () => {
    if (rateMode !== "wholesale") {
      onSearchEnter();
      return;
    }
    const code = search.trim();
    if (!code) return;
    // (Owner Jan 2, 2027) The shared scan candidates, in order —
    // full code first, digits fallback for a letter-prefixed box
    // barcode; per candidate barcode beats SKU, as in addByCode.
    for (const candidate of codeLookupCandidates(code)) {
      const hit = codeIndex.byBarcode.get(candidate);
      if (hit) {
        startCardsWholesalePick(hit.product, hit.unit);
        return;
      }
      const bySku = codeIndex.bySku.get(candidate);
      if (bySku) {
        startCardsWholesalePick(bySku, null);
        return;
      }
    }
    const first = visibleProducts[0];
    if (first && code.length >= 2) {
      startCardsWholesalePick(first, null);
      return;
    }
    void lookupByCodeRemote(code).then((remote) => {
      if (remote) {
        startCardsWholesalePick(remote.product, remote.unit, remote.qty);
      }
    });
  };

  /** The product-pick flow (owner order, Nov 2026): a card click
   *  or a list-row Add NEVER opens a popup — it adds 1 base unit
   *  straight to the Current Bill, exactly like the barcode rule
   *  (the product's own barcode adds 1 base unit). A product
   *  already in the bill merges via addLine (qty grows, line moves
   *  to the bottom); quantity/unit are then adjusted from the bill
   *  rail's steppers. Trade-off: a pack unit (e.g. Oil Carton ×12)
   *  can now only be added by scanning ITS barcode — the dialog
   *  was the only click path to pick a pack unit, and the bill
   *  rail has no unit switcher. */
  const pickProduct = (product: ProductRow) => {
    // (Dec 8 ~19:45, owner Wholesale F7 flow) A Wholesale tile
    // pick joins the same sequence as a search pick: SELECT
    // only, cursor to Qty, then Price, then Enter adds.
    // Retail adds at once, unchanged.
    if (rateMode === "wholesale") {
      startCardsWholesalePick(product, null);
      return;
    }
    addLine(product, null, 1);
    // (Dec 3, Cards shortcut parity) A pick clears the search
    // box — the Classic entry field clears on every add, and
    // the shortcut map's empty-field rules (G / + / / / − fire
    // from an EMPTY search box, the resting state) depend on
    // it. Without this the typed text stayed after a card
    // click, so those keys typed into the search instead of
    // firing. The grid un-filters too — the next-item state.
    setSearch("");
  };

  // Loyalty balance for the attached customer (Wave 2 b6): fetched
  // when the customer changes; redemption is validated server-side.
  useEffect(() => {
    setRedeemPoints("");
    setLoyaltyBalance(null);
    if (!selectedCustomer || !loyaltySettings.enabled) return;
    let live = true;
    fetch(`/api/retail/loyalty/${selectedCustomer.id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live && d) setLoyaltyBalance(d.balance_points ?? 0);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [selectedCustomer, loyaltySettings.enabled]);

  // Per-line money (145, Xona checkout): each line's gross is its
  // (override ?? resolved) price × qty and its discount its Dis%
  // of that gross — the SAME pure function the server uses in the
  // sale transaction (lib/retail-checkout.ts), so the preview and
  // the stored bill agree to the paisa. The bill subtotal is the
  // SUM OF GROSSES (the 037 identity total = subtotal − discount);
  // the bill discount, the per-line discounts, the scheme and the
  // loyalty redemption all join into the one discount the server
  // stores on the sale.
  const lineMoney = useMemo(
    () =>
      lines.map((l) =>
        computeCheckoutLinePaisa({
          unitPricePaisa: l.unitPricePaisa,
          qty: l.qty,
          // (170, Candela C2) A Not For Discount line never carries
          // a Dis% in the preview either — the server forces the
          // same 0, so the two agree even for a line resumed from
          // a held bill saved before the flag was set.
          discountPercent:
            productById.get(l.productId)?.not_for_discount === true
              ? 0
              : l.discountPercent,
        }),
      ),
    [lines, productById],
  );
  // (Dec 3, owner order) Negative-qty lines are RETURN lines on
  // the same bill: the sale maths below (subtotal, discounts,
  // schemes, tax) run over the POSITIVE lines only — exactly
  // what the server stores — and the return lines' value joins
  // the mixed-bill settlement further down (returnTotalEstimate),
  // so the rail nets the bill the same way the server does.
  // lineMoney stays index-aligned with lines throughout.
  // (owner Dec 6 ~17:18) A return line of a Default-Discount
  // item refunds what the customer actually PAID — net of the
  // discount ("yaha pr return krny sy by default wala discount
  // sy return ku ni ho raha?"). The per-line saving below is
  // the per-unit Default-Discount saving × the returned qty
  // (lib/retail-schemes.ts, the same maths the no-bill return
  // popup's starting rate and the return store's default rate
  // run), so the grid DISC, the line TOTAL, the rail's Returns
  // figure and the stored refund all read net. A Not For
  // Discount product carries none — schemes never see it.
  const negLineSavingsPaisa = lines.map((l) =>
    l.qty < 0 &&
    // (owner Dec 15) A wholesale bill never carried the Default
    // Discount, so its return line refunds the full typed rate.
    (l.rateMode ?? effectiveRate) !== "wholesale" &&
    productById.get(l.productId)?.not_for_discount !== true
      ? billReturnLineSavingPaisa({
          unitPricePaisa: l.priceOverridePaisa ?? l.unitPricePaisa,
          qty: l.qty,
          value: defaultDiscountValueFromPayload(
            productById.get(l.productId)?.default_discount,
          ),
          factorToBase: (() => {
            const u = productById
              .get(l.productId)
              ?.units.find((x) => x.id === l.unitId);
            return u ? Number(u.factor_to_base) : 1;
          })(),
        })
      : 0,
  );
  const hasBillReturns = lines.some((l) => l.qty < 0);
  const negReturnValuePaisa = lines.reduce(
    (a, l, i) =>
      a +
      (l.qty < 0
        ? -(lineMoney[i]?.totalPaisa ?? 0) - negLineSavingsPaisa[i]
        : 0),
    0,
  );
  const subtotal = lineMoney.reduce(
    (a, m, i) => a + (lines[i].qty > 0 ? m.grossPaisa : 0),
    0,
  );
  const lineDiscountPaisa = lineMoney.reduce(
    (a, m, i) => a + (lines[i].qty > 0 ? m.discountPaisa : 0),
    0,
  );
  // (Dec 2, Candela/Safeshop counter audit) MultiSum Qty/Price for
  // the Cards totals — the last line's product (the item just
  // punched, Classic's selected-line fallback), combined across
  // ALL its bill lines. Classic shows the same figures under On
  // Hand; Cards carries them as two totals rows. Pure display
  // maths (lib/retail-bill.ts); shown only at 2+ lines.
  const multiSumProduct =
    lines.length > 0
      ? (productById.get(lines[lines.length - 1].productId) ?? null)
      : null;
  // (Dec 6 audit) The multiSum figure itself is computed below,
  // after lineSchemeDiscountsPaisa, so MultiSum Price sums the
  // fully-net line totals (manual Dis% + scheme off) — the same
  // TOTAL the grid shows. It previously summed pre-scheme
  // totals, overstating the price whenever a scheme applied.
  // (Dec 2, Candela rail) Pieces / Carton for the Cards fields
  // block — the same derivation Classic's rail uses for its
  // selected product (largest pack factor + that unit's name).
  const cardsPiecesPerCarton = multiSumProduct
    ? Math.max(1, ...multiSumProduct.units.map((u) => u.factor_to_base))
    : 1;
  const cardsCartonUnit = multiSumProduct
    ? (multiSumProduct.units.find(
        (u) => u.factor_to_base === cardsPiecesPerCarton,
      ) ?? null)
    : null;
  // (Dec 2 ~22:29, owner) F6 cost figure for the Cards rail —
  // the last line's unit cost (the Cards rail's focus item, same
  // as On Hand above), shown below the Total Amount band
  // instead of under every card's item name. Null for a cashier
  // (cost_paisa is null in their catalog).
  // F6/F8 focus = SELECTED line (owner Dec 16 stale price: figure
  // pehle last/bill-wide tha, select badalne par same rehta tha).
  const cardsLastLine =
    lines.find((l) => l.key === selectedLineKey) ??
    (lines.length > 0 ? lines[lines.length - 1] : null);
  const cardsFocusProduct = cardsLastLine
    ? (productById.get(cardsLastLine.productId) ?? null)
    : null;
  const cardsSelectedUnitCostPaisa =
    cardsFocusProduct?.cost_paisa != null && cardsLastLine
      ? Math.round(
          cardsFocusProduct.cost_paisa *
            (cardsFocusProduct.units.find((u) => u.id === cardsLastLine.unitId)
              ?.factor_to_base ?? 1),
        )
      : null;
  // Scheme preview (061): same pure evaluation the server runs.
  // Schemes see each line's NET total (after its own Dis%), exactly
  // as the server evaluates them.
  // (Audit fix, Dec 6, 2026) The scheme evaluation runs BEFORE
  // the bill discount now: a Receipt % applies on the NET after
  // line-level discounts (manual Dis% + scheme / Default
  // Discount), so the scheme saving must be known first — the
  // server resolves in the same order.
  // (Dec 9, discount engine) A 30-second clock so Happy Hours
  // switches on/off at the right minute mid-shift — the preview,
  // the indicator and the server all read the same Karachi window.
  const [schemeClock, setSchemeClock] = useState(() => Date.now());
  // (speed Dec 18) The 30 s clock only ticks when a Happy Hours
  // scheme exists — otherwise it re-rendered the whole till
  // twice a minute for a value nothing time-based reads.
  const hasHappyHoursScheme = schemes.some((s) => s.type === "happy_hours");
  useEffect(() => {
    if (!hasHappyHoursScheme) return;
    setSchemeClock(Date.now());
    const t = setInterval(() => setSchemeClock(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [hasHappyHoursScheme]);
  const happyHoursLive = activeHappyHours(
    schemes,
    new Date(schemeClock),
    branchId || null,
  );
  const schemeEval = useMemo(
    () =>
      schemes.length === 0
        ? null
        : evaluateSchemes(
            // (170, Candela C2) Schemes never see a Not For
            // Discount line — the server evaluates the same
            // filtered bill.
            lines
              .map((l, i) => ({
                productId: l.productId,
                unitId: l.unitId,
                category: productById.get(l.productId)?.category ?? null,
                qty: l.qty,
                factorToBase: (() => {
                  const u = productById
                    .get(l.productId)
                    ?.units.find((x) => x.id === l.unitId);
                  return u ? Number(u.factor_to_base) : 1;
                })(),
                unitPricePaisa: l.unitPricePaisa,
                lineTotalPaisa: lineMoney[i]?.totalPaisa ?? computeLineTotalPaisa(l.unitPricePaisa, l.qty),
                rateType: l.rateMode ?? effectiveRate,
                // (Dec 3) A return line (negative qty) is not a
                // sale line — schemes never see it, exactly as
                // the server evaluates the positive lines only.
                // The aligner below skips it the same way.
                notForDiscount:
                  productById.get(l.productId)?.not_for_discount === true ||
                  l.qty < 0,
              }))
              .filter((l) => !l.notForDiscount)
              .map(({ notForDiscount: _nfd, ...l }) => l),
            schemes,
            new Date(schemeClock),
            // (Dec 9) Branch-scoped schemes preview only on their
            // branch — the server re-checks on the sale branch.
            { branchId: branchId || null, rateType: effectiveRate },
          ),
    [lines, schemes, productById, lineMoney, schemeClock, branchId, effectiveRate],
  );
  const schemeDiscountPaisa = Math.min(
    schemeEval?.totalDiscountPaisa ?? 0,
    Math.max(subtotal - lineDiscountPaisa, 0),
  );
  // (Dec 2, owner: "discount is item pr itna mila") Per-line scheme
  // discounts aligned to the bill lines for the item chips — the
  // evaluation ran over the discountable lines only, so the pure
  // aligner maps it back and clamps to what actually applied.
  const alignedSchemeDiscountsPaisa = alignLineSchemeDiscounts(
    lines.map((l) => ({
      // (Dec 3) Return lines were filtered out of the evaluation
      // above — skip them here too so the indexes stay aligned.
      notForDiscount:
        productById.get(l.productId)?.not_for_discount === true || l.qty < 0,
    })),
    schemeEval,
    schemeDiscountPaisa,
  );
  // (owner Dec 6 ~17:18) The aligned figures cover the SALE
  // lines; a return line's scheme slice is its Default-Discount
  // saving (negLineSavingsPaisa above) — overlaid here so the
  // grid DISC column, the Discount chip, Items Disc and the
  // slip DISC. column show it exactly as a sale line's saving
  // shows. The bill-level schemeDiscountPaisa is untouched (the
  // sale maths run over positive lines only; the return value
  // joins via negReturnValuePaisa, already net of the saving).
  const lineSchemeDiscountsPaisa = alignedSchemeDiscountsPaisa.map(
    (v, i) => (lines[i].qty < 0 ? negLineSavingsPaisa[i] : v),
  );
  // Bill discount (088, Phase 2): rupees or percent — (170,
  // Candela C2) a Not For Discount line is never in the base, so
  // the bill discount never touches it. The server receives the
  // one computed discountPaisa and recomputes the same way — the
  // preview and the stored bill agree.
  // (Dec 3, % Age gate) The parsed value rides the sale body too
  // (billDiscountPercent) so the store can recompute — and, with
  // the tick off, zero — a percent discount server-side.
  // (Audit fix, Dec 6, 2026 — owner: "to ap b net pr lgao phr")
  // A Receipt % applies on the NET after line-level discounts
  // (manual Dis% + scheme / Default Discount), Candela-matching —
  // the percent base is the discountable lines' totals minus the
  // scheme saving. The flat rupees discount and its gross clamp
  // are untouched.
  const billDiscountValue = parseBillDiscountInput(
    discountMode,
    discountInput,
    rupeesToPaisa,
  );
  const discountPaisa = computeBillDiscountPaisa({
    subtotalPaisa: discountableGrossPaisa(
      lines.map((l, i) => ({
        grossPaisa: lineMoney[i]?.grossPaisa ?? 0,
        notForDiscount: productById.get(l.productId)?.not_for_discount === true,
      })),
    ),
    percentBasePaisa: receiptPercentBasePaisa({
      discountableNetPaisa: lines.reduce(
        (a, l, i) =>
          a +
          (productById.get(l.productId)?.not_for_discount === true ||
          l.qty < 0
            ? 0
            : (lineMoney[i]?.totalPaisa ?? 0)),
        0,
      ),
      schemeDiscountPaisa,
    }),
    mode: discountMode,
    value: billDiscountValue,
    percentAllowed: customerDiscountAllowed,
  });
  const totalDiscountPaisa = discountPaisa + lineDiscountPaisa;
  // (Dec 6 audit) Cards MultiSum on fully-net line totals (see
  // the note at multiSumProduct above) — display only.
  const multiSum = multiSumProduct
    ? multiSumForProduct(
        lines,
        // (owner Dec 6 ~17:18) Sign-aware: a return line's
        // saving ADDS back to its negative total (the refund
        // shrinks by the discount) — the grid TOTAL's own rule.
        lineMoney.map((m, i) =>
          lines[i].qty < 0
            ? m.totalPaisa + (lineSchemeDiscountsPaisa[i] ?? 0)
            : m.totalPaisa - (lineSchemeDiscountsPaisa[i] ?? 0),
        ),
        multiSumProduct.id,
        (unitId) => {
          const unit =
            multiSumProduct.units.find((u) => u.id === unitId) ?? null;
          return unit ? Number(unit.factor_to_base) : 1;
        },
      )
    : null;
  // (Dec 6, owner report) Cards Items Disc = the focus (last)
  // line's total discount — manual Dis% + scheme/Default
  // Discount combined, the same figure as the grid DISC column
  // for that line (Classic parity: selectedLineDiscPaisa). It
  // previously read the bill-wide manual-only total, so a
  // Default-Discount line showed Rs 0 here.
  const cardsFocusLineDiscPaisa = cardsLastLine
    ? // (owner Dec 6 ~17:18) A return line's manual Dis% rides
      // lineMoney as a negative discount — its magnitude plus
      // the Default-Discount saving is the line's DISC figure,
      // the grid column's own rule.
      Math.abs(lineMoney[lines.length - 1]?.discountPaisa ?? 0) +
      (lineSchemeDiscountsPaisa[lines.length - 1] ?? 0)
    : 0;
  const schemeFreeValuePaisa = (schemeEval?.freeLines ?? []).reduce(
    (a, f) => a + f.valuePaisa,
    0,
  );
  // Customer discount % preview (185, Candela completion T2): the
  // attached customer's type/override percent on the remaining
  // discountable net — the SAME pure computation the sale
  // transaction runs (lib/retail-customer-types.ts), so the rail
  // figure and the stored bill agree to the paisa. Walk-in → 0.
  // (Dec 2, Candela rail) The RAW resolved percent (what the
  // customer record carries — the "% Age Allowed" tick's enable
  // gate) and the EFFECTIVE percent this bill actually gets
  // (unticked = 0). The sale store applies the same gate to the
  // same resolved percent (effectiveCustomerDiscountPercent), so
  // preview and stored bill agree.
  const customerDiscountPercentRaw = selectedCustomer
    ? resolveCustomerDiscountPercent({
        discountPercentOverride: selectedCustomer.discount_percent ?? null,
        typeDiscountPercent: selectedCustomer.type_discount_percent ?? null,
      })
    : 0;
  const customerDiscountPercent = effectiveCustomerDiscountPercent({
    percent: customerDiscountPercentRaw,
    allowed: customerDiscountAllowed,
  });
  const customerDiscountPaisa =
    customerDiscountPercent > 0
      ? computeCustomerDiscountPaisa({
          discountableNetPaisa: lines.reduce(
            (a, l, i) =>
              a +
              (productById.get(l.productId)?.not_for_discount === true ||
              l.qty < 0
                ? 0
                : (lineMoney[i]?.totalPaisa ?? 0)),
            0,
          ),
          billDiscountPaisa: discountPaisa,
          schemeDiscountPaisa,
          percent: customerDiscountPercent,
        })
      : 0;
  // Gift coupon preview (190, Candela completion T7 — Candela
  // J24): the applied code re-evaluated on every render with
  // the SAME pure computation the sale transaction runs
  // (lib/retail-coupons.ts) — after the bill discount, schemes
  // and the customer %, before loyalty. When the bill no longer
  // qualifies (below the minimum, window closed) the preview
  // shows 0 and the reason rides couponPreviewError; the code
  // stays applied and the server's refusal at checkout is the
  // last word (never a silent no-discount).
  const appliedCoupon = appliedCouponCode
    ? (coupons.find(
        (c) => c.code.toLowerCase() === appliedCouponCode.toLowerCase(),
      ) ?? null)
    : null;
  const couponPreview = appliedCoupon
    ? computeCouponDiscountPaisa({
        coupon: appliedCoupon,
        discountableNetPaisa: lines.reduce(
          (a, l, i) =>
            a +
            (productById.get(l.productId)?.not_for_discount === true ||
            l.qty < 0
              ? 0
              : (lineMoney[i]?.totalPaisa ?? 0)),
          0,
        ),
        alreadyDiscountedPaisa:
          discountPaisa + schemeDiscountPaisa + customerDiscountPaisa,
        now: new Date(),
      })
    : null;
  const couponDiscountPaisa =
    couponPreview && "discountPaisa" in couponPreview
      ? couponPreview.discountPaisa
      : 0;
  const couponPreviewError =
    couponPreview && "error" in couponPreview ? couponPreview.error : null;
  // (190) Apply / remove the typed coupon code. Apply matches
  // the code against the payload's active list (case-insensitive,
  // the server's own rule); an unknown code applies nothing and
  // says so under the field.
  const applyCoupon = useCallback(() => {
    if (!(myPermissionsRef.current ?? []).includes("discount")) {
      setCouponNote("Discount is not ticked for you.");
      return;
    }
    const code = normalizeCouponCode(couponInput);
    if (!code) {
      setCouponNote("Enter a coupon code first.");
      return;
    }
    const found = coupons.find(
      (c) => c.code.toLowerCase() === code.toLowerCase(),
    );
    if (!found) {
      setCouponNote(`Coupon "${code}" was not found.`);
      return;
    }
    setAppliedCouponCode(found.code);
    setCouponInput(found.code);
    setCouponNote(null);
  }, [couponInput, coupons]);
  const removeCoupon = useCallback(() => {
    setAppliedCouponCode(null);
    setCouponInput("");
    setCouponNote(null);
  }, []);
  // Loyalty redemption preview (063): whole points, capped by the
  // balance and the amount due after manual + line + scheme discounts.
  const redeemPointsNum = Math.max(0, Math.floor(Number(redeemPoints) || 0));
  const redeemableMax = maxRedeemablePoints(
    loyaltyBalance ?? 0,
    Math.max(subtotal - totalDiscountPaisa - schemeDiscountPaisa - customerDiscountPaisa - couponDiscountPaisa, 0),
    loyaltySettings.paisaPerPoint,
  );
  const redeemPaisa =
    loyaltySettings.enabled && selectedCustomer
      ? Math.min(redeemPointsNum, redeemableMax) * loyaltySettings.paisaPerPoint
      : 0;
  // GST preview (Wave 3 i1): the same pure computation the server
  // runs in the sale transaction when GST-on-bills is on. Exclusive
  // GST raises the payable total; inclusive GST is already inside.
  // Lines enter at their NET totals (after their own Dis%); the
  // discount is only the bill-level discount still to come off
  // those nets, so a line discount is never taken twice.
  // (170, Candela C2) A line's own sales-tax rate / fixed value
  // replaces the tenant rate for that line; 'inherit' keeps it.
  const lineTaxSpec = (productId: string) =>
    resolveProductSalesTax(
      (() => {
        const p = productById.get(productId);
        if (!p) return null;
        return {
          sales_tax_mode: p.sales_tax_mode,
          sales_tax_percent: p.sales_tax_percent,
          sales_tax_value_paisa: p.sales_tax_value_paisa,
        };
      })(),
    );
  const taxLineTotalsPaisa = lines.map((l, i) =>
    l.qty < 0
      ? 0
      : (lineMoney[i]?.totalPaisa ??
        computeLineTotalPaisa(l.unitPricePaisa, l.qty)),
  );
  const taxPreview = computeRetailTax({
    // (Dec 3) Return lines carry no tax — the sale the server
    // stores has positive lines only, so a negative line enters
    // the preview as a zero line with no fixed tax.
    lineTotalsPaisa: taxLineTotalsPaisa,
    discountPaisa: billLevelDiscountPaisa({
      billDiscountPaisa: discountPaisa,
      schemeDiscountPaisa,
      customerDiscountPaisa,
      couponDiscountPaisa,
      loyaltyRedeemPaisa: redeemPaisa,
    }),
    discountAllocationsPaisa: allocateBillLevelDiscountPaisa({
      lineTotalsPaisa: taxLineTotalsPaisa,
      discountable: lines.map(
        (l) =>
          l.qty > 0 &&
          productById.get(l.productId)?.not_for_discount !== true,
      ),
      exactLineDiscountsPaisa: lines.map((l, i) =>
        l.qty < 0 ? 0 : (lineSchemeDiscountsPaisa[i] ?? 0),
      ),
      restrictedDiscountPaisa:
        discountPaisa + customerDiscountPaisa + couponDiscountPaisa,
      wholeBillDiscountPaisa: redeemPaisa,
    }),
    ratePercent: gst.ratePercent,
    inclusive: gst.inclusive,
    enabled: gst.enabled,
    lineRatesPercent: lines.map((l) => {
      const spec = lineTaxSpec(l.productId);
      if (spec.mode === "percent") return spec.ratePercent;
      if (spec.mode === "exempt") return 0;
      return null;
    }),
    lineFixedTaxPaisa: lines.map((l) => {
      if (l.qty < 0) return null;
      const spec = lineTaxSpec(l.productId);
      return spec.mode === "value" ? spec.fixedPaisaPerLine : null;
    }),
  });
  // (173, Candela C5) Receipt adjustment — the rail's signed
  // rupees input, parsed once. It is the LAST tweak on the bill:
  // the payable total is the tax preview (or subtotal − discounts)
  // PLUS the adjustment, so the modal, the rail, the validation
  // and the sale body all see the same adjusted payable. A
  // garbage input parses to null and the checkout refuses it
  // (validateReceiptAdjustment below) instead of paying the
  // un-adjusted total.
  const receiptAdjustmentPaisa =
    parseReceiptAdjustmentPaisa(receiptAdjustmentInput) ?? 0;
  // Typing-time below-cost block (owner Dec 16: Rs 220, discount
  // 55, net below cost, profit -5 phir bhi add ho raha tha):
  // har discount field (line Disc Rs/%/U.Dist, bill discount
  // Rs/%, adjustment, price edit) proposed value pehle check
  // hoti hai — violation ho to value REVERT (state change nahi)
  // + popup. Exact cost allowed. Cashier catalog me cost nahi
  // hota, wahan server block hi word hai.
  const discountBelowCost = (opts: {
    lineKey?: string;
    linePct?: number;
    linePricePaisa?: number | null;
    billDiscountPaisa?: number;
    adjustmentPaisa?: number;
  }): string | null =>
    belowCostViolation(
      lines.map((l, i) => {
        const product = productById.get(l.productId);
        const unit = product?.units.find((u) => u.id === l.unitId) ?? null;
        const factor = unit ? Number(unit.factor_to_base) : 1;
        const price =
          opts.lineKey === l.key && opts.linePricePaisa !== undefined
            ? (opts.linePricePaisa ?? l.unitPricePaisa)
            : (l.priceOverridePaisa ?? l.unitPricePaisa);
        const pct =
          opts.lineKey === l.key && opts.linePct !== undefined
            ? opts.linePct
            : product?.not_for_discount === true
              ? 0
              : l.discountPercent;
        const money = computeCheckoutLinePaisa({
          unitPricePaisa: price,
          qty: l.qty,
          discountPercent: pct,
        });
        return {
          name: l.name,
          qty: l.qty,
          baseQty: l.qty * factor,
          grossPaisa: money.grossPaisa,
          lineDiscountPaisa: money.discountPaisa,
          schemeDiscountPaisa: lineSchemeDiscountsPaisa[i] ?? 0,
          costPaisa: product?.cost_paisa ?? 0,
          freeSchemeLine: false,
          notForDiscount: product?.not_for_discount === true,
        };
      }),
      (opts.billDiscountPaisa ?? discountPaisa) +
        customerDiscountPaisa +
        couponDiscountPaisa +
        redeemPaisa,
      opts.adjustmentPaisa ?? receiptAdjustmentPaisa,
    );
  const blockBelowCost = (msg: string | null): boolean => {
    if (!msg) return false;
    openBelowCostPopup(msg);
    return true;
  };
  const changeDiscountInputChecked = (value: string) => {
    if (!canDo("discount")) return;
    if (discountMode === "percent" && !customerDiscountAllowed) return;
    const proposed = computeBillDiscountPaisa({
      subtotalPaisa: discountableGrossPaisa(
        lines.map((l, i) => ({
          grossPaisa: lineMoney[i]?.grossPaisa ?? 0,
          notForDiscount:
            productById.get(l.productId)?.not_for_discount === true,
        })),
      ),
      percentBasePaisa: receiptPercentBasePaisa({
        discountableNetPaisa: lines.reduce(
          (a, l, i) =>
            a +
            (productById.get(l.productId)?.not_for_discount === true ||
            l.qty < 0
              ? 0
              : (lineMoney[i]?.totalPaisa ?? 0)),
          0,
        ),
        schemeDiscountPaisa,
      }),
      mode: discountMode,
      value: parseBillDiscountInput(discountMode, value, rupeesToPaisa),
      percentAllowed: customerDiscountAllowed,
    });
    if (blockBelowCost(discountBelowCost({ billDiscountPaisa: proposed })))
      return;
    setDiscountInput(value);
  };
  const changeAdjustmentInputChecked = (value: string) => {
    const proposed = parseReceiptAdjustmentPaisa(value) ?? 0;
    if (proposed < 0 && !canDo("discount")) return;
    if (blockBelowCost(discountBelowCost({ adjustmentPaisa: proposed })))
      return;
    setReceiptAdjustmentInput(value);
  };
  const total =
    (gst.enabled
      ? taxPreview.payable_paisa
      : subtotal - totalDiscountPaisa - schemeDiscountPaisa - customerDiscountPaisa - couponDiscountPaisa - redeemPaisa) +
    receiptAdjustmentPaisa;
  // (189, Candela completion T6) Mixed bill: the return lines'
  // value, estimated with the server's own refund-share maths
  // (computeSaleReturn on the original sale's stored figures).
  // The settlement mirrors the server's order: the attached
  // customer's khata reverses first (only when the returned
  // bill is theirs — the server's customer rule), the rest
  // nets against this bill, and any excess is a cash refund.
  // netPayable is what the chosen payment method settles; on a
  // plain bill it IS the total.
  const returnEstimate = useMemo(() => {
    if (!returnSaleContext || returnLines.length === 0) return null;
    try {
      return computeSaleReturn(
        returnSaleContext,
        returnLines.map((l) => ({ saleItemId: l.saleItemId, qty: l.qty })),
      );
    } catch {
      return null;
    }
  }, [returnSaleContext, returnLines]);
  // (Dec 3, owner order) The bill's return value: T6 lines from
  // a completed bill PLUS the negative-qty lines typed on this
  // bill — one figure for the rail, the modal and the offline
  // preview. The two kinds never ride together (checkout
  // refuses), so the khata estimate below follows whichever
  // kind is present: bill returns reverse the attached
  // customer's khata first (the manual-return rule); T6 lines
  // reverse only their own bill's customer's.
  const t6ReturnTotalEstimate = returnEstimate?.totalPaisa ?? 0;
  const returnTotalEstimate = t6ReturnTotalEstimate + negReturnValuePaisa;
  const creditReversedEstimate = (() => {
    if (!selectedCustomer) return 0;
    const outstanding = Math.max(selectedCustomer.khata_balance_paisa ?? 0, 0);
    if (hasBillReturns) return Math.min(negReturnValuePaisa, outstanding);
    if (returnCustomerId && selectedCustomer.id === returnCustomerId) {
      return Math.min(t6ReturnTotalEstimate, outstanding);
    }
    return 0;
  })();
  const returnCreditEstimate = Math.max(
    returnTotalEstimate - creditReversedEstimate,
    0,
  );
  const netPayable = Math.max(
    total - Math.min(returnCreditEstimate, total),
    0,
  );
  // (Dec 3) The SIGNED net: negative when the returns outweigh
  // the sale (a return-only bill, or a bigger return than the
  // replacement). The rails show it in red; netPayable above is
  // what the tender settles (never below 0 — the excess is the
  // cash refund).
  const signedNetPaisa = total - returnCreditEstimate;
  // (Dec 1, owner: "total wali value abhi bhi 3 jagah par hai")
  // Cards rail de-duplication, same rule as Classic's Gross
  // Total: the Subtotal row hides when it equals the Total
  // Amount AND nothing between them (discount, scheme, coupon,
  // points, adjustment, returns) makes the two differ — the
  // Total Amount band then carries the figure alone (the
  // Checkout button keeps it: its job is "pay this"). When any
  // discount exists Subtotal stays as the anchor. Presentation
  // only; the payable maths is untouched.
  const showCardsSubtotal =
    subtotal !== netPayable ||
    totalDiscountPaisa > 0 ||
    schemeDiscountPaisa > 0 ||
    schemeFreeValuePaisa > 0 ||
    customerDiscountPaisa > 0 ||
    couponDiscountPaisa > 0 ||
    redeemPaisa > 0 ||
    receiptAdjustmentPaisa !== 0 ||
    returnTotalEstimate > 0;
  const cashRefundEstimate = Math.max(returnCreditEstimate - total, 0);
  // Checkout validation (145): the modal's Complete button rule —
  // one pure function (lib/retail-checkout.ts), shared with the
  // modal. Payment Status exists only with a customer attached;
  // without one the sale is always PAID in full.
  // (189) The payable the method settles is the NET payable on a
  // mixed bill — the returns already covered the rest.
  const receivedPaisa = rupeesToPaisa(receivedRupees);
  const effectiveCheckoutStatus: CheckoutPaymentStatus = selectedCustomer
    ? checkoutStatus
    : "paid";
  const checkoutValidation = validateCheckoutCompletion({
    hasLines: lines.length > 0,
    totalPaisa: netPayable,
    method: checkoutMethod,
    paymentStatus: effectiveCheckoutStatus,
    hasCustomer: selectedCustomer !== null,
    receivedPaisa,
    busy,
  });
  // Rail split validation (Dec 3): with the split section open
  // the Complete rule is the split rule, not the single-method
  // rule above — the typed legs must sum to the net payable,
  // change 0; a Credit leg needs a customer + the Allowed tick.
  const splitAmountsPaisa: Partial<Record<CounterTender, number | null>> = {};
  for (const [tender, text] of Object.entries(splitAmounts)) {
    splitAmountsPaisa[tender as CounterTender] = rupeesToPaisa(text ?? "");
  }
  // (Dec 9, 2026 — owner: "Bank select pr popup araha wo ni ana
  // chahye end sy end ho jay jasy bakio py hota") The default
  // bank applies silently: a banked tender (single or split leg)
  // with no explicit pick posts to the shop's first active bank
  // (live: MEEZAN), so End completes with no bank-picker popup.
  // An explicit pick in the modal / split rail still wins; the
  // pickers below render these effective values, so what the
  // cashier sees selected is exactly what posts.
  const shopDefaultBankId = defaultBankId(banks);
  // (218, owner Dec 9) Card posts to the separate Card Bank, bank
  // transfer to the shop default bank — never merged. The server
  // forces the same rule, so what the picker shows is what posts.
  const shopCardBankId = cardBankId(banks);
  const effectivePaymentBankId =
    checkoutMethod === "card"
      ? (shopCardBankId ?? paymentBankId ?? shopDefaultBankId)
      : (paymentBankId ?? bankIdForTender(checkoutMethod, banks));
  const effectiveSplitBanks: Partial<Record<CounterTender, string | null>> =
    {
      ...splitBanks,
      card: shopCardBankId ?? splitBanks.card ?? shopDefaultBankId,
      bank_transfer: splitBanks.bank_transfer ?? shopDefaultBankId,
    };
  const railSplit = validateRailSplit({
    hasLines: lines.length > 0,
    totalPaisa: netPayable,
    amounts: splitAmountsPaisa,
    banks: effectiveSplitBanks,
    enabledMethods: enabledCounterTenders(paymentSettings),
    hasCustomer: selectedCustomer !== null,
    creditAllowed,
    busy,
  });
  const splitLegsTotalPaisa = railSplitTypedTotalPaisa(splitAmountsPaisa);
  // (175, Candela C6) Bank gate — a card / bank-transfer payment
  // (or split leg) must name its bank WHEN the tenant has at
  // least one bank. With no banks defined the sale completes
  // unassigned. An UNPAID sale posts as credit, so no bank is
  // asked for it even when the tender button is card. (Dec 9,
  // 2026) The gate reads the EFFECTIVE bank (explicit pick or
  // the shop default), so it only bites when every bank is
  // inactive — never as a popup on the punch path.
  const bankRequiredMissing =
    banks.length > 0 &&
    (splitOpen
      ? BANKED_TENDERS.some(
          (t) =>
            (splitAmountsPaisa[t] ?? 0) > 0 && !effectiveSplitBanks[t],
        )
      : effectiveCheckoutStatus !== "unpaid" &&
        BANKED_TENDERS.includes(checkoutMethod) &&
        !effectivePaymentBankId);
  // Cash short / zyada par Complete click bhi popup laye (disabled
  // button khamosh rehta) — completion intercept block karta hai.
  const cashBlockAttempt =
    !splitOpen &&
    (isCashShortPaid({
      method: checkoutMethod,
      paymentStatus: effectiveCheckoutStatus,
      totalPaisa: netPayable,
      receivedPaisa,
    }) ||
      isCashOverPaid({
        method: checkoutMethod,
        paymentStatus: effectiveCheckoutStatus,
        totalPaisa: netPayable,
        receivedPaisa,
      }));
  const canCompleteCheckout =
    ((splitOpen ? railSplit.ok : checkoutValidation.ok) ||
      cashBlockAttempt) &&
    isValidCheckoutSaleDate(saleDate, todayInKarachi()) &&
    !bankRequiredMissing;
  // Show Profit (145): the payable total minus the lines at their
  // CURRENT product cost — the dashboard's estimator, computed here
  // from the catalog the counter already loaded.
  // (173, Candela C5) Margin gate — a cashier's catalog carries
  // cost_paisa: null, so the estimate would read the whole total
  // as profit. Never compute it for a role that may not see cost.
  // (Nov 30) The same estimate feeds the Classic rail's F8 profit
  // readout (railProfitMode) — one figure everywhere, computed
  // only for roles that may see cost.
  const billProfitPaisa = canViewMargin
    ? grossProfitEstimatePaisa(
        // (Dec 3) Net of the carried returns: the return lines'
        // value comes off the total and their cost comes back
        // through the negative quantities below.
        total - returnTotalEstimate,
        checkoutProfitItems([
          ...lines.map((l) => {
            const product = productById.get(l.productId);
            const unit = product?.units.find((u) => u.id === l.unitId) ?? null;
            return {
              qty: l.qty,
              factorToBase: unit?.factor_to_base ?? 1,
              costPaisa: product?.cost_paisa ?? 0,
            };
          }),
          // (Dec 9) Buy X Get Y free units cost the shop too —
          // the F8 profit figure carries their cost.
          ...(schemeEval?.freeLines ?? []).map((f) => {
            const product = productById.get(f.productId);
            const unit = product?.units.find((u) => u.id === f.unitId) ?? null;
            return {
              qty: f.qty,
              factorToBase: unit?.factor_to_base ?? 1,
              costPaisa: product?.cost_paisa ?? 0,
            };
          }),
        ]),
      )
    : null;
  // F8 rail figure = selected item profit (checkout Show Profit
  // bill-wide hi rehta hai). Selection badle to figure badle.
  const cardsSelectedProfitPaisa =
    canViewMargin && cardsFocusProduct?.cost_paisa != null && cardsLastLine
      ? selectedLineProfitPaisa({
          netTotalPaisa:
            (lineMoney[lines.findIndex((l) => l.key === cardsLastLine.key)]?.totalPaisa ?? 0) -
            (cardsLastLine.qty > 0
              ? (lineSchemeDiscountsPaisa[lines.findIndex((l) => l.key === cardsLastLine.key)] ?? 0)
              : -(lineSchemeDiscountsPaisa[lines.findIndex((l) => l.key === cardsLastLine.key)] ?? 0)),
          qty: cardsLastLine.qty,
          factorToBase:
            cardsFocusProduct.units.find((u) => u.id === cardsLastLine.unitId)
              ?.factor_to_base ?? 1,
          costPaisa: cardsFocusProduct.cost_paisa,
        })
      : null;
  const checkoutProfitPaisa = showProfit ? billProfitPaisa : null;

  // Stepper / qty-field edits go through updateBillLineQty: a qty
  // of 0 (or invalid) removes the line, and no edit ever reorders
  // the other lines — only adds move a line (to the bottom).
  const setLineQty = (key: string, qty: number) => {
    setLines((prev) => {
      const updated = updateBillLineQty(prev, key, qty);
      // Reprice the edited line at its new qty (tier breaks apply
      // and un-apply as the qty crosses a tier threshold; a set
      // Price override is kept by repriceLine).
      return updated.map((l) => (l.key === key ? repriceLine(l) : l));
    });
  };
  // Key consumers: keep the ref on the live setter (assigned
  // here, after its declaration).
  setLineQtyRef.current = setLineQty;

  // Per-line unit change (T1, Candela completion — Candela's
  // F11): re-express the line in another unit of the same
  // product, keeping the BASE quantity constant (10 kg -> 2 x
  // 5kg Bag); stock still deducts in base units server-side.
  // The rate re-derives from the new unit's price (repriceLine:
  // unit price when set, else the product price — the standing
  // resolveUnitPricePaisa rule). A Price override was per the
  // OLD unit, so it clears with the change. If the change lands
  // on a unit another line already carries at the same rate
  // (both without an override), the tally merge rule applies:
  // quantities add into that line and it moves to the bottom.
  const setLineUnit = (key: string, unitId: string | null) => {
    setLines((prev) => {
      const line = prev.find((l) => l.key === key);
      if (!line || line.unitId === unitId) return prev;
      const product = productById.get(line.productId);
      if (!product) return prev;
      const oldUnit = product.units.find((u) => u.id === line.unitId) ?? null;
      const newUnit = unitId
        ? (product.units.find((u) => u.id === unitId) ?? null)
        : null;
      if (unitId && !newUnit) return prev;
      const newQty = convertLineUnitQty(
        line.qty,
        oldUnit?.factor_to_base ?? 1,
        newUnit?.factor_to_base ?? 1,
      );
      if (!(newQty > 0)) {
        setNotice(
          `That quantity is too small for ${newUnit?.unit_name ?? "that unit"} — the line keeps its unit.`,
        );
        return prev;
      }
      const changed: CartLine = repriceLine({
        ...line,
        name: nestedDisplayName(product.name, newUnit?.unit_name),
        parentName:
          nestedDisplayName(product.name, newUnit?.unit_name) !== product.name
            ? product.name
            : null,
        unitId: newUnit?.id ?? null,
        unitName: newUnit?.unit_name ?? null,
        qty: newQty,
        priceOverridePaisa: null,
      });
      const siblingIdx = prev.findIndex(
        (l) =>
          l.key !== key &&
          l.productId === line.productId &&
          l.unitId === changed.unitId &&
          l.priceOverridePaisa === null &&
          // (188) Merge only into a sibling with the SAME
          // salesperson — never misattribute the qty.
          (l.salespersonId ?? null) === (line.salespersonId ?? null) &&
          (l.rateMode ?? "retail") === (line.rateMode ?? "retail"),
      );
      if (siblingIdx === -1) {
        return prev.map((l) => (l.key === key ? changed : l));
      }
      const sibling = prev[siblingIdx];
      const merged: CartLine = repriceLine({
        ...sibling,
        qty: roundQty(sibling.qty + changed.qty),
      });
      return [
        ...prev.filter((l) => l.key !== key && l.key !== sibling.key),
        merged,
      ];
    });
  };

  // Sell by amount (T1, Candela completion — "50 ki cheeni"):
  // the cashier types a rupee amount for the line and the
  // quantity derives at the line's current rate (amount / rate,
  // 3dp). The total then follows the standard qty x rate
  // checkout maths on both sides. Goes through setLineQty, so
  // tier repricing and the tally rules behave exactly as a
  // typed quantity does.
  const setLineAmount = (key: string, amountPaisa: number) => {
    const line = lines.find((l) => l.key === key);
    if (!line) return;
    const qty = qtyFromAmountPaisa(amountPaisa, line.unitPricePaisa);
    if (qty === null) {
      setNotice(
        `"${line.name}" has no rate to sell by amount — set its price first.`,
      );
      return;
    }
    setLineQty(key, qty);
  };

  // User Price popup (T1): Enter loads the parked add at the
  // typed price (the same priceOverridePaisa the grid's Rate
  // box sets — merges only into a line already at that price,
  // the standing custom-rate rule in addLine). Esc / backdrop
  // cancels: no line lands and the bill is untouched. Focus
  // returns to the entry field either way.
  const closeFloatingPrice = () => {
    setPendingFloating(null);
    setFloatingPriceText("");
    setFloatingPriceError(null);
    (classicEntryRef.current ?? searchRef.current)?.focus();
  };
  // Enter-price popup (owner Dec 6): Esc cancels the add from
  // anywhere (the input handler stays as the same-path backup).
  useEscapeClose(pendingFloating !== null, closeFloatingPrice);
  const submitFloatingPrice = () => {
    if (!pendingFloating) return;
    const paisa = rupeesToPaisa(floatingPriceText.trim());
    if (paisa === null || paisa <= 0) {
      setFloatingPriceError("Enter the price in rupees — e.g. 200 or 200.50.");
      return;
    }
    const { product, unit, qty, fromScale } = pendingFloating;
    setPendingFloating(null);
    setFloatingPriceText("");
    setFloatingPriceError(null);
    addLine(product, unit, qty, fromScale, paisa);
    (classicEntryRef.current ?? searchRef.current)?.focus();
  };

  // Per-line Dis% (145): the bill card's Dis% box. Empty/garbage
  // clears the discount; a number clamps to 0–100. The line total
  // reprices live (lineMoney) and the server recomputes the same
  // discount from the percent at completion.
  // (170, Candela C2) A Not For Discount line takes no Dis% at all
  // — the box refuses the value and says why.
  const setLineDiscountPercent = (key: string, input: string): boolean => {
    if (!canDo("discount")) return false;
    const line = lines.find((l) => l.key === key);
    const product = line ? productById.get(line.productId) : undefined;
    if (product?.not_for_discount === true) {
      setLines((prev) =>
        prev.map((l) => (l.key === key ? { ...l, discountPercent: 0 } : l)),
      );
      setNotice(`"${line?.name ?? "This product"}" is Not For Discount — no discount applies to it.`);
      return false;
    }
    const trimmed = input.trim();
    if (trimmed === "") {
      setLines((prev) =>
        prev.map((l) => (l.key === key ? { ...l, discountPercent: 0 } : l)),
      );
      return true;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return false;
    // (Owner Dec 14, 2026) Input is the TOTAL discount percent
    // (DISC Rs / gross, Default Discount included); the manual
    // slice is what remains after the scheme slice.
    const lineIndex = lines.findIndex((l) => l.key === key);
    const grossPaisa = line
      ? Math.round((line.priceOverridePaisa ?? line.unitPricePaisa) * Math.abs(line.qty))
      : 0;
    const schemePaisa = lineSchemeDiscountsPaisa[lineIndex] ?? 0;
    const pct = manualDiscountPercentFromTotal({
      typedTotalPercent: n,
      grossPaisa,
      schemePaisa,
    });
    if (blockBelowCost(discountBelowCost({ lineKey: key, linePct: pct })))
      return false;
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, discountPercent: pct } : l)),
    );
    return true;
  };

  // Per-line U.Dist (Dec 1, Candela completion T3): the cashier
  // types a per-unit discount in rupees; the line's discount
  // percent derives so the line discount lands at U.Dist × qty
  // (clamped to the line gross — discountPercentFromUnitDiscountPaisa,
  // the same pure maths the server recomputes from the percent).
  // Empty clears, garbage is ignored (a half-typed value never
  // blanks the line), and a Not For Discount line refuses with
  // the same notice as the Dis% box.
  const setLineUnitDiscount = (key: string, input: string): boolean => {
    if (!canDo("discount")) return false;
    const line = lines.find((l) => l.key === key);
    const product = line ? productById.get(line.productId) : undefined;
    if (product?.not_for_discount === true) {
      setLines((prev) =>
        prev.map((l) => (l.key === key ? { ...l, discountPercent: 0 } : l)),
      );
      setNotice(`"${line?.name ?? "This product"}" is Not For Discount — no discount applies to it.`);
      return false;
    }
    const trimmed = input.trim();
    if (trimmed === "") {
      setLines((prev) =>
        prev.map((l) => (l.key === key ? { ...l, discountPercent: 0 } : l)),
      );
      return true;
    }
    const paisa = rupeesToPaisa(trimmed);
    if (paisa === null || paisa < 0 || !line) return false;
    // (194, owner Dec 3) U.Dist shows the TOTAL per-unit
    // discount (manual + scheme), so the typed figure is that
    // total — the manual slice is what remains after the
    // scheme's per-unit slice, never below 0.
    const lineIndex = lines.findIndex((l) => l.key === key);
    const schemePerUnit =
      line.qty > 0
        ? (lineSchemeDiscountsPaisa[lineIndex] ?? 0) / line.qty
        : 0;
    const pct = discountPercentFromUnitDiscountPaisa({
      unitDiscountPaisa: Math.max(paisa - schemePerUnit, 0),
      unitPricePaisa: line.priceOverridePaisa ?? line.unitPricePaisa,
      qty: line.qty,
    });
    if (blockBelowCost(discountBelowCost({ lineKey: key, linePct: pct })))
      return false;
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, discountPercent: pct } : l)),
    );
    return true;
  };

  // Record Missed Sale (Dec 1, Candela completion T3): the
  // Product List popup's footer form — the customer asked for an
  // item the shop could not sell. One POST; true on success.
  // The branch rides along so purchasing can see where the ask
  // happened. A failure never blocks the bill.
  const recordMissedSale = async (
    input: MissedSaleRecordInput,
  ): Promise<boolean> => {
    try {
      const res = await fetch("/api/retail/missed-sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, branchId: branchId || null }),
      });
      return res.ok;
    } catch {
      return false;
    }
  };

  // Per-line Price (145): the bill card's Price box (rupees). Empty
  // clears the override — the line falls back to its resolved
  // catalog / customer / tier price; garbage is ignored so a
  // half-typed price never blanks the line.
  // (170, Candela C2) A product with Allow price change OFF refuses
  // the override outright — except a floating-price product (T1),
  // whose price MUST be enterable (the User Price popup feeds this
  // same override; the server applies the same exception).
  const setLinePriceOverride = (key: string, input: string) => {
    const line = lines.find((l) => l.key === key);
    const product = line ? productById.get(line.productId) : undefined;
    if (product?.allow_price_change === false && product?.floating_price !== true) {
      setNotice(`"${line?.name ?? "This product"}" does not allow a price change.`);
      return;
    }
    // (187, Candela completion T4 — Candela D5) Per-user price-edit
    // right: when this user may not edit prices (a cashier with
    // the tenant setting off), the override is refused here with
    // the plain reason — the server refuses it too. Floating-price
    // entry stays exempt (T1).
    if (!canEditPrice && product?.floating_price !== true) {
      setNotice("Price changes are not allowed for cashiers — ask a supervisor.");
      return;
    }
    const trimmed = input.trim();
    if (trimmed === "") {
      setLines((prev) =>
        prev.map((l) =>
          l.key === key ? repriceLine({ ...l, priceOverridePaisa: null }) : l,
        ),
      );
      return;
    }
    const paisa = rupeesToPaisa(trimmed);
    if (paisa === null || paisa < 0) return;
    // (owner Dec 15) Price edit below cost blocked, equal allowed.
    if (
      product &&
      typedPriceBelowCost({
        pricePaisa: paisa,
        factorToBase: (() => {
          const u = product.units.find((x) => x.id === line?.unitId);
          return u ? Number(u.factor_to_base) : 1;
        })(),
        costPaisa: product.cost_paisa ?? 0,
      })
    ) {
      openBelowCostPopup("", "Price cannot be less than cost.");
      return;
    }
    if (
      blockBelowCost(
        discountBelowCost({ lineKey: key, linePricePaisa: paisa }),
      )
    )
      return;
    setLines((prev) =>
      prev.map((l) =>
        l.key === key
          ? { ...l, priceOverridePaisa: paisa, unitPricePaisa: paisa, isTierPrice: false }
          : l,
      ),
    );
  };

  // Per-line salesperson (188, Candela D3/I3 — the SP Code
  // column): pick the salesperson who sold THIS line. Empty =
  // the line follows the bill-level salesperson. Only rendered
  // while the tenant's item-wise salesperson setting is ON; the
  // server validates the id against the active master.
  const setLineSalesperson = (key: string, salespersonId: string | null) => {
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, salespersonId } : l)),
    );
  };

  // Clear Bill (145, Xona "Clear (Ctrl + D)"): lines + discount +
  // loyalty redemption go; the attached customer, the rate pin and
  // the sales person stay. No confirm — it is one keypress away
  // from re-adding, and the customer (the hard part to re-pick)
  // is kept. The tender resets to cash with the bill (batch (a)
  // reset-on-clear) — a fresh bill starts on the default tender —
  // and any open split mode goes with it.
  const clearBill = useCallback(async () => {
    // (187, Candela completion T4 — Candela O1) Auto invoice
    // holding on New: with the tenant setting ON, starting a new
    // bill with lines on it holds the current bill first. If the
    // hold is refused (the 5-bill cap), the bill STAYS — clearing
    // it would lose the customer's bill. Setting OFF (default)
    // keeps today's discard.
    let heldFirst = false;
    if (
      counterSettingsRef.current.retail_auto_hold_on_new_enabled &&
      linesRef.current.length > 0
    ) {
      const ok = await holdCurrentRef.current();
      if (!ok) return;
      heldFirst = true;
    }
    setLines([]);
    // (Owner Dec 9 2026 ~08:38) Punch-time negative-stock
    // approvals belong to THIS bill — a fresh bill asks again.
    punchApprovedNegativeRef.current.clear();
    setPendingNegativeAdd(null);
    // (189) The return lines are part of the bill — they clear
    // with it (auto-hold above already carried them into the
    // hold when that setting is on).
    setReturnLines([]);
    setReturnReason("");
    setReturnSaleId(null);
    setReturnBillRef("");
    setReturnCustomerId(null);
    setReturnSaleContext(null);
    // (Dec 3 ~03:50, owner) A cleared bill is a FRESH bill — it
    // starts on the default Walking Customer, never with the
    // previous bill's customer still attached (his screenshot: a
    // completed credit bill left ALI + Credit armed on the empty
    // bill). The detach also returns the rate to Retail, the
    // per-bill ticks to their defaults (Allowed OFF, % Age
    // ticked) and the tender to Cash. The F8 profit readout
    // hides again below.
    clearCustomerRef.current();
    setRailProfitMode("hidden");
    setRailCostShown(false);
    // (Nov 29) A cleared bill is a fresh bill — the walk-in
    // field shows its pre-filled default again.
    setWalkInName("Walking Customer");
    setDiscountInput("");
    // (190, Candela completion T7) The coupon is bill content —
    // it clears with the bill.
    setCouponInput("");
    setAppliedCouponCode(null);
    setCouponNote(null);
    setRedeemPoints("");
    setReceivedRupees("");
    setCheckoutNote("");
    setShowProfit(false);
    // (173, Candela C5) The adjustment + additional note are bill
    // content — they clear with the bill, like the note. The
    // receipt type / copies reset to their defaults. The
    // stickers toggle stays (like Print Receipt).
    // (187, Candela completion T4; owner Dec 2 2026 "sale
    // person b by deafult lga ho") A cleared bill is a fresh
    // bill — the salesperson picker lands back on the tenant's
    // default salesperson (or "—" when none is set), exactly
    // like after a completed sale. Reached through the ref:
    // this callback is stable ([] deps).
    applyDefaultSalespersonRef.current();
    setAdditionalNote("");
    setReceiptAdjustmentInput("");
    setReceiptAdjustmentNote("");
    setReceiptType("primary");
    setReceiptCopies(1);
    setModalError(null);
    setCreditPin("");
    setCreditApprovalNeeded(false);
    setCheckoutMethod("cash");
    setSplitOpen(false);
    setSplitAmounts({});
    setSplitBanks({});
    setSplitError(null);
    resumedCreditRef.current = false;
    setNotice(
      heldFirst ? "Bill held — start the new bill." : "Bill cleared.",
    );
  }, []);

  // Open Checkout (145, F6): the modal pre-fills Amount Received
  // with exactly the total (Xona) and defaults the sale date to
  // today; the method stays what the cashier last used — the rail
  // chip IS the pre-select (batch (a), KKR `538d6fa9` in retail
  // form) — the sales person stays who they are. An Udhaar rail
  // pick opens with Payment Status UNPAID, the existing credit
  // path (see resolveCheckoutPreselect); every other pick opens
  // PAID. Split mode is single-method business, so opening the
  // plain checkout always leaves it.
  // (Owner Dec 17, 2026) Checkout popup band hai — counter par
  // kisi path se nahi aaye (End, F4, Pay button, mobile bar,
  // Classic, Cards, har tender). Every former "open checkout"
  // entry now pays direct from the rail through payNow.
  // Toggle the rail split section (Dec 3): the rail's Split
  // button opens/closes the per-tender amount fields IN the
  // rail — no popup. Closing keeps the typed amounts (reopen
  // resumes them); a fresh bill clears them.
  const toggleSplit = useCallback(() => {
    setSplitError(null);
    setSplitOpen((open) => !open);
  }, []);
  const closeCheckout = useCallback(() => {
    setCheckoutOpen(false);
    setModalError(null);
    // (Dec 10) The modal's pre-filled Cash amount dies with the
    // modal — left in the rail field it would read as a typed
    // Cash Paid on the next Credit-mode Pay and split a bill
    // the cashier meant to put fully on credit. Reopening the
    // modal pre-fills it again.
    setReceivedRupees("");
  }, []);
  clearBillRef.current = clearBill;

  // (Dec 2 ~22:19, owner bug: "item add kr k mn cross kr dia tha
  // but side bar clear ni hui") When the bill BECOMES empty —
  // the last line deleted with the grid's ×, the Home-delete
  // popup, Page Up, or any other removal — the rail must reset
  // fully: Receipt Disc, Adjustment, Cash Paid, coupon and
  // redeemed points are bill content and die with the bill
  // (clearBill already resets them; the line-removal paths did
  // not, so an empty bill still showed "NET TOTAL Rs 10" from a
  // leftover Adjustment). Transition-based: it fires only on
  // non-empty → empty, so a discount typed on an already-empty
  // bill (before the first punch) is never wiped, and a resumed
  // bill whose lines were all dropped keeps its restored fields.
  const billWasNonEmptyRef = useRef(false);
  useEffect(() => {
    const isEmpty = lines.length === 0 && returnLines.length === 0;
    if (isEmpty && billWasNonEmptyRef.current) {
      setDiscountInput("");
      setReceiptAdjustmentInput("");
      setReceiptAdjustmentNote("");
      setReceivedRupees("");
      setCouponInput("");
      setAppliedCouponCode(null);
      setCouponNote(null);
      setRedeemPoints("");
    }
    billWasNonEmptyRef.current = !isEmpty;
  }, [lines.length, returnLines.length]);

  // Changing method away from cash un-picks PARTIAL (partial is
  // cash-only) — the status can never sit on a combination the
  // server would refuse. Picking Udhaar arms the credit path
  // (batch (a)): the sale completes as UNPAID on the customer's
  // ledger — a Udhaar pick left on PAID could never complete
  // ("Choose a payment method first"), the dead end the old Sale
  // Type dropdown left the cashier in. Leaving Udhaar for another
  // tender un-arms it again (status back to PAID): the credit pick
  // was the Udhaar chip's, not the cashier's explicit UNPAID in
  // the modal, so it must not survive the switch.
  const changeCheckoutMethod = (m: CounterTender) => {
    if (m === "udhaar" && !canDo("credit_sale")) {
      // (Dec 23, owner: credit order Cash sale mein ja raha)
      // Credit pick chup chaap Cash par nahi girni chahye —
      // warna credit order cash sale ban jata hai aur khata
      // khaali rehta hai. Saaf message + refused-pick guard,
      // taake agla End bhi cash sale na kar de.
      const message =
        "Credit sale is not allowed for this user — tick Credit sale in Users first.";
      setNotice(message);
      setModalError(message);
      creditPickRefusedRef.current = true;
      return;
    }
    // (Dec 3, Candela per-bill ticks) The Credit pick is gated
    // by the bill's "Allowed" tick: OFF = no credit path, with
    // a clear notice (chip, F1 and the modal's method pick all
    // funnel here). The modal's error slot is set too — it is
    // cleared on open/close, so setting it while closed is
    // harmless.
    if (m === "udhaar" && !creditAllowedRef.current) {
      const message =
        "Credit is not allowed on this bill — tick Allowed first.";
      setNotice(message);
      setModalError(message);
      // (Audit fix, Dec 6, 2026) Remember the refused pick: the
      // next End/Pay/Complete refuses once with this notice
      // instead of silently completing the bill as cash.
      creditPickRefusedRef.current = true;
      return;
    }
    // Any tender that actually gets picked supersedes a refused
    // Credit pick — the cashier has chosen how to take payment.
    creditPickRefusedRef.current = false;
    const prev = checkoutMethod;
    setCheckoutMethod(m);
    if (m === "udhaar") {
      // The Udhaar pick re-arms the credit intent itself.
      resumedCreditRef.current = false;
      setCheckoutStatus("unpaid");
    } else if (resumedCreditRef.current && m !== prev) {
      // An explicit tender CHANGE supersedes a RESUMED credit
      // intent (the UNPAID came from the held bill, not from the
      // cashier): picking Card after resuming an Udhaar bill must
      // pay by card, not silently stay on credit. Clicking the
      // already-selected tender changes nothing.
      resumedCreditRef.current = false;
      setCheckoutStatus("paid");
    } else if (prev === "udhaar") {
      setCheckoutStatus("paid");
    } else if (m !== "cash") {
      setCheckoutStatus((s) => (s === "partial" ? "paid" : s));
    }
  };
  // F1 / Alt+M cycle (Nov 30): the key handler drives the same
  // pick a chip click makes, through this ref.
  changeCheckoutMethodRef.current = changeCheckoutMethod;

  // Detaching the customer also drops the Payment Status (it only
  // exists with a customer attached) — used by the rail and the
  // modal alike — and resets the tender to cash (batch (a)
  // reset-on-detach): an Udhaar pick without a customer can never
  // complete, so it must not survive the detach. Split mode goes
  // with the detach for the same reason.
  const clearCustomer = () => {
    setSelectedCustomer(null);
    // (Dec 2, Candela rail) "% Age Allowed" back to its default
    // for the next customer.
    setCustomerDiscountAllowed(true);
    // (Dec 3, Candela per-bill ticks) No customer = Walking
    // Customer bill: "Allowed" defaults OFF (still tickable).
    deriveCreditAllowed(null);
    // (Nov 30: Auto removed.) Detaching returns the rate toggle
    // to Retail — what Auto resolved to with no customer.
    changeRateMode("retail");
    // (Nov 29) Detaching returns the walk-in field to its
    // pre-filled default, like a fresh bill.
    setWalkInName("Walking Customer");
    setCustomerQuery("");
    setCreditApprovalNeeded(false);
    setCheckoutStatus("paid");
    setCheckoutMethod("cash");
    // (Dec 3, rail split) Detaching kills only the Credit leg —
    // the other typed legs are still the cashier's split.
    setSplitAmounts((prev) => {
      if (!prev.udhaar) return prev;
      const next = { ...prev };
      delete next.udhaar;
      return next;
    });
    resumedCreditRef.current = false;
  };
  clearCustomerRef.current = clearCustomer;

  // The header tally: total UNITS in the bill (bags to count),
  // not the number of lines.
  const totalUnits = totalBillUnits(lines);

  // Customer display (Wave 2 g7): publish the bill state on every
  // change over a same-device BroadcastChannel — a second monitor on
  // this till can show /retail/counter/display. Publishing is cheap,
  // so it always happens; no display window needs to be open.
  const displayChannelRef = useRef<BroadcastChannel | null>(null);
  const displayPayloadRef = useRef<Record<string, unknown>>({});
  displayPayloadRef.current = {
    shopName: shopName ?? "AsanTech Retail POS",
    customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
    lines: [
      ...lines.map((l, i) => ({
        name: l.name,
        unitName: l.unitName,
        qty: l.qty,
        lineTotalPaisa: lineMoney[i]?.totalPaisa ?? computeLineTotalPaisa(l.unitPricePaisa, l.qty),
      })),
      ...(schemeEval?.freeLines ?? []).map((f) => ({
        name: lines.find((l) => l.productId === f.productId)?.name ?? "Free item",
        unitName: null,
        qty: f.qty,
        lineTotalPaisa: 0,
        free: true,
      })),
      // (189) Return lines on the customer display — negative,
      // like the receipt.
      ...returnLines.map((l) => ({
        name: `${l.name} (Return)`,
        unitName: l.unitName,
        qty: -l.qty,
        lineTotalPaisa: -(
          returnEstimate?.lines.find((r) => r.saleItemId === l.saleItemId)
            ?.amountPaisa ?? 0
        ),
      })),
    ],
    subtotalPaisa: subtotal,
    discountPaisa: totalDiscountPaisa + schemeDiscountPaisa + customerDiscountPaisa + couponDiscountPaisa + redeemPaisa,
    schemeSavingsPaisa: schemeDiscountPaisa + schemeFreeValuePaisa,
    // (189) The customer-facing total is what they pay.
    totalPaisa: netPayable,
  };
  const publishDisplay = useCallback((state: "bill" | "completed") => {
    try {
      if (!displayChannelRef.current) {
        displayChannelRef.current = new BroadcastChannel(
          "asantech-retail-customer-display",
        );
      }
      displayChannelRef.current.postMessage({
        state,
        ...displayPayloadRef.current,
      });
    } catch {
      /* BroadcastChannel unavailable — the display is optional */
    }
  }, []);
  publishDisplayRef.current = publishDisplay;
  useEffect(() => {
    publishDisplay("bill");
  }, [publishDisplay, lines, total, subtotal, selectedCustomer]);

  // ---- Offline outbox (Wave 3 j1) --------------------------------
  const refreshOutbox = useCallback(async () => {
    setOutboxCounts(await retailOutbox.counts());
    setAttention(await retailOutbox.needsAttention());
    setConfirmed(await retailOutbox.confirmedList());
  }, []);

  const syncOutbox = useCallback(async () => {
    const summary = await retailOutbox.syncNow(async (op) => {
      try {
        const res = await fetch("/api/retail/sales", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(op.body),
        });
        const data = await res.json().catch(() => ({}));
        return classifyRetailSyncResponse(res.status, data);
      } catch {
        return { kind: "unreachable" as const };
      }
    });
    await refreshOutbox();
    if (summary.confirmed > 0 || summary.duplicates > 0) {
      setNotice(
        `Offline sales synced: ${summary.confirmed + summary.duplicates} confirmed${summary.duplicates > 0 ? ` (${summary.duplicates} already on the server)` : ""}.`,
      );
      void loadRecent();
      // Synced bills consumed invoice numbers on the server —
      // the till's next number re-reads exact (owner Dec 22).
      void refreshNextInvoiceRef.current();
    }
    if (summary.failed > 0) {
      setErrorMsg(
        `${summary.failed} queued sale(s) were rejected by the server — see Needs Attention below the bill.`,
      );
    }
  }, [refreshOutbox, loadRecent]);

  useEffect(() => {
    setSerialAvailable(isWebSerialAvailable());
    setIsOnline(typeof navigator === "undefined" ? true : navigator.onLine);
    void refreshOutbox();
    let offlineTimer: number | null = null;
    const on = () => {
      if (offlineTimer !== null) {
        window.clearTimeout(offlineTimer);
        offlineTimer = null;
      }
      setIsOnline(true);
      void syncOutbox();
    };
    // Grace before naming the counter offline (owner Dec 13:
    // "server not reach b bar bar araha h") — a Wi-Fi blip that
    // recovers inside the grace never flips the banner/pill.
    // Sales attempted inside the grace still queue on failure.
    const off = () => {
      if (offlineTimer !== null) return;
      offlineTimer = window.setTimeout(() => {
        offlineTimer = null;
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          setIsOnline(false);
        }
      }, OFFLINE_BROWSER_GRACE_MS);
    };
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    // Browsers do not always fire online/offline reliably — retry on
    // a timer while the counter is open, like the till does.
    const t = setInterval(() => void syncOutbox(), 30_000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      if (offlineTimer !== null) window.clearTimeout(offlineTimer);
      clearInterval(t);
    };
  }, [refreshOutbox, syncOutbox]);

  // Live serial scale (Wave 3 g2b): connect/disconnect + apply the
  // current reading to the selected bill line's quantity.
  const toggleSerialScale = async () => {
    if (scaleConn) {
      await scaleConn.disconnect();
      setScaleConn(null);
      setLiveWeightKg(null);
      return;
    }
    try {
      const conn = await connectSerialScale((w) => setLiveWeightKg(w));
      setScaleConn(conn);
    } catch {
      setNotice(
        "The scale could not be connected. Manual quantity entry still works as usual.",
      );
    }
  };
  const applyLiveWeight = () => {
    if (liveWeightKg === null) return;
    const target =
      lines.find((l) => l.key === selectedLineKey) ?? lines[lines.length - 1];
    if (!target) return;
    setLines((prev) =>
      prev.map((l) => (l.key === target.key ? { ...l, fromScale: true } : l)),
    );
    setLineQty(target.key, liveWeightKg);
  };

  // (187, Candela completion T4) Returns whether the bill was
  // actually held — the auto-hold on New Bill (Candela O1) must
  // know, so a refused hold leaves the bill open instead of
  // clearing it into nothing. Existing callers ignore the value.
  const holdCurrent = async (): Promise<boolean> => {
    if (!canDo("hold_bills")) return false;
    if (lines.length === 0) return false;
    // (Dec 3, rail split) A held bill carries no split — the
    // section closes with the hold (existing rule: split not held).
    setSplitOpen(false);
    setSplitAmounts({});
    setSplitBanks({});
    setSplitError(null);
    // Receipt holding is capped (HELD_RECEIPT_CAP — 5 since Nov 30,
    // was Candela's 2) — a hold past the cap refuses plainly. The
    // count is the MERGED strip (server + pending local), and the
    // server re-checks it (409) — the client is never trusted.
    if (!canHoldMore(heldRef.current.length)) {
      setErrorMsg(
        "Only 5 bills can be held at a time — resume or discard one first.",
      );
      return false;
    }
    const bill: HeldBill = {
      id: `${Date.now()}`,
      savedAt: new Date().toISOString(),
      lines,
      // (189) The mixed bill's return lines ride the hold.
      ...(returnLines.length > 0
        ? {
            returnLines,
            returnReason,
            returnSaleId,
            returnBillRef,
            returnCustomerId,
            returnSaleContext,
          }
        : {}),
      discountInput,
      discountMode,
      counterNo: tillCounterNo,
      customer: selectedCustomer,
      walkInName,
      rateMode,
      tender: checkoutMethod,
      paymentStatus: effectiveCheckoutStatus,
      givenRupees: receivedRupees,
      // (173, Candela C5) The new bill fields ride the hold.
      salespersonId,
      salesperson,
      paymentBankId: effectivePaymentBankId,
      additionalNote,
      receiptAdjustmentInput,
      receiptAdjustmentNote,
      receiptType,
      receiptCopies,
      printStickers,
      // (190, Candela completion T7) The applied coupon rides
      // the hold.
      couponCode: appliedCouponCode,
      // (Dec 2, Candela rail) The "% Age Allowed" tick rides the
      // hold with the customer it belongs to.
      customerDiscountAllowed,
      // (Dec 3, Candela per-bill ticks) The "Allowed" tick rides
      // the hold with its bill.
      creditAllowed,
    };
    // Clear the bill fields — shared by the server and the local
    // path, so a held bill's fields never leak into the next sale.
    const clearAfterHold = () => {
      setLines([]);
      punchApprovedNegativeRef.current.clear();
      // (189) The held bill's return lines go with it.
      setReturnLines([]);
      setReturnReason("");
      setReturnSaleId(null);
      setReturnBillRef("");
      setReturnCustomerId(null);
      setReturnSaleContext(null);
      setDiscountInput("");
      // (190) The held bill's coupon goes with it.
      setCouponInput("");
      setAppliedCouponCode(null);
      // (Dec 3 ~03:50, owner) The held bill keeps its customer
      // (captured into the bill above); the NEXT bill starts on
      // the default Walking Customer — the detach also returns
      // the per-bill ticks to their defaults and the tender to
      // Cash.
      clearCustomer();
      setCouponNote(null);
      setReceivedRupees("");
      setCheckoutNote("");
      setShowProfit(false);
      // (187, Candela completion T4) The next bill starts on the
      // tenant's default salesperson, not a blank picker.
      applyDefaultSalesperson();
      setPaymentBankId(null);
      setSplitOpen(false);
      setSplitAmounts({});
      setSplitBanks({});
      setSplitError(null);
      setAdditionalNote("");
      setReceiptAdjustmentInput("");
      setReceiptAdjustmentNote("");
      setReceiptType("primary");
      setReceiptCopies(1);
      setPrintStickers(false);
      setModalError(null);
      // The held bill carries its own paymentStatus; a
      // resumed-credit intent must not leak into the next bill.
      resumedCreditRef.current = false;
    };
    // (179, Candela final) Server FIRST when online: a hold made
    // here must be retrievable on the shop's other counters. The
    // POST returns 201 with the server row id — or 200 with the
    // existing row when this is a retry of a hold whose first
    // response was lost (181 dedup). Either way the entry rides the
    // strip as a server hold and is never written to localStorage.
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      try {
        const res = await fetch("/api/retail/counter/holds", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            bill,
            ...(branchId ? { branchId } : {}),
            deviceKey: getDeviceKey(),
          }),
        });
        if (res.status === 201 || res.status === 200) {
          const data = await res.json().catch(() => ({}));
          const serverId =
            typeof data.hold?.id === "string" ? data.hold.id : null;
          if (serverId) {
            // (179) Record synchronously, in the same block as
            // setHeld below: a merge running before the next render
            // must still see this hold (drive runs 2-3 wiped it
            // because heldRef only updates on render).
            serverHeldRef.current = [
              {
                receipt: {
                  id: serverId,
                  bill: bill as unknown as Record<string, unknown>,
                  heldBy: null,
                  deviceKey: null,
                  createdAt: bill.savedAt,
                },
                createdAtMs: Date.now(),
              },
              ...serverHeldRef.current.filter(
                (k) => (k.receipt.bill as { id?: unknown }).id !== bill.id,
              ),
            ];
          }
          const next = [...heldRef.current.filter((h) => h.id !== bill.id), { ...bill, serverId, pendingSync: false }];
          setHeld(next);
          writeHeld(next);
          clearAfterHold();
          setNotice(
            "Bill held — shared with this shop's counters. Resume it from the held bills strip below.",
          );
          // (owner Dec 22, 2026) A hold consumes no invoice
          // number, but the fresh bill re-reads the exact next
          // number so the display can never drift.
          void refreshNextInvoiceRef.current();
          return true;
        }
        if (res.status === 409) {
          // The server is already full (another counter holds the cap):
          // refuse plainly and LEAVE the bill open on this counter
          // — refusing loses nothing, the bill is still here.
          const data = await res.json().catch(() => ({}));
          setErrorMsg(
            typeof data.error === "string" && data.error.length > 0
              ? data.error
              : "Only 5 bills can be held at a time — resume or discard one first.",
          );
          // Show the bills actually filling the cap: if this
          // strip was stale, the cashier must see all 5 to
          // resume/discard one (owner Dec 8: [1/5] + full alert).
          void syncHoldsRef.current();
          return false;
        }
        // Any other server error falls through to the local hold
        // below, so a server hiccup never loses the bill.
      } catch {
        // Network failure — fall through to the local hold below.
      }
    }
    // (179) Offline (or server-unreachable) fallback — the C5
    // device-local hold, unchanged: the bill is held on this device
    // and marked pending-sync, and syncHolds pushes it to the
    // server on load / when the browser comes back online.
    const next = [...heldRef.current.filter((h) => h.id !== bill.id), { ...bill, pendingSync: true }];
    setHeld(next);
    writeHeld(next);
    clearAfterHold();
    setNotice(
      "Bill held on this device — it will sync to the other counters when you're back online.",
    );
    void refreshNextInvoiceRef.current();
    return true;
  };
  holdCurrentRef.current = holdCurrent;

  // (181, Candela combined) Atomic claim for a SERVER hold: the
  // DELETE is the claim — it deletes the row and reports whether a
  // row existed. "gone" (404) means another counter already resumed
  // or discarded it, so the bill is dead and must never be restored
  // here. "failed" (offline / server error) refuses instead of
  // restoring blind: restoring without the claim would let two
  // counters sell the same held bill. Local-only holds (no
  // serverId) need no claim — nothing exists to claim.
  const claimServerHold = async (
    serverId: string,
  ): Promise<"claimed" | "gone" | "failed"> => {
    try {
      const res = await fetch(`/api/retail/counter/holds/${serverId}`, {
        method: "DELETE",
      });
      if (res.status === 404) return "gone";
      if (!res.ok) return "failed";
      return "claimed";
    } catch {
      return "failed";
    }
  };

  const resumeHeld = async (bill: HeldBill) => {
    if (!canDo("hold_bills")) return;
    if (
      lines.length > 0 &&
      !window.confirm(
        "The current bill has items. Hold it first, or OK to replace it with the held bill?",
      )
    ) {
      return;
    }
    // (Jan 2 2027, owner bug) Refresh the held lines' products
    // from the server BEFORE the claim: this till's catalog cache
    // is only the 240-product browse shelf plus what this session
    // searched or scanned, so a held line's product can be
    // missing from it while the product is alive and selling —
    // leaving the till to change its rate in Products remounts
    // the counter and resets the cache to those 240. Fetching the
    // missing products by id makes the restore below reprice
    // against the live catalog (a rate changed while the bill was
    // held is honoured, as the reprice always intended); a
    // product the server no longer returns is kept at its held
    // price instead of dropping the line — a held bill is never
    // lost on resume. Read-only: a failed fetch just falls
    // through to the held prices.
    const liveById = new Map(productById);
    const missingIds = heldResumeMissingIds(bill.lines, liveById);
    if (missingIds.length > 0) {
      try {
        const slice = fetchCounterSlice("ids", missingIds.join(","));
        const { list } = await slice.promise;
        slice.release(false);
        for (const p of list) liveById.set(p.id, p);
      } catch {
        // The held prices below carry the bill — never lose it.
      }
    }
    // (181) Claim FIRST — before restoring a single line. The claim
    // already deleted the server row, so nothing below re-deletes it.
    if (bill.serverId) {
      const claim = await claimServerHold(bill.serverId);
      if (claim === "gone") {
        // Already resumed on another counter: drop the dead entry
        // and never restore it — restoring it would sell the same
        // held bill twice.
        const gone = heldRef.current.filter((h) => h.id !== bill.id);
        setHeld(gone);
        writeHeld(gone);
        serverHeldRef.current = serverHeldRef.current.filter(
          (k) => (k.receipt.bill as { id?: unknown }).id !== bill.id,
        );
        setNotice(
          "This held bill was already resumed on another counter — it cannot be resumed again here.",
        );
        return;
      }
      if (claim === "failed") {
        setErrorMsg(
          "Couldn't reach the server to resume this held bill — check the connection and try again. The bill is still held.",
        );
        return;
      }
    }
    // Reprice every held line against the live catalog: a price
    // changed while the bill was held is honoured. A held Price
    // override survives (the builder keeps it, like repriceLine).
    // A line whose product the server no longer returns (removed
    // or deactivated) is kept at its held price — NEVER dropped:
    // the claim above already deleted the server hold, so a
    // dropped line would lose the bill for good (the Jan 2 2027
    // owner bug, where the 240-product browse cache made live
    // products look removed). The sale transaction re-reads the
    // product server-side at completion and refuses plainly there
    // if it truly cannot be sold.
    const { lines: repriced, keptAtHeldPrice } = buildResumedHeldLines(
      bill.lines,
      liveById,
      (product, unit, l) =>
        priceForMode(product, unit, l.qty, l.rateMode ?? effectiveRate),
    );
    setLines(repriced);
    // (189) The held bill's return lines resume with it (the
    // normalize step already dropped any partial group).
    setReturnLines(bill.returnLines ?? []);
    setReturnReason(bill.returnReason ?? "");
    setReturnSaleId(bill.returnSaleId ?? null);
    setReturnBillRef(bill.returnBillRef ?? "");
    setReturnCustomerId(bill.returnCustomerId ?? null);
    setReturnSaleContext(bill.returnSaleContext ?? null);
    // (190, Candela completion T7) The held bill's coupon
    // resumes with it (older holds carry none).
    setAppliedCouponCode(bill.couponCode ?? null);
    // (Dec 2, Candela rail) The held "% Age Allowed" tick comes
    // back with its bill (older held bills resume ticked).
    // (Dec 3, % Age gate) A held bill with the tick OFF resumes
    // with its % discount cleared — the gate is re-applied on
    // resume, never carried stale.
    const resumedPercentAllowed = bill.customerDiscountAllowed ?? true;
    setCustomerDiscountAllowed(resumedPercentAllowed);
    // (Dec 3, Candela per-bill ticks) The held "Allowed" tick
    // comes back with its bill. Older held bills carry none:
    // a held credit bill (Udhaar tender / UNPAID status)
    // resumes allowed — its credit intent must not die at the
    // completion gate — otherwise the held customer's credit
    // line decides, like a fresh bill.
    const resumedCreditAllowed =
      bill.creditAllowed ??
      (bill.tender === "udhaar" || bill.paymentStatus === "unpaid"
        ? true
        : defaultBillCreditAllowed(bill.customer?.credit_limit_paisa));
    creditAllowedRef.current = resumedCreditAllowed;
    setCreditAllowed(resumedCreditAllowed);
    setCouponInput(bill.couponCode ?? "");
    setCouponNote(null);
    if (!resumedPercentAllowed && bill.discountMode === "percent") {
      setDiscountInput("");
      setDiscountMode("rupees");
    } else {
      setDiscountInput(bill.discountInput);
      setDiscountMode(bill.discountMode === "percent" ? "percent" : "rupees");
    }
    // Owner till alag rehti hai — held bill resume owner ko
    // Counter 1 ki session mein nahi le jata.
    setCounterNo(myTillCounterNo ?? bill.counterNo);
    setSelectedCustomer(bill.customer ?? null);
    // (Nov 29) A held bill with no typed name resumes on the
    // pre-filled default, like a fresh bill.
    setWalkInName(bill.walkInName?.trim() ? bill.walkInName : "Walking Customer");
    setCustomerQuery("");
    setRateMode(bill.rateMode ?? "retail");
    // (Nov 30) A resumed bill is a fresh bill on screen — the F8
    // profit readout starts hidden again.
    setRailProfitMode("hidden");
    setRailCostShown(false);
    // A tender switched off since the bill was held falls back to
    // cash rather than resuming onto a disabled method. An old
    // held Udhaar bill resumes as cash + UNPAID (the same credit
    // sale under the checkout's Payment Status) — see
    // resolveResumeTender (batch (a)). The resumed UNPAID rides
    // resumedCreditRef so openCheckout does not reset it to PAID
    // (the drive-found bug: the resume's credit intent used to die
    // on the first modal open). A held bill whose stored status is
    // UNPAID under any other tender carries the same intent.
    const heldTender = bill.tender ?? "cash";
    if (!canDo("credit_sale")) {
      // No credit_sale tick: a held credit bill resumes as a
      // plain cash bill — the credit tender/intent never arms.
      setCheckoutMethod(
        resolveResumeTender(
          heldTender === "udhaar" ? "cash" : heldTender,
          enabledCounterTenders(paymentSettings),
        ),
      );
      setCheckoutStatus("paid");
      resumedCreditRef.current = false;
    } else if (heldTender === "udhaar") {
      setCheckoutMethod("cash");
      setCheckoutStatus("unpaid");
      resumedCreditRef.current = true;
    } else {
      setCheckoutMethod(
        resolveResumeTender(heldTender, enabledCounterTenders(paymentSettings)),
      );
      setCheckoutStatus(bill.paymentStatus ?? "paid");
      resumedCreditRef.current = bill.paymentStatus === "unpaid";
    }
    setReceivedRupees(bill.givenRupees ?? "");
    // (173, Candela C5) The held bill's new fields resume with it.
    setSalespersonId(bill.salespersonId ?? null);
    setPaymentBankId(bill.paymentBankId ?? null);
    setSalesperson(bill.salesperson ?? "");
    setAdditionalNote(bill.additionalNote ?? "");
    setReceiptAdjustmentInput(bill.receiptAdjustmentInput ?? "");
    setReceiptAdjustmentNote(bill.receiptAdjustmentNote ?? "");
    setReceiptType(bill.receiptType ?? "primary");
    setReceiptCopies(bill.receiptCopies ?? 1);
    setPrintStickers(bill.printStickers ?? false);
    const next = heldRef.current.filter((h) => h.id !== bill.id);
    setHeld(next);
    writeHeld(next);
    // (179) Remove from the synchronous server-hold ref at once —
    // a merge running before the next render must not resurrect
    // this hold (heldRef lags the same way the hold path did).
    // The server row is already gone — the claim above deleted it.
    serverHeldRef.current = serverHeldRef.current.filter(
      (k) => (k.receipt.bill as { id?: unknown }).id !== bill.id,
    );
    if (keptAtHeldPrice > 0) {
      setNotice(
        `Held bill resumed — ${keptAtHeldPrice} line${keptAtHeldPrice === 1 ? "" : "s"} kept at the held price because the product is no longer in the catalog. Nothing was dropped.`,
      );
    } else {
      // The held-bill banner must disappear at once when the bill
      // is resumed (owner report Nov 22) — otherwise it lingers
      // over the resumed bill as a stale banner.
      setNotice(null);
    }
    // (owner Dec 22, 2026) The retrieved bill will take the
    // next invoice number when it completes — re-read it exact
    // for this branch + counter (it may have been held on
    // another counter).
    void refreshNextInvoiceRef.current();
  };

  const discardHeld = async (bill: HeldBill) => {
    if (!canDo("hold_bills")) return;
    // (181) Claim first, like resume: the DELETE is what removes
    // the server row. "gone" is fine — the hold is already gone,
    // which is what discarding wanted. A failed claim refuses and
    // keeps the entry listed: dropping it locally without the claim
    // would let the next sync resurrect it from the server row.
    if (bill.serverId) {
      const claim = await claimServerHold(bill.serverId);
      if (claim === "failed") {
        setErrorMsg(
          "Couldn't reach the server to discard this held bill — check the connection and try again.",
        );
        return;
      }
    }
    const next = heldRef.current.filter((h) => h.id !== bill.id);
    setHeld(next);
    writeHeld(next);
    // (179) Same synchronous removal as resumeHeld: no merge may
    // resurrect a hold discarded while a sync was in flight.
    // The server row is already gone — the claim above deleted it.
    serverHeldRef.current = serverHeldRef.current.filter(
      (k) => (k.receipt.bill as { id?: unknown }).id !== bill.id,
    );
    // Same as resume: discarding the bill must clear the
    // held-bill banner at once (owner report Nov 22).
    setNotice(null);
  };

  // `overrides` (batch (b)): the one-tap "Put on credit" path
  // completes as Udhaar/UNPAID WITHOUT first moving the rail's
  // tender/status state (a setState-then-complete would read the
  // stale tender — the KKR R58 lesson, "no setState-timing trick").
  // The override drives the paymentStatus field, the partial
  // amount and the given-amount rule below, exactly as the state
  // would have; the server re-validates everything either way.
  const billBody = (
    payment: Record<string, unknown>,
    approvalPassword?: string,
    clientRef?: string,
    overrides?: {
      method?: CounterTender;
      paymentStatus?: CheckoutPaymentStatus;
      saleDate?: string;
    },
  ) => {
    const bodyStatus = overrides?.paymentStatus ?? effectiveCheckoutStatus;
    const bodyMethod = overrides?.method ?? checkoutMethod;
    return {
    ...(clientRef ? { clientRef } : {}),
    // (Dec 3, owner order) Only the POSITIVE lines are sale
    // items — the negative-qty lines ride as the billReturns
    // group below (the sale stores positive lines only, the
    // 189 shape).
    items: lines
      .filter((l) => l.qty > 0)
      .map((l) => ({
        productId: l.productId,
        ...(l.unitId ? { unitId: l.unitId } : {}),
        qty: l.qty,
        // Per-line checkout overrides (145): only sent when set — a
        // 0 Dis% and a null Price are the defaults the server assumes.
        ...(l.discountPercent > 0 ? { discountPercent: l.discountPercent } : {}),
        ...(l.priceOverridePaisa !== null ? { unitPricePaisa: l.priceOverridePaisa } : {}),
        // (188, Candela D3/I3) The line's own salesperson, only
        // when picked — absent = bill-level default server-side.
        ...(l.salespersonId ? { salespersonId: l.salespersonId } : {}),
        rateType: l.rateMode ?? effectiveRate,
      })),
    // (Dec 3) The negative-qty return lines: product, unit, the
    // returned quantity (positive), the line's own rate (its
    // Price override when set, else the line price) and its
    // Dis% — a Not For Discount line sends no percent, the same
    // force lineMoney applies. The server re-gates the rate
    // against the catalog and recomputes every figure.
    // (owner Dec 6 ~17:18) The rate rides NET of the item's
    // Default Discount — what the customer actually paid for
    // one piece, the no-bill return popup's own starting rate
    // and the return store's default-rate resolution — so the
    // stored refund is the net figure and the default never
    // trips the price-edit gates. A Not For Discount line keeps
    // its full rate (schemes never see it).
    ...(hasBillReturns
      ? {
          billReturns: {
            reason: "Counter return — negative quantity line",
            lines: lines
              .filter((l) => l.qty < 0)
              .map((l) => ({
                productId: l.productId,
                ...(l.unitId ? { unitId: l.unitId } : {}),
                qty: Math.abs(l.qty),
                ratePaisa:
                  productById.get(l.productId)?.not_for_discount === true ||
                  (l.rateMode ?? effectiveRate) === "wholesale"
                    ? (l.priceOverridePaisa ?? l.unitPricePaisa)
                    : netUnitPriceAfterDefaultDiscount(
                        l.priceOverridePaisa ?? l.unitPricePaisa,
                        defaultDiscountValueFromPayload(
                          productById.get(l.productId)?.default_discount,
                        ),
                        (() => {
                          const u = productById
                            .get(l.productId)
                            ?.units.find((x) => x.id === l.unitId);
                          return u ? Number(u.factor_to_base) : 1;
                        })(),
                      ),
                ...(l.discountPercent > 0 &&
                productById.get(l.productId)?.not_for_discount !== true
                  ? { discountPercent: l.discountPercent }
                  : {}),
              })),
          },
        }
      : {}),
    payment,
    discountPaisa,
    counterNo: tillCounterNo,
    ...(branchId ? { branchId } : {}),
    ...(selectedCustomer ? { customerId: selectedCustomer.id } : {}),
    // (182) Typed walk-in name — sent only for a no-customer bill;
    // with a customer attached their own name is the identity.
    ...(!selectedCustomer && walkInName.trim()
      ? { walkInName: walkInName.trim() }
      : {}),
    // (Nov 30: Auto removed.) The toggle's mode is always sent;
    // the server applies an explicit rateType verbatim, exactly
    // as the preview priced the lines.
    rateType: rateMode as RateType,
    ...(approvalPassword ? { approvalPassword } : {}),
    ...(redeemPaisa > 0 ? { loyaltyRedeemPoints: Math.min(redeemPointsNum, redeemableMax) } : {}),
    // (190, Candela completion T7) The applied gift-coupon code —
    // only the code rides; the server re-evaluates it against
    // the resolved bill and stores its portion of the discount.
    ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}),
    // (Dec 2, Candela rail) "% Age Allowed" unticked — sent only
    // when off (absent = percentages apply, as before). The
    // store gates its own resolved customer percent with the
    // same helper. (Dec 3, % Age gate) The discount mode — and,
    // in percent mode, the typed percent — ride along so the
    // store re-gates the Receipt Disc % the same way.
    ...(customerDiscountAllowed ? {} : { applyCustomerDiscount: false }),
    billDiscountMode: discountMode,
    ...(discountMode === "percent" && billDiscountValue !== null
      ? { billDiscountPercent: billDiscountValue }
      : {}),
    // Checkout fields (145): Payment Status (paid/unpaid/partial),
    // the amount received for a partial payment, the sales person,
    // the note and the sale date. The server re-validates every one
    // of them — the modal is never trusted on money.
    paymentStatus: bodyStatus,
    ...(bodyStatus === "partial" && receivedPaisa !== null
      ? { amountReceivedPaisa: receivedPaisa }
      : {}),
    ...(salesperson.trim() ? { salespersonName: salesperson.trim() } : {}),
    ...(checkoutNote.trim() ? { note: checkoutNote.trim() } : {}),
    saleDate: overrides?.saleDate ?? saleDate,
    // (173, Candela C5) The new counter fields. The salesperson
    // master id wins over a bare typed name; the adjustment is
    // the rail's signed amount (0 = none, so nothing is sent);
    // receipt type / copies are sent only off their defaults.
    ...(salespersonId ? { salespersonId } : {}),
    // (175, Candela C6) Bank capture — the single tender's bank
    // (never on an UNPAID sale, which posts as credit), and the
    // split legs with their own banks. The server re-validates
    // every bank id against the tenant's active banks.
    // (batch (b) rebase) The bank gate reads bodyStatus — the
    // effective status INCLUDING an override — so a Put-on-credit
    // tap never sends a bank even when the rail tender is a
    // banked one; the split legs are likewise never sent with an
    // override (an override is never a split).
    // (Dec 9, 2026) Only a banked tender carries a bank — the
    // silent default must never stamp a bank onto a cash bill.
    ...(bodyStatus !== "unpaid" &&
    BANKED_TENDERS.includes(bodyMethod) &&
    effectivePaymentBankId
      ? { paymentBankId: effectivePaymentBankId }
      : {}),
    // (Dec 3, rail split) The rail's legs, exactly as validated
    // — they sum to the NET payable on a mixed bill (189). Sent
    // only with no override (an override is never a split).
    ...(splitOpen && bodyStatus === "paid" && railSplit.ok
      ? {
          splitLegs: railSplit.legs.map((leg) => ({
            method: leg.method,
            amountPaisa: leg.amountPaisa,
            ...(leg.paymentBankId
              ? { paymentBankId: leg.paymentBankId }
              : {}),
          })),
        }
      : {}),
    // (189, Candela completion T6) The returns group: return
    // lines from ONE completed bill riding this sale. The
    // server re-derives the refund from the stored figures —
    // the counter sends only which lines and how much.
    ...(returnLines.length > 0 && returnSaleId
      ? {
          returns: {
            saleId: returnSaleId,
            reason: returnReason,
            lines: returnLines.map((l) => ({
              saleItemId: l.saleItemId,
              qty: l.qty,
            })),
          },
        }
      : {}),
    ...(additionalNote.trim() ? { additionalNote: additionalNote.trim() } : {}),
    ...(receiptAdjustmentPaisa !== 0
      ? {
          receiptAdjustmentPaisa,
          ...(receiptAdjustmentNote.trim()
            ? { receiptAdjustmentNote: receiptAdjustmentNote.trim() }
            : {}),
        }
      : {}),
    ...(receiptType === "duplicate" ? { receiptType } : {}),
    ...(receiptCopies !== 1 ? { receiptCopies } : {}),
    };
  };

  const afterSale = async (
    message: string,
    receipt?: RetailReceiptData,
    sale?: { kind: "paid" | "partial" | "credit"; givenPaisa: number },
    // (speed Dec 18) The completed sale row shaped from the POST
    // response, prepended to Recent Bills locally — no refetch.
    completedSale?: SaleRow,
  ) => {
    // The bill landed (or queued offline with this key) — the
    // next bill mints a fresh idempotency key.
    pendingClientRef.current = null;
    // (owner Dec 22, 2026) The sale consumed an invoice number
    // (a mixed/bill return rides the same sale row) — re-read
    // the exact next number for the fresh bill.
    void refreshNextInvoiceRef.current();
    // Direct print (Nov 2026): with Print ticked, the receipt
    // goes out SILENTLY first; only a failed or unavailable
    // silent send arms the browser dialog. Unticked = no print
    // attempt at all. The receipt content and the sale itself are
    // untouched; the outcome rides on the notice so the cashier can
    // see where the receipt went. (Dec 3, Cards shortcut parity:
    // both views honour the Print tick / F12 — Cards previously
    // never printed here, so its F12 flipped an invisible state.)
    // End must feel instant (owner Dec 15: 5-10s slow): printing
    // runs in the BACKGROUND — the bill clears and focus returns
    // to search immediately, the slip prints alongside punching
    // the next bill. Print outcome appends to the notice when done.
    const printInBackground = async (): Promise<string> => {
      let printSuffix = "";
      if (!receipt) return printSuffix;
      if (printReceipt) {
        const sentTo = await tryDirectPrint(
          retailReceiptToReceiptData(receipt),
          false,
        );
        if (sentTo) {
          printSuffix = ` Receipt sent to ${sentTo}.`;
        } else {
          printSuffix =
            " Printer not connected — slip not printed. Connect the printer and use Print Last.";
          setLastReceipt({ ...receipt });
        }
      }
      // (173, Candela C5) Stickers with receipt — a label sheet
      // for the sold lines (one per unit, capped at 24).
      // (237, owner Dec 14) With a Label printer configured the
      // sheet goes silently to it (QZ HTML — barcode bars stay
      // real); otherwise the browser print iframe as before.
      // Online sales only — an offline-queued sale's receipt
      // already opens the browser dialog, and a second sheet
      // would stack on it; reprint those labels from the stock
      // labels page instead. The lines are read BEFORE the bill
      // clears below.
      if (printStickers) {
        const labels = buildStickerLabels(lines, productById);
        if (labels.length > 0) {
          const sentTo = await sendRetailHtmlDirect({
            printer: labelPrinter,
            html: retailStickersHtml(labels),
            role: "label",
          });
          if (sentTo) {
            printSuffix += ` Stickers sent to ${sentTo}.`;
          } else {
            printSuffix += " Label printer not connected — stickers not printed.";
          }
        }
      }
      return printSuffix;
    };
    if (receipt) setLastReceipt(receipt);
    setNotice(message);
    void printInBackground().then((suffix) => {
      if (suffix) {
        setNotice((prev) => (prev === message ? prev + suffix : prev));
      }
    }).catch(() => {});
    publishDisplayRef.current?.("completed");
    // (Dec 8, 2026 — Asan voice) Speak the completed sale on this
    // device: bill number + net total, in the device's announcement
    // language (AvatarCompanion listens). Fire-and-forget — a
    // missing listener or a TTS failure can never touch the sale.
    // A credit bill is announced as on credit, never as paid.
    if (receipt) {
      try {
        window.dispatchEvent(
          new CustomEvent<RetailSaleCompletedDetail>(
            RETAIL_SALE_COMPLETED_EVENT,
            {
              detail: {
                billNo: receipt.billRef,
                totalPaisa: receipt.totalPaisa,
                kind: sale?.kind ?? "paid",
                givenPaisa: sale?.givenPaisa ?? receipt.totalPaisa,
              },
            },
          ),
        );
      } catch {
        /* voice is best-effort */
      }
    }
    setLines([]);
    punchApprovedNegativeRef.current.clear();
    // (189) The completed bill's return lines go with it — the
    // next bill starts with no returns.
    setReturnLines([]);
    setReturnReason("");
    setReturnSaleId(null);
    setReturnBillRef("");
    setReturnCustomerId(null);
    setReturnSaleContext(null);
    // (Dec 3 ~03:50, owner) The next fresh bill starts on the
    // default Walking Customer — a completed bill's customer
    // never stays attached (his screenshot: ALI + Credit armed
    // on the empty bill after his credit sale). The detach also
    // returns the rate to Retail, the per-bill ticks to their
    // defaults (Allowed OFF, % Age ticked) and the tender to
    // Cash. The F8 profit readout hides again below.
    clearCustomer();
    setRailProfitMode("hidden");
    setRailCostShown(false);
    // (Nov 29) The next fresh bill starts with the walk-in
    // field pre-filled again.
    setWalkInName("Walking Customer");
    setDiscountInput("");
    // (190, Candela completion T7) The coupon is bill content — it
    // clears with the bill, like clearBill (a paid bill's coupon
    // must never discount the next customer's sale).
    setCouponInput("");
    setAppliedCouponCode(null);
    setCouponNote(null);
    setRedeemPoints("");
    setCreditPin("");
    setCreditApprovalNeeded(false);
    setCheckoutNote("");
    setReceivedRupees("");
    setShowProfit(false);
    // (173, Candela C5) The new bill fields reset with the bill —
    // a salesperson, adjustment or receipt choice must never leak
    // into the next customer's sale. The receipt type resets to
    // Primary; copies back to 1.
    // (187, Candela completion T4) The picker lands on the
    // tenant's default salesperson instead of blank.
    applyDefaultSalesperson();
    setPaymentBankId(null);
    setSplitAmounts({});
    setSplitBanks({});
    setSplitError(null);
    setSplitOpen(false);
    setAdditionalNote("");
    setReceiptAdjustmentInput("");
    setReceiptAdjustmentNote("");
    setReceiptType("primary");
    setReceiptCopies(1);
    setPrintStickers(false);
    setModalError(null);
    setCheckoutOpen(false);
    // A finished split must not leak into the next bill: the
    // rail split section closes with the sale. Same for a
    // resumed-credit intent.
    setSplitOpen(false);
    resumedCreditRef.current = false;
    // (speed Dec 18) No per-sale counter refetch. The old
    // catalog + recent reload after every bill re-downloaded
    // the browse catalog + settings, and load() with no branch
    // args previewed the SERVER-default branch — on a switched
    // branch that overwrote this branch's stock/price preview
    // with the other branch's (no-mix). Instead: the completed
    // sale from the POST response goes straight onto Recent
    // Bills (deduped by id, so an idempotent resubmit never
    // doubles the row), and cached stock_qty drops locally for
    // the sold lines (preview only). Prices/settings refresh on
    // reload, branch/counter switch or the header refresh; a
    // search/scan slice always carries fresh price/stock.
    if (completedSale) {
      setRecentSales((prev) =>
        [completedSale, ...prev.filter((s) => s.id !== completedSale.id)].slice(0, 10),
      );
    }
    {
      const deltas = new Map<string, number>();
      const addDelta = (productId: string, unitId: string | null, qty: number) => {
        const p = productCacheRef.current.get(productId);
        const factor = unitId
          ? Number(p?.units.find((u) => u.id === unitId)?.factor_to_base ?? 1)
          : 1;
        deltas.set(productId, (deltas.get(productId) ?? 0) + qty * factor);
      };
      for (const l of lines) addDelta(l.productId, l.unitId, l.qty);
      for (const f of schemeEval?.freeLines ?? []) {
        addDelta(f.productId, f.unitId, f.qty);
      }
      applyLocalStockDelta(deltas);
    }
    if (classicModeRef.current) classicEntryRef.current?.focus();
    else searchRef.current?.focus();
  };

  /** Queue the current bill in the offline outbox (Wave 3 j1) and
   *  hand the customer an offline-marked receipt. The bill clears
   *  and selling continues against the loaded catalog snapshot.
   *  Documented scope limits (lib/retail-offline.ts): loyalty
   *  redemption and PIN-approved credit cannot queue — they need
   *  the live server — so those bills stay on screen with a clear
   *  message instead of queueing dishonestly. */
  const queueOfflineSale = async (
    body: Record<string, unknown>,
    clientRef: string,
    paymentMethod: string,
  ): Promise<boolean> => {
    if (redeemPaisa > 0) {
      setErrorMsg(
        "Loyalty point redemption needs a connection. Remove the redemption to save this bill offline, or reconnect.",
      );
      return false;
    }
    if (body.approvalPassword) {
      setErrorMsg(
        "Password-approved credit sales cannot be saved offline. Reconnect to complete this sale.",
      );
      return false;
    }
    // (Dec 3) The offline preview's sale lines are the POSITIVE
    // lines only — the negative-qty lines ride as return lines
    // below (the queued body already carries billReturns; the
    // server re-derives the exact figures at sync).
    const previewLinesWithIndex = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.qty > 0)
      .map(({ l, i }) => ({
        sourceIndex: i,
        name: l.name,
        unitName: l.unitName,
        qty: l.qty,
        unitPricePaisa: l.unitPricePaisa,
        lineTotalPaisa: lineMoney[i]?.totalPaisa ?? computeLineTotalPaisa(l.unitPricePaisa, l.qty),
        // (188) The line's own SP Code on the offline slip — the
        // code when set, else the salesperson's name.
        salespersonCode: l.salespersonId
          ? (salespersons.find((s) => s.id === l.salespersonId)?.code ??
            salespersons.find((s) => s.id === l.salespersonId)?.name ??
            null)
          : null,
      }));
    const previewLines = previewLinesWithIndex.map(
      ({ sourceIndex: _sourceIndex, ...line }) => line,
    );
    // (Dec 3) The typed negative-qty lines on the offline slip —
    // negative lines, the return slip's convention, at the
    // line's own figures (lineMoney already nets the Dis%).
    // (owner Dec 6 ~17:18) Fully net: the Default-Discount
    // saving adds back to the negative total, so the queued
    // slip's return line reads −440, the figure the server
    // stores at sync.
    const negPreviewLines = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.qty < 0)
      .map(({ l, i }) => ({
        name: `${l.name} (Return)`,
        unitName: l.unitName,
        qty: l.qty,
        unitPricePaisa: l.unitPricePaisa,
        lineTotalPaisa:
          (lineMoney[i]?.totalPaisa ??
            computeLineTotalPaisa(l.unitPricePaisa, l.qty)) +
          negLineSavingsPaisa[i],
        salespersonCode: null as string | null,
      }));
    // (189) The return lines ride the offline preview as
    // negative lines (the return slip's convention) so the
    // queued bill's slip shows them; the queued body already
    // carries the returns group, and the server re-derives the
    // exact refund at sync. The per-line amounts come from the
    // same estimate the rail showed.
    const returnPreviewLines = returnLines.map((l) => {
      const est = returnEstimate?.lines.find(
        (r) => r.saleItemId === l.saleItemId,
      );
      return {
        name: `${l.name} (Return)`,
        unitName: l.unitName,
        qty: -l.qty,
        unitPricePaisa: l.unitPricePaisa,
        lineTotalPaisa: -(est?.amountPaisa ?? 0),
        salespersonCode: null as string | null,
      };
    });
    // The amount in hand rides on the queued body itself (the
    // payment's givenPaisa) — cash only; exact-charge methods and
    // credit take nothing in hand.
    const bodyPayment = (body.payment ?? {}) as { givenPaisa?: number };
    const bodySplitLegs = Array.isArray(body.splitLegs)
      ? (body.splitLegs as { method: string; amountPaisa: number }[])
      : [];
    const splitGivenPaisa = bodySplitLegs
      .filter((leg) => leg.method !== "credit")
      .reduce((sum, leg) => sum + leg.amountPaisa, 0);
    const splitCreditPaisa = bodySplitLegs
      .filter((leg) => leg.method === "credit")
      .reduce((sum, leg) => sum + leg.amountPaisa, 0);
    const given =
      paymentMethod === "split"
        ? splitGivenPaisa
        : paymentMethod === "cash"
          ? (bodyPayment.givenPaisa ?? 0)
          : paymentMethod === "credit"
            ? 0
            : netPayable;
    const offlineCreditPaisa =
      body.paymentStatus === "unpaid" || paymentMethod === "credit"
        ? netPayable
        : body.paymentStatus === "partial"
          ? Math.max(netPayable - given, 0)
          : splitCreditPaisa;
    const op: RetailOfflineSaleOp = {
      clientRef,
      kind: "retail_offline_sale",
      queuedAt: new Date().toISOString(),
      soldAt: new Date().toISOString(),
      // C7: stamp who punched it — the drain may run under a
      // different login, the bill must stay on this till.
      cashierUserId: myUserId,
      counterNo: tillCounterNo,
      saleDate:
        typeof body.saleDate === "string" ? body.saleDate : saleDate,
      body,
      preview: {
        // (189) The queued bill settles the net payable.
        totalPaisa: netPayable,
        discountPaisa: totalDiscountPaisa + schemeDiscountPaisa + customerDiscountPaisa + couponDiscountPaisa + redeemPaisa,
        paymentMethod,
        givenPaisa: given,
        changePaisa: paymentMethod === "cash" ? Math.max(given - netPayable, 0) : 0,
        customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
        counterNo: tillCounterNo,
        lines: [...previewLines, ...returnPreviewLines, ...negPreviewLines],
      },
    };
    await retailOutbox.enqueue(op);
    await refreshOutbox();
    // The offline receipt shapes from the same figures the server
    // will store: the subtotal is the sum of the lines' GROSSES
    // (the 037 identity) and the discount carries every discount,
    // per-line Dis% included — while each printed line shows its
    // NET total, what the customer actually pays for it.
    const receipt = shapeRetailReceipt(
      {
        id: clientRef,
        counter_no: tillCounterNo,
        payment_method: paymentMethod,
        subtotal_paisa: subtotal,
        discount_paisa: op.preview.discountPaisa,
        total_paisa: total,
        given_paisa: given,
        change_paisa: op.preview.changePaisa,
        payment_status:
          typeof body.paymentStatus === "string"
            ? body.paymentStatus
            : "paid",
        amount_received_paisa: given,
        ...(selectedCustomer &&
        (offlineCreditPaisa > 0 || creditReversedEstimate > 0)
          ? {
              credit_outstanding_paisa: Math.max(
                (selectedCustomer.khata_balance_paisa ?? 0) -
                  creditReversedEstimate +
                  offlineCreditPaisa,
                0,
              ),
            }
          : {}),
        created_at: op.soldAt,
        tax_paisa: gst.enabled ? taxPreview.tax_paisa : 0,
        tax_rate_percent: gst.enabled ? gst.ratePercent : 0,
        tax_inclusive: gst.inclusive,
        tax_authority: gst.authority,
        // (173, Candela C5) The new bill fields ride the offline
        // receipt too — the shaped receipt is what the customer
        // holds while the sale is still queued. The salesperson
        // snapshot is the picked master's name (or the bare typed
        // name when no master row is picked).
        ...(() => {
          const spName =
            salespersons.find((s) => s.id === salespersonId)?.name ??
            (salesperson.trim() ? salesperson.trim() : null);
          return spName ? { salesperson_name: spName } : {};
        })(),
        ...(checkoutNote.trim() ? { note: checkoutNote.trim() } : {}),
        ...(additionalNote.trim() ? { additional_note: additionalNote.trim() } : {}),
        ...(receiptAdjustmentPaisa !== 0
          ? {
              receipt_adjustment_paisa: receiptAdjustmentPaisa,
              ...(receiptAdjustmentNote.trim()
                ? { receipt_adjustment_note: receiptAdjustmentNote.trim() }
                : {}),
            }
          : {}),
        ...(receiptType === "duplicate" ? { receipt_type: receiptType } : {}),
        ...(receiptCopies !== 1 ? { receipt_copies: receiptCopies } : {}),
        // (189) The mixed figures ride the offline slip: the
        // shaper derives the net payable + the return lines
        // from them, exactly as it does for a synced sale.
        ...(returnLines.length > 0 || hasBillReturns
          ? {
              return_total_paisa: returnTotalEstimate,
              return_offset_paisa: returnCreditEstimate,
              mixed_returns: [
                {
                  return_no: null,
                  reason:
                    returnLines.length > 0
                      ? returnReason
                      : "Counter return — negative quantity line",
                  total_paisa: returnTotalEstimate,
                  refund_paisa: cashRefundEstimate,
                  credit_reversed_paisa: creditReversedEstimate,
                  netted_paisa: returnCreditEstimate - cashRefundEstimate,
                  original_bill_ref: returnBillRef || null,
                  items: [
                    ...returnLines.map((l) => {
                      const est = returnEstimate?.lines.find(
                        (r) => r.saleItemId === l.saleItemId,
                      );
                      return {
                        sale_item_id: l.saleItemId,
                        qty: l.qty,
                        amount_paisa: est?.amountPaisa ?? 0,
                        product_name: l.name,
                        unit_name: l.unitName,
                        unit_price_paisa: l.unitPricePaisa,
                      };
                    }),
                    // (Dec 3) The typed negative-qty lines — no
                    // original sale item; the shaper reads the
                    // name / unit / rate snapshots, exactly as
                    // fetchRetailSale returns them after sync.
                    // (owner Dec 6 ~17:18) The rate + amount ride
                    // NET of the Default Discount — the same
                    // figures the return record stores at sync
                    // (the wire's net rate), so the queued slip
                    // and the synced reprint agree.
                    ...lines
                      .map((l, i) => ({ l, i }))
                      .filter(({ l }) => l.qty < 0)
                      .map(({ l, i }) => ({
                        qty: Math.abs(l.qty),
                        amount_paisa:
                          Math.abs(lineMoney[i]?.totalPaisa ?? 0) -
                          negLineSavingsPaisa[i],
                        product_name: l.name,
                        unit_name: l.unitName,
                        unit_price_paisa:
                          productById.get(l.productId)?.not_for_discount ===
                            true ||
                          (l.rateMode ?? effectiveRate) === "wholesale"
                            ? l.unitPricePaisa
                            : netUnitPriceAfterDefaultDiscount(
                                l.priceOverridePaisa ?? l.unitPricePaisa,
                                defaultDiscountValueFromPayload(
                                  productById.get(l.productId)
                                    ?.default_discount,
                                ),
                                (() => {
                                  const u = productById
                                    .get(l.productId)
                                    ?.units.find((x) => x.id === l.unitId);
                                  return u ? Number(u.factor_to_base) : 1;
                                })(),
                              ),
                      })),
                  ],
                },
              ],
            }
          : {}),
        // (Dec 2) The offline slip names the scheme savings too —
        // the counter's own evaluation, the same figures the
        // server will store on sync.
        schemes_applied: (schemeEval?.applications ?? []).map((a) => ({
          scheme_id: a.schemeId,
          scheme_name: a.schemeName,
          discount_paisa: a.discountPaisa + a.freeValuePaisa,
          free_value_paisa: a.freeValuePaisa,
        })),
        // (Dec 3, rail split) The offline slip shows the split
        // breakdown too — the same legs the queued body carries.
        ...((body as { splitLegs?: unknown }).splitLegs
          ? { split_legs: (body as { splitLegs?: unknown }).splitLegs }
          : {}),
        items: previewLinesWithIndex.map((l) => ({
          product_name: l.name,
          unit_name: l.unitName,
          qty: l.qty,
          unit_price_paisa: l.unitPricePaisa,
          line_total_paisa: l.lineTotalPaisa,
          // (194, owner Dec 3) The offline slip's DISC. column:
          // the counter's own manual + scheme figures — the
          // same ones the server stores on sync. The source index
          // keeps them on their own line when a return line sits
          // before it in the bill.
          discount_paisa: lineMoney[l.sourceIndex]?.discountPaisa ?? 0,
          scheme_discount_paisa:
            lineSchemeDiscountsPaisa[l.sourceIndex] ?? 0,
          // (188) The line's own SP Code on the offline slip.
          salesperson_code: l.salespersonCode ?? null,
        })).concat(
          // (Dec 9) Free units print on the offline slip too,
          // exactly as the server appends them at sync.
          (schemeEval?.freeLines ?? []).map((f) => ({
            product_name: `${lines.find((l) => l.productId === f.productId)?.name ?? "Item"} (Free — ${f.schemeName})`,
            unit_name: null,
            qty: f.qty,
            unit_price_paisa: 0,
            line_total_paisa: 0,
            discount_paisa: 0,
            scheme_discount_paisa: 0,
            salesperson_code: null,
          })),
        ),
      },
      {
        tenantName: shopName,
        branchName: branches.find((b) => b.id === branchId)?.name ?? null,
        branchAddress:
          branches.find((b) => b.id === branchId)?.address ?? null,
        branchPhone: branches.find((b) => b.id === branchId)?.phone ?? null,
        cashierName,
        customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
        offlineQueued: true,
        receiptSettings,
      },
    );
    setLastReceipt(receipt);
    publishDisplayRef.current?.("completed");
    setLines([]);
    punchApprovedNegativeRef.current.clear();
    // (189) Same return-lines reset as afterSale.
    setReturnLines([]);
    setReturnReason("");
    setReturnSaleId(null);
    setReturnBillRef("");
    setReturnCustomerId(null);
    setReturnSaleContext(null);
    // (Dec 3 ~03:50, owner) Same fresh-bill detach as afterSale:
    // the queued bill's customer never stays attached to the
    // next bill. The F8 profit readout hides again below.
    clearCustomer();
    setRailProfitMode("hidden");
    setRailCostShown(false);
    setDiscountInput("");
    // (190, Candela completion T7) Same coupon reset as afterSale.
    setCouponInput("");
    setAppliedCouponCode(null);
    setCouponNote(null);
    setRedeemPoints("");
    setCreditPin("");
    setCreditApprovalNeeded(false);
    setCheckoutNote("");
    setReceivedRupees("");
    setShowProfit(false);
    // (173, Candela C5) Same reset as afterSale — the queued bill's
    // salesperson / adjustment / receipt choices must not leak.
    // (187, Candela completion T4) Default salesperson, as above.
    applyDefaultSalesperson();
    setPaymentBankId(null);
    setSplitAmounts({});
    setSplitBanks({});
    setSplitError(null);
    setSplitOpen(false);
    setAdditionalNote("");
    setReceiptAdjustmentInput("");
    setReceiptAdjustmentNote("");
    setReceiptType("primary");
    setReceiptCopies(1);
    setPrintStickers(false);
    setModalError(null);
    setCheckoutOpen(false);
    // No "Saved offline" line (owner Dec 18, 2026): End prints
    // the slip only, sync stays in the background.
    // The queued bill owns this idempotency key — next bill mints
    // a fresh one (audit Dec 15 duplicate guard).
    pendingClientRef.current = null;
    searchRef.current?.focus();
    return true;
  };

  // Checkout completion (145): the modal's "Complete Sale - F8".
  // One path for every payment status — PAID, UNPAID (whole total
  // on credit, stored as method 'credit') and PARTIAL (cash only,
  // remainder on credit). The modal's validation already ran; the
  // server re-validates everything and stays the authority. A 409
  // from the credit-limit check keeps the modal open on the
  // supervisor-PIN box; a 5xx / network failure queues the bill
  // offline (the client_ref makes that safe — if the sale did land,
  // sync sees a duplicate).
  // Outcome of a completion attempt (batch (b)): the modal only
  // needs the fire-and-forget call, but the one-tap "Put on credit"
  // path must know a 409 happened so it can open the checkout modal
  // on the supervisor-PIN box instead of leaving the cashier with
  // a failed tap and no next step.
  type CompleteSaleResult =
    | "completed"
    | "queued-offline"
    | "needs-credit-approval"
    // (187, Candela completion T4) Warn-mode negative stock: the
    // confirm popup is open; "Sell anyway" replays the completion.
    | "needs-negative-stock-confirm"
    | "failed";
  const completeCheckoutSale = async (
    approvalPassword?: string,
    overrides?: {
      method?: CounterTender;
      paymentStatus?: CheckoutPaymentStatus;
      receivedPaisa?: number;
      saleDate?: string;
    },
    opts?: { fromRail?: boolean },
  ): Promise<CompleteSaleResult> => {
    // Direct completions (batch (b) Put on credit, Nov 27 rail
    // Cash, Dec 3 rail split) run with the modal closed, so a
    // modal-only error would be invisible — surface it in the
    // counter banner too.
    const reportError = (message: string) => {
      setModalError(message);
      if (overrides || opts?.fromRail) setErrorMsg(message);
    };
    // (Dec 3, owner order) One kind of return per bill: T6 lines
    // from a completed bill and typed negative-qty lines never
    // ride together (the server refuses the same body) — say so
    // plainly instead of sending a bill that cannot settle.
    if (returnLines.length > 0 && hasBillReturns) {
      reportError(
        "This bill has two kinds of return lines. Remove one kind of return first.",
      );
      return "failed";
    }
    // (173, Candela C5) A garbage adjustment input must never pay
    // the un-adjusted total — refuse it plainly in the modal. (A
    // negative adjustment that would make the payable negative is
    // refused by the server's 400; the modal's validation below
    // already refuses a non-positive total.)
    if (parseReceiptAdjustmentPaisa(receiptAdjustmentInput) === null) {
      reportError(
        "Enter the receipt adjustment as a number, like -50 or 25.",
      );
      return "failed";
    }
    // Rail split (Dec 3) has its own Complete rule — the typed
    // legs must sum to the net payable, change 0. The split
    // posts method "split" with the legs (stored per-tender;
    // the server derives given = the non-credit legs and posts
    // any Credit leg to the khata). An override (batch (b) Put
    // on credit) is never a split: it settles the whole bill on
    // credit in one method.
    const inSplitMode = splitOpen && !overrides;
    const effStatus: CheckoutPaymentStatus = inSplitMode
      ? "paid"
      : (overrides?.paymentStatus ?? effectiveCheckoutStatus);
    const effMethod: CounterTender = overrides?.method ?? checkoutMethod;
    const effReceivedPaisa = overrides?.receivedPaisa ?? receivedPaisa;
    // (Dec 3, Candela per-bill ticks) The final credit gate: an
    // UNPAID completion IS a credit sale, and it needs the
    // bill's "Allowed" tick — every credit path (rail Credit
    // mode, modal UNPAID, resumed credit) funnels through
    // here. The server's limit + supervisor-PIN rules still
    // guard the sale itself when the tick is ON.
    if (
      (effStatus === "unpaid" || effStatus === "partial") &&
      !creditAllowedRef.current
    ) {
      reportError("Credit is not allowed on this bill — tick Allowed first.");
      return "failed";
    }
    // (Audit fix, Dec 6, 2026) The refused-Credit-pick gate: the
    // cashier picked Credit, the pick was refused (Allowed OFF),
    // and the tender silently stayed Cash — completing now would
    // record a CASH sale the cashier may believe went on credit.
    // Refuse this one attempt with the plain notice (bill stays
    // open, nothing posted) and clear the flag, so a deliberate
    // second Pay takes payment another way. Every pay path —
    // End, the Cash button, the modal's Complete, split — funnels
    // through here, so this one gate covers them all.
    if (
      refusedCreditPickBlocksPay({
        creditPickRefused: creditPickRefusedRef.current,
        creditAllowed: creditAllowedRef.current,
        paymentStatus: effStatus,
      })
    ) {
      creditPickRefusedRef.current = false;
      reportError(
        "Credit is not allowed on this bill — tick Allowed first, or press Pay again to take payment another way.",
      );
      return "failed";
    }
    // (Owner Dec 15, 2026) Cash-short / cash-zyada block: PAID
    // cash kam ho, ya extra diff Rs 4,999 se zyada ho, bill End
    // nahi hoga — English popup WITH SOUND, KOI button nahi.
    // Credit/PARTIAL explicit flow unchanged. Split legs kam ya
    // Rs 4,999 se zyada over hon to wahi popup.
    if (lines.length > 0 && netPayable > 0) {
      if (inSplitMode) {
        if (splitShortPaisa(netPayable, splitLegsTotalPaisa) > 0) {
          showCashShortPopup(netPayable, splitLegsTotalPaisa);
          return "failed";
        }
        if (splitOverPaisa(netPayable, splitLegsTotalPaisa) > 0) {
          showCashOverPopup(netPayable, splitLegsTotalPaisa);
          return "failed";
        }
      } else if (
        isCashPaidMissing({
          method: effMethod,
          paymentStatus: effStatus,
          totalPaisa: netPayable,
          receivedPaisa: effReceivedPaisa,
        })
      ) {
        showCashPaidMissingPopup(netPayable);
        return "failed";
      } else if (
        isCashShortPaid({
          method: effMethod,
          paymentStatus: effStatus,
          totalPaisa: netPayable,
          receivedPaisa: effReceivedPaisa,
        })
      ) {
        showCashShortPopup(netPayable, effReceivedPaisa ?? 0);
        return "failed";
      } else if (
        isCashOverPaid({
          method: effMethod,
          paymentStatus: effStatus,
          totalPaisa: netPayable,
          receivedPaisa: effReceivedPaisa,
        })
      ) {
        showCashOverPopup(netPayable, effReceivedPaisa ?? 0);
        return "failed";
      }
    }
    if (inSplitMode) {
      if (!railSplit.ok) {
        setSplitError(railSplit.error);
        reportError(railSplit.error);
        return "failed";
      }
      setSplitError(null);
    } else if (overrides) {
      const overrideValidation = validateCheckoutCompletion({
        hasLines: lines.length > 0,
        // (189) A direct completion settles the net payable too.
        totalPaisa: netPayable,
        method: effMethod,
        paymentStatus: effStatus,
        hasCustomer: selectedCustomer !== null,
        receivedPaisa: effReceivedPaisa,
        busy,
      });
      if (
        !overrideValidation.ok ||
        !isValidCheckoutSaleDate(overrides?.saleDate ?? saleDate, todayInKarachi())
      ) {
        setErrorMsg(
          overrideValidation.ok
            ? "The sale date is not valid — check the date and try again."
            : overrideValidation.error,
        );
        return "failed";
      }
    } else if (!checkoutValidation.ok) {
      setModalError(checkoutValidation.error);
      return "failed";
    }
    // (175, Candela C6) The bank gate — same rule as the Complete
    // button's disabled state, with the plain message when the
    // modal is completed by keyboard (F8 bypasses the button).
    if (bankRequiredMissing) {
      reportError(
        splitOpen
          ? "Pick the bank for each card or bank-transfer leg."
          : "Pick the bank this payment goes to.",
      );
      return "failed";
    }
    // (170, Candela C2) Flag guards — the server enforces the same
    // rules in the sale transaction, but the cashier gets the plain
    // message here, before the bill is posted or queued offline.
    const floatingMissing = floatingPriceMissing(
      lines.map((l) => ({
        name: l.name,
        floatingPrice: productById.get(l.productId)?.floating_price === true,
        priceOverridePaisa: l.priceOverridePaisa,
      })),
    );
    if (floatingMissing.length > 0) {
      reportError(
        `Enter the price for "${floatingMissing[0]}" — it has a floating price.`,
      );
      return "failed";
    }
    const belowCost = belowCostViolations(
      lines.map((l) => {
        const p = productById.get(l.productId);
        const unit = p?.units.find((u) => u.id === l.unitId) ?? null;
        return {
          name: l.name,
          unitPricePaisa: l.unitPricePaisa,
          factorToBase: unit ? Number(unit.factor_to_base) : 1,
          costPaisa: p?.cost_paisa ?? 0,
          allowBelowCostSale: p?.allow_below_cost_sale !== false,
        };
      }),
    );
    if (belowCost.length > 0) {
      reportError(
        `"${belowCost[0]}" is selling below cost — this product does not allow below-cost sales.`,
      );
      return "failed";
    }
    // (187, Candela completion T4 — Candela O5) Warn-mode
    // negative stock: when the bill needs more than the catalog
    // on-hand, the cashier confirms on screen first. The check
    // runs against the loaded catalog (the server re-derives it
    // from the locked batches and demands the same confirmation
    // flag). Block mode keeps today's server refusal; allow mode
    // never asks.
    // (269, owner Jan 1 2027) Popup OFF in Settings = the owner's
    // standing Yes: the completion confirm never appears — the
    // confirmed flag rides the body exactly as "Sell anyway"
    // would set it, and the server honours the same switch.
    if (
      counterSettings.retail_negative_stock_mode === "warn" &&
      counterSettings.retail_negative_stock_popup_enabled === false
    ) {
      negativeStockConfirmedRef.current = true;
    }
    if (
      counterSettings.retail_negative_stock_mode === "warn" &&
      counterSettings.retail_negative_stock_popup_enabled !== false &&
      !negativeStockConfirmedRef.current
    ) {
      const requiredByProduct = new Map<string, number>();
      for (const l of lines) {
        const p = productById.get(l.productId);
        const unit = p?.units.find((u) => u.id === l.unitId) ?? null;
        const factor = unit ? Number(unit.factor_to_base) : 1;
        requiredByProduct.set(
          l.productId,
          (requiredByProduct.get(l.productId) ?? 0) + l.qty * factor,
        );
      }
      const availableByProduct = new Map<string, number>(
        [...requiredByProduct.keys()].map((id) => [
          id,
          productById.get(id)?.stock_qty ?? 0,
        ]),
      );
      const shorts = stockShortfalls(requiredByProduct, availableByProduct);
      // (Owner Dec 9 2026 ~08:38) One decision only: a
      // shortfall already approved Yes at punch time does not
      // ask again here — the confirmation flag rides the body
      // exactly as "Sell anyway" set it. Anything never
      // approved (grid qty edit, resumed hold) still asks, and
      // only those rows are listed.
      const unapproved = shorts.filter(
        (s) => !punchApprovalsCover(punchApprovedNegativeRef.current, [s]),
      );
      if (shorts.length > 0 && unapproved.length === 0) {
        negativeStockConfirmedRef.current = true;
      }
      if (unapproved.length > 0) {
        setNegativeStockConfirm({
          shortfalls: unapproved.map((s) => ({
            productId: s.productId,
            name: productById.get(s.productId)?.name ?? "product",
            available: s.available,
            required: s.required,
          })),
          pending: { approvalPassword, overrides, fromRail: opts?.fromRail },
        });
        return "needs-negative-stock-confirm";
      }
    }
    // Synchronous duplicate guard (audit Dec 15): a second End /
    // Pay while the first submit is in flight is ignored — never
    // a second POST with a second key.
    if (saleInFlightRef.current) return "failed";
    saleInFlightRef.current = true;
    setBusy(true);
    setModalError(null);
    // The client_ref is minted BEFORE the first attempt and rides
    // every retry of this bill (Wave 3 j1 idempotency, 066) —
    // including a resubmit after a failure, so the server can
    // return the same bill instead of creating a second one.
    const saleMethod = inSplitMode
      ? "split"
      : effStatus === "unpaid"
        ? "credit"
        : counterTenderToSaleMethod(effMethod);
    const clientRef = pendingClientRef.current ?? newRetailClientRef();
    pendingClientRef.current = clientRef;
    const body = billBody(
      {
        method: saleMethod,
        // (189) Split settles the net payable on a mixed bill.
        // (Dec 3) Given = the legs' money in hand (all legs
        // except Credit); the server re-derives it from the
        // stored legs regardless.
        ...(inSplitMode && railSplit.ok
          ? { givenPaisa: railSplit.givenPaisa }
          : effMethod === "cash" &&
              (effStatus === "paid" || effStatus === "partial") &&
              effReceivedPaisa !== null
            ? { givenPaisa: effReceivedPaisa }
            : {}),
      },
      approvalPassword,
      clientRef,
      inSplitMode
        ? { method: effMethod, paymentStatus: "paid" as const }
        : overrides
          ? {
              method: effMethod,
              paymentStatus: effStatus,
              saleDate: overrides.saleDate,
            }
          : undefined,
    );
    // (187, Candela completion T4) The one-shot warn confirmation
    // rides the body (and the offline queue, whose replay the
    // server accepts the same way); consumed here so a later bill
    // never inherits it.
    if (negativeStockConfirmedRef.current) {
      (body as Record<string, unknown>).negativeStockConfirmed = true;
      negativeStockConfirmedRef.current = false;
    }
    try {
      if (!isOnline) {
        const queued = await queueOfflineSale(body, clientRef, saleMethod);
        if (!queued) {
          reportError(
            "This sale cannot be saved offline. Reconnect to complete it.",
          );
          return "failed";
        }
        return "queued-offline";
      }
      // (Owner Dec 23, 2026: mouse load icon gaib nahi ho raha.)
      // A hung main computer must not hold the till busy forever:
      // after 20s the catch below queues the bill offline (the
      // client_ref makes that duplicate-safe) and finally clears
      // busy, so the loading cursor always goes away.
      const res = await fetch("/api/retail/sales", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status >= 500) {
        // Server unreachable/broken mid-flight: the client_ref makes
        // queueing safe — if the sale did land, sync sees a duplicate.
        await queueOfflineSale(body, clientRef, saleMethod);
        return "queued-offline";
      }
      if (!res.ok) {
        // (187, Candela completion T4) The server's warn-mode
        // confirm demand (stock moved since the catalog loaded)
        // opens the same popup — checked BEFORE the credit 409,
        // whose shape it would otherwise be mistaken for.
        if (res.status === 409 && data.code === "negative_stock_confirm") {
          setNegativeStockConfirm({
            shortfalls: [],
            message:
              typeof data.error === "string"
                ? data.error
                : "Stock is short for this bill.",
            pending: { approvalPassword, overrides, fromRail: opts?.fromRail },
          });
          return "needs-negative-stock-confirm";
        }
        // Server cash-short / zyada block (race: total badal gaya)
        // — wahi popup sound ke saath.
        if (data.code === "payment_short" || data.code === "payment_too_much") {
          const received =
            typeof data.receivedPaisa === "number"
              ? data.receivedPaisa
              : (effReceivedPaisa ?? splitLegsTotalPaisa);
          const total =
            typeof data.totalPaisa === "number" ? data.totalPaisa : netPayable;
          if (data.code === "payment_short") {
            showCashShortPopup(total, received);
          } else {
            showCashOverPopup(total, received);
          }
          return "failed";
        }
        reportError(data.error ?? "The bill could not be completed.");
        if (res.status === 409) {
          pendingCreditApprovalRef.current = {
            overrides,
            fromRail: opts?.fromRail,
          };
          setCreditApprovalNeeded(true);
          return "needs-credit-approval";
        }
        return "failed";
      }
      // Cash drawer kick (165, Phase 2): a completed ONLINE cash
      // sale opens the drawer attached to the invoice printer —
      // fire-and-forget, never awaited, never an error. No drawer,
      // no QZ Tray or drawer switched off all degrade to a silent
      // no-op (shouldKickDrawer decides); offline-queued sales do
      // not kick — the sale has not completed yet.
      if (
        shouldKickDrawer({
          saleMethod,
          saleCompletedOnline: true,
          drawerEnabled: cashSettings.retail_cash_drawer_enabled,
          // Drawer hangs off THIS PC's bill printer.
          printerName:
            effectivePrinterSettings(invoicePrinter).billPrinter ||
            invoicePrinter,
        })
      ) {
        void kickCashDrawer(
          effectivePrinterSettings(invoicePrinter).billPrinter ||
            (invoicePrinter as string),
        );
      }
      // The receipt shapes from the completion response itself —
      // the sale the server just stored, no refetch.
      const receipt = shapeRetailReceipt(data.sale as RawRetailSale, {
        tenantName: shopName,
        branchName:
          branches.find((b) => b.id === (data.sale.branch_id ?? branchId))
            ?.name ?? null,
        branchAddress:
          branches.find((b) => b.id === (data.sale.branch_id ?? branchId))
            ?.address ?? null,
        branchPhone:
          branches.find((b) => b.id === (data.sale.branch_id ?? branchId))
            ?.phone ?? null,
        cashierName,
        customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
        receiptSettings,
      });
      const changeText =
        saleMethod === "cash"
          ? ` — Change ${formatPaisa(data.sale.change_paisa)}`
          : "";
      const creditText =
        data.sale.credit_outstanding_paisa !== undefined
          ? ` — outstanding is now ${formatPaisa(data.sale.credit_outstanding_paisa)}`
          : "";
      // (Dec 2 credit-flow test) The sale response carries the
      // customer's NEW khata outstanding. Fold it into the still-
      // attached customer so the counter header (Receivable /
      // Payable, Classic + Cards) shows the fresh figure at once.
      // Before this, the header kept the pre-sale balance until
      // the customer was detached and re-attached — the slip was
      // right, the header was stale.
      if (data.sale.credit_outstanding_paisa !== undefined) {
        const freshOutstanding = Number(data.sale.credit_outstanding_paisa);
        if (Number.isFinite(freshOutstanding)) {
          setSelectedCustomer((c) =>
            c && (!data.sale.customer_id || c.id === data.sale.customer_id)
              ? { ...c, khata_balance_paisa: freshOutstanding }
              : c,
          );
        }
      }
      // (189) A mixed bill's notice says what the returns did:
      // the value netted against the bill, and the cash handed
      // back when they outweighed it (the receipt's own figures).
      const mixedText =
        receipt.returnTotalPaisa > 0
          ? ` Returns ${formatPaisa(receipt.returnTotalPaisa)} taken back${
              receipt.cashRefundPaisa > 0
                ? ` — cash refund ${formatPaisa(receipt.cashRefundPaisa)}`
                : ""
            }.`
          : "";
      await afterSale(
        (inSplitMode && railSplit.ok
          ? `Split payment completed. Total ${formatPaisa(data.sale.total_paisa)} — ${splitBreakdownText(railSplit.legs, formatPaisa)}, no change.${data.sale.rateType === "wholesale" ? " Wholesale rate applied." : ""}`
          : effStatus === "unpaid"
            ? `Credit sale completed for ${selectedCustomer?.name ?? "the customer"}. Total ${formatPaisa(data.sale.total_paisa)} added to credit${creditText}.`
            : effStatus === "partial"
              ? `Partial payment completed. Received ${formatPaisa(data.sale.given_paisa)} of ${formatPaisa(data.sale.total_paisa)} — the balance is on credit${creditText}.`
              : `Bill completed. Total ${formatPaisa(data.sale.total_paisa)}${changeText}.${data.sale.rateType === "wholesale" ? " Wholesale rate applied." : ""}`) +
          mixedText,
        receipt,
        {
          kind:
            effStatus === "unpaid"
              ? "credit"
              : effStatus === "partial"
                ? "partial"
                : "paid",
          givenPaisa: Number(data.sale.given_paisa ?? data.sale.total_paisa),
        },
        // (speed Dec 18) Recent Bills row straight from the POST
        // response (the SaleRow shape the strip renders) — no
        // loadRecent refetch after the sale.
        {
          id: String(data.sale.id),
          counter_no: Number(data.sale.counter_no ?? counterNo),
          payment_method: String(data.sale.payment_method ?? saleMethod),
          split_legs: Array.isArray(data.sale.split_legs)
            ? (data.sale.split_legs as { method: string; amountPaisa: number }[])
            : null,
          total_paisa: Number(data.sale.total_paisa),
          change_paisa: Number(data.sale.change_paisa ?? 0),
          created_at: String(data.sale.created_at ?? new Date().toISOString()),
          items: Array.isArray(data.sale.items)
            ? data.sale.items.map(
                (it: { product_name: string; qty: number | string }) => ({
                  product_name: it.product_name,
                  qty: Number(it.qty),
                }),
              )
            : [],
        },
      );
      return "completed";
    } catch {
      // Network failure — queue the bill instead of losing it.
      await queueOfflineSale(body, clientRef, saleMethod);
      return "queued-offline";
    } finally {
      saleInFlightRef.current = false;
      setBusy(false);
    }
  };

  // "Put on credit" (batch (b), KKR `04ed3851` R58): with a
  // credit-ready customer attached, one tap settles the FULL bill
  // on the customer's khata straight from the rail, without
  // switching the tender to Udhaar first. It calls the SAME
  // completeCheckoutSale the modal's Complete button uses, with an
  // Udhaar/UNPAID override — same guards, same POST, same ledger
  // booking — so the rail tender never moves: a one-off credit
  // settlement must not re-pin the cashier's standing tender to
  // Udhaar for the next bill. The button's enabled rule lives in
  // lib (canPutOnCredit) and the handler re-checks it, so the
  // settle is safe even if the display state drifts. Over the
  // limit, the server answers 409 and the checkout modal opens
  // armed Udhaar/UNPAID with the supervisor-PIN box — the existing
  // PIN-gated over-limit flow, never bypassed: the PIN the cashier
  // then enters completes the same sale through the modal.
  const putOnCredit = async () => {
    const creditArgs = {
      hasLines: lines.length > 0,
      hasCustomer: selectedCustomer !== null,
      creditLimitPaisa: selectedCustomer?.credit_limit_paisa ?? 0,
      tender: checkoutMethod,
      busy,
      // (Dec 3, Candela per-bill ticks) The bill's Allowed tick
      // gates the credit path (reason in lib).
      creditAllowed,
    };
    if (!canPutOnCredit(creditArgs)) {
      // A blocked Pay must say why, never a dead tap.
      const reason = putOnCreditDisabledReason(creditArgs);
      if (reason) setNotice(reason);
      return;
    }
    // (Owner Dec 10, 2026) Credit order + Cash Paid typed =
    // split: the typed part is cash in the drawer, the rest
    // goes on the khata (the PARTIAL PAID sale). Nothing typed
    // stays a full credit order; the full amount typed is a
    // cash sale. The rail Cash Paid field is the one the
    // cashier already sees in Credit mode — before this it was
    // silently ignored and the WHOLE bill went on credit.
    const split = resolveCreditCashSplit({
      totalPaisa: netPayable,
      cashPaidPaisa: receivedPaisa,
    });
    const result = await completeCheckoutSale(
      undefined,
      split.kind === "split"
        ? {
            method: "cash",
            paymentStatus: "partial",
            receivedPaisa: split.cashPaisa,
          }
        : split.kind === "paid"
          ? {
              method: "cash",
              paymentStatus: "paid",
              receivedPaisa: split.cashPaisa,
            }
          : { method: "udhaar", paymentStatus: "unpaid" },
    );
    if (result === "needs-credit-approval") {
      // Over the limit: arm the modal for the PIN instead of
      // leaving a dead tap. The rail tender stays where the
      // cashier left it — the UNPAID status alone drives the
      // credit posting (the resumed-Udhaar pattern from batch
      // (a)) — and resumedCreditRef lets an explicit tender pick
      // in the modal supersede the credit intent and pay by that
      // tender instead.
      setSaleDate(todayInKarachi());
      // (Dec 10) A split credit order reopens as PARTIAL PAID
      // with the typed Cash Paid kept — the PIN approves the
      // same split, never the whole bill on credit.
      if (split.kind === "split") {
        setCheckoutMethod("cash");
        setCheckoutStatus("partial");
      } else {
        setCheckoutStatus("unpaid");
      }
      resumedCreditRef.current = true;
      setCreditApprovalNeeded(true);
    }
  };

  // Rail Pay (Nov 27, owner order — "cash waly button py popup
  // nai ana chahye, sara kuch side cart m e ho"): in Classic,
  // with the Cash tender picked, the rail Pay button and F6
  // complete the sale straight from the rail — NO checkout modal
  // (the Nov 14 cash-direct-print rule, restored; batch (a) had
  // routed every tender through the modal). Tendered is the rail
  // Cash Paid input (empty blocks: type Cash Paid first); print rides
  // afterSale exactly as the modal path (Print checkbox → QZ
  // silent, browser dialog only when the silent send fails). A
  // SHORT tender opens the modal (the partial/credit + PIN path),
  // keeping the typed amount. (Dec 9, 2026) Exact-charge tenders
  // complete direct too (see the Bank branch in payNow); Cards
  // keeps the modal for its other tenders: payment is chosen in
  // the modal there (145). A resumed Udhaar bill with
  // the Cash chip explicitly picked completes as paid cash;
  // afterSale clears resumedCreditRef as any completed sale does.
  const payNow = () => {
    // Synchronous in-flight guard: a double End (or End + Pay
    // click) while the first sale is still completing is
    // ignored here, before any second completion can start.
    // `busy` is state and can lag one render behind a fast
    // second press; saleInFlightRef is set synchronously by
    // completeCheckoutSale. The completion itself keeps its
    // own duplicate guard as the second line of defence.
    if (lines.length === 0 || busy || saleInFlightRef.current) return;
    // (Dec 3, rail split) With the split section open, Pay/End
    // completes the split straight from the rail — no popup
    // (owner: "split udr e side cart m set kr k pay kr skyn").
    // An over-limit Credit leg opens the modal in PIN-only mode.
    if (splitOpen) {
      void (async () => {
        const result = await completeCheckoutSale(undefined, undefined, {
          fromRail: true,
        });
        if (result === "needs-credit-approval") {
          setCreditApprovalNeeded(true);
        }
      })();
      return;
    }
    // Pay carries credit (Nov 30, owner order): in Classic with
    // the Credit mode selected, Pay/F6 settles the full bill on
    // the attached customer's khata directly (no modal in-limit;
    // over-limit opens the PIN modal) — the old separate "Put on
    // credit" button's flow, now on Pay itself.
    if (checkoutMethod === "udhaar") {
      void putOnCredit();
      return;
    }
    // (Dec 9, 2026 — owner: "Bank select pr popup araha wo ni ana
    // chahye end sy end ho jay jasy bakio py hota") Bank Transfer
    // selected (chip click or F1 cycle) → End/Pay completes the
    // sale straight away, NO checkout popup — exactly like Cash
    // and Credit. The bank posts silently to the shop's default
    // bank (first active; live MEEZAN) unless another was picked
    // in the modal/split rail. Classic: every exact-charge tender
    // (Bank, Card, JazzCash, EasyPaisa, COD) completes this way —
    // they charge exactly the total, nothing for a popup to ask.
    // (Dec 10, 2026 full-sweep fix — owner rule Bank/Card End par
    // popup nahi) Cards: Bank AND Card complete direct too
    // (Classic parity for Card — it posts to the Card Bank, see
    // bankIdForTender); the other Cards tenders (JazzCash /
    // EasyPaisa / COD) keep the modal, where payment is chosen.
    if (
      tenderCompletesDirectlyOnEndInView(
        checkoutMethod,
        classicModeRef.current,
      )
    ) {
      void (async () => {
        const result = await completeCheckoutSale(undefined, {
          method: checkoutMethod,
          paymentStatus: "paid",
          saleDate: todayInKarachi(),
        });
        if (result === "needs-credit-approval") {
          // A paid bank sale should never need credit approval;
          // if the server still asks, open the modal for the PIN
          // instead of leaving a dead tap (the Cash rule).
          setCreditApprovalNeeded(true);
        }
      })();
      return;
    }
    if (checkoutMethod === "cash") {
      // (189) The direct-complete gate runs against the NET
      // payable: a mixed bill's tender covers sale − returns,
      // so comparing with the sale total would always fall
      // back to the modal.
      if (receivedPaisa === null) {
        showCashPaidMissingPopup(netPayable);
        return;
      }
      const tendered = receivedPaisa;
      if (tendered >= netPayable) {
        void (async () => {
          const result = await completeCheckoutSale(undefined, {
            method: "cash",
            paymentStatus: "paid",
            receivedPaisa: tendered,
            saleDate: todayInKarachi(),
          });
          if (result === "needs-credit-approval") {
            // Cash paid in full should never need credit
            // approval; if the server still asks, open the modal
            // for the PIN instead of leaving a dead tap.
            setCreditApprovalNeeded(true);
          }
        })();
        return;
      }
      // (Owner Dec 15, 2026) Classic cash kam: bill End nahi,
      // Payment short popup sound ke saath. PARTIAL explicit
      // (customer + status partial) purana modal flow rakhta hai.
      if (effectiveCheckoutStatus === "partial" && selectedCustomer) {
        void (async () => {
          const result = await completeCheckoutSale(undefined, {
            method: "cash",
            paymentStatus: "partial",
            receivedPaisa: tendered,
            saleDate: todayInKarachi(),
          });
          if (result === "needs-credit-approval") {
            setCreditApprovalNeeded(true);
          }
        })();
        return;
      }
      showCashShortPopup(netPayable, tendered);
      return;
    }
    // Every tender is handled above (split / credit / exact /
    // cash) — the checkout popup never opens on the counter.
  };
  openCheckoutRef.current = payNow;

  // Reprint (Recent Bills): the list payload has the items but not
  // the names a receipt needs, so the detail GET enriches one sale
  // server-side; direct print first, and the browser dialog only
  // when the silent send fails or no printer is connected.
  const reprintSale = async (saleId: string) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/retail/sales/${saleId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sale) {
        setErrorMsg(data.error ?? "That bill could not be loaded for printing.");
        return;
      }
      // (173, Candela C5) A reprint is always a DUPLICATE receipt —
      // the stored sale keeps its original type; only this printed
      // copy is marked (shapeRetailReceipt forces it here).
      const receipt = shapeRetailReceipt(data.sale as RawRetailSale, {
        receiptSettings,
        forceDuplicate: true,
      });
      const sentTo = await tryDirectPrint(
        retailReceiptToReceiptData(receipt),
        false,
      );
      // (Dec 30, 2026 — Print Last fix) A reprint must NOT arm
      // lastReceipt: that state is Print Last's target, and it
      // belongs to the last COMPLETED sale. Arming it here made
      // Print Last re-print whichever old bill was last
      // reprinted from Recent Bills / Bill Search instead of
      // the newest completed bill (owner: shortcut dabane par
      // sab se aakhir mein nikale gaye bill ki print ani
      // chahiye, woh sahi nahi aa rahi thi). The Dec-16 rule
      // (slip kabhi browser/PDF dialog mein nahi) removed the
      // browser-fallback reason this arming existed for.
      if (sentTo) {
        setNotice(`Receipt sent to ${sentTo}.`);
        return;
      }
      setNotice(
        "Printer not connected — slip not printed. Connect the printer and use Print Last.",
      );
    } catch {
      setErrorMsg(
        "That bill could not be loaded for printing. Please check the connection and try again.",
      );
    }
  };

  // A4 Sales Invoice (owner Dec 12, 2026 — Nimbus-style A4):
  // the same detail GET + shaping as reprintSale, but instead
  // of sending the thermal slip it opens the A4 preview modal
  // (the cashier prints from there). Always a DUPLICATE copy,
  // like every reprint.
  const openA4ForSale = async (saleId: string) => {
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/retail/sales/${saleId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sale) {
        setErrorMsg(data.error ?? "That bill could not be loaded for the A4 invoice.");
        return;
      }
      setA4Receipt(
        shapeRetailReceipt(data.sale as RawRetailSale, {
          receiptSettings,
          forceDuplicate: true,
        }),
      );
    } catch {
      setErrorMsg(
        "That bill could not be loaded for the A4 invoice. Please check the connection and try again.",
      );
    }
  };

  // A4 for the last bill: the armed receipt when there is one,
  // else the newest recent bill — the same source printLast
  // reprints, so the A4 preview always matches the Print Last
  // bill.
  const openA4ForLast = () => {
    if (lastReceipt) {
      setA4Receipt(lastReceipt);
      return;
    }
    const latest = recentSales[0];
    if (latest) void openA4ForSale(latest.id);
  };

  /** (173, Candela C5) Line return — open the return form for a
   *  completed bill. Loads the bill detail (its lines) + the
   *  bill's earlier returns, so each line offers only its
   *  still-returnable quantity. A voided bill never opens it.
   *  (189, Candela completion T6) With mode "mixed" the same
   *  form adds the picked lines to the OPEN bill as return
   *  lines instead of recording a standalone return; the
   *  target then also carries the original bill's customer and
   *  its stored figures for the refund estimate. */
  const openReturnSale = async (
    sale: RetailSaleSummaryRow,
    mode: "return" | "mixed" = "return",
  ) => {
    if (!canDo("returns")) return;
    if (sale.status === "void") return;
    setErrorMsg(null);
    setReturnLoading(true);
    try {
      const [detailRes, returnsRes] = await Promise.all([
        fetch(`/api/retail/sales/${sale.id}`),
        fetch(`/api/retail/sales/${sale.id}/return`),
      ]);
      const detail = await detailRes.json().catch(() => ({}));
      const rets = await returnsRes.json().catch(() => ({}));
      if (!detailRes.ok || !detail.sale) {
        setErrorMsg(
          detail.error ?? "That bill could not be loaded for a return.",
        );
        return;
      }
      const alreadyReturned = new Map<string, number>();
      for (const r of rets.returns ?? []) {
        for (const item of r.items ?? []) {
          alreadyReturned.set(
            item.sale_item_id,
            (alreadyReturned.get(item.sale_item_id) ?? 0) +
              Number(item.qty ?? 0),
          );
        }
      }
      type DetailItem = {
        id: string;
        product_name?: string | null;
        unit_name?: string | null;
        qty?: number | string | null;
        line_total_paisa?: number | string | null;
        discount_paisa?: number | string | null;
        scheme_discount_paisa?: number | string | null;
        tax_paisa?: number | string | null;
        not_for_discount?: boolean | null;
        unit_price_paisa?: number | string | null;
      };
      const detailItems = (detail.sale.items ?? []) as DetailItem[];
      const lines: ReturnModalLine[] = detailItems.map((it) => {
        const qty = Number(it.qty ?? 0);
        return {
          saleItemId: it.id,
          name: it.product_name ?? "Item",
          unitName: it.unit_name ?? null,
          qty,
          remainingQty: Math.max(
            0,
            qty - (alreadyReturned.get(it.id) ?? 0),
          ),
          // (194, owner Dec 6) The stored line_total is net of the
          // manual discount only — the line's scheme saving comes
          // off here too, so the popup shows (and estimates from)
          // what the customer actually paid for the line.
          lineTotalPaisa:
            Number(it.line_total_paisa ?? 0) -
            Number(it.scheme_discount_paisa ?? 0),
        };
      });
      // (189) The original sale's stored figures — the exact
      // inputs the server's refund-share maths reads, so the
      // counter's estimate matches the stored refund.
      const saleContext: ReturnSaleInput = {
        headerDiscountPaisa: Number(detail.sale.discount_paisa ?? 0),
        headerTaxPaisa: Number(detail.sale.tax_paisa ?? 0),
        taxInclusive: detail.sale.tax_inclusive === true,
        loyaltyRedeemPaisa: Number(detail.sale.loyalty_redeem_paisa ?? 0),
        receiptAdjustmentPaisa: Number(
          detail.sale.receipt_adjustment_paisa ?? 0,
        ),
        lines: detailItems.map((it) => ({
          id: it.id,
          qty: Number(it.qty ?? 0),
          lineTotalPaisa: Number(it.line_total_paisa ?? 0),
          lineDiscountPaisa: Number(it.discount_paisa ?? 0),
          // (194, owner Dec 6) The line's own scheme saving rides
          // along so the counter's estimate matches the server's
          // refund exactly.
          schemeDiscountPaisa: Number(it.scheme_discount_paisa ?? 0),
          taxPaisa: Number(it.tax_paisa ?? 0),
          alreadyReturnedQty: alreadyReturned.get(it.id) ?? 0,
          discountable: it.not_for_discount !== true,
        })),
      };
      setReturnTarget({
        saleId: sale.id,
        billRef: saleSlipRef(sale),
        totalPaisa: Number(detail.sale.total_paisa ?? sale.total_paisa),
        lines,
        mode,
        customerId:
          typeof detail.sale.customer_id === "string"
            ? detail.sale.customer_id
            : null,
        customerName:
          typeof detail.sale.customer_name === "string"
            ? detail.sale.customer_name
            : null,
        saleContext,
      });
    } catch {
      setErrorMsg(
        "That bill could not be loaded for a return. Check the connection and try again.",
      );
    } finally {
      setReturnLoading(false);
    }
  };

  /** (189, Candela completion T6) Add the picked return lines
   *  to the open bill (the mixed mode's submit). One original
   *  bill per mixed bill; the original bill's customer rule is
   *  checked here (and again on the server): a bill that
   *  belongs to a customer needs that customer attached — the
   *  counter attaches them automatically when none is attached
   *  yet. Returns an error string for the modal, null on
   *  success (the modal closes). */
  const addReturnToBill = async (
    reason: string,
    picked: { saleItemId: string; qty: number }[],
  ): Promise<string | null> => {
    if (!returnTarget) return "No bill selected for the return.";
    if (returnSaleId && returnSaleId !== returnTarget.saleId) {
      return `This bill already carries returns from bill ${returnBillRef}. Remove those return lines first to use another bill.`;
    }
    if (returnTarget.customerId) {
      if (
        selectedCustomer &&
        selectedCustomer.id !== returnTarget.customerId
      ) {
        return "The returned bill belongs to another customer — attach that customer to this bill first.";
      }
      if (!selectedCustomer) {
        // Attach the original bill's customer automatically:
        // search by the bill's customer name and take the exact
        // id match, so the khata reversal lands on the right
        // ledger (the server refuses a mismatch anyway).
        try {
          const res = await fetch(
            `/api/customers?q=${encodeURIComponent(returnTarget.customerName ?? "")}&limit=8`,
          );
          const data = await res.json().catch(() => ({}));
          const rows = (data.customers ?? []) as CustomerRow[];
          const match = rows.find((c) => c.id === returnTarget.customerId);
          if (!match) {
            return "The returned bill belongs to a customer — attach that customer to this bill first, then add the return lines.";
          }
          attachCustomer(match);
        } catch {
          return "The returned bill belongs to a customer — attach that customer to this bill first, then add the return lines.";
        }
      }
    }
    const byId = new Map(returnTarget.lines.map((l) => [l.saleItemId, l]));
    const newLines: ReturnBillLine[] = picked.map((p) => {
      const modal = byId.get(p.saleItemId);
      const ctxLine = returnTarget.saleContext.lines.find(
        (l) => l.id === p.saleItemId,
      );
      return {
        key: `ret-${p.saleItemId}`,
        saleItemId: p.saleItemId,
        name: modal?.name ?? "Returned item",
        unitName: modal?.unitName ?? null,
        unitPricePaisa:
          ctxLine && ctxLine.qty > 0
            ? Math.round(
                (ctxLine.lineTotalPaisa + ctxLine.lineDiscountPaisa) /
                  ctxLine.qty,
              )
            : 0,
        qty: p.qty,
        remainingQty: modal?.remainingQty ?? p.qty,
      };
    });
    setReturnLines((prev) => {
      const merged = new Map(prev.map((l) => [l.saleItemId, l]));
      for (const l of newLines) merged.set(l.saleItemId, l);
      return [...merged.values()];
    });
    setReturnReason(reason);
    setReturnSaleId(returnTarget.saleId);
    setReturnBillRef(returnTarget.billRef);
    setReturnCustomerId(returnTarget.customerId);
    setReturnSaleContext(returnTarget.saleContext);
    setReturnTarget(null);
    setNotice(
      `Return lines added from bill ${returnTarget.billRef} — they come off this bill's total.`,
    );
    return null;
  };

  /** (189) Edit a return line's qty (clamped to what is still
   *  returnable); 0 removes it — and removing the last one
   *  clears the whole return group. */
  const setReturnLineQty = (key: string, qty: number) => {
    setReturnLines((prev) => {
      const next = prev
        .map((l) =>
          l.key === key
            ? { ...l, qty: Math.min(Math.max(qty, 0), l.remainingQty) }
            : l,
        )
        .filter((l) => l.qty > 0);
      if (next.length === 0) {
        setReturnReason("");
        setReturnSaleId(null);
        setReturnBillRef("");
        setReturnCustomerId(null);
        setReturnSaleContext(null);
      }
      return next;
    });
  };
  const removeReturnLine = (key: string) => setReturnLineQty(key, 0);

  /** (173, Candela C5) Submit the return form: POST the reason +
   *  lines, then shape + print the return slip from the response.
   *  Returns an error string on failure (shown in the modal),
   *  null on success (the modal closes). The slip prints silent
   *  first when Print is ticked; otherwise the browser dialog
   *  opens — the return slip is the refund's proof, so it always
   *  prints one way or the other. */
  const submitReturn = async (
    reason: string,
    lines: { saleItemId: string; qty: number }[],
  ): Promise<string | null> => {
    if (!returnTarget) return "No bill selected for the return.";
    try {
      const res = await fetch(
        `/api/retail/sales/${returnTarget.saleId}/return`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason, lines }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "The return could not be recorded.";
      const ret = data.return as {
        returnNo: string;
        reason: string;
        totalPaisa: number;
        refundPaisa: number;
        creditReversedPaisa: number;
        grossPaisa: number;
        discountPaisa: number;
        createdAt: string;
        lines: { saleItemId: string; qty: number; amountPaisa: number }[];
      };
      const receipt = shapeReturnReceipt(
        data.sale as RawRetailSale,
        {
          return_no: ret.returnNo,
          reason: ret.reason,
          total_paisa: ret.totalPaisa,
          refund_paisa: ret.refundPaisa,
          credit_reversed_paisa: ret.creditReversedPaisa,
          gross_paisa: ret.grossPaisa,
          discount_paisa: ret.discountPaisa,
          created_at: ret.createdAt,
          items: (ret.lines ?? []).map((l) => ({
            sale_item_id: l.saleItemId,
            qty: l.qty,
            amount_paisa: l.amountPaisa,
          })),
        },
        {
          tenantName: shopName,
          branchName:
            branches.find((b) => b.id === branchId)?.name ?? null,
          branchAddress:
            branches.find((b) => b.id === branchId)?.address ?? null,
          branchPhone:
            branches.find((b) => b.id === branchId)?.phone ?? null,
          cashierName,
          customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
          receiptSettings,
        },
      );
      setReturnTarget(null);
      const refundText = `Return ${ret.returnNo} recorded — refund ${formatPaisa(ret.refundPaisa)}.`;
      if (printReceipt) {
        const sentTo = await tryDirectPrint(
          retailReceiptToReceiptData(receipt),
          false,
        );
        if (sentTo) {
          setNotice(`${refundText} Receipt sent to ${sentTo}.`);
        } else {
          setNotice(
            `${refundText} Printer not connected — slip not printed.`,
          );
        }
      } else {
        setNotice(`${refundText} Slip not printed.`);
      }
      setLastReceipt(receipt);
      await load(branchId, counterNo);
      await loadRecent();
      // (owner Dec 22, 2026) A return re-reads the exact next
      // invoice number for the fresh bill.
      void refreshNextInvoiceRef.current();
      return null;
    } catch {
      return "The return could not be recorded. Check the connection and try again.";
    }
  };

  // (192) Manual (bill-less) return submit — POSTs the picked
  // items to /api/retail/returns/manual and prints the return
  // slip through the same path as a bill return (Classic direct
  // print first, browser dialog as the fallback).
  const submitManualReturn = async (
    reason: string,
    lines: ManualReturnSubmitLine[],
  ): Promise<string | null> => {
    try {
      const res = await fetch("/api/retail/returns/manual", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason,
          lines,
          customerId: selectedCustomer?.id ?? null,
          branchId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "The return could not be recorded.";
      const ret = data.return as {
        returnId: string;
        returnNo: string;
        reason: string;
        createdAt: string;
        totalPaisa: number;
        refundPaisa: number;
        creditReversedPaisa: number;
        lines: {
          productName: string;
          unitLabel: string | null;
          qty: number;
          ratePaisa: number;
          amountPaisa: number;
        }[];
      };
      const receipt = shapeManualReturnReceipt(
        {
          returnId: ret.returnId,
          returnNo: ret.returnNo,
          reason: ret.reason,
          createdAt: ret.createdAt,
          lines: ret.lines ?? [],
          totalPaisa: ret.totalPaisa,
          refundPaisa: ret.refundPaisa,
          creditReversedPaisa: ret.creditReversedPaisa,
        },
        {
          tenantName: shopName,
          branchName:
            branches.find((b) => b.id === branchId)?.name ?? null,
          cashierName,
          customerName: selectedCustomer?.name ?? (walkInName.trim() || null),
          receiptSettings,
        },
      );
      setManualReturnOpen(false);
      const refundText = `Return ${ret.returnNo} recorded — refund ${formatPaisa(ret.refundPaisa)}.`;
      if (printReceipt) {
        const sentTo = await tryDirectPrint(
          retailReceiptToReceiptData(receipt),
          false,
        );
        if (sentTo) {
          setNotice(`${refundText} Receipt sent to ${sentTo}.`);
        } else {
          setNotice(
            `${refundText} Printer not connected — slip not printed.`,
          );
        }
      } else {
        setNotice(`${refundText} Slip not printed.`);
      }
      setLastReceipt(receipt);
      await load(branchId, counterNo);
      await loadRecent();
      // (owner Dec 22, 2026) A return re-reads the exact next
      // invoice number for the fresh bill.
      void refreshNextInvoiceRef.current();
      return null;
    } catch {
      return "The return could not be recorded. Check the connection and try again.";
    }
  };

  /** Classic "Print Last" (Nov 2026): reprint the armed receipt
   *  from the just-completed sale, else the most recent bill;
   *  nothing to print yet is a notice, never an error. Direct print
   *  first, browser dialog only as the fallback. Plain function (not
   *  a callback) so it always sees the current receipt settings,
   *  like reprintSale itself. */
  const printLast = async () => {
    if (lastReceipt) {
      // (173, Candela C5) A reprint is always a DUPLICATE — the
      // stored receipt keeps its original type; only the printed
      // copy is marked. The duplicate copy is armed as lastReceipt
      // so the browser fallback prints the marked slip too.
      const duplicate: RetailReceiptData = {
        ...lastReceipt,
        receiptType: "duplicate",
      };
      const sentTo = await tryDirectPrint(
        retailReceiptToReceiptData(duplicate),
        false,
      );
      if (sentTo) {
        setNotice(`Receipt sent to ${sentTo}.`);
        return;
      }
      setNotice(
        "Printer not connected — slip not printed. Connect the printer and try again.",
      );
      setLastReceipt(duplicate);
      return;
    }
    const latest = recentSales[0];
    if (latest) {
      void reprintSale(latest.id);
      return;
    }
    setNotice("No bill to print yet — complete a sale first.");
  };

  /** Print Last (owner Jan 1 2027 — the Dec 30 usool, restored):
   *  ALWAYS the last COMPLETED bill, cart full or empty. The old
   *  dual action (F10/Print Last printing the in-progress cart as
   *  an unpaid bill) is gone — an unfinished, unsaved cart is
   *  never printed by Print Last. Plain function (not a callback)
   *  so the keyboard ref always sees the current receipt, like
   *  printLast itself. */
  printLastRef.current = printLast;

  /** Classic rail tender chips (batch (a)): the enabled checkout
   *  tenders, rendered as chips in ClassicCounterView — Udhaar
   *  included (it is the rail's one-tap credit pick; the modal
   *  opens it as Payment Status UNPAID). The old Sale Type
   *  dropdown is gone: its options live on as chips, and the
   *  Cards/List view never used this list. */
  const offeredTenders = useMemo(
    () =>
      enabledCounterTenders(paymentSettings).filter(
        (t) => t !== "udhaar" || canDo("credit_sale"),
      ),
    // canDo reads myPermissions — the list re-derives when ticks land.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paymentSettings, myPermissions],
  );
  offeredTendersRef.current = offeredTenders;

  if (loading) {
    return <p className="p-6 text-sm text-muted">Loading the retail counter…</p>;
  }
  if (fatal) {
    // Fallback UI (owner Dec 16): khali screen kabhi na aye —
    // back / dashboard / retry hamesha kaam kare.
    return (
      <div className="mx-auto mt-10 max-w-md rounded-3xl border border-[#bfa06f]/50 bg-[#faf8f5] p-6 text-center shadow-xl">
        <p className="text-base font-black text-[#5d3a36]">Counter could not load</p>
        <p className="mt-2 text-sm font-medium text-[#5c4633]">{fatal}</p>
        <p className="mt-1 text-sm font-medium text-[#5c4633]">Your shop data is safe.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {counterLoadPrimaryAction(fatal) === "sign-in-again" ? (
            <button type="button" className="rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-2.5 text-sm font-black text-white ring-1 ring-[#bfa06f]/70" onClick={() => window.location.assign("/login")}>
              Sign in again
            </button>
          ) : (
            <button type="button" className="rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-2.5 text-sm font-black text-white ring-1 ring-[#bfa06f]/70" onClick={() => window.location.assign("/retail/dashboard")}>
              Go to Dashboard
            </button>
          )}
          <button type="button" className="rounded-xl border border-[#ddd3c4] bg-white px-4 py-2.5 text-sm font-extrabold text-[#5d3a36]" onClick={() => window.history.back()}>
            Back
          </button>
          <button type="button" className="rounded-xl border border-[#ddd3c4] bg-white px-4 py-2.5 text-sm font-extrabold text-[#5d3a36]" onClick={() => { try { window.localStorage.removeItem("asantech.retail.branch.v1"); } catch { /* ignore */ } window.location.reload(); }}>
            Retry on Branch 1
          </button>
          {/* Logout always visible here (owner Dec 19): when the
              session is dead the header user block (and its Logout)
              is gone, so this card was a dead end for switching
              account. Same sign-out as the header: clear the server
              cookie best-effort and mark deliberate sign-out so
              counter auto sign-in does not bounce straight back. */}
          <button type="button" className="rounded-xl border border-[#ddd3c4] bg-white px-4 py-2.5 text-sm font-extrabold text-[#5d3a36]" onClick={() => { void (async () => { try { await fetch("/api/auth/logout", { method: "POST" }); } catch { /* offline: local sign-out still applies */ } try { window.sessionStorage.setItem("asantech.autoSignIn.signedOut", "1"); } catch { /* best-effort */ } window.location.assign("/login"); })(); }}>
            Logout
          </button>
        </div>
      </div>
    );
  }

  if (myPermissions !== null && !canDo("sell")) {
    return (
      <div className="retail-neat p-6 text-sm">
        Make sales is not ticked for you. Ask the owner to tick it in Users.
      </div>
    );
  }
  return (
    <div
      className={
        isClassic
          ? // Classic is a one-screen billing desk (Nov 2026 fix): the
            // whole view — toolbar, banner, header strip, entry
            // row, grid, rail, bottom strip and function bar —
            // must fit one viewport at 1366×768 and 1920×1080
            // with the PWA banner shown, so the root is
            // viewport-height and the bill grid scrolls
            // internally instead of the page. 10rem covers the
            // app header (~65px) + the install banner (~48px) +
            // the shell padding, measured on staging. The toolbar
            // sits INSIDE this container, so the offset also pays
            // for it. Real budget at 1366x768 (staging Nov 21):
            // container top 81, bottom 689 (608px); the page
            // below it has 79px of slack (shell-main ends 709,
            // viewport 768), so 8rem (container 640, bottom 721,
            // parent ends 741) still fits with 27px to spare.
            // 10rem left the middle row 237px against a rail
            // that needs ~340px; 8rem is what makes the rail fit.
            // ROUND 4 (Nov 23): 8rem -> 7rem. Measured on staging,
            // the install banner is NOT rendered on this page
            // (container top 81 = header 65 + wrapper pt 16) and
            // the toolbar does not render in Classic either, so
            // 8rem left 27px of dead space below the wrapper.
            // 7rem reclaims 16px of it (container 656, wrapper
            // ends 757, 11px spare) to fund the 30px rail pitch
            // INSIDE the parent — round 3 stretched the root past
            // this overflow-hidden box instead and clipped the
            // whole function bar at 1366/1280. If the banner ever
            // appears the page scrolls by its height (already true
            // at 8rem — the banner case was never fitting).
            // Cards/List keep their normal scrolling page.
            // RAIL POLISH (Nov 29): 7rem -> 6.5rem (+8px, container
            // 664, wrapper ends ~765, still inside the 768
            // viewport — re-measured by the drive: function bar
            // bottom <= viewport, no page scroll) to fund the
            // rail's 16px side padding + 34px row pitch.
            // COMPACT RETAIL HEADER (Nov 30): the shell header
            // shrank (py-1.5) and the content top padding dropped
            // to pt-2 — 6.5rem -> 5.5rem gives the freed 16px to
            // the counter (drive re-proves the fit).
            "flex min-h-0 flex-col gap-2 lg:h-[calc(100dvh-5.5rem)] lg:overflow-hidden lg:pb-0"
          : "flex min-h-0 flex-col gap-3 pb-24 lg:pb-0"
      }
    >
      {/* Idle auto-lock overlay (165, Phase 2): covers the till
          until the sign-in PIN unlocks it. The bill underneath is
          untouched — locking never clears work in progress. */}
      {locked && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4 am-overlay"
          role="dialog"
          aria-label="Till locked"
        >
          <form
            onSubmit={(e) => void unlockTill(e)}
            className="w-full max-w-sm rounded-2xl border border-line bg-panel p-6 shadow-xl"
          >
            <h2 className="text-base font-bold text-ink">Till locked</h2>
            <p className="mt-1 text-xs text-muted">
              The till locked after {cashSettings.retail_idle_lock_minutes} minute
              {cashSettings.retail_idle_lock_minutes === 1 ? "" : "s"} without use.
              Your bill is still here — enter your password to continue.
            </p>
            <label className="mt-4 block text-xs text-muted">
              Your password
              <input
                className={inputCls}
                type="password"
                autoComplete="current-password"
                autoFocus
                value={unlockPassword}
                onChange={(e) => setUnlockPin(e.target.value)}
                placeholder="Password"
              />
            </label>
            {unlockError && (
              <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200">
                {unlockError}
              </p>
            )}
            <button type="submit" className={btnCls} disabled={unlockBusy}>
              {unlockBusy ? "Unlocking…" : "Unlock till"}
            </button>
          </form>
        </div>
      )}
      {/* Slim toolbar (owner request, Oct 2026): no page-heading
          block on the counter — the cashier is already inside the
          tab, and the vertical space belongs to the product list.
          One row: back arrow, date chip, scan/search (grows),
          Product List, the Branch and Counter No. selectors that
          used to sit in the heading row, then the Cards/Classic
          toggle at the right end (Dec 2 ~22:31, owner order —
          the LIVE SALE badge is gone with Classic's top bar).
          In Classic the toolbar does NOT render at all (owner
          report Nov 22): its controls live in the Classic Bill
          header strip instead, and the freed row goes to the
          bill grid / rail. */}
      {!isClassic && (
      <div className="flex flex-wrap items-center gap-2">
        {/* Back arrow (owner rule, 9 Nov 2026): reopens the sidebar
            IN PLACE — same page, no navigation, never a link to the
            Dashboard. Navy circular, Xona's /counter treatment. The
            slim toolbar stays (owner request, Oct 2026): no
            page-heading block. */}
        <button
          type="button"
          onClick={toggleRetailSidebar}
          aria-label="Open sidebar"
          title="Open sidebar"
          className="group flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#414b58] text-white shadow-sm ring-1 ring-inset ring-white/20 transition duration-200 hover:bg-[#4d5969] hover:shadow active:scale-95"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4 transition-transform duration-200 group-hover:-translate-x-px"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        {/* Live clock chip (owner Dec 22, 2026): date + time in
            the till header, updating every second — the shared
            TillClock Classic also renders in its Bill header
            strip, so owner and counter see it in either view.
            It replaces the old static date chip in the same
            toolbar slot (one date display, never two); Karachi
            time, so the date matches the Karachi business day.
            The search field beside it is flex-1 and absorbs the
            wider chip, so the toolbar row does not break at
            1366. */}
        <TillClock className="rounded-full border border-line bg-panel px-3 py-1 text-xs" />
        {/* In Classic the entry row IS the scan box (its own
            autofocused Item ID field), so the toolbar's scan box
            hides — one entry field, never two. (Dec 3, owner
            order — "search field ki height thori c or bre honi
            chahye": the Cards search pins the same explicit
            40px height as Classic's entry field — the shell's
            48px field-inset min-height used to govern it.) */}
        {!isClassic && (
        <div className="relative min-w-[170px] flex-1 min-[1400px]:min-w-[260px]">
          <input
            ref={searchRef}
            className={inputCls}
            style={{ marginTop: 0, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0, paddingRight: 44 }}
            type="text"
            autoFocus
            placeholder="Scan barcode or search by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onClick={(e) => {
              // Click insurance (owner Dec 27, 2026 — Classic
              // twin): click ke bawajood cursor na aaye to
              // yahin focus pakka; pehle se focused ho to
              // click ko nahi chherte.
              if (
                shouldFocusEntryAfterClick(
                  document.activeElement,
                  e.currentTarget,
                )
              ) {
                e.currentTarget.focus();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") onCardsSearchEnter();
              else if (e.key === "Escape" && cardsWholesalePick) {
                e.preventDefault();
                cancelCardsWholesalePick();
              }
            }}
            aria-label="Scan barcode or search by name (press F2 to focus)"
          />
          <kbd
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md border border-line bg-inset px-1.5 py-0.5 text-[11px] font-bold text-muted"
            title="Press F2 anywhere on the counter to jump back to the barcode box"
          >
            F2
          </kbd>
        </div>
        )}
        {/* Product List (Dec 1, Candela completion T3): the
            on-demand stock-help popup — the same shared popup
            Classic opens with F3 / Alt+L / its function strip;
            Cards key parity opens it with the same keys, and
            this button is the visible open path (label F3). */}
        {!isClassic && (
          <button
            type="button"
            className="shrink-0 rounded-xl border border-line bg-panel px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-semibold text-muted shadow-sm transition hover:text-ink active:scale-[0.97]"
            onClick={() => setCardsProductListOpen(true)}
            aria-pressed={cardsProductListOpen}
            title="Open the product list — search, check stock, add items (F3 / Alt+L)"
          >
            Product List{" "}
            <kbd className="rounded border border-line bg-inset px-1 text-[10px] font-bold">
              F3
            </kbd>
          </button>
        )}
        {/* Shift Close / My Today (Dec 3 ~18:42, owner order):
            in-place popups over the counter — the open bill is
            untouched. Same popups Classic opens from its
            function bar. */}
        <button
          type="button"
          className={`shrink-0 rounded-xl border px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-bold shadow-sm transition active:scale-[0.97] ${
            sessionState === "open"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              : sessionState === "closed"
                ? "border-line bg-panel text-muted"
                : "border-amber-500/50 bg-amber-500/10 text-amber-300"
          }`}
          onClick={() => {
            // Session ON: pill is information only, no popup.
            // Not open / closed: the blocking popup is already
            // up; unknown: retry loading the session state.
            if (shouldOpenSessionPopupFromPill(sessionState)) {
              void loadSession();
            }
          }}
          title={
            sessionState === "open"
              ? "Session is ON for today"
              : "Session — opening float, session on/off for today"
          }
        >
          {sessionState === "open"
            ? `Session ON · ${tillLabel(tillCounterNo)} · Float ${formatPaisa(sessionFloatPaisa)}`
            : sessionState === "closed"
              ? `Session OFF · ${tillLabel(tillCounterNo)} · Open Session`
              : `Open Session · ${tillLabel(tillCounterNo)}`}
        </button>
        {!isClassic && (
          <>
            {canDo("expenses") && (
            <>
            <button
              type="button"
              className="shrink-0 rounded-xl border border-red-500/40 bg-red-500/10 px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-bold text-red-300 shadow-sm transition hover:brightness-110 active:scale-[0.97]"
              onClick={() => setTillMoneyPopup("expense")}
              aria-pressed={tillMoneyPopup === "expense"}
              title="Add an expense at this counter — a Cash expense reduces today's expected cash"
            >
              Expense
            </button>
            </>
            )}
            {(canDo("expenses") || canDo("customer_receipt")) && (
            <button
              type="button"
              className="shrink-0 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-bold text-emerald-300 shadow-sm transition hover:brightness-110 active:scale-[0.97]"
              onClick={() => setTillMoneyPopup("receiving")}
              aria-pressed={tillMoneyPopup === "receiving"}
              title="Cash received at this counter without a bill or credit — increases today's expected cash"
            >
              Receiving
            </button>
            )}
            {canDo("expenses") && (
            <button
              type="button"
              className="shrink-0 rounded-xl border border-rose-500/40 bg-rose-500/10 px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-bold text-rose-300 shadow-sm transition hover:brightness-110 active:scale-[0.97]"
              onClick={() => setTillMoneyPopup("owner_out")}
              aria-pressed={tillMoneyPopup === "owner_out"}
              title="Cash paid to the Head Office account from this counter — reduces today's expected cash"
            >
              Head Office
            </button>
            )}
            {canDo("supplier_payment") && (
            <button
              type="button"
              className="shrink-0 rounded-xl border border-red-500/40 bg-red-500/10 px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-bold text-red-300 shadow-sm transition hover:brightness-110 active:scale-[0.97]"
              onClick={() => setTillMoneyPopup("supplier_payment")}
              aria-pressed={tillMoneyPopup === "supplier_payment"}
              title="Pay a supplier from this counter — ledger, drawer, My Today and Day Close update exactly"
            >
              Payment
            </button>
            )}
            {canDo("day_close") && (
            <button
              type="button"
              className="shrink-0 rounded-xl border border-line bg-panel px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-semibold text-muted shadow-sm transition hover:text-ink active:scale-[0.97]"
              onClick={() => setDayClosePopup("today")}
              aria-pressed={dayClosePopup === "today"}
              title="Today's sale summary — cash, card, credit, returns, expenses"
            >
              My Today
            </button>
            )}
            {canDo("day_close") && (
            <button
              type="button"
              className="shrink-0 rounded-xl border border-line bg-panel px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-semibold text-muted shadow-sm transition hover:text-ink active:scale-[0.97]"
              onClick={() => setDayClosePopup("close")}
              aria-pressed={dayClosePopup === "close"}
              title="Close the day — count the cash, write it, press Shift Close"
            >
              Shift Close
            </button>
            )}
          </>
        )}
        {/* Branch ek jagah (owner Dec 16): header pill only,
            display only. Branch change sirf Settings se. */}
        {myTillCounterNo !== null ? (
          <span
            className="shrink-0 rounded-xl border border-[#c88632]/50 bg-[#c88632]/10 px-3 py-2 text-xs font-black text-[#c88632]"
            title="Your own till — your session is separate from every other counter"
          >
            {tillLabel(myTillCounterNo)}
          </span>
        ) : (
        <label className="flex items-center gap-2 text-xs text-muted">
          <input
            className={inputCls}
            style={{ marginTop: 0, width: 64, height: 32, minHeight: 32, fontSize: 12, padding: "0 8px" }}
            type="number"
            min={1}
            max={MAX_COUNTER_NO}
            aria-label="Counter No."
            title={
              myRole === "owner" || myRole === "supervisor"
                ? "Counter No. — this system's own counter (1 to 79; every system a different number)"
                : "Counter No. — set by the owner in Settings"
            }
            readOnly={myRole !== null && myRole !== "owner" && myRole !== "supervisor"}
            value={counterNo}
            onChange={(e) => {
              if (myRole !== null && myRole !== "owner" && myRole !== "supervisor") return;
              const v = parseDeviceCounterNo(
                Math.trunc(Number(e.target.value) || 1),
              );
              setCounterNo(v);
              writeDeviceCounterNo(v);
            }}
          />
        </label>
        )}
        {/* Cards / Classic toggle — this device's preference,
            remembered in localStorage. (Dec 1, design train: the
            List view is removed — Cards + Classic only; a stored
            "list" falls back to Cards in parseRetailCounterView.)
            Classic is desktop-only (Nov 2026): the button hides
            below lg and a stored "classic" renders the card grid
            there. (Dec 2 ~22:31, owner order: the toggle sits at
            the RIGHT end of the strip — after Counter No. here;
            in Classic it sits at the right end of the Bill
            header strip.) */}
        <div
          className="flex shrink-0 rounded-xl border border-line bg-panel p-1 shadow-sm"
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
              onClick={() => changeView(value)}
              aria-pressed={view === value}
              title={
                value === "classic"
                  ? "Classic billing screen — Item ID entry, bill grid, totals rail (desktop only)"
                  : undefined
              }
              className={`${value === "classic" ? "max-lg:hidden " : ""}${
                view === value
                  ? "rounded-lg bg-grad-primary px-2.5 py-1 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                  : "rounded-lg px-2.5 py-1 text-xs font-semibold text-muted transition duration-200 hover:text-ink active:scale-[0.97]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      )}

      {/* Phase 4 (168): a department till — this counter sells only
          one department, so the filter chips are replaced by a plain
          banner naming it. The catalog is already filtered
          server-side; the banner is the cashier's confirmation. */}
      {departmentTill ? (
        <div className="rounded-lg bg-grad-primary px-4 py-2.5 text-sm font-semibold text-white shadow">
          This counter only sells {departmentTill.name} — Counter {counterNo}
        </div>
      ) : (
        <>
      {/* (155) Department filter chips — only when the tenant has
          departments. "All" + "General" (products with no
          department) + one chip per department. Departments are a
          counter-organisation dimension, not separate tills: the
          bill, the branch and the counter stay exactly as they are. */}
      {/* Department filter chips — hidden in Classic: they filter
          the product shelf, and Classic has no shelf (owner rule:
          the grid fills only from scan/entry). */}
      {departments.length > 0 && !isClassic && (
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter products by department"
        >
          {[
            { id: "all", name: "All" },
            { id: "general", name: "General" },
            ...departments.map((d) => ({ id: d.id, name: d.name })),
          ].map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setDeptFilter(chip.id)}
              aria-pressed={deptFilter === chip.id}
              className={
                deptFilter === chip.id
                  ? "rounded-full bg-grad-primary px-3.5 py-1.5 text-sm font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                  : "rounded-full border border-line bg-panel px-3.5 py-1.5 text-sm font-semibold text-muted transition duration-200 hover:text-ink active:scale-[0.97]"
              }
            >
              {chip.name}
            </button>
          ))}
        </div>
      )}
        </>
      )}

      {/* Offline stock line / sync banner removed (owner Dec 18, 2026): sync background only. */}

      {/* (Dec 8 ~19:45, owner Wholesale F7 flow) Cards pending
          strip: the selected Wholesale item waits here —
          Qty Enter -> Price, Price Enter adds it to the list,
          cursor back to the search bar. Esc cancels without
          adding. A locked price shows the product price
          read-only and Qty Enter adds straight away. */}
      {!isClassic && cardsWholesalePick && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2">
          <span
            className="min-w-0 max-w-[320px] truncate text-sm font-semibold text-ink"
            title={cardsWholesalePick.product.name}
          >
            {cardsWholesalePick.product.name}
            {cardsWholesalePick.unit
              ? ` · ${cardsWholesalePick.unit.unit_name}`
              : ""}
          </span>
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-faint">
            Qty
            <input
              ref={cardsWholesaleQtyRef}
              className={`${inputCls} counter-entry-focus`}
              style={{ marginTop: 0, width: 72, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}
              type="number"
              step="any"
              min="0"
              value={cardsWholesaleQtyText}
              onChange={(e) => setCardsWholesaleQtyText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (cardsWholesalePriceEditable) {
                    cardsWholesalePriceRef.current?.focus();
                    cardsWholesalePriceRef.current?.select();
                  } else {
                    commitCardsWholesalePick();
                  }
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelCardsWholesalePick();
                }
              }}
              aria-label="Quantity of the selected item — Enter moves to Price"
            />
          </label>
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-faint">
            Price
            <input
              ref={cardsWholesalePriceRef}
              className={inputCls}
              style={{ marginTop: 0, width: 108, height: 40, minHeight: 40, paddingTop: 0, paddingBottom: 0 }}
              type="text"
              inputMode="decimal"
              placeholder={cardsWholesalePriceEditable ? "Type price" : "—"}
              readOnly={!cardsWholesalePriceEditable}
              value={
                cardsWholesalePriceEditable
                  ? cardsWholesalePriceText
                  : String(
                      priceFor(
                        cardsWholesalePick.product,
                        cardsWholesalePick.unit,
                        Number(cardsWholesaleQtyText) > 0
                          ? Number(cardsWholesaleQtyText)
                          : 1,
                      ).unitPricePaisa / 100,
                    )
              }
              onChange={(e) => setCardsWholesalePriceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitCardsWholesalePick();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelCardsWholesalePick();
                }
              }}
              aria-label="Price in rupees for the selected item — type the wholesale price, Enter adds the item"
            />
          </label>
          {cardsWholesaleError && (
            <span className="text-xs font-semibold text-red-400">
              {cardsWholesaleError}
            </span>
          )}
          <button
            type="button"
            className="shrink-0 rounded-xl border border-line bg-panel px-2 py-2 text-[11px] min-[1400px]:px-3 min-[1400px]:text-xs font-semibold text-muted shadow-sm transition hover:text-ink active:scale-[0.97]"
            onClick={cancelCardsWholesalePick}
            title="Cancel this item without adding it"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Classic view (Nov 2026): the dense billing screen — no
          product shelf, the grid fills only from scan/entry. The
          cards/list layout below is untouched. */}
      {isClassic ? (
        <ClassicCounterView
          onOpenDayClose={canDo("day_close") ? () => setDayClosePopup("close") : undefined}
          onOpenMyToday={canDo("day_close") ? () => setDayClosePopup("today") : undefined}
          onOpenTillExpense={canDo("expenses") ? () => setTillMoneyPopup("expense") : undefined}
          onOpenTillReceiving={canDo("expenses") || canDo("customer_receipt") ? () => setTillMoneyPopup("receiving") : undefined}
          onOpenTillOwnerOut={canDo("expenses") ? () => setTillMoneyPopup("owner_out") : undefined}
          onOpenTillPayment={canDo("supplier_payment") ? () => setTillMoneyPopup("supplier_payment") : undefined}
          entryRef={classicEntryRef}
          billGridRef={classicGridRef}
          search={search}
          searchPending={searchPendingEffective}
          onSearchChange={setSearch}
          onEntrySubmit={onEntrySubmit}
          onEntrySubmitRemote={onEntrySubmitRemote}
          onProductNotFound={(code) => setProductNotFoundCode(code)}
          onCashPaidEmptyCart={() => setCashPaidEmptyOpen(true)}
          onEntryLookupRemote={lookupByCodeRemote}
          onSearchProducts={searchCounterProducts}
          products={products}
          productById={productById}
          priceFor={priceFor}
          lines={lines}
          lineMoney={lineMoney}
          subtotal={subtotal}
          lineDiscountPaisa={lineDiscountPaisa}
          discountPaisa={discountPaisa}
          discountInput={discountInput}
          onDiscountInputChange={changeDiscountInputChecked}
          discountMode={discountMode}
          onDiscountModeChange={changeDiscountMode}
          // (189) Classic's Net Total / change / Pay read the
          // net payable on a mixed bill; the Returns row shows
          // what came off.
          total={netPayable}
          returnsPaisa={returnTotalEstimate}
          cashRefundPaisa={cashRefundEstimate}
          // (Dec 3) The signed net — negative when the returns
          // outweigh the sale; the NET TOTAL band shows it red.
          signedTotalPaisa={signedNetPaisa}
          returnLines={returnLines}
          returnLineAmounts={returnLines.map(
            (l) =>
              returnEstimate?.lines.find((r) => r.saleItemId === l.saleItemId)
                ?.amountPaisa ?? 0,
          )}
          onSetReturnLineQty={setReturnLineQty}
          onRemoveReturnLine={removeReturnLine}
          totalUnits={totalUnits}
          selectedLineKey={selectedLineKey}
          onSelectLine={setSelectedLineKey}
          onSetLineQty={setLineQty}
          onSetLineUnit={setLineUnit}
          onSetLineAmount={setLineAmount}
          floatingPricePending={pendingFloating !== null}
          onSetLineDiscountPercent={setLineDiscountPercent}
          onSetLineUnitDiscount={setLineUnitDiscount}
          onSetLinePriceOverride={setLinePriceOverride}
          canEditPrice={canEditPrice}
          canDiscount={canDo("discount")}
          canHold={canDo("hold_bills")}
          canReturn={canDo("returns")}
          canVoid={canDo("void_bill")}
          canAddCustomer={canDo("customers_manage")}
          negativeStockMode={counterSettings.retail_negative_stock_mode}
          itemWiseSalesperson={counterSettings.retail_item_wise_salesperson_enabled}
          onSetLineSalesperson={setLineSalesperson}
          selectedCustomer={selectedCustomer}
          walkInName={walkInName}
          onWalkInNameChange={setWalkInName}
          customerQuery={customerQuery}
          onCustomerQueryChange={setCustomerQuery}
          customerResults={customerResults}
          customerNoMatch={customerNoMatch}
          onSelectCustomer={attachCustomer}
          onClearCustomer={clearCustomer}
          rateMode={rateMode}
          onRateModeChange={userChangeRateMode}
          rateFocusSignal={rateFocusSignal}
          billProfitPaisa={billProfitPaisa}
          railProfitMode={railProfitMode}
          railCostShown={railCostShown}
          canViewCost={canViewMargin}
          customerFocusSignal={customerFocusSignal}
          retrieveSignal={retrieveSignal}
          returnSignal={returnSignal}
          deleteRowSignal={deleteRowSignal}
          deleteLastSignal={deleteLastSignal}
          slashSignal={slashSignal}
          minusSignal={minusSignal}
          plusFocusSignal={plusFocusSignal}
          productListSignal={productListSignal}
          onRecordMissedSale={recordMissedSale}
          wholesaleApplied={effectiveRate === "wholesale"}
          customerPricesCount={customerPrices?.size ?? 0}
          serialAvailable={serialAvailable}
          scaleConnected={scaleConn !== null}
          liveWeightKg={liveWeightKg}
          onToggleSerialScale={() => void toggleSerialScale()}
          onApplyLiveWeight={applyLiveWeight}
          cashierName={cashierName}
          counterNo={tillCounterNo}
          nextInvoiceNo={nextInvoiceNo}
          branchId={branchId}
          branches={branches}
          onBranchIdChange={(id) => { if (canSwitchBranch) setBranchId(id); }}
          canSwitchBranch={canSwitchBranch}
          onOpenSidebar={toggleRetailSidebar}
          view={view}
          onViewChange={changeView}
          checkoutMethod={checkoutMethod}
          onCheckoutMethodChange={changeCheckoutMethod}
          offeredTenders={offeredTenders}
          receivedRupees={receivedRupees}
          onReceivedRupeesChange={setReceivedRupees}
          onCashPay={payNow}
          splitOpen={splitOpen}
          onToggleSplit={toggleSplit}
          splitAmounts={splitAmounts}
          onSplitAmountChange={(tender, value) => {
            setSplitError(null);
            setSplitAmounts((prev) => ({ ...prev, [tender]: value }));
          }}
          splitBanks={banks}
          splitBankIds={effectiveSplitBanks}
          onSplitBankChange={(tender, id) =>
            setSplitBanks((prev) => ({ ...prev, [tender]: id }))
          }
          onCreateBank={createBank}
          splitLegsTotalPaisa={splitLegsTotalPaisa}
          splitError={splitError}
          onDismissSplitError={dismissSplitError}
          hasCustomer={selectedCustomer !== null}
          busy={busy}
          printReceipt={printReceipt}
          onPrintReceiptChange={setPrintReceipt}
          onHold={holdCurrent}
          onClearBill={clearBill}
          onRefreshRecentSales={loadRecent}
          onRefreshProducts={refreshCatalog}
          held={held}
          onResumeHeld={resumeHeld}
          onDiscardHeld={discardHeld}
          recentSales={recentSales}
          onReprintSale={reprintSale}
          onA4Sale={openA4ForSale}
          onA4Last={openA4ForLast}
          onPrintLast={printLast}
          canPrintLast={lastReceipt !== null || recentSales.length > 0}
          invoicePrinter={invoicePrinter}
          labelPrinter={labelPrinter}
          reportPrinter={reportPrinter}
          schemeDiscountPaisa={schemeDiscountPaisa}
          lineSchemeDiscountsPaisa={lineSchemeDiscountsPaisa}
          schemeFreeValuePaisa={schemeFreeValuePaisa}
          customerDiscountPaisa={customerDiscountPaisa}
          couponsAvailable={coupons.length > 0}
          couponInput={couponInput}
          onCouponInputChange={(v) => {
            setCouponInput(v);
            setCouponNote(null);
          }}
          appliedCouponCode={appliedCouponCode}
          couponDiscountPaisa={couponDiscountPaisa}
          couponNote={couponNote ?? couponPreviewError}
          onApplyCoupon={applyCoupon}
          onRemoveCoupon={removeCoupon}
          onShowBatches={setBatchPopupProductId}
          onShowCreditInfo={() => setCreditInfoOpen(true)}
          creditAllowed={creditAllowed && canDo("credit_sale")}
          onCreditAllowedChange={canDo("credit_sale") ? changeCreditAllowed : undefined}
          customerDiscountAllowed={customerDiscountAllowed && canDo("discount")}
          onCustomerDiscountAllowedChange={canDo("discount") ? changeCustomerDiscountAllowed : undefined}
          customerDiscountPercent={customerDiscountPercentRaw}
          printBalance={printBalance}
          onPrintBalanceChange={setPrintBalance}
          customerTypes={customerTypes}
          customerSecurityOn={customerSecurityOn}
          canSetCredit={canViewMargin}
          onNotice={setNotice}
          schemeNames={(schemeEval?.applications ?? []).map(
            (a) => a.schemeName,
          )}
          schemeFreeLines={(schemeEval?.freeLines ?? []).map((f) => ({
            productId: f.productId,
            qty: f.qty,
            schemeName: f.schemeName,
          }))}
          happyHoursNames={happyHoursLive.map((h) => h.name)}
          loyaltyEnabled={loyaltySettings.enabled}
          loyaltyBalance={loyaltyBalance}
          redeemPoints={redeemPoints}
          onRedeemPointsChange={setRedeemPoints}
          redeemPaisa={redeemPaisa}
          gstLabel={
            gst.enabled
              ? `${gst.inclusive ? "incl. " : ""}GST (${gst.authority}) ${gst.ratePercent}%`
              : null
          }
          gstPaisa={gst.enabled ? taxPreview.tax_paisa : 0}
          note={checkoutNote}
          onNoteChange={setCheckoutNote}
          // (173, Candela C5) The new counter fields, rendered in
          // the C1-reserved slots.
          salespersons={salespersons}
          salespersonId={salespersonId}
          onSalespersonIdChange={setSalespersonId}
          onCreateSalesperson={createSalesperson}
          adjustmentInput={receiptAdjustmentInput}
          onAdjustmentInputChange={changeAdjustmentInputChecked}
          additionalNote={additionalNote}
          onAdditionalNoteChange={setAdditionalNote}
          receiptCopies={receiptCopies}
          onReceiptCopiesChange={setReceiptCopies}
          receiptType={receiptType}
          onReceiptTypeChange={setReceiptType}
          printStickers={printStickers}
          onPrintStickersChange={setPrintStickers}
          onReturnSale={openReturnSale}
          onAddReturnToBill={(sale) => void openReturnSale(sale, "mixed")}
          onOpenManualReturn={() => setManualReturnOpen(true)}
          billInProgress={lines.length > 0}
          errorMsg={errorMsg}
          notice={notice}
          onDismissNotice={() => setNotice(null)}
          onDismissError={dismissTopError}
        />
      ) : (
      <div className="flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          {visibleProducts.length === 0 ? (
            <p className="py-8 text-sm text-muted">
              {searchPendingEffective && search.trim()
                ? "Searching…"
                : products.length === 0
                  ? "No products are available yet. Add products in the Retail Catalog first."
                  : deptFilter !== "all"
                    ? "No products in this department match this search."
                    : "No products match this search."}
            </p>
          ) : (
            <>
            <div className="retail-cards-grid grid gap-3">
              {/* (speed-2000, owner Dec 6) Render cap: at 2000
                  products the grid built 2000 DOM tiles on open
                  and on every keystroke — the freeze risk. The
                  first 240 matches render (same pattern as the
                  F3 Product List's 300-row cap); search narrows
                  the rest. Catalogs under the cap are unchanged. */}
              {visibleProducts.slice(0, 240).map((product) => {
                // (Dec 8 2026, sell without stock) An out-of-stock
                // tile is dead only while the tenant blocks
                // oversells — in warn/allow it stays tappable, and
                // the tile shows its minus figure.
                const out = retailTileDisabled(
                  product.stock_qty,
                  counterSettings.retail_negative_stock_mode,
                );
                const hero = heroByProduct.get(product.id) ?? heroFor(product);
                return (
                  <RetailProductCard
                    key={product.id}
                    name={product.name}
                    category={product.category}
                    pricePaisa={hero.pricePaisa}
                    priceSuffix={hero.priceSuffix}
                    fromLabel={hero.fromLabel}
                    stockQty={product.stock_qty}
                    code={product.barcode ?? product.sku}
                    inCartQty={inCartQty.get(product.id) ?? 0}
                    markdownPercent={product.markdown_percent ?? null}
                    discountPaisa={hero.discountPaisa}
                    disabled={out}
                    showStockNumber
                    onClick={() => {
                      pickProduct(product);
                      // (Dec 3, Cards shortcut parity) Focus
                      // returns to the (now empty) search box —
                      // the Classic resting state: scanner-ready,
                      // and G / + / / / − fire from there. A
                      // floating-price pick parks in the
                      // Enter-price popup instead; that popup
                      // owns focus, so never steal it back.
                      if (product.floating_price !== true) {
                        searchRef.current?.focus();
                      }
                    }}
                  />
                );
              })}
            </div>
            {visibleProducts.length > 240 && (
              <p className="py-3 text-center text-xs text-muted">
                Showing first 240 of {visibleProducts.length} — refine the search
              </p>
            )}
            </>
          )}
        </div>

        {/* Bill rail */}
        <aside ref={billRailRef} className="w-full shrink-0 scroll-mt-20 rounded-2xl border border-line bg-panel p-4 shadow-lg lg:w-[400px] xl:w-[420px]">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[19px] font-bold text-red-400">Current Bill</h2>
            <span className="flex items-baseline gap-2">
              <a
                href="/retail/counter/display"
                target="_blank"
                rel="noreferrer"
                className="text-xs font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                title="Open the customer display in a new window (for a second screen on this device)"
              >
                Customer Display
              </a>
              {lines.length > 0 && (
                <span className="tnum text-xs font-semibold text-muted">
                  {formatBillQty(totalUnits)}{" "}
                  {totalUnits === 1 ? "Item" : "Items"}
                </span>
              )}
              <button
                type="button"
                className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-bold text-muted transition hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                disabled={lines.length === 0}
                onClick={clearBill}
                title="Clear the bill — lines and discount go, the attached customer stays"
              >
                Clear (Ctrl + D)
              </button>
            </span>
          </div>

          {/* Customer picker (039): attaches the shared customer
              record — wholesale customers switch the bill to the
              wholesale rate, and a customer is required for credit. */}
          {/* (Dec 1, design train) No hard border here — the rail
              is already the card; this section is defined by its
              subtle background only (one level of definition, no
              box-in-box). */}
          <div className="mt-3 rounded-xl bg-inset/40 p-3">
            <p className="flex items-baseline gap-2 text-xs font-semibold uppercase tracking-wide text-faint">
              Customer
              {/* (owner Dec 22, 2026) The running invoice number
                  beside Customer — exact next number for this
                  branch + counter from the server; hidden while
                  unknown or scoped to another counter. */}
              {nextInvoiceNo !== null && (
                <span className="tnum text-sm font-bold normal-case tracking-normal text-ink">
                  {nextInvoiceLabel(nextInvoiceNo)}
                </span>
              )}
            </p>
            {selectedCustomer ? (
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">
                    {selectedCustomer.name}
                  </p>
                  <p className="text-xs text-muted">
                    {selectedCustomer.phone} ·{" "}
                    {selectedCustomer.customer_type === "wholesale"
                      ? "Wholesale"
                      : selectedCustomer.customer_type === "distributor"
                        ? "Distributor"
                        : selectedCustomer.customer_type === "none"
                      ? "None"
                      : "Retail"}
                    {" · Credit limit "}
                    {formatPaisa(Number(selectedCustomer.credit_limit_paisa) || 0)}
                  </p>
                  {/* (Dec 2, owner order) ONE balance figure,
                      Candela-style: "Prev. Bal" = the attached
                      customer's outstanding khata balance — the
                      same figure the Classic header strip shows. */}
                  <p className="text-xs text-muted">
                    Prev. Bal {formatPaisa(selectedCustomer.khata_balance_paisa ?? 0)}
                  </p>
                </div>
                <button
                  ref={cardsCustomerClearRef}
                  type="button"
                  className={btnGhostCls}
                  onClick={clearCustomer}
                >
                  Clear
                </button>
                {/* (190, Candela J21) Credit details popup for the
                    attached customer — read-only. */}
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setCreditInfoOpen(true)}
                  title="Credit limit, outstanding, ageing and last payments"
                >
                  Credit
                </button>
              </div>
            ) : (
              <div className="relative mt-2">
                {/* (Dec 2, owner order) "Prev. Bal" with no customer
                    attached (Walking Customer) is Rs 0 — same as
                    the Classic strip. */}
                <p className="mb-1 text-xs text-muted">
                  Prev. Bal {formatPaisa(0)}
                </p>
                {/* (182) Typed walk-in name — a per-bill label for a
                    no-customer sale (printed on the receipt); typing
                    it never creates a customer record. */}
                <input
                  className={inputCls}
                  style={{ marginTop: 0 }}
                  type="text"
                  placeholder="Walking Customer"
                  value={walkInName}
                  onChange={(e) => setWalkInName(e.target.value)}
                  aria-label="Walk-in customer name for this bill (optional)"
                />
                <input
                  ref={cardsCustomerSearchRef}
                  className={inputCls}
                  style={{ marginTop: 8 }}
                  type="text"
                  placeholder="Search customers by name or phone"
                  value={customerQuery}
                  onChange={(e) => setCustomerQuery(e.target.value)}
                  aria-label="Search customers by name or phone"
                />
                {canDo("customers_manage") && (
                <button
                  type="button"
                  className="mt-1.5 text-xs font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => setCardsCustomerFormOpen(true)}
                >
                  + Add customer
                </button>
                )}
                {customerNoMatch && (
                  <p className="absolute inset-x-0 top-full z-20 mt-1 rounded-xl border border-line bg-panel px-2 py-1.5 text-xs text-muted shadow-xl">
                    No customer found
                  </p>
                )}
                {customerResults.length > 0 && (
                  <ul className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-line bg-panel shadow-xl">
                    {customerResults.map((c) => {
                      // (185) Security On: names hidden — card + phone tail.
                      const label = customerListLabel(c, customerSecurityOn);
                      return (
                      <li key={c.id}>
                        <button
                          type="button"
                          className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-raised"
                          onClick={() => attachCustomer(c)}
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-semibold text-ink">{label.title}</span>
                            <span className="block text-[11px] text-muted">{label.subtitle}</span>
                          </span>
                          {isWholesaleCustomerType(c.customer_type) && (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                              Wholesale
                            </span>
                          )}
                        </button>
                      </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            {/* Rate toggle (088, Phase 2 — Xona parity): Retail /
                Wholesale, remembered on this device. (Nov 30:
                Auto removed by owner order — attaching a customer
                switches the toggle to their type, F7/click
                overrides for the bill.) */}
            <div className="mt-3 flex items-center gap-2">
              <span className="text-xs text-muted" id="counter-rate-label">
                Rate
              </span>
              <div
                className="flex shrink-0 rounded-xl border border-line bg-panel p-1 shadow-sm"
                role="group"
                aria-labelledby="counter-rate-label"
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
                    onClick={() => userChangeRateMode(value)}
                    aria-pressed={rateMode === value}
                    title={`${label} rate for this bill`}
                    className={
                      rateMode === value
                        ? value === "wholesale"
                          ? // (Dec 3 ~01:50, owner: "wholesale pr
                            // button ka colror red kr do") Wholesale
                            // active is RED (Classic parity);
                            // Retail active stays green.
                            "rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 hover:bg-red-500 active:scale-[0.97]"
                          : "rounded-lg bg-grad-primary px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                        : "rounded-lg px-3 py-1.5 text-xs font-semibold text-muted transition duration-200 hover:text-ink active:scale-[0.97]"
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {effectiveRate === "wholesale" && (
              <p className="mt-2 rounded-lg bg-amber-500/12 px-2.5 py-1.5 text-xs font-semibold text-amber-200">
                Wholesale rate applied
              </p>
            )}
            {customerPrices !== null && customerPrices.size > 0 && selectedCustomer && (
              <p className="mt-2 rounded-lg bg-emerald-500/12 px-2.5 py-1.5 text-xs font-semibold text-emerald-300">
                Customer prices applied for {selectedCustomer.name} ({customerPrices.size} override{customerPrices.size === 1 ? "" : "s"})
              </p>
            )}
          </div>
          {lines.length === 0 && returnLines.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              No items yet. Scan a barcode or select a product.
            </p>
          ) : (
            /* Bill lines in scan order (the tally rule): the most
               recently scanned/touched line sits at the bottom and
               the list auto-scrolls to it after every add. Each line
               is a Xona-style card: name + remove, Dis% + Price
               boxes, the qty stepper, then Stock + the line total. */
            <div
              ref={billListRef}
              className="mt-3 max-h-[350px] space-y-2 overflow-y-auto pr-0.5"
            >
              <ul className="space-y-2">
                {lines.map((line, lineIndex) => {
                  const step = qtyStepForBaseUnit(line.baseUnit);
                  const product = productById.get(line.productId);
                  const code = lineDisplayCode(product, line.unitId) || null;
                  // (194, owner Dec 3) Cards parity with the
                  // Classic grid: the card total is fully net of
                  // the line's scheme / Default-Discount saving
                  // (the saving itself shows in the Discount
                  // chip beside the item).
                  // (owner Dec 6 ~17:18) Sign-aware: a return
                  // card's saving adds back to its negative
                  // total — −440, not −460.
                  const netTotal =
                    (lineMoney[lineIndex]?.totalPaisa ??
                      computeLineTotalPaisa(line.unitPricePaisa, line.qty)) +
                    (line.qty < 0
                      ? (lineSchemeDiscountsPaisa[lineIndex] ?? 0)
                      : -(lineSchemeDiscountsPaisa[lineIndex] ?? 0));
                  // (Dec 3, owner order) A negative-qty line is a
                  // RETURN line — red card, red figures, the
                  // same treatment the T6 return cards carry.
                  const isReturn = line.qty < 0;
                  return (
                    <li
                      key={line.key}
                      data-line-key={line.key}
                      className={`rounded-xl border px-3 py-2.5 ${
                        // (Dec 3) A return line stays RED even when
                        // selected — the red is the point; the
                        // selection still shows via the qty box.
                        isReturn
                          ? "border-red-500/30 bg-red-500/[0.04]"
                          : selectedLineKey === line.key
                            ? "border-sky-500/50 bg-sky-500/[0.07]"
                            : "border-line bg-inset/40"
                      }`}
                      onClick={() => setSelectedLineKey(line.key)}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="min-w-0 truncate text-[15px] font-bold leading-[20px] text-ink">
                          {line.name}
                          {isReturn && (
                            <span className="ml-1.5 rounded-[5px] bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                              Return
                            </span>
                          )}
                        </p>
                        <button
                          type="button"
                          className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-lg leading-none text-muted transition hover:bg-red-500/10 hover:text-red-300 active:scale-95 max-lg:h-10 max-lg:w-10"
                          onClick={() => setLineQty(line.key, 0)}
                          aria-label={`Remove ${line.name} from the bill`}
                        >
                          ×
                        </button>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] leading-[15px] text-faint">
                        {code && <span className="font-mono">{code}</span>}
                        {line.parentName ? (
                          <span>{code ? " · " : ""}Child of {line.parentName}</span>
                        ) : line.unitName ? (
                          <span>{code ? " · " : ""}{line.unitName}</span>
                        ) : null}
                        <span>
                          {(code || line.unitName) ? " · " : ""}
                          {formatBillQty(line.qty)} ×{" "}
                          {formatPaisa(line.unitPricePaisa)}
                        </span>
                        {line.isTierPrice && (
                          <span className="ml-1.5 rounded-full bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-300">
                            Tier price
                          </span>
                        )}
                        {/* (Dec 2) This line's scheme discount — the
                            Default Discount / promotion saving on
                            THIS item, beside the item itself. */}
                        {(lineSchemeDiscountsPaisa[lineIndex] ?? 0) > 0 && (
                          <span
                            className="ml-1.5 rounded-full bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-300"
                            title="Scheme discount on this line"
                          >
                            Discount −{formatPaisa(lineSchemeDiscountsPaisa[lineIndex])}
                          </span>
                        )}
                        {/* (190, Candela J19) Batch details for the
                            selected card's product — read-only. */}
                        {selectedLineKey === line.key && (
                          <button
                            type="button"
                            className="ml-1.5 rounded-full bg-sky-500/15 px-1.5 py-px text-[10px] font-bold text-sky-300 hover:bg-sky-500/25"
                            onClick={(e) => {
                              e.stopPropagation();
                              setBatchPopupProductId(line.productId);
                            }}
                            title="Batch details for this product at this branch"
                          >
                            Batches
                          </button>
                        )}
                        {line.fromScale && (
                          <span className="ml-1.5 rounded-full bg-sky-500/15 px-1.5 py-px text-[10px] font-bold text-sky-300">
                            Scale
                          </span>
                        )}
                        {/* (170, Candela C2) Flag tags on the line. */}
                        {productById.get(line.productId)?.not_for_discount === true && (
                          <span className="ml-1.5 rounded-full bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                            No discount
                          </span>
                        )}
                        {productById.get(line.productId)?.floating_price === true &&
                          line.priceOverridePaisa === null && (
                            <span className="ml-1.5 rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-bold text-amber-300">
                              Set price
                            </span>
                          )}
                      </p>
                      {/* (Dec 2 ~22:29, owner) The F6 cost readout
                          no longer sits under every card's item
                          name — the last line's unit cost shows
                          below the Total Amount band in the rail,
                          digits only. */}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {/* (188, Candela D3/I3) SP Code — the line's
                            own salesperson, first like Candela.
                            Only while item-wise salesperson is ON;
                            blank = the bill salesperson. */}
                        {counterSettings.retail_item_wise_salesperson_enabled && (
                          <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                            SP
                            <select
                              className="h-8 rounded-lg border border-line bg-panel px-1.5 text-xs font-semibold text-ink outline-none"
                              value={line.salespersonId ?? ""}
                              onChange={(e) =>
                                setLineSalesperson(line.key, e.target.value || null)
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
                          </label>
                        )}
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                          Disc %
                          <LineDiscountPercentInput
                            className="h-8 w-16 rounded-lg border border-line bg-panel px-2 text-center text-xs font-semibold text-ink outline-none disabled:opacity-40"
                            placeholder=""
                            totalPercent={totalDiscountPercent({ lineDiscPaisa: Math.abs(lineMoney[lineIndex]?.discountPaisa ?? 0) + (lineSchemeDiscountsPaisa[lineIndex] ?? 0), unitPricePaisa: line.priceOverridePaisa ?? line.unitPricePaisa, qty: line.qty })}
                            onInput={(input) => setLineDiscountPercent(line.key, input)}
                            ariaLabel={`Discount percent for ${line.name}`}
                            title={
                              productById.get(line.productId)?.not_for_discount === true
                                ? "No discount on this product"
                                : "Line discount in percent — empty means no discount"
                            }
                            disabled={productById.get(line.productId)?.not_for_discount === true || !canDo("discount")}
                          />
                        </label>
                        {/* U.Dist (Dec 1, Candela completion T3):
                            per-unit discount in rupees — typing
                            sets the line discount (U.Dist × qty);
                            the Dis% box updates to match. */}
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                          U.Dist
                          <UnitDiscountInput
                            unitDiscPaisa={
                              line.qty !== 0
                                ? // (owner Dec 6 ~17:18) A return
                                  // card shows its per-unit
                                  // discount too (manual magnitude
                                  // + Default-Discount saving over
                                  // |qty|) — the DISC figure's own
                                  // per-unit slice.
                                  (Math.abs(
                                    lineMoney[lineIndex]?.discountPaisa ?? 0,
                                  ) +
                                    (lineSchemeDiscountsPaisa[lineIndex] ??
                                      0)) /
                                  Math.abs(line.qty)
                                : 0
                            }
                            onInput={(input) =>
                              setLineUnitDiscount(line.key, input)
                            }
                            ariaLabel={`Unit discount in rupees for ${line.name}`}
                            title={
                              productById.get(line.productId)?.not_for_discount === true
                                ? "No discount on this product"
                                : "Discount per unit in rupees — empty means no discount"
                            }
                            disabled={productById.get(line.productId)?.not_for_discount === true || !canDo("discount")}
                            className="tnum h-8 w-16 rounded-lg border border-line bg-panel px-2 text-center text-xs font-semibold text-ink outline-none disabled:opacity-40"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                          Price
                          <input
                            className="h-8 w-24 rounded-lg border border-line bg-panel px-2 text-center text-xs font-semibold text-ink outline-none disabled:opacity-40"
                            type="text"
                            inputMode="decimal"
                            value={String(
                              (line.priceOverridePaisa ?? line.unitPricePaisa) / 100,
                            )}
                            onChange={(e) => setLinePriceOverride(line.key, e.target.value)}
                            aria-label={`Price in rupees for ${line.name}`}
                            title={
                              productById.get(line.productId)?.allow_price_change === false
                                ? "This product does not allow a price change"
                                : !canEditPrice && productById.get(line.productId)?.floating_price !== true
                                  ? "Price changes are not allowed for cashiers — ask a supervisor"
                                  : "Line price in rupees — clear to restore the catalog price"
                            }
                            disabled={
                              (productById.get(line.productId)?.allow_price_change === false ||
                                !canEditPrice) &&
                              productById.get(line.productId)?.floating_price !== true
                            }
                          />
                        </label>
                        {/* Unit picker (T1): re-express the line in
                            another unit of the product — base qty
                            constant, rate from the unit's price.
                            Only when the product has pack units. */}
                        {(() => {
                          const p = productById.get(line.productId);
                          if (!p || p.units.length === 0) return null;
                          return (
                            <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
                              Unit
                              <select
                                className="h-8 rounded-lg border border-line bg-panel px-1.5 text-xs font-semibold text-ink outline-none"
                                value={line.unitId ?? ""}
                                onChange={(e) =>
                                  setLineUnit(line.key, e.target.value || null)
                                }
                                aria-label={`Unit for ${line.name}`}
                              >
                                <option value="">
                                  {retailUnitLabel(p.base_unit)}
                                </option>
                                {p.units.map((u) => (
                                  <option key={u.id} value={u.id}>
                                    {u.unit_name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        })()}
                        {/* Sell by amount (T1) REMOVED Dec 2
                            (owner order "Price ki EK hi field
                            ho"): the per-line Amt Rs input goes
                            with the Classic entry AMT field —
                            one price field only. setLineAmount
                            support stays for any other surface. */}
                        {/* Qty stepper grouped in ONE bordered pill
                            (− qty +), like the reference bill card. */}
                        <span className="ml-auto flex shrink-0 items-center overflow-hidden rounded-full border border-line bg-panel">
                          <button
                            type="button"
                            className="grid h-8 w-8 place-items-center text-[15px] font-bold leading-none text-ink2 transition hover:bg-raised active:scale-95 max-lg:h-11 max-lg:w-11"
                            onClick={() => setLineQty(line.key, line.qty - step)}
                            aria-label={`Decrease quantity for ${line.name}`}
                          >
                            −
                          </button>
                          <LineQtyInput
                            qty={line.qty}
                            onQty={(n) => setLineQty(line.key, n)}
                            ariaLabel={`Quantity for ${line.name}`}
                            allowNegative
                          />
                          <button
                            type="button"
                            className="grid h-8 w-8 place-items-center text-[15px] font-bold leading-none text-ink2 transition hover:bg-raised active:scale-95 max-lg:h-11 max-lg:w-11"
                            onClick={() => setLineQty(line.key, line.qty + step)}
                            aria-label={`Increase quantity for ${line.name}`}
                          >
                            +
                          </button>
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline justify-between">
                        <span
                          className={
                            shortProductIds.has(line.productId)
                              ? "text-xs font-bold text-red-400"
                              : "text-xs text-muted"
                          }
                        >
                          Stock: {product ? formatBillQty(product.stock_qty) : "—"}
                        </span>
                        <span
                          className={`tnum text-sm font-bold ${
                            isReturn ? "text-red-300" : "text-ink"
                          }`}
                        >
                          {formatPaisa(netTotal)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {/* (189) Return lines riding this bill — negative
                  cards after the sale cards: the goods come back,
                  their value comes off the total. Qty edits clamp
                  to what is still returnable on the original
                  line; × removes the line. */}
              {returnLines.length > 0 && (
                <ul className="mt-2 space-y-2">
                  {returnLines.map((rl) => {
                    const amount =
                      returnEstimate?.lines.find(
                        (r) => r.saleItemId === rl.saleItemId,
                      )?.amountPaisa ?? 0;
                    return (
                      <li
                        key={rl.key}
                        className="rounded-xl border border-red-500/30 bg-red-500/[0.04] px-3 py-2.5"
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="min-w-0 truncate text-[15px] font-bold leading-[20px] text-ink">
                            {rl.name}
                            <span className="ml-1.5 rounded-[5px] bg-red-500/15 px-1.5 py-px text-[10px] font-bold text-red-300">
                              Return
                            </span>
                          </p>
                          <button
                            type="button"
                            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-lg leading-none text-muted transition hover:bg-red-500/10 hover:text-red-300 active:scale-95 max-lg:h-10 max-lg:w-10"
                            onClick={() => removeReturnLine(rl.key)}
                            aria-label={`Remove return of ${rl.name} from the bill`}
                          >
                            ×
                          </button>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] leading-[15px] text-faint">
                          {rl.unitName && <span>{rl.unitName} · </span>}
                          <span>
                            {formatBillQty(rl.qty)} ×{" "}
                            {formatPaisa(rl.unitPricePaisa)} · from bill{" "}
                            {returnBillRef}
                          </span>
                        </p>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="flex shrink-0 items-center overflow-hidden rounded-full border border-line bg-panel">
                            <button
                              type="button"
                              className="grid h-8 w-8 place-items-center text-[15px] font-bold leading-none text-ink2 transition hover:bg-raised active:scale-95 max-lg:h-11 max-lg:w-11"
                              onClick={() =>
                                setReturnLineQty(rl.key, rl.qty - 1)
                              }
                              aria-label={`Decrease return quantity for ${rl.name}`}
                            >
                              −
                            </button>
                            <LineQtyInput
                              qty={rl.qty}
                              onQty={(n) => setReturnLineQty(rl.key, n)}
                              ariaLabel={`Return quantity for ${rl.name}`}
                            />
                            <button
                              type="button"
                              className="grid h-8 w-8 place-items-center text-[15px] font-bold leading-none text-ink2 transition hover:bg-raised active:scale-95 max-lg:h-11 max-lg:w-11"
                              onClick={() =>
                                setReturnLineQty(rl.key, rl.qty + 1)
                              }
                              aria-label={`Increase return quantity for ${rl.name}`}
                            >
                              +
                            </button>
                          </span>
                          <span className="tnum text-sm font-bold text-red-300">
                            −{formatPaisa(amount)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* (Dec 2 ~22:14, owner order — Candela rail, Cards
              parity) The same ticks + stock fields Classic's
              rail carries, in the same order and style: Allowed
              / % Age Allowed / Print Balance, the just-punched
              item's name, then On Hand Qty, MultiSum Qty,
              MultiSum Price, Pieces / Carton, Items Disc as
              label + value boxes. The two MultiSum rows the
              totals dl carried move up into this block. */}
          <div className="mt-4 space-y-1 border-t border-line pt-2.5">
            <div className="flex min-h-[22px] flex-wrap items-center gap-x-4 gap-y-0.5">
              {/* (Dec 3, Candela per-bill ticks) All three ticks
                  are bill-level and tickable on any bill —
                  Walking Customer included. "Allowed" gates
                  this bill's credit path only; it writes
                  nothing to the customer record. */}
              <label
                className="flex items-center gap-1.5 text-xs font-semibold text-muted"
                title="Allow this bill to be sold on credit"
              >
                <input
                  type="checkbox"
                  checked={creditAllowed}
                  disabled={!canDo("credit_sale")}
                  onChange={(e) => changeCreditAllowed(e.target.checked)}
                  aria-label="Allowed (this bill may be sold on credit)"
                />
                Allowed
              </label>
              <label
                className="flex items-center gap-1.5 text-xs font-semibold text-muted"
                title="Percentage discounts (customer % and Receipt Disc %) apply to this bill"
              >
                <input
                  type="checkbox"
                  checked={customerDiscountAllowed && canDo("discount")}
                  disabled={!canDo("discount")}
                  onChange={(e) =>
                    changeCustomerDiscountAllowed(e.target.checked)
                  }
                  aria-label="% Age Allowed (percentage discounts apply to this bill)"
                />
                % Age Allowed
              </label>
              <label
                className="flex items-center gap-1.5 text-xs font-semibold text-muted"
                title="Print the customer's balance (Outstanding Balance / Balance on Credit) on the slip"
              >
                <input
                  type="checkbox"
                  checked={printBalance}
                  onChange={(e) => setPrintBalance(e.target.checked)}
                  aria-label="Print Balance (print the customer's balance on the slip)"
                />
                Print Balance
              </label>
            </div>
            <p
              className="flex min-h-[22px] items-center truncate text-xs font-semibold text-ink"
              title={multiSumProduct ? multiSumProduct.name : "No item selected"}
            >
              {multiSumProduct ? (
                multiSumProduct.name
              ) : (
                <span className="font-normal text-faint">No item selected</span>
              )}
            </p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">On Hand Qty</dt>
                <dd
                  className={`tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold ${
                    multiSumProduct &&
                    (multiSumProduct.stock_qty < 0 ||
                      shortProductIds.has(multiSumProduct.id))
                      ? "text-red-300"
                      : "text-ink"
                  }`}
                  title={
                    multiSumProduct
                      ? `${multiSumProduct.name} — On Hand ${formatBillQty(multiSumProduct.stock_qty)}`
                      : "No item selected"
                  }
                >
                  {multiSumProduct
                    ? formatBillQty(multiSumProduct.stock_qty)
                    : "—"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">MultiSum Qty</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title={
                    multiSum && multiSum.lineCount >= 2 && multiSumProduct
                      ? `${multiSumProduct.name} — MultiSum Qty ${formatBillQty(multiSum.baseQty)} ${multiSumProduct.base_unit} (${multiSum.lineCount} lines)`
                      : "The selected item's combined quantity when it is on 2+ bill lines"
                  }
                >
                  {multiSum && multiSum.lineCount >= 2 && multiSumProduct
                    ? `${formatBillQty(multiSum.baseQty)} ${multiSumProduct.base_unit}`
                    : "0"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">MultiSum Price</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title={
                    multiSum && multiSum.lineCount >= 2 && multiSumProduct
                      ? `${multiSumProduct.name} — MultiSum Price ${formatPaisa(multiSum.totalPaisa)} (${multiSum.lineCount} lines)`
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
                    multiSumProduct
                      ? `${multiSumProduct.name} — ${cardsPiecesPerCarton} pieces per ${cardsCartonUnit ? cardsCartonUnit.unit_name : "carton"}`
                      : "No item selected"
                  }
                >
                  {multiSumProduct
                    ? `${cardsPiecesPerCarton}${cardsCartonUnit ? ` / ${cardsCartonUnit.unit_name}` : ""}`
                    : "—"}
                </dd>
              </div>
              <div className="flex min-h-[22px] items-center justify-between gap-1.5">
                <dt className="shrink-0 text-xs text-faint">Items Disc</dt>
                <dd
                  className="tnum min-w-[72px] rounded-md border border-line bg-panel px-2.5 py-0.5 text-right text-xs font-bold text-ink"
                  title="The selected item's discount on this line (line discount + product discount)"
                >
                  {formatPaisa(cardsFocusLineDiscPaisa)}
                </dd>
              </div>
            </dl>
          </div>

          {/* (Dec 2, owner: "side cart abe b achaa ni lg raha")
              Cards totals get the Classic rail's premium
              treatment: one measured row rhythm (min-h-[32px],
              centred), one right-aligned figure column (the
              Discount / Coupon computed figures sit in a reserved
              slot styled like every other figure — no floating
              fragments), and hairlines between the groups
              (Items/Units/Subtotal | discounts | tax/returns |
              Total Amount band). Presentation only. */}
          <dl className="mt-4 border-t border-line pt-2 text-sm">
            <div className="flex min-h-[32px] items-center justify-between gap-2">
              <dt className="text-muted">Items</dt>
              <dd className="tnum font-semibold text-ink">{lines.length}</dd>
            </div>
            <div className="flex min-h-[32px] items-center justify-between gap-2">
              <dt className="text-muted">Units</dt>
              <dd className="tnum font-semibold text-ink">{formatBillQty(totalUnits)}</dd>
            </div>
            {/* MultiSum rows moved up into the Candela fields
                block above (Dec 2 ~22:14) — the figures live in
                the MultiSum Qty / MultiSum Price boxes there. */}
            {showCardsSubtotal && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">Subtotal</dt>
                <dd className="tnum font-semibold text-ink">{formatPaisa(subtotal)}</dd>
              </div>
            )}
            {/* (Dec 2 spacing redesign, owner: side-cart elements
                glued) Input rows carry py-[3px] so the ~42px
                inputCls inputs have air above/below inside the
                32px rhythm; the figure slot sits 10px from the
                input and the input shrinks (min-w-0) instead of
                touching the slot at narrow column widths. */}
            <div className="flex min-h-[32px] items-center justify-between gap-2 border-t border-line py-[3px]">
              <dt className="text-muted">
                Discount
                <span className="ml-2 inline-flex overflow-hidden rounded-lg border border-line">
                  {(["rupees", "percent"] as BillDiscountMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => changeDiscountMode(m)}
                      disabled={m === "percent" && !customerDiscountAllowed}
                      aria-pressed={discountMode === m}
                      className={`px-2 py-0.5 text-[11px] font-bold disabled:opacity-40 ${
                        discountMode === m
                          ? "bg-grad-primary text-white"
                          : "text-muted hover:text-ink"
                      }`}
                    >
                      {m === "rupees" ? "Rs" : "%"}
                    </button>
                  ))}
                </span>
              </dt>
              <dd className="flex min-w-0 items-center gap-2.5">
                <input
                  ref={cardsDiscountRef}
                  className={`${inputCls} min-w-0`}
                  style={{ marginTop: 0, width: 120 }}
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={discountInput}
                  readOnly={!canDo("discount")}
                  disabled={discountMode === "percent" && !customerDiscountAllowed}
                  onChange={(e) => changeDiscountInputChecked(e.target.value)}
                  onKeyDown={(e) => {
                    // (Dec 6, owner: Enter moves to the next
                    // field) With the split open, Enter lands on
                    // the first split amount field; otherwise it
                    // stays put (End / Pay completes, as before).
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (splitOpen) {
                      const first = document.getElementById(
                        `split-amount-${offeredTenders[0]}`,
                      ) as HTMLInputElement | null;
                      first?.focus();
                      first?.select();
                    }
                  }}
                  aria-label={discountMode === "percent" ? "Discount in percent" : "Discount in rupees"}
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
                coupon, Cards parity with the Classic rail row.
                Renders only when the tenant has active coupons. */}
            {coupons.length > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2 py-[3px]">
                <dt className="text-muted">Coupon</dt>
                <dd className="flex min-w-0 items-center gap-2.5">
                  <input
                    className={`${inputCls} min-w-0`}
                    style={{ marginTop: 0, width: 120 }}
                    type="text"
                    placeholder="Code"
                    value={couponInput}
                    onChange={(e) => {
                      setCouponInput(e.target.value);
                      setCouponNote(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyCoupon();
                      }
                    }}
                    aria-label="Gift coupon code"
                  />
                  {appliedCouponCode ? (
                    <button
                      type="button"
                      className="rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-muted hover:text-ink"
                      onClick={removeCoupon}
                    >
                      Remove
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-muted hover:text-ink"
                      onClick={applyCoupon}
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
            {coupons.length > 0 && (couponNote ?? couponPreviewError) && (
              <div className="flex min-h-[24px] items-center justify-end">
                <span className="text-xs font-semibold text-red-300">
                  {couponNote ?? couponPreviewError}
                </span>
              </div>
            )}
            {lineDiscountPaisa > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">Line discounts</dt>
                <dd className="tnum font-semibold text-emerald-300">
                  −{formatPaisa(lineDiscountPaisa)}
                </dd>
              </div>
            )}
            {customerDiscountPaisa > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">
                  Customer Discount
                  <span className="block text-xs text-faint">
                    {customerDiscountPercent}% for {selectedCustomer?.name ?? "customer"}
                  </span>
                </dt>
                <dd className="tnum font-semibold text-emerald-300">
                  −{formatPaisa(customerDiscountPaisa)}
                </dd>
              </div>
            )}
            {(schemeDiscountPaisa > 0 || schemeFreeValuePaisa > 0) && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">
                  Scheme savings
                  {schemeEval && schemeEval.applications.length > 0 && (
                    <span className="block text-xs text-faint">
                      {schemeEval.applications.map((a) => a.schemeName).join(", ")}
                    </span>
                  )}
                </dt>
                <dd className="tnum font-semibold text-emerald-300">
                  −{formatPaisa(schemeDiscountPaisa + schemeFreeValuePaisa)}
                </dd>
              </div>
            )}
            {happyHoursLive.length > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="font-semibold text-amber-300">
                  Happy Hours live
                  <span className="block text-xs font-normal text-faint">
                    {happyHoursLive.map((h) => h.name).join(", ")}
                  </span>
                </dt>
                <dd className="tnum font-semibold text-amber-300">ON</dd>
              </div>
            )}
            {(schemeEval?.freeLines ?? []).map((f, i) => (
              <div key={i} className="flex min-h-[32px] items-center justify-between gap-2 text-xs">
                <dt className="text-muted">
                  Free: {lines.find((l) => l.productId === f.productId)?.name ?? "Item"} × {f.qty}
                  <span className="block text-faint">{f.schemeName}</span>
                </dt>
                <dd className="font-semibold text-emerald-300">FREE</dd>
              </div>
            ))}
            {loyaltySettings.enabled && selectedCustomer && (
              <>
                <div className="flex min-h-[32px] items-center justify-between gap-2">
                  <dt className="text-muted">Loyalty points balance</dt>
                  <dd className="tnum font-semibold text-ink">
                    {loyaltyBalance === null ? "…" : `${loyaltyBalance} pts`}
                  </dd>
                </div>
                <div className="flex min-h-[32px] items-center justify-between gap-2 py-[3px]">
                  <dt className="text-muted">Redeem points</dt>
                  <dd>
                    <input
                      className={`${inputCls} min-w-0`}
                      style={{ marginTop: 0, width: 120 }}
                      type="text"
                      inputMode="numeric"
                      placeholder="0"
                      value={redeemPoints}
                      onChange={(e) => setRedeemPoints(e.target.value)}
                      aria-label="Loyalty points to redeem"
                    />
                  </dd>
                </div>
                {redeemPaisa > 0 && (
                  <div className="flex min-h-[32px] items-center justify-between gap-2">
                    <dt className="text-muted">Points value</dt>
                    <dd className="tnum font-semibold text-emerald-300">
                      −{formatPaisa(redeemPaisa)}
                    </dd>
                  </div>
                )}
              </>
            )}
            {/* (Dec 2) Group hairline above the tax/returns group
                — renders only when one of its rows does, so it
                is never orphaned. */}
            {((gst.enabled && taxPreview.tax_paisa > 0) ||
              returnTotalEstimate > 0 ||
              cashRefundEstimate > 0) && (
              <div className="border-t border-line" />
            )}
            {gst.enabled && taxPreview.tax_paisa > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">
                  {gst.inclusive
                    ? `incl. GST (${gst.authority}) ${gst.ratePercent}%`
                    : `GST (${gst.authority}) ${gst.ratePercent}%`}
                </dt>
                <dd className="tnum font-semibold text-ink">
                  {formatPaisa(taxPreview.tax_paisa)}
                </dd>
              </div>
            )}
            {/* (189) Mixed bill: what the carried returns take
                off, and the cash back when they outweigh the
                bill — the Total Amount below is the net payable. */}
            {returnTotalEstimate > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">Returns</dt>
                <dd className="tnum font-semibold text-red-300">
                  −{formatPaisa(returnTotalEstimate)}
                </dd>
              </div>
            )}
            {cashRefundEstimate > 0 && (
              <div className="flex min-h-[32px] items-center justify-between gap-2">
                <dt className="text-muted">Cash refund</dt>
                <dd className="tnum font-semibold text-red-300">
                  {formatPaisa(cashRefundEstimate)}
                </dd>
              </div>
            )}
            {/* Owner Dec 10 ~11:59: Net Total line compact, Rs
                amount acha nahi lag raha — Cards band now matches
                Classic's premium Net Total band: emerald band,
                uppercase label, 28px extrabold amount. */}
            <div
              className={`mt-2 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 ${
                signedNetPaisa < 0 ? "border-red-500/40 bg-red-500/10" : "net-total-band"
              }`}
            >
              <dt
                className={`text-[11px] font-extrabold uppercase tracking-[0.12em] ${
                  signedNetPaisa < 0 ? "text-red-300" : "net-total-band-text"
                }`}
              >
                Total Amount
              </dt>
              {/* (Dec 2 ~22:27, owner) The F8 profit figure no
                  longer sits inside this band — it (and the F6
                  cost figure) moved below the band, right-
                  aligned, digits only (Cards has no Balance
                  row; payment lives in the checkout modal). The
                  band is one fixed premium shape (28px total,
                  Classic parity) in every state. (Dec 3) When the returns
                  outweigh the sale the band shows the signed
                  negative net in red — the cash refund row above
                  carries what goes back. */}
              <dd
                className={`tnum whitespace-nowrap font-display text-[28px] font-extrabold leading-none tracking-tight ${
                  signedNetPaisa < 0 ? "text-red-300" : "net-total-band-text"
                }`}
              >
                {formatPaisa(signedNetPaisa < 0 ? signedNetPaisa : netPayable)}
              </dd>
            </div>
            {/* (Dec 2 ~22:27 + ~22:29, owner) F8 profit + F6 cost
                figures below the Total Amount band (Cards has
                no Balance row — payment lives in the checkout
                modal), digits only, slightly bigger type on one
                row. Same figures + rules as Classic's
                below-Balance row: owner/supervisor only, the row
                keeps its height while F6/F8 are off.
                (Dec 3 ~00:13, owner) F6 cost FULL LEFT in sky
                blue (its own colour); F8 profit stays right-
                aligned (emerald/red, unchanged) — same
                arrangement as Classic. */}
            {billProfitPaisa !== null && (
              <div className="flex min-h-[18px] items-center justify-between gap-3 pt-1">
                <span
                  className={`tnum text-sm font-semibold leading-none text-sky-300${
                    railCostShown && cardsSelectedUnitCostPaisa !== null
                      ? ""
                      : " invisible"
                  }`}
                  title={
                    cardsSelectedUnitCostPaisa !== null && cardsLastLine
                      ? `Line cost ${formatPaisa(Math.round(cardsSelectedUnitCostPaisa * cardsLastLine.qty))} — F6 hides cost`
                      : undefined
                  }
                >
                  {formatPaisaDigits(cardsSelectedUnitCostPaisa ?? 0)}
                </span>
                <span
                  className={`tnum text-sm font-bold leading-none ${
                    ((railProfitMode === "all" ? billProfitPaisa : cardsSelectedProfitPaisa) ?? 0) < 0 ? "text-red-300" : "text-emerald-300"
                  }${railProfitMode !== "hidden" ? "" : " invisible"}`}
                  title={
                    railProfitMode === "all"
                      ? "Profit of all bill items (bill total minus item costs) — F8 shows selected item profit"
                      : "Selected item profit (selected line total minus its cost) — F8 again shows profit of all bill items"
                  }
                >
                  {formatPaisaDigits((railProfitMode === "all" ? billProfitPaisa : cardsSelectedProfitPaisa) ?? 0)}
                </span>
              </div>
            )}
            {/* (Dec 22, 2026, owner) Cash Paid + Balance in the
                Cards rail, the same field and the same typed
                amount as Classic: type the cash received, the
                change/due shows at once, and End in the field
                completes the sale (pay + print) through payNow
                with the same short/over validation. Cards had
                no Cash Paid field before, so the typed amount
                could neither be entered nor seen here while
                payNow still read it. Hidden while the split
                section is open, exactly like Classic — the
                split's own Remaining line carries the figure. */}
            {!splitOpen && (
              <>
                <div className="flex min-h-[32px] items-center justify-between gap-2 border-t border-line py-[3px]">
                  <dt className="text-muted">Cash Paid</dt>
                  <dd>
                    <input
                      className={`${inputCls} min-w-0`}
                      style={{ marginTop: 0, width: 120 }}
                      type="text"
                      inputMode="decimal"
                      placeholder="0"
                      value={receivedRupees}
                      onFocus={(e) => {
                        // (Owner Jan 2 2027) Empty cart: Cash
                        // Paid takes no typing — the popup
                        // explains, and focus returns to the
                        // search box, ready for items. This
                        // focus guard is the catch-all for
                        // every arrival route (click, Tab,
                        // rail navigation).
                        if (cashPaidEntryBlocked(linesRef.current.length)) {
                          setCashPaidEmptyOpen(true);
                          e.currentTarget.blur();
                          searchRef.current?.focus();
                        }
                      }}
                      onChange={(e) => {
                        // Focus can already sit in the field
                        // when the last line leaves the bill —
                        // the keystroke still never lands.
                        if (cashPaidEntryBlocked(linesRef.current.length)) {
                          setCashPaidEmptyOpen(true);
                          return;
                        }
                        setReceivedRupees(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (shouldPayOnCashPaidEnd(e)) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (openCounterPopupLabels().length === 0) {
                            payNow();
                          }
                          return;
                        }
                        // Enter stays put in Cash Paid — End /
                        // the Pay button completes, as in Classic.
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.stopPropagation();
                        }
                      }}
                      data-cash-paid="1"
                      aria-label="Cash paid in rupees"
                    />
                  </dd>
                </div>
                <div className="flex min-h-[32px] items-center justify-between gap-2 border-b border-line">
                  <dt className="text-muted">Balance</dt>
                  <dd
                    className={`tnum whitespace-nowrap text-[15px] font-extrabold ${
                      receivedPaisa === null
                        ? "text-ink"
                        : receivedPaisa - netPayable >= 0
                          ? "text-emerald-300"
                          : "text-red-300"
                    }`}
                  >
                    {receivedPaisa === null
                      ? "—"
                      : receivedPaisa - netPayable >= 0
                        ? `Change ${formatPaisa(receivedPaisa - netPayable)}`
                        : `Due ${formatPaisa(netPayable - receivedPaisa)}`}
                  </dd>
                </div>
              </>
            )}
          </dl>

          {errorMsg && (
            <p className="mt-3 flex items-start justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200">
              <span className="min-w-0 flex-1">{errorMsg}</span>
              {/* × (owner Dec 3: every bar carries a cross) —
                  closes this error instance; a fresh error
                  shows again. */}
              <button
                type="button"
                onClick={dismissTopError}
                aria-label="Dismiss message"
                title="Dismiss"
                className="shrink-0 rounded-md px-1.5 text-base leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
              >
                ×
              </button>
            </p>
          )}
          {notice && (
            <div className="mt-3 flex items-start justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm text-emerald-200">
              <span className="min-w-0 flex-1">{notice}</span>
              {/* × + 8s auto-dismiss (owner report Nov 22): same
                  dismissible notice as Classic — see the timer on
                  the notice state. */}
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss notice"
                title="Dismiss"
                className="shrink-0 rounded-md px-1.5 text-base leading-none text-emerald-200/70 transition hover:bg-emerald-500/10 hover:text-emerald-200"
              >
                ×
              </button>
            </div>
          )}
          {notice && lastReceipt && (
            <>
              <button
                type="button"
                className={`${btnCls} mt-3 w-full`}
                onClick={() => window.print()}
              >
                Print Receipt
              </button>
              {/* A4 Sales Invoice (owner Dec 12, 2026 — Nimbus-style
                  A4): preview the last bill as an office invoice
                  and print it on A4. */}
              <button
                type="button"
                className={`${btnGhostCls} mt-2 w-full`}
                onClick={() => setA4Receipt(lastReceipt)}
                title="Preview this bill as an A4 Sales Invoice and print it"
              >
                A4 Invoice
              </button>
            </>
          )}

          {/* (Dec 3, rail split — Cards parity) The split amounts
              set in the rail, same section as Classic; Checkout
              completes the split directly while it is open. */}
          {splitOpen && (
            <div className="mt-3">
              <SplitRailSection
                tenders={offeredTenders}
                amounts={splitAmounts}
                onAmountChange={(tender, value) => {
                  setSplitError(null);
                  setSplitAmounts((prev) => ({ ...prev, [tender]: value }));
                }}
                banks={banks}
                bankIds={effectiveSplitBanks}
                onBankChange={(tender, id) =>
                  setSplitBanks((prev) => ({ ...prev, [tender]: id }))
                }
                onCreateBank={createBank}
                totalPaisa={netPayable}
                legsTotalPaisa={splitLegsTotalPaisa}
                hasCustomer={selectedCustomer !== null}
                creditAllowed={creditAllowed}
                error={splitError}
                onDismissError={dismissSplitError}
              />
            </div>
          )}

          <div className="mt-4 space-y-2">
            {/* Checkout (145, Xona): one dark-navy button carrying
                the total — F6 opens the modal, F8 completes inside
                it. Credit lives in the modal's Payment Status
                (UNPAID / PARTIAL PAID) when a customer is attached;
                there is no separate Add to Credit button any more.
                (Dec 3) With the rail split open, this button
                completes the split from the rail instead. */}
            <button
              type="button"
              className="w-full rounded-xl bg-[#414b58] px-4 py-[14px] text-base font-bold text-white shadow transition hover:bg-[#4d5969] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={lines.length === 0 || busy}
              onClick={payNow}
              title={
                splitOpen
                  ? "Complete the split payment (End)"
                  : checkoutMethod === "bank_transfer"
                    ? "Complete the bank transfer sale (End) — no popup"
                    : "Pay now (End) — no popup"
              }
            >
              {splitOpen
                ? `Split - End — ${formatPaisa(netPayable)}`
                : checkoutMethod === "bank_transfer"
                  ? `Bank Transfer - End — ${formatPaisa(netPayable)}`
                  : `Pay - End — ${formatPaisa(netPayable)}`}
            </button>
            <button
              type="button"
              className={`${btnGhostCls} w-full ${splitOpen ? "border-[#414b58] bg-[#414b58] text-white" : ""}`}
              disabled={lines.length === 0}
              onClick={toggleSplit}
              aria-pressed={splitOpen}
              title="Split this bill across payment methods — set the amounts in the rail, no popup"
            >
              Split
            </button>
            {canDo("hold_bills") && (
              <button
                type="button"
                className={`${btnGhostCls} w-full`}
                disabled={lines.length === 0}
                onClick={holdCurrent}
                title="Hold this bill — shared with this shop's counters (Alt+G)"
              >
                Hold Bill
              </button>
            )}
            {/* Print on/off (Dec 3, Cards shortcut parity): the
                same "Print" checkbox Classic carries in its
                side cart by the Pay row, bound to the same
                state F12 flips — in Cards the toggle was
                invisible and afterSale never printed. */}
            <label
              className="flex items-center gap-1.5 text-xs font-semibold text-muted"
              title="Print the receipt when the sale completes (F12 toggles)"
            >
              <input
                type="checkbox"
                checked={printReceipt}
                onChange={(e) => setPrintReceipt(e.target.checked)}
              />
              Print
            </label>
          </div>

          {recentSales.length > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <h3 className="text-sm font-semibold text-ink">Recent Bills</h3>
              <ul className="mt-2 space-y-1.5 text-xs text-muted">
                {recentSales.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2">
                    <span>
                      {tillLabel(s.counter_no)} ·{" "}
                      {saleMethodDisplay(s.payment_method, s.split_legs, formatPaisa)} ·{" "}
                      {new Date(s.created_at).toLocaleTimeString("en-PK", {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </span>
                    <span className="tnum font-semibold text-ink2">
                      {formatPaisa(s.total_paisa)}
                    </span>
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-ink2 transition hover:bg-raised hover:text-ink"
                        onClick={() => void reprintSale(s.id)}
                        aria-label={`Print receipt for the ${formatPaisa(s.total_paisa)} bill`}
                      >
                        Print
                      </button>
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-ink2 transition hover:bg-raised hover:text-ink"
                        onClick={() => void openA4ForSale(s.id)}
                        aria-label={`A4 invoice for the ${formatPaisa(s.total_paisa)} bill`}
                        title="Preview this bill as an A4 Sales Invoice"
                      >
                        A4
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
      )}

      {/* Sticky mobile bill bar (Nov 2026): on a phone the bill rail
          stacks below the whole product grid, so without this the
          cashier scrolls past every product to reach Checkout. The
          bar shows the running total + Checkout (same action as the
          rail's button) and a View bill shortcut that scrolls to the
          rail. Only below lg, only while the bill has lines; the
          checkout modal (z-50) covers it when open. Desktop never
          renders it (lg:hidden). */}
      {lines.length > 0 && (
        <div className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel/95 px-4 pb-3 pt-3 backdrop-blur-xl lg:hidden">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              className={`${btnGhostCls} shrink-0`}
              onClick={() =>
                billRailRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                })
              }
            >
              View bill
            </button>
            <button
              type="button"
              className="w-full rounded-xl bg-[#414b58] px-4 py-3 text-base font-bold text-white shadow transition hover:bg-[#4d5969] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={busy}
              onClick={payNow}
              title={
                splitOpen
                  ? "Complete the split payment (End)"
                  : checkoutMethod === "bank_transfer"
                    ? "Complete the bank transfer sale (End) — no popup"
                    : "Pay now (End) — no popup"
              }
            >
              {splitOpen
                ? "Split"
                : checkoutMethod === "bank_transfer"
                  ? "Bank Transfer"
                  : "Pay"}{" "}
              — {formatPaisa(netPayable)}
            </button>
          </div>
        </div>
      )}

      {/* Held bills — shared across this shop's counters (179):
          server holds + holds on this device still waiting to sync.
          Hidden in Classic: Retrieve opens the same list as a
          panel, so the strip would only duplicate it below the
          fold. */}
      {!isClassic && (
      <section className="rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-sm font-semibold text-ink">
          Held Bills{" "}
          <span className="font-normal text-muted">
            — shared across this shop's counters (pending sync = still on this device only)
          </span>
        </h2>
        {held.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No held bills.</p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2">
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
                  className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm"
                >
                  <span className="text-ink2">
                    {bill.lines.length} item(s) · {formatPaisa(heldTotal)} ·{" "}
                    {COUNTER_TENDER_LABELS[bill.tender ?? "cash"]}
                    {bill.customer ? ` · ${bill.customer.name}` : ""} ·{" "}
                    {new Date(bill.savedAt).toLocaleTimeString("en-PK", {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                    {bill.pendingSync ? " · pending sync" : ""}
                  </span>
                  <button type="button" className={btnGhostCls} disabled={!canDo("hold_bills")} onClick={() => resumeHeld(bill)}>
                    Resume
                  </button>
                  <button type="button" className={btnGhostCls} disabled={!canDo("hold_bills")} onClick={() => discardHeld(bill)}>
                    Discard
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}

      {/* Offline Sales Queue / Recently Synced UI removed (owner Dec 18, 2026): sync background only. */}


      {/* The armed receipt slip — print-only on screen (see
          RetailReceipt); globals.css isolates it at 80mm in print. */}
      {lastReceipt && (
        <RetailReceipt receipt={lastReceipt} printBalance={printBalance} />
      )}

      {/* A4 Sales Invoice preview (owner Dec 12, 2026 —
          Nimbus-style A4): the modal shows the invoice on screen
          at A4 width; Print sends ONLY it (it carries
          .print-top, so the thermal slip behind it stays out of
          the job) on a named A4 page. Closing leaves the armed
          thermal receipt exactly as it was. */}
      {a4Receipt && (
        <div
          className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="A4 Sales Invoice preview"
        >
          <div className="w-full max-w-[880px]">
            <div className="no-print mb-3 flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-white">
                A4 Sales Invoice — {a4Receipt.billRef}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="rounded-xl bg-white px-4 py-2 text-sm font-bold text-neutral-900 shadow hover:bg-neutral-100"
                  onClick={() => window.print()}
                >
                  Print A4 Invoice
                </button>
                <button
                  type="button"
                  className="rounded-xl border border-white/40 px-4 py-2 text-sm font-bold text-white hover:bg-white/10"
                  onClick={() => setA4Receipt(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <RetailA4Invoice
              receipt={a4Receipt}
              printBalance={printBalance}
              preview
            />
          </div>
        </div>
      )}

      {/* Shift Close / My Today popups (Dec 3 ~18:42): in place
          over the counter — the open bill is untouched. */}
      {sessionBlocking && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Session"
          >
            <div className="w-full max-w-xl rounded-2xl border border-line bg-panel p-5 shadow-2xl">
              <div className="mb-3 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={leaveSessionGate}
                  className="rounded-xl border border-line bg-raised px-4 py-2 text-sm font-bold text-ink transition hover:bg-panel"
                  aria-label="Back"
                >
                  ← Back
                </button>
                <button
                  type="button"
                  onClick={leaveSessionGate}
                  className="rounded-xl border border-line bg-raised px-4 py-2 text-sm font-bold text-ink transition hover:bg-panel"
                  aria-label="Close session popup"
                  title="Close (Esc)"
                >
                  ✕ Close
                </button>
              </div>
              <SessionCard
                counterNo={tillCounterNo}
                branchId={branchId || "all"}
                onAlreadyOpen={(floatPaisa) => {
                  // Session ON popup gaib nahi (owner Dec 19
                  // Counter2): card ON kahe to gate foran band.
                  if (sessionScope) {
                    setScopedSession({ scope: sessionScope, state: "open", floatPaisa });
                  }
                }}
                onChanged={() => {
                  // Session opened / re-opened — punching
                  // starts; header pill shows the float.
                  if (sessionScope) {
                    setScopedSession((prev) => ({
                      scope: sessionScope,
                      state: "open",
                      floatPaisa: prev?.floatPaisa ?? 0,
                    }));
                  }
                  void loadSession();
                }}
              />
              <p className="mt-3 text-center text-sm font-semibold text-muted">
                Punching starts after the session is open. Back / Esc
                leaves this popup without opening a session.
              </p>
            </div>
          </div>
        )}
      {dayClosePopup && (
        <DayClosePopup
          mode={dayClosePopup}
          counterNo={tillCounterNo}
          branchId={branchId}
          heldBillsPending={held.length}
          onOpenHeldBills={() => {
            setDayClosePopup(null);
            setRetrieveSignal((v) => v + 1);
          }}
          onClose={() => {
            setDayClosePopup(null);
            void loadSession();
          }}
          onShiftClosed={() => {
            // Owner Dec 17: same Shift Close screen par Session
            // OFF + opening float/Open Session button. Popup band
            // nahi; punching gate peeche ready rehta hai.
            if (sessionScope) {
              setScopedSession((prev) => ({
                scope: sessionScope,
                state: "closed",
                floatPaisa: prev?.floatPaisa ?? 0,
              }));
            }
            void loadSession();
          }}
          onSessionOpened={() => {
            setDayClosePopup(null);
            void loadSession();
          }}
        />
      )}
      {tillMoneyPopup && (
        <TillMoneyPopup
          canCustomerReceipt={canDo("customer_receipt")}
          canGeneralReceiving={canDo("expenses")}
          mode={tillMoneyPopup}
          branchId={branchId}
          branchName={branches.find((b) => b.id === branchId)?.name ?? "Branch"}
          counterNo={tillCounterNo}
          onClose={() => setTillMoneyPopup(null)}
          onSaved={(message) => setNotice(message)}
        />
      )}

      {/* Product List popup (Dec 1, Candela completion T3) —
          Cards view's copy of the shared popup (Classic renders
          its own inside ClassicCounterView). Rendered BEFORE the
          Enter-price popup below so a floating-price pick's
          price prompt always lands on top. A pick is the card
          pick (addLine at qty 1); the popup itself closes on a
          floating pick. */}
      {!isClassic && cardsProductListOpen && (
        <ProductListPopup
          products={products}
          priceFor={priceFor}
          canViewCost={canViewMargin}
          wholesale={rateMode === "wholesale"}
          fetchRemoteProducts={searchCounterProducts}
          onPick={(product) => {
            // (Dec 8 ~19:45) Wholesale: close into the pending
            // Qty -> Price strip; Retail keep-open multi-add.
            if (rateMode === "wholesale") setCardsProductListOpen(false);
            pickProduct(product);
            return true;
          }}
          onClose={() => {
            setCardsProductListOpen(false);
            // (Dec 3, Cards shortcut parity) Closing the list
            // returns focus to the search box — the resting
            // state the shortcut map fires from.
            searchRef.current?.focus();
          }}
          onRecordMissedSale={recordMissedSale}
        />
      )}

      {/* Cards key parity popups (Dec 1, design train) — the
          Cards copies of the Classic key surfaces, rendered
          before the Enter-price popup so a floating-price
          prompt always lands on top. */}

      {/* Delete row (Home, Cards): type the row serial number +
          Enter -> that line is deleted (Classic Home behaviour). */}
      {!isClassic && cardsDeleteRowOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Delete row"
          onClick={closeCardsDeleteRow}
        >
          <div
            className="w-[min(320px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Delete row</h2>
              <DialogCloseButton
                onClose={closeCardsDeleteRow}
                label="Close delete row"
              />
            </div>
            <p className="mt-1 text-xs text-muted">
              Type the row serial number (1–{lines.length}) and press
              Enter — that line is deleted.
            </p>
            <input
              className={`${inputCls} tnum`}
              type="number"
              min={1}
              step={1}
              autoFocus
              value={cardsDeleteRowText}
              onChange={(e) => {
                setCardsDeleteRowText(e.target.value);
                setCardsDeleteRowError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitCardsDeleteRow();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeCardsDeleteRow();
                }
              }}
              aria-label="Row serial number to delete"
              placeholder="Row number"
            />
            {cardsDeleteRowError && (
              <p className="mt-2 text-xs font-semibold text-red-400">
                {cardsDeleteRowError}
              </p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={closeCardsDeleteRow}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969]"
                onClick={submitCardsDeleteRow}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Retrieve (Alt+T, Cards): the held bills as a centred
          popup — the same list the Held Bills section below
          shows, through the same Resume/Discard handlers. */}
      {!isClassic && cardsRetrieveOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Retrieve held bill"
          onClick={() => setCardsRetrieveOpen(false)}
        >
          <div
            className="w-[min(560px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Retrieve — Held Bills</h2>
              <DialogCloseButton
                onClose={() => setCardsRetrieveOpen(false)}
                label="Close retrieve"
              />
            </div>
            {held.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No held bills.</p>
            ) : (
              <ul className="mt-3 max-h-[50vh] space-y-2 overflow-y-auto">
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
                      className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 flex-1 text-ink2">
                        {bill.lines.length} item(s) · {formatPaisa(heldTotal)} ·{" "}
                        {COUNTER_TENDER_LABELS[bill.tender ?? "cash"]}
                        {bill.customer ? ` · ${bill.customer.name}` : ""} ·{" "}
                        {new Date(bill.savedAt).toLocaleTimeString("en-PK", {
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                        {bill.pendingSync ? " · pending sync" : ""}
                      </span>
                      <button
                        type="button"
                        className={btnGhostCls}
                        disabled={!canDo("hold_bills")}
                        onClick={() => {
                          setCardsRetrieveOpen(false);
                          resumeHeld(bill);
                        }}
                      >
                        Resume
                      </button>
                      <button
                        type="button"
                        className={btnGhostCls}
                        disabled={!canDo("hold_bills")}
                        onClick={() => discardHeld(bill)}
                      >
                        Discard
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Recent Bills (F9, Cards): today's bills — the same
          popup Classic opens; Return opens the line-level form,
          Void opens the void form below (same API + rules as
          Classic's Return-panel void). */}
      {!isClassic && cardsRecentBillsOpen && (
        <RecentBillsScreen
          canReturn={canDo("returns")}
          canVoid={canDo("void_bill")}
          onClose={() => setCardsRecentBillsOpen(false)}
          onReprintSale={reprintSale}
          onA4Sale={openA4ForSale}
          onReturnSale={(row) => {
            setCardsRecentBillsOpen(false);
            void openReturnSale(row);
          }}
          onAddReturnToBill={(row) => {
            setCardsRecentBillsOpen(false);
            void openReturnSale(row, "mixed");
          }}
          onOpenManualReturn={() => {
            setCardsRecentBillsOpen(false);
            setManualReturnOpen(true);
          }}
          onVoidSale={(row) => {
            setCardsRecentBillsOpen(false);
            setCardsVoidTarget(row);
            setCardsVoidPin("");
            setCardsVoidReason("");
            setCardsVoidError(null);
          }}
        />
      )}

      {/* Void bill (Cards, from Recent Bills): reason +
          supervisor password — the same form Classic's Return panel
          runs, same POST. */}
      {!isClassic && cardsVoidTarget && canDo("void_bill") && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Void bill"
          onClick={() => setCardsVoidTarget(null)}
        >
          <div
            className="w-[min(360px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">
                Void bill {saleSlipRef(cardsVoidTarget)}
              </h2>
              <DialogCloseButton
                onClose={() => setCardsVoidTarget(null)}
                label="Close void bill"
              />
            </div>
            <p className="mt-1 text-xs text-muted">
              {formatPaisa(cardsVoidTarget.total_paisa)}
              {cardsVoidTarget.customer_name
                ? ` · ${cardsVoidTarget.customer_name}`
                : ""}{" "}
              — stock returns, the bill is reversed. A supervisor password
              and a reason are required.
            </p>
            <label className="mt-3 block text-xs font-semibold text-muted">
              Reason
              <input
                className={inputCls}
                type="text"
                autoFocus
                value={cardsVoidReason}
                onChange={(e) => setCardsVoidReason(e.target.value)}
                aria-label="Void reason"
                placeholder="Why is this bill being voided?"
              />
            </label>
            <label className="mt-2 block text-xs font-semibold text-muted">
              Supervisor password
              <input
                className={`${inputCls} tnum`}
                type="password"
                autoComplete="off"
                value={cardsVoidPassword}
                onChange={(e) => setCardsVoidPin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitCardsVoid();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setCardsVoidTarget(null);
                  }
                }}
                aria-label="Supervisor password"
                placeholder="Password"
              />
            </label>
            {cardsVoidError && (
              <p className="mt-2 text-xs font-semibold text-red-400">
                {cardsVoidError}
              </p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={() => setCardsVoidTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={
                  cardsVoidBusy ||
                  cardsVoidPassword.trim() === "" ||
                  cardsVoidReason.trim() === ""
                }
                onClick={() => void submitCardsVoid()}
              >
                {cardsVoidBusy ? "Voiding…" : "Void bill"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* User Price popup (T1, Candela completion): a
          floating-price product asks its price at add time.
          Enter loads the line at that price; Esc / backdrop
          cancels the add. Centred, small type, Classic flat
          style — the same popup family as Delete row. */}
      {pendingFloating && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Enter price"
          onClick={closeFloatingPrice}
        >
          <div
            className="w-[min(320px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Enter price</h2>
              <DialogCloseButton
                onClose={closeFloatingPrice}
                label="Close enter price"
              />
            </div>
            <p className="mt-1 text-xs text-muted">
              {pendingFloating.product.name}
              {pendingFloating.unit
                ? ` · ${pendingFloating.unit.unit_name}`
                : ""}{" "}
              has a floating price — type its price in rupees and
              press Enter.
            </p>
            <input
              className={`${inputCls} tnum`}
              type="text"
              inputMode="decimal"
              autoFocus
              value={floatingPriceText}
              onChange={(e) => {
                setFloatingPriceText(e.target.value);
                setFloatingPriceError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitFloatingPrice();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeFloatingPrice();
                }
              }}
              aria-label={`Price in rupees for ${pendingFloating.product.name}`}
              placeholder="Price (Rs)"
            />
            {floatingPriceError && (
              <p className="mt-2 text-xs font-semibold text-red-400">
                {floatingPriceError}
              </p>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={closeFloatingPrice}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969]"
                onClick={submitFloatingPrice}
              >
                Add item
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Punch-time negative-stock Yes/No (owner Dec 9 2026
          ~08:38, Nimbus-style, premium): the add is parked —
          Yes lands the item (stock goes negative on sale),
          No/Esc/× adds nothing. Yes is the first button so the
          popup opens with it focused: Enter = Yes, arrows move
          to No, Esc = No. */}
      {/* (Owner Jan 1 2027) Product-not-found popup: a submitted
          code that exists nowhere in Products. Information only —
          no quick-add (owner has not approved one). OK / Esc /
          click outside closes it and the cursor returns to the
          search box, scanner-ready. */}
      {productNotFoundCode !== null && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label="Product not found"
          onClick={() => setProductNotFoundCode(null)}
        >
          <div
            className="w-[min(420px,94vw)] overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 bg-gradient-to-r from-[#b08d57] to-[#9c554d] px-5 py-4 text-white">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/20">
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3 2.5 20h19L12 3z" />
                  <path d="M12 10v4" />
                  <path d="M12 17.5h.01" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-extrabold leading-tight">
                  Product not found
                </h2>
                <p className="truncate text-xs font-semibold text-white/85">
                  Code {productNotFoundCode}
                </p>
              </div>
              <DialogCloseButton
                onClose={() => setProductNotFoundCode(null)}
                label="Close product not found"
              />
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-ink2">
                {productNotFoundMessage(productNotFoundCode)}
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  autoFocus
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#9c4a44] px-4 py-3 text-sm font-extrabold text-white shadow-sm ring-1 ring-[#bfa06f]/60 transition hover:bg-[#8a4038] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#9c4a44]/40"
                  onClick={() => {
                    setProductNotFoundCode(null);
                    requestAnimationFrame(() => searchRef.current?.focus());
                  }}
                >
                  OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* (Owner Jan 2 2027) Cash Paid on an empty bill popup:
          the cashier tried to type Cash Paid with no items on
          the bill (click, Classic Slash / Minus cycle, Tab) —
          information only, plain English: add items first.
          OK / Esc / click outside closes it. */}
      {cashPaidEmptyOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label="Cash Paid — the bill is empty"
          onClick={() => setCashPaidEmptyOpen(false)}
        >
          <div
            className="w-[min(420px,94vw)] overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 bg-gradient-to-r from-[#b08d57] to-[#9c554d] px-5 py-4 text-white">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/20">
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3 2.5 20h19L12 3z" />
                  <path d="M12 10v4" />
                  <path d="M12 17.5h.01" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-extrabold leading-tight">
                  {CASH_PAID_EMPTY_CART_TITLE}
                </h2>
                <p className="truncate text-xs font-semibold text-white/85">
                  No items on this bill yet
                </p>
              </div>
              <DialogCloseButton
                onClose={() => setCashPaidEmptyOpen(false)}
                label="Close Cash Paid notice"
              />
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-ink2">
                {CASH_PAID_EMPTY_CART_MESSAGE}
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  autoFocus
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#9c4a44] px-4 py-3 text-sm font-extrabold text-white shadow-sm ring-1 ring-[#bfa06f]/60 transition hover:bg-[#8a4038] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#9c4a44]/40"
                  onClick={() => {
                    setCashPaidEmptyOpen(false);
                    requestAnimationFrame(() => searchRef.current?.focus());
                  }}
                >
                  OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingNegativeAdd && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Stock is short — add anyway?"
          onClick={() => answerPendingNegativeAdd(false)}
        >
          <div
            className="w-[min(420px,94vw)] overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 bg-gradient-to-r from-[#b08d57] to-[#9c554d] px-5 py-4 text-white">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/20">
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 3 2.5 20h19L12 3z" />
                  <path d="M12 10v4" />
                  <path d="M12 17.5h.01" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-extrabold leading-tight">
                  Stock is short
                </h2>
                <p className="truncate text-xs font-semibold text-white/85">
                  {pendingNegativeAdd.product.name}
                  {pendingNegativeAdd.unit
                    ? ` · ${pendingNegativeAdd.unit.unit_name}`
                    : ""}
                </p>
              </div>
              <DialogCloseButton
                onClose={() => answerPendingNegativeAdd(false)}
                label="Close stock warning"
              />
            </div>
            <div className="px-5 py-4">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl border border-line bg-raised px-2 py-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-muted">
                    In stock
                  </div>
                  <div
                    className={`text-lg font-extrabold leading-tight ${
                      pendingNegativeAdd.available <= 0
                        ? "text-red-600"
                        : "text-ink"
                    }`}
                  >
                    {formatBillQty(pendingNegativeAdd.available)}
                  </div>
                </div>
                <div className="rounded-xl border border-line bg-raised px-2 py-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-muted">
                    This bill needs
                  </div>
                  <div className="text-lg font-extrabold leading-tight text-ink">
                    {formatBillQty(pendingNegativeAdd.required)}
                  </div>
                </div>
                <div className="rounded-xl border border-red-200 bg-red-50 px-2 py-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-wide text-red-500">
                    After sale
                  </div>
                  <div className="text-lg font-extrabold leading-tight text-red-600">
                    {formatBillQty(
                      pendingNegativeAdd.available -
                        pendingNegativeAdd.required,
                    )}
                  </div>
                </div>
              </div>
              <p className="mt-3 text-sm text-ink2">
                Adding this item will take the stock{" "}
                <span className="font-bold text-red-600">negative</span>.
                Add it anyway?
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#9c4a44] px-4 py-3 text-sm font-extrabold text-white shadow-sm ring-1 ring-[#bfa06f]/60 transition hover:bg-[#8a4038] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#9c4a44]/40"
                  onClick={() => answerPendingNegativeAdd(true)}
                >
                  Yes, add item
                  <kbd className="rounded bg-white/25 px-1.5 py-0.5 text-[10px] font-bold">
                    Enter
                  </kbd>
                </button>
                <button
                  type="button"
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-line bg-panel px-4 py-3 text-sm font-extrabold text-ink transition hover:bg-raised focus:outline-none focus-visible:ring-4 focus-visible:ring-slate-400/40"
                  onClick={() => answerPendingNegativeAdd(false)}
                >
                  No
                  <kbd className="rounded bg-raised px-1.5 py-0.5 text-[10px] font-bold text-muted">
                    Esc
                  </kbd>
                </button>
              </div>
              <p className="mt-3 text-center text-[11px] text-muted">
                Arrow keys move between Yes and No
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Negative-stock confirm (187, Candela completion T4 —
          Candela O5): warn mode asks before the sale oversells.
          "Sell anyway" replays the same completion with the
          confirmation flag; "Go back" leaves the bill untouched.
          Same centred popup family as Enter price. */}
      {negativeStockConfirm && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Stock is short"
          onClick={() => setNegativeStockConfirm(null)}
        >
          <div
            className="w-[min(360px,94vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-ink">Stock is short</h2>
              <DialogCloseButton
                onClose={() => setNegativeStockConfirm(null)}
                label="Close stock warning"
              />
            </div>
            {negativeStockConfirm.shortfalls.length > 0 ? (
              <div className="mt-1 space-y-1">
                {negativeStockConfirm.shortfalls.map((s) => (
                  <p key={s.productId} className="text-xs text-muted">
                    Only {s.available} in stock for &ldquo;{s.name}&rdquo; — the
                    bill needs {s.required}.
                  </p>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted">
                {negativeStockConfirm.message ?? "Stock is short for this bill."}
              </p>
            )}
            <p className="mt-2 text-xs text-muted">
              Selling anyway will take the stock negative. The sale
              is recorded with this warning.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={() => setNegativeStockConfirm(null)}
              >
                Go back
              </button>
              <button
                type="button"
                className="rounded-[5px] bg-[#414b58] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#4d5969]"
                onClick={() => {
                  const pending = negativeStockConfirm.pending;
                  setNegativeStockConfirm(null);
                  negativeStockConfirmedRef.current = true;
                  void completeCheckoutSale(pending.approvalPassword, pending.overrides, { fromRail: pending.fromRail });
                }}
              >
                Sell anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cash-short / cash-zyada block popup (owner Dec 15, 2026):
          English, sound on open, KOI button nahi — Esc ya click
          outside band hota hai, cashier cash theek kare. */}
      {cashShortPopup && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label={
            cashShortPopup.kind === "short"
              ? "Payment short"
              : cashShortPopup.kind === "missing"
                ? "Type Cash Paid first"
                : "Payment too much"
          }
          onClick={closeCashShortPopup}
        >
          <div
            className="w-[min(380px,94vw)] rounded-[5px] border-2 border-red-600 bg-panel p-5 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-xl font-black text-red-600">
              {cashShortPopup.kind === "short"
                ? "Payment short"
                : cashShortPopup.kind === "missing"
                  ? "Type Cash Paid first"
                  : "Payment too much"}
            </h2>
            <p className="mt-2 text-base font-bold text-ink">
              {cashShortPopup.kind === "short"
                ? `Cash is short by ${formatPaisa(cashShortPopup.amountPaisa)}`
                : cashShortPopup.kind === "missing"
                  ? "Cash Paid is empty. Type the cash received, then press End."
                  : `Cash is ${formatPaisa(cashShortPopup.amountPaisa)} too much`}
            </p>
            <div className="mt-3 space-y-1 text-sm text-muted">
              <p>
                Bill total:{" "}
                <span className="font-bold text-ink">
                  {formatPaisa(cashShortPopup.totalPaisa)}
                </span>
              </p>
              <p>
                Cash received:{" "}
                <span className="font-bold text-ink">
                  {formatPaisa(cashShortPopup.receivedPaisa)}
                </span>
              </p>
            </div>
            <p className="mt-4 text-xs text-muted">
              {cashShortPopup.kind === "short"
                ? "Take the full cash first. Press Esc or click outside to close."
                : cashShortPopup.kind === "missing"
                  ? "Press Esc or click outside to close, then type Cash Paid."
                  : "Extra cash can be at most Rs 4,999. Press Esc or click outside to close."}
            </p>
          </div>
        </div>
      )}

      {/* Supervisor password only (owner Dec 17, 2026): over-limit
          credit asks the password in this small popup — the checkout
          popup never opens on the counter, on any path. */}
      {creditApprovalNeeded && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Supervisor password"
        >
          <div className="w-[min(360px,94vw)] rounded-2xl border border-line bg-panel p-5 shadow-2xl">
            <h2 className="text-base font-black text-ink">Supervisor password</h2>
            <p className="mt-1 text-sm text-muted">
              This bill is over the customer credit limit. Enter the
              supervisor password to complete it.
            </p>
            {modalError && (
              <p className="mt-2 text-sm font-semibold text-red-600">{modalError}</p>
            )}
            <input
              type="password"
              autoFocus
              value={creditPassword}
              onChange={(e) => setCreditPin(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && creditPassword.trim()) {
                  const pending = pendingCreditApprovalRef.current;
                  void completeCheckoutSale(creditPassword.trim(), pending?.overrides, {
                    fromRail: pending?.fromRail,
                  }).then((result) => {
                    if (result === "completed" || result === "queued-offline") {
                      setCreditApprovalNeeded(false);
                      setCreditPin("");
                      pendingCreditApprovalRef.current = null;
                    }
                  });
                }
                if (e.key === "Escape") {
                  setCreditApprovalNeeded(false);
                  setCreditPin("");
                }
              }}
              placeholder="Supervisor password"
              className="mt-3 w-full rounded-xl border border-line bg-inset px-3 py-2.5 text-base font-bold text-ink outline-none focus:border-[#9c4a44]"
            />
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className="flex-1 rounded-xl border border-line bg-panel px-3 py-2.5 text-sm font-bold text-ink"
                onClick={() => {
                  setCreditApprovalNeeded(false);
                  setCreditPin("");
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !creditPassword.trim()}
                className="flex-1 rounded-xl bg-[#9c4a44] px-3 py-2.5 text-sm font-bold text-white disabled:opacity-50"
                onClick={() => {
                  const pending = pendingCreditApprovalRef.current;
                  void completeCheckoutSale(creditPassword.trim(), pending?.overrides, {
                    fromRail: pending?.fromRail,
                  }).then((result) => {
                    if (result === "completed" || result === "queued-offline") {
                      setCreditApprovalNeeded(false);
                      setCreditPin("");
                      pendingCreditApprovalRef.current = null;
                    }
                  });
                }}
              >
                Complete Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {/* (190, Candela completion T7) Read-only popups: batch
          details (J19) and credit details (J21). */}
      {batchPopupProductId && (
        <BatchDetailsPopup
          productId={batchPopupProductId}
          branchId={branchId || null}
          onClose={() => setBatchPopupProductId(null)}
        />
      )}
      {creditInfoOpen && selectedCustomer && (
        <CreditInfoPopup
          customerId={selectedCustomer.id}
          onClose={() => setCreditInfoOpen(false)}
        />
      )}

      {/* Line return modal (173, Candela C5) — opened from the
          Classic Sales Return panel's Return button. (189) In
          mixed mode the same form adds the lines to the open
          bill instead of recording a standalone return. */}
      {returnTarget && canDo("returns") && (
        <ReturnModal
          billRef={returnTarget.billRef}
          totalPaisa={returnTarget.totalPaisa}
          lines={returnTarget.lines}
          mode={returnTarget.mode}
          saleContext={returnTarget.saleContext}
          onClose={() => setReturnTarget(null)}
          onSubmit={
            returnTarget.mode === "mixed" ? addReturnToBill : submitReturn
          }
        />
      )}

      {belowCostPopup && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4 am-overlay" role="alertdialog" aria-modal="true" aria-label="Discount blocked">
          <div className="w-full max-w-sm rounded-2xl border border-red-500/40 bg-panel p-5 shadow-2xl">
            <p className="text-base font-bold text-red-400">{belowCostPopup.title}</p>
            {belowCostPopup.message ? <p className="mt-2 text-sm text-ink">{belowCostPopup.message}</p> : null}
            <button type="button" autoFocus onClick={closeBelowCostPopup} onKeyDown={(e) => { if (e.key === "Escape") closeBelowCostPopup(); }} className="mt-4 w-full rounded-xl bg-[#9c4a44] px-4 py-2.5 text-sm font-bold text-white">OK</button>
          </div>
        </div>
      )}
      {/* Manual (bill-less) return (192) — opened from the
          Classic Return panel / Cards Recent Bills. The rate
          default is the catalog retail price net of the item's
          Default Discount (owner Dec 6 — what the customer
          actually paid for one piece; the server's own
          resolution), so the default never trips the price-edit
          gates; a changed rate rides them, mirrored here. */}
      {manualReturnOpen && canDo("returns") && (
        <ManualReturnModal
          products={products}
          fetchRemoteProducts={searchCounterProductsWithRates}
          defaultRateFor={(product, unit) =>
            // (owner Dec 15: "return jis rate sale usi rate
            // return") The starting refund rate is the LAST SALE
            // rate for this product+unit — what the customer
            // actually paid last time, even if today's price
            // moved. Never sold: today's net price (Dec 6 rule).
            product.last_sale_rates?.[unit?.id ?? ""] ??
            netUnitPriceAfterDefaultDiscount(
              resolveUnitPricePaisa(product, unit, "retail"),
              defaultDiscountValueFromPayload(product.default_discount),
              unit ? Number(unit.factor_to_base) : 1,
            )
          }
          canEditPrice={canEditPrice}
          customerName={selectedCustomer?.name ?? null}
          onClose={() => setManualReturnOpen(false)}
          onSubmit={submitManualReturn}
        />
      )}

      {/* Add customer (185, Candela completion T2) — the Cards
          view's entry to the SAME popup Classic uses. */}
      <AddCustomerPopup
        open={cardsCustomerFormOpen && canDo("customers_manage")}
        initialName={customerQuery.trim()}
        canSetCredit={canViewMargin}
        customerTypes={customerTypes}
        onClose={() => setCardsCustomerFormOpen(false)}
        onCreated={(customer, note) => {
          attachCustomer(customer);
          setCustomerQuery("");
          setCardsCustomerFormOpen(false);
          if (note) setNotice(note);
        }}
      />
    </div>
  );
}
