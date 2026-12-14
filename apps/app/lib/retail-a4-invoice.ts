// A4 Sales Invoice figures (owner Dec 12, 2026 ~05:15: the
// Reference-style A4 invoice) — pure helpers behind
// app/retail/components/RetailA4Invoice.tsx.
//
// The invoice renders the SAME shaped RetailReceipt the thermal
// slip prints (lib/retail-receipt.ts): every figure here is a
// sum of that view-model, never a recomputation from the raw
// sale. The totals row reads Qty / Discount / Amount over the
// printed lines; Gross Total is the bill subtotal, Net Total is
// the stored total, and the payment block lists each tender
// exactly as the thermal slip does — Cash Paid, Card, Bank
// Transfer, JazzCash, EasyPaisa, Cash on Delivery, Credit
// Amount (the khata part), plus the outstanding balance when
// the sale carries one.
//
// Relative imports, deliberately: unit-tested with plain
// `node --test`, which cannot resolve the "@..." alias.
import type { RetailReceipt } from "./retail-receipt.ts";
import { formatReceiptQty } from "./retail-receipt.ts";
import { saleMethodDisplayLabel } from "./retail-split.ts";
import { slipUnitSuffix } from "./retail-barcodes.ts";

export interface A4InvoiceLine {
  srNo: number;
  name: string;
  unitPricePaisa: number;
  qty: number;
  discountPaisa: number;
  amountPaisa: number;
}

export interface A4InvoicePayment {
  label: string;
  amountPaisa: number;
  bold?: boolean;
}

export interface A4InvoiceTotals {
  lines: A4InvoiceLine[];
  /** Totals row: Σ qty, Σ line discounts, Σ line amounts. */
  qtyTotal: number;
  qtyTotalText: string;
  discountTotalPaisa: number;
  linesAmountPaisa: number;
  /** Gross Total = bill subtotal (before discounts). */
  grossPaisa: number;
  /** Bill discount (line + bill-level) as the slip carries it. */
  discountPaisa: number;
  /** Net Total = stored bill total. */
  netPaisa: number;
  payments: A4InvoicePayment[];
  /** The credit (khata) part of this bill, 0 when fully paid. */
  creditPaisa: number;
}

/** The MOP (mode of payment) line the reference invoice
 *  prints top-left — "Credit", "Cash", "Card", "Split" ... */
export function a4InvoiceMopLabel(receipt: RetailReceipt): string {
  if (receipt.isReturn) return "Return";
  const p = receipt.payment;
  switch (p.kind) {
    case "cash":
      return receipt.partialCreditPaisa > 0 ? "Cash + Credit" : "Cash";
    case "card":
      return "Card";
    case "jazzcash":
      return "JazzCash";
    case "easypaisa":
      return "EasyPaisa";
    case "bank_transfer":
      return "Bank Transfer";
    case "cash_on_delivery":
      return "Cash on Delivery";
    case "credit":
      return "Credit";
    case "split":
      return "Split";
  }
}

/** The reference invoice's date form: 22/Nov/2026 01:03:19 PM
 *  (the shop's Asia/Karachi clock). An unparseable timestamp
 *  falls back to the raw value, never a guessed date. */
export function formatA4InvoiceDate(createdAt: string): string {
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return createdAt;
  // The shop's clock is Asia/Karachi — format in that zone
  // explicitly, never the machine's local zone (the dev VM runs
  // UTC and would print 08:03 AM for a 01:03 PM PKT sale).
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).formatToParts(d);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return (
    `${get("day")}/${get("month")}/${get("year")} ` +
    `${get("hour")}:${get("minute")}:${get("second")} ${get("dayPeriod").toUpperCase()}`
  );
}

/** The A4 invoice's figures, from the shaped receipt alone. */
export function a4InvoiceTotals(receipt: RetailReceipt): A4InvoiceTotals {
  const allLines = [...receipt.lines, ...receipt.returnLines];
  const lines: A4InvoiceLine[] = allLines.map((line, i) => ({
    srNo: i + 1,
    name:
      line.name +
      slipUnitSuffix(line.name, line.unitName) +
      (line.salespersonCode ? ` [${line.salespersonCode}]` : "") +
      (i >= receipt.lines.length ? " (Return)" : ""),
    unitPricePaisa: line.unitPricePaisa,
    qty: line.qty,
    discountPaisa: line.discountPaisa,
    amountPaisa: line.lineTotalPaisa,
  }));
  const qtyTotal = allLines.reduce(
    (sum, l) => sum + (receipt.isReturn ? Math.abs(l.qty) : l.qty),
    0,
  );
  const discountTotalPaisa = allLines.reduce(
    (sum, l) => sum + l.discountPaisa,
    0,
  );
  const linesAmountPaisa = allLines.reduce(
    (sum, l) => sum + l.lineTotalPaisa,
    0,
  );

  const payments: A4InvoicePayment[] = [];
  let creditPaisa = 0;
  const p = receipt.payment;
  if (receipt.isReturn) {
    if (receipt.refundPaisa > 0) {
      payments.push({ label: "Cash refund", amountPaisa: receipt.refundPaisa });
    }
    if (receipt.creditReversedPaisa > 0) {
      payments.push({
        label: "Credit reversed",
        amountPaisa: receipt.creditReversedPaisa,
      });
    }
  } else if (p.kind === "cash" && receipt.partialCreditPaisa === 0) {
    payments.push({ label: "Cash Paid", amountPaisa: p.givenPaisa });
    if (p.changePaisa > 0) {
      payments.push({ label: "Balance", amountPaisa: p.changePaisa, bold: true });
    }
  } else if (p.kind === "cash") {
    payments.push({ label: "Cash Paid", amountPaisa: p.givenPaisa });
    creditPaisa = receipt.partialCreditPaisa;
    payments.push({
      label: "Credit Amount",
      amountPaisa: receipt.partialCreditPaisa,
      bold: true,
    });
  } else if (p.kind === "credit") {
    creditPaisa = receipt.totalPaisa;
    payments.push({
      label: "Credit Amount",
      amountPaisa: receipt.totalPaisa,
      bold: true,
    });
    if (receipt.payment.kind === "credit" && p.outstandingPaisa !== null) {
      payments.push({
        label: "Outstanding Balance",
        amountPaisa: p.outstandingPaisa,
        bold: true,
      });
    }
  } else if (p.kind === "split") {
    for (const leg of p.legs) {
      const amount = leg.amountPaisa;
      if (leg.method === "credit") {
        creditPaisa += amount;
        payments.push({ label: "Credit Amount", amountPaisa: amount, bold: true });
      } else if (leg.method === "cash") {
        payments.push({ label: "Cash Paid", amountPaisa: amount });
      } else {
        payments.push({
          label: `${saleMethodDisplayLabel(leg.method)} Paid`,
          amountPaisa: amount,
        });
      }
    }
    if (p.changePaisa > 0) {
      payments.push({ label: "Balance", amountPaisa: p.changePaisa, bold: true });
    }
    if (p.outstandingPaisa !== null && creditPaisa > 0) {
      payments.push({
        label: "Outstanding Balance",
        amountPaisa: p.outstandingPaisa,
        bold: true,
      });
    }
  } else {
    // card / jazzcash / easypaisa / bank_transfer / cash_on_delivery:
    // the whole net total went by that tender.
    payments.push({
      label:
        p.kind === "cash_on_delivery"
          ? "Cash on Delivery"
          : `Paid by ${saleMethodDisplayLabel(p.kind)}`,
      amountPaisa: receipt.totalPaisa,
    });
  }
  if (receipt.cashRefundPaisa > 0) {
    payments.push({ label: "Cash refund", amountPaisa: receipt.cashRefundPaisa, bold: true });
  }

  return {
    lines,
    qtyTotal,
    qtyTotalText: formatReceiptQty(qtyTotal),
    discountTotalPaisa,
    linesAmountPaisa,
    grossPaisa: receipt.subtotalPaisa,
    discountPaisa: receipt.discountPaisa,
    netPaisa: receipt.totalPaisa,
    payments,
    creditPaisa,
  };
}
