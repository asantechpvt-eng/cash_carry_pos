// Customer Ledger slip prints (Dec 3, 2026 — owner order:
// "customer ledger m sy kisi b customer ki alg alg bill ka b
// print nikal saku or totall bill b ak e slip m nikal saku m"
// + "or sari slips b ak click pr nikalni ho to nikal skyn").
//
// Three prints live on the Customer Ledger (/retail/credit):
//   1. per-bill — each Credit Sale row reprints THAT sale's slip
//      (the counter's own reprint path; shaped in CreditApp).
//   2. all bills on ONE slip — this module's statement slip:
//      every bill (date, bill ref, amount), payments, the bills
//      total and the outstanding balance, on the 80mm paper.
//   3. Print All Slips — every bill's individual slip in one
//      click (sequential QZ sends; one combined browser
//      document with page breaks as the fallback).
//
// Pure and dependency-light (the retail-slip-html pattern):
// figures pass through untouched from the ledger entries the
// API already returns; this module only decides how the paper
// reads and which entries are bills. Money is integer paisa.
//
// Relative imports, deliberately: unit-tested with plain
// `node --test`, which cannot resolve the "@/..." alias.
import type { ReceiptData } from "./client.ts";
import { formatPaisa } from "./money.ts";
import { billRefForSale } from "./retail-receipt.ts";
import {
  retailReceiptBodyHtml,
  retailSlipDate,
} from "./retail-slip-html.ts";
import { saleMethodDisplayLabel, splitBreakdownText } from "./retail-split.ts";
import type { SplitLeg } from "./retail-sale.ts";

/** One signed credit-ledger row, as GET /api/retail/credit/[id]
 *  returns it (lib/retail-credit-store). */
export interface LedgerSlipEntry {
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
  created_at: string;
  balance_after_paisa: number;
  /** (Dec 3, split clarity) The sale's split legs when the
   *  entry came from a split bill. */
  split_legs?: { method: string; amountPaisa: number }[] | null;
  sale_total_paisa?: number | null;
  /** (Owner Dec 9) Payment method word on the slip — "Card". */
  payment_method?: string | null;
  bank_name?: string | null;
}

export interface LedgerBill {
  saleId: string;
  billRef: string;
  createdAt: string;
  amountPaisa: number;
  /** (Dec 3, split clarity) Split legs of the bill, when any —
   *  the statement prints the breakdown under the bill row. */
  splitLegs: { method: string; amountPaisa: number }[] | null;
  saleTotalPaisa: number | null;
}

/** The bills of a ledger: Credit Sale rows that carry a sale
 *  (a credit_sale without a sale_id is not a printable bill),
 *  oldest first — the order they read on the statement slip and
 *  the order Print All Slips sends them. */
export function ledgerBills(entries: LedgerSlipEntry[]): LedgerBill[] {
  return entries
    .filter((e) => e.kind === "credit_sale" && e.sale_id)
    .map((e) => ({
      saleId: e.sale_id as string,
      billRef: billRefForSale(e.sale_id as string),
      createdAt: e.created_at,
      amountPaisa: e.amount_paisa,
      splitLegs:
        e.split_legs && e.split_legs.length > 0 ? e.split_legs : null,
      saleTotalPaisa: e.sale_total_paisa ?? null,
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export interface LedgerSlipTotals {
  billCount: number;
  billsTotalPaisa: number;
  paymentsTotalPaisa: number;
}

/** Statement totals: every credit sale's amount (bills total),
 *  every payment's amount as a positive figure (payments are
 *  stored negative in the signed ledger). Opening balances and
 *  adjustments are neither — they show in the outstanding only. */
export function ledgerSlipTotals(entries: LedgerSlipEntry[]): LedgerSlipTotals {
  let billsTotalPaisa = 0;
  let paymentsTotalPaisa = 0;
  let billCount = 0;
  for (const e of entries) {
    if (e.kind === "credit_sale") {
      billsTotalPaisa += e.amount_paisa;
      billCount += 1;
    } else if (e.kind === "payment") {
      paymentsTotalPaisa += Math.abs(e.amount_paisa);
    }
  }
  return { billCount, billsTotalPaisa, paymentsTotalPaisa };
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const RULE = `<div style="border-top:1px dashed #111;margin:8px 0;"></div>`;

/** (193) Brand footer — every retail slip closes with it, the
 *  ledger statement slips included: a light dotted rule (inset,
 *  so it reads as a footer and not another section divider)
 *  over small letter-spaced text. */
const POWERED_BY =
  `<div style="border-top:1px dotted #999;margin:10px 24px 0;"></div>` +
  `<div style="text-align:center;margin-top:4px;font-size:10px;letter-spacing:1.5px;color:#555;">Powered by <span style="font-weight:700;color:#333;">asanaipos.com</span></div>`;

function centered(extra = ""): string {
  return `style="text-align:center;${extra}"`;
}

function row(label: string, value: string, style = ""): string {
  return (
    `<table style="width:100%;border-collapse:collapse;${style}"><tr>` +
    `<td style="text-align:left;vertical-align:top;">${label}</td>` +
    `<td style="text-align:right;vertical-align:top;">${value}</td>` +
    `</tr></table>`
  );
}

function docWrap(widthPx: number, body: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>@page { margin: 0; } body { margin: 0; font-family: "Courier New", monospace; font-size: 13px; color: #111; }</style></head>` +
    `<body><div style="width:${widthPx}px;margin:0 auto;padding:8px 4px;">${body}</div></body></html>`
  );
}

export interface LedgerSlipInput {
  shopName: string;
  /** (193) The slip's own shop-name setting prints SMALL at the
   *  top; the Business Name keeps the large size. */
  shopNameSmall?: boolean;
  branchName?: string | null;
  branchPhone?: string | null;
  customerName: string;
  customerPhone?: string | null;
  entries: LedgerSlipEntry[];
  outstandingPaisa: number;
  printedAtIso: string;
  paperWidthMm?: number;
}

/** All of one customer's bills on ONE 80mm slip — the ledger
 *  statement slip: shop header, customer, every bill (date,
 *  bill ref, amount), payments when there are any, the bills
 *  total, the paid total and the outstanding balance. Balances
 *  are the point of this slip, so the counter's Print Balance
 *  tick does not apply here. */
export function retailLedgerSlipHtml(input: LedgerSlipInput): string {
  const money = (p: number) => esc(formatPaisa(p, "").trim());
  const bills = ledgerBills(input.entries);
  const payments = input.entries
    .filter((e) => e.kind === "payment")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const totals = ledgerSlipTotals(input.entries);
  const parts: string[] = [];

  parts.push(
    `<div ${centered()}>` +
      `<div style="font-size:${input.shopNameSmall ? 13 : 17}px;font-weight:800;">${esc(input.shopName)}</div>` +
      (input.branchName
        ? `<div style="font-size:12px;">${esc(input.branchName)}</div>`
        : "") +
      (input.branchPhone
        ? `<div style="font-size:12px;">MOB: ${esc(input.branchPhone)}</div>`
        : "") +
      `<div style="margin-top:2px;font-size:13px;font-weight:800;">CUSTOMER LEDGER</div>` +
      `</div>`,
  );
  parts.push(RULE);
  parts.push(
    row("CUSTOMER:", `<strong>${esc(input.customerName)}</strong>`) +
      (input.customerPhone
        ? row("PHONE:", esc(input.customerPhone))
        : "") +
      row("DATE:", esc(retailSlipDate(input.printedAtIso))),
  );
  parts.push(RULE);

  parts.push(
    `<table style="width:100%;border-collapse:collapse;font-size:12px;">` +
      `<tr style="font-weight:700;">` +
      `<td style="text-align:left;">DATE</td>` +
      `<td style="text-align:left;">BILL #</td>` +
      `<td style="text-align:right;">AMOUNT</td></tr>` +
      bills
        .map(
          (b) =>
            `<tr>` +
            `<td style="text-align:left;">${esc(retailSlipDate(b.createdAt))}</td>` +
            `<td style="text-align:left;">${esc(b.billRef)}</td>` +
            `<td style="text-align:right;">${money(b.amountPaisa)}</td></tr>` +
            // (Dec 3, split clarity) A split bill's tender
            // breakdown under its row — the AMOUNT above is
            // only the credit portion on the khata.
            (b.splitLegs
              ? `<tr><td colspan="3" style="text-align:left;font-size:11px;">` +
                `Split: ${esc(splitBreakdownText(b.splitLegs, (p) => formatPaisa(p, "").trim()))}` +
                (b.saleTotalPaisa !== null
                  ? ` (bill ${money(b.saleTotalPaisa)})`
                  : "") +
                `</td></tr>`
              : ""),
        )
        .join("") +
      `</table>`,
  );

  if (payments.length > 0) {
    parts.push(RULE);
    parts.push(`<div style="font-size:12px;font-weight:700;">PAYMENTS</div>`);
    parts.push(
      `<table style="width:100%;border-collapse:collapse;font-size:12px;">` +
        payments
          .map(
            (p) =>
              `<tr>` +
              `<td style="text-align:left;">${esc(retailSlipDate(p.created_at))} · ${esc(saleMethodDisplayLabel(p.payment_method ?? "cash"))}${p.bank_name ? ` · ${esc(p.bank_name)}` : ""}</td>` +
              `<td style="text-align:right;">${money(Math.abs(p.amount_paisa))}</td></tr>`,
          )
          .join("") +
        `</table>`,
    );
  }

  parts.push(RULE);
  parts.push(
    row(`TOTAL BILLS (${totals.billCount}):`, `<strong>${money(totals.billsTotalPaisa)}</strong>`) +
      (totals.paymentsTotalPaisa > 0
        ? row("TOTAL PAID:", money(totals.paymentsTotalPaisa))
        : "") +
      row(
        "OUTSTANDING BALANCE:",
        `<strong style="font-size:15px;">${money(input.outstandingPaisa)}</strong>`,
      ),
  );
  parts.push(RULE);
  parts.push(
    `<div ${centered("font-size:12px;")}>PLEASE VISIT AGAIN ...... THANKS</div>`,
  );
  parts.push(POWERED_BY);

  return docWrap(input.paperWidthMm === 58 ? 260 : 340, parts.join(""));
}

// --- Supplier Ledger (Dec 3, owner add-on: "or hr supplier
// ka b") — the same three prints on the payables side. -------

/** One signed supplier-ledger row, as GET
 *  /api/retail/ledgers/suppliers/[id] returns it. */
export interface SupplierSlipEntry {
  kind: string;
  amount_paisa: number;
  ref: string | null;
  grn_id: string | null;
  created_at: string;
  balance_after_paisa: number;
  payment_method?: string | null;
  bank_name?: string | null;
}

export interface SupplierBill {
  grnId: string;
  ref: string;
  createdAt: string;
  amountPaisa: number;
}

/** The bills of a supplier ledger: Purchase (GRN) rows that
 *  carry a GRN id, oldest first. */
export function supplierLedgerBills(
  entries: SupplierSlipEntry[],
): SupplierBill[] {
  return entries
    .filter((e) => e.kind === "purchase" && e.grn_id)
    .map((e) => ({
      grnId: e.grn_id as string,
      ref: e.ref ?? "",
      createdAt: e.created_at,
      amountPaisa: e.amount_paisa,
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export interface SupplierSlipInput {
  shopName: string;
  /** (193) The slip's own shop-name setting prints SMALL at the
   *  top; the Business Name keeps the large size. */
  shopNameSmall?: boolean;
  supplierName: string;
  supplierPhone?: string | null;
  entries: SupplierSlipEntry[];
  outstandingPaisa: number;
  printedAtIso: string;
  paperWidthMm?: number;
}

/** All of one supplier's bills on ONE 80mm slip: shop header,
 *  supplier, every purchase (date, GRN ref, amount), payments
 *  when there are any, the purchases total, the paid total and
 *  the outstanding payable. */
export function retailSupplierLedgerSlipHtml(
  input: SupplierSlipInput,
): string {
  const money = (p: number) => esc(formatPaisa(p, "").trim());
  const bills = supplierLedgerBills(input.entries);
  const payments = input.entries
    .filter((e) => e.kind === "payment")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const purchasesTotal = input.entries
    .filter((e) => e.kind === "purchase")
    .reduce((a, e) => a + e.amount_paisa, 0);
  const paidTotal = payments.reduce(
    (a, e) => a + Math.abs(e.amount_paisa),
    0,
  );
  const parts: string[] = [];

  parts.push(
    `<div ${centered()}>` +
      `<div style="font-size:${input.shopNameSmall ? 13 : 17}px;font-weight:800;">${esc(input.shopName)}</div>` +
      `<div style="margin-top:2px;font-size:13px;font-weight:800;">SUPPLIER LEDGER</div>` +
      `</div>`,
  );
  parts.push(RULE);
  parts.push(
    row("SUPPLIER:", `<strong>${esc(input.supplierName)}</strong>`) +
      (input.supplierPhone
        ? row("PHONE:", esc(input.supplierPhone))
        : "") +
      row("DATE:", esc(retailSlipDate(input.printedAtIso))),
  );
  parts.push(RULE);

  parts.push(
    `<table style="width:100%;border-collapse:collapse;font-size:12px;">` +
      `<tr style="font-weight:700;">` +
      `<td style="text-align:left;">DATE</td>` +
      `<td style="text-align:left;">GRN #</td>` +
      `<td style="text-align:right;">AMOUNT</td></tr>` +
      bills
        .map(
          (b) =>
            `<tr>` +
            `<td style="text-align:left;">${esc(retailSlipDate(b.createdAt))}</td>` +
            `<td style="text-align:left;">${esc(b.ref)}</td>` +
            `<td style="text-align:right;">${money(b.amountPaisa)}</td></tr>`,
        )
        .join("") +
      `</table>`,
  );

  if (payments.length > 0) {
    parts.push(RULE);
    parts.push(`<div style="font-size:12px;font-weight:700;">PAYMENTS</div>`);
    parts.push(
      `<table style="width:100%;border-collapse:collapse;font-size:12px;">` +
        payments
          .map(
            (p) =>
              `<tr>` +
              `<td style="text-align:left;">${esc(retailSlipDate(p.created_at))} · ${esc(saleMethodDisplayLabel(p.payment_method ?? "cash"))}${p.bank_name ? ` · ${esc(p.bank_name)}` : ""}</td>` +
              `<td style="text-align:right;">${money(Math.abs(p.amount_paisa))}</td></tr>`,
          )
          .join("") +
        `</table>`,
    );
  }

  parts.push(RULE);
  parts.push(
    row(
      `TOTAL PURCHASES (${bills.length}):`,
      `<strong>${money(purchasesTotal)}</strong>`,
    ) +
      (paidTotal > 0 ? row("TOTAL PAID:", money(paidTotal)) : "") +
      row(
        "OUTSTANDING PAYABLE:",
        `<strong style="font-size:15px;">${money(input.outstandingPaisa)}</strong>`,
      ),
  );
  parts.push(RULE);
  parts.push(
    `<div ${centered("font-size:12px;")}>PLEASE VISIT AGAIN ...... THANKS</div>`,
  );
  parts.push(POWERED_BY);

  return docWrap(input.paperWidthMm === 58 ? 260 : 340, parts.join(""));
}

/** Print All Slips, browser fallback: every bill's slip body in
 *  ONE print document, a page break after each slip but the
 *  last — one dialog prints the whole set. The QZ path sends
 *  the slips one by one instead (each slip cuts separately). */
export function retailLedgerSlipsBatchHtml(receipts: ReceiptData[]): string {
  const width =
    receipts[0]?.paper_width_mm === 58 ? 260 : 340;
  const bodies = receipts.map((r, i) =>
    i === receipts.length - 1
      ? retailReceiptBodyHtml(r, { bill: false, printBalance: true })
      : `<div style="page-break-after:always;">${retailReceiptBodyHtml(r, { bill: false, printBalance: true })}</div>`,
  );
  return docWrap(width, bodies.join(""));
}
