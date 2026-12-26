// Master-data sync receiver (owner Dec 22, 2026): products/
// prices, customers, suppliers, users/permissions, settings/
// themes and the money masters edited on the offline main
// computer arrive on live through here. The local change
// triggers (offline/master-queue.mjs) queue one outbox row per
// changed master row; this receiver upserts it by primary key
// with the owner's conflict rule: the NEWER change wins and the
// loser is kept in sync_conflicts, never silently dropped.
//
// Safety rails:
//   * Allowlist only — a device token can write exactly these
//     master tables, for the tenant pinned server-side. The
//     row's tenant is forced to the pinned tenant, so offline
//     data can never land in another shop.
//   * Per-PC device columns (printer names, login lockout
//     counters) are stripped here too, even if an old build
//     sends them — sync never overwrites a device setting.
//   * A natural-key clash with a DIFFERENT live row (same SKU,
//     same customer phone, same user email) parks with a plain
//     reason for the owner instead of merging two identities.
//   * Same-name users never mix: the incoming duplicate arrives
//     inactive without a till seat, like the pull importer.

export class OfflineSyncParkError extends Error {
  status = 422;
  constructor(message: string) {
    super(message);
    this.name = "OfflineSyncParkError";
  }
}

interface QueryClient {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
}

export const MASTER_SYNC_TABLES: Record<string, string[]> = {
  retail_line_items: ["id"],
  retail_subcategories: ["id"],
  retail_product_groups: ["id"],
  departments: ["id"],
  products: ["id"],
  product_units: ["id"],
  product_barcodes: ["id"],
  retail_branch_prices: ["id"],
  retail_customer_prices: ["id"],
  retail_schemes: ["id"],
  stock_locations: ["id"],
  retail_customer_types: ["id"],
  customers: ["id"],
  suppliers: ["id"],
  roles: ["id"],
  users: ["id"],
  user_credentials: ["user_id"],
  retail_salespersons: ["id"],
  retail_role_permissions: ["tenant_id", "role", "module"],
  retail_user_permissions: ["tenant_id", "user_id", "permission"],
  retail_banks: ["id"],
  accounts: ["id"],
  expense_categories: ["id"],
  h_office_accounts: ["id"],
  branches: ["id"],
  payment_methods: ["id"],
  tax_profiles: ["id"],
  retail_label_templates: ["id"],
  retail_receipt_designs: ["tenant_id", "kind"],
  loyalty_settings: ["tenant_id"],
  tenant_settings: ["tenant_id"],
  offline_sync_settings: ["tenant_id"],
};

const DEVICE_COLUMNS: Record<string, string[]> = {
  tenant_settings: ["kitchen_printer_name", "cashier_printer_name"],
  user_credentials: ["failed_login_count", "locked_until"],
};

const UNIQUE_FIELDS: Record<string, string[]> = {
  branches: ["name"],
  roles: ["name"],
  stock_locations: ["name"],
  departments: ["name"],
  expense_categories: ["name"],
  accounts: ["code"],
  h_office_accounts: ["name"],
  payment_methods: ["name"],
  retail_banks: ["name"],
  retail_customer_types: ["name"],
  tax_profiles: ["name"],
  retail_line_items: ["name"],
  users: ["email", "staff_code"],
  products: ["sku", "barcode"],
  customers: ["phone_normalized", "card_no"],
};

export interface MasterSyncOutcome {
  duplicate: boolean;
  id: string;
  conflict?: {
    entity: string;
    entityId: string;
    winner: string;
    winnerAt: string | null;
    loserAt: string | null;
  };
}

function ts(v: unknown): number {
  // pg returns timestamptz columns as JS Date objects, NOT strings
  // (owner Dec 27, 2026 — Owner 2 teesri dafa band hua): the old
  // string-only parse turned every live row's updated_at into NaN,
  // every comparison below silently failed, and the receiver fell
  // through to the upsert — a stale offline copy overwrote live
  // repairs no matter how fresh their updated_at was. The unit
  // tests never caught it because their mock client returns
  // strings. Accept Date, number and string alike.
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const n = Date.parse(typeof v === "string" ? v : "");
  return Number.isFinite(n) ? n : NaN;
}

function tsText(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString();
  return typeof v === "string" ? v : null;
}

async function logConflict(
  client: QueryClient,
  tenantId: string,
  table: string,
  entityId: string,
  winner: "live" | "offline",
  winnerAt: unknown,
  loserAt: unknown,
  loserData: unknown,
) {
  const uuid = /^[0-9a-f-]{36}$/i.test(entityId) ? entityId : tenantId;
  await client.query(
    `INSERT INTO sync_conflicts
       (tenant_id, entity, entity_id, winner_device, loser_device,
        winner_at, loser_at, loser_data)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      tenantId, table, uuid,
      winner === "live" ? "live" : "offline-main",
      winner === "live" ? "offline-main" : "live",
      tsText(winnerAt),
      tsText(loserAt),
      loserData ? JSON.stringify(loserData) : null,
    ],
  ).catch(() => {});
}

export async function receiveOfflineMaster(
  client: QueryClient,
  args: {
    tenantId: string;
    payload: Record<string, unknown>;
  },
): Promise<MasterSyncOutcome> {
  // Sync-applied writes are not live-origin deletes: the
  // migration-265 tombstone triggers stay silent for anything
  // this receiver does, so an offline delete arriving by sync
  // is never re-recorded as a live delete and echoed back.
  await client
    .query("SELECT set_config('app.sync_tombstone_mute', '1', true)")
    .catch(() => {});
  const p = args.payload ?? {};
  const table = typeof p.table === "string" ? p.table : "";
  const pkCols = MASTER_SYNC_TABLES[table];
  if (!pkCols) {
    throw new OfflineSyncParkError(
      `This offline change names a table that does not sync (${table || "unknown"}) — parked for checking`,
    );
  }
  const rawPk = (p.pk ?? {}) as Record<string, unknown>;
  const pk: Record<string, unknown> = {};
  for (const col of pkCols) {
    // Tenant-scoped settings/permissions: the offline tenant id
    // maps onto the pinned live tenant, never the other way.
    pk[col] = col === "tenant_id" ? args.tenantId : rawPk[col];
    if (pk[col] === null || pk[col] === undefined || pk[col] === "") {
      throw new OfflineSyncParkError(
        `This offline ${table} change is incomplete — parked for checking`,
      );
    }
  }
  const entityId = pkCols.map((c) => String(pk[c])).join(":");
  const changedAt =
    typeof p.changedAt === "string" ? p.changedAt : new Date().toISOString();

  const colRows = await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'`,
    [table],
  );
  const columns = new Set(colRows.rows.map((r) => String(r.column_name)));
  const columnTypes = new Map(
    colRows.rows.map((r) => [String(r.column_name), String(r.data_type ?? "")]),
  );
  if (!columns.size) {
    throw new OfflineSyncParkError(
      `The live server has no ${table} table yet — parked for checking`,
    );
  }

  const where = pkCols.map((c, i) => `${c}::text = $${i + 1}`).join(" AND ");
  const existing = (
    await client.query(
      `SELECT * FROM ${table} WHERE ${where} LIMIT 1`,
      pkCols.map((c) => String(pk[c])),
    )
  ).rows[0] as Record<string, unknown> | undefined;

  // Delete tombstone: newer delete wins, newer edit revives.
  // A tie also goes to live (owner Dec 27, 2026): a stale tombstone
  // re-queued by Upload All / Send Again carries the row's old
  // updated_at, and a tie must never delete the live row — the same
  // tie-break as the upsert path below.
  if (p.deleted === true || !p.row) {
    if (!existing) return { duplicate: true, id: entityId };
    // Hard guard (owner Dec 27, 2026): sync must NEVER delete a
    // live user account or its credentials — users har haal mein
    // mehfooz hain. Account band/delete sirf live ke Users page
    // se hoga, kisi purani offline copy se kabhi nahi. Owner bar
    // bar isi par phansa hai.
    if (table === "users" || table === "user_credentials") {
      await logConflict(client, args.tenantId, table, entityId, "live", existing.updated_at, changedAt, null);
      return {
        duplicate: true, id: entityId,
        conflict: { entity: table, entityId, winner: "live", winnerAt: tsText(existing.updated_at), loserAt: changedAt },
      };
    }
    const existingAt = existing.updated_at;
    if (ts(existingAt) >= ts(changedAt)) {
      await logConflict(client, args.tenantId, table, entityId, "live", existingAt, changedAt, null);
      return {
        duplicate: true, id: entityId,
        conflict: { entity: table, entityId, winner: "live", winnerAt: String(existingAt), loserAt: changedAt },
      };
    }
    try {
      await client.query(
        `DELETE FROM ${table} WHERE ${where}`,
        pkCols.map((c) => String(pk[c])),
      );
    } catch {
      throw new OfflineSyncParkError(
        `This offline ${table} delete is still used by live records — parked for checking`,
      );
    }
    return { duplicate: false, id: entityId };
  }

  const incoming = { ...(p.row as Record<string, unknown>) };
  for (const col of DEVICE_COLUMNS[table] ?? []) delete incoming[col];
  if (columns.has("tenant_id")) incoming.tenant_id = args.tenantId;
  for (const col of pkCols) incoming[col] = pk[col];

  const incomingAt = incoming.updated_at ?? changedAt;
  // Hard guard (owner Dec 27, 2026): users har haal mein mehfooz
  // hain — sync kisi maujooda live user account ya us ke
  // credentials ko change, band ya overwrite NAHI kar sakta,
  // timestamps kuch bhi hon. Owner 2 isi se teen dafa band hua
  // (purani deleted copy sync se live par charh gayi). Naya user
  // sync se ban sakta hai (existing na ho to insert chalega),
  // lekin jo account live par maujood hai usay sirf live ke
  // Users page se badla jayega. Aisi har koshish conflict log
  // mein darj hoti hai aur live jeet-ta hai.
  if ((table === "users" || table === "user_credentials") && existing) {
    const same = Object.keys(incoming).every(
      (k) => JSON.stringify(existing[k] ?? null) === JSON.stringify(incoming[k] ?? null),
    );
    if (same) return { duplicate: true, id: entityId };
    await logConflict(client, args.tenantId, table, entityId, "live", existing.updated_at, incomingAt, incoming);
    return {
      duplicate: true, id: entityId,
      conflict: { entity: table, entityId, winner: "live", winnerAt: tsText(existing.updated_at), loserAt: tsText(incomingAt) },
    };
  }
  if (existing && columns.has("updated_at")) {
    const existingAt = existing.updated_at;
    if (ts(existingAt) > ts(incomingAt)) {
      // Live changed after the offline edit: live wins, the
      // offline version is kept in the conflict log and the
      // next pull brings the live row down. Nothing is lost
      // silently and the queue still drains.
      await logConflict(client, args.tenantId, table, entityId, "live", existingAt, incomingAt, incoming);
      return {
        duplicate: true, id: entityId,
        conflict: { entity: table, entityId, winner: "live", winnerAt: String(existingAt), loserAt: String(incomingAt) },
      };
    }
    if (ts(existingAt) === ts(incomingAt)) {
      const same = Object.keys(incoming).every(
        (k) => JSON.stringify(existing[k] ?? null) === JSON.stringify(incoming[k] ?? null),
      );
      if (same) return { duplicate: true, id: entityId };
      // Tie with DIFFERENT content: live wins (owner Dec 27, 2026).
      // An unedited stale copy re-queued by Upload All / Send Again
      // carries the same updated_at as the live row it was copied
      // from — letting it fall through to the upsert silently
      // overwrote a live-side repair that had not bumped updated_at:
      // Owner 2 was reactivated on live in the evening and the
      // night's sync pushed the offline computer's old DELETED copy
      // (same Dec-18 updated_at) straight over it, deactivating him
      // mid-session — every API then answered 401 "Not signed in"
      // while his open page still showed his name. A genuine offline
      // edit always carries a newer updated_at (the edit itself
      // stamps it), so a tie can only be a stale copy: keep live,
      // log the loser, and the next pull heals the offline side.
      await logConflict(client, args.tenantId, table, entityId, "live", existingAt, incomingAt, incoming);
      return {
        duplicate: true, id: entityId,
        conflict: { entity: table, entityId, winner: "live", winnerAt: String(existingAt), loserAt: String(incomingAt) },
      };
    }
  }

  // Natural-key clash with a different live identity: park.
  for (const field of UNIQUE_FIELDS[table] ?? []) {
    const value = incoming[field];
    if (!columns.has(field) || value === null || value === undefined || value === "") continue;
    const offsetWhere = pkCols
      .map((c, i) => `${c}::text = $${i + 3}`)
      .join(" AND ");
    const clash = await client.query(
      `SELECT ${pkCols[0]} AS pk0 FROM ${table}
        WHERE tenant_id = $1 AND ${field}::text = $2
          AND NOT (${offsetWhere}) LIMIT 1`,
      [args.tenantId, String(value), ...pkCols.map((c) => String(pk[c]))],
    ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
    if (clash.rows[0]) {
      throw new OfflineSyncParkError(
        `This offline ${table} record has the same ${field} (${String(value)}) as a different live record — parked for checking, nothing merged`,
      );
    }
  }

  if (table === "users") {
    // Till seat + same-name guards, mirroring the pull importer:
    // two active same-name users or two users on one till seat
    // would mix drawers, so the incoming row yields the seat
    // (and activity, for a name clash) instead of mixing.
    if (incoming.till_counter_no != null && columns.has("till_counter_no")) {
      const seat = await client.query(
        `SELECT id FROM users WHERE tenant_id = $1 AND till_counter_no = $2 AND id::text <> $3 LIMIT 1`,
        [args.tenantId, incoming.till_counter_no, String(pk.id)],
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      if (seat.rows[0]) incoming.till_counter_no = null;
    }
    if (typeof incoming.full_name === "string" && incoming.is_active !== false) {
      const nameClash = await client.query(
        `SELECT id FROM users
          WHERE tenant_id = $1 AND id::text <> $2 AND is_active = true
            AND lower(btrim(full_name)) = lower(btrim($3)) LIMIT 1`,
        [args.tenantId, String(pk.id), incoming.full_name],
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      if (nameClash.rows[0]) {
        incoming.is_active = false;
        incoming.till_counter_no = null;
      }
    }
  }

  const cols = Object.keys(incoming).filter((c) => columns.has(c));
  const values = cols.map((c) => {
    const v = incoming[c];
    if (v === null || typeof v !== "object") return v;
    // Array columns take the JS array as-is; only json/jsonb
    // columns take a JSON string.
    if (columnTypes.get(c) === "ARRAY") return v;
    return JSON.stringify(v);
  });
  const marks = cols.map((_, i) => `$${i + 1}`).join(", ");
  const updates = cols
    .filter((c) => !pkCols.includes(c))
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(", ");
  try {
    await client.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${marks})
       ON CONFLICT (${pkCols.join(", ")})
       ${updates ? `DO UPDATE SET ${updates}` : "DO NOTHING"}`,
      values,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new OfflineSyncParkError(
      `This offline ${table} change could not land on live (${msg.slice(0, 160)}) — parked for checking`,
    );
  }

  return { duplicate: false, id: entityId };
}

export interface MasterBatchOutcome {
  ok: boolean;
  duplicate?: boolean;
  id?: string;
  conflict?: MasterSyncOutcome["conflict"];
  error?: string;
  status?: number;
}

/**
 * Batch master receiver (owner Dec 27, 2026: "sync bohat slow
 * hai — 74 hazaar records maqool waqt mein jayein"). The old
 * path took ONE HTTP request and ONE transaction per master
 * row; a full catalog upload was tens of thousands of round
 * trips. The worker now sends master rows in batches: one
 * request, one transaction (the caller wraps this in
 * withTenant), and each row runs under its own SAVEPOINT so a
 * row that must park keeps its exact single-row outcome and
 * never takes the rest of the batch down with it. A non-park
 * error still aborts the whole batch — the worker retries it
 * as one transient failure, exactly like a failed single push.
 */
export async function receiveOfflineMasterBatch(
  client: QueryClient,
  args: {
    tenantId: string;
    payloads: Record<string, unknown>[];
  },
): Promise<MasterBatchOutcome[]> {
  const out: MasterBatchOutcome[] = [];
  for (const payload of args.payloads) {
    await client.query("SAVEPOINT offline_master_row");
    try {
      const r = await receiveOfflineMaster(client, {
        tenantId: args.tenantId,
        payload,
      });
      await client.query("RELEASE SAVEPOINT offline_master_row");
      out.push({
        ok: true,
        duplicate: r.duplicate,
        id: r.id,
        ...(r.conflict ? { conflict: r.conflict } : {}),
      });
    } catch (e) {
      await client
        .query("ROLLBACK TO SAVEPOINT offline_master_row")
        .catch(() => undefined);
      await client
        .query("RELEASE SAVEPOINT offline_master_row")
        .catch(() => undefined);
      if (e instanceof OfflineSyncParkError) {
        out.push({ ok: false, error: e.message, status: 422 });
        continue;
      }
      throw e;
    }
  }
  return out;
}
