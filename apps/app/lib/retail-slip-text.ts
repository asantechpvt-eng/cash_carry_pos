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
import { demoPoweredBy } from "./demo-mode.ts";
// `node --test` (the retail-slip-html pattern).
import type { ReceiptData } from "./client.ts";
import { formatPaisa } from "./money.ts";
import { retailSlipDate, retailSlipQty } from "./retail-slip-html.ts";
import { slipUnitSuffix } from "./retail-barcodes.ts";
import {
  charsPerLine,
  effectiveLineSpacingDots,
  marginDots,
  marginFeedDots,
  normalizePrinterSettings,
  type RetailPrinterSettings,
} from "./retail-printer-settings.ts";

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
  opts: {
    bill: boolean;
    printBalance?: boolean;
    logo?: boolean;
    /** This PC's printer settings (Settings -> Printers).
     *  Absent = today's slip exactly (80/58mm from the receipt,
     *  Font A, 12-dot margins, normal spacing). */
    settings?: RetailPrinterSettings | null;
  },
): string {
  const settings = opts.settings
    ? normalizePrinterSettings(opts.settings)
    : null;
  const template = settings?.template ?? "classic";
  // NO ESC E anywhere in a slip (owner Dec 24 photo, supplier
  // receipt SPR-21D18504): ESC E emphasized is a double-strike
  // pass per line on POS-80 clones — every line printed twice
  // with a small offset, the whole slip ghosted/doubled. The
  // slip design (fields, layout, width, feed) is frozen; only
  // the double-strike bold is gone. Prominence comes from
  // Font A, the rules and the GS ! double-width NET line.
  // The HTML/QZ preview path keeps its CSS bold untouched.
  const large = settings?.fontSize === "large";
  // Overlap fix (owner Dec 24 test-print photo): fontSize
  // "large" pehle POORI slip ko GS ! double-height kar deta
  // tha, lekin line spacing waisi hi chhoti rehti thi — 48-dot
  // unche akshar ~28-dot pitch par har line agli par charhi
  // hui print hoti thi. Ab double-height SIRF NET AMOUNT line
  // par hai (sizeDoubleWidth neeche); baaki slip normal-height
  // Font A par rehti hai, aur jab large ho to ESC 3 spacing
  // bhi glyph height se match lazmi hai (neeche spacing).
  const sizeReset = "\x00";
  const sizeDoubleWidth = large ? "\x11" : "\x10";
  // Owner Dec 22 printed photo vs puranay software ki slip:
  // Font B (9-dot) patli-lambi stretched aati thi, right edge
  // faint/cut. Purani slip normal sans bold hai — sab se qareeb
  // ESC/POS Font A (12-dot) hai. 46 chars x 12 = 552 dots,
  // GS L margin 12 each side (12+552+12=576): full width,
  // right amount kabhi cut nahi. 58mm: 30 x 12 = 360 + 12+12.
  const width = settings
    ? charsPerLine(settings)
    : receipt.paper_width_mm === 58
      ? 30
      : 46;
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
  // Title plain, normal width, one spaced rule below (smooth
  // feed round 3, owner Dec 23: abhi bhi atak atak). The old
  // title was GS ! double-width between two solid full-width
  // rules — magnification plus two dense ink bands before the
  // bill even started. Bold normal-width reads just as clear.
  const title = opts.bill
    ? "BILL - NOT A PAID RECEIPT"
    : receipt.is_return
      ? "SALES RETURN"
      : "SALES INVOICE";
  out.push(center(title, width));
  const ruleChar = template === "premium" || template === "bold" ? "#" : template === "compact" || template === "minimal" || template === "narrow" ? "-" : template === "ledger" ? "." : template === "modern" ? "_" : "=";
  out.push((ruleChar + " ").repeat(Math.ceil(width / 2)).slice(0, width));
  // NO RETURN line: centred, plain (Dec 24: no ESC E anywhere,
  // see the title note above — double-strike ghosting).
  out.push(center("NO RETURN OR EXCHANGE WITHOUT BILL", width));
  if (receipt.header) {
    for (const line of receipt.header.split("\n")) {
      for (const w of wrap(line, width)) out.push(center(w, width));
    }
  }
  if (settings?.headerLines.length) {
    const alignLine = (t: string, w: number) => settings.headerAlign === "left" ? t.padEnd(w).slice(0, w) : settings.headerAlign === "right" ? t.padStart(w).slice(-w) : center(t, w);
    if (settings.headerLayout === "two") {
      const half = Math.floor((width - 2) / 2);
      for (let i = 0; i < settings.headerLines.length; i += 2) {
        out.push(alignLine(settings.headerLines[i].slice(0, half), half) + "  " + alignLine((settings.headerLines[i + 1] ?? "").slice(0, half), half));
      }
    } else if (settings.headerLayout === "inline") {
      for (const w of wrap(settings.headerLines.join("  |  "), width)) out.push(alignLine(w, width));
    } else {
      for (const line of settings.headerLines) for (const w of wrap(line, width)) out.push(alignLine(w, width));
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

  // Info box.
  const custName = receipt.customer?.name?.trim()
    ? receipt.customer.name
    : "Walking Customer";
  // Two-column info box (premium): invoice/date, customer/
  // counter, salesperson/reference side by side across the
  // full width. A value too long for its half falls back to
  // the full-width infoRow so nothing truncates.
  const half = Math.floor(width / 2);
  const infoPair = (
    lLabel: string,
    lValue: string,
    rLabel: string,
    rValue: string,
  ): string[] => {
    // Owner Dec 15 10:01 info box premium alignment: labels
    // padded to one column per half so every value starts in
    // the same column (INVOICE #/CUST NAME/SALES PERSON values
    // align; DATE/COUNTER/REFERENCE values align).
    const left = `${`${lLabel}:`.padEnd(12)}${lValue}`;
    const right = rLabel ? `${`${rLabel}:`.padEnd(9)}${rValue}` : "";
    if (left.length + 1 + right.length <= width - 2) {
      return [left.padEnd(width - 2 - right.length) + right];
    }
    return [
      ...infoRow(lLabel, lValue, width),
      ...(rLabel ? infoRow(rLabel, rValue, width) : []),
    ];
  };
  const infoLines: string[] = [];
  infoLines.push(...infoPair("INVOICE #", receipt.order_label ?? "-", "DATE", retailSlipDate(receipt.created_at)));
  infoLines.push(...infoPair("CUST NAME", custName, receipt.order_number > 0 ? "COUNTER" : "", receipt.order_number > 0 ? String(receipt.order_number) : ""));
  // (Owner Dec 14, 2026) No MOP line (CASH PAID below says it);
  // REFERENCE only when a note exists.
  if (receipt.salesperson_name || receipt.note) {
    infoLines.push(...infoPair(
      receipt.salesperson_name ? "SALES PERSON" : "REFERENCE",
      receipt.salesperson_name ?? receipt.note ?? "",
      receipt.salesperson_name && receipt.note ? "REFERENCE" : "",
      receipt.salesperson_name && receipt.note ? receipt.note : "",
    ));
  }
  // Boxed invoice section (purani slip jaisa feel).
  if (template === "compact" || template === "minimal" || template === "modern") {
    out.push("-".repeat(width));
    for (const line of infoLines) out.push(line.slice(0, width));
  } else {
    out.push("+" + "-".repeat(width - 2) + "+");
    for (const line of infoLines) out.push("|" + line.padEnd(width - 2).slice(0, width - 2) + "|");
    out.push("+" + "-".repeat(width - 2) + "+");
  }

  // Item table alignment exact har template par (owner Dec 23:
  // Rate QTY Disc proper adjust nahi). Grid asal figures se
  // banta hai: har column apne sab se bade figure/header se
  // 1 space zyada, TOTAL bilkul right edge par (NET/CASH PAID
  // wali edge), baaki jagah ITEM NAME ko. Box template ka inner
  // width-2 hai, bina box wala poora width — pehle bina-box
  // templates ke columns 2 char peeche rehte thay aur bade
  // figure (Disc 12,500) fixed column se overflow kar ke
  // TOTAL ko dhakel dete thay.
  const box = !["compact", "minimal", "modern"].includes(template);
  const innerWidth = box ? width - 2 : width;
  const colWidth = (header: string, values: string[], min: number) =>
    Math.max(min, header.length + 1, ...values.map((v) => v.length + 1));
  let rateCol = colWidth("RATE", receipt.lines.map((l) => money(l.unit_price_paisa)), width >= 40 ? 6 : 6);
  let qtyCol = colWidth("QTY", receipt.lines.map((l) => retailSlipQty(l.qty)), width >= 40 ? 5 : 5);
  let discCol = colWidth("DISC.", receipt.lines.map((l) => money(l.line_discount_paisa)), width >= 40 ? 6 : 6);
  let totalCol = Math.max(
    width >= 40 ? 7 : 6,
    "TOTAL".length,
    ...receipt.lines.map((l) => money(l.line_total_paisa).length),
  );
  // Naam ko kam az kam 10 char chahiye; jagah kam ho to column
  // minimums figure+1 tak sikud jate hain, figure kabhi nahi katta.
  if (innerWidth - rateCol - qtyCol - discCol - totalCol < 10) {
    rateCol = colWidth("RATE", receipt.lines.map((l) => money(l.unit_price_paisa)), 5);
    qtyCol = colWidth("QTY", receipt.lines.map((l) => retailSlipQty(l.qty)), 4);
    discCol = colWidth("DISC.", receipt.lines.map((l) => money(l.line_discount_paisa)), 6);
    totalCol = Math.max(5, ...receipt.lines.map((l) => money(l.line_total_paisa).length));
  }
  const nameCol = Math.max(8, innerWidth - rateCol - qtyCol - discCol - totalCol);
  const frame = (inner: string) =>
    box ? "|" + inner.padEnd(width - 2).slice(0, width - 2) + "|" : inner.slice(0, width);
  // No second border here: the info box bottom border above is
  // the item table top (smooth feed round 3 — two identical
  // dense "+---+" lines back to back were pure ink load).
  // Bina-box templates keep their single rule.
  if (!box) out.push("-".repeat(width));
  out.push(
    frame(
      "ITEM NAME".padEnd(nameCol) +
        "RATE".padStart(rateCol) +
        "QTY".padStart(qtyCol) +
        "DISC.".padStart(discCol) +
        "TOTAL".padStart(totalCol),
    ),
  );
  out.push(box ? "+" + "-".repeat(width - 2) + "+" : "-".repeat(width));
  receipt.lines.forEach((line) => {
    const name = `${line.name}${slipUnitSuffix(line.name, line.variant)}`;
    const nameLines = wrap(name, nameCol);
    const figures =
      `${money(line.unit_price_paisa).padStart(rateCol)}` +
      `${retailSlipQty(line.qty).padStart(qtyCol)}` +
      `${money(line.line_discount_paisa).padStart(discCol)}` +
      `${money(line.line_total_paisa).padStart(totalCol)}`;
    // Item naam plain Font A mein hai (Dec 24: ESC E bold
    // khatam — double-strike har naam ko double print karta
    // tha, owner photo). Items ke darmiyan KOI line nahi
    // (owner Dec 24 photo, slip design popup): Dec 23 wali
    // dotted separator line slip ko bakwas banati thi aur
    // har item par ek dense ink band feed ko atak karti thi —
    // items sirf apni row ki jagah se alag parhte hain.
    const boldName = (t: string) => t.padEnd(nameCol);
    // frame() pads/slices by string length, ESC codes gin kar
    // figures kaat deta — item line apna frame khud banati hai.
    const itemFrame = (inner: string, visible: number) =>
      box
        ? "|" + inner + " ".repeat(Math.max(0, innerWidth - visible)) + "|"
        : inner + " ".repeat(Math.max(0, innerWidth - visible));
    out.push(itemFrame(boldName(nameLines[0] ?? "") + figures, nameCol + figures.length));
    for (const extra of nameLines.slice(1)) {
      out.push(itemFrame(boldName(extra), nameCol));
    }
    // No separator line between items (owner Dec 24, above):
    // one less ink band per item, the feed stays smooth.
  });
  out.push(box ? "+" + "-".repeat(width - 2) + "+" : "-".repeat(width));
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
    // No rule above the breakdown (smooth feed round 3): the
    // ITEMS/UNITS line and the spaced NET rule below already
    // separate it; one less dense ink band.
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

  // Spaced NET rule (smooth feed round 3): half the ink of a
  // solid full-width band, same separation.
  out.push(("= ").repeat(Math.ceil(width / 2)).slice(0, width));
  // (Owner Dec 14, 2026) Sales person above only.
  // GS ! double-width for the NET AMOUNT line only — the one
  // prominence device that is NOT a double strike (Dec 24:
  // ESC E removed everywhere, payment/footer lines plain).
  out.push(
    "\x1d!" + sizeDoubleWidth +
      row(
        receipt.is_return ? "REFUND" : "NET AMOUNT",
        `Rs ${money(receipt.grand_total_paisa)}`,
        Math.floor(width / 2),
      ) +
      "\x1d!" + sizeReset,
  );

  // Payment block (plain — Dec 24, no ESC E anywhere).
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
    out.push("+" + "-".repeat(width - 2) + "+");
    out.push("|" + center(`YOU HAVE SAVED Rs. ${money(savedPaisa)}`, width - 2).padEnd(width - 2) + "|");
    out.push("+" + "-".repeat(width - 2) + "+");
  }

  if (receipt.additional_note) {
    for (const w of wrap(`Additional comments: ${receipt.additional_note}`, width)) out.push(w);
  }
  // Bold is already on from the NET block (round 3).
  out.push(
    center(
      opts.bill
        ? "Please pay at the counter."
        : (receipt.footer ?? "PLEASE VISIT AGAIN ...... THANKS"),
      width,
    ),
  );
  if (opts.bill) out.push(center("This bill is not a paid receipt.", width));
  if (settings?.footerText) {
    for (const line of settings.footerText.split("\n")) {
      for (const w of wrap(line, width)) out.push(center(w, width));
    }
  }
  if (template === "premium" || template === "boxed" || template === "ledger") {
    out.push("+" + "-".repeat(width - 2) + "+");
    out.push("|" + center(demoPoweredBy("Powered by asanaipos.com"), width - 2).padEnd(width - 2) + "|");
    out.push("+" + "-".repeat(width - 2) + "+");
  } else {
    out.push(center(demoPoweredBy("Powered by asanaipos.com"), width));
  }
  // Premium full-width prefix: GS L sets the left margin in
  // dots (4 on 80mm, 7 on 58mm) so the grid spans the
  // printable area — side space minimal, both edges safe
  // from cut. NO ESC E in the prefix at any font weight
  // (Dec 24 double-strike rule, see the title note).
  const leftDots = settings ? Math.max(0, marginDots(settings.leftMarginMm)) : 12;
  // Spacing hamesha glyph height se match (Dec 24 doosri
  // audit): effectiveLineSpacingDots Font A par kam az kam
  // 26, Font B par 20, aur large par NET AMOUNT double-height
  // (48) ki wajah se kam az kam 54 dots deta hai — koi bhi
  // template ya haath ki spacing overlap nahi kar sakti.
  // Settings na hon to 28 (printer default ke qareeb, aaj
  // ki slip).
  const spacing = settings ? effectiveLineSpacingDots(settings) : 30;
  // Minimal commands (smooth feed round 3): the job already
  // starts with ESC @ (printer service), so Font A / normal
  // size are the printer defaults — only what differs is
  // sent. ESC a 0 always: the logo raster centres itself,
  // and slip text must never inherit centre mode.
  // ESC 3 line spacing HAR slip par hamesha bhejo (owner
  // Dec 25, 2026 — one fixed design): fixed profile par ye
  // hamesha 30 dots hai (Font A glyph 24 + saans), jo puranay
  // software ki saaf slip wali pitch hai. Pehle spacing 28 par
  // ESC 3 bheja hi nahi jata tha — pitch printer ki bachi hui
  // state par reh jati thi, aur wahi state agli slip ko
  // overlap/ghost kar sakti thi. Ab har job apni pitch khud
  // set karta hai, kisi purani state par bharosa nahi.
  // ESC M sirf small par (fixed design par kabhi nahi).
  // Poori slip par GS ! kabhi nahi — double-width sirf NET
  // AMOUNT line par hai.
  const boldPrefix =
    `\x1ba\x00\x1dL${String.fromCharCode(leftDots)}\x00` +
    (settings?.fontSize === "small" ? "\x1bM\x01" : "") +
    `\x1b3${String.fromCharCode(spacing)}`;
  const topFeed =
    settings && settings.topFeedLines > 0
      ? `\x1bd${String.fromCharCode(Math.min(50, settings.topFeedLines))}`
      : "";
  // Top margin (owner Dec 25, 2026: chaaron margins adjustable):
  // ESC J feeds the exact dots of blank space before the slip
  // starts. 0 (the fixed default) emits nothing — the standard
  // slip stays byte-for-byte the same.
  const topMarginFeed =
    settings && settings.topMarginMm > 0
      ? `\x1bJ${String.fromCharCode(marginFeedDots(settings.topMarginMm))}`
      : "";
  // Bottom margin: extra blank space after the footer, on top
  // of the standard bottom feed that clears the cutter. ESC J
  // again — never ESC e (reverse feed stays banned).
  const bottomMarginFeed =
    settings && settings.bottomMarginMm > 0
      ? `\x1bJ${String.fromCharCode(marginFeedDots(settings.bottomMarginMm))}`
      : "";
  // Bottom feed: ESC d feeds extra blank lines after the
  // footer. Default 0 = the agent's standard full feed alone
  // clears the cutter/tear bar, exactly as today.
  // Reverse feed (ESC e) HAMESHA band (owner Dec 24 photo):
  // negative bottomFeedLines pehle ESC e bhejta tha — kagaz
  // peeche jaane se footer cutter se peeche reh kar kat
  // jata tha aur agli slip ke upar print hota tha. Negative
  // value ab 0 feed hai, builder kabhi ESC e nahi bhejta.
  // Fixed design (owner Dec 25, 2026): settings hon ya na hon,
  // bottom feed hamesha fixed profile ki 5 lines — default slip
  // aur set slip byte-for-byte ek hi hain.
  const bottomFeedLines = settings ? settings.bottomFeedLines : 5;
  const bottomFeed =
    bottomFeedLines > 0
      ? `\x1bd${String.fromCharCode(Math.min(50, bottomFeedLines))}`
      : "";
  // No blank tail (owner Dec 15 16:00: design theek, sirf bottom
  // space khatam). One newline ends the footer line; the agent's
  // own ESC d 3 feed alone clears the cutter/tear bar.
  // Trim trailing spaces per line (smooth feed Dec 23): padded
  // blank columns are bytes the printer buffer must swallow for
  // no ink; the printed slip is identical (box right borders and
  // right-edge amounts are never trailing spaces).
  // No bold-off / line-spacing reset tail: the next job's
  // ESC @ resets everything (round 3 minimal commands).
  return (
    boldPrefix + topMarginFeed + topFeed +
    out.map((line) => line.trimEnd()).join("\n") +
    "\n" + bottomFeed + bottomMarginFeed
  );
}
