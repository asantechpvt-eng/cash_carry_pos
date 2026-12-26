// Master presence check (owner Dec 27, 2026: "live par pehle
// hi 7,662 products aa chuke thay, dobara sync start kia to
// counting phir start se shuru ho gayi — jo record pehle hi
// live par hai woh dobara na jaye, na waiting mein ginna
// jaye").
//
// Upload All / Send Again used to re-queue EVERY local master
// row and re-send the whole catalog; the server upserted each
// one as a no-op and the owner watched 74k records "waiting"
// that were already on live. Before queueing, the worker now
// asks this check, per master table, which of its row
// identities the live tenant already holds and with what
// updated_at. The receiver's own newer-wins rule makes the
// verdict exact: when the server's updated_at is at or after
// the local row's, sending that row is a proven no-op (the
// receiver returns duplicate and changes nothing), so the
// worker marks it synced locally WITHOUT sending it — it
// never travels and never counts as waiting. Anything missing
// or older on the server is queued and sent exactly as before.
//
// Read-only. Allowlist = the same master tables the push
// receiver accepts; the tenant is pinned server-side and a
// tenant_id pk component always maps onto it, exactly like
// the receiver, so a device can only ever ask about its own
// shop's rows.

import { MASTER_SYNC_TABLES } from "./offline-master-sync";

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

export interface MasterPresenceKey {
  pk: Record<string, unknown>;
}

export interface MasterPresenceResult {
  /** Server holds this identity (at any version). */
  exists: boolean;
  /** The server row's updated_at as ISO text, or null when
   *  the table carries no updated_at column — the worker then
   *  treats the row as "send it" (the safe old behaviour). */
  updatedAt: string | null;
}

export const MASTER_PRESENCE_MAX_KEYS = 1000;

function pkKey(pkCols: string[], pk: Record<string, unknown>): string {
  return pkCols.map((c) => String(pk[c] ?? "")).join("|");
}

/**
 * For each requested identity, report whether the pinned
 * tenant's table holds it and the row's updated_at. Results
 * align by index with `keys`. A table outside the master
 * allowlist is refused (throws), a missing table answers
 * all-absent so an older server schema can never wedge the
 * worker — the rows simply queue and the push receiver parks
 * or lands them as it always has.
 */
export async function masterPresence(
  client: QueryClient,
  args: {
    tenantId: string;
    table: string;
    keys: MasterPresenceKey[];
  },
): Promise<MasterPresenceResult[]> {
  const pkCols = MASTER_SYNC_TABLES[args.table];
  if (!pkCols) {
    throw new Error(`presence table not allowed: ${args.table}`);
  }
  const keys = args.keys.slice(0, MASTER_PRESENCE_MAX_KEYS);
  const absent: MasterPresenceResult[] = keys.map(() => ({
    exists: false,
    updatedAt: null,
  }));
  if (!keys.length) return absent;

  const colRows = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [args.table],
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  const columns = new Set(colRows.rows.map((r) => String(r.column_name)));
  if (!columns.size) return absent;
  const hasUpdatedAt = columns.has("updated_at");

  // Normalise identities exactly like the receiver: a
  // tenant_id pk component always means the pinned tenant.
  const wanted = keys.map((k) => {
    const pk: Record<string, unknown> = {};
    for (const col of pkCols) {
      pk[col] = col === "tenant_id" ? args.tenantId : k.pk?.[col];
    }
    return pk;
  });
  for (const pk of wanted) {
    for (const col of pkCols) {
      if (pk[col] === null || pk[col] === undefined || pk[col] === "") {
        // An incomplete identity can never be proven present.
        return absent;
      }
    }
  }

  const valuesSql = wanted
    .map(
      (_, i) =>
        `(${pkCols.map((_, j) => `$${i * pkCols.length + j + 1}`).join(", ")})`,
    )
    .join(", ");
  const params: unknown[] = [];
  for (const pk of wanted) {
    for (const col of pkCols) params.push(String(pk[col]));
  }
  const joinOn = pkCols
    .map((c) => `t.${c}::text = v.${c}`)
    .join(" AND ");
  const rows = await client
    .query(
      `SELECT ${pkCols.map((c) => `t.${c}::text AS pk_${c}`).join(", ")},
              ${hasUpdatedAt ? "t.updated_at::text AS updated_at" : "NULL::text AS updated_at"}
         FROM (VALUES ${valuesSql}) AS v(${pkCols.join(", ")})
         JOIN ${args.table} t ON ${joinOn}`,
      params,
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));

  const byKey = new Map<string, MasterPresenceResult>();
  for (const row of rows.rows) {
    const pk: Record<string, unknown> = {};
    for (const col of pkCols) pk[col] = row[`pk_${col}`];
    // pg hands timestamptz back as a Date; a text cast hands
    // back "2026-12-27 03:00:00.123+05" — and Postgres's
    // bare "+05" zone is not parseable by JS Date, so the
    // offset is normalised to "+05:00" first. Both shapes
    // land on the same ISO instant, so the worker's
    // comparison is exact either way.
    let updatedAt: string | null = null;
    if (row.updated_at instanceof Date) {
      updatedAt = row.updated_at.toISOString();
    } else if (row.updated_at != null) {
      const text = String(row.updated_at)
        .replace(" ", "T")
        .replace(
          /([+-]\d{2})(?::(\d{2}))?(?::\d{2})?$/,
          (_m, hh: string, mm?: string) => `${hh}:${mm ?? "00"}`,
        );
      const parsed = new Date(text);
      updatedAt = Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
    }
    byKey.set(pkKey(pkCols, pk), { exists: true, updatedAt });
  }
  return wanted.map(
    (pk) => byKey.get(pkKey(pkCols, pk)) ?? { exists: false, updatedAt: null },
  );
}
