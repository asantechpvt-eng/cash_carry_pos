// Live -> offline delete channel (owner Dec 27, 2026: "kuch
// bhi delete karein to dono side par hona chahiye — record
// level delete ab sync se dono taraf jayega; sirf Data Reset
// alag rahe").
//
// Migration 265 records every hard DELETE on a syncable table
// into offline_sync_tombstones. The pull route serves them as
// the "__tombstones" pseudo-table and the offline importer
// deletes the local copies under newer-wins (a local edit
// newer than the delete keeps its row). This module is the
// read side only; it never writes. A server whose migration
// has not run yet answers an empty page — an older stack can
// never wedge a shop's sync over a missing table.

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

export const TOMBSTONE_PULL_TABLE = "__tombstones";

export interface SyncTombstone {
  id: string;
  table: string;
  pk: Record<string, unknown>;
  /** ISO instant the row was deleted on live. */
  deletedAt: string;
}

export function encodeTombstoneCursor(deletedAt: string, id: string): string {
  return Buffer.from(JSON.stringify([deletedAt, id])).toString("base64url");
}

export function decodeTombstoneCursor(
  raw: string | null,
): { deletedAt: string; id: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      typeof parsed[1] !== "string"
    ) {
      return null;
    }
    return { deletedAt: parsed[0], id: parsed[1] };
  } catch {
    return null;
  }
}

function isoOf(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v ?? ""));
  return Number.isFinite(d.getTime()) ? d.toISOString() : String(v ?? "");
}

/**
 * One page of tombstones for the pinned tenant, in
 * (deleted_at, id) order — the same snapshot/cursor contract
 * as the table pull: `until` fixes the snapshot instant,
 * `since` is the delta floor, the cursor pages inside it.
 */
export async function listSyncTombstones(
  client: QueryClient,
  args: {
    tenantId: string;
    since?: string | null;
    until: string;
    cursor?: string | null;
    limit: number;
  },
): Promise<{ rows: SyncTombstone[]; hasMore: boolean; nextCursor: string | null }> {
  const cursor = decodeTombstoneCursor(args.cursor ?? null);
  if (args.cursor && !cursor) throw new Error("bad-cursor");
  const limit = Math.min(1000, Math.max(1, args.limit || 500));
  const params: unknown[] = [
    args.tenantId,
    args.since ?? null,
    args.until,
    cursor?.deletedAt ?? null,
    cursor?.id ?? null,
    limit + 1,
  ];
  const res = await client
    .query(
      `SELECT id::text AS id, table_name, pk, deleted_at
         FROM offline_sync_tombstones
        WHERE tenant_id = $1
          AND ($2::timestamptz IS NULL OR deleted_at > $2)
          AND deleted_at <= $3
          AND ($4::timestamptz IS NULL OR (deleted_at, id) > ($4, $5::uuid))
        ORDER BY deleted_at, id
        LIMIT $6`,
      params,
    )
    .catch((e: unknown) => {
      // 42P01 = migration 265 not applied on this stack yet.
      if ((e as { code?: string })?.code === "42P01") {
        return { rows: [] as Record<string, unknown>[] };
      }
      throw e;
    });
  const all = res.rows.map((r) => ({
    id: String(r.id),
    table: String(r.table_name),
    pk: (r.pk ?? {}) as Record<string, unknown>,
    deletedAt: isoOf(r.deleted_at),
  }));
  const hasMore = all.length > limit;
  const rows = hasMore ? all.slice(0, limit) : all;
  const last = rows[rows.length - 1];
  return {
    rows,
    hasMore,
    nextCursor:
      hasMore && last ? encodeTombstoneCursor(last.deletedAt, last.id) : null,
  };
}
