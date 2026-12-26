// Live -> offline delete propagation (owner Dec 27, 2026:
// "kuch bhi delete karein to dono side par hona chahiye —
// record level delete ab sync se dono taraf jayega; sirf
// Data Reset alag rahe").
//
// The server records every hard DELETE on a syncable table
// into offline_sync_tombstones (migration 265) and the pull
// route serves them as the "__tombstones" pseudo-table. This
// module holds the pure decisions the importer applies:
//
//  * users / user_credentials are NEVER deleted by sync —
//    the same hard guard the push receiver enforces (owner
//    Dec 27: accounts sirf live ke Users page se band honge).
//  * Newer-wins, like every other sync path: a local row
//    edited AFTER the live delete keeps its row (the edit
//    pushes up and the row lives again on live); a row last
//    touched at or before the delete is deleted locally.
//  * Children are deleted before their parents inside one
//    batch, so a product and its units/barcodes/prices leave
//    together without tripping foreign keys.
//  * The stored cursor only advances over the longest
//    RESOLVED prefix (in deleted_at order): a tombstone that
//    could not be applied yet is retried by the next sync,
//    never skipped silently.

/** Tables a pulled tombstone may never delete locally. */
export const TOMBSTONE_SKIP_TABLES = new Set([
  "tenants",
  "users",
  "user_credentials",
]);

/** Child tables delete before the parents they reference. */
const CHILD_FIRST_ORDER = [
  "retail_sale_return_items",
  "retail_sale_items",
  "retail_purchase_return_lines",
  "retail_grn_items",
  "retail_stock_count_lines",
  "stock_transfer_items",
  "stock_transfer_batches",
  "product_barcodes",
  "product_units",
  "retail_branch_prices",
  "retail_customer_prices",
  "stock_batches",
  "retail_user_permissions",
  "user_credentials",
  "retail_sale_returns",
  "retail_sales",
  "retail_purchase_returns",
  "retail_grns",
  "retail_stock_counts",
  "stock_transfers",
  "products",
];

const rankOf = (table) => {
  const i = CHILD_FIRST_ORDER.indexOf(table);
  return i === -1 ? CHILD_FIRST_ORDER.length : i;
};

/**
 * Parse any stamp shape the two databases hand back: a JS
 * Date (node-postgres), an ISO string, or Postgres text
 * ("2026-12-27 03:00:00.123+05" — the bare "+05" zone is not
 * JS-parseable, so it is normalised to "+05:00" first).
 * Returns epoch ms, or NaN when unparseable.
 */
export function parseSyncStamp(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string" || !v) return NaN;
  const direct = Date.parse(v);
  if (Number.isFinite(direct)) return direct;
  const text = v
    .replace(" ", "T")
    .replace(
      /([+-]\d{2})(?::(\d{2}))?(?::\d{2})?$/,
      (_m, hh, mm) => `${hh}:${mm ?? "00"}`,
    );
  return Date.parse(text);
}

const stampOf = (t) => {
  const ms = parseSyncStamp(t?.deletedAt ?? "");
  return Number.isFinite(ms) ? ms : 0;
};

/** The pull route's paging cursor codec (base64url JSON). */
export function encodeTombstoneCursor(at, id) {
  return Buffer.from(JSON.stringify([at, id])).toString("base64url");
}

/** Sort a fetched page into safe application order: children
 *  first, deleted_at order preserved inside one rank. */
export function orderTombstonesForApply(tombstones) {
  return [...(tombstones ?? [])].sort((a, b) => {
    const r = rankOf(a.table) - rankOf(b.table);
    if (r !== 0) return r;
    const d = stampOf(a) - stampOf(b);
    if (d !== 0) return d;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
}

/**
 * Decide one tombstone against the local row's last-change
 * stamp (its updated_at, or created_at for append-only
 * tables; null when the local row is already gone).
 * Returns "gone" | "skip-table" | "apply" | "keep-newer".
 */
export function decideTombstone(tombstone, localStamp) {
  if (TOMBSTONE_SKIP_TABLES.has(tombstone?.table)) return "skip-table";
  if (localStamp == null) return "gone";
  const localMs = parseSyncStamp(localStamp);
  const deletedMs = stampOf(tombstone);
  if (Number.isFinite(localMs) && localMs > deletedMs) return "keep-newer";
  return "apply";
}

/**
 * The cursor to store after a batch: the (deletedAt, id) of
 * the last tombstone in the longest prefix — in the server's
 * (deleted_at, id) order — whose every entry is in
 * `resolvedIds`. Returns the incoming cursor unchanged when
 * the very first tombstone is still unresolved.
 */
export function advanceTombstoneCursor(tombstones, resolvedIds, previous) {
  const ordered = [...(tombstones ?? [])].sort((a, b) => {
    const d = stampOf(a) - stampOf(b);
    if (d !== 0) return d;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
  let cursor = previous ?? null;
  for (const t of ordered) {
    if (!resolvedIds.has(String(t.id))) break;
    cursor = { at: new Date(stampOf(t)).toISOString(), id: String(t.id) };
  }
  return cursor;
}
