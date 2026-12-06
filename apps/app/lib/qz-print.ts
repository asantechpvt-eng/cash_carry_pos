// QZ Tray direct printing — the PURE half (paper-kitchen-print,
// Part B): printer-name handling, the routing plans, and the HTML
// payloads. The browser connector (lib/qz-client.ts) is the only
// impure part; everything decided here is unit-tested.
//
// Why this exists: in paper mode the kitchen slip lives in TWO
// places — the kitchen printer and the cashier printer — and a
// browser print dialog cannot send one job to two printers, let
// alone silently. QZ Tray (free/open-source, on the cashier PC) can.
// When QZ is unreachable or the names are not configured, every
// print falls back to the established screen presentation + browser
// dialog; a print failure never blocks or loses a sale.
//
// The payloads are standalone HTML documents built from the same
// slip data the on-screen components render (KotSlip / ReceiptSlip /
// PreBillSlip), with inline styles: QZ's renderer never sees the
// app's stylesheet, so the paper is rebuilt with tables and inline
// CSS — the same CONTENT, in the paper's own monospace form, not a
// pixel copy of the screen. (Kitchen-slip content includes prices
// since the owner's Oct 23, 2026 decision — see kotItemsTotalPaisa.)

// Relative imports, deliberately: this module is unit-tested with
// plain `node --test`, which cannot resolve the "@/..." alias (the
// salary-slip / payroll-math dependency-free pattern). Same files,
// no duplicated logic.
import type { ReceiptData } from "./client.ts";
import { formatPaisa } from "./money.ts";
import { groupByKitchenSection } from "./desi-menu.ts";

// ---------------------------------------------------------------------------
// Printer names

export interface PrinterNames {
  kitchen: string | null;
  cashier: string | null;
}

/** A stored/typed printer name, normalized: trimmed; blank or not a
 *  string at all = not configured (null). */
export function normalizePrinterName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** The routing names from a tenant-settings payload (schema 077). */
export function printerNamesFromSettings(
  settings:
    | {
        kitchen_printer_name?: string | null;
        cashier_printer_name?: string | null;
      }
    | null
    | undefined,
): PrinterNames {
  return {
    kitchen: normalizePrinterName(settings?.kitchen_printer_name),
    cashier: normalizePrinterName(settings?.cashier_printer_name),
  };
}

/** Settings-write validation for one printer name (schema 077): a
 *  present value must be a string of at most 200 chars (the column
 *  is free text — the name as the cashier PC knows the printer);
 *  blank clears the mapping. Mirrors lib/api's optString contract. */
export function validatePrinterNameInput(
  value: unknown,
): { name: string | null } | { error: string } {
  if (value === null) return { name: null };
  if (typeof value !== "string") {
    return { error: "printer name must be a string" };
  }
  const trimmed = value.trim();
  if (trimmed.length > 200) {
    return { error: "printer name must be at most 200 characters" };
  }
  return { name: trimmed === "" ? null : trimmed };
}

// ---------------------------------------------------------------------------
// Routing plans — which printer gets which document. The connector
// executes a "qz" plan job by job; a "browser" plan means the caller
// presents the document on screen exactly as before QZ existed.

export type QzJobDoc = "kitchen-copy" | "cashier-copy" | "bill";

export interface QzJob {
  printer: string;
  doc: QzJobDoc;
}

export type PrintPlan =
  | { route: "qz"; jobs: QzJob[] }
  | { route: "browser"; reason: "qz-unavailable" | "printers-not-configured" };

/** A kitchen-slip document's jobs. Paper mode (the two-copy rule):
 *  the KITCHEN COPY to the kitchen printer AND the CASHIER COPY to
 *  the cashier printer — both names are required, because silently
 *  printing only one of the two papers would quietly break the
 *  rule. KDS: the single kitchen copy to the kitchen printer. */
export function planKitchenPrint(input: {
  qzAvailable: boolean;
  names: PrinterNames;
  paperMode: boolean;
}): PrintPlan {
  const { kitchen, cashier } = input.names;
  if (input.paperMode) {
    // The kitchen printer is the one name a paper-mode kitchen
    // cannot do without — without it the slip has nowhere silent
    // to go and the browser presents it instead.
    if (!kitchen) {
      return { route: "browser", reason: "printers-not-configured" };
    }
    if (!input.qzAvailable) {
      return { route: "browser", reason: "qz-unavailable" };
    }
    // Single-printer setups (owner, Oct 23, 2026 — KKR's only
    // printer sits in the kitchen): when no cashier printer is
    // named, the cashier copy follows the kitchen copy to the
    // kitchen printer, and when both fields carry the same name
    // both jobs land on that one printer — either way the plan is
    // exactly two jobs, each copy printed ONCE, one after the
    // other, as two clearly separated documents. A copy is never
    // skipped and never fired twice because the names coincide.
    return {
      route: "qz",
      jobs: [
        { printer: kitchen, doc: "kitchen-copy" },
        { printer: cashier ?? kitchen, doc: "cashier-copy" },
      ],
    };
  }
  if (!kitchen) {
    return { route: "browser", reason: "printers-not-configured" };
  }
  if (!input.qzAvailable) {
    return { route: "browser", reason: "qz-unavailable" };
  }
  return { route: "qz", jobs: [{ printer: kitchen, doc: "kitchen-copy" }] };
}

/** A bill / paid receipt's jobs: the cashier printer only — the
 *  kitchen never gets the bill (spec rows 5–6). */
export function planBillPrint(input: {
  qzAvailable: boolean;
  names: PrinterNames;
}): PrintPlan {
  if (!input.names.cashier) {
    return { route: "browser", reason: "printers-not-configured" };
  }
  if (!input.qzAvailable) {
    return { route: "browser", reason: "qz-unavailable" };
  }
  return {
    route: "qz",
    jobs: [{ printer: input.names.cashier, doc: "bill" }],
  };
}

// ---------------------------------------------------------------------------
// Presented-set summary (print-logic perfection, Oct 23, 2026): the
// ONE plain line every slip overlay's header carries, stating what
// its Print action will print and where each document goes — so a
// cashier never has to guess which slip belongs to which printer.
// Pure so every overlay (till, Order Detail, waiter) words it the
// same way and it is unit-tested.

export interface PrintSetPart {
  /** The document's name as the cashier knows it ("Bill",
   *  "Kitchen copy", "Cashier copy", "Receipt"). */
  label: string;
  /** Where it goes ("cashier printer", "kitchen printer"). */
  destination: string;
}

export function printSetSummary(parts: PrintSetPart[]): string {
  if (parts.length === 0) return "";
  const list = parts.map((p) => `${p.label} → ${p.destination}`).join(" · ");
  return parts.length === 1
    ? `Print sends 1 slip: ${list}`
    : `Print sends ${parts.length} slips: ${list}`;
}

/** The BROWSER path's summary for the same presented set
 *  (per-document browser printing, Oct 23, 2026): when the set
 *  cannot route silently through QZ Tray — the printer names its
 *  routing plan needs are not configured — the overlay's Print
 *  opens ONE browser print dialog, and a browser job can only go
 *  to the ONE printer the cashier picks in that dialog. So in the
 *  browser path Print sends ONLY the document whose tab is
 *  selected, and the header must say exactly that: it names the
 *  selected document, tells the cashier to pick THAT document's
 *  printer in the print window, and points at the tabs for the
 *  rest of the set (the overlay stays open — no slip is lost).
 *  Under QZ routing the hosts keep printSetSummary's full-set
 *  wording, because there the whole set really does print in one
 *  action, each document to its own named printer. */
export function printBrowserDocSummary(
  parts: PrintSetPart[],
  activeIndex: number,
): string {
  if (parts.length === 0) return "";
  if (parts.length === 1) return printSetSummary(parts);
  const active = parts[activeIndex] ?? parts[0];
  const others = parts
    .filter((_, i) => i !== (parts[activeIndex] ? activeIndex : 0))
    .map((p) => `the ${p.label}`);
  const othersText =
    others.length === 1
      ? others[0]
      : `${others.slice(0, -1).join(", ")} and ${others[others.length - 1]}`;
  return (
    `Print sends the ${active.label} only — pick the ${active.destination} ` +
    `in the print window. Switch tabs to print ${othersText}.`
  );
}

/** The parts of the paper-mode kitchen document: the kitchen copy
 *  to the kitchen printer, the cashier copy to the cashier printer. */
export const KITCHEN_SET_PARTS: PrintSetPart[] = [
  { label: "Kitchen copy", destination: "kitchen printer" },
  { label: "Cashier copy", destination: "cashier printer" },
];

/** The parts of an UNPAID bill's print set (owner refinement,
 *  Oct 23, 2026): the bill itself PLUS the kitchen slip's both
 *  copies in the same action — the order has to be prepared. */
export const UNPAID_BILL_SET_PARTS: PrintSetPart[] = [
  { label: "Bill", destination: "cashier printer" },
  ...KITCHEN_SET_PARTS,
];

// ---------------------------------------------------------------------------
// HTML payloads

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function docWrap(widthPx: number, body: string): string {
  return (
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Print</title></head>` +
    `<body style="margin:0;padding:0;background:#ffffff;">` +
    `<div style="width:${widthPx}px;max-width:${widthPx}px;margin:0 auto;padding:16px;` +
    `font-family:'Courier New',monospace;font-size:13px;line-height:1.45;color:#111;">` +
    body +
    `</div></body></html>`
  );
}

function row(label: string, value: string, style = ""): string {
  return (
    `<table style="width:100%;border-collapse:collapse;${style}"><tr>` +
    `<td style="text-align:left;vertical-align:top;">${label}</td>` +
    `<td style="text-align:right;vertical-align:top;">${value}</td>` +
    `</tr></table>`
  );
}

const RULE = `<div style="border-top:1px dashed #111;margin:10px 0;"></div>`;
const CENTER = `style="text-align:center;"`;

function orderTypeText(orderType: string): string {
  return orderType === "dine_in"
    ? "Dine-in"
    : orderType === "delivery"
      ? "Delivery"
      : orderType === "service"
        ? "Service"
        : orderType === "drive_thru"
          ? "Drive-Thru"
          : "Takeaway";
}

// --- kitchen slip -----------------------------------------------------------

export interface KotHtmlItem {
  qty: number;
  name: string;
  variant: string | null;
  addons: { name: string; qty: number }[];
  kitchenSection?: string | null;
  /** Slip prices (owner decision, Oct 23, 2026 — supersedes the
   *  Oct 22 "kitchen slips never carry prices" rule): the order
   *  line's stored unit-price snapshot (unit_price_paisa). Absent
   *  when the caller's data cannot know the line's price — the
   *  slip then prints no amounts at all (kotItemsTotalPaisa's
   *  all-or-nothing rule), never a guessed number. */
  unitPricePaisa?: number | null;
}

/** A kitchen ticket's items total under the slip-prices rule
 *  (owner decision, Oct 23, 2026): the sum of qty × unit_price_paisa
 *  over the ticket's lines — THIS document's lines only (a round
 *  slip totals its round), priced from the order lines' stored
 *  snapshots, never the live menu. Returns null when the ticket
 *  is empty or ANY line lacks a price: a kitchen slip is either
 *  fully priced (amounts on every line + this total) or carries
 *  no amounts at all, so a partial total can never mislead.
 *  Shared by the QZ payload here and the on-screen KotSlip
 *  (PrintSlips.tsx) so both papers apply the identical rule. */
export function kotItemsTotalPaisa(
  items: { qty: number; unitPricePaisa?: number | null }[],
): number | null {
  if (items.length === 0) return null;
  let total = 0;
  for (const item of items) {
    if (item.unitPricePaisa == null) return null;
    total += item.qty * item.unitPricePaisa;
  }
  return total;
}

export interface KotHtmlTicket {
  stationName: string;
  round: number;
  firedAt: string;
  groupByKitchenSection?: boolean;
  items: KotHtmlItem[];
  /** Bill totals (owner, Oct 24, 2026 — cashier copy; Oct 24, 2026
   *  kitchen copy too): the order's receipt payload — the same
   *  figures the bill renders — carried so both copies print the
   *  full bill picture under their lines (slipBillTotalsRows).
   *  kotSlipHtml gates on the copy label AND the lines being
   *  priced: the cashier copy renders it whenever present, the
   *  kitchen copy only when its lines are priced (a price-less
   *  kitchen copy keeps the all-or-nothing fallback). Absent/null
   *  (the receipt could not be read) = the copy renders without
   *  the block, never with guessed figures. */
  billTotals?: ReceiptData | null;
}

export type KotHtmlBanner =
  | { kind: "updated"; at: string }
  | { kind: "additional" }
  | { kind: "cancel" }
  | null;

export interface KotHtmlMeta {
  tenantName: string;
  branchName: string;
  paperWidthMm?: number | null;
  orderNumber: number;
  /** Offline-queued sales only: printed in place of the order
   *  number (the server assigns the real number at sync). */
  orderLabel?: string | null;
  tokenNo?: number | null;
  orderType: string;
  tableName: string | null;
  deliveryAddress: string | null;
  /** Waiter attribution (owner order, Oct 24 2026): the picked
   *  waiter, else the creator when the creator is a waiter —
   *  rendered on every kitchen slip. Null = no waiter line. */
  waiterName?: string | null;
}

/** Print-logic perfection (Oct 23, 2026): the REPRINT mark. A
 *  kitchen copy produced OUTSIDE its original send moment (an
 *  unpaid-bill print pairing, a Kitchen Copy button tap, an Order
 *  Detail reprint) carries this box so the kitchen never cooks the
 *  same order twice from duplicate paper. Original send-moment
 *  copies stay unmarked. */
function reprintHtml(reprint: boolean): string {
  if (!reprint) return "";
  return (
    `<div style="border:2px solid #111;margin-top:8px;padding:4px;text-align:center;` +
    `font-size:15px;font-weight:800;letter-spacing:1px;">↻ REPRINT` +
    `<div style="font-size:11px;font-weight:700;">This order was already sent to the kitchen — do not cook it again.</div></div>`
  );
}

function bannerHtml(banner: KotHtmlBanner): string {
  if (!banner) return "";
  const box = (inner: string) =>
    `<div style="border:2px solid #111;margin-top:8px;padding:4px;text-align:center;` +
    `font-size:14px;font-weight:800;letter-spacing:0.5px;">${inner}</div>`;
  if (banner.kind === "updated") {
    return box(
      `⚠ UPDATED — ORDER CHANGED<div style="font-size:12px;font-weight:700;">Changed at ${esc(
        new Date(banner.at).toLocaleString("en-PK"),
      )}</div>`,
    );
  }
  if (banner.kind === "additional") return box(`ADDITIONAL — MORE ITEMS`);
  return box(`✖ CANCELLED — DO NOT COOK`);
}

function kotItemsHtml(ticket: KotHtmlTicket): string {
  // Slip prices (Oct 23, 2026): priced only under the all-or-
  // nothing rule — every line carries its snapshot or none do.
  const priced = kotItemsTotalPaisa(ticket.items) != null;
  const itemHtml = (item: KotHtmlItem) =>
    `<div style="margin-bottom:6px;">` +
    (priced
      ? row(
          `<span style="font-size:14px;font-weight:700;">${item.qty} × ${esc(item.name)}${
            item.variant ? ` (${esc(item.variant)})` : ""
          }</span>`,
          `<span style="font-size:14px;font-weight:700;">${esc(
            formatPaisa(item.qty * (item.unitPricePaisa ?? 0), ""),
          )}</span>`,
        )
      : `<div style="font-size:14px;font-weight:700;">${item.qty} × ${esc(item.name)}${
          item.variant ? ` (${esc(item.variant)})` : ""
        }</div>`) +
    item.addons
      .map(
        (a) =>
          `<div style="padding-left:16px;font-size:12px;">+ ${esc(a.name)} ×${a.qty}</div>`,
      )
      .join("") +
    `</div>`;
  if (ticket.groupByKitchenSection) {
    return groupByKitchenSection(ticket.items, (i) => i.kitchenSection)
      .map(
        (group) =>
          `<div style="margin-bottom:8px;">` +
          `<div style="border-bottom:1px solid #999;padding-bottom:2px;margin-bottom:4px;` +
          `font-size:12px;font-weight:800;letter-spacing:1px;">${esc(group.label.toUpperCase())}</div>` +
          group.items.map(itemHtml).join("") +
          `</div>`,
      )
      .join("");
  }
  return ticket.items.map(itemHtml).join("");
}

/** One row of a slip copy's bill-totals block. */
export interface SlipBillTotalsRow {
  label: string;
  amount: string;
  /** The TOTAL row: set off by a double rule and bolded, exactly
   *  as the bill sets it off. */
  strong?: boolean;
}

/** The bill's totals block for both slip copies (owner, Oct 24,
 *  2026 — cashier copy; Oct 24, 2026 kitchen copy too: "kitchen
 *  copy mein bhi tax show ho, aur tax ke baad total ban ke
 *  show ho") — the order's own figures from
 *  its receipt payload, presented EXACTLY as the bill/receipt
 *  presents them (receiptHtml / PreBillSlip): Subtotal always;
 *  Discount only when the order carries one, labelled with its
 *  name and reason; one row per stored service charge (the rate
 *  shown only when the stored charge carries one — a per-bill
 *  override); the delivery-fee row on delivery orders (FREE at
 *  zero); the tax row under the receipt's own label (included /
 *  override aware); TOTAL bold with the currency symbol. Both slip
 *  renderers consume these rows, so the on-screen copy and the QZ
 *  copy can never diverge. */
export function slipBillTotalsRows(receipt: ReceiptData): SlipBillTotalsRow[] {
  const plain = (p: number) => formatPaisa(p, "");
  const pct = (v: number) => String(Math.round(v * 1000) / 1000);
  const rows: SlipBillTotalsRow[] = [
    { label: "Subtotal", amount: plain(receipt.subtotal_paisa) },
  ];
  if (receipt.discount) {
    rows.push({
      label:
        `Discount${receipt.discount.name ? ` (${receipt.discount.name})` : ""}` +
        `${receipt.discount.reason ? ` — ${receipt.discount.reason}` : ""}`,
      amount: `−${plain(receipt.discount.amount_paisa)}`,
    });
  }
  for (const c of receipt.service_charges) {
    rows.push({
      label: `${c.name}${c.rate_percent != null ? ` (${pct(c.rate_percent)}%)` : ""}`,
      amount: plain(c.amount_paisa),
    });
  }
  if (receipt.type === "delivery") {
    rows.push({
      label: "Delivery fee",
      amount:
        (receipt.delivery_fee_paisa ?? 0) > 0
          ? plain(receipt.delivery_fee_paisa ?? 0)
          : "FREE",
    });
  }
  rows.push({ label: receiptTaxLabel(receipt), amount: plain(receipt.tax_total_paisa) });
  rows.push({
    label: "TOTAL",
    amount: formatPaisa(receipt.grand_total_paisa, receipt.currency_symbol),
    strong: true,
  });
  return rows;
}

/** The kitchen slip as a standalone HTML document for QZ — the same
 *  content as the on-screen KotSlip (same data, same banner, same
 *  copy label; prices under the slip-prices rule — see
 *  kotItemsTotalPaisa). `reprint` (print-logic perfection,
 *  Oct 23, 2026) marks a copy produced outside its send moment. */
export function kotSlipHtml(
  meta: KotHtmlMeta,
  ticket: KotHtmlTicket,
  copyLabel: string,
  banner: KotHtmlBanner,
  reprint = false,
): string {
  const widthPx = meta.paperWidthMm === 58 ? 260 : 340;
  const itemsTotalPaisa = kotItemsTotalPaisa(ticket.items);
  // Bill totals block (owner, Oct 24, 2026 — cashier copy; Oct 24,
  // 2026 kitchen copy too: "kitchen copy mein bhi tax show ho, aur
  // tax ke baad total ban ke show ho"): the full bill picture
  // under the copy's lines, from the order's receipt payload. The
  // cashier copy renders it whenever the receipt was read; the
  // kitchen copy only when its lines are priced — a price-less
  // kitchen copy keeps the all-or-nothing fallback.
  const billTotalsHtml =
    (copyLabel === "CASHIER COPY" || itemsTotalPaisa != null) &&
    ticket.billTotals
      ? slipBillTotalsRows(ticket.billTotals)
          .map((r) =>
            r.strong
              ? `<div style="border-top:3px double #111;margin:8px 0;"></div>` +
                row(
                  `<span style="font-size:16px;font-weight:700;">${esc(r.label)}</span>`,
                  `<span style="font-size:16px;font-weight:700;">${esc(r.amount)}</span>`,
                )
              : row(`<span>${esc(r.label)}</span>`, `<span>${esc(r.amount)}</span>`),
          )
          .join("")
      : "";
  const body =
    `<div ${CENTER}><div style="font-size:16px;font-weight:700;">${esc(meta.tenantName)}</div>` +
    `<div>${esc(meta.branchName)}</div>` +
    `<div style="border-top:2px solid #111;border-bottom:2px solid #111;margin-top:8px;` +
    `padding:4px 0;font-size:18px;font-weight:800;letter-spacing:2px;">${esc(copyLabel)}</div>` +
    reprintHtml(reprint) +
    bannerHtml(banner) +
    `<div style="margin-top:4px;font-size:14px;font-weight:700;">${esc(ticket.stationName)}</div></div>` +
    RULE +
    // Owner, Oct 25, 2026 — the daily order sequence appears on
    // NO printed slip, kitchen and cashier copies included. Only a
    // label renders here — e.g. an offline ticket's
    // "OFFLINE · QUEUED". The Token row below stays: it is the
    // ticket's identifier for matching the paper slip to its KDS
    // ticket.
    (meta.orderLabel
      ? row(`<span>Order</span>`, `<span style="font-size:16px;font-weight:700;">${esc(meta.orderLabel)}</span>`)
      : "") +
    (meta.tokenNo != null
      ? row(`<span>Token</span>`, `<span style="font-size:16px;font-weight:700;">${meta.tokenNo}</span>`)
      : "") +
    row(
      `<span style="font-size:12px;">${esc(orderTypeText(meta.orderType))}${meta.tableName ? ` · Table ${esc(meta.tableName)}` : ""}</span>`,
      `<span style="font-size:12px;">Round ${ticket.round}</span>`,
    ) +
    row(
      `<span style="font-size:12px;">Fired</span>`,
      `<span style="font-size:12px;">${esc(new Date(ticket.firedAt).toLocaleString("en-PK"))}</span>`,
    ) +
    (meta.waiterName
      ? row(
          `<span style="font-size:12px;font-weight:700;">Waiter</span>`,
          `<span style="font-size:12px;font-weight:700;">${esc(meta.waiterName)}</span>`,
        )
      : "") +
    (meta.orderType === "delivery" && meta.deliveryAddress
      ? `<div style="margin-top:4px;font-size:12px;">Deliver to: <strong>${esc(meta.deliveryAddress)}</strong></div>`
      : "") +
    RULE +
    kotItemsHtml(ticket) +
    (itemsTotalPaisa != null
      ? row(
          `<span style="font-weight:700;">Items total</span>`,
          `<span style="font-weight:700;">${esc(formatPaisa(itemsTotalPaisa))}</span>`,
        )
      : "") +
    billTotalsHtml +
    RULE +
    (itemsTotalPaisa != null || billTotalsHtml !== ""
      ? `<div ${CENTER} style="font-size:12px;color:#444;">— ${esc(copyLabel.toLowerCase())} —</div>`
      : `<div ${CENTER} style="font-size:12px;color:#444;">— ${esc(copyLabel.toLowerCase())} · no prices —</div>`);
  return docWrap(widthPx, body);
}

// --- bill / receipt -----------------------------------------------------------

function receiptTaxLabel(receipt: ReceiptData): string {
  const includedTaxPaisa = (receipt.tax_breakdown ?? []).reduce(
    (a, g) => a + (g.included_paisa ?? 0),
    0,
  );
  const base =
    includedTaxPaisa > 0 && includedTaxPaisa >= receipt.tax_total_paisa
      ? "Tax (included)"
      : includedTaxPaisa > 0
        ? "Tax (part included)"
        : "Tax";
  const pct = (v: number) => String(Math.round(v * 1000) / 1000);
  return receipt.tax_percent_override != null
    ? base === "Tax"
      ? `Tax (${pct(receipt.tax_percent_override)}%)`
      : `${base.slice(0, -1)}, ${pct(receipt.tax_percent_override)}%)`
    : base;
}

/** The pre-bill (bill = true: "BILL — NOT A PAID RECEIPT", no
 *  payments, no FBR block — FBR numbers exist only at payment) or
 *  the paid receipt (payments, change, the STORED FBR invoice
 *  number) as a standalone HTML document for QZ — the same content
 *  as PreBillSlip / ReceiptSlip at content level. */
export function receiptHtml(receipt: ReceiptData, opts: { bill: boolean }): string {
  const money = (p: number) => esc(formatPaisa(p, receipt.currency_symbol));
  const moneyPlain = (p: number) => esc(formatPaisa(p, ""));
  const parts: string[] = [];
  parts.push(
    `<div ${CENTER}><div style="font-size:16px;font-weight:700;">${esc(receipt.tenant_name)}</div>` +
      `<div>${esc(receipt.branch_name)}</div>` +
      (receipt.branch_address ? `<div style="font-size:12px;">${esc(receipt.branch_address)}</div>` : "") +
      (receipt.branch_phone ? `<div style="font-size:12px;">${esc(receipt.branch_phone)}</div>` : "") +
      (receipt.header ? `<div style="margin-top:4px;font-size:12px;white-space:pre-line;">${esc(receipt.header)}</div>` : "") +
      `</div>`,
  );
  if (opts.bill) {
    parts.push(
      `<div style="border-top:2px solid #111;border-bottom:2px solid #111;margin-top:10px;` +
        `padding:6px 0;text-align:center;font-size:14px;font-weight:800;">BILL — NOT A PAID RECEIPT</div>`,
    );
  } else if (receipt.is_return) {
    // (173, Candela C5) Return slip — the returned lines follow,
    // with negative amounts; the refund split replaces the payment
    // block below.
    parts.push(
      `<div ${CENTER} style="margin-top:8px;font-size:14px;font-weight:800;">** RETURN **</div>` +
        (receipt.return_no
          ? `<div ${CENTER} style="font-size:12px;">${esc(receipt.return_no)}${receipt.original_bill_ref ? ` · Original bill ${esc(receipt.original_bill_ref)}` : ''}</div>`
          : '') +
        (receipt.return_reason
          ? `<div ${CENTER} style="font-size:12px;">Reason: ${esc(receipt.return_reason)}</div>`
          : ''),
    );
  } else if (receipt.status_label) {
    parts.push(
      `<div ${CENTER} style="margin-top:8px;font-size:14px;font-weight:800;">${esc(receipt.status_label.toUpperCase())}</div>`,
    );
  }
  // (173, Candela C5) Reprints always render DUPLICATE (the
  // stored receipt type is untouched).
  if (!opts.bill && receipt.receipt_type === "duplicate") {
    parts.push(
      `<div ${CENTER} style="margin-top:4px;font-size:13px;font-weight:800;">** DUPLICATE **</div>`,
    );
  }
  // Owner, Oct 25, 2026 — the daily order sequence never shows
  // on a customer document (bill or paid receipt): a customer
  // reading "#1" or "#347" learns how many orders the day has
  // done. The number stays internal — KDS screen, Orders board,
  // order detail, records, APIs — and appears on NO printed slip.
  // Only a label renders here — e.g. an offline receipt's
  // "OFFLINE · QUEUED".
  if (receipt.order_label) {
    parts.push(
      row(
        `<span>Order</span>`,
        `<span style="font-size:16px;font-weight:700;">${esc(receipt.order_label)}</span>`,
        `margin-top:10px;`,
      ),
    );
  }
  parts.push(
    row(
      `<span style="font-size:12px;">${esc(orderTypeText(receipt.type))}${receipt.table_name ? ` · Table ${esc(receipt.table_name)}` : ""}</span>`,
      `<span style="font-size:12px;">${esc(new Date(receipt.created_at).toLocaleString("en-PK"))}</span>`,
    ),
  );
  if (receipt.cashier_name) {
    parts.push(
      row(`<span style="font-size:12px;">Cashier</span>`, `<span style="font-size:12px;">${esc(receipt.cashier_name)}</span>`),
    );
  }
  // (173, Candela C5) The QZ receipt never printed the salesperson
  // or the note — both ride the slip now, like the browser receipt.
  if (receipt.salesperson_name) {
    parts.push(
      row(`<span style="font-size:12px;">Sales Person</span>`, `<span style="font-size:12px;">${esc(receipt.salesperson_name)}</span>`),
    );
  }
  if (receipt.waiter_name) {
    parts.push(
      row(`<span style="font-size:12px;">Waiter</span>`, `<span style="font-size:12px;">${esc(receipt.waiter_name)}</span>`),
    );
  }
  if (receipt.show_token && receipt.token_no != null) {
    parts.push(
      row(`<span style="font-size:12px;">Token</span>`, `<span style="font-size:12px;">${receipt.token_no}</span>`),
    );
  }
  if (receipt.staff_self_name) {
    parts.push(
      `<div style="font-size:12px;">Self order — ${esc(receipt.staff_self_name)}</div>`,
    );
  }
  if (receipt.type === "delivery") {
    if (receipt.customer) {
      parts.push(
        row(
          `<span style="font-size:12px;">Customer</span>`,
          `<span style="font-size:12px;">${esc(receipt.customer.name)} · ${esc(receipt.customer.phone)}</span>`,
        ),
      );
    }
    if (receipt.delivery_address) {
      parts.push(
        `<div style="margin-top:4px;font-size:12px;">Deliver to: <strong>${esc(receipt.delivery_address)}</strong></div>`,
      );
    }
  }
  parts.push(RULE);
  for (const line of receipt.lines) {
    parts.push(
      `<div style="margin-bottom:4px;">` +
        row(
          `<span>${line.qty} × ${esc(line.name)}${line.variant ? ` (${esc(line.variant)})` : ""}</span>`,
          `<span>${moneyPlain(line.line_total_paisa)}</span>`,
        ) +
        line.addons
          .filter((a) => !a.deal_component)
          .map((a) =>
            row(
              `<span style="font-size:12px;padding-left:16px;">+ ${a.qty} × ${esc(a.name)}</span>`,
              `<span style="font-size:12px;">${moneyPlain(a.price_paisa * a.qty)}</span>`,
            ),
          )
          .join("") +
        (line.addons.some((a) => a.deal_component)
          ? `<div style="padding-left:16px;font-size:12px;color:#444;">includes: ${line.addons
              .filter((a) => a.deal_component)
              .map((a) => `${a.qty} × ${esc(a.name)}`)
              .join(", ")}</div>`
          : "") +
        (line.line_discount_paisa > 0
          ? row(
              `<span style="font-size:12px;padding-left:16px;">line discount</span>`,
              `<span style="font-size:12px;">−${moneyPlain(line.line_discount_paisa)}</span>`,
            )
          : "") +
        `</div>`,
    );
  }
  parts.push(RULE);
  parts.push(row(`<span>Subtotal</span>`, `<span>${moneyPlain(receipt.subtotal_paisa)}</span>`));
  if (receipt.discount) {
    parts.push(
      row(
        `<span>Discount${receipt.discount.name ? ` (${esc(receipt.discount.name)})` : ""}${receipt.discount.reason ? ` — ${esc(receipt.discount.reason)}` : ""}</span>`,
        `<span>−${moneyPlain(receipt.discount.amount_paisa)}</span>`,
      ),
    );
  }
  // (173, Candela C5) Receipt adjustment — a signed final tweak
  // after tax. Negative lowers the total, positive raises it.
  if (receipt.adjustment && receipt.adjustment.amount_paisa !== 0) {
    const adj = receipt.adjustment.amount_paisa;
    parts.push(
      row(
        `<span>Adjustment${receipt.adjustment.note ? ` (${esc(receipt.adjustment.note)})` : ""}</span>`,
        `<span>${adj > 0 ? "+" : "−"}${moneyPlain(Math.abs(adj))}</span>`,
      ),
    );
  }
  const pct = (v: number) => String(Math.round(v * 1000) / 1000);
  for (const c of receipt.service_charges) {
    parts.push(
      row(
        `<span>${esc(c.name)}${c.rate_percent != null ? ` (${pct(c.rate_percent)}%)` : ""}</span>`,
        `<span>${moneyPlain(c.amount_paisa)}</span>`,
      ),
    );
  }
  if (receipt.type === "delivery") {
    parts.push(
      row(
        `<span>Delivery fee</span>`,
        `<span>${(receipt.delivery_fee_paisa ?? 0) > 0 ? moneyPlain(receipt.delivery_fee_paisa ?? 0) : "FREE"}</span>`,
      ),
    );
  }
  parts.push(
    row(`<span>${esc(receiptTaxLabel(receipt))}</span>`, `<span>${moneyPlain(receipt.tax_total_paisa)}</span>`),
  );
  // (189, Candela completion T6) Mixed bill: the carried returns
  // come off the sale total; the khata-reversed part went back
  // onto the khata instead of netting, so it reads as a plus
  // row — the same figures the browser receipt shows.
  if ((receipt.returns_paisa ?? 0) > 0) {
    parts.push(
      row(`<span>Returns</span>`, `<span>−${moneyPlain(receipt.returns_paisa ?? 0)}</span>`),
    );
    if ((receipt.credit_reversed_paisa ?? 0) > 0) {
      parts.push(
        row(`<span>Credit reversed</span>`, `<span>+${moneyPlain(receipt.credit_reversed_paisa ?? 0)}</span>`),
      );
    }
  }
  parts.push(`<div style="border-top:3px double #111;margin:8px 0;"></div>`);
  parts.push(
    row(
      `<span style="font-size:16px;font-weight:700;">${receipt.is_return ? "REFUND" : "TOTAL"}</span>`,
      `<span style="font-size:16px;font-weight:700;">${money(receipt.grand_total_paisa)}</span>`,
    ),
  );
  if (!opts.bill) {
    // (173, Candela C5) A return slip shows the refund split
    // (cash handed back / credit reversed) instead of a payment
    // block — the goods went back, nothing was paid.
    if (receipt.is_return) {
      parts.push(RULE);
      if ((receipt.refund_paisa ?? 0) > 0) {
        parts.push(
          row(`<span>Cash refund</span>`, `<span>${moneyPlain(receipt.refund_paisa ?? 0)}</span>`),
        );
      }
      if ((receipt.credit_reversed_paisa ?? 0) > 0) {
        parts.push(
          row(`<span>Credit reversed</span>`, `<span>${moneyPlain(receipt.credit_reversed_paisa ?? 0)}</span>`),
        );
      }
    } else {
      parts.push(RULE);
      for (const p of receipt.payments) {
        parts.push(
          row(`<span>${esc(p.method)}</span>`, `<span>${moneyPlain(p.amount_paisa)}</span>`),
        );
      }
      if (receipt.change_paisa > 0) {
        parts.push(
          row(`<span>Change</span>`, `<span>${moneyPlain(receipt.change_paisa)}</span>`),
        );
      }
      // (189) A mixed bill whose returns outweighed the sale:
      // the excess went back to the customer in cash.
      if ((receipt.cash_refund_paisa ?? 0) > 0) {
        parts.push(
          row(`<span>Cash refund</span>`, `<span>${moneyPlain(receipt.cash_refund_paisa ?? 0)}</span>`),
        );
      }
      if (receipt.fbr?.invoice_no) {
        parts.push(
          `<div ${CENTER} style="margin-top:8px;font-size:12px;">FBR Invoice No: <strong>${esc(receipt.fbr.invoice_no)}</strong></div>`,
        );
      }
    }
  }
  parts.push(RULE);
  // (173, Candela C5) The sale note + additional comments print
  // on the slip (the browser receipt already printed the note).
  if (receipt.note) {
    parts.push(
      `<div style="font-size:12px;">Note: ${esc(receipt.note)}</div>`,
    );
  }
  if (receipt.additional_note) {
    parts.push(
      `<div style="font-size:12px;">Additional comments: ${esc(receipt.additional_note)}</div>`,
    );
  }
  parts.push(
    opts.bill
      ? `<div ${CENTER} style="font-size:12px;color:#444;">Please pay at the counter. This bill is not a paid receipt.</div>`
      : `<div ${CENTER} style="font-size:12px;color:#444;">Thank you.</div>`,
  );
  if (receipt.footer) {
    parts.push(
      `<div ${CENTER} style="margin-top:8px;font-size:12px;white-space:pre-line;">${esc(receipt.footer)}</div>`,
    );
  }
  return docWrap(receipt.paper_width_mm === 58 ? 260 : 340, parts.join(""));
}
