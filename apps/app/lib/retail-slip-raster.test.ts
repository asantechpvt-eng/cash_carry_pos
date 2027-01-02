// Raster print path pins (owner Dec 25, 2026: preview saaf,
// print kharab — print path ko preview jaisa saaf karo).
// The bill slip now prints as a 1-bit bitmap drawn in the
// app, not as native printer text. These pins cover the pure
// halves: control-code stripping (bitmap lines) and the
// ESC/POS GS v 0 band packing, plus the wiring order
// (raster attempted before text in the bill + test paths).

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptText } from "./retail-slip-text.ts";
import { sampleReceiptData } from "./retail-direct-print.ts";
import {
  bytesToBase64,
  packEscPosRasterBands,
  rasterDownsampledRowsFromPixels,
  rasterRowsFromPixels,
  slipLineFields,
  spreadInkRowRight,
  slipTextToRasterLines,
} from "./retail-slip-raster.ts";
const printer = await import("../../../offline/printer.mjs");

const receipt = sampleReceiptData();

test("slip text -> raster lines", async (t) => {
  const text = retailReceiptText(receipt, { bill: true, logo: true });
  const { lines, netIndex } = slipTextToRasterLines(text);

  await t.test("strips every control byte — bitmap lines are pure text", () => {
    for (const line of lines) {
      // eslint-disable-next-line no-control-regex
      assert.equal(/[\x00-\x1f\x7f]/.test(line), false);
    }
  });

  await t.test("keeps the slip content and finds the NET line", () => {
    assert.equal(lines.some((l) => l.includes("NET AMOUNT")), true);
    assert.ok(netIndex >= 0);
    assert.ok(lines[netIndex].includes("NET AMOUNT"));
    assert.equal(lines.some((l) => l.includes("YOU HAVE SAVED")), true);
    assert.ok(lines.some((l) => l.includes("+---")));
  });
});

test("ESC/POS raster band packing", async (t) => {
  await t.test("packs rows into GS v 0 bands of at most 200 rows", () => {
    const widthBytes = 72; // 576 dots
    const rows = Array.from({ length: 450 }, (_, r) => {
      const row = new Uint8Array(widthBytes);
      row[0] = r % 256;
      return row;
    });
    const packed = packEscPosRasterBands(rows, widthBytes);
    // 3 bands: 200 + 200 + 50 rows; each band = 8-byte header + data
    assert.equal(packed.length, 3 * 8 + 450 * widthBytes);
    assert.deepEqual([packed[0], packed[1], packed[2], packed[3]], [0x1d, 0x76, 0x30, 0x00]);
    assert.equal(packed[4], widthBytes);
    assert.equal(packed[6], 200);
    const band2 = 8 + 200 * widthBytes;
    assert.equal(packed[band2 + 6], 200);
    const band3 = band2 + 8 + 200 * widthBytes;
    assert.equal(packed[band3 + 6], 50);
  });

  await t.test("base64 round-trips the packed bytes", () => {
    const rows = [new Uint8Array([0xff, 0x00, 0x81])];
    const packed = packEscPosRasterBands(rows, 3);
    const back = Buffer.from(bytesToBase64(packed), "base64");
    assert.deepEqual([...back], [...packed]);
  });
});

test("ink spread — dark readable text without bold (owner Dec 26, 2026)", async (t) => {
  await t.test("a 1-dot stroke becomes a solid 2-dot stroke", () => {
    // one ink dot at x=3 in a 16-dot row
    const row = new Uint8Array([0b00010000, 0]);
    const out = spreadInkRowRight(row, 2);
    assert.deepEqual([...out], [0b00011000, 0]);
  });

  await t.test("the spread carries across the byte boundary", () => {
    // ink on the last dot of byte 0 spreads onto the first dot of byte 1
    const row = new Uint8Array([0b00000001, 0]);
    const out = spreadInkRowRight(row, 2);
    assert.deepEqual([...out], [0b00000001, 0b10000000]);
  });

  await t.test("blank stays blank and solid stays solid", () => {
    assert.deepEqual([...spreadInkRowRight(new Uint8Array([0, 0]), 2)], [0, 0]);
    assert.deepEqual(
      [...spreadInkRowRight(new Uint8Array([0xff, 0xff]), 2)],
      [0xff, 0xff],
    );
  });

  await t.test("text rows get the spread, logo rows stay exact", () => {
    // 16 dots wide, 4 rows tall; a single dark pixel in row 0
    // (logo region) and row 3 (text region, spreadFromY = 2).
    const width = 16;
    const height = 4;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const setDark = (x: number, y: number) => {
      const p = (y * width + x) * 4;
      data[p] = data[p + 1] = data[p + 2] = 0;
    };
    setDark(3, 0);
    setDark(3, 3);
    const rows = rasterRowsFromPixels(data, width, height, 2);
    assert.deepEqual([...rows[0]], [0b00010000, 0]); // logo row: 1 dot, no spread
    assert.deepEqual([...rows[3]], [0b00011000, 0]); // text row: spread to 2 dots
  });

  await t.test("a pale anti-aliased stroke core still lands as ink", () => {
    // lum 160 grey (< 170 threshold) is ink; with the spread a
    // light-weight glyph's thin core prints as a solid stroke.
    const width = 8;
    const data = new Uint8ClampedArray(width * 4).fill(255);
    data[0] = data[1] = data[2] = 160;
    const rows = rasterRowsFromPixels(data, width, 1, 0);
    assert.deepEqual([...rows[0]], [0b11000000]);
  });
});

test("downsampled raster — coverage decides, no grey survives (owner Jan 2, 2027, Invoice 175 photo)", async (t) => {
  // Build a 2x pixel block grid: width2x x height2x greys.
  const make = (w2: number, h2: number, fill = 255) =>
    new Uint8ClampedArray(w2 * h2 * 4).fill(fill);
  const setGrey = (
    data: Uint8ClampedArray,
    w2: number,
    x: number,
    y: number,
    v: number,
  ) => {
    const p = (y * w2 + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = v;
  };

  await t.test("solid black block is ink, white block is empty", () => {
    const data = make(4, 2);
    setGrey(data, 4, 0, 0, 0); setGrey(data, 4, 1, 0, 0);
    setGrey(data, 4, 0, 1, 0); setGrey(data, 4, 1, 1, 0);
    const rows = rasterDownsampledRowsFromPixels(data, 4, 2, 99);
    assert.deepEqual([...rows[0]], [0b10000000]);
  });

  await t.test("half-covered dot (2 of 4 dark) is ink — a thin stroke survives whole", () => {
    const data = make(4, 2);
    // Left half of the first output dot dark (a 1-subpixel-wide
    // vertical stroke at 2x = the old 1-dot stroke at 1x).
    setGrey(data, 4, 0, 0, 0); setGrey(data, 4, 0, 1, 0);
    const rows = rasterDownsampledRowsFromPixels(data, 4, 2, 99);
    assert.deepEqual([...rows[0]], [0b10000000]);
  });

  await t.test("a lone dark subpixel is NOT ink — no speckle dots", () => {
    const data = make(4, 2);
    setGrey(data, 4, 0, 0, 0);
    const rows = rasterDownsampledRowsFromPixels(data, 4, 2, 99);
    assert.deepEqual([...rows[0]], [0b00000000]);
  });

  await t.test("a solid mid-grey stroke (all four at lum 180) is ink via the mean rule", () => {
    const data = make(4, 2);
    setGrey(data, 4, 0, 0, 180); setGrey(data, 4, 1, 0, 180);
    setGrey(data, 4, 0, 1, 180); setGrey(data, 4, 1, 1, 180);
    const rows = rasterDownsampledRowsFromPixels(data, 4, 2, 99);
    assert.deepEqual([...rows[0]], [0b10000000]);
  });

  await t.test("light grey wash (all four at lum 220) stays paper", () => {
    const data = make(4, 2);
    setGrey(data, 4, 0, 0, 220); setGrey(data, 4, 1, 0, 220);
    setGrey(data, 4, 0, 1, 220); setGrey(data, 4, 1, 1, 220);
    const rows = rasterDownsampledRowsFromPixels(data, 4, 2, 99);
    assert.deepEqual([...rows[0]], [0b00000000]);
  });

  await t.test("text rows get the spread, rows above spreadFromY stay exact", () => {
    // 2 output dots wide, 2 output rows tall (4x4 at 2x).
    const data = make(4, 4);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2], [0, 3], [1, 3]] as const) {
      setGrey(data, 4, x, y, 0);
    }
    const rows = rasterDownsampledRowsFromPixels(data, 4, 4, 1);
    assert.deepEqual([...rows[0]], [0b10000000]); // logo row: exact
    assert.deepEqual([...rows[1]], [0b11000000]); // text row: spread right
  });

  await t.test("the builder draws at 2x and downsamples (wiring pin)", () => {
    const src = readFileSync(
      new URL("./retail-slip-raster.ts", import.meta.url),
      "utf8",
    );
    assert.match(src, /const SCALE = 2;/);
    assert.match(src, /rasterDownsampledRowsFromPixels\(/);
  });
});

test("fields, not cells — words whole, amounts on the edge (owner Dec 27, 2026, Invoice 22 photo)", async (t) => {
  // The old family branch drew every character into its own
  // 12-dot cell with a proportional font (default family
  // "sans" = Arial): narrow glyphs left gaps, paper read
  // "I NVOI CE / WI THOUT BI LL / UNI TS / asanai pos .com",
  // and the NET line's M-advance scaling parked Rs 1,200 at
  // ~61% of the width instead of the right edge. The fix
  // draws FIELDS (slipLineFields): one natural string per
  // field, figures ending on their grid right edge.
  const inv22 = [
    "|INVOICE #:  22       DATE:    26/12/26 16:21|",
    "|ITEM NAME             RATE  QTY DISC.  TOTAL|",
    "|ITHAD GEE 1KG          540 1.00    20    520|",
    "ITEM GROSS AMOUNT                        1,270",
    "NET AMOUNT     Rs 1,200",
    "CASH PAID (Cash+)                        1,200",
    "|           YOU HAVE SAVED Rs. 70            |",
  ];

  await t.test("words stay whole — no field ever splits inside a word", () => {
    const all = inv22.flatMap((l) => slipLineFields(l).map((f) => f.text));
    assert.ok(all.includes("|INVOICE #:"));
    assert.ok(all.includes("|ITEM NAME"));
    assert.ok(all.includes("CASH PAID (Cash+)"));
    assert.ok(all.includes("YOU HAVE SAVED Rs. 70"));
    assert.equal(all.some((x) => x === "I" || x === "NVOI"), false);
  });

  await t.test("figure fields carry their grid columns and right edges", () => {
    const item = slipLineFields(inv22[2]);
    const total = item[item.length - 1];
    assert.equal(total.text, "520|");
    assert.equal(total.end, 46);
    const cash = slipLineFields(inv22[5]);
    const cashAmt = cash[cash.length - 1];
    assert.equal(cashAmt.text, "1,200");
    assert.equal(cashAmt.end, 46);
    assert.equal(cashAmt.numeric, true);
    const gross = slipLineFields(inv22[3]);
    assert.equal(gross[gross.length - 1].end, 46);
  });

  await t.test("NET amount ends on the SAME right edge as the payments", () => {
    const net = slipLineFields(inv22[4]);
    const amt = net[net.length - 1];
    assert.equal(amt.text, "Rs 1,200");
    assert.equal(amt.end, 23);
    // 23 half-width cols x 24 dots == the full 46-col grid:
    // the NET amount and CASH PAID amount share one right edge.
    assert.equal(amt.end * 24, 46 * 12);
    const cash = slipLineFields(inv22[5]);
    assert.equal(cash[cash.length - 1].end * 12, amt.end * 24);
  });

  await t.test("the rasterizer draws fields and never per-character cells", () => {
    const src = readFileSync(
      new URL("./retail-slip-raster.ts", import.meta.url),
      "utf8",
    );
    assert.ok(src.includes("slipLineFields(line)"));
    assert.ok(src.includes("drawFields(line, cell * 2"));
    assert.equal(src.includes("for (let c = 0; c < line.length; c++)"), false);
    // An over-wide field still squeezes into its slot (the
    // Dec 26 smooth-feed guard, now per field, not per glyph).
    assert.ok(src.includes("fw > slotW"));
    assert.ok(src.includes("ctx.scale(slotW / fw, 1)"));
  });
});

test("printer service raster job", async (t) => {
  await t.test("a raster job contains ONLY the bitmap between init and tail", () => {
    const rasterBytes = packEscPosRasterBands(
      [new Uint8Array([0xff, 0xff])],
      2,
    );
    const job: Buffer = printer.buildPrintJob(
      "TEXT THAT MUST NOT PRINT",
      true,
      Buffer.from([1, 2, 3]).toString("base64"),
      Buffer.from(rasterBytes).toString("base64"),
    );
    assert.equal(job.includes(Buffer.from("TEXT THAT MUST NOT PRINT")), false);
    assert.deepEqual(job.subarray(0, 2), Buffer.from([0x1b, 0x40]));
    assert.equal(job.includes(Buffer.from(rasterBytes)), true);
    // tail cut present
    assert.equal(job.includes(Buffer.from([0x1d, 0x56, 66, 0])), true);
  });
});

test("wiring: raster attempted before the text path", async (t) => {
  const src = readFileSync(new URL("./retail-direct-print.ts", import.meta.url), "utf8");
  const client = readFileSync(new URL("./asanprint-client.ts", import.meta.url), "utf8");
  const service = readFileSync(
    new URL("../../../offline/printer.mjs", import.meta.url),
    "utf8",
  );

  await t.test("bill copy builds the raster and passes rasterBase64", () => {
    assert.ok(src.includes("retailSlipRasterBase64({"));
    assert.ok(src.includes("rasterBase64: raster"));
    assert.ok(src.includes('kind === "full"'));
  });

  await t.test("client forwards raster_base64 and allows empty text with raster", () => {
    assert.ok(client.includes("raster_base64: payloadRaster"));
    assert.ok(client.includes("(!text && !rasterBase64)"));
    // Raster pehli koshish mein text khaali jata hai (service
    // sirf bitmap print karta hai); purana standalone AsanPrint
    // usay "text is required" par reject kare to wohi job text
    // ki surat mein dobara jata hai (Dec 25 live print fix).
    assert.ok(client.includes('rasterBase64 ? "" : text'));
    assert.ok(client.includes("return attempt(text, null, logoRasterBase64)"));
  });

  await t.test("service accepts raster-only jobs", () => {
    assert.ok(service.includes("body.raster_base64"));
    assert.ok(service.includes("rasterBase64 = null"));
  });
});
