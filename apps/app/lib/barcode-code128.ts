// Real Code 128 barcodes (166, Phase 3 People/Shop) — replaces the
// CSS-pattern "bars" the labels page used to draw (lib/barcode.ts
// barcodeBars: widths 1–4 per digit, a visual pattern no scanner
// can read).
//
// This is a real Code 128-B encoder: start B (104), one symbol per
// printable-ASCII character (32–126), a mod-103 checksum, and the
// stop symbol (106). The pattern table below is the published Code
// 128 table — every data symbol is six widths summing to 11 modules
// (the stop symbol is seven widths summing to 13), and the tests pin
// those sums plus spot patterns so a transcription slip fails loudly
// instead of printing an unscannable label.
//
// The encoder returns the bar/space width sequence (starting with a
// bar); BarcodeSvg renders it. A decoder is included so a rendered
// label can be verified mechanically — widths in, value out —
// without a physical scanner in hand (the physical scan with a real
// scanner is still owed and is stated as such in the labels page).

/** The 107 Code 128 patterns (values 0–106), each a string of widths. */
const CODE128_PATTERNS: readonly string[] = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213",
  "122312", "132212", "221213", "221312", "231212", "112232", "122132",
  "122231", "113222", "123122", "123221", "223211", "221132", "221231",
  "213212", "223112", "312131", "311222", "321122", "321221", "312212",
  "322112", "322211", "212123", "212321", "232121", "111323", "131123",
  "131321", "112313", "132113", "132311", "211313", "231113", "231311",
  "112133", "112331", "132131", "113123", "113321", "133121", "313121",
  "211331", "231131", "213113", "213311", "213131", "311123", "311321",
  "331121", "312113", "312311", "332111", "314111", "221411", "431111",
  "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114",
  "413111", "241112", "134111", "111242", "121142", "121241", "114212",
  "124112", "124211", "411212", "421112", "421211", "212141", "214121",
  "412121", "111143", "111341", "131141", "114113", "114311", "411113",
  "411311", "113141", "114131", "311141", "411131", "211412", "211214",
  "211232", "2331112",
];

export const CODE128_START_B = 104;
export const CODE128_STOP = 106;

/** Widths of one symbol, as numbers (bars and spaces alternate). */
export function code128PatternWidths(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 106) {
    throw new Error(`Code 128 symbol ${value} is out of range (0–106).`);
  }
  return CODE128_PATTERNS[value].split("").map(Number);
}

/** The mod-103 checksum value for a Code 128-B string. */
export function code128Checksum(value: string): number {
  let sum = CODE128_START_B;
  for (let i = 0; i < value.length; i++) {
    sum += (value.charCodeAt(i) - 32) * (i + 1);
  }
  return sum % 103;
}

/**
 * Encode a value as Code 128-B and return the bar/space width
 * sequence (starting with a bar, ending with the stop symbol).
 * Throws on empty values and on characters outside printable ASCII
 * (space through ~) — a label barcode is plain text, never control
 * characters. Quiet zones (10 modules each side) are the renderer's
 * job, not the encoder's.
 */
export function encodeCode128B(value: string): number[] {
  if (value.length === 0) throw new Error("A barcode needs a value to encode.");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code > 126) {
      throw new Error(
        `Character ${JSON.stringify(value[i])} cannot go in a Code 128-B barcode — use printable text only.`,
      );
    }
  }
  const widths: number[] = [...code128PatternWidths(CODE128_START_B)];
  for (let i = 0; i < value.length; i++) {
    widths.push(...code128PatternWidths(value.charCodeAt(i) - 32));
  }
  widths.push(...code128PatternWidths(code128Checksum(value)));
  widths.push(...code128PatternWidths(CODE128_STOP));
  return widths;
}

/** Total modules of the encoded symbol, quiet zones excluded. */
export function code128ModuleCount(value: string): number {
  return encodeCode128B(value).reduce((a, b) => a + b, 0);
}

function patternKey(widths: readonly number[]): string {
  return widths.join("");
}

/**
 * Decode a Code 128-B width sequence back to its value — the
 * mechanical check that a rendered label encodes what it claims.
 * Accepts the encoder's exact output (and the same widths a scanner
 * would measure, once normalised to modules). Returns null when the
 * sequence is not a valid Code 128-B symbol stream: bad start,
 * unknown pattern, bad checksum, or a missing stop.
 */
export function decodeCode128B(widths: readonly number[]): string | null {
  if (widths.length < 6 + 6 + 6 + 7) return null;
  const byPattern = new Map<string, number>();
  for (let v = 0; v < CODE128_PATTERNS.length; v++) {
    byPattern.set(CODE128_PATTERNS[v], v);
  }
  let pos = 0;
  const readSymbol = (): number | null => {
    // The stop symbol is the only 7-width symbol; try it first at
    // the expected stop position, otherwise read 6 widths.
    const remaining = widths.length - pos;
    if (remaining === 7) {
      const v = byPattern.get(patternKey(widths.slice(pos, pos + 7)));
      if (v === CODE128_STOP) {
        pos += 7;
        return v;
      }
      return null;
    }
    if (remaining < 6) return null;
    const v = byPattern.get(patternKey(widths.slice(pos, pos + 6)));
    if (v === undefined) return null;
    pos += 6;
    return v;
  };
  const start = readSymbol();
  if (start !== CODE128_START_B) return null;
  const values: number[] = [];
  for (;;) {
    const symbol = readSymbol();
    if (symbol === null) return null;
    if (symbol === CODE128_STOP) break;
    values.push(symbol);
  }
  if (pos !== widths.length) return null;
  if (values.length < 1) return null;
  const checksum = values[values.length - 1];
  const data = values.slice(0, -1);
  let sum = CODE128_START_B;
  for (let i = 0; i < data.length; i++) sum += data[i] * (i + 1);
  if (sum % 103 !== checksum) return null;
  let out = "";
  for (const v of data) {
    if (v < 0 || v > 94) return null; // B-set data values are 0–94
    out += String.fromCharCode(v + 32);
  }
  return out;
}
