// Offline POS sync worker — runs inside the desktop app/launcher.
// When internet is available: pushes queued offline bills/expenses/
// day closes to the live server (idempotent: sale client_ref dedupe,
// re-sync never duplicates) and pulls live products/prices/customers
// down (server is master for products; offline bills only append).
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
      "SELECT last_push_at, last_pull_at FROM offline_sync_state WHERE id = 1",
    );
    return {
      pending: pending.rows[0].n,
      lastPushAt: state.rows[0]?.last_push_at ?? null,
      lastPullAt: state.rows[0]?.last_pull_at ?? null,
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
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await queueLocalSales(client).catch((e) => log(`[sync] queue: ${e.message}`));
    const send = async (row) => {
      const res = await fetch(`${cfg.serverUrl.replace(/\/$/, "")}/api/offline-sync/push`, {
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
      });
      const body = await res.json().catch(() => ({}));
      return res.ok && body.ok !== false
        ? { ok: true, duplicate: body.duplicate === true }
        : { ok: false, error: body.error || `http-${res.status}` };
    };
    const pushed = await pushOutbox(client, send);

    // Pull: server master products/prices/customers (UUIDs preserved
    // so offline bills reference the same products on the server).
    const state = await client.query(
      "SELECT last_pull_at FROM offline_sync_state WHERE id = 1",
    );
    const since = state.rows[0]?.last_pull_at;
    const localTenant = await client.query(
      "SELECT id FROM tenants WHERE slug = 'cashcarry' LIMIT 1",
    );
    const localTenantId = localTenant.rows[0]?.id;
    let pulled = 0;
    let cursor = null;
    let pullOk = Boolean(localTenantId);
    // Live catalogue is ~47k products: page through ALL of it
    // (delta pages after the first pull), never just the first 5000.
    for (let page = 0; pullOk && page < 100; page++) {
      const qs = new URLSearchParams();
      if (since) qs.set("since", new Date(since).toISOString());
      if (cursor) qs.set("cursor", cursor);
      const pullRes = await fetch(
        `${cfg.serverUrl.replace(/\/$/, "")}/api/offline-sync/pull?${qs}`,
        { headers: { Authorization: `Bearer ${cfg.deviceToken}` } },
      );
      if (!pullRes.ok) { pullOk = false; break; }
      const data = await pullRes.json();
      for (const p of data.products ?? []) {
        await client.query(
          `INSERT INTO products (id, tenant_id, sku, name, barcode, retail_price_paisa, wholesale_price_paisa, cost_paisa, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO UPDATE SET sku=EXCLUDED.sku, name=EXCLUDED.name,
             barcode=EXCLUDED.barcode, retail_price_paisa=EXCLUDED.retail_price_paisa,
             wholesale_price_paisa=EXCLUDED.wholesale_price_paisa,
             cost_paisa=EXCLUDED.cost_paisa, is_active=EXCLUDED.is_active`,
          [p.id, localTenantId, p.sku, p.name, p.barcode, p.retailPricePaisa, p.wholesalePricePaisa, p.costPaisa, p.isActive],
        ).catch((e) => log(`[sync] product pull ${p.sku}: ${e.message}`));
        pulled++;
      }
      for (const c of data.customers ?? []) {
        await client.query(
          `INSERT INTO customers (id, tenant_id, name, phone)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, phone=EXCLUDED.phone`,
          [c.id, localTenantId, c.name, c.phone],
        ).catch((e) => log(`[sync] customer pull: ${e.message}`));
      }
      cursor = data.nextCursor;
      if (!cursor) break;
    }
    if (pullOk) {
      await client.query(
        "UPDATE offline_sync_state SET last_pull_at = now(), server_url = $1 WHERE id = 1",
        [cfg.serverUrl],
      );
    }
    const status = await syncStatus(adminUrl).catch(() => ({}));
    writeFileSync(
      join(dataDir, "sync-status.json"),
      JSON.stringify({ ...status, lastRunAt: new Date().toISOString(), pushed, pulled }, null, 2),
    );
    return { ok: true, pushed, pulled, pending: status.pending };
  } finally {
    await client.end();
  }
}
