import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { deviceAuthorized } from "../push/route";
import { offlineSyncTable } from "@/lib/offline-sync-tables";
import {
  TOMBSTONE_PULL_TABLE,
  listSyncTombstones,
} from "@/lib/offline-sync-tombstones";

// Offline POS pull — live master data down to the main (owner)
// computer. Owner Dec 15, 2026: live data sara offline (products,
// stock, prices, customers, suppliers, users, settings), first
// full then delta, duplicate/mix kabhi na ho.
//
// v2 (table param): paginated snapshot/delta export of one
// allowlisted table (lib/offline-sync-tables.ts). The first
// response fixes snapshotAt; the client passes it back as `until`
// for every page/table, so a full import is one consistent point
// in time and anything changed during the import arrives in the
// next delta (delta > snapshotAt). Cursor is (delta column, pk)
// so rows sharing a timestamp are never skipped or repeated.
// UUIDs are preserved, so offline bills reference the same
// products/customers on the server and re-import upserts in place
// instead of duplicating. Read-only: this route never writes.
//
// Auth: device token (SHA-256 hash on server, token only in the
// main computer's AppData sync-config.json), tenant pinned by
// OFFLINE_SYNC_TENANT_ID. Responses carry user credential hashes
// for offline login, so they are never cached.

const NO_STORE = { "Cache-Control": "no-store" };

function encodeCursor(values: unknown[]): string {
  return Buffer.from(JSON.stringify(values.map((v) => (v == null ? null : String(v))))).toString(
    "base64url",
  );
}

function decodeCursor(raw: string | null, width: number): (string | null)[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== width) return null;
    return parsed.map((v) => (v == null ? null : String(v)));
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  if (!(await deviceAuthorized(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503, headers: NO_STORE },
    );
  }
  const url = new URL(req.url);
  const tableName = url.searchParams.get("table");

  // Legacy pull (builds before live-data import): products +
  // customers only. Kept so an older installed app keeps syncing.
  if (!tableName) {
    const since = url.searchParams.get("since");
    const legacyCursor = url.searchParams.get("cursor");
    const [cursorAt, cursorId] = legacyCursor ? legacyCursor.split("|") : [null, null];
    const data = await withTenant(tenantId, async (client) => {
      const products = await client.query(
        `SELECT id, tenant_id, sku, name, barcode, retail_price_paisa,
                wholesale_price_paisa, cost_paisa, is_active, updated_at
           FROM products
          WHERE tenant_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)
            AND ($3::timestamptz IS NULL OR (updated_at, id) > ($3, $4::uuid))
          ORDER BY updated_at, id LIMIT 5000`,
        [tenantId, since, cursorAt, cursorId],
      );
      const customers = await client.query(
        `SELECT id, name, phone FROM customers WHERE tenant_id = $1 LIMIT 5000`,
        [tenantId],
      ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
      return { products: products.rows, customers: customers.rows };
    });
    return NextResponse.json(
      {
        ok: true,
        products: data.products.map((p: Record<string, unknown>) => ({
          id: p.id,
          tenantId: p.tenant_id,
          sku: p.sku,
          name: p.name,
          barcode: p.barcode,
          retailPricePaisa: Number(p.retail_price_paisa),
          wholesalePricePaisa: Number(p.wholesale_price_paisa),
          costPaisa: Number(p.cost_paisa),
          isActive: p.is_active,
        })),
        customers: data.customers,
        nextCursor:
          data.products.length === 5000
            ? `${new Date(data.products[4999].updated_at as string).toISOString()}|${data.products[4999].id}`
            : null,
      },
      { headers: NO_STORE },
    );
  }

  // Delete channel (owner Dec 27, 2026: record-level delete
  // dono taraf): hard deletes recorded by migration 265's
  // triggers travel down as their own pseudo-table, paged with
  // the same snapshot/cursor contract as the data tables.
  if (tableName === TOMBSTONE_PULL_TABLE) {
    const tLimit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 500));
    try {
      const result = await withTenant(tenantId, async (client) => {
        const snapshotAt =
          url.searchParams.get("until") ??
          (await client.query("SELECT now() AS now")).rows[0].now.toISOString();
        const page = await listSyncTombstones(client as never, {
          tenantId,
          since: url.searchParams.get("since"),
          until: snapshotAt,
          cursor: url.searchParams.get("cursor"),
          limit: tLimit,
        });
        return { snapshotAt, ...page };
      });
      return NextResponse.json(
        {
          ok: true,
          table: TOMBSTONE_PULL_TABLE,
          sourceTenantId: tenantId,
          snapshotAt: result.snapshotAt,
          rows: result.rows,
          hasMore: result.hasMore,
          nextCursor: result.nextCursor,
        },
        { headers: NO_STORE },
      );
    } catch (e) {
      if (e instanceof Error && e.message === "bad-cursor") {
        return NextResponse.json(
          { ok: false, error: "bad-cursor" },
          { status: 400, headers: NO_STORE },
        );
      }
      throw e;
    }
  }

  const spec = offlineSyncTable(tableName);
  if (!spec) {
    return NextResponse.json(
      { ok: false, error: `table-not-allowed:${tableName}` },
      { status: 422, headers: NO_STORE },
    );
  }
  const since = url.searchParams.get("since");
  const until = url.searchParams.get("until");
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 500));
  const cursor = decodeCursor(url.searchParams.get("cursor"), spec.pk.length + 1);
  if (url.searchParams.get("cursor") && !cursor) {
    return NextResponse.json({ ok: false, error: "bad-cursor" }, { status: 400, headers: NO_STORE });
  }

  const result = await withTenant(tenantId, async (client) => {
    const snapshotAt =
      until ??
      (await client.query("SELECT now() AS now")).rows[0].now.toISOString();
    // Identifiers come only from the allowlist spec, never input.
    const tenantWhere =
      spec.table === "tenants" ? "id = $1" : "tenant_id = $1";
    const params: unknown[] = [tenantId, since, snapshotAt];
    let cursorWhere = "";
    if (cursor) {
      // The delta column compares as timestamptz, NEVER as text:
      // Postgres trims trailing zeros in timestamptz text, so
      // "10:00:00+05" sorts after "10:00:00.1+05" as text ('+'
      // > '.') while it is earlier in time. A page ending on an
      // exact-second row would skip every later row in that same
      // second, and the next delta (since = snapshotAt) would
      // never bring them back. PK columns compare as text.
      const cols = [
        spec.delta,
        ...spec.pk.map((c) => `${c}::text`),
      ].join(", ");
      const marks = cursor
        .map((_, i) =>
          i === 0
            ? `$${params.length + i + 1}::timestamptz`
            : `$${params.length + i + 1}`,
        )
        .join(", ");
      cursorWhere = `AND (${cols}) > (${marks})`;
      params.push(...cursor);
    }
    params.push(limit + 1);
    const order = [spec.delta, ...spec.pk].join(", ");
    // Khata mirror guard (mix audit Dec 17, C5): credit rows
    // carry the client_ref of the sale that created them, so
    // the importer can skip the live copy of a bill already
    // recorded offline instead of doubling the balance.
    // Mirror tags (owner Dec 22): sale lines/returns carry the
    // bill's client_ref so the importer can recognise the live
    // copy of an offline-origin bill and skip/remap it instead
    // of duplicating the bill, its lines or its returns.
    const extraSelect =
      spec.table === "credit_transactions" || spec.table === "retail_sale_returns"
        ? `, (SELECT s.client_ref FROM retail_sales s
              WHERE s.id = ${spec.table}.sale_id) AS __sale_client_ref`
        : spec.table === "retail_sale_items"
          ? `, (SELECT s.client_ref FROM retail_sales s
                WHERE s.id = retail_sale_items.sale_id) AS __sale_client_ref`
          : spec.table === "retail_sale_return_items"
            ? `, (SELECT r.return_no FROM retail_sale_returns r
                  WHERE r.id = retail_sale_return_items.return_id) AS __return_no,
               (SELECT s.client_ref FROM retail_sale_returns r
                  JOIN retail_sales s ON s.id = r.sale_id
                 WHERE r.id = retail_sale_return_items.return_id) AS __sale_client_ref,
               (SELECT i.product_id FROM retail_sale_items i
                 WHERE i.id = retail_sale_return_items.sale_item_id) AS __product_id`
            : "";
    const rows = (
      await client.query(
        `SELECT *, ${spec.delta}::text AS __cursor_delta${extraSelect} FROM ${spec.table}
          WHERE ${tenantWhere}
            AND ($2::timestamptz IS NULL OR ${spec.delta} > $2)
            AND ${spec.delta} <= $3
            ${cursorWhere}
          ORDER BY ${order}
          LIMIT $${params.length}`,
        params,
      )
    ).rows as Record<string, unknown>[];
    return { snapshotAt, rows };
  });

  const hasMore = result.rows.length > limit;
  const page = hasMore ? result.rows.slice(0, limit) : result.rows;
  const last = page[page.length - 1];
  return NextResponse.json(
    {
      ok: true,
      table: spec.table,
      sourceTenantId: tenantId,
      snapshotAt: result.snapshotAt,
      rows: page,
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeCursor([last.__cursor_delta, ...spec.pk.map((c) => last[c])])
          : null,
    },
    { headers: NO_STORE },
  );
}
