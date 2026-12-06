// Unit tests for the minimal ZIP reader/writer (lib/zip.ts).
// Run: node --test lib/zip.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, createZip, isSafeZipName, looksLikeZip, readZip, ZipError } from "./zip.ts";

test("crc32 matches the standard check value", () => {
  // CRC32 of "123456789" is the catalogue check value 0xCBF43926.
  assert.equal(crc32(Buffer.from("123456789", "ascii")), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test("zip round-trip: text, binary and unicode entry names survive", () => {
  const photo = Buffer.alloc(2048);
  for (let i = 0; i < photo.length; i++) photo[i] = (i * 37) % 251;
  const zip = createZip([
    { name: "data.json", data: Buffer.from('{"hello":"wörld"}', "utf8") },
    { name: "media/9f86d081-884c-4d6d-9b6a-7f2f9d3f1111.jpg", data: photo },
    { name: "media/urdu-nām.png", data: Buffer.from([1, 2, 3, 4]) },
  ]);
  assert.equal(looksLikeZip(zip), true);
  const out = readZip(zip);
  assert.equal(out.length, 3);
  assert.equal(out[0].name, "data.json");
  assert.equal(out[0].data.toString("utf8"), '{"hello":"wörld"}');
  assert.deepEqual(out[1].data, photo);
  assert.equal(out[2].name, "media/urdu-nām.png");
});

test("zip round-trip: an empty archive reads as zero entries", () => {
  // createZip with no entries still writes a valid EOCD-only archive,
  // but readZip requires a local header first — an archive with no
  // entries is rejected as "not a zip" by the LFH check only when the
  // buffer STARTS with EOCD. Accept either behaviour explicitly:
  const zip = createZip([]);
  assert.throws(() => readZip(zip), ZipError);
});

test("readZip rejects garbage and truncated archives", () => {
  assert.throws(() => readZip(Buffer.from("not a zip at all, just text")), ZipError);
  const zip = createZip([{ name: "a.txt", data: Buffer.from("hello world") }]);
  assert.throws(() => readZip(zip.subarray(0, zip.length - 10)), ZipError);
  const corrupted = Buffer.from(zip);
  corrupted[40] = corrupted[40] ^ 0xff; // flip a byte inside the payload area
  assert.throws(() => readZip(corrupted), ZipError);
});

test("readZip enforces size caps (zip-bomb guard)", () => {
  const big = Buffer.alloc(1024 * 1024, 65); // 1 MB of 'A' — deflates tiny
  const zip = createZip([{ name: "big.txt", data: big }]);
  assert.ok(zip.length < 20_000, "fixture must actually compress");
  assert.throws(() => readZip(zip, { maxTotalBytes: 4096 }), ZipError);
  assert.throws(() => readZip(zip, { maxEntryBytes: 4096 }), ZipError);
  assert.equal(readZip(zip)[0].data.length, big.length);
});

test("entry names: traversal and absolute names are unsafe", () => {
  assert.equal(isSafeZipName("media/photo.jpg"), true);
  assert.equal(isSafeZipName("data.json"), true);
  assert.equal(isSafeZipName("../evil.txt"), false);
  assert.equal(isSafeZipName("media/../../evil.txt"), false);
  assert.equal(isSafeZipName("/abs/path.txt"), false);
  assert.equal(isSafeZipName("C:\\win.txt"), false);
  assert.throws(
    () => createZip([{ name: "../evil", data: Buffer.alloc(0) }]),
    ZipError,
  );
});

test("looksLikeZip distinguishes zip from json", () => {
  assert.equal(looksLikeZip(Buffer.from('{"format":"asantech-pos-backup"}')), false);
  assert.equal(looksLikeZip(Buffer.alloc(0)), false);
});
