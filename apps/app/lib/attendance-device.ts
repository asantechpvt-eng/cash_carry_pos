// Biometric attendance devices — ZKTeco-style ADMS / iclock PUSH.
//
// Owner order (Oct 19, 2026): attendance is fed by the fingerprint
// machine itself. The near-universal protocol for these machines
// (ZKTeco and compatibles) is ADMS: the DEVICE initiates HTTP posts to
// the server — a handshake GET /iclock/cdata?SN=<serial>, attendance
// uploads POST /iclock/cdata?SN=<serial>&table=ATTLOG with a plain-text
// tab-separated body, and a command poll GET /iclock/getrequest. There
// is no paid middleware and no vendor cloud: this module + the routes
// under app/iclock are the whole receiver.
//
// PROTOCOL ASSUMPTIONS (stated for the record — the owner has not named
// the exact model yet):
//  - ATTLOG line format: PIN \t YYYY-MM-DD HH:MM:SS \t Status \t Verify
//    \t WorkCode \t Reserved... — PIN is the device user id, Status is
//    the device's in/out state code (kept verbatim as punch_state; the
//    day math uses first/last punch, per the owner's model, NOT the
//    state code, so firmware state-code differences cannot corrupt a
//    day), Verify is the verify mode (1 = fingerprint on most models).
//  - Device timestamps are the machine's local wall time; the machines
//    run on Asia/Karachi time in this deployment, and work_date is the
//    Karachi calendar date of the punch.
//  - Devices re-send their unsent buffer after outages: every punch is
//    idempotent on (serial, device user id, timestamp, state).
//  - A physical-device end-to-end proof needs the owner's actual
//    machine; everything here is proven with recorded-format payloads.
//
// This module is pure parsing/decision logic (sha256 from node:crypto
// aside) and is unit-tested in lib/attendance-device.test.ts.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export interface ParsedPunch {
  deviceUserId: string;
  /** ISO instant of the punch (Karachi wall time + fixed +05:00). */
  punchAt: string;
  /** YYYY-MM-DD (Karachi) the punch belongs to. */
  workDate: string;
  punchState: number;
  verifyMode: number | null;
  rawLine: string;
}

const ATTLOG_TIME_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/;

/**
 * Parse an ADMS ATTLOG upload body into punches. Blank lines and
 * malformed lines are skipped (and counted) — one bad line must never
 * reject a whole buffer of good punches.
 */
export function parseAttlogBody(body: string): { punches: ParsedPunch[]; skipped: number } {
  const punches: ParsedPunch[] = [];
  let skipped = 0;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const fields = line.split("\t");
    if (fields.length < 2) { skipped += 1; continue; }
    const deviceUserId = fields[0]?.trim();
    const m = ATTLOG_TIME_RE.exec((fields[1] ?? "").trim());
    if (!deviceUserId || !m) { skipped += 1; continue; }
    const state = Number.parseInt((fields[2] ?? "0").trim(), 10);
    const verify = Number.parseInt((fields[3] ?? "").trim(), 10);
    punches.push({
      deviceUserId,
      punchAt: `${m[1]}T${m[2]}+05:00`,
      workDate: m[1]!,
      punchState: Number.isFinite(state) ? state : 0,
      verifyMode: Number.isFinite(verify) ? verify : null,
      rawLine: line,
    });
  }
  return { punches, skipped };
}

/** The idempotency identity of a punch within one tenant. */
export function punchIdentity(
  deviceSerial: string,
  p: Pick<ParsedPunch, "deviceUserId" | "punchAt" | "punchState">,
): string {
  return [deviceSerial, p.deviceUserId, p.punchAt, String(p.punchState)].join("|");
}

/** First punch of the day = clock-in, last = clock-out (null when the
 *  day has a single punch — the member is still on site / forgot out). */
export function dayTimesFromPunches(
  punches: readonly Pick<ParsedPunch, "punchAt">[],
): { clockInAt: string; clockOutAt: string | null } | null {
  if (punches.length === 0) return null;
  const sorted = [...punches].sort((a, b) => a.punchAt.localeCompare(b.punchAt));
  return {
    clockInAt: sorted[0]!.punchAt,
    clockOutAt: sorted.length > 1 ? sorted[sorted.length - 1]!.punchAt : null,
  };
}

export interface ExistingDay {
  source: string; // 'manual' | 'device' | 'correction'
  status: string;
  correctedAt: string | null;
}

/**
 * May the device feed (re)write this day record?
 *  - no record → yes (the machine creates the day);
 *  - a 'device' record → yes (refresh first/last punch);
 *  - anything human — a manager mark, a self clock-in, approved leave,
 *    and above all a CORRECTION (source 'correction' / correctedAt set)
 *    → NO. The punches stay preserved in attendance_punches and are
 *    shown next to the day; the human record is the day's truth until
 *    an owner/manager corrects it. This mirrors the self clock-in rule
 *    ("a manager-marked absent/leave day is never silently
 *    overwritten") in the other direction.
 */
export function deviceMayWriteDay(existing: ExistingDay | null): boolean {
  if (!existing) return true;
  if (existing.correctedAt) return false;
  return existing.source === "device";
}

// ---------------------------------------------------------------------------
// Device keys — a random per-device secret, stored only as its SHA-256
// hash (a high-entropy machine token, so a fast hash + constant-time
// compare is the right tool; this is NOT a human password).
// ---------------------------------------------------------------------------

export function generateDeviceKey(): string {
  return randomBytes(24).toString("base64url");
}

export function hashDeviceKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function deviceKeyMatches(key: string, storedHash: string): boolean {
  const a = Buffer.from(hashDeviceKey(key), "utf8");
  const b = Buffer.from(storedHash, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The minimal ADMS handshake option block (GET /iclock/cdata reply).
 *  Stamp fields at 0 tell the device "send everything you have"; the
 *  server dedupes, so a full re-send is harmless. */
export function admsHandshakeOptions(serial: string): string {
  return [
    `GET OPTION FROM: ${serial}`,
    "Stamp=0",
    "OpStamp=0",
    "PhotoStamp=0",
    "ErrorDelay=30",
    "Delay=10",
    "TransTimes=00:00;14:00",
    "TransInterval=1",
    "TransFlag=TransData AttLog OpLog AttPhoto EnrollUser ChgUser EnrollFP ChgFP UserPic",
    "TimeZone=5",
    "Realtime=1",
    "Encrypt=None",
    "",
  ].join("\n");
}
