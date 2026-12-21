// Retail sale receipt (Retail POS C1/C2) — the printed 80mm slip
// for a completed counter sale, and for reprints from Recent Bills.
// It renders the shaped view-model from lib/retail-receipt.ts and
// NOTHING else: every figure is the server's stored figure.
//
// (Dec 2, 2026 — slip design, owner order) The layout is the
// Candela-style slip from the owner's reference photo: shop name,
// address, phone, "NO RETURN OR EXCHANGE WITHOUT BILL", an
// INVOICE # / DATE / CUST NAME / REFERENCE box, an ITEM NAME |
// RATE | QTY | TOTAL table, ITEMS + UNITS counts, NET AMOUNT, CASH PAID, BALANCE, "PLEASE VISIT AGAIN ......
// THANKS". The QZ direct print renders the same content through
// lib/retail-slip-html.ts — the two must never drift on figures
// or wording (both are pinned by tests). No restaurant wording
// anywhere on the retail slip.
//
// Print isolation is the established platform pattern: globals.css
// isolates any .receipt-print node at @page 80mm when printing, so
// only this slip reaches the paper — brand-agnostic, through the
// browser / system print dialog, exactly like the till receipt. On
// screen the slip is not shown at all (the counter stays the working
// surface); the scoped style below hides it outside print only.
import { useEffect, useState, type ReactNode } from "react";
import { formatPaisa } from "@/lib/money";
import type { RetailReceipt as RetailReceiptData } from "@/lib/retail-receipt";
import { retailSlipDate, retailSlipQty } from "@/lib/retail-slip-html";
import { saleMethodDisplayLabel } from "@/lib/retail-split";
import { slipUnitSuffix } from "@/lib/retail-barcodes";
import { DEFAULT_THANK_YOU_NOTE } from "@/lib/retail-receipt-settings";
import { isAlkareemShopName } from "@/lib/retail-slip-logo";
import {
  fontFamilyCss,
  logoWidthPx,
  readLocalPrinterSettings,
  resolvePrinterSettings,
  withShopSlipDesign,
  type RetailPrinterSettings,
} from "@/lib/retail-printer-settings";
import { DEMO_POWERED_BY, isDemoMode } from "@/lib/demo-mode";

const SCREEN_HIDE_CSS = `
@media screen {
  .retail-receipt-print { display: none !important; }
}
`;

function Row({
  label,
  value,
  bold = false,
  small = false,
}: {
  label: ReactNode;
  value: ReactNode;
  bold?: boolean;
  small?: boolean;
}) {
  return (
    <div
      className={`flex justify-between ${small ? "text-xs" : ""} ${bold ? "font-bold" : ""}`}
    >
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export function RetailReceipt({
  receipt,
  printBalance = true,
}: {
  receipt: RetailReceiptData;
  /** (Dec 2, Candela rail) "Print Balance" unticked = the
   *  customer's balance lines ("Outstanding Balance",
   *  "BALANCE ON CREDIT") stay off the paper — the same rule
   *  the QZ builder applies (lib/retail-slip-html.ts), so the
   *  two slips never drift. Default true = today's slip. */
  printBalance?: boolean;
}) {
  // This PC's printer settings (Settings -> Printers): logo
  // on/off + size, font, paper width, header/footer text and
  // template apply to the browser slip exactly as to direct
  // print. Loaded after mount (localStorage is per PC).
  const [printerSettings, setPrinterSettings] =
    useState<RetailPrinterSettings | null>(null);
  useEffect(() => {
    const local = resolvePrinterSettings(readLocalPrinterSettings());
    setPrinterSettings(local);
    // Shop-wide design wins: the template the owner selected
    // prints the same here as on every counter (259).
    fetch("/api/settings/printers")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.slipDesign) setPrinterSettings(withShopSlipDesign(local, d.slipDesign));
      })
      .catch(() => {});
  }, []);
  const payment = receipt.payment;
  // Headings bold/normal option (owner Dec 25, 2026): when the
  // owner chose normal headings, heading lines carry no bold
  // class and print at the body font weight.
  const hBold = printerSettings?.headingsBold === false ? "" : "font-bold";
  const hXBold = printerSettings?.headingsBold === false ? "" : "font-extrabold";
  const allLines = [...receipt.lines, ...receipt.returnLines];
  const units = allLines.reduce(
    (sum, l) => sum + (receipt.isReturn ? Math.abs(l.qty) : l.qty),
    0,
  );
  // The breakdown rows print only when a figure needs
  // reconciling (a plain bill's Subtotal would just repeat the
  // NET AMOUNT — the Nov 30 dedup rule).
  const hasBreakdown =
    receipt.discountPaisa > 0 ||
    receipt.taxPaisa > 0 ||
    receipt.adjustmentPaisa !== 0 ||
    receipt.returnTotalPaisa > 0;
  return (
    <>
      <style>{SCREEN_HIDE_CSS}</style>
      <div
        className="receipt-print retail-receipt-print mx-auto rounded-sm bg-white font-sans text-neutral-900"
        style={{
          maxWidth: printerSettings?.paperWidthMm === 58 ? 268 : 372,
          paddingTop: Math.max(0, 12 + (printerSettings?.topFeedLines ?? 0) * 14) + Math.round((printerSettings?.topMarginMm ?? 0) * 4),
          paddingBottom: Math.max(0, 12 + Math.max(0, printerSettings?.bottomFeedLines ?? 0) * 14) + Math.round((printerSettings?.bottomMarginMm ?? 0) * 4),
          marginBottom: Math.max(-160, Math.min(0, (printerSettings?.bottomFeedLines ?? 0) * 2)),
          paddingLeft: Math.round((printerSettings?.leftMarginMm ?? 1.5) * 4),
          paddingRight: Math.round((printerSettings?.rightMarginMm ?? 1.5) * 4),
          fontFamily: printerSettings ? fontFamilyCss(printerSettings.fontFamily) : undefined,
          fontSize: printerSettings?.fontSizePt ?? 13,
          fontWeight: printerSettings?.fontWeightValue ?? 400,
          lineHeight: printerSettings?.lineSpacingValue ?? 1.45,
        }}
      >
        <div className="text-center">
          {/* Owner Dec 15: Alkareem logo at the top instead of
              the shop name (cropped B/W, big and clean);
              branch/address/phones below. Other shops keep
              their logo/name as before. */}
          {isAlkareemShopName(receipt.shopName) &&
          printerSettings?.logo !== false ? (
            <img
              src="/branding/alkareem-logo-slip.png"
              alt="AL-KAREEM CASH & CARRY"
              className="mx-auto mb-1 max-w-full"
              style={{
                width: printerSettings ? logoWidthPx(printerSettings) : 160,
              }}
            />
          ) : (
            <>
              {receipt.logoUrl && printerSettings?.logo !== false && (
                <img
                  src={receipt.logoUrl}
                  alt=""
                  className="mx-auto mb-2 max-h-[72px] max-w-[180px] object-contain"
                />
              )}
              <p className={`${receipt.shopNameSmall ? "text-sm" : "text-base"} ${hBold}`}>{receipt.shopName}</p>
            </>
          )}
          {receipt.branchName && <p className="text-xs">{receipt.branchName}</p>}
          {receipt.branchAddress && (
            <p className="text-xs">{receipt.branchAddress}</p>
          )}
          {receipt.branchPhone && (
            <p className="text-xs">Phone: {receipt.branchPhone}</p>
          )}
        </div>
        {/* Premium slip language (Dec 12, 2026): the document
            title band under the shop header, same as the A4
            invoice and every other slip. */}
        <p className={`mt-2 border-y-2 border-neutral-900 py-1.5 text-center text-[15px] ${hXBold} tracking-[0.2em]`}>
          {receipt.isReturn ? "SALES RETURN" : "SALES INVOICE"}
        </p>
        <p className="mt-0.5 text-center text-[10px] font-semibold tracking-wide">
          NO RETURN OR EXCHANGE WITHOUT BILL
        </p>
        {printerSettings?.headerLines?.length ? (
          printerSettings.headerLayout === "two" ? (
            <div className="mt-1 grid grid-cols-2 gap-x-3 text-xs" style={{ textAlign: printerSettings.headerAlign }}>
              {printerSettings.headerLines.map((line, i) => <span key={i}>{line}</span>)}
            </div>
          ) : (
            <p className="mt-1 whitespace-pre-line text-xs" style={{ textAlign: printerSettings.headerAlign }}>
              {printerSettings.headerLayout === "inline" ? printerSettings.headerLines.join("  |  ") : printerSettings.headerLines.join("\n")}
            </p>
          )
        ) : null}
        {receipt.isVoid && (
          <p className={`mt-2 text-center text-sm ${hBold} tracking-widest`}>
            *** VOID ***
          </p>
        )}
        {receipt.isReturn && (
          <p className={`mt-2 text-center text-sm ${hBold} tracking-widest`}>
            *** RETURN ***
            {receipt.returnNo ? <span className="block text-xs font-semibold tracking-normal">{receipt.returnNo}{receipt.originalBillRef ? ` · Original bill ${receipt.originalBillRef}` : " · No bill (manual return)"}</span> : null}
            {receipt.returnReason ? <span className="block text-xs font-semibold tracking-normal">Reason: {receipt.returnReason}</span> : null}
          </p>
        )}
        {receipt.receiptType === "duplicate" && !receipt.isReturn && (
          <p className={`mt-2 text-center text-sm ${hBold} tracking-widest`}>
            ** DUPLICATE **
          </p>
        )}
        {/* (189, Candela completion T6) Mixed bill: this receipt
            also documents a return against an earlier bill. */}
        {!receipt.isReturn && receipt.mixedReturnNo && (
          <p className="mt-2 text-center text-xs font-semibold">
            Includes return {receipt.mixedReturnNo}
            {receipt.mixedOriginalBillRef
              ? ` · Original bill ${receipt.mixedOriginalBillRef}`
              : ""}
            {receipt.mixedReturnReason ? (
              <span className="block">Reason: {receipt.mixedReturnReason}</span>
            ) : null}
          </p>
        )}
        {/* Owner Dec 15 02:29 alignment: one label/value grid,
            colon in one vertical line (same as print slips). */}
        <div className="mt-1.5 border-[1.5px] border-neutral-900 px-2.5 py-2 text-[10.5px] leading-[1.5]">
          {(
            [
              [
                ["INVOICE #", receipt.billRef],
                ["DATE", retailSlipDate(receipt.createdAt)],
              ],
              [
                ["CUST NAME", receipt.customerName ?? "Walking Customer"],
                ["COUNTER", String(receipt.counterNo)],
              ],
              ...(receipt.salespersonName || receipt.note
                ? [
                    [
                      receipt.salespersonName
                        ? ["SALES PERSON", receipt.salespersonName]
                        : ["REFERENCE", receipt.note ?? ""],
                      receipt.salespersonName && receipt.note
                        ? ["REFERENCE", receipt.note]
                        : ["", ""],
                    ],
                  ]
                : []),
            ] as [string, string][][]
          ).map((pair, i) => (
            <div key={i} className="grid grid-cols-[58%_42%]">
              {pair.map(([label, value], j) => (
                <span key={j} className={j === 1 ? "py-[3px] pl-1.5" : "py-[3px] pr-1.5"}>
                  {label && (
                    <>
                      <span className={`inline-block text-[10px] font-semibold text-neutral-700 ${j === 1 ? "min-w-[50px]" : "min-w-[86px]"}`}>{label}:</span>
                      <span className="font-bold">{value}</span>
                    </>
                  )}
                </span>
              ))}
            </div>
          ))}
        </div>
        <table className="mt-3 w-full table-fixed border-collapse text-[13px]">
          <colgroup>
            <col className="w-[38%]" />
            <col className="w-[16%]" />
            <col className="w-[12%]" />
            <col className="w-[12%]" />
            <col className="w-[22%]" />
          </colgroup>
          <thead>
            <tr className="border-y-2 border-neutral-900 text-xs">
              <th className={`py-1 pr-1 text-left ${hBold}`}>ITEM NAME</th>
              <th className={`py-1 pr-2 text-right ${hBold}`}>RATE</th>
              <th className={`py-1 pr-2 text-right ${hBold}`}>QTY</th>
              {/* (194, owner Dec 3) The ACC/Candela DISC. column —
                  the line's discount prints in the line; TOTAL
                  is already net of it. */}
              <th className={`py-1 pr-2 text-right ${hBold}`}>DISC.</th>
              <th className={`py-1 text-right ${hBold}`}>TOTAL</th>
            </tr>
          </thead>
          <tbody>
            {/* No dotted line under item rows (owner Dec 24:
                the lines between item names made the slip look
                bakwas — rows separate by spacing alone, same as
                the printed text/HTML slips). */}
            {receipt.lines.map((line, i) => (
              <tr key={i}>
                <td className="break-words py-1.5 pr-1 align-top font-bold">
                  {line.name}
                  {slipUnitSuffix(line.name, line.unitName)}
                  {/* (188, Candela D3/I3) The line's own SP Code —
                      the same [CODE] the QZ direct print shows. */}
                  {line.salespersonCode ? ` [${line.salespersonCode}]` : ""}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {formatPaisa(line.unitPricePaisa, "")}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {retailSlipQty(line.qty)}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {formatPaisa(line.discountPaisa, "")}
                </td>
                <td className="py-1.5 text-right align-top">
                  {formatPaisa(line.lineTotalPaisa, "")}
                </td>
              </tr>
            ))}
            {/* (189) Return lines riding this bill — negative
                amounts, the return slip's convention. */}
            {receipt.returnLines.map((line, i) => (
              <tr key={`ret-${i}`}>
                <td className="break-words py-1.5 pr-1 align-top font-bold">
                  {line.name}
                  {slipUnitSuffix(line.name, line.unitName)}
                  {line.salespersonCode ? ` [${line.salespersonCode}]` : ""}
                  {" (Return)"}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {formatPaisa(line.unitPricePaisa, "")}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {retailSlipQty(line.qty)}
                </td>
                <td className="py-1.5 pr-2 text-right align-top">
                  {formatPaisa(line.discountPaisa, "")}
                </td>
                <td className="py-1.5 text-right align-top">
                  {formatPaisa(line.lineTotalPaisa, "")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1.5 flex justify-between">
          <span>ITEMS: {allLines.length}</span>
          <span>UNITS: {retailSlipQty(units)}</span>
        </p>
        {hasBreakdown && (
          <>
            <div className="my-3 border-t border-dashed" />
            {/* (194, owner Dec 3) With item-level discount the
                block reads the ACC way: ITEM GROSS AMOUNT + ITEM
                LEVEL DISCOUNT, the plain Discount row carrying
                only the bill-level remainder. No scheme/Default-
                Discount NAME ever prints ("default discount ka
                word ni add krna") — the Dec 2 named rows are
                gone; the saving lives in the DISC. column. */}
            {receipt.itemLevelDiscountPaisa > 0 ? (
              <>
                <Row
                  label="ITEM GROSS AMOUNT"
                  value={formatPaisa(receipt.subtotalPaisa, "")}
                />
                <Row
                  label="ITEM LEVEL DISCOUNT"
                  value={`−${formatPaisa(receipt.itemLevelDiscountPaisa, "")}`}
                />
                {receipt.discountPaisa - receipt.itemLevelDiscountPaisa >
                  0 && (
                  <Row
                    label="Discount"
                    value={`−${formatPaisa(
                      receipt.discountPaisa - receipt.itemLevelDiscountPaisa,
                      "",
                    )}`}
                  />
                )}
              </>
            ) : (
              <>
                <Row
                  label="Subtotal"
                  value={formatPaisa(receipt.subtotalPaisa, "")}
                />
                {receipt.discountPaisa > 0 && (
                  <Row
                    label="Discount"
                    value={`−${formatPaisa(receipt.discountPaisa, "")}`}
                  />
                )}
              </>
            )}
            {receipt.adjustmentPaisa !== 0 && (
              <Row
                label={`Adjustment${receipt.adjustmentNote ? ` (${receipt.adjustmentNote})` : ""}`}
                value={`${receipt.adjustmentPaisa > 0 ? "+" : "−"}${formatPaisa(Math.abs(receipt.adjustmentPaisa), "")}`}
              />
            )}
            {receipt.taxPaisa > 0 && receipt.taxInclusive && (
              <Row
                label={`incl. GST${receipt.taxAuthority ? ` (${receipt.taxAuthority})` : ""} ${receipt.taxRatePercent}%`}
                value={formatPaisa(receipt.taxPaisa, "")}
              />
            )}
            {receipt.taxPaisa > 0 && !receipt.taxInclusive && (
              <Row
                label={`GST${receipt.taxAuthority ? ` (${receipt.taxAuthority})` : ""} ${receipt.taxRatePercent}%`}
                value={formatPaisa(receipt.taxPaisa, "")}
              />
            )}
            {/* (189) The carried returns come off the sale total;
                the khata-reversed part went back onto the
                customer's khata instead of netting, so it reads
                as a plus row — Subtotal − Discount + GST −
                Returns + Credit reversed = NET AMOUNT (plus the
                Cash refund below when the returns outweighed the
                bill). */}
            {receipt.returnTotalPaisa > 0 && (
              <Row
                label="Returns"
                value={`−${formatPaisa(receipt.returnTotalPaisa, "")}`}
              />
            )}
            {receipt.returnCreditReversedPaisa > 0 && (
              <Row
                label="Credit reversed"
                value={`+${formatPaisa(receipt.returnCreditReversedPaisa, "")}`}
              />
            )}
          </>
        )}
        <div className="my-2 border-t border-double" />
        <div className="flex items-baseline justify-between text-[17px] font-extrabold">
          <span>{receipt.isReturn ? "REFUND" : "NET AMOUNT"}</span>
          <span>Rs {formatPaisa(receipt.totalPaisa, "").trim()}</span>
        </div>
        {receipt.isReturn ? (
          <>
            {receipt.refundPaisa > 0 && (
              <Row
                label="Cash refund"
                value={formatPaisa(receipt.refundPaisa, "")}
              />
            )}
            {receipt.creditReversedPaisa > 0 && (
              <Row
                label="Credit reversed"
                value={formatPaisa(receipt.creditReversedPaisa, "")}
              />
            )}
          </>
        ) : (
          <>
            {payment.kind === "cash" && receipt.partialCreditPaisa === 0 && (
              <>
                <Row
                  label="CASH PAID (Cash+)"
                  value={formatPaisa(payment.givenPaisa, "")}
                />
                <Row
                  label="BALANCE"
                  value={formatPaisa(payment.changePaisa, "")}
                  bold
                />
              </>
            )}
            {payment.kind === "card" && (
              <Row
                label="Card PAID"
                value={formatPaisa(receipt.totalPaisa, "")}
              />
            )}
            {payment.kind === "jazzcash" && (
              <Row
                label="JazzCash PAID"
                value={formatPaisa(receipt.totalPaisa, "")}
              />
            )}
            {payment.kind === "easypaisa" && (
              <Row
                label="EasyPaisa PAID"
                value={formatPaisa(receipt.totalPaisa, "")}
              />
            )}
            {payment.kind === "bank_transfer" && (
              <Row
                label="Bank Transfer PAID"
                value={formatPaisa(receipt.totalPaisa, "")}
              />
            )}
            {payment.kind === "cash_on_delivery" && (
              <Row
                label="Cash on Delivery PAID"
                value={formatPaisa(receipt.totalPaisa, "")}
              />
            )}
            {payment.kind === "cash" && receipt.partialCreditPaisa > 0 && (
              <>
                <Row
                  label="CASH PAID (Cash+)"
                  value={formatPaisa(payment.givenPaisa, "")}
                />
                {printBalance && (
                  <Row
                    label="BALANCE ON CREDIT"
                    value={formatPaisa(receipt.partialCreditPaisa, "")}
                    bold
                  />
                )}
              </>
            )}
            {payment.kind === "credit" && (
              <>
                <Row
                  label="Added to Credit"
                  value={formatPaisa(receipt.totalPaisa, "")}
                />
                {printBalance && payment.outstandingPaisa !== null && (
                  <Row
                    label="Outstanding Balance"
                    value={formatPaisa(payment.outstandingPaisa, "")}
                    bold
                  />
                )}
              </>
            )}
            {payment.kind === "split" && (
              <>
                {/* (Dec 3, rail split) One clear line per tender
                    from the stored legs; a legacy split (no legs)
                    keeps the old single-line block. */}
                {payment.legs.length > 0 ? (
                  <>
                    <Row label="SPLIT PAYMENT" value="" bold />
                    {payment.legs.map((leg) => (
                      <Row
                        key={leg.method}
                        label={
                          leg.method === "credit"
                            ? "ON CREDIT"
                            : leg.method === "cash"
                              ? "CASH PAID (Cash+)"
                              : `${saleMethodDisplayLabel(leg.method)} PAID`
                        }
                        value={formatPaisa(leg.amountPaisa, "")}
                      />
                    ))}
                    <Row
                      label="BALANCE"
                      value={formatPaisa(payment.changePaisa, "")}
                      bold
                    />
                    {printBalance &&
                      payment.legs.some((l) => l.method === "credit") &&
                      payment.outstandingPaisa !== null && (
                        <Row
                          label="Outstanding Balance"
                          value={formatPaisa(payment.outstandingPaisa, "")}
                          bold
                        />
                      )}
                  </>
                ) : (
                  <>
                    <Row
                      label="Split Payment (Cash + Card)"
                      value={formatPaisa(receipt.totalPaisa, "")}
                    />
                    <Row
                      label="CASH PAID (Cash+)"
                      value={formatPaisa(payment.givenPaisa, "")}
                    />
                    <Row
                      label="BALANCE"
                      value={formatPaisa(payment.changePaisa, "")}
                      bold
                    />
                  </>
                )}
              </>
            )}
            {/* (189) A mixed bill whose returns outweighed the
                sale: the excess went back to the customer in
                cash. */}
            {receipt.cashRefundPaisa > 0 && (
              <Row
                label="Cash refund"
                value={formatPaisa(receipt.cashRefundPaisa, "")}
                bold
              />
            )}
          </>
        )}
        {/* (194, owner Dec 3) The ACC slip's boxed saving line:
            item-level + bill-level discount together. Never on
            a return slip. */}
        {!receipt.isReturn && receipt.savedPaisa > 0 && (
          <p className={`mt-3 border border-neutral-900 py-1 text-center text-[13px] ${hBold}`}>
            YOU HAVE SAVED Rs. {formatPaisa(receipt.savedPaisa, "").trim()}
          </p>
        )}
        <div className="my-3 border-t border-dashed" />
        {receipt.additionalNote && (
          <p className="text-center text-xs">Additional comments: {receipt.additionalNote}</p>
        )}
        {printerSettings?.footerText && (
          <p className="mb-1 whitespace-pre-line text-center text-xs">
            {printerSettings.footerText}
          </p>
        )}
        <p className="text-center text-xs">
          {receipt.thankYouNote !== DEFAULT_THANK_YOU_NOTE
            ? receipt.thankYouNote
            : "PLEASE VISIT AGAIN ...... THANKS"}
        </p>
        {receipt.qrImageUrl && (
          <>
            <div className="my-3 border-t border-dashed" />
            <div className="text-center">
              <p className="text-xs font-bold">{receipt.qrTitle}</p>
              <img
                src={receipt.qrImageUrl}
                alt={receipt.qrTitle}
                className="mx-auto mt-1 h-[110px] w-[110px] object-contain"
              />
            </div>
          </>
        )}
        {/* (193) Brand footer — every retail slip closes with it:
            a light dotted rule (inset, so it reads as a footer
            and not another section divider) over small
            letter-spaced text — the same footer the QZ builder
            prints (lib/retail-slip-html.ts). */}
        <div className="mx-6 mt-3 border-t border-dotted border-neutral-400" />
        <p className="mt-1.5 text-center text-[10px] tracking-[0.18em] text-neutral-500">
          {isDemoMode() ? (
            DEMO_POWERED_BY
          ) : (
            <>
              Powered by{" "}
              <span className="font-semibold text-neutral-700">asanaipos.com</span>
            </>
          )}
        </p>
      </div>
    </>
  );
}
