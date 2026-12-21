// Supplier Payment Receipt / Customer Receipt slip HTML +
// owner field-tick design (owner Dec 10, 2026 ~03:24: "supplier
// ki slip owner ko design krny ka option do wo apny hisb sy
// fields tick kr sky"; "phly wali skip kro" — the Paid before
// line is OFF by default, tick it to bring it back).
//
// The design is a plain field-visibility map saved server-side
// per tenant + kind (migration 224, /api/retail/receipt-designs)
// so the owner's own receipt design survives device changes.
// Pure builder + pure design parsing, unit-tested. 80mm thermal
// layout that also prints clean on A4 through QZ / browser.
import { formatPaisa } from "./money.ts";
import { ledgerBalanceSummary, stripLedgerUuids } from "./retail-ledgers.ts";
import { DEMO_POWERED_BY, DEMO_SHOP_NAME, isDemoMode } from "./demo-mode.ts";

export type ReceiptKind = "supplier_payment" | "customer_receipt";

/** Every tickable receipt field, in designer order. */
export const RECEIPT_FIELDS = [
  { key: "shopName", label: "Shop name" },
  { key: "branch", label: "Branch" },
  { key: "shopPhone", label: "Shop phone" },
  { key: "slipNo", label: "Receipt number" },
  { key: "dateTime", label: "Date & time" },
  { key: "partyName", label: "Supplier / customer name" },
  { key: "partyPhone", label: "Supplier / customer phone" },
  { key: "amount", label: "Amount" },
  { key: "amountWords", label: "Amount in words" },
  { key: "source", label: "Payment source (Cash / Bank / Card)" },
  { key: "reference", label: "Reference / note" },
  { key: "purchaseRef", label: "Purchase / bill reference (GRN + date)" },
  { key: "totalGoods", label: "Total goods / bill amount" },
  { key: "paidBefore", label: "Paid before" },
  { key: "thisPayment", label: "This payment" },
  { key: "remainingBalance", label: "Remaining balance" },
  { key: "paidBy", label: "Paid by / received by" },
  { key: "signature", label: "Received By signature" },
] as const;

import { ALKAREEM_SLIP_LOGO_PNG_DATA_URI, isAlkareemShopName } from "./retail-slip-logo.ts";
export type ReceiptFieldKey = (typeof RECEIPT_FIELDS)[number]["key"];
export type ReceiptDesign = Record<ReceiptFieldKey, boolean>;

/** Default design: everything on except Paid before (owner skip). */
export const DEFAULT_RECEIPT_DESIGN: ReceiptDesign = Object.fromEntries(
  RECEIPT_FIELDS.map((f) => [f.key, f.key !== "paidBefore"]),
) as ReceiptDesign;

/** Parse a saved/posted design; unknown keys dropped, missing
 *  keys fall back to the default. Never throws. */
export function parseReceiptDesign(raw: unknown): ReceiptDesign {
  const out = { ...DEFAULT_RECEIPT_DESIGN };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const f of RECEIPT_FIELDS) {
      const v = (raw as Record<string, unknown>)[f.key];
      if (typeof v === "boolean") out[f.key] = v;
    }
  }
  return out;
}

export interface PaymentSlipInput {
  kind: ReceiptKind;
  shopName: string;
  branchName?: string | null;
  shopPhone?: string | null;
  slipNo?: string | null;
  partyName: string;
  partyPhone?: string | null;
  /** YYYY-MM-DD or ISO timestamp. */
  date: string;
  amountPaisa: number;
  /** Plain-words source: Cash / Bank Transfer / Card. */
  methodLabel: string;
  bankName?: string | null;
  /** Balance still outstanding after this payment/receipt. */
  balanceAfterPaisa: number;
  paidByName?: string | null;
  note?: string | null;
  /** Oldest-first allocation: which purchase/bill this settled. */
  allocations?: {
    ref: string;
    date: string;
    total_paisa: number;
    paid_before_paisa: number;
    allocated_paisa: number;
    remaining_after_paisa: number;
  }[];
  /** Owner's saved field design; absent = default design. */
  design?: Partial<ReceiptDesign> | null;
}

const ONES = ["","One","Two","Three","Four","Five","Six","Seven","Eight","Nine","Ten","Eleven","Twelve","Thirteen","Fourteen","Fifteen","Sixteen","Seventeen","Eighteen","Nineteen"];
const TENS = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];
function twoDigits(n: number): string {
  return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
}
/** Rupees in words (lakh/crore) for the slip. */
export function amountInWords(paisa: number): string {
  let n = Math.round(Math.abs(paisa) / 100);
  if (n === 0) return "Zero Rupees Only";
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  const hundred = Math.floor(n / 100); n %= 100;
  if (crore) parts.push(twoDigits(crore) + " Crore");
  if (lakh) parts.push(twoDigits(lakh) + " Lakh");
  if (thousand) parts.push(twoDigits(thousand) + " Thousand");
  if (hundred) parts.push(ONES[hundred] + " Hundred");
  if (n) parts.push(twoDigits(n));
  return parts.join(" ") + " Rupees Only";
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function row(label: string, value: string, bold = false): string {
  return (
    `<table style="width:100%;border-collapse:collapse;${bold ? "font-weight:700;" : ""}"><tr>` +
    `<td style="text-align:left;vertical-align:top;padding:2.5px 0;color:#222;">${label}</td>` +
    `<td style="text-align:right;vertical-align:top;padding:2.5px 0;">${value}</td>` +
    `</tr></table>`
  );
}

const RULE = `<div style="border-top:1.5px solid #111;margin:9px 0;"></div>`;
const DASH = `<div style="border-top:1px dashed #555;margin:9px 0;"></div>`;

export function retailPaymentSlipHtml(input: PaymentSlipInput): string {
  const d = parseReceiptDesign(input.design ?? null);
  const isSupplier = input.kind === "supplier_payment";
  const title = isSupplier ? "SUPPLIER PAYMENT RECEIPT" : "CUSTOMER RECEIPT";
  const partyLabel = isSupplier ? "Supplier" : "Customer";
  // (Dec 22, ledger clarity) Plain words, positive amount:
  // "To pay supplier" / "To receive from customer", advance
  // labelled the opposite way — never a bare signed balance.
  const plainBalance = ledgerBalanceSummary(
    isSupplier ? "supplier" : "customer",
    input.balanceAfterPaisa,
  );
  const balanceLabel = plainBalance.label;
  // (owner Dec 12, 2026) Cash+/Cash- on the slip too: a cash
  // supplier payment is money out (Cash-), a cash customer
  // receipt is money in (Cash+). Bank/card keep their own label.
  const cashFlowSuffix =
    input.methodLabel === "Cash" ? (isSupplier ? " (Cash-)" : " (Cash+)") : "";
  const method = input.bankName
    ? `${input.methodLabel} — ${input.bankName}`
    : `${input.methodLabel}${cashFlowSuffix}`;
  const dateText = input.date.length > 10
    ? new Date(input.date).toLocaleString("en-PK", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Karachi" })
    : input.date;
  const allocations = input.allocations ?? [];
  const showAlloc =
    allocations.length > 0 &&
    (d.purchaseRef || d.totalGoods || d.paidBefore || d.thisPayment || d.remainingBalance);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<style>
  @page { size: 80mm auto; margin: 4mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; font-weight: 700; }
  .slip { width: 72mm; max-width: 100%; margin: 0 auto; font-size: 13px; line-height: 1.45; }
  @media print and (min-width: 120mm) { .slip { width: 90mm; } }
</style></head><body><div class="slip">
  ${d.shopName ? (isAlkareemShopName(input.shopName) ? `<img src="${ALKAREEM_SLIP_LOGO_PNG_DATA_URI}" alt="AL-KAREEM CASH &amp; CARRY" style="display:block;margin:0 auto;width:160px;max-width:100%;height:auto;"/>` : `<div style="text-align:center;font-size:19px;font-weight:800;letter-spacing:.2px;">${esc(input.shopName)}</div>`) : ""}
  ${d.branch && input.branchName ? `<div style="text-align:center;font-size:12px;color:#333;">${esc(input.branchName)}</div>` : ""}
  ${d.shopPhone && input.shopPhone ? `<div style="text-align:center;font-size:12px;color:#333;">${esc(input.shopPhone)}</div>` : ""}
  <div style="text-align:center;margin-top:8px;"><span style="display:inline-block;border:1.5px solid #111;border-radius:999px;padding:3px 14px;font-size:12.5px;font-weight:800;letter-spacing:1.2px;">${title}</span></div>
  ${RULE}
  ${d.slipNo && input.slipNo ? row("Receipt No.", esc(input.slipNo)) : ""}
  ${d.dateTime ? row("Date", esc(dateText)) : ""}
  ${d.partyName ? row(partyLabel, `<strong>${esc(input.partyName)}</strong>`) : ""}
  ${d.partyPhone && input.partyPhone ? row("Phone", esc(input.partyPhone)) : ""}
  ${d.paidBy ? row(isSupplier ? "Paid by" : "Received by", esc(input.paidByName?.trim() ? input.paidByName : "—")) : ""}
  ${DASH}
  ${d.amount ? `<div style="border:1.5px solid #111;border-radius:8px;padding:8px 10px;margin:4px 0;">
    <div style="font-size:11px;letter-spacing:1px;color:#333;">${isSupplier ? "AMOUNT PAID" : "AMOUNT RECEIVED"}</div>
    <div style="font-size:21px;font-weight:800;text-align:right;">${formatPaisa(input.amountPaisa)}</div>
    ${d.amountWords ? `<div style="font-size:11px;color:#333;">In words: ${esc(amountInWords(input.amountPaisa))}</div>` : ""}
  </div>` : d.amountWords ? `<div style="font-size:11px;color:#333;">In words: ${esc(amountInWords(input.amountPaisa))}</div>` : ""}
  ${d.source ? row("Payment source", esc(method)) : ""}
  ${d.reference && input.note?.trim() && stripLedgerUuids(input.note) ? row("Reference", esc(stripLedgerUuids(input.note))) : ""}
  ${showAlloc ? `
  ${DASH}
  <div style="font-weight:800;letter-spacing:.4px;">${isSupplier ? "Against purchase" : "Against bill"}</div>
  ${allocations.map((a) => `
    ${d.purchaseRef ? row(`<strong>${esc(a.ref)}</strong>`, esc(a.date)) : ""}
    ${d.totalGoods ? row("&nbsp;&nbsp;Bill total", formatPaisa(a.total_paisa)) : ""}
    ${d.paidBefore ? row("&nbsp;&nbsp;Paid before", formatPaisa(a.paid_before_paisa)) : ""}
    ${d.thisPayment ? row("&nbsp;&nbsp;This payment", formatPaisa(a.allocated_paisa), true) : ""}
    ${d.remainingBalance ? row("&nbsp;&nbsp;Remaining", formatPaisa(a.remaining_after_paisa)) : ""}
  `).join("")}` : ""}
  ${d.remainingBalance ? `${RULE}${row(balanceLabel, formatPaisa(plainBalance.amountPaisa), true)}` : ""}
  ${d.signature ? `<div style="margin-top:22px;font-size:12px;color:#222;">
    Received By: ____________________
  </div>` : ""}
  <div style="text-align:center;font-size:12px;margin-top:12px;">Thank you.</div>
  <div style="border-top:1px dotted #999;margin:14px 24px 0;"></div>
  <div style="text-align:center;margin-top:4px;font-size:10px;letter-spacing:1.5px;color:#555;">${isDemoMode() ? DEMO_POWERED_BY : 'Powered by <span style="font-weight:700;color:#333;">asanaipos.com</span>'}</div>
</div></body></html>`;
}

/** Sample receipt for the designer's live preview. */
export function sampleReceiptInput(
  kind: ReceiptKind,
  shopName: string,
): PaymentSlipInput {
  const isSupplier = kind === "supplier_payment";
  return {
    kind,
    shopName: isDemoMode() ? DEMO_SHOP_NAME : shopName || "Alkareem Cash and Carry",
    branchName: "Branch 1",
    shopPhone: "0300 1234567",
    slipNo: "SPR-1042",
    partyName: isSupplier ? "Ali Traders" : "Bilal Super Store",
    partyPhone: "0301 7654321",
    date: new Date().toISOString(),
    amountPaisa: 500000,
    methodLabel: "Cash",
    balanceAfterPaisa: 1250000,
    paidByName: "Owner",
    note: "Against June purchase",
    allocations: [
      {
        ref: "GRN-1042",
        date: "2026-12-01",
        total_paisa: 2000000,
        paid_before_paisa: 500000,
        allocated_paisa: 500000,
        remaining_after_paisa: 1000000,
      },
    ],
  };
}
