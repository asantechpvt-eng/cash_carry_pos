// Bulk product actions from the Stock screen (owner order Dec 9,
// 2026 ~08:33 PKT: "Stock mn product k sath check lge hui ho tick
// … sort wise b select krny ka option ho ta k ak time zyada b
// select kr k del ya koi b action kr skyn"). Pure request-shape
// helpers shared by the bulk route, the Stock screen and tests —
// no DB, no server imports (client-safe).

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** One bulk request carries at most this many product ids. The
 *  screen chunks larger selections and shows progress, so a
 *  select-all-matching delete of thousands never freezes. */
export const BULK_MAX_IDS = 200;

export const BULK_ACTIONS = [
  "preview-delete",
  "delete",
  "set-category",
  "deactivate",
  "activate",
] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export function isBulkAction(value: unknown): value is BulkAction {
  return (
    typeof value === "string" &&
    (BULK_ACTIONS as readonly string[]).includes(value)
  );
}

/**
 * Validate + de-duplicate the ids array of a bulk request.
 * Returns the clean id list, or an error message for a 400.
 */
export function parseBulkIds(
  value: unknown,
): { ids: string[] } | { error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: "Select at least one product first." };
  }
  if (value.length > BULK_MAX_IDS) {
    return {
      error: `Too many products in one request (max ${BULK_MAX_IDS}).`,
    };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isUuid(entry)) return { error: "Invalid product id in selection." };
    if (!seen.has(entry)) {
      seen.add(entry);
      ids.push(entry);
    }
  }
  return { ids };
}

/** Split a selection into request-sized chunks (screen progress). */
export function chunkIds(ids: string[], size = BULK_MAX_IDS): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}
