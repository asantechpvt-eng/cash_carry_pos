// Retail slip HTML (Dec 2, 2026 — owner order: "print slip
// restaurant ka likh araha h plzzz wo remove kro ....restaurant ka
// kahi b zikr na ho or slip b set kro mn design dikhata hu slip
// ka"). The retail counter's QZ direct print and the F4-bill
// browser fallback used to render through the shared restaurant
// receipt builder (lib/qz-print.ts `receiptHtml`), which printed
// the restaurant order type ("Takeaway"), an "Order" label and
// the restaurant slip shape on a retail bill. This module is the
// RETAIL slip: the Candela-style layout from the owner's
// reference photo (ACC Cash & Carry) — shop name, address, phone,
// "NO RETURN OR EXCHANGE WITHOUT BILL", an INVOICE # / DATE /
// CUST NAME / REFERENCE box, an ITEM NAME | RATE | QTY | TOTAL
// table, ITEMS + UNITS counts, NET AMOUNT, CASH PAID,
// BALANCE, "PLEASE VISIT AGAIN ...... THANKS". No restaurant
// wording anywhere in the output (pinned by test).
//
// Pure and dependency-light (the qz-print pattern): the input is
// the same ReceiptData payload the retail adapters already build
// (lib/retail-classic-print.ts); every figure is passed through
// untouched — this module only decides how the paper reads. The
// restaurant pack's builders are untouched.
//
// Relative imports, deliberately: unit-tested with plain
// `node --test`, which cannot resolve the "@/..." alias.
import type { ReceiptData } from "./client.ts";
import { formatPaisa } from "./money.ts";
import {
  premiumSlipFooterHtml,
  premiumSlipHeaderHtml,
} from "./retail-premium-slip.ts";
import { slipUnitSuffix } from "./retail-barcodes.ts";
import {
  fontFamilyCss,
  fontWeightCss,
  logoWidthPx,
  normalizePrinterSettings,
  type RetailPrinterSettings,
} from "./retail-printer-settings.ts";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function docWrap(
  widthPx: number,
  body: string,
  settings?: RetailPrinterSettings | null,
): string {
  const s = settings ? normalizePrinterSettings(settings) : null;
  const fontPx = s ? s.fontSizePt : 13;
  const weight = s ? fontWeightCss(s.fontWeightValue) : 400;
  const family = s ? fontFamilyCss(s.fontFamily) : "Arial, Helvetica, sans-serif";
  const lineHeight = s ? `line-height:${s.lineSpacingValue};` : "";
  const padTop = s ? Math.max(0, 8 + Math.min(0, s.topFeedLines) * 2 + Math.max(0, s.topFeedLines) * 14) + Math.round(s.topMarginMm * 4) : 8;
  const padBottom = s ? Math.min(700, Math.max(0, s.bottomFeedLines * 14)) + Math.round(s.bottomMarginMm * 4) : 0;
  const marginBottom = s && s.bottomFeedLines < 0 ? Math.max(-160, s.bottomFeedLines * 2) : 0; // minus visibly pulls slip up (visual cap, value unlimited)
  const padLeft = s ? Math.round(s.leftMarginMm * 4) : 4;
  const padRight = s ? Math.round(s.rightMarginMm * 4) : 4; // minus margin allowed: owner can widen slip
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>@page { margin: 0; } body { margin: 0; font-family: ${family}; font-size: ${fontPx}px; font-weight: ${weight};${lineHeight ? ` ${lineHeight}` : ""} color: #111; }</style></head>` +
    // Safe side margins, NO bottom padding by default (owner
    // Dec 15 16:00: bottom space khatam). Printer settings can
    // add top/bottom/side space on this PC.
    `<body><div style="width:${widthPx}px;margin:0 auto ${marginBottom}px;padding:${s ? `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px` : "8px 4px 0"};page-break-after:always;">${body}</div></body></html>`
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

const RULE = `<div style="border-top:1px dashed #111;margin:8px 0;"></div>`;

/** One style attribute, centred + the caller's extras (two style
 *  attributes on one element would drop the second). */
function centered(extra = ""): string {
  return `style="text-align:center;${extra}"`;
}

/** The reference slip's date form: 22/10/26 11:20 (dd/mm/yy
 *  HH:mm, Asia/Karachi PKT always — Dec 15 audit: the server
 *  clock is UTC, so local getters printed 05:20 for a 10:20 PKT
 *  bill on every server-built slip). An unparseable timestamp
 *  falls back to the raw value, never a guessed date. */
export function retailSlipDate(createdAt: string): string {
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return createdAt;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}

/** Quantities on the reference slip print with two decimals
 *  (1.00, 0.50); a loose item's third decimal (0.345 kg) must
 *  never round away, so a value with a real third decimal prints
 *  trimmed at three. */
export function retailSlipQty(qty: number): string {
  if (!Number.isFinite(qty)) return "0.00";
  const rounded = Math.round(qty * 1000) / 1000;
  const hundredths = rounded * 100;
  return Math.abs(hundredths - Math.round(hundredths)) < 1e-9
    ? rounded.toFixed(2)
    : String(rounded);
}

/** The retail paid receipt (bill = false) or the in-progress
 *  bill (bill = true: "BILL — NOT A PAID RECEIPT", no payment
 *  block) as a standalone HTML document for QZ / the browser
 *  fallback — the same content as the browser slip
 *  (app/retail/components/RetailReceipt.tsx) in the paper's own
 *  monospace form. */
export function retailReceiptHtml(
  receipt: ReceiptData,
  opts: {
    bill: boolean;
    printBalance?: boolean;
    settings?: RetailPrinterSettings | null;
  },
): string {
  const s = opts.settings ? normalizePrinterSettings(opts.settings) : null;
  const paper58 = s ? s.paperWidthMm === 58 : receipt.paper_width_mm === 58;
  return docWrap(
    // Premium full width (owner Dec 15 03:55 right space;
    // Dec 15 14:28 side space kam): 364px content + 4px side
    // padding spans the 80mm printable area edge to edge
    // without cutting (same 372px total, wider content).
    paper58 ? 260 : 364,
    retailReceiptBodyHtml(receipt, opts),
    s,
  );
}

/** The slip BODY only (no document wrapper) — the Customer
 *  Ledger's "Print All Slips" batch joins several bodies into
 *  one browser print document with page breaks between slips.
 *  `retailReceiptHtml` above is exactly this body wrapped. */
export function retailReceiptBodyHtml(
  receipt: ReceiptData,
  opts: {
    bill: boolean;
    printBalance?: boolean;
    settings?: RetailPrinterSettings | null;
  },
): string {
  const settings = opts.settings
    ? normalizePrinterSettings(opts.settings)
    : null;
  // (Dec 2, Candela rail) "Print Balance" unticked = the
  // customer's balance lines stay off the paper: the credit
  // slip's "Outstanding Balance" and the partial payment's
  // "BALANCE ON CREDIT" are omitted (CASH PAID, the change
  // BALANCE and "Added to Credit" still print — they are this
  // bill's own figures, not the khata standing). Absent/true =
  // today's slip, byte for byte.
  const printBalance = opts.printBalance !== false;
  // Headings bold/normal option (owner Dec 25, 2026): only a
  // NORMAL choice changes anything — every heading then prints
  // at the body font weight. Bold (the default) keeps each
  // heading's own standard bold exactly as today, so the
  // standard slip stays byte-identical.
  const headingsNormal = settings?.headingsBold === false;
  const hw = headingsNormal ? settings.fontWeightValue : 800;
  const colHw = headingsNormal ? settings.fontWeightValue : 700;
  // formatPaisa with an empty symbol keeps its separator space
  // (" 1,795"); trim it so labels read "NET AMOUNT: 1,795".
  const money = (p: number) => esc(formatPaisa(p, "").trim());
  const parts: string[] = [];

  // --- Header: shop, branch, address, phone + title band -----
  // Premium slip language (Dec 12, 2026): the title band reads
  // SALES INVOICE on a paid receipt, SALES RETURN on a return
  // (same as the on-screen slip and the A4 invoice), and
  // BILL — NOT A PAID RECEIPT on an in-progress bill; return /
  // void / duplicate keep their pinned markers below it.
  parts.push(
    premiumSlipHeaderHtml({
      shopName: receipt.tenant_name,
      shopNameSmall: receipt.tenant_name_small,
      branchName: receipt.branch_name,
      branchAddress: receipt.branch_address,
      branchPhone: receipt.branch_phone,
      title: opts.bill
        ? "BILL — NOT A PAID RECEIPT"
        : receipt.is_return
          ? "SALES RETURN"
          : "SALES INVOICE",
      logo: settings?.logo,
      logoWidthPx: settings ? logoWidthPx(settings) : undefined,
      headingWeight: headingsNormal ? settings.fontWeightValue : undefined,
      template: settings?.template,
    }),
  );
  parts.push(
    `<div ${centered("margin-top:3px;font-size:10px;font-weight:600;letter-spacing:0.04em;")}>NO RETURN OR EXCHANGE WITHOUT BILL</div>` +
      (receipt.header
        ? `<div ${centered("margin-top:4px;font-size:12px;white-space:pre-line;")}>${esc(receipt.header)}</div>`
        : ""),
  );

  if (settings?.headerLines.length) {
    const align = settings.headerAlign;
    if (settings.headerLayout === "two") {
      const rows: string[] = [];
      for (let i = 0; i < settings.headerLines.length; i += 2) {
        rows.push(`<tr><td style="width:50%;text-align:${align};vertical-align:top;padding:1px 4px;">${esc(settings.headerLines[i])}</td><td style="width:50%;text-align:${align};vertical-align:top;padding:1px 4px;">${esc(settings.headerLines[i + 1] ?? "")}</td></tr>`);
      }
      parts.push(`<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin-top:4px;font-size:12px;">${rows.join("")}</table>`);
    } else if (settings.headerLayout === "inline") {
      parts.push(`<div style="text-align:${align};margin-top:4px;font-size:12px;">${esc(settings.headerLines.join("  |  "))}</div>`);
    } else {
      parts.push(`<div style="text-align:${align};margin-top:4px;font-size:12px;white-space:pre-line;">${esc(settings.headerLines.join("\n"))}</div>`);
    }
  }

  // --- Markers -------------------------------------------------
  // The bill's title band above already says BILL — NOT A PAID
  // RECEIPT, so no second band here (a paid receipt's title is
  // SALES INVOICE and the test pins it absent there).
  if (receipt.is_return) {
    parts.push(
      `<div ${centered(`margin-top:8px;font-size:14px;font-weight:${hw};`)}>*** RETURN ***</div>` +
        (receipt.return_no
          ? `<div ${centered("font-size:12px;")}>${esc(receipt.return_no)}${receipt.original_bill_ref ? ` · Original bill ${esc(receipt.original_bill_ref)}` : ""}</div>`
          : "") +
        (receipt.return_reason
          ? `<div ${centered("font-size:12px;")}>Reason: ${esc(receipt.return_reason)}</div>`
          : ""),
    );
  } else if (receipt.is_void) {
    parts.push(
      `<div ${centered(`margin-top:8px;font-size:14px;font-weight:${hw};`)}>*** VOID ***</div>`,
    );
  }
  if (!opts.bill && receipt.receipt_type === "duplicate") {
    parts.push(
      `<div ${centered(`margin-top:4px;font-size:13px;font-weight:${hw};`)}>** DUPLICATE **</div>`,
    );
  }

  // --- Info box: invoice / date / customer / reference ---------
  // Premium language: the MOP (mode of payment) reads in the
  // box, like the A4 invoice's top-left "Mop:" line.
  const custName = receipt.customer?.name?.trim()
    ? receipt.customer.name
    : "Walking Customer";
  // (Owner Dec 15 02:29 alignment) ONE label/value grid: every
  // label in the same fixed column, colon in one vertical
  // line, values starting in one column — the same grid the
  // direct text slip prints.
  // Two-column info box across the full width (premium):
  // invoice/date, customer/counter, salesperson/reference.
  // Owner Dec 15 10:01: premium info box — equal row spacing,
  // label column fixed per half so values align in one column
  // (left labels 86px, right labels 50px), 58/42 split so
  // "Walking Customer" and the date each stay on one line.
  const infoCell = (label: string, value: string, labelWidth: number) =>
    label
      ? `<span style="display:grid;grid-template-columns:${labelWidth}px 1fr;column-gap:4px;"><span style="color:#333;white-space:nowrap;font-size:9.5px;font-weight:600;">${label}:</span><strong style="white-space:nowrap;font-size:10px;">${value}</strong></span>`
      : "";
  const infoPair = (l: [string, string], r: [string, string]) =>
    `<tr><td style="text-align:left;vertical-align:top;width:56%;padding:3px 6px 3px 0;">${infoCell(l[0], l[1], 76)}</td>` +
    `<td style="text-align:left;vertical-align:top;width:44%;padding:3px 0 3px 6px;">${infoCell(r[0], r[1], 48)}</td></tr>`;
  const infoRows: string[] = [
    infoPair(
      ["INVOICE #", esc(receipt.order_label ?? "—")],
      ["DATE", esc(retailSlipDate(receipt.created_at))],
    ),
    infoPair(
      ["CUST NAME", esc(custName)],
      receipt.order_number > 0 ? ["COUNTER", String(receipt.order_number)] : ["", ""],
    ),
  ];
  // (Owner Dec 14, 2026) No MOP line; REFERENCE only with a note.
  // SALES PERSON here only.
  if (receipt.salesperson_name || receipt.note) {
    infoRows.push(
      infoPair(
        receipt.salesperson_name
          ? ["SALES PERSON", esc(receipt.salesperson_name)]
          : ["REFERENCE", esc(receipt.note ?? "")],
        receipt.salesperson_name && receipt.note
          ? ["REFERENCE", esc(receipt.note)]
          : ["", ""],
      ),
    );
  }
  parts.push(
    `<div style="border:1.5px solid #111;margin-top:6px;padding:8px 6px;font-size:10.5px;line-height:1.5;">` +
      `<table style="width:100%;border-collapse:collapse;table-layout:fixed;">${infoRows.join("")}</table></div>`,
  );

  // --- Item table ----------------------------------------------
  // (194, owner Dec 3) The ACC/Candela columns: ITEM NAME |
  // RATE | QTY | DISC. | TOTAL — the line's discount prints IN
  // the line (the old "line discount" sub-row is gone; TOTAL is
  // already net of the DISC. figure).
  // (Owner Dec 15 02:29 alignment) Fixed column widths
  // (table-layout:fixed + colgroup): RATE / QTY / DISC. /
  // TOTAL end in the same column on header and every line,
  // TOTAL flush on the same right edge as NET / CASH PAID.
  const colHead =
    `<table style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px;">` +
    `<colgroup><col style="width:38%"/><col style="width:16%"/><col style="width:12%"/><col style="width:12%"/><col style="width:22%"/></colgroup>` +
    `<tr style="border-top:1.5px solid #111;border-bottom:1.5px solid #111;">` +
    `<td style="text-align:left;font-weight:${colHw};padding:4px 2px;">ITEM NAME</td>` +
    `<td style="text-align:right;font-weight:${colHw};padding:4px 8px 4px 2px;">RATE</td>` +
    `<td style="text-align:right;font-weight:${colHw};padding:4px 8px 4px 2px;">QTY</td>` +
    `<td style="text-align:right;font-weight:${colHw};padding:4px 8px 4px 2px;">DISC.</td>` +
    `<td style="text-align:right;font-weight:${colHw};padding:4px 0 4px 2px;">TOTAL</td>` +
    `</tr>`;
  const itemRows = receipt.lines
    .map((line) => {
      const name = `${esc(line.name)}${esc(slipUnitSuffix(line.name, line.variant))}`;
      // Item naam bold, figures normal, zyada saans (padding).
      // Items ke darmiyan KOI dotted line nahi (owner Dec 24
      // photo, slip design popup): Dec 23 wali har-item dotted
      // border slip ko bakwas banati thi — text slip bhi ab
      // bina line ke hai, dono paths ek jaisay.
      return (
        `<tr>` +
        `<td style="text-align:left;vertical-align:top;padding:5px 4px 5px 0;word-wrap:break-word;font-weight:800;">${name}</td>` +
        `<td style="text-align:right;vertical-align:top;padding:5px 8px 5px 0;">${money(line.unit_price_paisa)}</td>` +
        `<td style="text-align:right;vertical-align:top;padding:5px 8px 5px 0;">${retailSlipQty(line.qty)}</td>` +
        `<td style="text-align:right;vertical-align:top;padding:5px 8px 5px 0;">${money(line.line_discount_paisa)}</td>` +
        `<td style="text-align:right;vertical-align:top;padding:5px 0;">${money(line.line_total_paisa)}</td>` +
        `</tr>`
      );
    })
    .join("");
  parts.push(colHead + itemRows + `</table>`);

  // --- ITEMS / UNITS -------------------------------------------
  const units = receipt.lines.reduce(
    (sum, l) => sum + (receipt.is_return ? Math.abs(l.qty) : l.qty),
    0,
  );
  parts.push(
    row(
      `<span>ITEMS: ${receipt.lines.length}</span>`,
      `<span>UNITS: ${retailSlipQty(units)}</span>`,
      "margin-top:6px;font-size:13px;",
    ),
  );

  // --- Breakdown (only when a figure needs reconciling) --------
  // (194, owner Dec 3) With item-level discount the block reads
  // the ACC way: ITEM GROSS AMOUNT + ITEM LEVEL DISCOUNT, and
  // the plain Discount row carries only the bill-level
  // remainder. No scheme/Default-Discount NAME ever prints
  // (owner: "default discount ka word ni add krna") — the
  // saving lives in the DISC. column + this total.
  const itemLevelDiscount = receipt.lines.reduce(
    (sum, l) => sum + l.line_discount_paisa,
    0,
  );
  const totalDiscount = receipt.discount?.amount_paisa ?? 0;
  const hasBreakdown =
    totalDiscount > 0 ||
    receipt.tax_total_paisa > 0 ||
    (receipt.adjustment?.amount_paisa ?? 0) !== 0 ||
    (receipt.returns_paisa ?? 0) > 0;
  if (hasBreakdown) {
    parts.push(RULE);
    if (itemLevelDiscount > 0) {
      parts.push(
        row(
          `<span>ITEM GROSS AMOUNT</span>`,
          `<span>${money(receipt.subtotal_paisa)}</span>`,
        ),
      );
      parts.push(
        row(
          `<span>ITEM LEVEL DISCOUNT</span>`,
          `<span>−${money(itemLevelDiscount)}</span>`,
        ),
      );
      const billLevel = totalDiscount - itemLevelDiscount;
      if (billLevel > 0) {
        parts.push(
          row(
            `<span>Discount${receipt.discount?.reason ? ` — ${esc(receipt.discount.reason)}` : ""}</span>`,
            `<span>−${money(billLevel)}</span>`,
          ),
        );
      }
    } else {
      parts.push(
        row(`<span>Subtotal</span>`, `<span>${money(receipt.subtotal_paisa)}</span>`),
      );
      if (receipt.discount && receipt.discount.amount_paisa > 0) {
        parts.push(
          row(
            `<span>Discount${receipt.discount.reason ? ` — ${esc(receipt.discount.reason)}` : ""}</span>`,
            `<span>−${money(receipt.discount.amount_paisa)}</span>`,
          ),
        );
      }
    }
    if (receipt.adjustment && receipt.adjustment.amount_paisa !== 0) {
      const adj = receipt.adjustment.amount_paisa;
      parts.push(
        row(
          `<span>Adjustment${receipt.adjustment.note ? ` (${esc(receipt.adjustment.note)})` : ""}</span>`,
          `<span>${adj > 0 ? "+" : "−"}${money(Math.abs(adj))}</span>`,
        ),
      );
    }
    if (receipt.tax_total_paisa > 0) {
      const first = receipt.tax_breakdown?.[0];
      const rate = first ? ` ${String(Math.round(first.rate_percent * 1000) / 1000)}%` : "";
      const incl = (first?.included_paisa ?? 0) > 0 ? "incl. " : "";
      parts.push(
        row(
          `<span>${incl}GST${rate}</span>`,
          `<span>${money(receipt.tax_total_paisa)}</span>`,
        ),
      );
    }
    if ((receipt.returns_paisa ?? 0) > 0) {
      parts.push(
        row(`<span>Returns</span>`, `<span>−${money(receipt.returns_paisa ?? 0)}</span>`),
      );
      if ((receipt.credit_reversed_paisa ?? 0) > 0) {
        parts.push(
          row(
            `<span>Credit reversed</span>`,
            `<span>+${money(receipt.credit_reversed_paisa ?? 0)}</span>`,
          ),
        );
      }
    }
  }

  // --- NET AMOUNT (owner Dec 14, 2026) ----------
  parts.push(`<div style="border-top:3px double #111;margin:8px 0;"></div>`);
  // Label left, amount right — same right edge as CASH PAID /
  // BALANCE / item TOTAL (owner Dec 15 02:29 alignment).
  parts.push(
    `<table style="width:100%;border-collapse:collapse;"><tr>` +
      `<td style="text-align:left;vertical-align:top;font-size:17px;font-weight:800;">${receipt.is_return ? "REFUND" : "NET AMOUNT"}</td>` +
      // Preview = print (owner Dec 23 slip audit): the direct
      // text slip prints "Rs" before the NET figure, so the
      // HTML preview carries it too — one figure, one form.
      `<td style="text-align:right;vertical-align:top;font-size:17px;font-weight:800;">Rs ${money(receipt.grand_total_paisa)}</td>` +
      `</tr></table>`,
  );

  // --- Payment block -------------------------------------------
  if (!opts.bill) {
    if (receipt.is_return) {
      if ((receipt.refund_paisa ?? 0) > 0) {
        parts.push(
          row(`<span>Cash refund</span>`, `<span>${money(receipt.refund_paisa ?? 0)}</span>`),
        );
      }
      if ((receipt.credit_reversed_paisa ?? 0) > 0) {
        parts.push(
          row(
            `<span>Credit reversed</span>`,
            `<span>${money(receipt.credit_reversed_paisa ?? 0)}</span>`,
          ),
        );
      }
    } else if (receipt.payments.length === 0) {
      // Credit sale: nothing was paid — the total went onto the
      // customer's khata, and the slip says what the khata now
      // stands at (the same figures the browser slip prints).
      parts.push(
        row(
          `<span>Added to Credit</span>`,
          `<span>${money(receipt.grand_total_paisa)}</span>`,
        ),
      );
      if (
        printBalance &&
        receipt.credit_outstanding_paisa !== null &&
        receipt.credit_outstanding_paisa !== undefined
      ) {
        parts.push(
          row(
            `<span style="font-weight:700;">Outstanding Balance</span>`,
            `<span style="font-weight:700;">${money(receipt.credit_outstanding_paisa)}</span>`,
          ),
        );
      }
    } else {
      // (Dec 3, rail split) More than one payment row = a split
      // bill: the heading says so, then one clear line per
      // tender with its exact amount. A Credit leg reads "ON
      // CREDIT" — that part was not paid, it went on the khata.
      if (receipt.payments.length > 1) {
        parts.push(
          row(
            `<span style="font-weight:700;">SPLIT PAYMENT</span>`,
            `<span></span>`,
          ),
        );
      }
      for (const p of receipt.payments) {
        const isCash = p.type === "cash";
        const label =
          p.type === "credit"
            ? "ON CREDIT"
            : isCash
              // (owner Dec 12, 2026) Cash+/Cash- everywhere cash
              // moves — a cash tender is money in (Cash+).
              ? "CASH PAID (Cash+)"
              : `${esc(p.method)} PAID`;
        parts.push(
          row(
            `<span>${label}</span>`,
            `<span>${money(isCash ? p.tendered_paisa : p.amount_paisa)}</span>`,
          ),
        );
      }
      const tendered = receipt.payments.reduce(
        (sum, p) => sum + p.tendered_paisa,
        0,
      );
      if (receipt.change_paisa > 0) {
        parts.push(
          row(
            `<span style="font-weight:700;">BALANCE</span>`,
            `<span style="font-weight:700;">${money(receipt.change_paisa)}</span>`,
          ),
        );
      } else if (tendered < receipt.grand_total_paisa) {
        // Partial payment: the unpaid remainder is on credit —
        // the same derivation the shaped receipt prints as
        // "Balance on credit" (total − given). Omitted when
        // "Print Balance" is unticked (a balance line).
        if (printBalance) {
          parts.push(
            row(
              `<span style="font-weight:700;">BALANCE ON CREDIT</span>`,
              `<span style="font-weight:700;">${money(receipt.grand_total_paisa - tendered)}</span>`,
            ),
          );
        }
      } else {
        parts.push(
          row(
            `<span style="font-weight:700;">BALANCE</span>`,
            `<span style="font-weight:700;">${money(0)}</span>`,
          ),
        );
      }
      if ((receipt.cash_refund_paisa ?? 0) > 0) {
        parts.push(
          row(
            `<span>Cash refund (Cash-)</span>`,
            `<span>${money(receipt.cash_refund_paisa ?? 0)}</span>`,
          ),
        );
      }
      // (Dec 3, rail split) A Credit leg on the split: the khata
      // standing after this bill, same rule as a credit slip
      // (Print Balance tick applies).
      if (
        printBalance &&
        receipt.payments.some((p) => p.type === "credit") &&
        receipt.credit_outstanding_paisa !== null &&
        receipt.credit_outstanding_paisa !== undefined
      ) {
        parts.push(
          row(
            `<span style="font-weight:700;">Outstanding Balance</span>`,
            `<span style="font-weight:700;">${money(receipt.credit_outstanding_paisa)}</span>`,
          ),
        );
      }
    }
    if (receipt.fbr?.invoice_no) {
      parts.push(
        `<div ${centered("margin-top:8px;font-size:12px;")}>FBR Invoice No: <strong>${esc(receipt.fbr.invoice_no)}</strong></div>`,
      );
    }
  }

  // --- YOU HAVE SAVED (194, owner Dec 3) -----------------------
  // The ACC slip's boxed saving line: item-level + bill-level
  // discount together. (Dec 9) Buy X Get Y free-unit value rides
  // saved_paisa and counts too. Never on a return slip.
  const savedPaisa = Math.max(totalDiscount, receipt.saved_paisa ?? 0);
  if (!receipt.is_return && savedPaisa > 0) {
    parts.push(
      `<div style="border:1px solid #111;margin-top:10px;padding:5px 0;text-align:center;font-size:13px;font-weight:${hw};">YOU HAVE SAVED Rs. ${money(savedPaisa)}</div>`,
    );
  }

  // --- Footer ---------------------------------------------------
  // Premium slip language: Thank you, then the AsanTech brand
  // footer only. A bill keeps its "not a paid receipt" line.
  if (receipt.additional_note) {
    parts.push(
      `<div style="font-size:12px;">Additional comments: ${esc(receipt.additional_note)}</div>`,
    );
  }
  if (settings?.footerText) {
    parts.push(
      `<div ${centered("margin-top:6px;font-size:12px;white-space:pre-line;")}>${esc(settings.footerText)}</div>`,
    );
  }
  parts.push(
    premiumSlipFooterHtml(
      opts.bill
        ? "Please pay at the counter. This bill is not a paid receipt."
        : (receipt.footer ?? undefined),
    ),
  );
  return parts.join("");
}
