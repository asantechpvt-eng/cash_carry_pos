// A4 Sales Invoice (owner Dec 12, 2026 ~05:15, reference
// invoice photo) — the
// retail sale rendered as an office A4 invoice: centred
// "Sales Invoice" title, shop name + address + phone, MOP on
// the left with Receipt # / Register / Date on the right,
// Customer Name, the Sr.No | Item | Unit Price | Qty | Discount
// | Amount table (long item names wrap), a totals row, Gross /
// Net / payment-split totals, "Thank you." — clean, spacious,
// professional. The LAYOUT is copied from the reference; the
// branding is ours only (AsanTech / asanaipos.com, shop name +
// address + phone from settings) — no competitor branding.
//
// It renders the SAME shaped RetailReceipt as the thermal slip
// (lib/retail-receipt.ts) through lib/retail-a4-invoice.ts, so
// the A4 figures can never drift from the thermal slip's. The
// thermal slip itself is untouched by this file.
//
// Print: the node carries .receipt-print.paper-a4, so
// globals.css isolates it on a named A4 page; on screen it is
// hidden unless previewed (the counter's A4 preview modal).
// When previewed it also carries .print-top, so the browser
// print dialog sends ONLY this invoice — never the thermal slip
// behind it.
import { formatPaisa } from "@/lib/money";
import type { RetailReceipt as RetailReceiptData } from "@/lib/retail-receipt";
import { samePersonName } from "@/lib/retail-barcodes";
import {
  a4InvoiceMopLabel,
  a4InvoiceTotals,
  formatA4InvoiceDate,
} from "@/lib/retail-a4-invoice";

const SCREEN_HIDE_CSS = `
@media screen {
  .retail-a4-print { display: none !important; }
  .retail-a4-print.a4-preview { display: block !important; }
}
`;

export function RetailA4Invoice({
  receipt,
  printBalance = true,
  preview = false,
}: {
  receipt: RetailReceiptData;
  /** "Print Balance" unticked = the Outstanding Balance lines
   *  stay off the paper — the same rule the thermal slip
   *  applies (lib/retail-receipt.ts). Default true. */
  printBalance?: boolean;
  /** True inside the counter's A4 preview modal: the invoice
   *  shows on screen (and prints as the .print-top document). */
  preview?: boolean;
}) {
  const t = a4InvoiceTotals(receipt);
  const title = receipt.isReturn ? "Sales Return" : "Sales Invoice";
  return (
    <>
      <style>{SCREEN_HIDE_CSS}</style>
      <div
        className={`receipt-print paper-a4 retail-a4-print mx-auto w-full max-w-[820px] rounded-sm bg-white p-8 font-sans text-[13px] leading-6 text-neutral-900 shadow-2xl shadow-black/40 ${
          preview ? "a4-preview print-top" : ""
        }`}
      >
        {/* --- Header: centred title, shop, address, phone --- */}
        <div className="text-center">
          <p className="text-[22px] font-bold tracking-tight">{title}</p>
          {receipt.logoUrl && (
            <img
              src={receipt.logoUrl}
              alt=""
              className="mx-auto mb-2 mt-2 max-h-[72px] max-w-[180px] object-contain"
            />
          )}
          <p className="mt-1 text-[17px] font-bold">{receipt.shopName}</p>
          {receipt.branchName && <p>{receipt.branchName}</p>}
          {receipt.branchAddress && <p>{receipt.branchAddress}</p>}
          {receipt.branchPhone && <p>Phone: {receipt.branchPhone}</p>}
        </div>
        {receipt.isVoid && (
          <p className="mt-2 text-center text-sm font-bold tracking-widest">
            *** VOID ***
          </p>
        )}
        {receipt.receiptType === "duplicate" && !receipt.isReturn && (
          <p className="mt-2 text-center text-sm font-bold tracking-widest">
            ** DUPLICATE **
          </p>
        )}
        {receipt.offlineQueued && (
          <p className="mt-2 text-center text-xs font-bold tracking-wide">
            OFFLINE — SAVED ON THIS DEVICE
            <br />
            WILL SYNC WHEN CONNECTION RETURNS
          </p>
        )}

        {/* --- MOP left, receipt / register / date right --- */}
        <div className="mt-4 flex items-start justify-between gap-6 text-[13px]">
          <p>
            Mop: <span className="font-semibold">{a4InvoiceMopLabel(receipt)}</span>
          </p>
          <div className="text-right">
            <p>
              Receipt #: <span className="font-semibold">{receipt.billRef}</span>
            </p>
            <p>Register: Counter {receipt.counterNo}</p>
            <p>Date: {formatA4InvoiceDate(receipt.createdAt)}</p>
          </div>
        </div>

        {/* --- Customer --- */}
        <div className="mt-3 border-t border-dashed pt-3">
          <p>
            Customer Name:{" "}
            <span className="font-semibold">
              {receipt.customerName ?? "Walking Customer"}
            </span>
          </p>
          {receipt.cashierName && <p>Cashier: {receipt.cashierName}</p>}
          {receipt.salespersonName &&
            !samePersonName(receipt.salespersonName, receipt.cashierName) && (
              <p>Sales Person: {receipt.salespersonName}</p>
            )}
          {receipt.note && <p>Reference: {receipt.note}</p>}
          {receipt.isReturn && (
            <>
              {receipt.returnNo && <p>Return No.: {receipt.returnNo}</p>}
              {receipt.originalBillRef && (
                <p>Original bill: {receipt.originalBillRef}</p>
              )}
              {receipt.returnReason && <p>Reason: {receipt.returnReason}</p>}
            </>
          )}
          {!receipt.isReturn && receipt.mixedReturnNo && (
            <p>
              Includes return {receipt.mixedReturnNo}
              {receipt.mixedOriginalBillRef
                ? ` · Original bill ${receipt.mixedOriginalBillRef}`
                : ""}
              {receipt.mixedReturnReason
                ? ` · Reason: ${receipt.mixedReturnReason}`
                : ""}
            </p>
          )}
        </div>

        {/* --- Items table: Sr.No | Item | Unit Price | Qty | Discount | Amount --- */}
        <table className="mt-4 w-full border-collapse">
          <thead>
            <tr className="border-y border-neutral-900 text-left text-xs uppercase tracking-wide">
              <th className="py-1.5 pr-2 font-bold">Sr.No</th>
              <th className="py-1.5 pr-2 font-bold">Item</th>
              <th className="py-1.5 pr-2 text-right font-bold">Unit Price</th>
              <th className="py-1.5 pr-2 text-right font-bold">Qty</th>
              <th className="py-1.5 pr-2 text-right font-bold">Discount</th>
              <th className="py-1.5 text-right font-bold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {t.lines.map((line) => (
              <tr key={line.srNo} className="border-b border-dashed border-neutral-300 align-top">
                <td className="py-1.5 pr-2">{line.srNo}</td>
                <td className="py-1.5 pr-2">{line.name}</td>
                <td className="py-1.5 pr-2 text-right">
                  {formatPaisa(line.unitPricePaisa, "")}
                </td>
                <td className="py-1.5 pr-2 text-right">{line.qty}</td>
                <td className="py-1.5 pr-2 text-right">
                  {formatPaisa(line.discountPaisa, "")}
                </td>
                <td className="py-1.5 text-right font-semibold">
                  {formatPaisa(line.amountPaisa, "")}
                </td>
              </tr>
            ))}
            {/* Totals row — Qty / Discount / Amount over the lines. */}
            <tr className="border-t border-neutral-900 font-bold">
              <td className="py-1.5 pr-2" colSpan={3}></td>
              <td className="py-1.5 pr-2 text-right">{t.qtyTotalText}</td>
              <td className="py-1.5 pr-2 text-right">
                {formatPaisa(t.discountTotalPaisa, "")}
              </td>
              <td className="py-1.5 text-right">
                {formatPaisa(t.linesAmountPaisa, "")}
              </td>
            </tr>
          </tbody>
        </table>

        {/* --- Totals: Gross / Discount / Tax / Net + payment split --- */}
        <div className="mt-4 flex justify-end">
          <div className="w-80 space-y-1 border-t border-dashed pt-3">
            <div className="flex justify-between">
              <span>Gross Total:</span>
              <span>{formatPaisa(t.grossPaisa, "")}</span>
            </div>
            {t.discountPaisa > 0 && (
              <div className="flex justify-between">
                <span>Discount:</span>
                <span>−{formatPaisa(t.discountPaisa, "")}</span>
              </div>
            )}
            {receipt.adjustmentPaisa !== 0 && (
              <div className="flex justify-between">
                <span>
                  Adjustment
                  {receipt.adjustmentNote ? ` (${receipt.adjustmentNote})` : ""}
                </span>
                <span>
                  {receipt.adjustmentPaisa > 0 ? "+" : "−"}
                  {formatPaisa(Math.abs(receipt.adjustmentPaisa), "")}
                </span>
              </div>
            )}
            {receipt.taxPaisa > 0 && (
              <div className="flex justify-between">
                <span>
                  {receipt.taxInclusive ? "incl. GST" : "GST"}
                  {receipt.taxAuthority ? ` (${receipt.taxAuthority})` : ""}{" "}
                  {receipt.taxRatePercent}%
                </span>
                <span>{formatPaisa(receipt.taxPaisa, "")}</span>
              </div>
            )}
            {receipt.returnTotalPaisa > 0 && (
              <div className="flex justify-between">
                <span>Returns</span>
                <span>−{formatPaisa(receipt.returnTotalPaisa, "")}</span>
              </div>
            )}
            {receipt.returnCreditReversedPaisa > 0 && (
              <div className="flex justify-between">
                <span>Credit reversed</span>
                <span>+{formatPaisa(receipt.returnCreditReversedPaisa, "")}</span>
              </div>
            )}
            <div className="flex justify-between border-t-2 border-neutral-900 pt-1.5 text-base font-bold">
              <span>Net Total:</span>
              <span>{formatPaisa(t.netPaisa, "")}</span>
            </div>
            {t.payments
              .filter(
                (pay) =>
                  printBalance || pay.label !== "Outstanding Balance",
              )
              .map((pay, i) => (
                <div
                  key={i}
                  className={`flex justify-between ${pay.bold ? "font-bold" : ""}`}
                >
                  <span>{pay.label}:</span>
                  <span>{formatPaisa(pay.amountPaisa, "")}</span>
                </div>
              ))}
          </div>
        </div>

        {receipt.additionalNote && (
          <p className="mt-3 text-xs">Additional comments: {receipt.additionalNote}</p>
        )}

        {/* --- Thank you + brand footer (ours only) --- */}
        <p className="mt-8 text-left text-[13px]">Thank you.</p>
        <div className="mx-6 mt-3 border-t border-dotted border-neutral-400" />
        <p className="mt-1.5 text-center text-[10px] tracking-[0.18em] text-neutral-500">
          Powered by{" "}
          <span className="font-semibold text-neutral-700">asanaipos.com</span>
        </p>
      </div>
    </>
  );
}
