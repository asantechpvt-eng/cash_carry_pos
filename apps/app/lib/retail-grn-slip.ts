// GRN slip HTML (Dec 3, 2026 — owner order: the Supplier
// Ledger gets the same three prints as the Customer Ledger).
//
// The existing GRN print (app/retail/stock/grn-detail) is an
// A4-style page print via window.print() — there is no thermal
// GRN slip and no QZ path for GRNs. This module is the 80mm
// GRN slip the Supplier Ledger prints: shop header, GOODS
// RECEIVED NOTE, GRN no + supplier + date, item lines (name,
// qty, cost rate, amount), the cost total and — when they
// differ — the grand total with its discount/expense rows.
//
// Pure (the retail-slip-html pattern): the input is the GRN
// detail payload GET /api/retail/grns/[id] already returns
// (header + items + line_info names); figures pass through.
//
// Relative imports, deliberately: unit-tested with plain
// `node --test`, which cannot resolve the "@/..." alias.
import { formatPaisa } from "./money.ts";
import { retailSlipDate, retailSlipQty } from "./retail-slip-html.ts";

export interface GrnSlipItem {
  product_id: string;
  qty: number | string;
  cost_paisa: number;
  comment?: string | null;
}

export interface GrnSlipGrn {
  grn_no: string;
  supplier_name: string;
  created_at: string;
  posted_at?: string | null;
  invoice_no?: string | null;
  total_cost_paisa: number;
  discount_total_paisa?: number;
  loading_expense_paisa?: number;
  freight_expense_paisa?: number;
  other_expense_paisa?: number;
  purchase_tax_total_paisa?: number;
  advance_tax_paisa?: number;
  adj_amount_paisa?: number;
  grand_total_paisa?: number;
  items: GrnSlipItem[];
}

export interface GrnSlipLineInfo {
  name?: string;
  base_unit?: string;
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
 *  GRN slip included: a light dotted rule (inset, so it reads
 *  as a footer and not another section divider) over small
 *  letter-spaced text. */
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

function num(v: number | string | undefined | null): number {
  // pg numeric columns (qty) arrive as strings through the API.
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/** One GRN's slip body (no document wrapper) — the batch
 *  printer joins bodies with page breaks. */
export function retailGrnSlipBodyHtml(input: {
  shopName: string;
  /** (193) The slip's own shop-name setting prints SMALL at the
   *  top; the Business Name keeps the large size. */
  shopNameSmall?: boolean;
  grn: GrnSlipGrn;
  lineInfo?: Record<string, GrnSlipLineInfo>;
}): string {
  const money = (p: number) => esc(formatPaisa(p, "").trim());
  const { grn } = input;
  const lineInfo = input.lineInfo ?? {};
  const parts: string[] = [];

  parts.push(
    `<div ${centered()}>` +
      `<div style="font-size:${input.shopNameSmall ? 13 : 17}px;font-weight:800;">${esc(input.shopName)}</div>` +
      `<div style="margin-top:2px;font-size:13px;font-weight:800;">GOODS RECEIVED NOTE</div>` +
      `</div>`,
  );
  parts.push(RULE);
  parts.push(
    row("GRN #:", `<strong>${esc(grn.grn_no)}</strong>`) +
      row("SUPPLIER:", esc(grn.supplier_name)) +
      row("DATE:", esc(retailSlipDate(grn.posted_at ?? grn.created_at))) +
      (grn.invoice_no ? row("INVOICE #:", esc(grn.invoice_no)) : ""),
  );
  parts.push(RULE);

  parts.push(
    `<table style="width:100%;border-collapse:collapse;font-size:12px;">` +
      `<tr style="font-weight:700;">` +
      `<td style="text-align:left;">ITEM</td>` +
      `<td style="text-align:right;">QTY</td>` +
      `<td style="text-align:right;">RATE</td>` +
      `<td style="text-align:right;">AMOUNT</td></tr>` +
      grn.items
        .map((it) => {
          const info = lineInfo[it.product_id];
          const name = info?.name ?? it.product_id;
          const unit = info?.base_unit ? ` (${info.base_unit})` : "";
          const amount = Math.round(num(it.qty) * num(it.cost_paisa));
          return (
            `<tr>` +
            `<td style="text-align:left;">${esc(name + unit)}</td>` +
            `<td style="text-align:right;">${esc(retailSlipQty(num(it.qty)))}</td>` +
            `<td style="text-align:right;">${money(num(it.cost_paisa))}</td>` +
            `<td style="text-align:right;">${money(amount)}</td></tr>`
          );
        })
        .join("") +
      `</table>`,
  );

  parts.push(RULE);
  parts.push(
    row("TOTAL COST:", `<strong>${money(num(grn.total_cost_paisa))}</strong>`),
  );
  const extras: [string, number][] = [
    ["Discount:", -num(grn.discount_total_paisa)],
    ["Loading:", num(grn.loading_expense_paisa)],
    ["Freight:", num(grn.freight_expense_paisa)],
    ["Other Expense:", num(grn.other_expense_paisa)],
    ["Purchase Tax:", num(grn.purchase_tax_total_paisa)],
    ["Advance Tax:", num(grn.advance_tax_paisa)],
    ["Adjustment:", num(grn.adj_amount_paisa)],
  ];
  for (const [label, value] of extras) {
    if (value !== 0) parts.push(row(label, money(value)));
  }
  const grand = num(grn.grand_total_paisa);
  if (grand !== 0 && grand !== num(grn.total_cost_paisa)) {
    parts.push(
      row(
        "GRAND TOTAL:",
        `<strong style="font-size:15px;">${money(grand)}</strong>`,
      ),
    );
  }
  parts.push(RULE);
  parts.push(
    `<div ${centered("font-size:12px;")}>PLEASE VISIT AGAIN ...... THANKS</div>`,
  );
  parts.push(POWERED_BY);
  return parts.join("");
}

/** One GRN's slip as a standalone document (QZ / browser). */
export function retailGrnSlipHtml(input: {
  shopName: string;
  shopNameSmall?: boolean;
  grn: GrnSlipGrn;
  lineInfo?: Record<string, GrnSlipLineInfo>;
  paperWidthMm?: number;
}): string {
  return docWrap(
    input.paperWidthMm === 58 ? 260 : 340,
    retailGrnSlipBodyHtml(input),
  );
}

/** Print All Slips (supplier), browser fallback: every GRN
 *  slip body in ONE print document, page break after each but
 *  the last. The QZ path sends the slips one by one instead. */
export function retailGrnSlipsBatchHtml(
  slips: { shopName: string; shopNameSmall?: boolean; grn: GrnSlipGrn; lineInfo?: Record<string, GrnSlipLineInfo> }[],
  paperWidthMm?: number,
): string {
  const bodies = slips.map((s, i) =>
    i === slips.length - 1
      ? retailGrnSlipBodyHtml(s)
      : `<div style="page-break-after:always;">${retailGrnSlipBodyHtml(s)}</div>`,
  );
  return docWrap(paperWidthMm === 58 ? 260 : 340, bodies.join(""));
}
