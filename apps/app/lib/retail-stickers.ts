// Stickers with receipt (Candela C5, 173) — a barcode label sheet
// for the lines of a completed sale, printed through the browser
// print iframe (the QZ direct path has no label format, so the
// stickers always go through the browser dialog — the receipt
// itself still goes silent first when a printer is connected).
//
// A label is one unit sold: a line of 2 × 1 kg packs prints 2
// labels. The sheet caps at 24 labels so a bulk sale cannot spool
// a ream by accident; the cashier reprints the rest from the stock
// labels page. Products flagged No Barcode Print (C2) are skipped
// outright, and the code printed is the line's own unit barcode
// when it has one, else the product barcode, else the SKU.
//
// The bars are real Code 128-B (lib/barcode-code128.ts, the same
// encoder the labels page uses) rendered as an inline SVG string —
// no React is needed inside the print document.
import { encodeCode128B } from "./barcode-code128.ts";
import { formatPaisa } from "./money.ts";

export interface StickerLabel {
  name: string;
  pricePaisa: number;
  code: string;
  /** Bin codes the stock labels page preview shows under the
   *  price — the print document carries them too, so the
   *  printed label matches the preview (owner Dec 23 slip
   *  audit). Absent = no bin line, as before. */
  binCodes?: string[];
}

/** At most this many labels on one sheet (see the header). */
export const STICKER_LABEL_CAP = 24;

export interface StickerLine {
  productId: string;
  unitId: string | null;
  qty: number;
  unitPricePaisa: number;
  name: string;
}

export interface StickerProduct {
  barcode: string | null;
  sku: string;
  no_barcode_print?: boolean;
  units: { id: string; barcode: string | null }[];
}

/** The labels for a sale's lines: one per unit sold, capped.
 *  A line whose product is flagged No Barcode Print, or whose
 *  qty is 0 / not a number, prints nothing. */
export function buildStickerLabels(
  lines: readonly StickerLine[],
  products: ReadonlyMap<string, StickerProduct>,
): StickerLabel[] {
  const labels: StickerLabel[] = [];
  for (const line of lines) {
    const product = products.get(line.productId);
    if (!product || product.no_barcode_print === true) continue;
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const unit = line.unitId
      ? product.units.find((u) => u.id === line.unitId) ?? null
      : null;
    const code = unit?.barcode ?? product.barcode ?? product.sku;
    if (!code) continue;
    // Whole units only — a 0.5 kg line still gets its 1 label
    // (the pack on the shelf), and a fractional qty never
    // prints a fractional label.
    const count = Math.max(1, Math.floor(qty));
    for (let i = 0; i < count && labels.length < STICKER_LABEL_CAP; i++) {
      labels.push({
        name: line.name,
        pricePaisa: line.unitPricePaisa,
        code,
      });
    }
    if (labels.length >= STICKER_LABEL_CAP) break;
  }
  return labels;
}

/** A Code 128-B symbol as an inline SVG string (bars only, the
 *  value prints as text under it). Widths alternate bar / space
 *  from the encoder, starting with a bar. */
export function code128SvgString(value: string, height = 28): string {
  const widths = encodeCode128B(value);
  const total = widths.reduce((a, b) => a + b, 0);
  let x = 0;
  let rects = "";
  for (let i = 0; i < widths.length; i++) {
    const w = widths[i];
    if (i % 2 === 0) {
      rects += `<rect x="${x}" y="0" width="${w}" height="${height}" fill="#000"/>`;
    }
    x += w;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${height}" viewBox="0 0 ${total} ${height}">${rects}</svg>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The label sheet as a standalone print document (A4, flex-wrap
 *  labels 52×34mm — the exact size the stock labels page preview
 *  renders, bin line included, so print = preview).
 *  An empty list renders an empty document (the caller checks). */
export function retailStickersHtml(labels: readonly StickerLabel[]): string {
  const body = labels
    .map(
      (l) => `<div class="label">
  <div class="name">${escapeHtml(l.name)}</div>
  <div class="price">${escapeHtml(formatPaisa(l.pricePaisa))}</div>
  ${l.binCodes && l.binCodes.length > 0 ? `<div class="bin">Bin ${escapeHtml(l.binCodes.join(", "))}</div>` : ""}
  <div class="bars">${code128SvgString(l.code)}</div>
  <div class="code">${escapeHtml(l.code)}</div>
</div>`,
    )
    .join("\n");
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Barcode labels</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; }
  .sheet { display: flex; flex-wrap: wrap; gap: 4mm; padding: 4mm; }
  .label { width: 52mm; height: 34mm; border: 1px solid #999; border-radius: 2mm;
    display: flex; flex-direction: column; align-items: center; justify-content: space-between;
    padding: 2mm; text-align: center; break-inside: avoid; page-break-inside: avoid; overflow: hidden; }
  .name { font-size: 10pt; font-weight: bold; line-height: 1.15; max-height: 2.4em; overflow: hidden; }
  .price { font-size: 11pt; font-weight: bold; }
  .bin { font-size: 7.5pt; color: #444; }
  .bars svg { max-width: 100%; height: 28px; }
  .code { font-size: 8pt; letter-spacing: 0.05em; }
  @media print { body { background: #fff; } }
</style></head>
<body><div class="sheet">
${body}
</div></body></html>`;
}
