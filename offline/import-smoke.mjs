// CI smoke: full live-data import into the real bundled database
// (after launcher setup seeded the demo shop), then a delta.
// Proves UUID upsert, tenant mapping, demo archive, stock
// snapshot reconcile and settings/users arriving — on real
// Postgres, not a fake. Run by offline-exe.yml only.

import pg from "pg";
import { importLiveData } from "./live-import.mjs";

const LIVE = "5659df28-191d-46e7-8cc6-276d7580fc5d";
const ID = {
  branch: "11111111-1111-4111-8111-111111111111",
  role: "22222222-2222-4222-8222-222222222222",
  user: "33333333-3333-4333-8333-333333333333",
  location: "44444444-4444-4444-8444-444444444444",
  supplier: "55555555-5555-4555-8555-555555555555",
  customer: "66666666-6666-4666-8666-666666666666",
  product: "77777777-7777-4777-8777-777777777777",
  unit: "88888888-8888-4888-8888-888888888888",
  batch: "99999999-9999-4999-8999-999999999999",
  printer: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  scheme: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  credit: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  supplierTx: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};
let snapshot = "2026-12-15T16:00:00.000Z";
let productPrice = 50000;
let stockRows = true;

function rowsFor(table) {
  switch (table) {
    case "tenants":
      return [{ id: LIVE, name: "Alkareem Cash and Carry", slug: "cashcarry", status: "active", business_type: "retail" }];
    case "branches":
      return [{ id: ID.branch, tenant_id: LIVE, name: "Branch 1", code: "B1", address: "Chona wala Road, Hasilpur, 62F", phone: "03218852041, 03014862590", is_active: true }];
    case "roles":
      return [{ id: ID.role, tenant_id: LIVE, name: "owner", permissions: { all: true } }];
    case "users":
      return [{ id: ID.user, tenant_id: LIVE, branch_id: ID.branch, role_id: ID.role, full_name: "Owner", email: "owner@live.local", is_active: true }];
    case "user_credentials":
      return [{ user_id: ID.user, tenant_id: LIVE, password_hash: "hash", pin_hash: "pin", failed_login_count: 5, locked_until: "2030-01-01T00:00:00Z" }];
    case "stock_locations":
      return [{ id: ID.location, tenant_id: LIVE, name: "Main Store", kind: "store", branch_id: ID.branch, is_active: true }];
    case "suppliers":
      return [{ id: ID.supplier, tenant_id: LIVE, name: "Live Supplier", is_active: true }];
    case "customers":
      return [{ id: ID.customer, tenant_id: LIVE, name: "Live Customer", phone: "03000000000", phone_normalized: "03000000000", is_active: true }];
    case "products":
      // SKU 1001 deliberately collides with the demo seed.
      return [{ id: ID.product, tenant_id: LIVE, sku: "1001", barcode: "200000000001", name: "Live Tea 250g", category: "Grocery", cost_paisa: 40000, retail_price_paisa: productPrice, wholesale_price_paisa: 48000, base_unit: "piece", is_active: true }];
    case "product_units":
      return [{ id: ID.unit, tenant_id: LIVE, product_id: ID.product, unit_name: "Pack", factor_to_base: 10, barcode: "200000000002", retail_price_paisa: 480000 }];
    case "stock_batches":
      return stockRows
        ? [{ id: ID.batch, tenant_id: LIVE, product_id: ID.product, batch_no: "LIVE-1", qty_on_hand: 40, cost_paisa: 40000, location_id: ID.location }]
        : [];
    case "credit_transactions":
      return [{ id: ID.credit, tenant_id: LIVE, customer_id: ID.customer, kind: "opening", amount_paisa: 500000, created_at: "2026-12-01T00:00:00Z", branch_id: ID.branch }];
    case "supplier_transactions":
      return [{ id: ID.supplierTx, tenant_id: LIVE, supplier_id: ID.supplier, kind: "opening", amount_paisa: 700000, created_at: "2026-12-01T00:00:00Z", branch_id: ID.branch }];
    case "retail_schemes":
      return [{ id: ID.scheme, tenant_id: LIVE, name: "Live discount", type: "percent_off", config: { productId: ID.product, percent: 5 }, is_active: true }];
    case "printer_settings":
      return [{ id: ID.printer, tenant_id: LIVE, branch_id: ID.branch, invoice_printer: "POS-80" }];
    case "tenant_settings":
      return [{ tenant_id: LIVE, brand_color: "#1fa84a", retail_receipt_shop_name: "Alkareem Cash and Carry", retail_negative_stock_mode: "allow" }];
    default:
      return [];
  }
}

const fetchPage = async (table) => ({
  ok: true,
  rows: rowsFor(table),
  hasMore: false,
  nextCursor: null,
  snapshotAt: snapshot,
  sourceTenantId: LIVE,
});

const client = new pg.Client({
  connectionString:
    process.env.OFFLINE_ADMIN_URL ||
    "postgres://postgres@127.0.0.1:55432/cash_carry_offline",
});
await client.connect();
try {
  const first = await importLiveData({ client, fetchPage, log: console.log });
  if (first.mode !== "full") throw new Error(`expected full import, got ${first.mode}`);
  const check = async (label, sql, params = []) => {
    const r = await client.query(sql, params);
    if (!r.rows[0]?.ok) throw new Error(`import smoke failed: ${label}`);
    console.log(`import smoke OK: ${label}`);
  };
  await check("live product arrived, demo archived",
    `SELECT (SELECT count(*) FROM products WHERE id = $1 AND name = 'Live Tea 250g' AND is_active) = 1
        AND (SELECT count(*) FROM products WHERE name = 'Demo Tea 250g' AND is_active) = 0 AS ok`, [ID.product]);
  await check("live user + credentials, local Waqas login preserved, lockout cleared",
    `SELECT (SELECT count(*) FROM users WHERE id = $1 AND is_active) = 1
        AND (SELECT count(*) FROM users WHERE email = 'owner@offline.local' AND is_active) = 1
        AND (SELECT failed_login_count = 0 AND locked_until IS NULL FROM user_credentials WHERE user_id = $1) AS ok`, [ID.user]);
  await check("stock + customer/supplier ledger + settings arrived",
    `SELECT (SELECT qty_on_hand = 40 FROM stock_batches WHERE id = $1)
        AND (SELECT count(*) FROM credit_transactions WHERE id = $2) = 1
        AND (SELECT count(*) FROM supplier_transactions WHERE id = $3) = 1
        AND (SELECT retail_negative_stock_mode = 'allow' FROM tenant_settings LIMIT 1) AS ok`,
    [ID.batch, ID.credit, ID.supplierTx]);
  await check("one tenant only, no mix",
    `SELECT count(*) = 1 AS ok FROM tenants`);

  // Delta: price changes on live, stock batch disappears on live.
  snapshot = "2026-12-15T17:00:00.000Z";
  productPrice = 55000;
  stockRows = false;
  const second = await importLiveData({ client, fetchPage, log: console.log });
  if (second.mode !== "delta") throw new Error(`expected delta import, got ${second.mode}`);
  await check("delta price updated in place, no duplicate product",
    `SELECT (SELECT count(*) FROM products WHERE id = $1 AND retail_price_paisa = 55000) = 1 AS ok`, [ID.product]);
  await check("stock batch gone from live is reconciled away",
    `SELECT count(*) = 0 AS ok FROM stock_batches WHERE id = $1`, [ID.batch]);
  console.log("Live-data import smoke OK (full + delta)");
} finally {
  await client.end();
}
