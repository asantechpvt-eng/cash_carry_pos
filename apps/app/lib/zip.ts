// Minimal ZIP reader/writer — just what the tenant backup bundle needs.
//
// The full backup is a ZIP: data.json + media/<photo files>. The repo
// carries no zip dependency, and the format subset used here is small
// and stable: entries are written with raw DEFLATE (node:zlib) and read
// back through the central directory. The reader also accepts STORED
// (uncompressed) entries, which is what most external zip tools emit
// for already-compressed photos — a bundle produced elsewhere (e.g. a
// safety copy re-zipped by hand) still reads.
//
// Safety: the reader enforces caller-supplied caps on entry count and
// total uncompressed bytes (zip-bomb guard) and rejects entries whose
// names are absolute or contain ".." segments. CRC32 is verified on
// every entry read.

import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

// ---------------------------------------------------------------------
// CRC32 (IEEE, table-based)
// ---------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------

const LFH_SIG = 0x04034b50;
const CDH_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

function dosDateTime(d: Date): { time: number; date: number } {
  const time =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getSeconds() >> 1) & 0x1f);
  const date =
    (((d.getFullYear() - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0xf) << 5) |
    (d.getDate() & 0x1f);
  return { time, date };
}

/** Validate an entry name before it is written or trusted from a file. */
export function isSafeZipName(name: string): boolean {
  if (!name || name.length > 1024) return false;
  if (name.startsWith("/") || name.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  const parts = name.split("/");
  return parts.every((p) => p !== ".." && p !== "");
}

export function createZip(entries: ZipEntry[], when = new Date()): Buffer {
  const { time, date } = dosDateTime(when);
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    if (!isSafeZipName(entry.name)) {
      throw new ZipError(`Unsafe zip entry name: ${entry.name}`);
    }
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data, { level: 6 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LFH_SIG, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(CDH_SIG, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(entry.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    // extra(30) comment(32) disk(34) intAttr(36) extAttr(38) — all zero
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

// ---------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------

export interface ReadZipOptions {
  maxEntries?: number;
  maxTotalBytes?: number;
  maxEntryBytes?: number;
}

export function readZip(buf: Buffer, opts: ReadZipOptions = {}): ZipEntry[] {
  const maxEntries = opts.maxEntries ?? 10_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 256 * 1024 * 1024;
  const maxEntryBytes = opts.maxEntryBytes ?? maxTotalBytes;

  if (buf.length < 22 || buf.readUInt32LE(0) !== LFH_SIG) {
    throw new ZipError("Not a ZIP file");
  }
  // Locate the end-of-central-directory record (scan the tail; the
  // comment field can push it back up to 64 KB).
  let eocd = -1;
  const scanFloor = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= scanFloor; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("Not a ZIP file (no end record)");

  const count = buf.readUInt16LE(eocd + 10);
  if (count > maxEntries) {
    throw new ZipError(`ZIP has ${count} entries — over the limit of ${maxEntries}`);
  }
  let pos = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let total = 0;

  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CDH_SIG) {
      throw new ZipError("Corrupt ZIP file (bad central directory)");
    }
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (!isSafeZipName(name)) {
      throw new ZipError(`Unsafe file name inside the ZIP: ${name}`);
    }
    if (size > maxEntryBytes || total + size > maxTotalBytes) {
      throw new ZipError("The ZIP expands to more data than a backup may contain");
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LFH_SIG) {
      throw new ZipError("Corrupt ZIP file (bad local header)");
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    if (raw.length !== compressedSize) {
      throw new ZipError("Truncated ZIP file");
    }
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = inflateRawSync(raw, { maxOutputLength: maxEntryBytes + 1 });
      } catch {
        throw new ZipError(`A file inside the ZIP is damaged (${name})`);
      }
    } else {
      throw new ZipError(`Unsupported ZIP compression for ${name}`);
    }
    if (data.length !== size) {
      throw new ZipError(`A file inside the ZIP is damaged (${name})`);
    }
    if (crc32(data) !== crc) {
      throw new ZipError(`A file inside the ZIP failed its integrity check (${name})`);
    }
    total += data.length;
    entries.push({ name, data });
  }
  return entries;
}

/** Quick magic check — the restore endpoint accepts .zip or legacy .json. */
export function looksLikeZip(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 && // P
    buf[1] === 0x4b && // K
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}
