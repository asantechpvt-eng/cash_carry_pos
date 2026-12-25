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
    const canvas = document.createElement("canvas");
    canvas.width = widthDots;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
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

    lines.forEach((line, idx) => {
      const isNet = idx === netIndex;
      if (isNet) {
        // NET AMOUNT: the one prominent line — bold, double
        // width cells, taller band, like the preview.
        ctx.font = `bold 24px ${stack}`;
        const adv = ctx.measureText("MMMMMMMMMM").width / 10;
        ctx.save();
        ctx.translate(margin, y + 8);
        ctx.scale((cell * 2) / adv, 1);
        ctx.fillText(line, 0, 0);
        ctx.restore();
        y += netPitch;
      } else if (input.fontFamily) {
        // Owner-chosen family: a proportional face scaled by
        // its M-advance would push the columns apart, so every
        // character is drawn in its own Font A cell — the
        // column grid stays exact in any family.
        ctx.font = `${weight} 18px ${stack}`;
        for (let c = 0; c < line.length; c++) {
          const ch = line[c];
          if (ch === " ") continue;
          // A bold glyph is WIDER than its 12-dot cell: drawn
          // as-is, neighbouring bold letters merge into near-
          // solid ink bars — the densest rows a thermal head
          // can meet, and the rows it strobes/pauses on (owner
          // Dec 26, 2026: bold slip atak atak kar nikalti hai).
          // A glyph wider than its cell is squeezed to fit the
          // cell instead: still bold strokes, but the spaces
          // between letters stay open, peak row density drops
          // and the feed runs smooth. Narrow glyphs draw
          // exactly as before.
          const gw = ctx.measureText(ch).width;
          if (gw > cell) {
            ctx.save();
            ctx.translate(margin + c * cell, y + 5);
            ctx.scale(cell / gw, 1);
            ctx.fillText(ch, 0, 0);
            ctx.restore();
          } else {
            ctx.fillText(ch, margin + c * cell, y + 5);
          }
        }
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

    const image = ctx.getImageData(0, 0, widthDots, height);
    const widthBytes = Math.ceil(widthDots / 8);
    // Ink spread starts where the text starts (under the
    // logo): text strokes print solid dark at any font weight,
    // logo rows stay exactly as drawn.
    const spreadFromY = topMarginDots + (input.logo ? logoH : 0);
    const rows = rasterRowsFromPixels(
      image.data,
      widthDots,
      height,
      spreadFromY,
    );
    return bytesToBase64(packEscPosRasterBands(rows, widthBytes));
  } catch {
    return null;
  }
}
