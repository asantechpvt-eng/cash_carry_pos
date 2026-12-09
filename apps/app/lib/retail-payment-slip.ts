// Payment / receipt slip HTML (owner Dec 10, 2026 ~01:41:
// "kisi b supplier ko payment krni hui to kasy krty hn uski slip
// kasy bnaty"). After Record Payment the ledger offers Print
// Slip; a payment row reprints the same slip any time. Customer
// receipt slip is the same sense. 80mm thermal layout that also
// prints clean on A4 (centred, max-width) through the existing
// QZ / browser print paths. Pure builder, unit-tested.
import { formatPaisa } from "./money.ts";

export interface PaymentSlipInput {
  kind: "supplier_payment" | "customer_receipt";
  shopName: string;
  partyName: string;
  partyPhone?: string | null;
  /** YYYY-MM-DD or ISO timestamp. */
  date: string;
  amountPaisa: number;
  /** Plain-words source: Cash / Bank Transfer / Card / Owner Capital. */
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
    `<td style="text-align:left;vertical-align:top;padding:2px 0;">${label}</td>` +
    `<td style="text-align:right;vertical-align:top;padding:2px 0;">${value}</td>` +
    `</tr></table>`
  );
}

export function retailPaymentSlipHtml(input: PaymentSlipInput): string {
  const isSupplier = input.kind === "supplier_payment";
  const title = isSupplier ? "SUPPLIER PAYMENT" : "PAYMENT RECEIVED";
  const partyLabel = isSupplier ? "Supplier" : "Customer";
  const balanceLabel = isSupplier ? "Balance payable" : "Balance remaining";
  const method = input.bankName
    ? `${input.methodLabel} — ${input.bankName}`
    : input.methodLabel;
  const dateText = input.date.slice(0, 10);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title>
<style>
  @page { size: 80mm auto; margin: 4mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 0; }
  .slip { width: 72mm; max-width: 100%; margin: 0 auto; font-size: 13px; line-height: 1.45; }
  @media print and (min-width: 120mm) { .slip { width: 90mm; } }
</style></head><body><div class="slip">
  <div style="text-align:center;font-size:18px;font-weight:800;">${esc(input.shopName)}</div>
  <div style="text-align:center;font-size:14px;font-weight:700;letter-spacing:1px;margin-top:2px;">${title}</div>
  <div style="border-top:1px dashed #111;margin:8px 0;"></div>
  ${row("Date", esc(dateText))}
  ${row(partyLabel, `<strong>${esc(input.partyName)}</strong>`)}
  ${input.partyPhone ? row("Phone", esc(input.partyPhone)) : ""}
  ${row("Paid by", esc(input.paidByName?.trim() ? input.paidByName : "—"))}
  <div style="border-top:1px dashed #111;margin:8px 0;"></div>
  ${row(isSupplier ? "Amount paid" : "Amount received", formatPaisa(input.amountPaisa), true)}
  ${row("Method / Source", esc(method))}
  ${input.note?.trim() ? row("Note", esc(input.note.trim())) : ""}
  <div style="border-top:1px dashed #111;margin:8px 0;"></div>
  ${row(balanceLabel, formatPaisa(input.balanceAfterPaisa), true)}
  ${(input.allocations ?? []).length > 0 ? `
  <div style="border-top:1px dashed #111;margin:8px 0;"></div>
  <div style="font-weight:700;">${isSupplier ? "Against purchase" : "Against bill"}</div>
  ${(input.allocations ?? []).map((a) => `
    ${row(esc(a.ref) + " · " + esc(a.date), "")}
    ${row("&nbsp;&nbsp;Total maal / bill", formatPaisa(a.total_paisa))}
    ${row("&nbsp;&nbsp;Paid before", formatPaisa(a.paid_before_paisa))}
    ${row("&nbsp;&nbsp;This payment", formatPaisa(a.allocated_paisa), true)}
    ${row("&nbsp;&nbsp;Remaining", formatPaisa(a.remaining_after_paisa))}
  `).join("")}` : ""}
  <div style="text-align:center;margin-top:14px;font-size:11px;color:#444;">
    Signature: ____________________
  </div>
  <div style="border-top:1px dotted #999;margin:12px 24px 0;"></div>
  <div style="text-align:center;margin-top:4px;font-size:10px;letter-spacing:1.5px;color:#555;">Powered by <span style="font-weight:700;color:#333;">asanaipos.com</span></div>
</div></body></html>`;
}
