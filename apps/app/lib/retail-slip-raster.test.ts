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
