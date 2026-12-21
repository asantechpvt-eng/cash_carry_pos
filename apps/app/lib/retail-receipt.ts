// Retail counter receipt shaping (Retail POS C1/C2) — the pure
// view-model behind the printed 80mm sale receipt
// (app/retail/components/RetailReceipt.tsx). Both print paths feed
// it the SAME raw sale shape:
//   * after a sale completes — the POST /api/retail/sales response
//     sale (full row + items, straight from the server), enriched by
//     the counter screen with the names it already knows;
//   * a reprint — GET /api/retail/sales/[id], which enriches the
//     stored sale with tenant / branch / customer / cashier names
//     server-side.
// This module computes nothing about money: every figure is the
// server's stored figure, passed through untouched. It only decides
// WHAT the receipt shows — the payment block per method, the
// discount row only when there is one, the customer's outstanding
// only when the sale carries it.

import {
  resolveRetailReceiptSettings,
  type RetailReceiptSettings,
} from "./retail-receipt-settings.ts";
import { demoShopName } from "./demo-mode.ts";
import { splitLegsFromStored } from "./retail-split.ts";
import { nestedDisplayName } from "./retail-barcodes.ts";

export interface RawRetailSaleItem {
  product_name: string;
  unit_name?: string | null;
  qty: number | string;
  unit_price_paisa: number | string;
  line_total_paisa: number | string;
  /** (145) The line's manual discount (Dis% / typed Rs) —
   *  line_total_paisa is already net of it. Absent on payloads
   *  built before the field rode along (the offline preview
   *  now sends it too). */
  discount_paisa?: number | string | null;
  /** (194, owner Dec 3) The line's scheme / Default-Discount
   *  saving allocated at sale time (retail_sale_items.
   *  scheme_discount_paisa). Absent/0 on sales before 194. */
  scheme_discount_paisa?: number | string | null;
  /** (owner Dec 6) The line's stored tax (retail_sale_items.
   *  tax_paisa) — the return slip derives each returned line's
   *  discount share from it (gross + tax − refund). Absent = 0. */
  tax_paisa?: number | string | null;
  /** (188, Candela D3/I3) The line's own salesperson snapshot —
   *  present only when the line carries one (the SP Code column);
   *  absent/null = the line follows the bill-level salesperson. */
  salesperson_name?: string | null;
  salesperson_code?: string | null;
}

/** The raw sale as the API returns it (POST response or the [id]
 *  detail GET). Name fields are optional: the detail GET fills them
 *  from the database; the POST response leaves them to the caller's
 *  context (see RetailReceiptContext). */
export interface RawRetailSale {
  id: string;
  counter_no: number | string;
  payment_method: string;
  status?: string | null;
  subtotal_paisa: number | string;
  discount_paisa: number | string;
  total_paisa: number | string;
  given_paisa?: number | string | null;
  change_paisa?: number | string | null;
  created_at: string;
  customer_id?: string | null;
  tenant_name?: string | null;
  branch_name?: string | null;
  /** (Dec 2, slip design) The branch's address / phone as stored
   *  on branches.address / branches.phone — printed under the
   *  shop name when set, never invented. The detail GET fills
   *  them; the POST response leaves them to the context. */
  branch_address?: string | null;
  branch_phone?: string | null;
  customer_name?: string | null;
  cashier_name?: string | null;
  credit_outstanding_paisa?: number | string | null;
  /** Checkout fields (145, Xona checkout Nov 2026) — present on
   *  sales completed through the checkout modal; absent on older
   *  sales. payment_status is paid/unpaid/partial; a partial sale
   *  shows its unpaid remainder on the receipt. */
  payment_status?: string | null;
  amount_received_paisa?: number | string | null;
  salesperson_name?: string | null;
  note?: string | null;
  sale_date?: string | null;
  /** Stored GST (066, Wave 3 i1) — present on sales completed while
   *  GST-on-bills was on; absent/0 on older sales (no tax line). */
  tax_paisa?: number | string | null;
  tax_rate_percent?: number | string | null;
  tax_inclusive?: boolean | null;
  tax_authority?: string | null;
  /** (173, Candela C5) Receipt adjustment / comments / type /
   *  copies — present on sales completed after C5; absent on older
   *  sales (no adjustment row, primary type, 1 copy). */
  receipt_adjustment_paisa?: number | string | null;
  receipt_adjustment_note?: string | null;
  additional_note?: string | null;
  receipt_type?: string | null;
  receipt_copies?: number | string | null;
  /** (173, Candela C5) What line returns took back (for the sales
   *  page's "Returned Rs X" marker). */
  returned_paisa?: number | string | null;
  void_reason?: string | null;
  /** (189, Candela completion T6) Mixed bill: the return totals
   *  this sale carries and the linked returns (absent/0 on a
   *  plain sale). fetchRetailSale attaches mixed_returns with
   *  the original lines' names and prices. */
  return_total_paisa?: number | string | null;
  return_offset_paisa?: number | string | null;
  mixed_returns?: RawMixedReturn[];
  /** (175 / Dec 3 rail split) The split legs as stored
   *  (retail_sales.split_legs JSONB — camelCase keys). Absent /
   *  null on non-split sales and on legacy split sales from
   *  before legs were stored (the slip then keeps its old
   *  single-line split block). */
  split_legs?: unknown;
  /** (Dec 2) The schemes this bill used (POST response / detail
   *  GET) — each prints as its own named saving row on the slip;
   *  a product's Default Discount is one of these. Absent on
   *  older payloads (no scheme rows). */
  schemes_applied?: {
    scheme_id?: string | null;
    scheme_name?: string | null;
    discount_paisa?: number | string | null;
    /** (Dec 9, migration 214) The free-unit value inside
     *  discount_paisa — added to the money discount for the
     *  slip's YOU HAVE SAVED (free units are saving too). */
    free_value_paisa?: number | string | null;
  }[];
  items: RawRetailSaleItem[];
}

/** One linked return as fetchRetailSale attaches it on a mixed
 *  bill (189). */
export interface RawMixedReturn {
  id?: string;
  return_no?: string | null;
  reason?: string | null;
  total_paisa?: number | string | null;
  refund_paisa?: number | string | null;
  credit_reversed_paisa?: number | string | null;
  netted_paisa?: number | string | null;
  original_sale_id?: string | null;
  original_bill_ref?: string | null;
  items?: {
    sale_item_id?: string;
    qty?: number | string | null;
    amount_paisa?: number | string | null;
    product_name?: string;
    unit_name?: string | null;
    unit_price_paisa?: number | string | null;
    salesperson_name?: string | null;
    salesperson_code?: string | null;
    /** (owner Dec 6) The ORIGINAL sale line's stored figures —
     *  the mixed slip derives each return line's DISC. share
     *  from them (gross + tax − refund), exactly like the
     *  standalone return slip. Null on bill-less return items
     *  (their gross is qty × the entered rate). */
    orig_qty?: number | string | null;
    orig_line_total_paisa?: number | string | null;
    orig_discount_paisa?: number | string | null;
    orig_tax_paisa?: number | string | null;
  }[];
}

/** Names the counter screen already knows at completion time — used
 *  only to fill gaps the raw sale leaves (never to override it). */
export interface RetailReceiptContext {
  tenantName?: string | null;
  branchName?: string | null;
  /** (Dec 2, slip design) The branch address / phone the counter
   *  already knows from its branch list — printed under the shop
   *  name when set (the sale's own fields win when present). */
  branchAddress?: string | null;
  branchPhone?: string | null;
  cashierName?: string | null;
  customerName?: string | null;
  /** The sale was queued offline (Wave 3 j1): the receipt is marked
   *  as offline-queued and carries NO FBR number — the sale has not
   *  reached the server yet, so nothing may imply otherwise. */
  offlineQueued?: boolean;
  /** The tenant's receipt customisation (092, Xona parity Phase 6)
   *  — logo (the existing receipt_logo_url), thank-you note and the
   *  "Scan to Pay" QR. Absent = the resolver defaults: today's
   *  thank-you line, no logo, no QR section. */
  receiptSettings?: RetailReceiptSettings | null;
  /** (173, Candela C5) Force the shaped receipt to render as a
   *  DUPLICATE (reprints from Tr. Search / Recent Bills always
   *  render DUPLICATE, without changing the sale's stored type). */
  forceDuplicate?: boolean;
}

export interface RetailReceiptLine {
  name: string;
  unitName: string | null;
  qty: number;
  unitPricePaisa: number;
  /** (194, owner Dec 3) The line's TOTAL discount — manual +
   *  scheme/Default-Discount — the slip's DISC. column figure.
   *  Return lines carry 0. */
  discountPaisa: number;
  /** Fully net line total (gross − discountPaisa): the stored
   *  line_total_paisa is gross − manual, so the shaper
   *  subtracts the scheme slice. Negative on return lines. */
  lineTotalPaisa: number;
  /** (188, Candela D3/I3) The line's own SP Code (or the
   *  salesperson's name when no code is set) — printed after the
   *  line name as [CODE]. Null = the line follows the bill-level
   *  salesperson (the slip's "Sales Person" row). */
  salespersonCode: string | null;
}

export type RetailReceiptPayment =
  | { kind: "cash"; givenPaisa: number; changePaisa: number }
  | { kind: "card" }
  | { kind: "jazzcash" }
  | { kind: "easypaisa" }
  | { kind: "bank_transfer" }
  | { kind: "cash_on_delivery" }
  | { kind: "credit"; customerName: string; outstandingPaisa: number | null }
  | {
      kind: "split";
      givenPaisa: number;
      changePaisa: number;
      /** (Dec 3, rail split) The stored legs — one slip row per
       *  tender. Empty on a legacy split sale (no legs stored);
       *  renderers then keep the old single-line block. */
      legs: { method: string; amountPaisa: number }[];
      /** Khata balance after this bill when a Credit leg rode
       *  (POST response only; null on reprints — the slip then
       *  omits the Outstanding row, as credit reprints do). */
      outstandingPaisa: number | null;
    };

export interface RetailReceipt {
  shopName: string;
  /** (193) True when shopName came from the slip shop-name
   *  setting (retail_receipt_shop_name) — the renderers print it
   *  small, per the owner's "chota kr k". False = the tenant's
   *  Business Name at today's size. */
  shopNameSmall: boolean;
  branchName: string | null;
  /** (Dec 2, slip design) Printed under the shop name when set. */
  branchAddress: string | null;
  branchPhone: string | null;
  billRef: string;
  /** (249) Invoice number as printed offline, present only when
   *  sync renumbered the bill on live (printed != live). The slip
   *  design is frozen, so this rides the receipt data for the
   *  bill view / audit; the printed reference is never lost. */
  printedInvoiceRef?: string | null;
  createdAt: string;
  counterNo: number;
  cashierName: string | null;
  customerName: string | null;
  isVoid: boolean;
  /** Receipt customisation (143): the resolved settings, so the
   *  renderer only decides visibility — logo when set, the note
   *  always, the QR section only when an image is set. */
  logoUrl: string | null;
  thankYouNote: string;
  qrTitle: string;
  qrImageUrl: string | null;
  lines: RetailReceiptLine[];
  subtotalPaisa: number;
  discountPaisa: number;
  /** (Dec 9) YOU HAVE SAVED figure: the money discount plus the
   *  value of Buy X Get Y free units. Equals discountPaisa when
   *  no free units rode the bill. */
  savedPaisa: number;
  /** (194, owner Dec 3) The item-level slice of discountPaisa —
   *  Σ lines.discountPaisa. The ACC-style totals block prints
   *  ITEM GROSS AMOUNT (subtotalPaisa) + ITEM LEVEL DISCOUNT
   *  (this) when it is > 0; the plain Discount row then carries
   *  only the bill-level remainder. 0 on return slips. */
  itemLevelDiscountPaisa: number;
  /** (Dec 2) Named scheme savings inside discountPaisa — the slip
   *  prints each as its own row ("Default discount — Pepsi 500ml
   *  −5.00") and the plain Discount row carries only the
   *  remainder, so no figure prints twice. Empty when the bill
   *  used no scheme. */
  schemeDiscounts: { name: string; discountPaisa: number }[];
  totalPaisa: number;
  /** Stored GST included in / added to this bill (0 = no tax line). */
  taxPaisa: number;
  taxRatePercent: number;
  taxInclusive: boolean;
  taxAuthority: string | null;
  offlineQueued: boolean;
  payment: RetailReceiptPayment;
  /** Checkout fields (145): the sales person who took the bill and
   *  the note the cashier wrote on it — printed when present. */
  salespersonName: string | null;
  note: string | null;
  /** A PARTIAL payment's unpaid remainder (0 unless the sale was
   *  partial-paid) — printed as "Balance on credit" so the slip
   *  never looks fully paid when it is not. */
  partialCreditPaisa: number;
  /** (173, Candela C5) Receipt adjustment (signed, 0 = no row),
   *  its reason, the second comments box, the receipt type and
   *  the copies count. A reprint forces receiptType to
   *  "duplicate" via the context — the stored value is untouched. */
  adjustmentPaisa: number;
  adjustmentNote: string | null;
  additionalNote: string | null;
  receiptType: "primary" | "duplicate";
  copies: number;
  /** (173, Candela C5) Line-return slip: the return this receipt
   *  documents. Absent on a sale receipt. */
  isReturn: boolean;
  returnNo: string | null;
  returnReason: string | null;
  originalBillRef: string | null;
  refundPaisa: number;
  creditReversedPaisa: number;
  /** (189, Candela completion T6) Mixed bill: the return lines
   *  riding this sale (negative amounts, printed after the sale
   *  lines), the return's figures, and the return it documents.
   *  Empty/0/null on a plain sale. totalPaisa on a mixed bill
   *  is the NET payable (sale total − netted) — what the chosen
   *  payment method actually settled; subtotal/discount/tax
   *  stay the sale's own figures, and the renderer prints the
   *  Returns / Credit reversed rows between them. */
  returnLines: RetailReceiptLine[];
  returnTotalPaisa: number;
  returnCreditReversedPaisa: number;
  cashRefundPaisa: number;
  mixedReturnNo: string | null;
  mixedOriginalBillRef: string | null;
  mixedReturnReason: string | null;
}

function num(value: number | string | null | undefined): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

function name(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

/** The bill reference printed on the receipt. retail_sales has no
 *  sequential bill number (037), so the reference is the sale id's
 *  first block — stable across the original print and any reprint,
 *  and unique per tenant in practice. */
export function billRefForSale(saleId: string, invoiceNo?: number | string | null): string {
  const n = Number(invoiceNo);
  if (Number.isFinite(n) && n > 0) return String(Math.trunc(n));
  return saleId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** (249) The printed offline reference, only when it differs
 *  from the live invoice number (sync renumbered the bill). */
export function printedInvoiceRefForSale(
  sale: { invoice_no?: number | string | null; printed_invoice_no?: number | string | null },
): string | null {
  const printed = Number(sale.printed_invoice_no);
  const live = Number(sale.invoice_no);
  if (!Number.isFinite(printed) || printed <= 0) return null;
  if (Number.isFinite(live) && Math.trunc(live) === Math.trunc(printed)) return null;
  return String(Math.trunc(printed));
}

/** Quantities are numeric(14,3): whole numbers print plain, fractions
 *  print trimmed (2.500 -> "2.5", 0.250 -> "0.25"). */
export function formatReceiptQty(qty: number): string {
  if (!Number.isFinite(qty)) return "0";
  const rounded = Math.round(qty * 1000) / 1000;
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export function shapeRetailReceipt(
  sale: RawRetailSale,
  context: RetailReceiptContext = {},
): RetailReceipt {
  const customerName =
    name(sale.customer_name) ?? name(context.customerName);
  const givenPaisa = num(sale.given_paisa);
  const changePaisa = num(sale.change_paisa);
  // Receipt customisation (143): the context already carries the
  // resolved settings (the counter loads them once); an absent
  // context keeps today's receipt exactly: the default note, no
  // logo, no QR section.
  const receiptSettings =
    context.receiptSettings ?? resolveRetailReceiptSettings(null);

  let payment: RetailReceiptPayment;
  switch (sale.payment_method) {
    case "card":
      payment = { kind: "card" };
      break;
    case "jazzcash":
      payment = { kind: "jazzcash" };
      break;
    case "easypaisa":
      payment = { kind: "easypaisa" };
      break;
    case "bank_transfer":
      payment = { kind: "bank_transfer" };
      break;
    case "cash_on_delivery":
      payment = { kind: "cash_on_delivery" };
      break;
    case "credit":
      payment = {
        kind: "credit",
        customerName: customerName ?? "Customer",
        outstandingPaisa:
          sale.credit_outstanding_paisa === null ||
          sale.credit_outstanding_paisa === undefined
            ? null
            : num(sale.credit_outstanding_paisa),
      };
      break;
    case "split":
      payment = {
        kind: "split",
        givenPaisa,
        changePaisa,
        legs: splitLegsFromStored(sale.split_legs).map((l) => ({
          method: l.method,
          amountPaisa: l.amountPaisa,
        })),
        outstandingPaisa:
          sale.credit_outstanding_paisa === null ||
          sale.credit_outstanding_paisa === undefined
            ? null
            : num(sale.credit_outstanding_paisa),
      };
      break;
    case "cash":
    default:
      payment = { kind: "cash", givenPaisa, changePaisa };
      break;
  }

  return {
    // (193) The slip's own shop-name setting wins over the
    // tenant's Business Name (tenants.name) and prints small.
    shopName:
      receiptSettings.shopName ??
      name(sale.tenant_name) ??
      name(context.tenantName) ??
      demoShopName("AsanTech Retail POS"),
    shopNameSmall: receiptSettings.shopName !== null,
    branchName: name(sale.branch_name) ?? name(context.branchName),
    branchAddress: name(sale.branch_address) ?? name(context.branchAddress),
    branchPhone: name(sale.branch_phone) ?? name(context.branchPhone),
    billRef: billRefForSale(sale.id, (sale as { invoice_no?: number | string | null }).invoice_no),
    printedInvoiceRef: printedInvoiceRefForSale(sale as { invoice_no?: number | string | null; printed_invoice_no?: number | string | null }),
    createdAt: sale.created_at,
    counterNo: Math.trunc(num(sale.counter_no)) || 1,
    cashierName: name(sale.cashier_name) ?? name(context.cashierName),
    customerName,
    isVoid: sale.status === "void",
    logoUrl: receiptSettings.logoUrl,
    thankYouNote: receiptSettings.thankYouNote,
    qrTitle: receiptSettings.qrTitle,
    qrImageUrl: receiptSettings.qrImageUrl,
    lines: (sale.items ?? []).map((item) => {
      // (194, owner Dec 3) DISC. = manual + scheme; TOTAL is
      // fully net. The stored line_total is gross − manual, so
      // only the scheme slice comes off here.
      const schemeDiscountPaisa = num(item.scheme_discount_paisa);
      return {
        name: nestedDisplayName(item.product_name, item.unit_name),
        unitName: name(item.unit_name),
        qty: num(item.qty),
        unitPricePaisa: num(item.unit_price_paisa),
        discountPaisa: num(item.discount_paisa) + schemeDiscountPaisa,
        lineTotalPaisa: num(item.line_total_paisa) - schemeDiscountPaisa,
        // (188) The line's own SP Code — the code when set, else
        // the salesperson's name; null = bill-level default.
        salespersonCode: name(item.salesperson_code) ?? name(item.salesperson_name),
      };
    }),
    subtotalPaisa: num(sale.subtotal_paisa),
    discountPaisa: num(sale.discount_paisa),
    savedPaisa:
      num(sale.discount_paisa) +
      (sale.schemes_applied ?? []).reduce(
        (a, s) => a + num(s.free_value_paisa),
        0,
      ),
    // (194) Σ line discounts — the ITEM LEVEL DISCOUNT figure.
    itemLevelDiscountPaisa: (sale.items ?? []).reduce(
      (a, item) => a + num(item.discount_paisa) + num(item.scheme_discount_paisa),
      0,
    ),
    // (Dec 2) Named scheme savings — positive rows only, names
    // trimmed; the renderers print them above the Discount row
    // and shrink that row to the remainder.
    schemeDiscounts: (sale.schemes_applied ?? [])
      .map((s) => ({
        name: name(s.scheme_name) ?? "Scheme",
        discountPaisa: num(s.discount_paisa),
      }))
      .filter((s) => s.discountPaisa > 0),
    // (189) Mixed bill: the TOTAL row is the net payable — the
    // sale total minus what the carried returns netted. The
    // stored given/change already run against it, and the
    // payment amounts below read it too. A plain sale's offset
    // is 0, so its total is exactly as before.
    totalPaisa: mixedNetPayablePaisa(sale),
    taxPaisa: num(sale.tax_paisa),
    taxRatePercent: num(sale.tax_rate_percent),
    taxInclusive: sale.tax_inclusive === true,
    taxAuthority: name(sale.tax_authority),
    offlineQueued: context.offlineQueued === true,
    payment,
    salespersonName: name(sale.salesperson_name),
    note: name(sale.note),
    // A partial sale's remainder is total − received; every other
    // sale carries no credit remainder on the slip. (189: on a
    // mixed bill the remainder runs against the net payable.)
    partialCreditPaisa:
      sale.payment_status === "partial"
        ? Math.max(mixedNetPayablePaisa(sale) - num(sale.given_paisa), 0)
        : 0,
    // (173, Candela C5) Adjustment / second comments / type /
    // copies — absent on older sales (0 / null / primary / 1).
    adjustmentPaisa: num(sale.receipt_adjustment_paisa),
    adjustmentNote: name(sale.receipt_adjustment_note),
    additionalNote: name(sale.additional_note),
    receiptType:
      context.forceDuplicate === true || sale.receipt_type === "duplicate"
        ? "duplicate"
        : "primary",
    copies: Math.min(Math.max(Math.trunc(num(sale.receipt_copies)) || 1, 1), 5),
    isReturn: false,
    returnNo: null,
    returnReason: null,
    originalBillRef: null,
    refundPaisa: 0,
    creditReversedPaisa: 0,
    // (189) The mixed-bill block. The figures come off the
    // stored columns (return_total / return_offset), so a
    // reprint reconciles even without the linked return rows;
    // the return lines + the return it documents come from the
    // linked returns fetchRetailSale attaches.
    ...mixedReceiptBlock(sale),
  };
}

/** A mixed bill's net payable: the sale total minus what its
 *  carried returns offset (189). The offset is netted + cash
 *  refund, so the payable never goes below 0 — the excess is
 *  the cash refund. A plain sale's offset is 0. */
export function mixedNetPayablePaisa(sale: RawRetailSale): number {
  return Math.max(num(sale.total_paisa) - num(sale.return_offset_paisa), 0);
}

/** The mixed-bill receipt block (189): return lines (negative
 *  amounts, the return slip's convention), the return figures
 *  and the return the bill documents. All empty/0/null on a
 *  plain sale. */
function mixedReceiptBlock(sale: RawRetailSale): Pick<
  RetailReceipt,
  | "returnLines"
  | "returnTotalPaisa"
  | "returnCreditReversedPaisa"
  | "cashRefundPaisa"
  | "mixedReturnNo"
  | "mixedOriginalBillRef"
  | "mixedReturnReason"
> {
  const returnTotal = num(sale.return_total_paisa);
  const returnOffset = num(sale.return_offset_paisa);
  const total = num(sale.total_paisa);
  const first = (sale.mixed_returns ?? [])[0];
  const returnLines: RetailReceiptLine[] = (sale.mixed_returns ?? []).flatMap(
    (ret) =>
      (ret.items ?? []).map((item) => {
        // (owner Dec 6) The return line's DISC. share — derived
        // from the original line's stored figures exactly as the
        // standalone return slip does (gross share + tax share −
        // refund). Bill-less items carry no original line: their
        // gross is qty × the entered rate.
        const qty = num(item.qty);
        const soldQty = num(item.orig_qty);
        const fraction = soldQty > 0 ? qty / soldQty : 0;
        const grossShare =
          item.orig_line_total_paisa !== null &&
          item.orig_line_total_paisa !== undefined
            ? Math.round(
                (num(item.orig_line_total_paisa) +
                  num(item.orig_discount_paisa)) *
                  fraction,
              )
            : Math.round(num(item.unit_price_paisa) * qty);
        const taxShare =
          sale.tax_inclusive !== true
            ? Math.round(num(item.orig_tax_paisa) * fraction)
            : 0;
        return {
          name: nestedDisplayName(item.product_name ?? "Returned item", item.unit_name),
          unitName: name(item.unit_name),
          qty: -qty,
          unitPricePaisa: num(item.unit_price_paisa),
          discountPaisa: Math.max(
            grossShare + taxShare - num(item.amount_paisa),
            0,
          ),
          lineTotalPaisa: -num(item.amount_paisa),
          salespersonCode:
            name(item.salesperson_code) ?? name(item.salesperson_name),
        };
      }),
  );
  return {
    returnLines,
    returnTotalPaisa: returnTotal,
    // The khata-reversed part is the piece of the return value
    // that never touched this bill's money.
    returnCreditReversedPaisa: Math.max(returnTotal - returnOffset, 0),
    cashRefundPaisa: Math.max(returnOffset - total, 0),
    mixedReturnNo: name(first?.return_no),
    mixedOriginalBillRef: name(first?.original_bill_ref),
    mixedReturnReason: name(first?.reason),
  };
}

/** A line-return slip (173, Candela C5): the same receipt shape,
 *  documenting one return of a completed sale. The lines are the
 *  returned lines (negative amounts), the total is the refund, and
 *  the payment block is replaced by the refund split (cash handed
 *  back / credit reversed). The original bill's figures are never
 *  re-derived — the return record carries the refund, the sale
 *  carries the names and the unit prices. */
export interface ReturnReceiptInput {
  return_no: string;
  reason: string;
  total_paisa: number | string;
  refund_paisa: number | string;
  credit_reversed_paisa: number | string;
  gross_paisa: number | string;
  discount_paisa: number | string;
  created_at: string;
  items: {
    sale_item_id: string;
    qty: number | string;
    amount_paisa: number | string;
  }[];
}

export function shapeReturnReceipt(
  sale: RawRetailSale,
  ret: ReturnReceiptInput,
  context: RetailReceiptContext = {},
): RetailReceipt {
  const receiptSettings =
    context.receiptSettings ?? resolveRetailReceiptSettings(null);
  const saleItems = new Map(
    (sale.items ?? []).map((item, i) => [
      // The return API's items carry sale_item_id; the raw sale's
      // items have no id, so match by position only when the caller
      // passes the sale's items in order (fetchRetailSale does).
      (item as RawRetailSaleItem & { id?: string }).id ?? `pos-${i}`,
      item,
    ]),
  );
  const lines: RetailReceiptLine[] = ret.items.map((ri, i) => {
    const item =
      saleItems.get(ri.sale_item_id) ??
      (sale.items ?? [])[i];
    const qty = num(ri.qty);
    const unitPrice = item ? num(item.unit_price_paisa) : 0;
    // (owner Dec 6) The returned line's discount share for the
    // DISC. column — derived from the stored figures exactly as
    // the return maths computed it: gross share + tax share −
    // refund. The stored line_total is gross − manual discount,
    // so gross = line_total + discount; the tax share rides only
    // when GST was charged on top. A line sold at Rs 440 (Rs 450
    // with a Rs 10 Default Discount) now prints DISC. 10 and
    // TOTAL −440 — the figures reconcile on the slip.
    const soldQty = item ? num(item.qty) : 0;
    const fraction = soldQty > 0 ? qty / soldQty : 0;
    const grossShare = item
      ? Math.round(
          (num(item.line_total_paisa) + num(item.discount_paisa)) * fraction,
        )
      : Math.round(unitPrice * qty);
    const taxShare =
      item && sale.tax_inclusive !== true
        ? Math.round(num(item.tax_paisa) * fraction)
        : 0;
    const discountShare = Math.max(
      grossShare + taxShare - num(ri.amount_paisa),
      0,
    );
    return {
      name: nestedDisplayName(item?.product_name ?? "Item", item?.unit_name),
      unitName: name(item?.unit_name),
      // Negative: the goods went back — the line reads as a
      // negative line ("-1 × Rs 145 → -Rs 145"). The slip's
      // subtotal / discount / tax / REFUND stay positive
      // magnitudes under the RETURN header (the discount and
      // tax rows only render for positive values), so the
      // refund reads as the amount handed back.
      qty: -qty,
      unitPricePaisa: unitPrice,
      discountPaisa: discountShare,
      // Negative: the goods went back.
      lineTotalPaisa: -num(ri.amount_paisa),
      // (188) The original line's SP Code, when it carried one.
      salespersonCode: name(item?.salesperson_code) ?? name(item?.salesperson_name),
    };
  });
  return {
    // (193) The slip's own shop-name setting wins over the
    // tenant's Business Name (tenants.name) and prints small.
    shopName:
      receiptSettings.shopName ??
      name(sale.tenant_name) ??
      name(context.tenantName) ??
      demoShopName("AsanTech Retail POS"),
    shopNameSmall: receiptSettings.shopName !== null,
    branchName: name(sale.branch_name) ?? name(context.branchName),
    branchAddress: name(sale.branch_address) ?? name(context.branchAddress),
    branchPhone: name(sale.branch_phone) ?? name(context.branchPhone),
    billRef: billRefForSale(sale.id, (sale as { invoice_no?: number | string | null }).invoice_no),
    printedInvoiceRef: printedInvoiceRefForSale(sale as { invoice_no?: number | string | null; printed_invoice_no?: number | string | null }),
    createdAt: ret.created_at,
    counterNo: Math.trunc(num(sale.counter_no)) || 1,
    cashierName: name(sale.cashier_name) ?? name(context.cashierName),
    customerName: name(sale.customer_name) ?? name(context.customerName),
    isVoid: false,
    logoUrl: receiptSettings.logoUrl,
    thankYouNote: receiptSettings.thankYouNote,
    qrTitle: receiptSettings.qrTitle,
    qrImageUrl: receiptSettings.qrImageUrl,
    lines,
    subtotalPaisa: num(ret.gross_paisa),
    discountPaisa: num(ret.discount_paisa),
    savedPaisa: 0,
    itemLevelDiscountPaisa: 0,
    // A return slip documents the return, not the original bill's
    // schemes — no scheme rows here.
    schemeDiscounts: [],
    totalPaisa: num(ret.total_paisa),
    // The tax share of the return is the gap between the refund
    // and the net (gross − discount): positive only when the sale
    // charged GST exclusive of the price. Inclusive sales carry
    // no tax row (the tax was inside the price).
    taxPaisa: Math.max(
      num(ret.total_paisa) - (num(ret.gross_paisa) - num(ret.discount_paisa)),
      0,
    ),
    taxRatePercent: num(sale.tax_rate_percent),
    taxInclusive: false,
    taxAuthority: name(sale.tax_authority),
    offlineQueued: false,
    payment: { kind: "cash", givenPaisa: num(ret.total_paisa), changePaisa: 0 },
    salespersonName: name(sale.salesperson_name),
    note: name(sale.note),
    partialCreditPaisa: 0,
    adjustmentPaisa: 0,
    adjustmentNote: null,
    additionalNote: name(sale.additional_note),
    receiptType: "primary",
    copies: 1,
    isReturn: true,
    returnNo: ret.return_no,
    returnReason: ret.reason,
    originalBillRef: billRefForSale(sale.id),
    refundPaisa: num(ret.refund_paisa),
    creditReversedPaisa: num(ret.credit_reversed_paisa),
    // (189) The mixed block belongs to sale receipts; a return
    // slip carries none.
    returnLines: [],
    returnTotalPaisa: 0,
    returnCreditReversedPaisa: 0,
    cashRefundPaisa: 0,
    mixedReturnNo: null,
    mixedOriginalBillRef: null,
    mixedReturnReason: null,
  };
}

// (192) Manual (bill-less) return slip — owner order Dec 2, 2026.
// A manual return has no original bill, so there is no sale to
// shape from: the slip's lines come from the return record
// itself (product snapshot + entered rate), the bill reference
// IS the return number, and originalBillRef stays null — the
// renderers print "No bill (manual return)" for that. The refund
// split (khata credit reversed / cash back) rides the same
// fields as the bill-referenced return slip.
export interface ManualReturnReceiptLine {
  productName: string;
  unitLabel: string | null;
  qty: number;
  ratePaisa: number;
  amountPaisa: number;
}

export interface ManualReturnReceiptInput {
  returnId: string;
  returnNo: string;
  reason: string;
  createdAt: string;
  /** The counter the return was taken at (the return record
   *  itself carries none — the counter screen knows it). */
  counterNo?: number;
  lines: ManualReturnReceiptLine[];
  totalPaisa: number;
  refundPaisa: number;
  creditReversedPaisa: number;
}

export function shapeManualReturnReceipt(
  input: ManualReturnReceiptInput,
  ctx: RetailReceiptContext = {},
): RetailReceipt {
  const receiptSettings =
    ctx.receiptSettings ?? resolveRetailReceiptSettings(null);
  const lines: RetailReceiptLine[] = input.lines.map((line) => ({
    name: line.productName,
    unitName: name(line.unitLabel),
    // Negative: the goods went back — the same convention as the
    // bill-referenced return slip (shapeReturnReceipt): the line
    // reads negative, the subtotal / REFUND stay positive
    // magnitudes under the RETURN header.
    qty: -line.qty,
    unitPricePaisa: line.ratePaisa,
    discountPaisa: 0,
    lineTotalPaisa: -line.amountPaisa,
    salespersonCode: null,
  }));
  return {
    // (193) The slip's own shop-name setting wins over the
    // tenant's Business Name (tenants.name) and prints small.
    shopName:
      receiptSettings.shopName ?? name(ctx.tenantName) ?? demoShopName("AsanTech Retail POS"),
    shopNameSmall: receiptSettings.shopName !== null,
    branchName: name(ctx.branchName),
    branchAddress: name(ctx.branchAddress),
    branchPhone: name(ctx.branchPhone),
    schemeDiscounts: [],
    // No original bill exists — the return number IS the
    // document's reference.
    billRef: input.returnNo,
    createdAt: input.createdAt,
    counterNo: Math.trunc(num(input.counterNo)) || 1,
    cashierName: name(ctx.cashierName),
    customerName: name(ctx.customerName),
    isVoid: false,
    logoUrl: receiptSettings.logoUrl,
    thankYouNote: receiptSettings.thankYouNote,
    qrTitle: receiptSettings.qrTitle,
    qrImageUrl: receiptSettings.qrImageUrl,
    lines,
    subtotalPaisa: input.totalPaisa,
    discountPaisa: 0,
    savedPaisa: 0,
    itemLevelDiscountPaisa: 0,
    totalPaisa: input.totalPaisa,
    taxPaisa: 0,
    taxRatePercent: 0,
    taxInclusive: false,
    taxAuthority: null,
    offlineQueued: false,
    payment: { kind: "cash", givenPaisa: input.totalPaisa, changePaisa: 0 },
    salespersonName: null,
    note: null,
    partialCreditPaisa: 0,
    adjustmentPaisa: 0,
    adjustmentNote: null,
    additionalNote: null,
    receiptType: "primary",
    copies: 1,
    isReturn: true,
    returnNo: input.returnNo,
    returnReason: input.reason,
    // Null = no original bill: the renderers print
    // "No bill (manual return)" for this.
    originalBillRef: null,
    refundPaisa: input.refundPaisa,
    creditReversedPaisa: input.creditReversedPaisa,
    returnLines: [],
    returnTotalPaisa: 0,
    returnCreditReversedPaisa: 0,
    cashRefundPaisa: 0,
    mixedReturnNo: null,
    mixedOriginalBillRef: null,
    mixedReturnReason: null,
  };
}
