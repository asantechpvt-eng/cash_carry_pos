// Offline POS demo seed — runs once on first start, only when the
// local database has no shop yet. Creates one retail shop so the
// counter can be tested straight away. Login details are written
// to offline/demo-login.txt on this PC only (never committed).
//
// Exact demo figures:
//   Demo Tea 250g   SKU 1001  barcode 200000000001  Rs 500 / piece
//                   Pack of 10 (nested child, own barcode
//                   200000000002) Rs 4,800 / pack
//                   Default discount 10%  -> net Rs 450 / piece,
//                   Rs 4,320 / pack (proportional)
//                   Stock 100 pieces in Branch 1 Main Store
//   Demo Sugar 1kg  SKU 1002  barcode 200000000003  Rs 180, stock 50
//   Bill printer name: POS-80

import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

function genPassword() {
  return randomBytes(9).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) + "7!";
}

export async function seedDemo(adminUrl, offlineDir) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const existing = await client.query("SELECT id FROM tenants WHERE slug = 'offline-demo'");
    if (existing.rowCount > 0) return { seeded: false };

    const ownerPassword = genPassword();
    const cashierPassword = genPassword();
    const ownerPin = String(randomInt(1000, 10000));
    const cashierPin = String(randomInt(1000, 10000));
    await client.query("BEGIN");
    const tenant = await client.query(
      `INSERT INTO tenants (name, slug, status, business_type)
       VALUES ('Offline Demo Store', 'offline-demo', 'active', 'retail') RETURNING id`,
    );
    const tenantId = tenant.rows[0].id;
    const branch = await client.query(
      `INSERT INTO branches (tenant_id, name, code) VALUES ($1, 'Branch 1', 'MAIN') RETURNING id`,
      [tenantId],
    );
    const branchId = branch.rows[0].id;
    await client.query("INSERT INTO tenant_settings (tenant_id) VALUES ($1)", [tenantId]);
    const location = await client.query(
      `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
       VALUES ($1, 'Main Store', 'store', $2) RETURNING id`,
      [tenantId, branchId],
    );
    const locationId = location.rows[0].id;

    for (const [roleName, fullName, email, password, pin] of [
      ["owner", "Demo Owner", "owner@offline.local", ownerPassword, ownerPin],
      ["cashier", "Demo Cashier", "cashier@offline.local", cashierPassword, cashierPin],
    ]) {
      const role = await client.query(
        "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, $2, $3) RETURNING id",
        [tenantId, roleName, JSON.stringify(roleName === "owner" ? { all: true } : {})],
      );
      const user = await client.query(
        `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenantId, branchId, role.rows[0].id, fullName, email],
      );
      await client.query(
        "INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES ($1, $2, $3, $4)",
        [user.rows[0].id, tenantId, await bcrypt.hash(password, 10), await bcrypt.hash(pin, 10)],
      );
    }

    const tea = await client.query(
      `INSERT INTO products (tenant_id, sku, barcode, name, category, cost_paisa,
                             retail_price_paisa, wholesale_price_paisa, base_unit)
       VALUES ($1, '1001', '200000000001', 'Demo Tea 250g', 'Grocery', 40000, 50000, 48000, 'piece')
       RETURNING id`,
      [tenantId],
    );
    const teaId = tea.rows[0].id;
    await client.query(
      `INSERT INTO product_units (tenant_id, product_id, unit_name, factor_to_base, barcode, retail_price_paisa)
       VALUES ($1, $2, 'Pack', 10, '200000000002', 480000)`,
      [tenantId, teaId],
    );
    await client.query(
      `INSERT INTO stock_batches (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
       VALUES ($1, $2, 'DEMO-1', 100, 40000, $3)`,
      [tenantId, teaId, locationId],
    );
    await client.query(
      `INSERT INTO retail_schemes (tenant_id, name, type, config, is_active)
       VALUES ($1, 'Default discount — Demo Tea 250g', 'percent_off', $2, true)`,
      [tenantId, JSON.stringify({ productId: teaId, percent: 10, defaultDiscount: true })],
    );

    const sugar = await client.query(
      `INSERT INTO products (tenant_id, sku, barcode, name, category, cost_paisa,
                             retail_price_paisa, wholesale_price_paisa, base_unit)
       VALUES ($1, '1002', '200000000003', 'Demo Sugar 1kg', 'Grocery', 15000, 18000, 17000, 'piece')
       RETURNING id`,
      [tenantId],
    );
    await client.query(
      `INSERT INTO stock_batches (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
       VALUES ($1, $2, 'DEMO-1', 50, 15000, $3)`,
      [tenantId, sugar.rows[0].id, locationId],
    );

    await client.query(
      `INSERT INTO printer_settings (tenant_id, branch_id, invoice_printer)
       VALUES ($1, $2, 'POS-80')`,
      [tenantId, branchId],
    );
    await client.query("COMMIT");

    const loginFile = join(offlineDir, "demo-login.txt");
    writeFileSync(
      loginFile,
      [
        "Offline POS demo login (this PC only — do not share)",
        `Owner:   owner@offline.local / ${ownerPassword} / PIN ${ownerPin}`,
        `Cashier: cashier@offline.local / ${cashierPassword} / PIN ${cashierPin}`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    chmodSync(loginFile, 0o600);
    console.log("[offline-pos] Demo shop created. Login details: offline/demo-login.txt");
    return { seeded: true, tenantId, branchId };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}
