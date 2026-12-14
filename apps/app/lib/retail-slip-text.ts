// Retail slip as PLAIN TEXT (owner Dec 14, 2026 — direct printer
// integration). AsanPrint prints text through the Windows spooler
// in RAW mode, so the silent bill needs the same slip the HTML
// builder (lib/retail-slip-html.ts) renders, as fixed-width text:
// shop, title, invoice box, ITEM NAME | RATE | QTY | DISC. |
// TOTAL, ITEMS/UNITS, breakdown, NET AMOUNT, payment block,
// YOU HAVE SAVED, footer. Every figure is passed through
// untouched from the shaped ReceiptData — this module only
// decides how the paper reads, never computes money. No
// restaurant wording anywhere (pinned by test, same rule as the
// HTML slip).
//
// Relative imports, deliberately: unit-tested with plain
// `node --test` (the retail-slip-html pattern).
import type { ReceiptData } from "./client.ts";
import { formatPaisa } from "./money.ts";
import { retailSlipDate, retailSlipQty } from "./retail-slip-html.ts";
import { slipUnitSuffix } from "./retail-barcodes.ts";

function money(paisa: number): string {
  return formatPaisa(paisa, "").trim();
}

function center(text: string, width: number): string {
  const t = text.trim();
  if (t.length >= width) return t.slice(0, width);
  const left = Math.floor((width - t.length) / 2);
  return " ".repeat(left) + t;
}

function wrap(text: string, width: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
    while (line.length > width) {
      lines.push(line.slice(0, width));
      line = line.slice(width);
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Label left, value right, one line (value never truncated). */
function row(label: string, value: string, width: number): string {
  if (label.length + 1 + value.length <= width) {
    return label + " ".repeat(width - label.length - value.length) + value;
  }
  return `${label}\n${" ".repeat(Math.max(0, width - value.length))}${value}`;
}

/** Info-box row (owner Dec 15 02:29: "alignment thk ni lg
 *  rahi"): every label padded to the SAME column, colon in
 *  one vertical line, values starting in one column —
 *  INVOICE # / DATE / CUST NAME / COUNTER / REFERENCE /
 *  SALES PERSON all read down a single grid. A long value
 *  wraps under the value column, never under the label. */
function infoRow(label: string, value: string, width: number): string[] {
  const labelCol = 13; // "SALES PERSON" is the longest label
  const prefix = `${label.padEnd(labelCol)}: `;
  const valueWidth = Math.max(8, width - prefix.length);
  const wrapped = wrap(value, valueWidth);
  if (wrapped.length === 0) return [prefix.trimEnd()];
  return wrapped.map((line, i) =>
    i === 0 ? prefix + line : " ".repeat(prefix.length) + line,
  );
}

export function retailReceiptText(
  receipt: ReceiptData,
  opts: { bill: boolean; printBalance?: boolean; logo?: boolean },
): string {
  // (Owner Dec 15, 2026 photo, POS-80 real print) 48 chars is
  // wider than the printable area: first chars cut on the left,
  // last digit cut on the right (CASH PAID 220 printed "20").
  // 44-char content + a 1-space left inset (added at return)
  // keeps every amount fully inside with a safe margin both
  // sides; 58mm paper gets the same treatment (30 + inset).
  const width = receipt.paper_width_mm === 58 ? 30 : 44;
  const rule = "-".repeat(width);
  const printBalance = opts.printBalance !== false;
  const out: string[] = [];

  // Header: shop, branch, address, phone, title. With the
  // logo raster printed above the text (owner Dec 15), the
  // shop name line is skipped — the logo carries the name.
  if (!opts.logo) {
    for (const line of wrap(receipt.tenant_name, width)) out.push(center(line, width));
  }
  if (receipt.branch_name) out.push(center(receipt.branch_name, width));
  if (receipt.branch_address) {
    for (const line of wrap(receipt.branch_address, width)) out.push(center(line, width));
  }
  if (receipt.branch_phone) out.push(center(`Phone: ${receipt.branch_phone}`, width));
  out.push(
    center(
      opts.bill
        ? "BILL - NOT A PAID RECEIPT"
        : receipt.is_return
          ? "SALES RETURN"
          : "SALES INVOICE",
      width,
    ),
  );
  out.push(center("NO RETURN OR EXCHANGE WITHOUT BILL", width));
  if (receipt.header) {
    for (const line of receipt.header.split("\n")) {
      for (const w of wrap(line, width)) out.push(center(w, width));
    }
  }
  if (receipt.is_return) {
    out.push(center("*** RETURN ***", width));
    if (receipt.return_no) {
      out.push(
        center(
          receipt.original_bill_ref
            ? `${receipt.return_no} - Original bill ${receipt.original_bill_ref}`
            : receipt.return_no,
          width,
        ),
      );
    }
    if (receipt.return_reason) out.push(`Reason: ${receipt.return_reason}`);
  } else if (receipt.is_void) {
    out.push(center("*** VOID ***", width));
  }
  if (!opts.bill && receipt.receipt_type === "duplicate") {
    out.push(center("** DUPLICATE **", width));
  }
  if (receipt.offline_queued) {
    out.push(center("OFFLINE - SAVED ON THIS DEVICE", width));
    out.push(center("WILL SYNC WHEN CONNECTION RETURNS", width));
  }

  // Info box.
  const custName = receipt.customer?.name?.trim()
    ? receipt.customer.name
    : "Walking Customer";
  out.push(rule);
  out.push(...infoRow("INVOICE #", receipt.order_label ?? "-", width));
  out.push(...infoRow("DATE", retailSlipDate(receipt.created_at), width));
  out.push(...infoRow("CUST NAME", custName, width));
  if (receipt.order_number > 0) {
    out.push(...infoRow("COUNTER", String(receipt.order_number), width));
  }
  // (Owner Dec 14, 2026) No MOP line (CASH PAID below says it);
  // REFERENCE only when a note exists.
  if (receipt.note) out.push(...infoRow("REFERENCE", receipt.note, width));
  if (receipt.salesperson_name) {
    out.push(...infoRow("SALES PERSON", receipt.salesperson_name, width));
  }
  out.push(rule);

  // Item table (owner Dec 15 02:29 alignment): ONE fixed grid
  // for header and figures — RATE / QTY / DISC. / TOTAL each
  // end in the same column on every line, TOTAL on the same
  // right edge as NET / CASH PAID / BALANCE below. 44 chars:
  // RATE ends 20, QTY 27, DISC. 34, TOTAL 44. 58mm (30):
  // RATE ends 13, QTY 18, DISC. 23, TOTAL 30.
  const totalCol = Math.round((width * 10) / 44);
  const discCol = Math.round((width * 7) / 44);
  const qtyCol = Math.round((width * 7) / 44);
  const rateEnd = width - totalCol - discCol - qtyCol;
  out.push(
    "ITEM NAME" +
      "RATE".padStart(rateEnd - "ITEM NAME".length) +
      "QTY".padStart(qtyCol) +
      "DISC.".padStart(discCol) +
      "TOTAL".padStart(totalCol),
  );
  out.push(rule);
  for (const line of receipt.lines) {
    const name = `${line.name}${slipUnitSuffix(line.name, line.variant)}`;
    for (const w of wrap(name, width)) out.push(w);
    const figures =
      `${money(line.unit_price_paisa).padStart(rateEnd)}` +
      `${retailSlipQty(line.qty).padStart(qtyCol)}` +
      `${money(line.line_discount_paisa).padStart(discCol)}` +
      `${money(line.line_total_paisa).padStart(totalCol)}`;
    out.push(figures);
  }
  out.push(rule);
  const units = receipt.lines.reduce(
    (sum, l) => sum + (receipt.is_return ? Math.abs(l.qty) : l.qty),
    0,
  );
  out.push(
    row(`ITEMS: ${receipt.lines.length}`, `UNITS: ${retailSlipQty(units)}`, width),
  );

  // Breakdown (same figures/labels as the HTML slip).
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
    out.push(rule);
    if (itemLevelDiscount > 0) {
      out.push(row("ITEM GROSS AMOUNT", money(receipt.subtotal_paisa), width));
      out.push(row("ITEM LEVEL DISCOUNT", `-${money(itemLevelDiscount)}`, width));
      const billLevel = totalDiscount - itemLevelDiscount;
      if (billLevel > 0) {
        out.push(
          row(
            `Discount${receipt.discount?.reason ? ` - ${receipt.discount.reason}` : ""}`,
            `-${money(billLevel)}`,
            width,
          ),
        );
      }
    } else {
      out.push(row("Subtotal", money(receipt.subtotal_paisa), width));
      if (receipt.discount && receipt.discount.amount_paisa > 0) {
        out.push(
          row(
            `Discount${receipt.discount.reason ? ` - ${receipt.discount.reason}` : ""}`,
            `-${money(receipt.discount.amount_paisa)}`,
            width,
          ),
        );
      }
    }
    if (receipt.adjustment && receipt.adjustment.amount_paisa !== 0) {
      const adj = receipt.adjustment.amount_paisa;
      out.push(
        row(
          `Adjustment${receipt.adjustment.note ? ` (${receipt.adjustment.note})` : ""}`,
          `${adj > 0 ? "+" : "-"}${money(Math.abs(adj))}`,
          width,
        ),
      );
    }
    if (receipt.tax_total_paisa > 0) {
      const first = receipt.tax_breakdown?.[0];
      const rate = first ? ` ${String(Math.round(first.rate_percent * 1000) / 1000)}%` : "";
      const incl = (first?.included_paisa ?? 0) > 0 ? "incl. " : "";
      out.push(row(`${incl}GST${rate}`, money(receipt.tax_total_paisa), width));
    }
    if ((receipt.returns_paisa ?? 0) > 0) {
      out.push(row("Returns", `-${money(receipt.returns_paisa ?? 0)}`, width));
      if ((receipt.credit_reversed_paisa ?? 0) > 0) {
        out.push(
          row("Credit reversed", `+${money(receipt.credit_reversed_paisa ?? 0)}`, width),
        );
      }
    }
  }

  out.push("=".repeat(width));
  // (Owner Dec 14, 2026) Sales person above only.
  // Owner Dec 15 01:29: font bold/clear, missing aati hai.
  // GS ! double-height for the NET AMOUNT line only (height
  // magnification does not change char width, so the 44-char
  // line still fits with margins); reset right after.
  out.push(
    "\x1d!\x01" +
      row(
        receipt.is_return ? "REFUND" : "NET AMOUNT",
        `Rs ${money(receipt.grand_total_paisa)}`,
        width,
      ) +
      "\x1d!\x00",
  );

  // Payment block.
  if (!opts.bill) {
    if (receipt.is_return) {
      if ((receipt.refund_paisa ?? 0) > 0) {
        out.push(row("Cash refund", money(receipt.refund_paisa ?? 0), width));
      }
      if ((receipt.credit_reversed_paisa ?? 0) > 0) {
        out.push(row("Credit reversed", money(receipt.credit_reversed_paisa ?? 0), width));
      }
    } else if (receipt.payments.length === 0) {
      out.push(row("Added to Credit", money(receipt.grand_total_paisa), width));
      if (
        printBalance &&
        receipt.credit_outstanding_paisa !== null &&
        receipt.credit_outstanding_paisa !== undefined
      ) {
        out.push(row("Outstanding Balance", money(receipt.credit_outstanding_paisa), width));
      }
    } else {
      if (receipt.payments.length > 1) out.push("SPLIT PAYMENT");
      for (const p of receipt.payments) {
        const isCash = p.type === "cash";
        const label =
          p.type === "credit"
            ? "ON CREDIT"
            : isCash
              ? "CASH PAID (Cash+)"
              : `${p.method} PAID`;
        out.push(row(label, money(isCash ? p.tendered_paisa : p.amount_paisa), width));
      }
      const tendered = receipt.payments.reduce((sum, p) => sum + p.tendered_paisa, 0);
      if (receipt.change_paisa > 0) {
        out.push(row("BALANCE", money(receipt.change_paisa), width));
      } else if (tendered < receipt.grand_total_paisa) {
        if (printBalance) {
          out.push(row("BALANCE ON CREDIT", money(receipt.grand_total_paisa - tendered), width));
        }
      } else {
        out.push(row("BALANCE", money(0), width));
      }
      if ((receipt.cash_refund_paisa ?? 0) > 0) {
        out.push(row("Cash refund (Cash-)", money(receipt.cash_refund_paisa ?? 0), width));
      }
      if (
        printBalance &&
        receipt.payments.some((p) => p.type === "credit") &&
        receipt.credit_outstanding_paisa !== null &&
        receipt.credit_outstanding_paisa !== undefined
      ) {
        out.push(row("Outstanding Balance", money(receipt.credit_outstanding_paisa), width));
      }
    }
    if (receipt.fbr?.invoice_no) {
      out.push(center(`FBR Invoice No: ${receipt.fbr.invoice_no}`, width));
    }
  }

  const savedPaisa = Math.max(totalDiscount, receipt.saved_paisa ?? 0);
  if (!receipt.is_return && savedPaisa > 0) {
    out.push(rule);
    out.push(center(`YOU HAVE SAVED Rs. ${money(savedPaisa)}`, width));
    out.push(rule);
  }

  if (receipt.additional_note) {
    for (const w of wrap(`Additional comments: ${receipt.additional_note}`, width)) out.push(w);
  }
  out.push(
    center(
      opts.bill
        ? "Please pay at the counter."
        : (receipt.footer ?? "PLEASE VISIT AGAIN ...... THANKS"),
      width,
    ),
  );
  if (opts.bill) out.push(center("This bill is not a paid receipt.", width));
  out.push(center("Powered by asanaipos.com", width));
  // Left inset: one leading space on every line so nothing
  // prints on the paper edge (owner Dec 15 photo: left chars
  // cut). Longest possible line = 1 + 44 = 45 chars.
  const inset = out.map((line) => ` ${line}`);
  // Bold + Font A for the whole slip (owner Dec 15 01:29:
  // "font size bold karo clear nahi aata missing aati hai").
  // ESC M 0 = Font A (12-dot chars: 45 chars x 12 = 540 dots,
  // inside the 576-dot printable area with margin both
  // sides — bold does not widen Font A chars, nothing cuts).
  // ESC E 1 = bold on. Agent prints text raw after ESC @, so
  // these commands take effect from the first line.
  const boldPrefix = "\x1bM\x00\x1bE\x01";
  // Feed before cut (owner Dec 15 photo: margins fixed but the
  // bottom blank space was too much — 18 lines + the printer
  // agent's own feed). 6 blank lines clear the cutter/tear bar
  // so the footer is never cut or stuck to the next slip,
  // without wasting paper.
  return boldPrefix + inset.join("\n") + "\n".repeat(6);
}
