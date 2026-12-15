// Offline POS sync worker — runs inside the desktop app/launcher.
// When internet is available: first sync imports ALL live master
// data (products, stock, prices, customers, suppliers, users,
// settings — paginated full snapshot, resumable), later syncs pull
// delta only. Offline bills push up idempotently (sale client_ref
// dedupe, re-sync never duplicates) before each delta pull, so
// live stock coming down already reflects those bills and stock
// is never double-counted or resurrected.
//
// Config lives ONLY on this PC: %APPDATA%\CashCarryOfflinePOS\
// sync-config.json  { "serverUrl": "https://cashcarry.asanaipos.com",
//                     "deviceToken": "<owner-issued token>" }
// No password or token is baked into the app files. Without the
// config file the POS simply stays offline and selling continues.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { pushOutbox } from "./sync.mjs";
import { importLiveData } from "./live-import.mjs";

export function loadSyncConfig(dataDir) {
  const file = join(dataDir, "sync-config.json");
  if (!existsSync(file)) return null;
  try {
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    if (!cfg.serverUrl || !cfg.deviceToken) return null;
    return cfg;
  } catch {
    return null;
  }
}

export async function syncStatus(adminUrl) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const pending = await client.query(
      "SELECT count(*)::int AS n FROM offline_outbox WHERE synced_at IS NULL",
    );
    const state = await client.query(
      `SELECT last_push_at, last_pull_at,
              to_jsonb(offline_sync_state) ->> 'full_import_completed_at' AS full_import_completed_at
         FROM offline_sync_state WHERE id = 1`,
    ).catch(() => ({ rows: [] }));
    return {
      pending: pending.rows[0].n,
      lastPushAt: state.rows[0]?.last_push_at ?? null,
      lastPullAt: state.rows[0]?.last_pull_at ?? null,
      fullImportCompletedAt: state.rows[0]?.full_import_completed_at ?? null,
    };
  } finally {
    await client.end();
  }
}

// Queue every completed local sale that is not in the outbox yet.
// Payload is the exact counter sale body, so the server replays it
// through the same sale path (stock, drawer, reports all tie) and
// dedupes on clientRef.
export async function queueLocalSales(client) {
  const sales = await client.query(
    `SELECT s.id, s.client_ref, s.branch_id, s.counter_no, s.customer_id,
            s.payment_method, s.rate_type, s.total_paisa, s.given_paisa,
            s.discount_paisa, s.tenant_id
       FROM retail_sales s
      WHERE s.status = 'completed' AND s.client_ref IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM offline_outbox o
           WHERE o.entity = 'sale' AND o.entity_id = s.client_ref)
      ORDER BY s.created_at LIMIT 200`,
  );
  let queued = 0;
  for (const s of sales.rows) {
    const items = await client.query(
      `SELECT product_id, unit_id, qty, unit_price_paisa
         FROM retail_sale_items WHERE sale_id = $1`,
      [s.id],
    );
    const payload = {
      clientRef: s.client_ref,
      branchId: s.branch_id,
      counterNo: s.counter_no,
      customerId: s.customer_id,
      rateType: s.rate_type,
      items: items.rows.map((i) => ({
        productId: i.product_id,
        unitId: i.unit_id,
        qty: Number(i.qty),
        unitPricePaisa: Number(i.unit_price_paisa),
      })),
      payment: {
        method: s.payment_method,
        givenPaisa: Number(s.given_paisa || s.total_paisa),
      },
      discountPaisa: Number(s.discount_paisa || 0),
      offlineSync: true,
    };
    await client.query(
      `INSERT INTO offline_outbox (tenant_id, branch_id, entity, entity_id, payload)
       VALUES ($1,$2,'sale',$3,$4)
       ON CONFLICT (entity, entity_id, action) DO NOTHING`,
      [s.tenant_id, s.branch_id, s.client_ref, JSON.stringify(payload)],
    );
    queued++;
  }
  return queued;
}

export async function runSync({ adminUrl, dataDir, log = console.log }) {
  const cfg = loadSyncConfig(dataDir);
  if (!cfg) return { ok: false, reason: "sync-not-configured" };
  const base = cfg.serverUrl.replace(/\/$/, "");
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const fetchPage = async (table, { since, until, cursor, limit }) => {
      const q = new URLSearchParams({ table, limit: String(limit) });
      if (since) q.set("since", since);
      if (until) q.set("until", until);
      if (cursor) q.set("cursor", cursor);
      const res = await fetch(`${base}/api/offline-sync/pull?${q}`, {
        headers: { Authorization: `Bearer ${cfg.deviceToken}` },
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: body.error || `http-${res.status}` };
      return body;
    };
    const send = async (row) => {
      const res = await fetch(`${base}/api/offline-sync/push`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.deviceToken}`,
        },
        body: JSON.stringify({
          entity: row.entity,
          entityId: row.entity_id,
          branchId: row.branch_id,
          action: row.action,
          payload: row.payload,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const body = await res.json().catch(() => ({}));
      return res.ok && body.ok !== false
        ? { ok: true, duplicate: body.duplicate === true }
        : { ok: false, error: body.error || `http-${res.status}` };
    };

    const before = await syncStatus(adminUrl).catch(() => ({}));
    let imported = null;
    // First sync: full live import BEFORE queueing bills, so bill
    // payloads carry live branch/product/customer UUIDs, never
    // demo-seed IDs. Then push, then a delta pull reconciles
    // stock with whatever those bills did on live.
    if (!before.fullImportCompletedAt) {
      imported = await importLiveData({ client, fetchPage, log });
    }
    await queueLocalSales(client).catch((e) => log(`[sync] queue: ${e.message}`));
    const pushed = await pushOutbox(client, send);
    let pullSkipped = null;
    if (pushed.remaining > 0) {
      // Bills still queued: pulling live stock now would resurrect
      // stock those bills already sold offline. Retry next sync.
      pullSkipped = "bills-pending";
    } else {
      const delta = await importLiveData({ client, fetchPage, log });
      imported = imported
        ? { ...delta, mode: "full+delta", imported: imported.imported + delta.imported, counts: delta.counts }
        : delta;
    }
    await client.query(
      "UPDATE offline_sync_state SET server_url = $1 WHERE id = 1",
      [cfg.serverUrl],
    ).catch(() => {});
    const status = await syncStatus(adminUrl).catch(() => ({}));
    const result = {
      ok: !pullSkipped,
      reason: pullSkipped,
      pushed,
      pulled: imported?.imported ?? 0,
      importMode: imported?.mode ?? null,
      importCounts: imported?.counts ?? null,
      pending: status.pending,
      fullImportCompletedAt: status.fullImportCompletedAt ?? null,
    };
    writeFileSync(
      join(dataDir, "sync-status.json"),
      JSON.stringify({ ...status, lastRunAt: new Date().toISOString(), ...result }, null, 2),
    );
    return result;
  } finally {
    await client.end();
  }
}
