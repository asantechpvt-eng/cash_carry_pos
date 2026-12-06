// Stock reason chips (Train 40, G10) — the tenant's quick-pick reasons
// for wastage and stock adjustments.
//
// Reasons were typed free text in the Inventory forms, which
// fragmented every wastage report ("spoilt" / "spoiled" / "kharab")
// and is the slowest possible entry on a phone. The tenant now keeps a
// short list of labels (Settings → Stock Reasons); the wastage /
// adjustment forms show them as one-tap chips above the reason box.
// Tapping a chip fills the reason with exactly that text — the
// movement's note is byte-identical to typing it, so movement kinds,
// quantities, approvals and audit are untouched. Free text ("Other")
// stays allowed; the list never constrains what a reason may say.
//
// Stored as tenant_settings.stock_reason_chips (schema 075): a jsonb
// array of strings. NULL — any tenant that has never opened the
// settings page — means DEFAULT_STOCK_REASONS below. Modelled on
// lib/home-widgets.ts: a lenient normalizer for reads, a strict
// validator for saves, one shared shape everywhere.

/** The reasons a tenant starts with (and "Reset to defaults" restores). */
export const DEFAULT_STOCK_REASONS: readonly string[] = [
  "Spoiled",
  "Expired",
  "Damaged",
  "Dropped / breakage",
  "Staff meal",
  "Counting correction",
];

export const MAX_STOCK_REASONS = 30;
export const MAX_STOCK_REASON_LENGTH = 60;

/** Clean one candidate label: trim + collapse inner whitespace.
 *  Returns null when nothing usable remains. */
function cleanReason(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (cleaned.length === 0) return null;
  return cleaned;
}

/** Dedupes case-insensitively, keeping the first spelling seen. */
function dedupe(reasons: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of reasons) {
    const key = r.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/** Lenient read: whatever is stored, hand back a usable chip list.
 *  A stored array keeps its own labels (cleaned, deduped, capped);
 *  anything else — null, wrong shape, an empty result — falls back to
 *  the product defaults so the forms always have chips to show. */
export function normalizeStockReasons(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const cleaned = dedupe(
      raw
        .map(cleanReason)
        .filter((r): r is string => r !== null && r.length <= MAX_STOCK_REASON_LENGTH),
    ).slice(0, MAX_STOCK_REASONS);
    if (cleaned.length > 0) return cleaned;
  }
  return [...DEFAULT_STOCK_REASONS];
}

export type StockReasonsValidation =
  | { ok: true; value: string[] }
  | { ok: false; error: string };

/** Strict save: the whole list is replaced atomically, so every entry
 *  must be a real label. At least one reason must remain (a tenant who
 *  wants none can leave the defaults — the chips are optional taps,
 *  never a required pick). */
export function validateStockReasonsInput(input: unknown): StockReasonsValidation {
  if (!Array.isArray(input)) {
    return { ok: false, error: "reasons must be a list of labels" };
  }
  if (input.length === 0) {
    return { ok: false, error: "Keep at least one reason — or reset to the defaults" };
  }
  if (input.length > MAX_STOCK_REASONS) {
    return { ok: false, error: `At most ${MAX_STOCK_REASONS} reasons` };
  }
  const value: string[] = [];
  for (const item of input) {
    const cleaned = cleanReason(item);
    if (cleaned === null) {
      return { ok: false, error: "Every reason must be a non-empty label" };
    }
    if (cleaned.length > MAX_STOCK_REASON_LENGTH) {
      return {
        ok: false,
        error: `Each reason must be at most ${MAX_STOCK_REASON_LENGTH} characters`,
      };
    }
    value.push(cleaned);
  }
  const deduped = dedupe(value);
  if (deduped.length !== value.length) {
    return { ok: false, error: "Reasons must be unique (spelling case aside)" };
  }
  return { ok: true, value: deduped };
}
