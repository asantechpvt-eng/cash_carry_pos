import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { deviceAuthorized } from "../push/route";

// Offline POS pull: live products/prices/customers down to the
// counter PC. Server is master for products (owner rule); UUIDs are
// preserved so offline bills reference the same products here.
export async function GET(req: Request) {
  if (!deviceAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503 },
    );
  }
  const params = new URL(req.url).searchParams;
  const since = params.get("since");
  const cursor = params.get("cursor");
  const [cursorAt, cursorId] = cursor ? cursor.split("|") : [null, null];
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
  return NextResponse.json({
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
    nextCursor: data.products.length === 5000
      ? `${new Date(data.products[4999].updated_at).toISOString()}|${data.products[4999].id}`
      : null,
  });
}
