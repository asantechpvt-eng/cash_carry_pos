// Retail stock counts + adjustment ledger — pure logic (057, Wave 1 c4).
// No DB, no server imports; the DB side is lib/retail-stock-counts-store.ts.
//
// Variance rule: variance = counted - expected (base units, 3dp).
// A positive variance adds stock, a negative variance removes it.
// On finalize, a line tied to a batch adjusts THAT batch; a pooled
// line (batch_id NULL) adjusts the product's batches FEFO-style
// (earliest expiry first for removals; additions land on the most
// recent batch, or a new NO-BATCH batch when the product has none) —
// see applyPooledVariance in the store and planFefoDelta below.

export const ADJUSTMENT_REASON_CODES = [
  "damage",
  "expiry",
  "theft",
  "correction",
  "count_variance",
  "audit_variance",
  "production_wastage",
  "leftover_spoilage",
  "other",
] as const;

export type AdjustmentReasonCode = (typeof ADJUSTMENT_REASON_CODES)[number];

export const ADJUSTMENT_REASON_LABELS: Record<AdjustmentReasonCode, string> = {
  damage: "Damage",
  expiry: "Expiry",
  theft: "Theft",
  correction: "Correction",
  count_variance: "Count variance",
  audit_variance: "Audit variance",
  production_wastage: "Production wastage",
  leftover_spoilage: "Leftover spoilage",
  other: "Other",
};

export function isAdjustmentReasonCode(value: unknown): value is AdjustmentReasonCode {
  return typeof value === "string" && (ADJUSTMENT_REASON_CODES as readonly string[]).includes(value);
}

export const COUNT_TYPES = ["full", "cycle", "audit"] as const;
export type CountType = (typeof COUNT_TYPES)[number];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function roundQty3(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

/** A counted quantity: finite, >= 0, at most 3dp (zero is a real count). */
export function isValidCountedQty(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value < 0 || value > 1_000_000_000) return false;
  return Math.abs(value * 1000 - Math.round(value * 1000)) <= 1e-6;
}

/** A signed adjustment delta: finite, non-zero, at most 3dp. */
export function isValidDelta(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value === 0 || Math.abs(value) > 1_000_000_000) return false;
  return Math.abs(value * 1000 - Math.round(value * 1000)) <= 1e-6;
}

export function computeVariance(expectedQty: number, countedQty: number): number {
  return roundQty3(countedQty - expectedQty);
}

// ---------------------------------------------------------------------------
// FEFO delta planning (pooled lines / standalone pooled adjustments)
// ---------------------------------------------------------------------------

export interface FefoBatchQty {
  id: string;
  qty_on_hand: number;
}

/**
 * Plan how a signed delta lands on a product's batches (already in
 * FEFO order) when no specific batch was chosen:
 *   delta > 0 → the whole addition goes on the LAST batch in the
 *               list (callers pass FEFO order, so the last is the
 *               latest-expiring / most recent); an empty list means
 *               the caller must create a fresh batch.
 *   delta < 0 → removals are taken FEFO (earliest first); returns
 *               null when the batches cannot cover the removal.
 */
export function planFefoDelta(
  batches: readonly FefoBatchQty[],
  delta: number,
): { batch_id: string; delta: number }[] | null {
  const d = roundQty3(delta);
  if (d === 0) return [];
  if (d > 0) {
    if (batches.length === 0) return [];
    const last = batches[batches.length - 1];
    return [{ batch_id: last.id, delta: d }];
  }
  let remainingMilli = Math.round(-d * 1000);
  const out: { batch_id: string; delta: number }[] = [];
  for (const batch of batches) {
    if (remainingMilli <= 0) break;
    const availableMilli = Math.round(Number(batch.qty_on_hand) * 1000);
    if (availableMilli <= 0) continue;
    const takeMilli = Math.min(availableMilli, remainingMilli);
    out.push({ batch_id: batch.id, delta: -takeMilli / 1000 });
    remainingMilli -= takeMilli;
  }
  return remainingMilli <= 0 ? out : null;
}

// ---------------------------------------------------------------------------
// Blind counts: what a count line looks like to the person counting.
// Until finalize, a blind count hides expected qty and variance.
// ---------------------------------------------------------------------------

export interface CountLineView {
  expected_qty: number | null;
  counted_qty: number | null;
  variance_qty: number | null;
}

export function shapeCountLineForView<T extends CountLineView>(
  line: T,
  opts: { blind: boolean; status: string },
): T {
  if (!opts.blind || opts.status === "finalized") return line;
  return { ...line, expected_qty: null, variance_qty: null };
}

// ---------------------------------------------------------------------------
// Request-body parsing
// ---------------------------------------------------------------------------

export interface CreateCountInput {
  location_id: string | null;
  count_type: CountType;
  blind: boolean | null; // null = follow the tenant's blind-count setting
}

export function parseCreateCountBody(
  body: Record<string, unknown>,
): CreateCountInput | { error: string } {
  let location_id: string | null = null;
  const rawLoc = body.locationId ?? body.location_id;
  if (rawLoc !== undefined && rawLoc !== null && rawLoc !== "") {
    if (!isUuid(rawLoc)) return { error: "locationId must be a valid id" };
    location_id = rawLoc;
  }
  let count_type: CountType = "full";
  const rawType = body.countType ?? body.count_type;
  if (rawType !== undefined && rawType !== null) {
    if (rawType !== "full" && rawType !== "cycle" && rawType !== "audit") {
      return { error: "countType must be full, cycle or audit" };
    }
    count_type = rawType;
  }
  let blind: boolean | null = null;
  if (body.blind !== undefined && body.blind !== null) {
    if (typeof body.blind !== "boolean") return { error: "blind must be a boolean" };
    blind = body.blind;
  }
  return { location_id, count_type, blind };
}

export interface CountEntryInput {
  lines: { line_id: string; counted_qty: number }[];
}

export function parseCountEntryBody(
  body: Record<string, unknown>,
): CountEntryInput | { error: string } {
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 1000) {
    return { error: "lines must be a non-empty array (max 1000)" };
  }
  const lines: CountEntryInput["lines"] = [];
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Line ${i + 1}: each line must be an object` };
    }
    const lineId = raw.lineId ?? raw.line_id;
    if (!isUuid(lineId)) return { error: `Line ${i + 1}: lineId is required` };
    const counted = raw.countedQty ?? raw.counted_qty;
    if (!isValidCountedQty(counted)) {
      return { error: `Line ${i + 1}: countedQty must be 0 or above (up to 3 decimals)` };
    }
    lines.push({ line_id: lineId, counted_qty: counted });
  }
  return { lines };
}

export interface AdjustmentInput {
  product_id: string;
  batch_id: string | null;
  location_id: string | null;
  qty_delta: number;
  reason_code: AdjustmentReasonCode;
  note: string | null;
}

export function parseAdjustmentBody(
  body: Record<string, unknown>,
): AdjustmentInput | { error: string } {
  const productId = body.productId ?? body.product_id;
  if (!isUuid(productId)) return { error: "productId is required" };
  let batch_id: string | null = null;
  const rawBatch = body.batchId ?? body.batch_id;
  if (rawBatch !== undefined && rawBatch !== null && rawBatch !== "") {
    if (!isUuid(rawBatch)) return { error: "batchId must be a valid id" };
    batch_id = rawBatch;
  }
  let location_id: string | null = null;
  const rawLoc = body.locationId ?? body.location_id;
  if (rawLoc !== undefined && rawLoc !== null && rawLoc !== "") {
    if (!isUuid(rawLoc)) return { error: "locationId must be a valid id" };
    location_id = rawLoc;
  }
  const delta = body.qtyDelta ?? body.qty_delta;
  if (!isValidDelta(delta)) {
    return { error: "qtyDelta must be a non-zero quantity (up to 3 decimals)" };
  }
  const reason = body.reasonCode ?? body.reason_code;
  if (!isAdjustmentReasonCode(reason)) {
    return { error: `reasonCode must be one of: ${ADJUSTMENT_REASON_CODES.join(", ")}` };
  }
  // count_variance / audit_variance rows are written by count
  // finalization / audit apply only — never by a manual POST.
  if (reason === "count_variance") {
    return { error: "count_variance is recorded automatically when a count is finalized" };
  }
  if (reason === "audit_variance") {
    return { error: "audit_variance is recorded automatically when an audit line is adjusted" };
  }
  let note: string | null = null;
  const rawNote = body.note;
  if (rawNote !== undefined && rawNote !== null) {
    if (typeof rawNote !== "string" || rawNote.trim().length > 500) {
      return { error: "note must be a string of at most 500 characters" };
    }
    note = rawNote.trim() || null;
  }
  return { product_id: productId, batch_id, location_id, qty_delta: delta, reason_code: reason, note };
}

/** Bin code (058): a short shelf/rack label, or null to clear. */
export function parseBinCode(value: unknown): { bin_code: string | null } | { error: string } {
  if (value === undefined) return { error: "binCode is required" };
  if (value === null) return { bin_code: null };
  if (typeof value !== "string") return { error: "binCode must be a string" };
  const s = value.trim();
  if (s.length > 60) return { error: "binCode must be at most 60 characters" };
  return { bin_code: s === "" ? null : s };
}

export interface BatchEditInput {
  batch_id: string;
  /** Present = set/clear the bin code. */
  bin_code?: string | null;
  /** Present = reprice the whole pile on hand (integer paisa, >= 0). */
  cost_paisa?: number;
  /** Present = set the expiry (YYYY-MM-DD, today or later) or clear it (null). */
  expiry_date?: string | null;
  /** Present = set the manufacturing date (YYYY-MM-DD, today or
   *  earlier — owner Dec 12, 2026 sticker MFG) or clear it (null). */
  mfg_date?: string | null;
}

/**
 * Batch edit (Stock direct purchase, owner Dec 7, 2026) — the
 * Stock screen's per-batch Edit: cost, expiry and bin are
 * metadata edits on the batch itself (the quantity on hand is NOT
 * edited here — that is a stock movement and goes through the
 * adjustment ledger with a reason). At least one of binCode /
 * costPaisa / expiryDate / mfgDate must be present; expiry, when given,
 * must be today or later (blank/null clears it — a batch with no
 * expiry is legitimate, same as a GRN line without one). MFG, when
 * given (owner Dec 12, 2026 sticker MFG), must be today or earlier
 * (blank/null clears it). `today`
 * is injectable (YYYY-MM-DD) so tests can pin the boundary.
 */
export function parseBatchEditBody(
  body: Record<string, unknown>,
  today = new Date().toISOString().slice(0, 10),
): BatchEditInput | { error: string } {
  const batchId = body.batchId ?? body.batch_id;
  if (!isUuid(batchId)) return { error: "batchId must be a valid id" };
  const out: BatchEditInput = { batch_id: batchId };
  let changed = false;
  if ("binCode" in body || "bin_code" in body) {
    // Presence-based pick: an explicit null clears the bin, so
    // `??` must not fall through to the other spelling.
    const rawBin = "binCode" in body ? body.binCode : body.bin_code;
    const parsed = parseBinCode(rawBin);
    if ("error" in parsed) return { error: parsed.error };
    out.bin_code = parsed.bin_code;
    changed = true;
  }
  const rawCost = body.costPaisa ?? body.cost_paisa;
  if (rawCost !== undefined && rawCost !== null) {
    if (typeof rawCost !== "number" || !Number.isInteger(rawCost) || rawCost < 0) {
      return { error: "costPaisa must be a non-negative whole number of paisa" };
    }
    out.cost_paisa = rawCost;
    changed = true;
  }
  if ("expiryDate" in body || "expiry_date" in body) {
    const rawExpiry = "expiryDate" in body ? body.expiryDate : body.expiry_date;
    if (rawExpiry === null || rawExpiry === "") {
      out.expiry_date = null;
      changed = true;
    } else {
      if (typeof rawExpiry !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawExpiry.trim())) {
        return { error: "expiryDate must be a YYYY-MM-DD date" };
      }
      const d = new Date(`${rawExpiry.trim()}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawExpiry.trim()) {
        return { error: "expiryDate must be a YYYY-MM-DD date" };
      }
      if (rawExpiry.trim() < today) {
        return { error: "expiryDate must be today or later — an expired batch cannot be set" };
      }
      out.expiry_date = rawExpiry.trim();
      changed = true;
    }
  }
  if ("mfgDate" in body || "mfg_date" in body) {
    const rawMfg = "mfgDate" in body ? body.mfgDate : body.mfg_date;
    if (rawMfg === null || rawMfg === "") {
      out.mfg_date = null;
      changed = true;
    } else {
      if (typeof rawMfg !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawMfg.trim())) {
        return { error: "mfgDate must be a YYYY-MM-DD date" };
      }
      const d = new Date(`${rawMfg.trim()}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawMfg.trim()) {
        return { error: "mfgDate must be a YYYY-MM-DD date" };
      }
      if (rawMfg.trim() > today) {
        return { error: "mfgDate must be today or earlier — a future manufacturing date cannot be set" };
      }
      out.mfg_date = rawMfg.trim();
      changed = true;
    }
  }
  if (!changed) {
    return { error: "Nothing to change — send binCode, costPaisa, expiryDate or mfgDate" };
  }
  return out;
}
