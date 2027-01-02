"use client";

// Slip RASTER print path (owner Dec 25, 2026: "preview mein
// slip saaf hai lekin asal print double/overlap kharab — print
// wala rasta hi asal masla hai, print path ko preview jaisa
// saaf karo").
//
// Professional method: the bill slip no longer prints as
// native printer text at all. The slip is drawn ONCE, as
// pixels, in the app — the same fixed Classic layout the
// preview shows — and sent to the printer as a 1-bit bitmap
// (ESC/POS GS v 0 bands). A bitmap cannot double-strike,
// cannot inherit the printer's font/spacing/bold state, and
// cannot overlap: every dot prints exactly once, exactly
// where the preview puts it. The native text path stays as
// the fallback when a bitmap cannot be made (no canvas).
//
// Pure helpers (line stripping + band packing) are unit
// tested; the canvas drawing is a thin browser shell over
// them.

/** Strip every ESC/GS control sequence from a built slip text,
 *  returning the plain lines and the index of the NET AMOUNT
 *  line (the one wrapped in GS ! double-width). */
export function slipTextToRasterLines(text: string): {
  lines: string[];
  netIndex: number;
} {
  let netIndex = -1;
  let current = "";
  const lines: string[] = [];
  const pushLine = () => {
    lines.push(current);
    current = "";
  };
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0x1b) {
      // Every ESC sequence this builder emits is 3 bytes:
      // ESC + command + value (ESC a n, ESC 3 n, ESC d n...).
      i += 3;
      continue;
    }
    if (code === 0x1d) {
      const cmd = text[i + 1];
      if (cmd === "L") {
        i += 4; // GS L nL nH
        continue;
      }
      if (cmd === "!") {
        const value = text.charCodeAt(i + 2);
        if (value === 0x10 || value === 0x11) netIndex = lines.length;
        i += 3;
        continue;
      }
      i += 2;
      continue;
    }
    if (text[i] === "\n") {
      pushLine();
      i += 1;
      continue;
    }
    current += text[i];
    i += 1;
  }
  if (current) pushLine();
  // Trailing blank lines carry no ink; the printer service
  // tail feed clears the cutter on its own.
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  return { lines, netIndex };
}

/** Pack 1-bit rows (one Uint8Array of packed bytes per row)
 *  into ESC/POS GS v 0 raster bands of at most `bandRows`
 *  rows each — clone firmware caps a single raster band, so
 *  a full slip goes as several bands back to back. */
export function packEscPosRasterBands(
  rows: Uint8Array[],
  widthBytes: number,
  bandRows = 200,
): Uint8Array {
  const out: number[] = [];
  for (let start = 0; start < rows.length; start += bandRows) {
    const band = rows.slice(start, start + bandRows);
    out.push(
      0x1d, 0x76, 0x30, 0x00,
      widthBytes & 0xff, (widthBytes >> 8) & 0xff,
      band.length & 0xff, (band.length >> 8) & 0xff,
    );
    for (const row of band) {
      for (let b = 0; b < widthBytes; b++) out.push(row[b] ?? 0);
    }
  }
  return Uint8Array.from(out);
}

/** Spread every ink dot one dot to the right (owner Dec 26,
 *  2026: "bold ki wajah se slip atak atak kar nikalti hai aur
 *  bohat zyada light text karne se text read nahi hota").
 *  Canvas text at slip size has 1-dot strokes: at normal or
 *  light font weights those strokes print pale and broken —
 *  the owner had to pick Bold to read the slip at all, and a
 *  fully bold slip is so dense the printer head strobes
 *  through it (the jerky feed). Spreading makes every stroke
 *  a solid 2 dots wide at ANY weight: dark and readable
 *  without bold's ink load, and the right edge moves by at
 *  most one dot (0.125mm — the column grid does not shift). */
export function spreadInkRowRight(
  row: Uint8Array,
  widthBytes: number,
): Uint8Array {
  const out = new Uint8Array(widthBytes);
  let carry = 0;
  for (let b = 0; b < widthBytes; b++) {
    const v = row[b] ?? 0;
    out[b] = v | (v >> 1) | carry;
    carry = v & 1 ? 0x80 : 0;
  }
  return out;
}

/** Threshold canvas pixels into packed 1-bit rows. Rows at or
 *  below `spreadFromY` (the text region — everything under
 *  the logo) get the ink spread above; logo rows are left
 *  exactly as drawn (the logo is already dense — spreading it
 *  would only add to the printer's strobe load). Pure and
 *  unit tested; the canvas shell feeds it getImageData. */
export function rasterRowsFromPixels(
  data: Uint8ClampedArray,
  widthDots: number,
  height: number,
  spreadFromY: number,
): Uint8Array[] {
  const widthBytes = Math.ceil(widthDots / 8);
  const rows: Uint8Array[] = [];
  for (let rowY = 0; rowY < height; rowY++) {
    const row = new Uint8Array(widthBytes);
    for (let x = 0; x < widthDots; x++) {
      const p = (rowY * widthDots + x) * 4;
      const lum =
        data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
      if (lum < 170) row[x >> 3] |= 1 << (7 - (x & 7));
    }
    rows.push(rowY >= spreadFromY ? spreadInkRowRight(row, widthBytes) : row);
  }
  return rows;
}

/** Downsample a TWICE-SIZE canvas render into packed 1-bit
 *  rows (owner Jan 2, 2027, Invoice 175 paper photo: the slip
 *  printed pale and broken — "kuch b clear nzr e ni araha").
 *  Root cause: at 1x, a text stroke is 1–2 dots wide and its
 *  anti-aliased core pixels land mid-grey; the 170 threshold
 *  in rasterRowsFromPixels drops the lighter half, so thin
 *  strokes (a serif family's horizontals above all) reach the
 *  paper full of holes. Drawing the same slip at 2x and
 *  deciding each output dot by COVERAGE removes the grey from
 *  the decision: a dot is ink when at least half of its 2x2
 *  subpixels are dark (< 170) or the block as a whole is
 *  clearly ink (mean < 188 — a solid mid-grey stroke covering
 *  the whole dot; a single dark subpixel in a white block
 *  averages 191 and stays paper, so no speckle prints). Every output dot is then pure black or
 *  pure white, strokes come out solid at any family/weight,
 *  and a lone stray subpixel (dust in the render) still
 *  cannot print. Rows at or below `spreadFromY` (output-dot
 *  units) get the same right ink spread as the 1x path. Pure
 *  and unit tested; the canvas shell feeds it getImageData
 *  of the 2x canvas. */
export function rasterDownsampledRowsFromPixels(
  data: Uint8ClampedArray,
  width2x: number,
  height2x: number,
  spreadFromY: number,
): Uint8Array[] {
  const widthDots = Math.floor(width2x / 2);
  const height = Math.floor(height2x / 2);
  const widthBytes = Math.ceil(widthDots / 8);
  const lumAt = (x: number, y: number): number => {
    const p = (y * width2x + x) * 4;
    return data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
  };
  const rows: Uint8Array[] = [];
  for (let rowY = 0; rowY < height; rowY++) {
    const row = new Uint8Array(widthBytes);
    for (let x = 0; x < widthDots; x++) {
      const l00 = lumAt(x * 2, rowY * 2);
      const l10 = lumAt(x * 2 + 1, rowY * 2);
      const l01 = lumAt(x * 2, rowY * 2 + 1);
      const l11 = lumAt(x * 2 + 1, rowY * 2 + 1);
      const dark =
        (l00 < 170 ? 1 : 0) +
        (l10 < 170 ? 1 : 0) +
        (l01 < 170 ? 1 : 0) +
        (l11 < 170 ? 1 : 0);
      const mean = (l00 + l10 + l01 + l11) / 4;
      if (dark >= 2 || mean < 188) row[x >> 3] |= 1 << (7 - (x & 7));
    }
    rows.push(rowY >= spreadFromY ? spreadInkRowRight(row, widthBytes) : row);
  }
  return rows;
}

/** One visual field of a slip line: a run of text separated
 *  from the next field by 2+ spaces (the builder pads columns
 *  and right-aligned values with multi-space gaps; single
 *  spaces live INSIDE a field — a product name, "CASH PAID
 *  (Cash+)", "26/12/26 16:21"). `start`/`end` are character
 *  columns on the slip's fixed grid. `numeric` marks a pure
 *  figure field (digits, comma, dot, minus) — figures align
 *  by their RIGHT edge, words by their left.
 *
 *  Owner Dec 27, 2026 (Invoice 22 paper photo): the family
 *  branch drew every character into its own 12-dot cell with
 *  a PROPORTIONAL font (the default family is "sans" = Arial,
 *  and the caller always passes a family) — narrow glyphs
 *  (I, l, r) left a gap after themselves, so paper read
 *  "I NVOI CE", "WI THOUT BI LL", "UNI TS", "asanai pos
 *  .com": font family galat, text alag alag. Fields are the
 *  fix: a field draws as ONE natural string (words whole, the
 *  chosen family's real letter spacing) while its grid slot
 *  keeps every column and right edge exact. */
export interface SlipLineField {
  text: string;
  start: number;
  end: number;
  numeric: boolean;
}

export function slipLineFields(line: string): SlipLineField[] {
  const fields: SlipLineField[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === " ") {
      i += 1;
      continue;
    }
    const start = i;
    let end = i;
    // A field continues across SINGLE spaces only.
    while (end < line.length) {
      if (line[end] === " ") {
        if (line[end + 1] === " " || end + 1 >= line.length) break;
        end += 1;
        continue;
      }
      end += 1;
    }
    const text = line.slice(start, end);
    fields.push({
      text,
      start,
      end,
      numeric: /^[+-]?[\d][\d,.\s]*$/.test(text.trim()),
    });
    i = end;
  }
  return fields;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

const FONT_STACK = `"Courier New", Courier, monospace`;

import {
  fontFamilyCss,
  marginDots,
  marginFeedDots,
  type PrinterFontFamily,
} from "./retail-printer-settings.ts";

async function loadLogoImage(): Promise<HTMLImageElement | null> {
  try {
    const { ALKAREEM_SLIP_LOGO_PNG_DATA_URI } = await import(
      "./retail-slip-logo.ts"
    );
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("logo load failed"));
      img.src = ALKAREEM_SLIP_LOGO_PNG_DATA_URI;
    });
    return img;
  } catch {
    return null;
  }
}

/** Draw the fixed slip as a 1-bit ESC/POS raster (base64).
 *  Returns null when this environment cannot draw (no
 *  document/canvas) — the caller then uses the text path.
 *  `text` is the fixed-design slip text from
 *  retailReceiptText; `logo` draws the AK logo image above
 *  the lines exactly like the preview. */
export async function retailSlipRasterBase64(input: {
  text: string;
  logo: boolean;
  paperWidthMm: 58 | 80;
  /** Owner-adjustable slip font (owner Dec 25, 2026: font
   *  family + font weight ke options). Absent = the standard
   *  slip exactly as before (Courier, normal weight). */
  fontFamily?: PrinterFontFamily;
  fontWeightValue?: number;
  /** Owner-adjustable slip margins (owner Dec 25, 2026:
   *  chaaron margins). Absent = the standard slip exactly as
   *  before (12-dot left margin, no top/bottom blank space).
   *  The text lines already carry the right margin — their
   *  grid was built narrower by charsPerLine — so the raster
   *  only shifts the drawing right and adds blank bands. */
  leftMarginMm?: number;
  topMarginMm?: number;
  bottomMarginMm?: number;
}): Promise<string | null> {
  try {
    if (typeof document === "undefined") return null;
    const { lines, netIndex } = slipTextToRasterLines(input.text);
    if (lines.length === 0) return null;
    const widthDots = input.paperWidthMm === 58 ? 384 : 576;
    const margin =
      input.leftMarginMm == null
        ? 12
        : Math.max(0, marginDots(input.leftMarginMm));
    const topMarginDots = marginFeedDots(input.topMarginMm ?? 0);
    const bottomMarginDots = marginFeedDots(input.bottomMarginMm ?? 0);
    const linePitch = 30;
    const netPitch = 44;
    const logoH = input.logo ? 118 : 0;
    const height =
      topMarginDots +
      logoH +
      lines.reduce(
        (sum, _l, idx) => sum + (idx === netIndex ? netPitch : linePitch),
        0,
      ) +
      8 +
      bottomMarginDots;
    // (Owner Jan 2, 2027) The slip is drawn on a TWICE-SIZE
    // canvas and downsampled by coverage
    // (rasterDownsampledRowsFromPixels): at 1x the threshold
    // ate the anti-aliased halves of thin strokes and the
    // paper came out pale and broken. All drawing below stays
    // in 1x units — the context transform scales it.
    const SCALE = 2;
    const canvas = document.createElement("canvas");
    canvas.width = widthDots * SCALE;
    canvas.height = height * SCALE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, widthDots, height);
    ctx.fillStyle = "#000000";
    ctx.textBaseline = "top";

    let y = topMarginDots;
    if (input.logo) {
      const img = await loadLogoImage();
      if (img) {
        const w = 160;
        const h = Math.round((img.height / img.width) * w);
        ctx.drawImage(img, Math.round((widthDots - w) / 2), y + 2, w, h);
      }
      y += logoH;
    }

    // Monospace metrics: measure the font's advance once, then
    // scale each line horizontally so one character cell is
    // exactly the printer's Font A cell (12 dots on 80mm,
    // 12 dots on 58mm grid of 30 chars).
    const cell = 12;
    const fontPx = 21;
    const stack = input.fontFamily ? fontFamilyCss(input.fontFamily) : FONT_STACK;
    const weight = input.fontWeightValue ?? 400;
    ctx.font = `${weight} ${fontPx}px ${stack}`;
    const advance = ctx.measureText("MMMMMMMMMM").width / 10;
    if (!advance) return null;
    const scaleX = cell / advance;

    // Field-based drawing (owner Dec 27, 2026, Invoice 22
    // photo — see slipLineFields): every field draws as ONE
    // natural string in the chosen family, so words stay
    // whole with the family's real letter spacing; the
    // field's grid slot keeps the layout exact — text fields
    // start at their column, figure fields and the last field
    // END at their column's right edge, centred content (the
    // header lines, the YOU HAVE SAVED box) centres in its
    // span, and a full-width rule stretches to the full grid.
    // The old per-character cell drawing broke every word at
    // its narrow letters ("I NVOI CE", "WI THOUT BI LL"),
    // and the NET line — one string scaled by the font's
    // M-advance — parked "Rs 1,200" mid-line instead of on
    // the right edge the payment amounts below it use.
    const gridCols = Math.max(...lines.map((l) => l.length));
    const drawFields = (
      line: string,
      cellW: number,
      font: string,
      yTop: number,
      cols: number,
      headerRow = false,
    ) => {
      let fields = slipLineFields(line);
      if (headerRow) {
        // The item-table header packs its column labels with
        // single-space gaps ("QTY DISC."), which the field
        // splitter keeps as one field — its labels would sit
        // a fraction off their columns. On this one row every
        // word is its own field, each ending on its column
        // edge (the caller passes headerRow for the
        // ITEM NAME…TOTAL line only).
        fields = fields.flatMap((f) => {
          const parts: SlipLineField[] = [];
          const re = /\S+/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(f.text)) !== null) {
            parts.push({
              text: m[0],
              start: f.start + m.index,
              end: f.start + m.index + m[0].length,
              numeric: f.numeric,
            });
          }
          return parts.length ? parts : [f];
        });
      }
      if (fields.length === 0) return;
      ctx.font = font;
      const gridW = cols * cellW;
      fields.forEach((f, i) => {
        const fw = ctx.measureText(f.text).width;
        if (!fw) return;
        const isFirst = i === 0;
        const isLast = i === fields.length - 1;
        const slotX = margin + f.start * cellW;
        const slotW = Math.max(cellW, (f.end - f.start) * cellW);
        const rightEdge = margin + f.end * cellW;
        const padL = f.start - (isFirst ? 0 : fields[i - 1].end);
        const padR = (isLast ? cols : fields[i + 1].start) - f.end;
        const centred =
          (isFirst &&
            isLast &&
            f.start > 0 &&
            f.end < cols &&
            padL >= 2 &&
            padR >= 2) ||
          (fields.length === 3 &&
            fields[0].text.endsWith("|") &&
            fields[2].text.startsWith("|") &&
            i === 1 &&
            padL >= 3 &&
            padR >= 3);
        const fullSpan = isFirst && isLast && f.end - f.start >= cols - 1;
        ctx.save();
        if (fullSpan) {
          // Rules and box borders: stretch to the exact grid
          // width so both edges land where the grid puts them.
          ctx.translate(margin, yTop);
          ctx.scale(gridW / fw, 1);
          ctx.fillText(f.text, 0, 0);
        } else if (centred) {
          const cx = margin + (gridW - fw) / 2;
          ctx.translate(cx, yTop);
          if (fw > gridW) ctx.scale(gridW / fw, 1);
          ctx.fillText(f.text, 0, 0);
        } else if (
          (isLast && !isFirst) ||
          (f.numeric && !isFirst) ||
          (headerRow && !isFirst)
        ) {
          // Figures and trailing values END on their grid
          // right edge — the one edge every amount on the
          // slip shares (NET included, see the NET branch).
          // Column headers (RATE/QTY/DISC./TOTAL) are built
          // padStart too, so on the header row every field
          // after the name ends on its column edge as well —
          // a merged "QTY DISC." field would otherwise park
          // QTY a character short of its figures.
          ctx.translate(rightEdge - fw, yTop);
          if (fw > slotW) ctx.scale(slotW / fw, 1);
          ctx.fillText(f.text, 0, 0);
        } else {
          ctx.translate(slotX, yTop);
          if (fw > slotW) ctx.scale(slotW / fw, 1);
          ctx.fillText(f.text, 0, 0);
        }
        ctx.restore();
      });
    };

    lines.forEach((line, idx) => {
      const isNet = idx === netIndex;
      if (isNet) {
        // NET AMOUNT: the one prominent line — double width
        // cells, taller band, like the preview. Its
        // amount field now ENDS on the same right edge as
        // every payment amount below it (23 half-cols x 24
        // dots = the full 46-col grid), instead of wherever
        // the old M-advance scaling happened to park it
        // (owner Dec 27, 2026: "net total ki payment apni
        // jga ni h" — Invoice 22 par Rs 1,200 line ke 61%
        // par ruka tha, right edge 564 ki jagah ~352 par).
        // (Owner Dec 30, 2026) Prominence comes from the size
        // and the double-width cells, NOT from bold: bold jams
        // the slip, so the NET line prints at the slip's own
        // regular weight in the heavy regular family.
        drawFields(line, cell * 2, `${weight} 24px ${stack}`, y + 8, line.length);
        y += netPitch;
      } else if (input.fontFamily) {
        drawFields(
          line,
          cell,
          `${weight} 20px ${stack}`,
          y + 4,
          gridCols,
          line.includes("ITEM NAME") && line.includes("TOTAL"),
        );
        y += linePitch;
      } else {
        ctx.font = `${fontPx}px ${FONT_STACK}`;
        ctx.save();
        ctx.translate(margin, y + 4);
        ctx.scale(scaleX, 1);
        ctx.fillText(line, 0, 0);
        ctx.restore();
        y += linePitch;
      }
    });

    const image = ctx.getImageData(0, 0, widthDots * SCALE, height * SCALE);
    const widthBytes = Math.ceil(widthDots / 8);
    // Ink spread starts where the text starts (under the
    // logo): text strokes print solid dark at any font weight,
    // logo rows stay exactly as drawn.
    const spreadFromY = topMarginDots + (input.logo ? logoH : 0);
    const rows = rasterDownsampledRowsFromPixels(
      image.data,
      widthDots * SCALE,
      height * SCALE,
      spreadFromY,
    );
    return bytesToBase64(packEscPosRasterBands(rows, widthBytes));
  } catch {
    return null;
  }
}
