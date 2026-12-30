// Retail export helper — ONE shared helper for every retail report
// download (Phase 5, Xona parity). No DB, no server imports except
// the pure CSV builder: the export route and the report screens all
// build the SAME ExportTable from the SAME fetchers the screen uses,
// then render it as CSV (existing behaviour, byte-identical), PDF or
// Excel — so a download can never disagree with the on-screen
// figures. The table builders live here too, one per report kind,
// each taking the raw rows its report route already returns.
//
// PDF: jspdf (manual table drawing — no autotable dependency).
// Excel: ExcelJS — a real .xlsx workbook, numbers stay numeric so
// the sheet can be summed; money cells are rupees with an
// Rs #,##0.00 number format. Premium formatting (owner Dec 13,
// 2026: "excel sheet bkwas" — plain unformatted): merged centred
// shop/title/filter heading, dark-green header row, zebra bordered
// rows, shaded totals, fitted widths, freeze panes, print setup.
// Downloads carry ONLY the report — no summary cards, no screen UI.

import { jsPDF } from "jspdf";
import ExcelJS from "exceljs";
import { buildCsv, paisaToRupeesText } from "./retail-csv.ts";
import { formatPaisa } from "./money.ts";
import {
  ledgerDebitCredit,
  ledgerDebitCreditTotals,
  ledgerBalanceSummary,
  plainLedgerEntryDescription,
  plainLedgerEntryLabel,
  stripLedgerUuids,
} from "./retail-ledgers.ts";
import { cashFlowLabel, cashFlowOfAmount } from "./cash-flow-label.ts";
import { saleMethodDisplay } from "./retail-sales-page.ts";
import type { SplitLeg } from "./retail-sale.ts";
import type { MonthlyRow } from "./retail-monthly.ts";
import type { TopSellingRow } from "./retail-top-selling.ts";
import { reorderStatusLabel } from "./retail-top-selling.ts";
import type { ManualProfitRecord } from "./retail-manual-profits.ts";
import type { RetailSalesReportRow } from "./retail-dashboard.ts";
import type { DayCloseBucket } from "./retail-day-close.ts";
import {
  BILL_AUDIT_TYPE_LABELS,
  type BillAuditRow,
  type BillAuditTotals,
} from "./retail-bill-audit.ts";
import {
  TAX_NOT_CONNECTED_PILL,
  TAX_REPORT_NOTES,
  TAX_REPORT_TITLES,
  type TaxReportAuthority,
  type TaxReportRow,
  type TaxReportTotals,
} from "./retail-tax-report.ts";

export const RETAIL_EXPORT_FORMATS = ["csv", "pdf", "xlsx", "print"] as const;
export type RetailExportFormat = (typeof RETAIL_EXPORT_FORMATS)[number];

export function isRetailExportFormat(value: unknown): value is RetailExportFormat {
  return typeof value === "string" && (RETAIL_EXPORT_FORMATS as readonly string[]).includes(value);
}

export type ExportCellFormat = "text" | "money" | "int" | "qty" | "percent";

export interface ExportColumn {
  key: string;
  header: string;
  /** money = integer paisa in the row, rendered as rupees. */
  format?: ExportCellFormat;
}

export interface ExportTable {
  title: string;
  subtitle?: string;
  /** Shop name for the PDF header band — the export route fills
   *  this from the tenant name. Never invented: no address/phone
   *  is stored for the shop, so no shopLines are filled today. */
  shopName?: string;
  /** Shop address / phone lines under the name, when a source
   *  for them exists. Empty today — do not fill with guesses. */
  shopLines?: string[];
  columns: ExportColumn[];
  /** One value per column; money columns hold integer paisa. */
  rows: unknown[][];
  /** Optional totals row, same length as columns. */
  totals?: unknown[];
  /**
   * Per-row PDF styling, parallel to `rows` (only the PDF
   * renderer reads this; CSV and Excel ignore it):
   *  - bold: bold text + the green underline a totals row gets.
   *  - highlight: a light-green fill across the row (e.g. a Net
   *    income row) so the key figure stands out.
   *  - moneyTone: tint the row's money cells green/red. Negative
   *    money is red even without this; use it for a positive
   *    figure that must read as a gain (e.g. Cash Extra).
   */
  rowFlags?: { bold?: boolean; highlight?: boolean; moneyTone?: "green" | "red" }[];
}

/** Specific-slice search (owner Dec 14, 2026: "kisi b report ki bt
 *  kr rha hu m" — any report must extract a specific product /
 *  supplier / customer / category slice). A row stays when any cell
 *  contains the search text (case-insensitive, money searched as
 *  its printed Rs text too). Totals are recomputed from the kept
 *  rows for money/int/qty columns that carried a numeric total;
 *  percent columns never sum. The subtitle gains the filter line
 *  so print/PDF/Excel state the selection. Blank search = table
 *  unchanged. */
export function filterExportTableBySearch(
  table: ExportTable,
  search: string | null | undefined,
): ExportTable {
  const needle = (search ?? "").trim().toLowerCase();
  if (!needle) return table;
  const kept: unknown[][] = [];
  const keptFlags: NonNullable<ExportTable["rowFlags"]> = [];
  table.rows.forEach((row, i) => {
    const hit = row.some((cell, c) => {
      if (cell === null || cell === undefined || cell === "") return false;
      const col = table.columns[c];
      const text = col ? pdfCellText(cell, col) : String(cell);
      return text.toLowerCase().includes(needle) || String(cell).toLowerCase().includes(needle);
    });
    if (hit) {
      kept.push(row);
      if (table.rowFlags?.[i]) keptFlags.push(table.rowFlags[i]);
    }
  });
  let totals = table.totals;
  if (totals) {
    totals = table.columns.map((col, c) => {
      const before = table.totals?.[c];
      if (typeof before !== "number") return c === 0 ? "Total" : before ?? "";
      if (col.format === "percent" || /%|percent|margin/i.test(col.header)) return "";
      return kept.reduce((s, row) => s + (typeof row[c] === "number" ? (row[c] as number) : 0), 0);
    });
  }
  const note = `Search: ${(search ?? "").trim()} · ${kept.length} rows.`;
  return {
    ...table,
    subtitle: table.subtitle ? `${table.subtitle} ${note}` : note,
    rows: kept,
    totals,
    rowFlags: table.rowFlags ? keptFlags : undefined,
  };
}

function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function exportFilename(kind: string, format: RetailExportFormat): string {
  return `retail-${kind}-${todayPkt()}.${format}`;
}

function isNumericFormat(col: ExportColumn): boolean {
  return col.format === "money" || col.format === "int" || col.format === "qty" || col.format === "percent";
}

function numValue(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** Plain text for a cell, as it appears in the PDF. */
export function pdfCellText(value: unknown, col: ExportColumn): string {
  if (value === null || value === undefined) return "";
  if (col.format === "money") return formatPaisa(numValue(value));
  if (col.format === "qty" && typeof value === "number") return String(Math.round(value * 1000) / 1000);
  if (col.format === "percent") return `${numValue(value)}%`;
  return String(value);
}

/** Plain text for a cell, as it appears in the CSV (the existing
 *  export convention: money is a bare 2dp rupee number, no symbol,
 *  so the column stays numeric-friendly). */
export function csvCellText(value: unknown, col: ExportColumn): string {
  if (value === null || value === undefined) return "";
  if (col.format === "money") return paisaToRupeesText(numValue(value));
  if (col.format === "percent") return String(numValue(value));
  return String(value);
}

/** Cell value for the .xlsx sheet: money becomes a numeric rupee
 *  amount, ints/qtys stay numbers, everything else text. */
export function xlsxCellValue(value: unknown, col: ExportColumn): string | number {
  if (value === null || value === undefined) return "";
  if (col.format === "money") return Math.round(numValue(value)) / 100;
  if (col.format === "int" || col.format === "qty" || col.format === "percent") {
    return numValue(value);
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// CSV — the pre-existing export behaviour, through the same table.
// ---------------------------------------------------------------------------

export function renderCsv(table: ExportTable): string {
  const rows = table.rows.map((row) =>
    row.map((value, i) => csvCellText(value, table.columns[i])),
  );
  if (table.totals) {
    rows.push(table.totals.map((value, i) => csvCellText(value, table.columns[i])));
  }
  return buildCsv(
    table.columns.map((c) => c.header),
    rows,
  );
}

// ---------------------------------------------------------------------------
// PDF — jspdf, hand-drawn table (no autotable dependency).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// PDF — jspdf, hand-drawn table (no autotable dependency).
//
// Layout rules (owner Dec 12, 2026 — downloaded PDFs were unreadable:
// columns overlapped, headers collided, amounts cut to "Rs ..."):
//  * Orientation follows the table: portrait up to 7 columns,
//    landscape A4 above that, so a 13-column report gets 273mm
//    of content width instead of 186mm.
//  * Font size adapts (9pt, then 8pt, then 7pt) until every column's
//    widest value fits on one line.
//  * Cells NEVER truncate: long text wraps onto more lines and the
//    row grows taller. A money figure is never cut — if it cannot
//    fit even at 7pt the font step above has already shrunk it
//    into range, and numeric columns keep their full natural width.
//  * Headers wrap the same way, the table header repeats on every
//    page, and the totals row is always drawn complete.
// CSV / Excel are untouched by this section.
// ---------------------------------------------------------------------------

const PDF_MARGIN_MM = 10;
const PDF_HEADER_FILL = "#14532d"; // AsanTech dark green
const PDF_TITLE = "#14532d";
const PDF_FONT_SIZES = [9, 8, 7] as const;

/** Lines of `text` wrapped to `maxWidth` — never truncated. */
function wrapPdfText(doc: jsPDF, text: string, maxWidth: number): string[] {
  if (text === "") return [""];
  const lines = doc.splitTextToSize(text, Math.max(maxWidth, 4)) as string[];
  return lines.length > 0 ? lines : [text];
}

/** Natural + minimum widths (mm) of every column at `fontSize`:
 *  numeric columns need their full widest value on one line;
 *  text columns only need their longest single word (they wrap). */
function pdfColumnWidths(
  doc: jsPDF,
  table: ExportTable,
  fontSize: number,
): { min: number[]; natural: number[] } {
  doc.setFont("helvetica", "normal");
  doc.setFontSize(fontSize);
  const allRows = [...table.rows, ...(table.totals ? [table.totals] : [])];
  const min = table.columns.map((col, i) => {
    let w = 0;
    const words = col.header.split(/\s+/);
    for (const word of words) w = Math.max(w, doc.getTextWidth(word));
    for (const row of allRows) {
      if (isNumericFormat(col)) {
        w = Math.max(w, doc.getTextWidth(pdfCellText(row[i], col)));
      } else {
        // Text columns wrap — but a single unbreakable word (a date,
        // an ID, a code) must still fit whole on one line.
        for (const word of String(pdfCellText(row[i], col)).split(/\s+/)) {
          w = Math.max(w, doc.getTextWidth(word));
        }
      }
    }
    // +6 (not +4): splitTextToSize rounds a hair wider than
    // getTextWidth, and a money figure must never wrap at its space.
    return Math.max(w + 6, 12);
  });
  const natural = table.columns.map((col, i) => {
    let w = doc.getTextWidth(col.header);
    for (const row of allRows) {
      w = Math.max(w, doc.getTextWidth(pdfCellText(row[i], col)));
    }
    // +6 (not +4): splitTextToSize rounds a hair wider than
    // getTextWidth, and a money figure must never wrap at its space.
    return Math.min(Math.max(w + 6, 12), 64);
  });
  return { min, natural };
}

export function renderPdf(table: ExportTable): Buffer {
  const wide = table.columns.length > 7;
  const doc = new jsPDF({
    orientation: wide ? "landscape" : "portrait",
    unit: "mm",
    format: "a4",
  });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const contentW = pageW - PDF_MARGIN_MM * 2;
  const generated = `Generated ${todayPkt()} (Asia/Karachi) · AsanTech Retail POS`;

  // Pick the largest font size whose minimum column widths fit.
  let fontSize = PDF_FONT_SIZES[PDF_FONT_SIZES.length - 1];
  let colW: number[] = [];
  for (const size of PDF_FONT_SIZES) {
    const { min, natural } = pdfColumnWidths(doc, table, size);
    const minTotal = min.reduce((a, b) => a + b, 0);
    if (minTotal <= contentW) {
      fontSize = size;
      // Start from natural widths; shrink only the text columns
      // (they wrap) until the table fits.
      colW = [...natural];
      let total = colW.reduce((a, b) => a + b, 0);
      if (total > contentW) {
        let over = total - contentW;
        const shrinkable = colW.map((w, i) => w - min[i]);
        const shrinkTotal = shrinkable.reduce((a, b) => a + b, 0);
        if (shrinkTotal > 0) {
          colW = colW.map((w, i) => w - (over * shrinkable[i]) / shrinkTotal);
          total = colW.reduce((a, b) => a + b, 0);
          over = total - contentW;
        }
        if (over > 0) {
          // Last resort: scale everything down proportionally;
          // at this point every column is at its minimum, so this
          // only fires for pathological values.
          const scale = contentW / total;
          colW = colW.map((w) => w * scale);
        }
      }
      break;
    }
    colW = min;
  }
  const colX: number[] = [];
  // Full width: stretch the table to the content width, so a
  // 2-column statement does not sit in half the page (owner
  // Dec 12, 2026, A-01 screenshot).
  const colTotal = colW.reduce((a, b) => a + b, 0);
  if (colTotal < contentW) {
    const expand = contentW / colTotal;
    colW = colW.map((w) => w * expand);
  }
  colW.reduce((x, w, i) => {
    colX[i] = x;
    return x + w;
  }, PDF_MARGIN_MM);
  const lineH = fontSize * 0.48;
  const cellPad = 2;

  let page = 1;
  const footer = () => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor("#6b7280");
    doc.text(`Page ${page}`, pageW - PDF_MARGIN_MM, pageH - 8, { align: "right" });
    doc.text("AsanTech Retail POS", PDF_MARGIN_MM, pageH - 8);
    doc.setTextColor("#000000");
  };
  // Premium header band (owner Dec 12, 2026 — Nimbus-style or
  // better): centred shop name, thin green rule, centred report
  // title, centred subtitle (wrapped, never cut) and generated
  // line. Everything centred, like the Nimbus invoice header.
  const header = (y: number): number => {
    let ny = y;
    if (table.shopName) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(16);
      doc.setTextColor(PDF_TITLE);
      for (const line of wrapPdfText(doc, table.shopName, contentW)) {
        doc.text(line, pageW / 2, ny, { align: "center" });
        ny += 7;
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor("#4b5563");
      for (const shopLine of table.shopLines ?? []) {
        for (const line of wrapPdfText(doc, shopLine, contentW)) {
          doc.text(line, pageW / 2, ny, { align: "center" });
          ny += 5;
        }
      }
      doc.setDrawColor(PDF_TITLE);
      doc.setLineWidth(0.4);
      doc.line(PDF_MARGIN_MM, ny + 1, pageW - PDF_MARGIN_MM, ny + 1);
      doc.setLineWidth(0.2);
      ny += 7;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(PDF_TITLE);
    for (const line of wrapPdfText(doc, table.title, contentW)) {
      doc.text(line, pageW / 2, ny, { align: "center" });
      ny += 7;
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor("#4b5563");
    if (table.subtitle) {
      for (const line of wrapPdfText(doc, table.subtitle, contentW)) {
        doc.text(line, pageW / 2, ny, { align: "center" });
        ny += 5;
      }
    }
    doc.setFontSize(8);
    doc.text(generated, pageW / 2, ny, { align: "center" });
    doc.setTextColor("#000000");
    return ny + 6;
  };
  const drawTableHeader = (y: number): number => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(fontSize);
    const headerLines = table.columns.map((col, i) =>
      wrapPdfText(doc, col.header, colW[i] - cellPad * 2),
    );
    const lines = Math.max(...headerLines.map((l) => l.length), 1);
    const h = lines * lineH + cellPad;
    doc.setFillColor(PDF_HEADER_FILL);
    doc.rect(PDF_MARGIN_MM, y, contentW, h, "F");
    doc.setTextColor("#ffffff");
    table.columns.forEach((col, i) => {
      const x = colX[i] + (isNumericFormat(col) ? colW[i] - cellPad : cellPad);
      headerLines[i].forEach((line, li) => {
        doc.text(line, x, y + cellPad + lineH * (li + 0.72), {
          align: isNumericFormat(col) ? "right" : "left",
        });
      });
    });
    doc.setTextColor("#000000");
    return y + h;
  };

  // Continuation pages repeat a compact centred title plus the
  // shaded table header, so every page reads as the same report.
  const continuationHeader = (): number => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(PDF_TITLE);
    doc.text(table.title, pageW / 2, 12, { align: "center" });
    doc.setTextColor("#000000");
    return drawTableHeader(16);
  };

  let y = header(16);
  y = drawTableHeader(y);
  /** Money sign colour (owner Dec 12, 2026 — Cash+ green /
   *  Cash- red, whole software): plus/in green, minus/out red
   *  with its minus sign, zero muted. */
  const moneyTone = (value: unknown, col: ExportColumn): string | null => {
    if (col.format !== "money" || typeof value !== "number") return null;
    if (value < 0) return "#dc2626";
    if (value > 0) return "#15803d";
    return "#6b7280";
  };
  const drawRow = (
    row: unknown[],
    flags: { bold?: boolean; highlight?: boolean; moneyTone?: "green" | "red" },
    stripe: boolean,
  ) => {
    const kind: "body" | "subtotal" | "total" = flags.highlight
      ? "total"
      : flags.bold
        ? "subtotal"
        : "body";
    const bold = kind !== "body";
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(fontSize);
    const cellLines = table.columns.map((col, i) =>
      wrapPdfText(doc, pdfCellText(row[i], col), colW[i] - cellPad * 2),
    );
    const lines = Math.max(...cellLines.map((l) => l.length), 1);
    const h = lines * lineH + cellPad;
    if (y + h > pageH - 14) {
      footer();
      doc.addPage();
      page += 1;
      y = continuationHeader();
    }
    // Totals band: prominent light-green fill + rules top and
    // bottom. Subtotal lines (A-01 Net revenue / Gross profit /
    // Net income): lighter green fill + top rule. Plain rows keep
    // the zebra stripe.
    if (kind === "total") {
      doc.setFillColor("#dcfce7");
      doc.rect(PDF_MARGIN_MM, y, contentW, h, "F");
    } else if (kind === "subtotal") {
      doc.setFillColor("#f0fdf4");
      doc.rect(PDF_MARGIN_MM, y, contentW, h, "F");
    } else if (stripe) {
      doc.setFillColor("#f3f4f6");
      doc.rect(PDF_MARGIN_MM, y, contentW, h, "F");
    }
    if (kind !== "body") {
      doc.setDrawColor("#14532d");
      doc.line(PDF_MARGIN_MM, y, pageW - PDF_MARGIN_MM, y);
      if (kind === "total") {
        doc.line(PDF_MARGIN_MM, y + h, pageW - PDF_MARGIN_MM, y + h);
      }
    }
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(fontSize);
    table.columns.forEach((col, i) => {
      // A row flag overrides the automatic sign colour (e.g. a
      // positive Cash Extra is green); otherwise money follows
      // its sign — plus green, minus red, zero muted.
      let tone = moneyTone(row[i], col);
      if (col.format === "money" && typeof row[i] === "number") {
        if (flags.moneyTone === "green" && row[i] > 0) tone = "#15803d";
        else if (flags.moneyTone === "red") tone = "#dc2626";
      }
      doc.setTextColor(tone ?? "#111827");
      const x = colX[i] + (isNumericFormat(col) ? colW[i] - cellPad : cellPad);
      cellLines[i].forEach((line, li) => {
        doc.text(line, x, y + cellPad + lineH * (li + 0.72), {
          align: isNumericFormat(col) ? "right" : "left",
        });
      });
    });
    doc.setTextColor("#000000");
    y += h;
  };
  table.rows.forEach((row, i) =>
    drawRow(row, table.rowFlags?.[i] ?? {}, i % 2 === 1),
  );
  if (table.totals) drawRow(table.totals, { bold: true, highlight: true }, false);
  if (table.rows.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor("#4b5563");
    doc.text("No rows in this report.", PDF_MARGIN_MM, y + 6);
    doc.setTextColor("#000000");
  }
  footer();
  return Buffer.from(doc.output("arraybuffer"));
}

// ---------------------------------------------------------------------------
// Excel — premium formatted .xlsx (ExcelJS). Numbers stay numeric
// so the sheet can be summed; money cells carry Rs #,##0.00.
// ---------------------------------------------------------------------------

export async function renderXlsx(table: ExportTable): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "AsanTech Retail POS";
  const sheetName = table.title.replace(/[\\/?*[\]:]/g, "").slice(0, 31) || "Report";
  const ws = wb.addWorksheet(sheetName);
  const nCols = Math.max(table.columns.length, 1);
  const lastCol = ws.getColumn(nCols).letter;

  // Column widths fitted to the widest value (money formatted).
  ws.columns = table.columns.map((col, i) => {
    let w = col.header.length;
    const sample = (v: unknown) => {
      const text =
        col.format === "money"
          ? `Rs ${(Math.round(numValue(v ?? 0)) / 100).toLocaleString("en-PK", { minimumFractionDigits: 2 })}`
          : String(xlsxCellValue(v, col));
      w = Math.max(w, text.length);
    };
    for (const row of table.rows) sample(row[i]);
    if (table.totals) sample(table.totals[i]);
    return { width: Math.min(Math.max(w + 2, 11), 44) };
  });

  // Heading block: shop, title, filter/date line, generated line,
  // blank row — centred and merged, nothing else (no cards/UI).
  let r = 1;
  const heading = (text: string, size: number, bold: boolean, color: string, height: number) => {
    ws.mergeCells(`A${r}:${lastCol}${r}`);
    const cell = ws.getCell(`A${r}`);
    cell.value = text;
    cell.font = { name: "Calibri", size, bold, color: { argb: color } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    ws.getRow(r).height = height;
    r += 1;
  };
  if (table.shopName) heading(table.shopName, 16, true, "FF14532D", 24);
  for (const line of table.shopLines ?? []) heading(line, 10, false, "FF4B5563", 15);
  heading(table.title, 14, true, "FF14532D", 21);
  if (table.subtitle) heading(table.subtitle, 10, false, "FF4B5563", 15);
  heading(`Generated ${todayPkt()} (Asia/Karachi) · AsanTech Retail POS`, 9, false, "FF6B7280", 14);
  ws.getRow(r).height = 6;
  r += 1;

  const headerRow = r;
  const thin = { style: "thin" as const, color: { argb: "FFD9E2DC" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  table.columns.forEach((col, i) => {
    const cell = ws.getCell(headerRow, i + 1);
    cell.value = col.header;
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF14532D" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = border;
  });
  ws.getRow(headerRow).height = 30;
  r += 1;

  const numFmt = (col: ExportColumn): string | undefined =>
    col.format === "money"
      ? '[Green]"Rs" #,##0.00;[Red]-"Rs" #,##0.00'
      : col.format === "int"
        ? "#,##0"
        : col.format === "qty"
          ? "#,##0.###"
          : col.format === "percent"
            ? '#,##0.0"%"'
            : undefined;
  const writeRow = (
    row: unknown[],
    flags: { bold?: boolean; highlight?: boolean },
    stripe: boolean,
    isTotals: boolean,
  ) => {
    const fill = isTotals || flags.highlight
      ? "FFDCFCE7"
      : flags.bold
        ? "FFF0FDF4"
        : stripe
          ? "FFF3F7F4"
          : undefined;
    table.columns.forEach((col, i) => {
      const cell = ws.getCell(r, i + 1);
      cell.value = xlsxCellValue(row[i], col);
      cell.font = { name: "Calibri", size: 11, bold: isTotals || !!flags.bold || !!flags.highlight };
      cell.alignment = {
        horizontal: isNumericFormat(col) ? "right" : "left",
        vertical: "middle",
        wrapText: !isNumericFormat(col),
      };
      const fmt = numFmt(col);
      if (fmt && typeof cell.value === "number") cell.numFmt = fmt;
      if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
      cell.border = isTotals
        ? { ...border, top: { style: "medium" as const, color: { argb: "FF14532D" } } }
        : border;
    });
    r += 1;
  };
  table.rows.forEach((row, i) =>
    writeRow(row, table.rowFlags?.[i] ?? {}, i % 2 === 1, false),
  );
  if (table.totals) writeRow(table.totals, { bold: true, highlight: true }, false, true);
  if (table.rows.length === 0) {
    ws.mergeCells(`A${r}:${lastCol}${r}`);
    const cell = ws.getCell(`A${r}`);
    cell.value = "No rows in this report.";
    cell.font = { name: "Calibri", size: 11, italic: true, color: { argb: "FF4B5563" } };
    cell.alignment = { horizontal: "center" };
  }

  ws.views = [{ state: "frozen", ySplit: headerRow }];
  ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: nCols } };
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation: nCols > 7 ? "landscape" : "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.35, right: 0.35, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
    printTitlesRow: `${headerRow}:${headerRow}`,
  };
  ws.headerFooter.oddFooter =
    "&L&9&K6B7280 AsanTech Retail POS&C&9&K6B7280 Page &P of &N";
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Premium browser print page (owner Dec 14, 2026: dead-stock
 *  section Print printed the whole Stock Health report, edge to
 *  edge with no side space; Nimbus print page is the premium
 *  reference). The SAME ExportTable the CSV/PDF/Excel carry —
 *  section exports therefore print ONLY that section, all
 *  filtered rows — as a standalone A4 sheet: centred shop
 *  heading, report title, meta line, proper margins on every
 *  side (page margin + sheet inset, so the table never touches
 *  the paper edge even if the browser dialog margins are set to
 *  None), shaded repeating column header, clean row spacing,
 *  amounts right, totals band, footer page numbers. No cards,
 *  no screen UI. Auto-opens the print dialog. */
export function renderPrintHtml(table: ExportTable): string {
  const printedAt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "2-digit", month: "short", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(new Date());
  const landscape = table.columns.length > 7;
  const cell = (value: unknown, col: ExportColumn, bold = false) => {
    const numeric = isNumericFormat(col);
    const negative = col.format === "money" && typeof value === "number" && value < 0;
    const positive = col.format === "money" && typeof value === "number" && value > 0;
    return `<td class="${numeric ? "num" : ""}${bold ? " bold" : ""}${negative ? " neg" : positive ? " pos" : ""}">${escapeHtml(pdfCellText(value, col))}</td>`;
  };
  const head = table.columns
    .map((col) => `<th class="${isNumericFormat(col) ? "num" : ""}">${escapeHtml(col.header)}</th>`)
    .join("");
  const body = table.rows
    .map((row, i) => {
      const flags = table.rowFlags?.[i] ?? {};
      const cls = [i % 2 === 1 ? "zebra" : "", flags.highlight ? "highlight" : "", flags.bold ? "boldrow" : ""].filter(Boolean).join(" ");
      return `<tr class="${cls}">${table.columns.map((col, j) => cell(row[j], col, !!flags.bold)).join("")}</tr>`;
    })
    .join("");
  // Totals as the last body row, NOT <tfoot>: browsers repeat a
  // tfoot on every printed page.
  const totals = table.totals
    ? `<tr class="totals">${table.columns.map((col, j) => cell(table.totals?.[j], col, true)).join("")}</tr>`
    : "";
  const colWeight = (col: ExportColumn) =>
    /product|item|name|description/i.test(col.header) ? 3.2
    : /sku|code/i.test(col.header) ? 1.7
    : col.format === "money" ? 1.7
    : isNumericFormat(col) ? 1.15
    : 1.3;
  const weightTotal = table.columns.reduce((sum, col) => sum + colWeight(col), 0);
  const colgroup = `<colgroup>${table.columns.map((col) =>
    `<col style="width:${((colWeight(col) / weightTotal) * 100).toFixed(1)}%">`,
  ).join("")}</colgroup>`;
  const empty = table.rows.length === 0
    ? `<tr><td class="empty" colspan="${table.columns.length}">No rows in this report.</td></tr>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(table.title)}</title>
<style>
  @page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 14mm 12mm 16mm;
    @bottom-center { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; color: #6b7280; }
    @bottom-left { content: "AsanTech Retail POS"; font-size: 9pt; color: #6b7280; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: #e8ece9; font-family: Arial, Helvetica, sans-serif; color: #111827; }
  .sheet { background: #fff; max-width: ${landscape ? "277mm" : "190mm"}; margin: 18px auto; padding: 14mm 12mm 12mm; box-shadow: 0 2px 14px rgba(0,0,0,.18); }
  .toolbar { max-width: ${landscape ? "277mm" : "190mm"}; margin: 14px auto 0; text-align: right; }
  .toolbar button { font: 600 14px Arial, sans-serif; padding: 8px 22px; border: 0; border-radius: 8px; background: #065f46; color: #fff; cursor: pointer; }
  .shop { text-align: center; font-size: 16pt; font-weight: 600; margin-top: 4px; }
  .shop-lines { text-align: center; font-size: 10.5pt; color: #374151; margin-top: 2px; }
  .title { text-align: center; font-size: 19pt; font-weight: 800; letter-spacing: .2px; }
  .meta { display: flex; justify-content: space-between; gap: 24px; font-size: 10pt; color: #374151; margin-top: 10px; }
  .subtitle { font-size: 10.5pt; color: #1f2937; margin-top: 8px; }
  .rule { border-bottom: 2.5px solid #065f46; margin: 10px 0 0; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 10px; font-size: 10pt; }
  thead { display: table-header-group; }
  thead th { background: #065f46; color: #fff; font-weight: 700; text-align: left; padding: 7px 8px; overflow-wrap: break-word; border: 1px solid #065f46; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tbody td { padding: 6px 8px; border: 1px solid #d7ded9; vertical-align: top; overflow-wrap: break-word; }
  tbody tr.zebra td { background: #f3f7f4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tbody tr.highlight td { background: #dcfce7; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tbody tr.boldrow td { border-top: 2px solid #065f46; }
  td.num { text-align: right; white-space: nowrap; overflow: hidden; } th.num { text-align: right; }
  td.bold { font-weight: 700; }
  td.neg { color: #b91c1c; font-weight: 600; }
  td.pos { color: #15803d; font-weight: 600; }
  td.empty { text-align: center; color: #6b7280; font-style: italic; padding: 18px 8px; }
  tr.totals td { background: #e6f2ea; font-weight: 700; padding: 8px; border: 1px solid #b9d2c2; border-top: 2.5px solid #065f46; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tr { break-inside: avoid; }
  .thanks { margin-top: 22px; font-size: 10.5pt; color: #374151; }
  .powered { text-align: center; margin-top: 14px; font-size: 9pt; color: #6b7280; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .sheet { max-width: none; margin: 0; padding: 2mm 3mm; box-shadow: none; }
  }
</style></head>
<body>
  <div class="toolbar"><button type="button" onclick="window.print()">Print</button></div>
  <div class="sheet">
    <div class="title">${escapeHtml(table.title)}</div>
    ${table.shopName ? `<div class="shop">${escapeHtml(table.shopName)}</div>` : ""}
    ${(table.shopLines ?? []).map((l) => `<div class="shop-lines">${escapeHtml(l)}</div>`).join("")}
    <div class="meta"><span>${table.rows.length} row${table.rows.length === 1 ? "" : "s"}</span><span>Printed ${escapeHtml(printedAt)}</span></div>
    ${table.subtitle ? `<div class="subtitle">${escapeHtml(table.subtitle)}</div>` : ""}
    <div class="rule"></div>
    <table>${colgroup}<thead><tr>${head}</tr></thead><tbody>${body}${empty}${totals}</tbody></table>
    <div class="thanks">Thank you.</div><div class="powered">Powered by asanaipos.com</div>
  </div>
  <script>window.addEventListener("load", () => setTimeout(() => window.print(), 250));</script>
</body></html>`;
}

export async function renderExport(
  table: ExportTable,
  format: RetailExportFormat,
): Promise<Buffer | string> {
  if (format === "pdf") return renderPdf(table);
  if (format === "xlsx") return renderXlsx(table);
  if (format === "print") return renderPrintHtml(table);
  return renderCsv(table);
}

export async function exportFileResponse(
  table: ExportTable,
  kind: string,
  format: RetailExportFormat,
): Promise<Response> {
  const body = await renderExport(table, format);
  if (format === "print") {
    return new Response(body as BodyInit, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const contentType =
    format === "pdf"
      ? "application/pdf"
      : format === "xlsx"
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "text/csv; charset=utf-8";
  return new Response(body as BodyInit, {
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${exportFilename(kind, format)}"`,
    },
  });
}

// ---------------------------------------------------------------------------
// Table builders — one per report kind. Each takes the raw rows its
// report route returns (money as integer paisa) and produces the
// table the screen, the CSV, the PDF and the Excel file all share.
// ---------------------------------------------------------------------------

export interface SalesExportRow {
  id: string;
  created_at: string;
  counter_no: number;
  cashier_name: string;
  customer_name: string;
  status: string;
  payment_method: string;
  /** (Dec 3, split clarity) Per-tender legs of a split bill —
   *  the Payment column prints the breakdown. */
  split_legs?: SplitLeg[] | null;
  rate_type: string;
  item_count: number;
  subtotal_paisa: number;
  discount_paisa: number;
  scheme_discount_paisa: number;
  loyalty_redeem_paisa: number;
  total_paisa: number;
}

export function salesExportTable(rows: readonly SalesExportRow[]): ExportTable {
  return {
    title: "Sales Report",
    columns: [
      { key: "id", header: "Sale ID" },
      { key: "created_at", header: "Date/Time" },
      { key: "counter_no", header: "Counter", format: "int" },
      { key: "cashier_name", header: "Cashier" },
      { key: "customer_name", header: "Customer" },
      { key: "status", header: "Status" },
      { key: "payment_method", header: "Payment" },
      { key: "rate_type", header: "Rate" },
      { key: "item_count", header: "Items", format: "int" },
      { key: "subtotal_paisa", header: "Subtotal (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
      { key: "scheme_discount_paisa", header: "Scheme Discount (Rs)", format: "money" },
      { key: "loyalty_redeem_paisa", header: "Loyalty Redeem (Rs)", format: "money" },
      { key: "total_paisa", header: "Total (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.id, r.created_at, r.counter_no, r.cashier_name, r.customer_name,
      // Non-split rows keep the raw method (byte-identical CSV);
      // a split row carries its per-tender breakdown (Dec 3).
      r.status,
      r.payment_method === "split" && r.split_legs && r.split_legs.length > 0
        ? saleMethodDisplay(r.payment_method, r.split_legs, formatPaisa)
        : r.payment_method,
      r.rate_type, r.item_count,
      r.subtotal_paisa, r.discount_paisa, r.scheme_discount_paisa,
      r.loyalty_redeem_paisa, r.total_paisa,
    ]),
  };
}

export interface ProductExportRow {
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string | null;
  base_unit: string;
  units: string;
  cost_paisa: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  is_active: boolean;
}

export function productsExportTable(rows: readonly ProductExportRow[]): ExportTable {
  return {
    title: "Products",
    columns: [
      { key: "sku", header: "SKU" },
      { key: "barcode", header: "Barcode" },
      { key: "name", header: "Name" },
      { key: "brand", header: "Brand" },
      { key: "category", header: "Category" },
      { key: "base_unit", header: "Base Unit" },
      { key: "units", header: "Units" },
      { key: "cost_paisa", header: "Cost (Rs)", format: "money" },
      { key: "retail_price_paisa", header: "Retail Price (Rs)", format: "money" },
      { key: "wholesale_price_paisa", header: "Wholesale Price (Rs)", format: "money" },
      { key: "is_active", header: "Active" },
    ],
    rows: rows.map((r) => [
      r.sku, r.barcode ?? "", r.name, r.brand ?? "", r.category ?? "", r.base_unit,
      r.units, r.cost_paisa, r.retail_price_paisa, r.wholesale_price_paisa,
      r.is_active ? "Yes" : "No",
    ]),
  };
}

export interface StockExportRow {
  sku: string;
  name: string;
  batch_no: string | null;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
  location_name: string | null;
  bin_code: string | null;
}

export function stockExportTable(rows: readonly StockExportRow[]): ExportTable {
  return {
    title: "Stock",
    columns: [
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "batch_no", header: "Batch No" },
      { key: "expiry_date", header: "Expiry Date" },
      { key: "qty_on_hand", header: "Qty On Hand", format: "qty" },
      { key: "cost_paisa", header: "Cost (Rs)", format: "money" },
      { key: "stock_value_paisa", header: "Stock Value (Rs)", format: "money" },
      { key: "location_name", header: "Location" },
      { key: "bin_code", header: "Bin" },
    ],
    rows: rows.map((r) => [
      r.sku, r.name, r.batch_no ?? "", r.expiry_date ?? "",
      r.qty_on_hand, r.cost_paisa,
      Math.round(Number(r.qty_on_hand) * Number(r.cost_paisa)),
      r.location_name ?? "", r.bin_code ?? "",
    ]),
  };
}

export interface AllItemsExportRow {
  sku: string;
  barcode: string | null;
  name: string;
  department_name: string | null;
  supplier_name: string | null;
  base_unit: string;
  cost_paisa: number;
  average_cost_paisa: number | null;
  retail_price_paisa: number;
  wholesale_price_paisa: number | null;
  total_qty: number;
  stock_value_paisa: number;
  /** (Owner Dec 30, 2026) Optional Report Builder column — the
   *  table always carries it; the builder's cols list decides
   *  whether it reaches the file, so off = the file is exactly
   *  as before. */
  profit_loss_paisa: number;
  status: string;
}

// Custom Report Builder "All items" (owner Dec 7, 2026) — the same
// columns the builder screen shows, so the file matches the screen.
export function allItemsExportTable(rows: readonly AllItemsExportRow[]): ExportTable {
  return {
    title: "All Items",
    columns: [
      { key: "sku", header: "SKU" },
      { key: "barcode", header: "Barcode" },
      { key: "name", header: "Product" },
      { key: "department_name", header: "Department" },
      { key: "supplier_name", header: "Supplier" },
      { key: "base_unit", header: "Unit" },
      { key: "cost_paisa", header: "Cost (Rs)", format: "money" },
      { key: "average_cost_paisa", header: "Avg Cost (Rs)", format: "money" },
      { key: "retail_price_paisa", header: "Retail Price (Rs)", format: "money" },
      { key: "wholesale_price_paisa", header: "Wholesale Price (Rs)", format: "money" },
      { key: "total_qty", header: "On Hand", format: "qty" },
      { key: "stock_value_paisa", header: "Stock Value (Rs)", format: "money" },
      { key: "profit_loss_paisa", header: "Profit/Loss (Rs)", format: "money" },
      { key: "status", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.sku, r.barcode ?? "", r.name, r.department_name ?? "", r.supplier_name ?? "",
      r.base_unit, r.cost_paisa, r.average_cost_paisa ?? "",
      r.retail_price_paisa, r.wholesale_price_paisa ?? "",
      r.total_qty, r.stock_value_paisa, r.profit_loss_paisa, r.status,
    ]),
  };
}

export interface CustomersExportRow {
  name: string;
  phone: string;
  customer_type: string;
  salesman_name: string | null;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

// Custom Report Builder "Customers" (owner Dec 7, 2026) — same
// columns as the builder screen. Named builder* because the
// Customers directory screen has its own (wider) table below.
export function builderCustomersExportTable(rows: readonly CustomersExportRow[]): ExportTable {
  return {
    title: "Customers",
    columns: [
      { key: "name", header: "Customer" },
      { key: "phone", header: "Phone" },
      { key: "customer_type", header: "Type" },
      { key: "salesman_name", header: "Salesman" },
      { key: "credit_limit_paisa", header: "Credit Limit (Rs)", format: "money" },
      { key: "outstanding_paisa", header: "Outstanding (Rs)", format: "money" },
      { key: "last_purchase_at", header: "Last Purchase" },
      { key: "last_payment_at", header: "Last Payment" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.customer_type, r.salesman_name ?? "",
      r.credit_limit_paisa, r.outstanding_paisa,
      r.last_purchase_at ?? "", r.last_payment_at ?? "",
    ]),
  };
}

export interface SuppliersExportRow {
  name: string;
  phone: string;
  contact_name: string;
  purchased_paisa: number;
  paid_paisa: number;
  payable_paisa: number;
}

// Custom Report Builder "Suppliers" (owner Dec 7, 2026) — same
// columns as the builder screen. Purchased / Paid are all-time.
// Named builder* — the Suppliers directory screen has its own table.
export function builderSuppliersExportTable(rows: readonly SuppliersExportRow[]): ExportTable {
  return {
    title: "Suppliers",
    columns: [
      { key: "name", header: "Supplier" },
      { key: "phone", header: "Phone" },
      { key: "contact_name", header: "Contact" },
      { key: "purchased_paisa", header: "Purchased (Rs)", format: "money" },
      { key: "paid_paisa", header: "Paid (Rs)", format: "money" },
      { key: "payable_paisa", header: "Payable (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.contact_name ?? "",
      r.purchased_paisa, r.paid_paisa, r.payable_paisa,
    ]),
  };
}

export interface CreditExportRow {
  name: string;
  phone: string;
  customer_type: string;
  salesman_name: string | null;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number;
  aging0to30: number;
  aging31to60: number;
  agingOver60: number;
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

export interface CreditExportRow {
  name: string;
  phone: string;
  customer_type: string;
  salesman_name: string | null;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number;
  aging0to30: number;
  aging31to60: number;
  agingOver60: number;
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

// ---------------------------------------------------------------------------
// Per-party ledger reports (owner Dec 7, 2026) — one customer's or
// one supplier's SPECIFIC report: the entries in the selected range
// with the running balance, plus the range summary. The running
// balance is always the all-time figure (computed over every entry
// before the range filter), so the file reconciles exactly with the
// ledger screen. The list tables below are the same columns as the
// ledger screens' CSV builders, so a download can never disagree
// with the on-screen figures.
// ---------------------------------------------------------------------------

export interface LedgerPartyExportRow {
  name: string;
  phone: string;
  customer_type?: string;
  total_billed_paisa: number;
  sales_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: string;
}

export function customerLedgerListExportTable(
  rows: readonly LedgerPartyExportRow[],
  rangeLabel: string,
): ExportTable {
  return {
    title: "Customer Ledger (A-03)",
    subtitle: `Every customer's credit position — ${rangeLabel}. "To Receive from Customer" is the all-time amount still to receive (negative = advance from customer).`,
    columns: [
      { key: "name", header: "Customer" },
      { key: "phone", header: "Phone" },
      { key: "customer_type", header: "Type" },
      { key: "total_billed_paisa", header: `Total Billed (${rangeLabel})`, format: "money" },
      { key: "sales_pending_paisa", header: `Sales Pending (${rangeLabel})`, format: "money" },
      { key: "manual_pending_paisa", header: `Manual Pending (${rangeLabel})`, format: "money" },
      { key: "manual_paid_paisa", header: `Manual Paid (${rangeLabel})`, format: "money" },
      { key: "remaining_balance_paisa", header: "To Receive from Customer (Rs, All Time; negative = advance)", format: "money" },
      { key: "status", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.customer_type ?? "",
      r.total_billed_paisa, r.sales_pending_paisa, r.manual_pending_paisa,
      r.manual_paid_paisa, r.remaining_balance_paisa, r.status,
    ]),
  };
}

export interface SupplierLedgerListExportRow {
  name: string;
  phone: string;
  total_paisa: number;
  purchase_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: string;
}

export function supplierLedgerListExportTable(
  rows: readonly SupplierLedgerListExportRow[],
  rangeLabel: string,
): ExportTable {
  return {
    title: "Supplier Ledger (A-04)",
    subtitle: `Every supplier's payable position — ${rangeLabel}. "To Pay Supplier" is the all-time amount still to pay (negative = advance paid).`,
    columns: [
      { key: "name", header: "Supplier" },
      { key: "phone", header: "Phone" },
      { key: "total_paisa", header: `Total (${rangeLabel})`, format: "money" },
      { key: "purchase_pending_paisa", header: `Purchase Pending (${rangeLabel})`, format: "money" },
      { key: "manual_pending_paisa", header: `Manual Pending (${rangeLabel})`, format: "money" },
      { key: "manual_paid_paisa", header: `Manual Paid (${rangeLabel})`, format: "money" },
      { key: "remaining_balance_paisa", header: "To Pay Supplier (Rs, All Time; negative = advance paid)", format: "money" },
      { key: "status", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.total_paisa, r.purchase_pending_paisa,
      r.manual_pending_paisa, r.manual_paid_paisa,
      r.remaining_balance_paisa, r.status,
    ]),
  };
}

export interface LedgerPartyEntryExportRow {
  created_at: string;
  /** Entry kind (payment/purchase/credit_sale/opening/...) — decides
   *  the Debit/Credit column. Optional for legacy callers: the
   *  amount sign then decides. */
  kind?: string;
  label: string;
  /** Pay Mode word (Cash/Card/Bank Transfer/Credit) — A-04 column. */
  pay_mode?: string;
  ref: string;
  /** Description / note — A-04 column. */
  description?: string;
  amount_paisa: number;
  balance_after_paisa: number;
}

function ledgerEntryDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export interface LedgerPartySummary {
  totalBilledPaisa: number;
  salesPendingPaisa: number;
  manualPendingPaisa: number;
  manualPaidPaisa: number;
  remainingBalancePaisa: number;
}

/**
 * One party's ledger as Candela A-03/A-04 read it (Dec 15, client
 * feedback): Date | Type | Pay Mode | Ref # | Description |
 * Payment | Supplies (supplier) or Sales (customer) | Balance,
 * totals at the bottom. Every amount positive with a Balance
 * Type column (To receive / To pay / Advance / Settled) —
 * the same plain reading the ledger screens show
 * (lib/retail-ledgers), so print/PDF/Excel/CSV tie exact.
 */
function partyLedgerExportTable(
  partyKind: "supplier" | "customer",
  title: string,
  partyName: string,
  partyPhone: string,
  summary: LedgerPartySummary,
  entries: readonly LedgerPartyEntryExportRow[],
  rangeLabel: string,
): ExportTable {
  // Oldest first (Dec 22, owner): khata reads top to bottom with
  // the running Balance beside each Debit/Credit row. Entries
  // arrive newest-first.
  const ordered = [...entries].reverse();
  const entryColumns = ordered.map((e) => ledgerDebitCredit(partyKind, e.amount_paisa));
  const totals = ledgerDebitCreditTotals(entryColumns);
  // The totals row's Balance cell carries the FINAL running balance
  // (entries arrive newest-first, so the first row is the latest) —
  // never a blank that the CSV renders as 0.00. With no entries in
  // the range the all-time balance stands.
  const finalBalancePaisa =
    entries.length > 0
      ? entries[0].balance_after_paisa
      : summary.remainingBalancePaisa;
  const finalSummary = ledgerBalanceSummary(partyKind, finalBalancePaisa);
  const debitHeader = "Debit (Rs)";
  const creditHeader = "Credit (Rs)";
  const balanceHeader =
    partyKind === "supplier" ? "Balance — To Pay (Rs)" : "Balance — To Receive (Rs)";
  // (Dec 22, ledger clarity) Header summary and every running
  // Balance in plain words with positive Rs amounts.
  const plain = ledgerBalanceSummary(partyKind, summary.remainingBalancePaisa);
  return {
    title,
    subtitle: `${partyName}${partyPhone ? ` · ${partyPhone}` : ""} — ${rangeLabel}. ${plain.label}: ${formatPaisa(plain.amountPaisa)} (all-time). ${partyKind === "supplier" ? "Credit = supplies received (balance to pay went up), Debit = payment made / purchase return (balance went down). Credit total minus Debit total = Balance to pay" : "Debit = credit sale (balance to receive went up), Credit = payment received / void / return (balance went down). Debit total minus Credit total = Balance to receive"}.`,
    columns: [
      { key: "created_at", header: "Date" },
      { key: "label", header: "Type" },
      { key: "pay_mode", header: "Pay Mode" },
      { key: "ref", header: "Ref #" },
      { key: "description", header: "Description" },
      { key: "debit_paisa", header: debitHeader, format: "money" },
      { key: "credit_paisa", header: creditHeader, format: "money" },
      { key: "balance_paisa", header: balanceHeader, format: "money" },
      { key: "balance_type", header: "Balance Type" },
    ],
    rows: ordered.map((e, i) => [
      ledgerEntryDate(e.created_at),
      // Plain Type + Description, never a UUID (Dec 22) — the
      // same words the ledger screen shows for this row.
      plainLedgerEntryLabel(
        e.kind ?? "",
        e.description,
        stripLedgerUuids(e.label) || e.label,
      ),
      e.pay_mode || "—",
      stripLedgerUuids(e.ref) || "—",
      plainLedgerEntryDescription({
        partyKind,
        kind: e.kind ?? "",
        amountPaisa: e.amount_paisa,
        note: e.description,
      }) || "—",
      entryColumns[i].debit_paisa,
      entryColumns[i].credit_paisa,
      Math.abs(e.balance_after_paisa),
      ledgerBalanceSummary(partyKind, e.balance_after_paisa).shortLabel,
    ]),
    totals: [
      "",
      "Total",
      "",
      "",
      "",
      totals.debit_paisa,
      totals.credit_paisa,
      finalSummary.amountPaisa,
      finalSummary.shortLabel,
    ],
  };
}

export function customerLedgerExportTable(
  party: { name: string; phone: string },
  summary: LedgerPartySummary,
  entries: readonly LedgerPartyEntryExportRow[],
  rangeLabel: string,
): ExportTable {
  return partyLedgerExportTable(
    "customer",
    `Customer Ledger (A-03) — ${party.name}`,
    party.name,
    party.phone,
    summary,
    entries,
    rangeLabel,
  );
}

export function supplierLedgerExportTable(
  party: { name: string; phone: string },
  summary: LedgerPartySummary,
  entries: readonly LedgerPartyEntryExportRow[],
  rangeLabel: string,
): ExportTable {
  return partyLedgerExportTable(
    "supplier",
    `Supplier Ledger (A-04) — ${party.name}`,
    party.name,
    party.phone,
    summary,
    entries,
    rangeLabel,
  );
}

export function creditExportTable(rows: readonly CreditExportRow[]): ExportTable {
  return {
    title: "Customers — Credit",
    columns: [
      { key: "name", header: "Customer" },
      { key: "phone", header: "Phone" },
      { key: "customer_type", header: "Type" },
      { key: "salesman_name", header: "Salesman" },
      { key: "credit_limit_paisa", header: "Credit Limit (Rs)", format: "money" },
      { key: "outstanding_paisa", header: "Outstanding (Rs)", format: "money" },
      { key: "usage_percent", header: "Usage %", format: "percent" },
      { key: "aging0to30", header: "Ageing 0-30 (Rs)", format: "money" },
      { key: "aging31to60", header: "Ageing 31-60 (Rs)", format: "money" },
      { key: "agingOver60", header: "Ageing Over 60 (Rs)", format: "money" },
      { key: "last_purchase_at", header: "Last Purchase" },
      { key: "last_payment_at", header: "Last Payment" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.customer_type, r.salesman_name ?? "",
      r.credit_limit_paisa, r.outstanding_paisa, r.usage_percent,
      r.aging0to30, r.aging31to60, r.agingOver60,
      r.last_purchase_at ?? "", r.last_payment_at ?? "",
    ]),
  };
}

export interface TaxExportRow {
  id: string;
  created_at: string;
  tax_authority: string;
  tax_rate_percent: number;
  tax_inclusive: boolean;
  taxable_paisa: number;
  tax_paisa: number;
  total_paisa: number;
}

export function taxExportTable(rows: readonly TaxExportRow[]): ExportTable {
  return {
    title: "Sales Tax Report",
    columns: [
      { key: "id", header: "Sale ID" },
      { key: "created_at", header: "Date/Time" },
      { key: "tax_authority", header: "Tax Authority" },
      { key: "tax_rate_percent", header: "GST Rate %" },
      { key: "tax_inclusive", header: "Tax Inclusive" },
      { key: "taxable_paisa", header: "Taxable Sales (Rs)", format: "money" },
      { key: "tax_paisa", header: "Tax Collected (Rs)", format: "money" },
      { key: "total_paisa", header: "Bill Total (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.id, r.created_at, r.tax_authority, r.tax_rate_percent,
      r.tax_inclusive ? "Yes" : "No",
      r.taxable_paisa, r.tax_paisa, r.total_paisa,
    ]),
  };
}

export interface StockHealthFact {
  sku: string;
  name: string;
  category?: string | null;
  stock_qty: number;
  stock_value_paisa: number;
  last_sale_date: string | null;
  /** Dead stock + reorder rows only; movers do not carry it. */
  days_since_last_sale?: number | null;
  units_sold_30d: number;
  suggested_reorder_qty?: number;
}

export interface StockHealthReportLike {
  window_days?: number;
  dead_stock: StockHealthFact[];
  movers: { fast: StockHealthFact[]; slow: StockHealthFact[] };
  suggested_reorder: StockHealthFact[];
}

/** The stock-health CSV rows, as a table — the same sections and
 *  figures the Reports screen shows. */
export function stockHealthExportTable(report: StockHealthReportLike): ExportTable {
  const rows: unknown[][] = [];
  for (const d of report.dead_stock) {
    rows.push(["Dead stock", d.sku, d.name, d.stock_qty, d.stock_value_paisa, d.last_sale_date ?? "Never sold", d.days_since_last_sale ?? "", d.units_sold_30d, ""]);
  }
  for (const s of report.suggested_reorder) {
    rows.push(["Suggested reorder", s.sku, s.name, s.stock_qty, s.stock_value_paisa, s.last_sale_date ?? "", "", s.units_sold_30d, s.suggested_reorder_qty ?? ""]);
  }
  for (const f of report.movers.fast) {
    rows.push([`Fast mover (${report.window_days ?? 30}d)`, f.sku, f.name, f.stock_qty, f.stock_value_paisa, f.last_sale_date ?? "", "", f.units_sold_30d, ""]);
  }
  for (const f of report.movers.slow) {
    rows.push([`Slow mover (${report.window_days ?? 30}d)`, f.sku, f.name, f.stock_qty, f.stock_value_paisa, f.last_sale_date ?? "", "", f.units_sold_30d, ""]);
  }
  return {
    title: "Stock Health Report",
    columns: [
      { key: "section", header: "Section" },
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "stock_qty", header: "Stock Qty", format: "qty" },
      { key: "stock_value_paisa", header: "Stock Value (Rs)", format: "money" },
      { key: "last_sale_date", header: "Last Sale" },
      { key: "days_since_last_sale", header: "Days Since Last Sale" },
      { key: "units_sold_30d", header: `Units Sold ${report.window_days ?? 30}d`, format: "qty" },
      { key: "suggested_reorder_qty", header: "Suggested Reorder Qty" },
    ],
    rows,
  };
}

/** Dead stock only (owner Dec 13, 2026: "just iska print niklana
 *  ho to kasy nikly ga") — the filtered dead list with its locked
 *  total, nothing else from Stock Health. */
export function deadStockExportTable(
  report: StockHealthReportLike & { dead_stock_total?: number; dead_stock_value_paisa?: number },
  filterNote?: string,
): ExportTable {
  const totalValue = report.dead_stock.reduce((s, d) => s + d.stock_value_paisa, 0);
  const totalQty = report.dead_stock.reduce((s, d) => s + d.stock_qty, 0);
  return {
    title: "Dead Stock Report",
    subtitle: `${report.dead_stock.length} dead products · locked value Rs ${(totalValue / 100).toLocaleString("en-PK", { minimumFractionDigits: 2 })}.${filterNote ? ` ${filterNote}` : ""}`,
    columns: [
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "category", header: "Category" },
      { key: "stock_qty", header: "Stock Qty", format: "qty" },
      { key: "stock_value_paisa", header: "Locked Value (Rs)", format: "money" },
      { key: "last_sale_date", header: "Last Sale" },
      { key: "days_since_last_sale", header: "Days Since Last Sale" },
    ],
    rows: report.dead_stock.map((d) => [
      d.sku, d.name, d.category ?? "No category", d.stock_qty, d.stock_value_paisa,
      d.last_sale_date ?? "Never sold", d.days_since_last_sale ?? "",
    ]),
    totals: ["Total", `${report.dead_stock.length} products`, "", totalQty, totalValue, "", ""],
  };
}

export interface SlowStockExportRow extends StockHealthFact {
  dead?: boolean;
  days_since_last_sale?: number | null;
}

/** Slow / Dead Stock list (Top Selling second tab) — same capped
 *  ranked rows the screen shows, search-filtered server-side. */
export function slowStockExportTable(
  rows: readonly SlowStockExportRow[],
  windowDays = 30,
): ExportTable {
  return {
    title: "Slow / Dead Stock Report",
    subtitle: `${rows.length} products · sold in last ${windowDays} days.`,
    columns: [
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "status", header: "Status" },
      { key: "last_sale_date", header: "Last Sale" },
      { key: "days_since_last_sale", header: "Days Since Sale" },
      { key: "units_sold_30d", header: `Sold (${windowDays}d)`, format: "qty" },
      { key: "stock_qty", header: "On Hand", format: "qty" },
      { key: "stock_value_paisa", header: "Value Locked (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.sku, r.name, r.dead ? "Dead" : "Slow", r.last_sale_date ?? "Never sold",
      r.days_since_last_sale ?? "", r.units_sold_30d, r.stock_qty, r.stock_value_paisa,
    ]),
    totals: [
      "Total", `${rows.length} products`, "", "", "",
      rows.reduce((sum, r) => sum + r.units_sold_30d, 0),
      rows.reduce((sum, r) => sum + r.stock_qty, 0),
      rows.reduce((sum, r) => sum + r.stock_value_paisa, 0),
    ],
  };
}

export interface StockAgeingBucketLike {
  label: string;
  batch_count: number;
  qty: number;
  value_paisa: number;
}

/** One Stock Health section only (owner Dec 13, 2026: each section
 *  prints separately). */
export function stockHealthSectionExportTable(
  section: "reorder" | "fast" | "slow" | "ageing",
  report: StockHealthReportLike & { ageing?: StockAgeingBucketLike[] },
): ExportTable {
  if (section === "ageing") {
    const buckets = report.ageing ?? [];
    return {
      title: "Stock Ageing Report",
      subtitle: "Batch age from received date; older stock valued at batch cost.",
      columns: [
        { key: "label", header: "Batch Age" },
        { key: "batch_count", header: "Batches", format: "int" },
        { key: "qty", header: "Quantity on Hand", format: "qty" },
        { key: "value_paisa", header: "Value at Cost (Rs)", format: "money" },
      ],
      rows: buckets.map((b) => [b.label, b.batch_count, b.qty, b.value_paisa]),
      totals: ["Total", buckets.reduce((s, b) => s + b.batch_count, 0), buckets.reduce((s, b) => s + b.qty, 0), buckets.reduce((s, b) => s + b.value_paisa, 0)],
    };
  }
  const rows = section === "reorder" ? report.suggested_reorder : section === "fast" ? report.movers.fast : report.movers.slow;
  const win = report.window_days ?? 30;
  const title = section === "reorder" ? "Suggested Reorder Report" : section === "fast" ? `Fast Movers Report (${win} days)` : `Slow Movers Report (${win} days)`;
  return {
    title,
    subtitle: `${rows.length} products · average of last ${win} days.`,
    columns: [
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "stock_qty", header: "Stock Qty", format: "qty" },
      { key: "stock_value_paisa", header: "Stock Value (Rs)", format: "money" },
      { key: "last_sale_date", header: "Last Sale" },
      { key: "units_sold_30d", header: `Units Sold ${win}d`, format: "qty" },
      ...(section === "reorder" ? [{ key: "suggested_reorder_qty", header: "Suggested Reorder Qty", format: "qty" as const }] : []),
    ],
    rows: rows.map((r) => [
      r.sku, r.name, r.stock_qty, r.stock_value_paisa, r.last_sale_date ?? "Never sold", r.units_sold_30d,
      ...(section === "reorder" ? [r.suggested_reorder_qty ?? ""] : []),
    ]),
    totals: ["Total", `${rows.length} products`, rows.reduce((s, r) => s + r.stock_qty, 0), rows.reduce((s, r) => s + r.stock_value_paisa, 0), "", rows.reduce((s, r) => s + r.units_sold_30d, 0), ...(section === "reorder" ? [""] : [])],
  };
}


export interface ExceptionExportRow {
  business_date: string;
  cashier_name: string | null;
  voids_count: number;
  voids_paisa: number;
  discounts_count: number;
  discounts_paisa: number;
  overrides_count: number;
  overrides_paisa: number;
}

export function exceptionsExportTable(
  rows: readonly ExceptionExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (pick: (r: ExceptionExportRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  return {
    title: "Cashier Exceptions Report",
    subtitle: `${from} to ${to} · voids, discounts and supervisor overrides per cashier per day.`,
    columns: [
      { key: "business_date", header: "Date" },
      { key: "cashier_name", header: "Cashier" },
      { key: "voids_count", header: "Voids", format: "int" },
      { key: "voids_paisa", header: "Void Amount (Rs)", format: "money" },
      { key: "discounts_count", header: "Discounts", format: "int" },
      { key: "discounts_paisa", header: "Discount Amount (Rs)", format: "money" },
      { key: "overrides_count", header: "Overrides", format: "int" },
      { key: "overrides_paisa", header: "Override Amount (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.business_date, r.cashier_name ?? "—", r.voids_count, r.voids_paisa,
      r.discounts_count, r.discounts_paisa, r.overrides_count, r.overrides_paisa,
    ]),
    totals: [
      "Total", "", sum((r) => r.voids_count), sum((r) => r.voids_paisa),
      sum((r) => r.discounts_count), sum((r) => r.discounts_paisa),
      sum((r) => r.overrides_count), sum((r) => r.overrides_paisa),
    ],
  };
}

export interface MissedSaleExportRow {
  created_at: string;
  product_name: string;
  qty: string;
  note: string | null;
  cashier_name: string | null;
}

export function missedSalesExportTable(
  rows: readonly MissedSaleExportRow[],
  from: string,
  to: string,
): ExportTable {
  return {
    title: "Missed Sales Report",
    subtitle: `${from} to ${to} · items customers asked for that could not be sold.`,
    columns: [
      { key: "created_at", header: "When" },
      { key: "product_name", header: "Product Asked" },
      { key: "qty", header: "Qty", format: "qty" },
      { key: "note", header: "Note" },
      { key: "cashier_name", header: "Cashier" },
    ],
    rows: rows.map((r) => [
      r.created_at.slice(0, 16).replace("T", " "), r.product_name,
      Number(r.qty) || 0, r.note ?? "", r.cashier_name ?? "—",
    ]),
    totals: ["Total", `${rows.length} recorded`, rows.reduce((s, r) => s + (Number(r.qty) || 0), 0), "", ""],
  };
}

/** The day-grouped sales report (GET /api/retail/reports/sales)
 *  as an export table, with the totals row the screen renders as
 *  its table footer. */
/** (Owner Dec 30, 2026) Optional Profit / Margin / Loss columns
 *  for the by-day sales report export — present only for the
 *  columns the user turned on on screen, so the file always
 *  matches the screen. Figures are Product Profit (G) by day. */
export interface SalesReportProfitOpts {
  cols: { profit: boolean; margin: boolean; loss: boolean };
  byDay: ReadonlyMap<
    string,
    { gross_profit_paisa: number; margin_percent: number | null; loss_paisa: number }
  >;
  totals: {
    gross_profit_paisa: number;
    margin_percent: number | null;
    loss_paisa: number;
  };
}

export function salesReportExportTable(
  report: {
    rows: RetailSalesReportRow[];
    totals: DayCloseBucket;
    split_breakdown?: readonly { label: string; amount_paisa: number }[];
  },
  // Store Wise (owner Dec 7, 2026): groupBy=branch prints branch
  // NAMES, not ids — the caller maps each row key to its label.
  opts?: {
    keyLabels?: Record<string, string>;
    keyHeader?: string;
    title?: string;
    profit?: SalesReportProfitOpts;
  },
): ExportTable {
  const label = (key: string) => opts?.keyLabels?.[key] ?? key;
  const profitCols: { key: string; header: string; format: "money" | "percent" }[] = [];
  if (opts?.profit?.cols.profit)
    profitCols.push({ key: "profit_paisa", header: "Profit (Rs)", format: "money" });
  if (opts?.profit?.cols.margin)
    profitCols.push({ key: "margin_percent", header: "Margin %", format: "percent" });
  if (opts?.profit?.cols.loss)
    profitCols.push({ key: "loss_paisa", header: "Loss (Rs)", format: "money" });
  const profitCells = (
    d: { gross_profit_paisa: number; margin_percent: number | null; loss_paisa: number } | undefined,
  ): unknown[] => {
    if (!opts?.profit) return [];
    const cells: unknown[] = [];
    if (opts.profit.cols.profit) cells.push(d?.gross_profit_paisa ?? 0);
    if (opts.profit.cols.margin) cells.push(d?.margin_percent ?? "");
    if (opts.profit.cols.loss) cells.push(d?.loss_paisa ?? 0);
    return cells;
  };
  const row = (key: string, r: DayCloseBucket): unknown[] => [
    label(key),
    r.bills ?? 0,
    r.gross_sales_paisa ?? 0,
    r.returns_paisa ?? 0,
    r.net_sales_paisa ?? 0,
    r.discount_paisa ?? 0,
    r.cash_paisa ?? 0,
    r.card_paisa ?? 0,
    r.credit_paisa ?? 0,
    r.jazzcash_paisa ?? 0,
    r.easypaisa_paisa ?? 0,
    r.bank_transfer_paisa ?? 0,
    r.cash_on_delivery_paisa ?? 0,
    r.split_paisa ?? 0,
    ...profitCells(opts?.profit?.byDay.get(key)),
  ];
  const breakdown = report.split_breakdown ?? [];
  const breakdownText =
    breakdown.length > 0
      ? ` Split bills were paid by: ${breakdown.map((e) => `${e.label} Rs ${(e.amount_paisa / 100).toFixed(2)}`).join(" · ")} (these portions make up the Split column).`
      : "";
  const keyHeader = opts?.keyHeader ?? "Day";
  return {
    title: opts?.title ?? "Sales Report by Day",
    subtitle: `Grouped by ${keyHeader.toLowerCase()} — Gross Sales, Returns, Net Sales and payment split. Reconciles with day close.${breakdownText}`,
    columns: [
      { key: "key", header: keyHeader },
      { key: "bills", header: "Bills", format: "int" },
      { key: "gross_sales_paisa", header: "Gross Sales (Rs)", format: "money" },
      { key: "returns_paisa", header: "Returns (Rs)", format: "money" },
      { key: "net_sales_paisa", header: "Net Sales (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
      { key: "cash_paisa", header: "Cash (Rs)", format: "money" },
      { key: "card_paisa", header: "Card (Rs)", format: "money" },
      { key: "credit_paisa", header: "Credit (Rs)", format: "money" },
      { key: "jazzcash_paisa", header: "JazzCash (Rs)", format: "money" },
      { key: "easypaisa_paisa", header: "EasyPaisa (Rs)", format: "money" },
      { key: "bank_transfer_paisa", header: "Bank Transfer (Rs)", format: "money" },
      { key: "cash_on_delivery_paisa", header: "Cash on Delivery (Rs)", format: "money" },
      { key: "split_paisa", header: "Split (Rs)", format: "money" },
      ...profitCols,
    ],
    rows: report.rows.map((r) => row(r.key, r)),
    // The totals row takes the RANGE profit totals, never a
    // by-day lookup — row() above would look up the key "Total".
    totals: [
      ...row("Total", report.totals).slice(0, 14),
      ...(opts?.profit ? profitCells(opts.profit.totals) : []),
    ],
  };
}

export interface ItemSalesReportRow {
  product_id: string;
  product_name: string;
  sku: string;
  bills: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
}

// Store Sales Report — by Item (Nimbus C-01 Report Type "Items",
// owner Dec 7, 2026): one row per product sold in the range.
// Gross = line total + line discount, total = line total net of
// scheme discount, so gross − discount = total on every row.
// Returns are not netted per item here (see the sales route).
export function itemSalesReportExportTable(
  rows: readonly ItemSalesReportRow[],
  totals: { bills: number; qty: number; gross_paisa: number; discount_paisa: number; total_paisa: number },
): ExportTable {
  return {
    title: "Store Sales Report — by Item",
    subtitle:
      "Gross sales per item in the range — bills, qty, gross, discount and total. Returns are not netted per item here; see Product Profit (G) or the Return Items report.",
    columns: [
      { key: "product_name", header: "Item" },
      { key: "sku", header: "Code" },
      { key: "bills", header: "Bills", format: "int" },
      { key: "qty", header: "Qty", format: "qty" },
      { key: "gross_sales_paisa", header: "Gross Sales (Rs)", format: "money" },
      { key: "returns_paisa", header: "Returns (Rs)", format: "money" },
      { key: "net_sales_paisa", header: "Net Sales (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.product_name,
      r.sku,
      r.bills,
      r.qty,
      r.gross_paisa,
      r.discount_paisa,
      r.total_paisa,
    ]),
    totals: [
      "Total",
      "",
      totals.bills,
      totals.qty,
      totals.gross_paisa,
      totals.discount_paisa,
      totals.total_paisa,
    ],
  };
}

export function monthlyExportTable(months: readonly MonthlyRow[], year: number): ExportTable {
  const totals = months.reduce(
    (t, m) => ({
      revenue: t.revenue + m.revenue_paisa,
      cost: t.cost + (m.cost_paisa ?? 0),
      profit: t.profit + (m.profit_paisa ?? 0),
      bills: t.bills + m.bills,
    }),
    { revenue: 0, cost: 0, profit: 0, bills: 0 },
  );
  return {
    title: `Monthly Sales & Profit — ${year}`,
    subtitle: "Completed sales only. Profit is an estimate: revenue minus lines valued at current product cost.",
    columns: [
      { key: "label", header: "Month" },
      { key: "revenue_paisa", header: "Sales (Rs)", format: "money" },
      { key: "cost_paisa", header: "Cost (Rs)", format: "money" },
      { key: "profit_paisa", header: "Profit (est.) (Rs)", format: "money" },
      { key: "bills", header: "Bills", format: "int" },
    ],
    rows: months.map((m) => [m.label, m.revenue_paisa, m.cost_paisa ?? "", m.profit_paisa ?? "", m.bills]),
    totals: ["Total", totals.revenue, months.some((m) => m.cost_paisa === null) ? "" : totals.cost, months.some((m) => m.profit_paisa === null) ? "" : totals.profit, totals.bills],
  };
}

export function topSellingExportTable(
  rows: readonly TopSellingRow[],
  days: number,
  /** Exact From/To window label (owner Dec 17, 2026 date filter) —
   *  "2026-12-16" / "2026-12-01 to 2026-12-17". Absent keeps the
   *  Last-N-days title the builder export has always carried. */
  rangeLabel?: string,
): ExportTable {
  return {
    title: rangeLabel
      ? `Top Selling Products — ${rangeLabel}`
      : `Top Selling Products — Last ${days} Days`,
    subtitle: "Ranked by revenue. Profit is an estimate: revenue minus lines valued at current product cost. Days cover = current stock ÷ daily sale rate; Order now = under 7 days of cover, Low stock = under 14 days.",
    columns: [
      { key: "rank", header: "Rank", format: "int" },
      { key: "product_name", header: "Product" },
      { key: "units_sold", header: "Units Sold", format: "qty" },
      { key: "bills", header: "Bills", format: "int" },
      { key: "avg_price_paisa", header: "Avg Price (Rs)", format: "money" },
      { key: "revenue_paisa", header: "Revenue (Rs)", format: "money" },
      { key: "profit_paisa", header: "Profit (est.) (Rs)", format: "money" },
      { key: "stock_qty", header: "Current Stock", format: "qty" },
      { key: "daily_rate", header: "Daily Sale", format: "qty" },
      { key: "days_cover", header: "Days Cover", format: "qty" },
      { key: "reorder_status", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.rank, r.product_name, r.units_sold, r.bills,
      r.avg_price_paisa, r.revenue_paisa, r.profit_paisa ?? "",
      r.stock_qty ?? 0, r.daily_rate ?? 0, r.days_cover ?? "",
      reorderStatusLabel(r.reorder_status),
    ]),
  };
}

export interface PurchaseExportRow {
  grn_no: string;
  created_at: string;
  supplier_name: string;
  status: string;
  item_count: number;
  total_cost_paisa: number;
  received_at: string | null;
}

export interface PurchaseReturnExportRow {
  return_no: string;
  sent_at: string;
  supplier_name: string;
  total_claim_paisa: number;
  grn_no: string | null;
}

export function purchasesExportTable(
  rows: readonly PurchaseExportRow[],
  from: string,
  to: string,
  returns: readonly PurchaseReturnExportRow[] = [],
): ExportTable {
  const total =
    rows.reduce((s, r) => s + r.total_cost_paisa, 0) -
    returns.reduce((s, r) => s + r.total_claim_paisa, 0);
  return {
    title: "Purchases Report",
    subtitle: `Goods received notes ${from} to ${to}, net of sent purchase returns. Draft notes are not yet stock — only posted notes add stock.`,
    columns: [
      { key: "grn_no", header: "GRN No" },
      { key: "created_at", header: "Date" },
      { key: "supplier_name", header: "Supplier" },
      { key: "status", header: "Status" },
      { key: "item_count", header: "Items", format: "int" },
      { key: "total_cost_paisa", header: "Total Cost (Rs)", format: "money" },
      { key: "received_at", header: "Received At" },
    ],
    rows: [
      ...rows.map((r) => [
        r.grn_no, r.created_at, r.supplier_name, r.status,
        r.item_count, r.total_cost_paisa, r.received_at ?? "",
      ]),
      // (228) Sent purchase returns net off the total.
      ...returns.map((r) => [
        r.return_no, r.sent_at, r.supplier_name,
        `purchase return${r.grn_no ? ` (${r.grn_no})` : ""}`,
        "", -r.total_claim_paisa, r.sent_at,
      ]),
    ],
    totals: ["Total", "", "", "", "", total, ""],
  };
}

// Branch transfers report (Dec 8, 2026, owner order): the same
// item-level rows the Reports screen and the Stock tab show — one
// row per transfer line, so the file can never disagree with the
// screen. A draft line has no dispatch allocations yet, so its
// unit cost is null (renders blank, the export convention for
// "not yet") and its value is 0 — nothing has moved yet.
export interface TransferExportRow {
  transfer_no: string;
  created_date: string;
  from_name: string;
  to_name: string;
  status: string;
  product_name: string;
  sku: string;
  category: string | null;
  qty: number;
  unit_cost_paisa: number | null;
  value_paisa: number;
}

export function transfersExportTable(
  rows: readonly TransferExportRow[],
  from: string | null,
  to: string | null,
): ExportTable {
  const range =
    from !== null && to !== null
      ? `From ${from} to ${to}`
      : from !== null
        ? `From ${from}`
        : to !== null
          ? `Up to ${to}`
          : "All time";
  return {
    title: "Branch Transfers Report",
    subtitle: range,
    columns: [
      { key: "transfer_no", header: "Transfer" },
      { key: "created_date", header: "Date" },
      { key: "from_name", header: "From" },
      { key: "to_name", header: "To" },
      { key: "status", header: "Status" },
      { key: "product_name", header: "Product" },
      { key: "sku", header: "SKU" },
      { key: "category", header: "Category" },
      { key: "qty", header: "Qty", format: "qty" },
      { key: "unit_cost_paisa", header: "Unit Cost (Rs)", format: "money" },
      { key: "value_paisa", header: "Value (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.transfer_no,
      r.created_date,
      r.from_name,
      r.to_name,
      r.status,
      r.product_name,
      r.sku,
      r.category === null || r.category.trim() === "" ? "No category" : r.category,
      r.qty,
      r.unit_cost_paisa,
      r.value_paisa,
    ]),
    totals: [
      "Total",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      rows.reduce((s, r) => s + r.qty, 0),
      // No meaningful total for a unit-cost column — null renders
      // blank in CSV/PDF/XLSX ("" would render as 0.00).
      null,
      rows.reduce((s, r) => s + r.value_paisa, 0),
    ],
  };
}

// Purchase Return Report (owner Dec 13, 2026): one row per RTV,
// totals keep sent / draft / cancelled claim apart — only sent
// claim has moved stock and the supplier payable, so a single
// blended total would overstate the claim.
export interface PurchaseReturnReportExportRow {
  return_no: string;
  created_date: string;
  sent_date: string | null;
  supplier_name: string;
  status: string;
  reason: string | null;
  grn_no: string | null;
  line_count: number;
  total_qty: number;
  total_claim_paisa: number;
}

export function purchaseReturnsExportTable(
  rows: readonly PurchaseReturnReportExportRow[],
  from: string | null,
  to: string | null,
  filter?: { supplierName?: string | null; status?: string; q?: string },
): ExportTable {
  const range =
    from !== null && to !== null
      ? `From ${from} to ${to}`
      : from !== null
        ? `From ${from}`
        : to !== null
          ? `Up to ${to}`
          : "All time";
  const claimOf = (status: string) =>
    rows.filter((r) => r.status === status).reduce((s, r) => s + r.total_claim_paisa, 0);
  const statusLabel = (s: string) =>
    s === "sent" ? "Sent" : s === "draft" ? "Draft" : s === "cancelled" ? "Cancelled" : s;
  return {
    title: "Purchase Return Report",
    subtitle: `${range}${filter?.supplierName ? ` · Supplier: ${filter.supplierName}` : ""}${filter?.status && filter.status !== "all" ? ` · Status: ${statusLabel(filter.status)}` : ""}${filter?.q ? ` · Search: ${filter.q}` : ""} · Sent claim ${formatPaisa(claimOf("sent"))} · Draft claim ${formatPaisa(claimOf("draft"))} · Cancelled ${formatPaisa(claimOf("cancelled"))} (not counted)`,
    columns: [
      { key: "return_no", header: "Return" },
      { key: "created_date", header: "Date" },
      { key: "sent_date", header: "Sent Date" },
      { key: "supplier_name", header: "Supplier" },
      { key: "status", header: "Status" },
      { key: "reason", header: "Reason" },
      { key: "grn_no", header: "GRN" },
      { key: "line_count", header: "Lines", format: "qty" },
      { key: "total_qty", header: "Qty", format: "qty" },
      { key: "total_claim_paisa", header: "Claim (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.return_no,
      r.created_date,
      r.sent_date ?? "",
      r.supplier_name,
      statusLabel(r.status),
      r.reason ?? "",
      r.grn_no ?? "",
      r.line_count,
      r.total_qty,
      r.total_claim_paisa,
    ]),
    totals: [
      `Total — ${rows.length} ${rows.length === 1 ? "return" : "returns"} (sent claim only)`,
      "",
      "",
      "",
      "",
      "",
      "",
      rows.reduce((s, r) => s + r.line_count, 0),
      rows.reduce((s, r) => s + r.total_qty, 0),
      claimOf("sent"),
    ],
  };
}

export interface ExpenseExportRow {
  expense_date: string;
  category_name: string;
  account_name: string;
  branch_name: string;
  amount_paisa: number;
  paid_from: string;
  note: string | null;
  status: string;
  created_by_name: string | null;
}

export function expensesExportTable(
  rows: readonly ExpenseExportRow[],
  from: string,
  to: string,
): ExportTable {
  const total = rows
    .filter((r) => r.status === "active")
    .reduce((s, r) => s + r.amount_paisa, 0);
  return {
    title: "Shop Accounting Transaction / Expense Report (A-06)",
    subtitle: `Shop expenses ${from} to ${to}. Voided rows stay listed for the audit trail but are excluded from the total.`,
    columns: [
      { key: "expense_date", header: "Date" },
      { key: "category_name", header: "Category" },
      { key: "account_name", header: "Account" },
      { key: "branch_name", header: "Branch" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      { key: "paid_from", header: "Paid From" },
      // (owner Dec 12, 2026) Cash+/Cash- in the file too: a cash
      // expense is money out, so it is Cash-; bank/card rows are
      // not cash and show —.
      { key: "cash_flow", header: "Cash Flow" },
      { key: "note", header: "Note" },
      { key: "status", header: "Status" },
      { key: "created_by_name", header: "Recorded By" },
    ],
    rows: rows.map((r) => [
      r.expense_date, r.category_name, r.account_name, r.branch_name,
      r.amount_paisa, r.paid_from, r.paid_from === "cash" ? "Cash-" : "—", r.note ?? "", r.status, r.created_by_name ?? "",
    ]),
    totals: ["Total (active)", "", "", "", total, "", "", "", "", ""],
  };
}

export function manualProfitsExportTable(
  records: readonly ManualProfitRecord[],
  from: string,
  to: string,
): ExportTable {
  const total = records.reduce((s, r) => s + r.amount_paisa, 0);
  return {
    title: "Other Income",
    subtitle: `Hand-recorded profit ${from} to ${to}. These are the owner's own records, not derived from sales.`,
    columns: [
      { key: "profit_date", header: "Date" },
      { key: "source", header: "Source" },
      { key: "note", header: "Note" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      // (owner Dec 12, 2026) Cash+/Cash- in the file too: a manual
      // profit is money in (Cash+); a negative reversal is Cash-.
      { key: "cash_flow", header: "Cash Flow" },
      { key: "created_by_name", header: "Recorded By" },
      { key: "created_at", header: "Recorded At" },
    ],
    rows: records.map((r) => {
      const flow = cashFlowOfAmount(r.amount_paisa);
      return [
        r.profit_date, r.source, r.note ?? "", r.amount_paisa,
        flow === null ? "—" : cashFlowLabel(flow),
        r.created_by_name ?? "", r.created_at,
      ];
    }),
    totals: ["Total", "", "", total, "", "", ""],
  };
}

// ---------------------------------------------------------------------------
// Candela C6 (175) — the formal A-suite report tables. Each takes the
// same data its report route returns, so the file, the PDF, the
// Excel sheet and the screen can never disagree.
// ---------------------------------------------------------------------------

export interface CustomerAgeingExportRow {
  name: string;
  phone: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  current_paisa: number;
  days31to60_paisa: number;
  days61to90_paisa: number;
  over90_paisa: number;
  last_payment_at: string | null;
}

export function customerAgeingExportTable(
  rows: readonly CustomerAgeingExportRow[],
  asOf: string,
): ExportTable {
  const totals = rows.reduce(
    (s, r) => ({
      outstanding: s.outstanding + r.outstanding_paisa,
      current: s.current + r.current_paisa,
      d31: s.d31 + r.days31to60_paisa,
      d61: s.d61 + r.days61to90_paisa,
      over90: s.over90 + r.over90_paisa,
    }),
    { outstanding: 0, current: 0, d31: 0, d61: 0, over90: 0 },
  );
  return {
    title: "Ageing Receivable Report (A-25)",
    subtitle: `Customer balances aged FIFO as of ${asOf}. Bucket totals tie exactly to the total outstanding, which ties to the credit ledger.`,
    columns: [
      { key: "name", header: "Customer" },
      { key: "phone", header: "Phone" },
      { key: "credit_limit_paisa", header: "Credit Limit (Rs)", format: "money" },
      { key: "outstanding_paisa", header: "Outstanding (Rs)", format: "money" },
      { key: "current_paisa", header: "Current 0-30 (Rs)", format: "money" },
      { key: "days31to60_paisa", header: "31-60 Days (Rs)", format: "money" },
      { key: "days61to90_paisa", header: "61-90 Days (Rs)", format: "money" },
      { key: "over90_paisa", header: "Over 90 Days (Rs)", format: "money" },
      { key: "last_payment_at", header: "Last Payment" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.credit_limit_paisa, r.outstanding_paisa,
      r.current_paisa, r.days31to60_paisa, r.days61to90_paisa, r.over90_paisa,
      r.last_payment_at ?? "",
    ]),
    totals: ["Total", "", 0, totals.outstanding, totals.current, totals.d31, totals.d61, totals.over90, ""],
  };
}

export interface CardBankExportRow {
  date: string;
  bank_name: string;
  /** (218) "Card" / "Bank Transfer" — separate lines, never merged. */
  method?: string;
  amount_paisa: number;
  bills: number;
}

export function cardBanksExportTable(
  byDay: readonly { date: string; banks: CardBankExportRow[] }[],
  byBank: readonly CardBankExportRow[],
  from: string,
  to: string,
): ExportTable {
  const rows: unknown[][] = [];
  for (const day of byDay) {
    for (const b of day.banks) {
      rows.push([day.date, b.method ?? "Card", b.bank_name, b.amount_paisa, b.bills]);
    }
  }
  const cardTotal = byBank.filter((b) => (b.method ?? "Card") === "Card").reduce((s, b) => s + b.amount_paisa, 0);
  const bankTotal = byBank.filter((b) => b.method === "Bank Transfer").reduce((s, b) => s + b.amount_paisa, 0);
  const grandTotal = byBank.reduce((s, b) => s + b.amount_paisa, 0);
  const grandBills = byBank.reduce((s, b) => s + b.bills, 0);
  rows.push(["", "Card total", "", cardTotal, ""]);
  rows.push(["", "Bank Transfer total", "", bankTotal, ""]);
  return {
    title: "Credit Card Banks Report (A-22 / A-26)",
    subtitle: `Card sales and bank-transfer sales shown separately, ${from} to ${to}. Card money lands in the separate Card Bank. "Unassigned (no bank recorded)" is money from before the bank field existed, or from sales made while no banks were defined.`,
    columns: [
      { key: "date", header: "Day" },
      { key: "method", header: "Method" },
      { key: "bank_name", header: "Bank" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      { key: "bills", header: "Bills", format: "int" },
    ],
    rows,
    totals: ["Grand total (Card + Bank Transfer)", "", "", grandTotal, grandBills],
  };
}

export interface BankSummaryExportRow {
  date: string;
  bank_name: string;
  card_paisa: number;
  bank_transfer_paisa: number;
  deposit_paisa: number;
  customer_receipt_paisa?: number;
  supplier_payment_paisa?: number;
  card_customer_receipt_paisa?: number;
  card_supplier_payment_paisa?: number;
  expense_payment_paisa?: number;
  card_expense_payment_paisa?: number;
  receiving_bank_transfer_paisa?: number;
  receiving_card_paisa?: number;
  head_office_payment_paisa?: number;
  card_head_office_payment_paisa?: number;
  card_total_paisa?: number;
  bank_total_paisa?: number;
  total_paisa: number;
}

export function bankSummaryExportTable(
  rows: readonly BankSummaryExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: BankSummaryExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const cardTotal = sum((r) => r.card_total_paisa ?? r.card_paisa);
  const bankTotal = sum((r) => r.bank_total_paisa ?? (r.bank_transfer_paisa + r.deposit_paisa));
  return {
    title: "Day Wise Bank Summary Report (A-27)",
    subtitle: `Card money and bank money shown separately, ${from} to ${to}. Card sales land in the separate Card Bank; bank transfers and deposits land in the bank account. Till receivings by Bank Transfer and by Card count in their own Receiving columns.`,
    columns: [
      { key: "date", header: "Day" },
      { key: "bank_name", header: "Bank" },
      { key: "card_paisa", header: "Card Sales (Rs)", format: "money" },
      { key: "card_customer_receipt_paisa", header: "Card Receipts (Rs)", format: "money" },
      { key: "receiving_card_paisa", header: "Card Receiving (Rs)", format: "money" },
      { key: "card_supplier_payment_paisa", header: "Card Supplier Payments (Rs)", format: "money" },
      { key: "card_expense_payment_paisa", header: "Card Expenses (Rs)", format: "money" },
      { key: "card_head_office_payment_paisa", header: "Card Head Office (Rs)", format: "money" },
      { key: "card_total_paisa", header: "Card Total (Rs)", format: "money" },
      { key: "bank_transfer_paisa", header: "Bank Transfer (Rs)", format: "money" },
      { key: "deposit_paisa", header: "Deposits (Rs)", format: "money" },
      { key: "receiving_bank_transfer_paisa", header: "Receiving (Rs)", format: "money" },
      { key: "customer_receipt_paisa", header: "Bank Receipts (Rs)", format: "money" },
      { key: "supplier_payment_paisa", header: "Bank Supplier Payments (Rs)", format: "money" },
      { key: "expense_payment_paisa", header: "Bank Expenses (Rs)", format: "money" },
      { key: "head_office_payment_paisa", header: "Head Office (Rs)", format: "money" },
      { key: "bank_total_paisa", header: "Bank Total (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.date, r.bank_name, r.card_paisa, r.card_customer_receipt_paisa ?? 0,
      r.receiving_card_paisa ?? 0,
      r.card_supplier_payment_paisa ?? 0, r.card_expense_payment_paisa ?? 0, r.card_head_office_payment_paisa ?? 0, r.card_total_paisa ?? r.card_paisa,
      r.bank_transfer_paisa, r.deposit_paisa, r.receiving_bank_transfer_paisa ?? 0, r.customer_receipt_paisa ?? 0,
      r.supplier_payment_paisa ?? 0, r.expense_payment_paisa ?? 0, r.head_office_payment_paisa ?? 0,
      r.bank_total_paisa ?? (r.bank_transfer_paisa + r.deposit_paisa),
    ]),
    totals: ["Total", "", sum((r) => r.card_paisa), sum((r) => r.card_customer_receipt_paisa ?? 0),
      sum((r) => r.receiving_card_paisa ?? 0),
      sum((r) => r.card_supplier_payment_paisa ?? 0), sum((r) => r.card_expense_payment_paisa ?? 0), sum((r) => r.card_head_office_payment_paisa ?? 0), cardTotal,
      sum((r) => r.bank_transfer_paisa), sum((r) => r.deposit_paisa),
      sum((r) => r.receiving_bank_transfer_paisa ?? 0),
      sum((r) => r.customer_receipt_paisa ?? 0), sum((r) => r.supplier_payment_paisa ?? 0), sum((r) => r.expense_payment_paisa ?? 0), sum((r) => r.head_office_payment_paisa ?? 0), bankTotal],
  };
}

export interface IncomeStatementExportLine {
  label: string;
  amount_paisa: number;
  record_type: string;
  /** A subtotal / total line (bold in the formal layout). */
  bold?: boolean;
}

export function incomeStatementExportTable(
  lines: readonly IncomeStatementExportLine[],
  from: string,
  to: string,
): ExportTable {
  return {
    title: "Shop Income Statement Report (A-01)",
    subtitle: `Formal income statement, ${from} to ${to}. Revenue is ex-tax; COGS is at actual batch cost, net of returns. Stock audit variance is valued at batch cost from finalized stock counts.`,
    columns: [
      { key: "label", header: "Line" },
      { key: "record_type", header: "Record Type" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
    ],
    // Owner Dec 12, 2026: "Manual Profit" is renamed "Other
    // Income" (separate rename train owns the screen label in
    // buildIncomeStatement — this maps the old label so the PDF
    // already carries the new name, and is a no-op once that
    // train lands).
    rows: lines.map((l) => [
      l.label === "Add: Manual profits" ? "Add: Other Income" : l.label,
      l.record_type,
      l.amount_paisa,
    ]),
    // PDF: subtotals bold, Net income highlighted green, a positive
    // Cash Extra amount green (its shortage twin is red by the
    // negative-money rule). CSV/Excel ignore these flags.
    rowFlags: lines.map((l) => ({
      bold: l.bold === true,
      highlight: l.label === "Net income",
      moneyTone: l.label === "Add: Cash Extra" && l.amount_paisa > 0 ? "green" as const : undefined,
    })),
  };
}

export interface InventoryWorthExportRow {
  sku: string;
  name: string;
  is_active?: boolean;
  category?: string;
  unit: string;
  qty_on_hand: number;
  cost_value_paisa: number;
  retail_value_paisa: number;
  margin_paisa: number;
  margin_percent: number | null;
}

export function inventoryWorthExportTable(
  rows: readonly InventoryWorthExportRow[],
  filterNote?: string,
): ExportTable {
  const totals = rows.reduce(
    (s, r) => ({
      cost: s.cost + r.cost_value_paisa,
      retail: s.retail + r.retail_value_paisa,
      margin: s.margin + r.margin_paisa,
    }),
    { cost: 0, retail: 0, margin: 0 },
  );
  return {
    title: "Net Inventory Worth Report (A-02)",
    subtitle: "Stock on hand: what it cost (batch cost), what it would sell for at the retail price, and the margin between them." + (filterNote ? ` ${filterNote}` : ""),
    columns: [
      { key: "sku", header: "SKU" },
      { key: "name", header: "Product" },
      { key: "category", header: "Category" },
      { key: "unit", header: "Unit" },
      { key: "qty_on_hand", header: "On Hand", format: "qty" },
      { key: "cost_value_paisa", header: "Cost Value (Rs)", format: "money" },
      { key: "retail_value_paisa", header: "Retail Value (Rs)", format: "money" },
      { key: "margin_paisa", header: "Margin (Rs)", format: "money" },
      { key: "margin_percent", header: "Margin %", format: "percent" },
    ],
    rows: rows.map((r) => [
      r.sku, r.is_active === false ? `${r.name} (Inactive)` : r.name,
      r.category ?? "Uncategorized", r.unit, r.qty_on_hand, r.cost_value_paisa,
      r.retail_value_paisa, r.margin_paisa, r.margin_percent ?? "",
    ]),
    totals: ["Total", "", "", "", 0, totals.cost, totals.retail, totals.margin, ""],
  };
}

export interface ReceivablePayableExportRow {
  name: string;
  phone: string;
  billed_paisa: number;
  paid_paisa: number;
  outstanding_paisa: number;
  /** (185) Customer group — customers only; suppliers blank. */
  group_name?: string | null;
}

export function receivablePayableExportTable(
  customers: readonly ReceivablePayableExportRow[],
  suppliers: readonly ReceivablePayableExportRow[],
  from: string,
  to: string,
): ExportTable {
  const rows: unknown[][] = [];
  for (const c of customers) {
    rows.push(["Receivable — " + c.name, c.phone, c.group_name ?? "", c.billed_paisa, c.paid_paisa, c.outstanding_paisa]);
  }
  for (const s of suppliers) {
    rows.push(["Payable — " + s.name, s.phone, "", s.billed_paisa, s.paid_paisa, s.outstanding_paisa]);
  }
  const receivable = customers.reduce((s, c) => s + c.outstanding_paisa, 0);
  const payable = suppliers.reduce((s, p) => s + p.outstanding_paisa, 0);
  return {
    title: "Receivable and Payable Report (A-05)",
    subtitle: `What customers owe the shop and what the shop owes suppliers, ${from} to ${to}. Billed/paid are the range's activity; outstanding is always all-time, so it reconciles with the ledgers. Net position: receivable minus payable.`,
    columns: [
      { key: "name", header: "Party" },
      { key: "phone", header: "Phone" },
      { key: "group_name", header: "Group" },
      { key: "billed_paisa", header: `Billed (${from} to ${to}) (Rs)`, format: "money" },
      { key: "paid_paisa", header: `Paid (${from} to ${to}) (Rs)`, format: "money" },
      { key: "outstanding_paisa", header: "Outstanding — All Time (Rs)", format: "money" },
    ],
    rows,
    totals: ["Net position (receivable - payable)", "", "", 0, 0, receivable - payable],
  };
}

// ---------------------------------------------------------------------------
// Candela C7 — the audit extras. Same rule as C6: each builder takes
// the rows its report route returns and produces the table the
// screen, the CSV, the PDF and the Excel file all share.
// ---------------------------------------------------------------------------

export interface BankDepositExportRow {
  date: string;
  bank_name: string;
  amount_paisa: number;
  /** "Bank bill" | "Split bill (bank part)" | "Drawer deposit". */
  source_label: string;
  customer_name: string | null;
  branch_name: string | null;
  note: string | null;
  counter_no: number;
  created_by_name: string | null;
}

export function bankDepositsExportTable(
  rows: readonly BankDepositExportRow[],
  from: string,
  to: string,
): ExportTable {
  const total = rows.reduce((s, r) => s + r.amount_paisa, 0);
  const cardTotal = rows.filter((r) => r.source_label.startsWith("Card")).reduce((s, r) => s + r.amount_paisa, 0);
  const bankTotal = total - cardTotal;
  return {
    title: "Bank Deposit Summary Report (A-21)",
    subtitle: `Card money (separate Card Bank) and bank money shown separately, ${from} to ${to}. A row with no bank recorded reads "Unassigned (no bank recorded)".`,
    columns: [
      { key: "date", header: "Day" },
      { key: "bank_name", header: "Bank" },
      { key: "source_label", header: "Type" },
      { key: "customer_name", header: "Customer" },
      { key: "branch_name", header: "Branch" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      { key: "counter_no", header: "Counter", format: "int" },
      { key: "created_by_name", header: "Recorded By" },
      { key: "note", header: "Note" },
    ],
    rows: [
      ...rows.map((r) => [
        r.date, r.bank_name, r.source_label, r.customer_name ?? "", r.branch_name ?? "",
        r.amount_paisa, r.counter_no, r.created_by_name ?? "", r.note ?? "",
      ]),
      ["", "", "Card total", "", "", cardTotal, null, "", ""],
      ["", "", "Bank total", "", "", bankTotal, null, "", ""],
    ],
    totals: ["Grand total (Card + Bank)", "", "", "", "", total, null, "", ""],
  };
}

export interface CustomerReceiptExportRow {
  date: string;
  customer_name: string;
  kind: string;
  amount_paisa: number;
  balance_paisa: number;
  note: string | null;
}

export function customerReceiptsExportTable(
  rows: readonly CustomerReceiptExportRow[],
  from: string,
  to: string,
  openingBalancePaisa: number,
): ExportTable {
  const billed = rows.reduce((s, r) => s + (r.kind === "credit_sale" ? r.amount_paisa : 0), 0);
  const received = rows.reduce((s, r) => s + (r.kind === "payment" ? -r.amount_paisa : 0), 0);
  const closing = rows.length > 0 ? rows[rows.length - 1].balance_paisa : openingBalancePaisa;
  return {
    title: "Date Wise Customer Receipt/Payment Report (A-09)",
    subtitle: `Credit-ledger entries, ${from} to ${to}. Opening outstanding before the range: Rs ${(openingBalancePaisa / 100).toFixed(2)}. Billed ${billed} paisa, received ${received} paisa in the range; the running balance after the last row is the outstanding at the end of the range.`,
    columns: [
      { key: "date", header: "Day" },
      { key: "customer_name", header: "Customer" },
      { key: "kind", header: "Type" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      { key: "balance_paisa", header: "Balance (Rs)", format: "money" },
      { key: "note", header: "Note" },
    ],
    rows: rows.map((r) => [
      r.date, r.customer_name, r.kind, r.amount_paisa, r.balance_paisa, r.note ?? "",
    ]),
    totals: ["Total", "", "", closing - openingBalancePaisa, closing, ""],
  };
}

export interface SupplierPaymentExportRow {
  date: string;
  supplier_name: string;
  amount_paisa: number;
  note: string | null;
  created_by_name: string | null;
}

export function supplierPaymentsExportTable(
  rows: readonly SupplierPaymentExportRow[],
  from: string,
  to: string,
): ExportTable {
  const total = rows.reduce((s, r) => s + r.amount_paisa, 0);
  return {
    title: "Date Wise Supplier Payments Report (A-10)",
    subtitle: `Money paid to suppliers, ${from} to ${to}. Purchases are not here — a received GRN is the purchase truth and lives on the purchases report.`,
    columns: [
      { key: "date", header: "Day" },
      { key: "supplier_name", header: "Supplier" },
      { key: "amount_paisa", header: "Paid (Rs)", format: "money" },
      { key: "created_by_name", header: "Recorded By" },
      { key: "note", header: "Note" },
    ],
    rows: rows.map((r) => [
      r.date, r.supplier_name, r.amount_paisa, r.created_by_name ?? "", r.note ?? "",
    ]),
    totals: ["Total", "", total, "", ""],
  };
}

export interface CashPositionExportRow {
  date: string;
  float_paisa: number;
  cash_sales_paisa: number;
  split_cash_paisa: number;
  customer_receipts_paisa: number;
  receiving_cash_paisa?: number;
  cash_refunds_paisa: number;
  supplier_payments_paisa: number;
  expenses_paisa: number;
  owner_cash_out_paisa?: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  expected_closing_paisa: number;
  counted_cash_paisa: number | null;
  variance_paisa: number | null;
}

export function cashPositionExportTable(
  rows: readonly CashPositionExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: CashPositionExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  return {
    title: "Daily Cash Position Report (A-23)",
    subtitle: `Cash that should be in the drawer at the end of each day, ${from} to ${to}. Expected closing = float + cash sales + split cash legs + customer receipts + cash receiving − cash refunds − supplier payments − expenses − cash paid to Head Office − safe drops − bank deposits. The totals row sums the flows; the closing, counted and variance totals are the last day's values.`,
    columns: [
      { key: "date", header: "Day" },
      { key: "float_paisa", header: "Float (Rs)", format: "money" },
      { key: "cash_sales_paisa", header: "Cash Sales — Cash+ (Rs)", format: "money" },
      { key: "split_cash_paisa", header: "Split Cash Legs — Cash+ (Rs)", format: "money" },
      { key: "customer_receipts_paisa", header: "Customer Receipts — Cash+ (Rs)", format: "money" },
      { key: "receiving_cash_paisa", header: "Receiving — Cash+ (Rs)", format: "money" },
      { key: "cash_refunds_paisa", header: "Cash Refunds — Cash- (Rs)", format: "money" },
      { key: "supplier_payments_paisa", header: "Supplier Payments — Cash- (Rs)", format: "money" },
      { key: "expenses_paisa", header: "Expenses — Cash- (Rs)", format: "money" },
      { key: "owner_cash_out_paisa", header: "Head Office Paid — Cash- (Rs)", format: "money" },
      { key: "safe_drops_paisa", header: "Safe Drops — Cash- (Rs)", format: "money" },
      { key: "bank_deposits_paisa", header: "Bank Deposits — Cash- (Rs)", format: "money" },
      { key: "expected_closing_paisa", header: "Expected Closing (Rs)", format: "money" },
      { key: "counted_cash_paisa", header: "Counted (Rs)", format: "money" },
      { key: "variance_paisa", header: "Variance (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.date, r.float_paisa, r.cash_sales_paisa, r.split_cash_paisa, r.customer_receipts_paisa,
      r.receiving_cash_paisa ?? 0,
      r.cash_refunds_paisa, r.supplier_payments_paisa, r.expenses_paisa,
      r.owner_cash_out_paisa ?? 0,
      r.safe_drops_paisa,
      r.bank_deposits_paisa, r.expected_closing_paisa,
      r.counted_cash_paisa ?? null, r.variance_paisa ?? null,
    ]),
    totals: [
      "Total", last?.float_paisa ?? 0, sum((r) => r.cash_sales_paisa), sum((r) => r.split_cash_paisa),
      sum((r) => r.customer_receipts_paisa), sum((r) => r.receiving_cash_paisa ?? 0), sum((r) => r.cash_refunds_paisa),
      sum((r) => r.supplier_payments_paisa), sum((r) => r.expenses_paisa),
      sum((r) => r.owner_cash_out_paisa ?? 0),
      sum((r) => r.safe_drops_paisa), sum((r) => r.bank_deposits_paisa),
      last?.expected_closing_paisa ?? 0, last?.counted_cash_paisa ?? null, last?.variance_paisa ?? null,
    ],
  };
}

export interface ProductProfitExportRow {
  name: string;
  sku: string;
  unit: string;
  qty_sold: number;
  gross_paisa: number;
  discount_paisa: number;
  returns_paisa: number;
  net_revenue_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
}

export interface AccountLedgerExportRow {
  account_id: string;
  code: string;
  name: string;
  type: string;
  opening_paisa: number;
  debit_paisa: number;
  credit_paisa: number;
  closing_paisa: number;
}

export interface AccountLedgerLineExportRow {
  entry_date: string;
  source: string;
  source_ref: string | null;
  memo: string | null;
  debit_paisa: number;
  credit_paisa: number;
  balance_paisa: number;
}

// Account Ledger Report (Nimbus A-05 parity, owner Dec 7, 2026).
// Without a picked account the file is the per-account summary
// (opening / period debit / credit / closing); with one picked
// account it is that account's entry lines with running balance.
export function accountLedgerExportTable(
  accounts: readonly AccountLedgerExportRow[],
  lines: readonly AccountLedgerLineExportRow[],
  from: string,
  to: string,
): ExportTable {
  if (lines.length > 0) {
    return {
      title: "Account Ledger Report",
      subtitle: `Entry lines ${from} to ${to}. Balances are signed by account type: debit-normal accounts (asset, expense) show Dr − Cr; credit-normal accounts (liability, income, equity) show Cr − Dr.`,
      columns: [
        { key: "entry_date", header: "Date" },
        { key: "source", header: "Source" },
        { key: "source_ref", header: "Reference" },
        { key: "memo", header: "Memo" },
        { key: "debit_paisa", header: "Debit (Rs)", format: "money" },
        { key: "credit_paisa", header: "Credit (Rs)", format: "money" },
        { key: "balance_paisa", header: "Balance (Rs)", format: "money" },
      ],
      rows: lines.map((l) => [
        l.entry_date,
        l.source,
        l.source_ref ?? "",
        l.memo ?? "",
        l.debit_paisa,
        l.credit_paisa,
        l.balance_paisa,
      ]),
      totals: [
        "",
        "",
        "",
        "Total",
        lines.reduce((s, l) => s + l.debit_paisa, 0),
        lines.reduce((s, l) => s + l.credit_paisa, 0),
        "",
      ],
    };
  }
  const sum = (f: (r: AccountLedgerExportRow) => number) =>
    accounts.reduce((s, r) => s + f(r), 0);
  return {
    title: "Account Ledger Report",
    subtitle: `Every accounting account ${from} to ${to} — opening balance, period debits and credits, closing balance. Read from the accounting journal, the same postings the income statement (A-01) is built from.`,
    columns: [
      { key: "code", header: "Code" },
      { key: "name", header: "Account" },
      { key: "type", header: "Type" },
      { key: "opening_paisa", header: "Opening (Rs)", format: "money" },
      { key: "debit_paisa", header: "Debit (Rs)", format: "money" },
      { key: "credit_paisa", header: "Credit (Rs)", format: "money" },
      { key: "closing_paisa", header: "Closing (Rs)", format: "money" },
    ],
    rows: accounts.map((r) => [
      r.code,
      r.name,
      r.type,
      r.opening_paisa,
      r.debit_paisa,
      r.credit_paisa,
      r.closing_paisa,
    ]),
    totals: [
      "",
      "Total",
      "",
      sum((r) => r.opening_paisa),
      sum((r) => r.debit_paisa),
      sum((r) => r.credit_paisa),
      sum((r) => r.closing_paisa),
    ],
  };
}

export interface BillProfitExportRow {
  bill_ref: string;
  created_at: string;
  customer_name: string | null;
  cashier_name: string | null;
  branch_name: string | null;
  items_count: number;
  gross_paisa: number;
  item_discount_paisa: number;
  receipt_discount_paisa: number;
  returns_paisa: number;
  net_sale_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
  payment_label: string;
  status_label: string;
}

export interface BillProfitExportTotals {
  bills: number;
  items_count: number;
  gross_paisa: number;
  discount_paisa: number;
  returns_paisa: number;
  net_sale_paisa: number;
  net_cogs_paisa: number;
  gross_profit_paisa: number;
  margin_percent: number | null;
}

/** Bill Wise Gross Profit (owner Dec 9, 2026) — the same rows and
 *  totals the report screen shows. Void bills (when included)
 *  are marked and stay out of the totals. */
export function billProfitExportTable(
  rows: readonly BillProfitExportRow[],
  totals: BillProfitExportTotals,
  from: string,
  to: string,
): ExportTable {
  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  return {
    title: "Bill Wise Gross Profit",
    subtitle: `Gross profit on every bill (invoice), ${from} to ${to}. Net sale is gross minus every discount and returns; COGS is actual batch cost net of returned batches; gross profit is net sale minus COGS. Void bills never count in totals.`,
    columns: [
      { key: "bill_ref", header: "Bill / Invoice No." },
      { key: "created_at", header: "Date & Time" },
      { key: "customer_name", header: "Customer" },
      { key: "cashier_name", header: "Cashier" },
      { key: "branch_name", header: "Branch" },
      { key: "items_count", header: "Items", format: "qty" },
      { key: "gross_paisa", header: "Gross (Rs)", format: "money" },
      { key: "item_discount_paisa", header: "Item Discount (Rs)", format: "money" },
      { key: "receipt_discount_paisa", header: "Receipt Discount (Rs)", format: "money" },
      { key: "returns_paisa", header: "Returns (Rs)", format: "money" },
      { key: "net_sale_paisa", header: "Net Sale (Rs)", format: "money" },
      { key: "net_cogs_paisa", header: "COGS (Rs)", format: "money" },
      { key: "gross_profit_paisa", header: "Gross Profit (Rs)", format: "money" },
      { key: "margin_percent", header: "Margin %" },
      { key: "payment_label", header: "Payment" },
      { key: "status_label", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.bill_ref,
      dateTime(r.created_at),
      r.customer_name ?? "Walking Customer",
      r.cashier_name ?? "",
      r.branch_name ?? "",
      r.items_count,
      r.gross_paisa,
      r.item_discount_paisa,
      r.receipt_discount_paisa,
      r.returns_paisa,
      r.net_sale_paisa,
      r.net_cogs_paisa,
      r.gross_profit_paisa,
      r.margin_percent === null ? "—" : `${r.margin_percent}%`,
      r.payment_label,
      r.status_label,
    ]),
    totals: [
      `Total — ${totals.bills} ${totals.bills === 1 ? "bill" : "bills"}`,
      "",
      "",
      "",
      "",
      totals.items_count,
      totals.gross_paisa,
      "",
      totals.discount_paisa,
      totals.returns_paisa,
      totals.net_sale_paisa,
      totals.net_cogs_paisa,
      totals.gross_profit_paisa,
      totals.margin_percent === null ? "—" : `${totals.margin_percent}%`,
      "",
      "",
    ],
  };
}

export function productProfitExportTable(
  rows: readonly ProductProfitExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: ProductProfitExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const netRevenue = sum((r) => r.net_revenue_paisa);
  const profit = sum((r) => r.gross_profit_paisa);
  return {
    title: "Product Profit / Margin (G)",
    subtitle: `Per-product profit, ${from} to ${to}. Revenue is net of the bill discount allocated to the product and of returns; COGS is at actual batch cost, net of returned batches. Totals tie to the income statement (A-01) when sales tax and receipt adjustments are 0 — both are bill-level, never product-level.`,
    columns: [
      { key: "name", header: "Product" },
      { key: "sku", header: "SKU" },
      { key: "unit", header: "Unit" },
      { key: "qty_sold", header: "Qty Sold", format: "qty" },
      { key: "gross_paisa", header: "Gross (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
      { key: "returns_paisa", header: "Returns (Rs)", format: "money" },
      { key: "net_revenue_paisa", header: "Net Revenue (Rs)", format: "money" },
      { key: "net_cogs_paisa", header: "COGS (Rs)", format: "money" },
      { key: "gross_profit_paisa", header: "Gross Profit (Rs)", format: "money" },
      { key: "margin_percent", header: "Margin %" },
    ],
    rows: rows.map((r) => [
      r.name, r.sku, r.unit, r.qty_sold, r.gross_paisa, r.discount_paisa, r.returns_paisa,
      r.net_revenue_paisa, r.net_cogs_paisa, r.gross_profit_paisa,
      r.margin_percent === null ? "—" : `${r.margin_percent}%`,
    ]),
    totals: [
      "Total", "", "", sum((r) => r.qty_sold), sum((r) => r.gross_paisa),
      sum((r) => r.discount_paisa), sum((r) => r.returns_paisa), netRevenue,
      sum((r) => r.net_cogs_paisa), profit,
      netRevenue > 0 ? `${Math.round((profit / netRevenue) * 1000) / 10}%` : "—",
    ],
  };
}

export interface CustomerSalesExportRow {
  customer_name: string;
  is_walk_in: boolean;
  visits: number;
  total_spent_paisa: number;
  avg_bill_paisa: number;
  first_visit: string;
  last_visit: string;
}

export function customerSalesExportTable(
  rows: readonly CustomerSalesExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: CustomerSalesExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const visits = sum((r) => r.visits);
  const spent = sum((r) => r.total_spent_paisa);
  return {
    title: "Customer Sales / Visit Analysis (H)",
    subtitle: `Per-customer sales in ${from} to ${to}. Visits are completed bills (one bill is one visit); spent is bill totals net of returns; the average bill is spent / visits. Bills with no customer attached are one "Walking Customer" row, so the totals tie to the completed sales in the range.`,
    columns: [
      { key: "customer_name", header: "Customer" },
      { key: "visits", header: "Visits (Bills)", format: "qty" },
      { key: "total_spent_paisa", header: "Total Spent (Rs)", format: "money" },
      { key: "avg_bill_paisa", header: "Avg Bill (Rs)", format: "money" },
      { key: "first_visit", header: "First Visit" },
      { key: "last_visit", header: "Last Visit" },
    ],
    rows: rows.map((r) => [
      r.is_walk_in ? "Walking Customer" : r.customer_name,
      r.visits,
      r.total_spent_paisa,
      r.avg_bill_paisa,
      r.first_visit,
      r.last_visit,
    ]),
    totals: [
      "Total",
      visits,
      spent,
      visits > 0 ? Math.round(spent / visits) : 0,
      "",
      "",
    ],
  };
}

export interface SalespersonSalesExportRow {
  salesperson_name: string;
  salesperson_code: string | null;
  is_none: boolean;
  bills: number;
  lines: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  net_paisa: number;
}

export function salespersonSalesExportTable(
  rows: readonly SalespersonSalesExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: SalespersonSalesExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    title: "Sales by Salesperson (C-11)",
    subtitle: `Per-salesperson sales in ${from} to ${to}. A line belongs to its own salesperson (SP Code) when it has one, else to the bill's salesperson; lines with neither are one "No salesperson" row. Gross is the line total plus its line discount; bill-level discount and tax are not spread. A bill split across two salespersons counts once in each row, so Bills can sum above the distinct-bill total.`,
    columns: [
      { key: "salesperson_code", header: "SP Code" },
      { key: "salesperson_name", header: "Salesperson" },
      { key: "bills", header: "Bills", format: "qty" },
      { key: "lines", header: "Lines", format: "qty" },
      { key: "qty", header: "Qty Sold", format: "qty" },
      { key: "gross_paisa", header: "Gross (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
      { key: "net_paisa", header: "Net (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.salesperson_code ?? "",
      r.is_none ? "No salesperson" : r.salesperson_name,
      r.bills,
      r.lines,
      r.qty,
      r.gross_paisa,
      r.discount_paisa,
      r.net_paisa,
    ]),
    totals: [
      "",
      "Total",
      sum((r) => r.bills),
      sum((r) => r.lines),
      sum((r) => r.qty),
      sum((r) => r.gross_paisa),
      sum((r) => r.discount_paisa),
      sum((r) => r.net_paisa),
    ],
  };
}

export interface AuditTrailExportRow {
  created_at: string;
  actor_name: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: string;
}

export function auditTrailExportTable(
  rows: readonly AuditTrailExportRow[],
  from: string,
  to: string,
  total: number,
): ExportTable {
  return {
    title: "Audit Trail (B)",
    subtitle: `Sensitive actions recorded for this shop, ${from} to ${to}. Showing ${rows.length} of ${total} matching rows (latest first, capped at 500).`,
    columns: [
      { key: "created_at", header: "Date/Time" },
      { key: "actor_name", header: "Actor" },
      { key: "action", header: "Action" },
      { key: "entity_type", header: "Entity" },
      { key: "entity_id", header: "Entity ID" },
      { key: "details", header: "Details" },
    ],
    rows: rows.map((r) => [
      r.created_at, r.actor_name ?? "System", r.action, r.entity_type ?? "", r.entity_id ?? "", r.details,
    ]),
  };
}

// ---------------------------------------------------------------------------
// Price change history (owner Dec 8, 2026): the same rows the report
// screen shows — old vs new side by side — so the file can never
// disagree with the screen.
// ---------------------------------------------------------------------------

export interface PriceHistoryExportRow {
  created_at: string;
  sku: string;
  name: string;
  change: string;
  old_price: string;
  new_price: string;
  change_amount: string;
  actor_name: string | null;
  source: string;
}

export function priceChangeHistoryExportTable(
  rows: readonly PriceHistoryExportRow[],
  from: string,
  to: string,
  total: number,
): ExportTable {
  return {
    title: "Price Change History (B)",
    subtitle: `Price changes for this shop, ${from} to ${to}. Showing ${rows.length} of ${total} changes (latest first, capped at 500).`,
    columns: [
      { key: "created_at", header: "Date/Time" },
      { key: "sku", header: "SKU" },
      { key: "name", header: "Item" },
      { key: "change", header: "Change" },
      { key: "old_price", header: "Old Price" },
      { key: "new_price", header: "New Price" },
      { key: "change_amount", header: "Change" },
      { key: "actor_name", header: "Changed By" },
      { key: "source", header: "Source" },
    ],
    rows: rows.map((r) => [
      r.created_at, r.sku, r.name, r.change, r.old_price, r.new_price, r.change_amount,
      r.actor_name ?? "System", r.source,
    ]),
  };
}

// ---------------------------------------------------------------------------
// Deleted / Edited Bill Audit (owner Dec 9, 2026): the same rows
// the report screen shows, so the file can never disagree with it.
// ---------------------------------------------------------------------------

export function billAuditExportTable(
  rows: readonly BillAuditRow[],
  totals: BillAuditTotals,
  from: string,
  to: string,
): ExportTable {
  const dateTime = (iso: string | null) =>
    iso === null
      ? "—"
      : new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Karachi",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }).format(new Date(iso));
  const money = (paisa: number | null) =>
    paisa === null ? "—" : `Rs ${paisaToRupeesText(paisa)}`;
  return {
    title: "Deleted / Edited Bill Audit (B)",
    subtitle: `Every voided, deleted, edited or return-adjusted bill, ${from} to ${to} (by the date it was changed). ${totals.rows} changes: ${totals.voided_count} voided (${money(totals.voided_paisa)}), ${totals.return_count} return-adjusted (${money(totals.return_paisa)}), ${totals.deleted_count} deleted, ${totals.edited_count} edited. Bills are never edited or deleted after completion here — a wrong bill is voided or returned, so every change stays on record.`,
    columns: [
      { key: "bill_ref", header: "Bill / Invoice No." },
      { key: "type", header: "Type" },
      { key: "bill_at", header: "Bill Date & Time" },
      { key: "changed_at", header: "Changed Date & Time" },
      { key: "cashier_name", header: "Cashier (made the bill)" },
      { key: "actor_name", header: "Changed By" },
      { key: "approver_name", header: "Approved By (PIN)" },
      { key: "customer_name", header: "Customer" },
      { key: "branch_name", header: "Branch" },
      { key: "items_count", header: "Items" },
      { key: "before_paisa", header: "Before (Rs)" },
      { key: "after_paisa", header: "After (Rs)" },
      { key: "difference_paisa", header: "Difference (Rs)" },
      { key: "reason", header: "Reason" },
      { key: "change_summary", header: "What Changed" },
      { key: "payment_label", header: "Payment" },
    ],
    rows: rows.map((r) => [
      r.bill_ref,
      BILL_AUDIT_TYPE_LABELS[r.type],
      dateTime(r.bill_at),
      dateTime(r.changed_at),
      r.cashier_name ?? "—",
      r.actor_name ?? "Not recorded",
      r.approver_name ?? "—",
      r.customer_name ?? "Walking Customer",
      r.branch_name ?? "—",
      r.items_count ?? "—",
      money(r.before_paisa),
      money(r.after_paisa),
      r.difference_paisa === null
        ? "—"
        : r.difference_paisa === 0
          ? "Rs 0.00"
          : `${r.difference_paisa > 0 ? "+" : "−"}Rs ${paisaToRupeesText(Math.abs(r.difference_paisa))}`,
      r.reason ?? "—",
      r.change_summary,
      r.payment_label ?? "—",
    ]),
  };
}

// ---------------------------------------------------------------------------
// FBR / PRA invoice-wise sales tax reports (owner Dec 9, 2026,
// Nimbus copy 5/5): the same rows the report screen shows, from
// the tax stored on each bill. The subtitle carries the honest
// not-connected status — this file was not submitted anywhere.
// ---------------------------------------------------------------------------

export function taxReportExportTable(
  authority: TaxReportAuthority,
  rows: readonly TaxReportRow[],
  totals: TaxReportTotals,
  from: string,
  to: string,
): ExportTable {
  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  const money = (paisa: number) => `Rs ${paisaToRupeesText(paisa)}`;
  return {
    title: TAX_REPORT_TITLES[authority],
    subtitle:
      `${from} to ${to}. ${TAX_NOT_CONNECTED_PILL}. ${TAX_REPORT_NOTES[authority]} ` +
      `${totals.bills} bills (${totals.taxed_bills} taxed, ${totals.untaxed_bills} with no tax): ` +
      `taxable value ${money(totals.taxable_paisa)}, tax ${money(totals.tax_paisa)}, total ${money(totals.total_paisa)}.`,
    columns: [
      { key: "invoice_no", header: "Invoice No. (shop bill)" },
      { key: "invoice_at", header: "Invoice Date & Time" },
      { key: "buyer_name", header: "Buyer" },
      { key: "buyer_tax_id", header: "Buyer NTN / CNIC" },
      { key: "branch_name", header: "Branch" },
      { key: "cashier_name", header: "Cashier" },
      { key: "taxable_paisa", header: "Taxable Value (Rs)" },
      { key: "tax_rate_percent", header: "GST Rate %" },
      { key: "tax_paisa", header: "GST Amount (Rs)" },
      { key: "total_paisa", header: "Total (Rs)" },
      { key: "payment_label", header: "Payment Type" },
    ],
    rows: rows.map((r) => [
      r.invoice_no,
      dateTime(r.invoice_at),
      r.buyer_name ?? "Walking Customer",
      r.buyer_tax_id ?? "Not captured",
      r.branch_name ?? "—",
      r.cashier_name ?? "—",
      money(r.taxable_paisa),
      r.tax_paisa > 0 ? `${r.tax_rate_percent}%${r.tax_inclusive ? " (incl.)" : ""}` : "—",
      money(r.tax_paisa),
      money(r.total_paisa),
      r.payment_label,
    ]),
    totals: [
      `Total — ${totals.bills} bills`,
      "",
      "",
      "",
      "",
      "",
      money(totals.taxable_paisa),
      "",
      money(totals.tax_paisa),
      money(totals.total_paisa),
      "",
    ],
  };
}

// ---------------------------------------------------------------------------
// DoE Train B — the Retail Dashboard export + the per-branch
// supplier payables export. Same rule as C6/C7: each builder takes
// the rows its report route returns and produces the table the
// screen, the CSV, the PDF and the Excel file all share.
// ---------------------------------------------------------------------------

export interface DashboardExportBranchRow {
  branch_id: string | null;
  branch_name: string | null;
  bills: number;
  total_paisa: number;
  cash_paisa: number;
}

export interface DashboardExportRecentSale {
  id: string;
  created_at: string;
  branch_name: string | null;
  counter_no: number;
  cashier_name: string | null;
  payment_method: string;
  split_legs?: SplitLeg[] | null;
  total_paisa: number;
}

export interface DashboardExportInput {
  date: string;
  branch_label: string;
  today_bills: number;
  today_total_paisa: number;
  today_gross_paisa: number;
  today_discount_paisa: number;
  today_cash_paisa: number;
  today_card_paisa: number;
  today_credit_paisa: number;
  today_split_paisa: number;
  gross_profit_estimate_paisa: number | null;
  month_total_sale_paisa: number;
  month_total_profit_estimate_paisa: number | null;
  month_total_expense_paisa: number;
  customers_to_get_paisa: number;
  suppliers_to_give_paisa: number;
  stock_value_paisa: number | null;
  credit_outstanding_paisa: number;
  by_branch: readonly DashboardExportBranchRow[];
  recent_sales: readonly DashboardExportRecentSale[];
}

/**
 * The dashboard as a file: today's summary, this month's Xona
 * figures, the balances and the per-branch + recent-sales tables
 * the screen shows — one flat table with a Section column, so the
 * CSV, PDF and Excel all carry the same rows in the same order.
 * Profit is the gross-profit ESTIMATE everywhere (sales minus
 * sold lines at current product cost), as on the screen.
 */
export function dashboardExportTable(input: DashboardExportInput): ExportTable {
  const rows: unknown[][] = [
    ["Today's summary", "Total sales", input.today_bills, input.today_total_paisa],
    ["Today's summary", "Gross profit (estimate)", "", input.gross_profit_estimate_paisa ?? ""],
    ["Today's summary", "Gross sales", "", input.today_gross_paisa],
    ["Today's summary", "Discount", "", input.today_discount_paisa],
    ["Today's summary", "Cash", "", input.today_cash_paisa],
    ["Today's summary", "Card", "", input.today_card_paisa],
    ["Today's summary", "Credit", "", input.today_credit_paisa],
    ["Today's summary", "Split bills (in Cash/Card/Credit above)", "", input.today_split_paisa],
    ["This month", "Total sale", "", input.month_total_sale_paisa],
    ["This month", "Total profit (estimate)", "", input.month_total_profit_estimate_paisa ?? ""],
    ["This month", "Total expense", "", input.month_total_expense_paisa],
    ["Balances", "Customers to get", "", input.customers_to_get_paisa],
    ["Balances", "Payable", "", input.suppliers_to_give_paisa],
    ["Balances", "Stock value (at cost)", "", input.stock_value_paisa ?? ""],
    ["Balances", "Credit outstanding", "", input.credit_outstanding_paisa],
  ];
  for (const b of input.by_branch) {
    rows.push([
      "Today · Per branch",
      b.branch_name ?? "Unknown branch",
      b.bills,
      b.total_paisa,
    ]);
  }
  for (const s of input.recent_sales) {
    rows.push([
      "Recent sales",
      `#${s.id.slice(0, 8)} · ${s.branch_name ?? "Unknown branch"} · Counter ${s.counter_no} · ${s.cashier_name ?? "—"} · ${saleMethodDisplay(s.payment_method, s.split_legs, formatPaisa)} · ${s.created_at}`,
      1,
      s.total_paisa,
    ]);
  }
  return {
    title: "Retail Dashboard",
    subtitle: `Today's money, this month's figures and balances for ${input.branch_label}, ${input.date}. Same figures as the Retail Dashboard screen — profit is the gross-profit estimate (sales minus sold lines at current product cost).`,
    columns: [
      { key: "section", header: "Section" },
      { key: "item", header: "Item" },
      { key: "bills", header: "Bills", format: "int" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
    ],
    rows,
    totals: ["Today's total", "", input.today_bills, input.today_total_paisa],
  };
}

export interface SupplierPayablesExportBranch {
  branch_id: string;
  branch_name: string;
  suppliers: readonly {
    id: string;
    name: string;
    phone: string;
    payable_paisa: number;
  }[];
  total_payable_paisa: number;
}

/**
 * Per-branch supplier payables (177) as a file: one row per
 * supplier per branch, with the branch in the row — the same
 * table the Reports section shows, so the file can never
 * disagree with the screen. A negative payable is money the
 * supplier owes the shop and stays negative.
 */
export function supplierPayablesExportTable(
  branches: readonly SupplierPayablesExportBranch[],
  consolidatedTotalPaisa: number,
  unattributedPaisa: number,
): ExportTable {
  const rows: unknown[][] = [];
  for (const b of branches) {
    for (const s of b.suppliers) {
      rows.push([b.branch_name, s.name, s.phone, s.payable_paisa]);
    }
  }
  const branchesTotal = branches.reduce((s, b) => s + b.total_payable_paisa, 0);
  return {
    title: "Supplier Payables by Branch",
    subtitle: `What the shop owes each supplier, per branch (exact per-branch payable, migration 177). Branches total Rs ${(branchesTotal / 100).toLocaleString("en-PK")} · Consolidated Rs ${(consolidatedTotalPaisa / 100).toLocaleString("en-PK")}${unattributedPaisa !== 0 ? ` · Unattributed (legacy rows, no branch) Rs ${(unattributedPaisa / 100).toLocaleString("en-PK")}` : ""}.`,
    columns: [
      { key: "branch_name", header: "Branch" },
      { key: "supplier_name", header: "Supplier" },
      { key: "phone", header: "Phone" },
      { key: "payable_paisa", header: "Payable (Rs)", format: "money" },
    ],
    rows,
    totals: ["Branches total", "", "", branchesTotal],
  };
}

export interface DiscountedItemExportRow {
  sale_date: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  gross_paisa: number;
  discount_paisa: number;
  line_total_paisa: number;
  cashier_name: string;
  scheme_name?: string | null;
}

// Return Items Report (owner Dec 3, 2026) — same rows as the
// Return Items Report section: every returned item line from all
// return sources (bill / exchange / manual / bill line).
export interface ReturnItemExportRow {
  return_date: string;
  return_no: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  rate_paisa: number;
  amount_paisa: number;
  customer_name: string;
  return_type_label: string;
  reason: string;
}

export function returnItemsExportTable(
  rows: readonly ReturnItemExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: ReturnItemExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    title: "Return Items Report",
    subtitle: `Every item returned by customers in ${from} to ${to} — bill returns, returns on a new bill (exchange), manual returns without a bill, and return lines on bills.`,
    columns: [
      { key: "return_date", header: "Date" },
      { key: "return_no", header: "Return #" },
      { key: "product_name", header: "Item" },
      { key: "unit_name", header: "Unit" },
      { key: "qty", header: "Qty Returned", format: "qty" },
      { key: "rate_paisa", header: "Rate (Rs)", format: "money" },
      { key: "amount_paisa", header: "Amount Returned (Rs)", format: "money" },
      { key: "customer_name", header: "Customer" },
      { key: "return_type_label", header: "Type" },
      { key: "reason", header: "Reason" },
    ],
    rows: rows.map((r) => [
      r.return_date,
      r.return_no,
      r.product_name,
      r.unit_name ?? "",
      r.qty,
      r.rate_paisa,
      r.amount_paisa,
      r.customer_name,
      r.return_type_label,
      r.reason,
    ]),
    totals: [
      "",
      "Total",
      "",
      "",
      sum((r) => r.qty),
      "",
      sum((r) => r.amount_paisa),
      "",
      "",
      "",
    ],
  };
}

/** Discounted Items Detail (190, Candela completion T7 —
 *  Candela J23): every completed sale line in the range whose
 *  stored per-line discount is above zero. Gross is the line
 *  total plus its discount; bill-level discounts are not
 *  spread. */

// Audit Stock Report (owner Dec 8, 2026) — same rows as the Audit
// Stock Report section: every counted audit line in the range,
// with the variance and its amount (loss RED, gain GREEN on the
// screen; the file carries the signed variance).
export interface AuditExportRow {
  audit_date: string;
  counted_by: string;
  branch_name: string;
  sku: string;
  product_name: string;
  expected_qty: number;
  counted_qty: number;
  variance_qty: number;
  value_paisa: number;
  /** 'audit' | 'full' | 'cycle' (owner Dec 12, 2026 — one report). */
  count_type: string;
  /** True when this line's variance was applied to stock. */
  applied: boolean;
}

export function auditExportTable(
  rows: readonly AuditExportRow[],
  from: string,
  to: string,
): ExportTable {
  const loss = rows.filter((r) => r.variance_qty < 0);
  const gain = rows.filter((r) => r.variance_qty > 0);
  return {
    title: "Audit Stock Report",
    subtitle: `Physical stock audits from ${from} to ${to} — counted vs system stock, variance qty and amount. Negative variance is stock missing (loss); positive variance is stock found (gain).`,
    columns: [
      { key: "audit_date", header: "Audit Date" },
      { key: "counted_by", header: "Counted By" },
      { key: "branch_name", header: "Branch" },
      { key: "count_type", header: "Type" },
      { key: "sku", header: "Barcode / SKU" },
      { key: "product_name", header: "Item" },
      { key: "expected_qty", header: "System Stock", format: "qty" },
      { key: "counted_qty", header: "Physical Count", format: "qty" },
      { key: "variance_qty", header: "Variance Qty", format: "qty" },
      { key: "value_paisa", header: "Variance Amount (Rs)", format: "money" },
      { key: "applied", header: "Status" },
    ],
    rows: rows.map((r) => [
      r.audit_date,
      r.counted_by,
      r.branch_name,
      r.count_type === "audit" ? "Audit" : r.count_type === "cycle" ? "Cycle count" : "Full count",
      r.sku,
      r.product_name,
      r.expected_qty,
      r.counted_qty,
      r.variance_qty,
      r.value_paisa,
      r.applied ? "Applied" : "Pending",
    ]),
    totals: [
      "",
      "Total",
      "",
      "",
      "",
      "",
      rows.reduce((s, r) => s + r.expected_qty, 0),
      rows.reduce((s, r) => s + r.counted_qty, 0),
      rows.reduce((s, r) => s + r.variance_qty, 0),
      rows.reduce((s, r) => s + (r.variance_qty < 0 ? -r.value_paisa : r.value_paisa), 0),
      "",
    ],
  };
}
export function discountedItemsExportTable(
  rows: readonly DiscountedItemExportRow[],
  from: string,
  to: string,
): ExportTable {
  const sum = (f: (r: DiscountedItemExportRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    title: "Discounted Items Detail (J23)",
    subtitle: `Bill lines sold below their rate in ${from} to ${to}. Gross is the line total plus its line discount; bill-level discount and tax are not spread.`,
    columns: [
      { key: "sale_date", header: "Date" },
      { key: "product_name", header: "Product" },
      { key: "unit_name", header: "Unit" },
      { key: "qty", header: "Qty", format: "qty" },
      { key: "unit_price_paisa", header: "Rate (Rs)", format: "money" },
      { key: "gross_paisa", header: "Gross (Rs)", format: "money" },
      { key: "discount_paisa", header: "Discount (Rs)", format: "money" },
      { key: "line_total_paisa", header: "Net (Rs)", format: "money" },
      { key: "scheme_name", header: "Scheme" },
      { key: "cashier_name", header: "Cashier" },
    ],
    rows: rows.map((r) => [
      r.sale_date,
      r.product_name,
      r.unit_name ?? "",
      r.qty,
      r.unit_price_paisa,
      r.gross_paisa,
      r.discount_paisa,
      r.line_total_paisa,
      r.scheme_name ?? "",
      r.cashier_name,
    ]),
    totals: [
      "",
      "Total",
      "",
      sum((r) => r.qty),
      "",
      sum((r) => r.gross_paisa),
      sum((r) => r.discount_paisa),
      sum((r) => r.line_total_paisa),
      "",
      "",
    ],
  };
}

// ---------------------------------------------------------------------------
// Customers + Suppliers directory exports (owner Dec 7, 2026:
// Nimbus-style filters on the directory screens, download = the
// filtered screen). The route builds these from the SAME rows the
// screens read (profiles + live outstanding / payable), after the
// SAME filters, so the file can never disagree with the screen.
// ---------------------------------------------------------------------------

export interface DirectoryCustomerExportRow {
  name: string;
  phone: string;
  phone2: string | null;
  email: string | null;
  address: string | null;
  group_name: string | null;
  customer_type_name: string | null;
  customer_type: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  over_limit: boolean;
  card_no: string | null;
  added_on: string;
}

export function customersExportTable(rows: readonly DirectoryCustomerExportRow[]): ExportTable {
  return {
    title: "Customers",
    columns: [
      { key: "name", header: "Customer" },
      { key: "phone", header: "Phone" },
      { key: "phone2", header: "Second Phone" },
      { key: "email", header: "Email" },
      { key: "address", header: "Address" },
      { key: "group_name", header: "Group" },
      { key: "customer_type_name", header: "Customer Type" },
      { key: "customer_type", header: "Rate Type" },
      { key: "credit_limit_paisa", header: "Credit Limit (Rs)", format: "money" },
      { key: "outstanding_paisa", header: "Outstanding (Rs)", format: "money" },
      { key: "over_limit", header: "Over Limit" },
      { key: "card_no", header: "Card No." },
      { key: "added_on", header: "Added On" },
    ],
    rows: rows.map((r) => [
      r.name, r.phone, r.phone2 ?? "", r.email ?? "", r.address ?? "",
      r.group_name ?? "", r.customer_type_name ?? "", r.customer_type,
      r.credit_limit_paisa, r.outstanding_paisa, r.over_limit ? "Yes" : "No",
      r.card_no ?? "", r.added_on,
    ]),
  };
}

export interface DirectorySupplierExportRow {
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  payable_paisa: number;
  added_on: string;
}

export function suppliersExportTable(rows: readonly DirectorySupplierExportRow[]): ExportTable {
  return {
    title: "Suppliers",
    columns: [
      { key: "name", header: "Supplier" },
      { key: "contact_name", header: "Contact" },
      { key: "phone", header: "Phone" },
      { key: "email", header: "Email" },
      { key: "address", header: "Address" },
      { key: "payable_paisa", header: "Payable (Rs)", format: "money" },
      { key: "added_on", header: "Added On" },
    ],
    rows: rows.map((r) => [
      r.name, r.contact_name ?? "", r.phone ?? "", r.email ?? "",
      r.address ?? "", r.payable_paisa, r.added_on,
    ]),
  };
}

// Head Office + Receiving (owner Dec 14, 2026: every kind of
// report from the Custom Report Builder — these two had a screen
// report / till popup but no builder dataset and no PDF/Excel).
export interface HeadOfficeExportRow {
  account_name: string;
  opening_balance_paisa: number;
  received_paisa: number;
  paid_out_paisa: number;
  balance_paisa: number;
}

export function headOfficeExportTable(
  rows: readonly HeadOfficeExportRow[],
  from: string,
  to: string,
): ExportTable {
  return {
    title: "Head Office Report",
    subtitle: `From ${from} to ${to}`,
    columns: [
      { key: "account_name", header: "Account" },
      { key: "opening_balance_paisa", header: "Opening Balance (Rs)", format: "money" },
      { key: "received_paisa", header: "Received (Rs)", format: "money" },
      { key: "paid_out_paisa", header: "Paid Out (Rs)", format: "money" },
      { key: "balance_paisa", header: "Balance (Rs)", format: "money" },
    ],
    rows: rows.map((r) => [
      r.account_name,
      r.opening_balance_paisa,
      r.received_paisa,
      r.paid_out_paisa,
      r.balance_paisa,
    ]),
    totals: [
      "Total",
      rows.reduce((s, r) => s + r.opening_balance_paisa, 0),
      rows.reduce((s, r) => s + r.received_paisa, 0),
      rows.reduce((s, r) => s + r.paid_out_paisa, 0),
      rows.reduce((s, r) => s + r.balance_paisa, 0),
    ],
  };
}

export interface ReceivingExportRow {
  business_date: string;
  party_name: string | null;
  receiving_type: string | null;
  payment_method: string | null;
  bank_name: string | null;
  amount_paisa: number;
  note: string | null;
  created_by_name: string | null;
  branch_name: string | null;
}

export function receivingExportTable(
  rows: readonly ReceivingExportRow[],
  from: string,
  to: string,
): ExportTable {
  return {
    title: "Receiving Report",
    subtitle: `From ${from} to ${to}`,
    columns: [
      { key: "business_date", header: "Date" },
      { key: "party_name", header: "Received From" },
      { key: "receiving_type", header: "Type" },
      { key: "payment_method", header: "Method" },
      { key: "bank_name", header: "Bank" },
      { key: "branch_name", header: "Branch" },
      { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
      { key: "note", header: "Note" },
      { key: "created_by_name", header: "Received By" },
    ],
    rows: rows.map((r) => [
      r.business_date,
      r.party_name ?? "",
      r.receiving_type ?? "",
      r.payment_method ?? "",
      r.bank_name ?? "",
      r.branch_name ?? "",
      r.amount_paisa,
      r.note ?? "",
      r.created_by_name ?? "",
    ]),
    totals: [
      "Total",
      "",
      "",
      "",
      "",
      "",
      rows.reduce((s, r) => s + r.amount_paisa, 0),
      "",
      "",
    ],
  };
}
