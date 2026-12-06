// Web Serial live weighing-scale reading (Wave 3 g2b) — client-side
// ONLY: this module imports nothing and must never be imported by a
// server route. It uses the native Web Serial API (navigator.serial,
// Chromium only) — no npm package. Where Web Serial is unavailable
// the counter hides the "Connect scale" button entirely and manual
// quantity entry remains the way to sell weighted goods.
//
// FRAME PARSING (pure, unit-tested): bench scales commonly emit text
// lines such as
//     "ST,GS,+  1.250 kg"     (stable, gross, +1.250 kg)
//     "US,NT,-  0.050 kg"     (unstable, net)
//     "  2.500 kg"            (bare weight)
//     "ST,GS,+2500 g"         (grams — converted to kg)
// The parser is deliberately TOLERANT: it takes the LAST number+unit
// pair on the line, accepts kg or g (case-insensitive), applies the
// sign, and returns kilograms at 3dp — or null when the line carries
// no weight (headers, zeroing chatter, partial frames). Stability
// flags (ST/US) are not enforced: the cashier sees the live value
// settle and applies it with a click, which is the human check.

/** Parse one text line from a scale into kilograms, or null. */
export function parseScaleWeightLine(line: unknown): number | null {
  if (typeof line !== "string") return null;
  // The sign may be separated from the digits by spaces ("-  0.050 kg").
  const matches = [...line.matchAll(/([+-])?\s*(\d+(?:\.\d+)?)\s*(kg|g)\b/gi)];
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const value = (last[1] === "-" ? -1 : 1) * Number(last[2]);
  if (!Number.isFinite(value)) return null;
  const kg = last[3].toLowerCase() === "g" ? value / 1000 : value;
  const rounded = Math.round(kg * 1000) / 1000;
  return rounded > 0 ? rounded : null;
}

/**
 * Incremental frame buffer: serial data arrives in arbitrary chunks
 * that can split a line anywhere. push() appends a chunk and returns
 * every weight completed by it (usually zero or one).
 */
export class ScaleLineBuffer {
  private buffer = "";
  push(chunk: string): number[] {
    this.buffer += chunk;
    const out: number[] = [];
    let idx: number;
    while ((idx = this.buffer.search(/[\r\n]/)) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      const w = parseScaleWeightLine(line);
      if (w !== null) out.push(w);
    }
    // A runaway partial line (noise, no newline) must not grow forever.
    if (this.buffer.length > 512) this.buffer = this.buffer.slice(-128);
    return out;
  }
  reset(): void {
    this.buffer = "";
  }
}

// ---------------------------------------------------------------------------
// Web Serial plumbing (browser only; every DOM/serial access is
// guarded so importing this module in Node tests is safe).
// ---------------------------------------------------------------------------

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
}
interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
}

function getSerial(): SerialLike | null {
  if (typeof navigator === "undefined") return null;
  const s = (navigator as unknown as { serial?: SerialLike }).serial;
  return s && typeof s.requestPort === "function" ? s : null;
}

/** True when this browser can talk to a serial scale at all. */
export function isWebSerialAvailable(): boolean {
  return getSerial() !== null;
}

export interface ScaleConnection {
  disconnect(): Promise<void>;
}

/**
 * Ask the user to pick the scale's serial port, open it at 9600 baud
 * (the bench-scale default), and stream parsed weights to onWeight
 * until disconnect() is called. Throws when Web Serial is missing or
 * the user cancels the port picker — the counter shows that as a
 * plain notice; manual entry is unaffected.
 */
export async function connectSerialScale(
  onWeight: (weightKg: number) => void,
  baudRate = 9600,
): Promise<ScaleConnection> {
  const serial = getSerial();
  if (!serial) throw new Error("Web Serial is not available in this browser");
  const port = await serial.requestPort();
  await port.open({ baudRate });
  const buffer = new ScaleLineBuffer();
  let stopped = false;
  void (async () => {
    const decoder = new TextDecoder();
    while (!stopped && port.readable) {
      const reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            for (const w of buffer.push(decoder.decode(value, { stream: true }))) {
              onWeight(w);
            }
          }
        }
      } catch {
        // Port unplugged / read error — stop quietly; the cashier
        // can reconnect. Manual entry always remains.
      } finally {
        try { reader.releaseLock(); } catch { /* already released */ }
      }
      break;
    }
  })();
  return {
    async disconnect() {
      stopped = true;
      try { await port.close(); } catch { /* already closed */ }
    },
  };
}
