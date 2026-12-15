// Offline POS shop seed — first start creates the real shop:
// Alkareem Cash and Carry (same name/slug/branding as live
// cashcarry), Branch 1, Owner + Counter 1 accounts, POS-80
// printer. No demo shop, no demo items. Login details are
// written to login.txt in the app data folder on this PC only
// (never committed). Older builds seeded an "Offline Demo
// Store" with demo items — on upgrade that tenant is renamed
// to the real shop and the demo items/users are removed or
// renamed in place; real accounts, passwords and sales stay.
//
// Bill printer name: POS-80

import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync, chmodSync, existsSync, renameSync, readFileSync } from "node:fs";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

function genPassword() {
  return randomBytes(9).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) + "7!";
}

export async function seedShop(adminUrl, offlineDir) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const existing = await client.query(
      "SELECT id, slug FROM tenants WHERE slug IN ('cashcarry', 'offline-demo') ORDER BY slug LIMIT 1",
    );
    if (existing.rowCount > 0) {
      const tenantId = existing.rows[0].id;
      // Upgrade path: older builds seeded a demo store, so login
      // showed generic ASAN POS instead of the real shop.
      // Rename to the live shop identity + branding settings;
      // accounts and data stay exactly as they are.
      await client.query(
        "UPDATE tenants SET name = 'Alkareem Cash and Carry', slug = 'cashcarry' WHERE id = $1",
        [tenantId],
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, brand_color, retail_receipt_shop_name, receipt_logo_url)
         VALUES ($1, '#1fa84a', 'Alkareem Cash and Carry', '/branding/alkareem-logo-slip.png')
         ON CONFLICT (tenant_id) DO UPDATE
           SET brand_color = COALESCE(tenant_settings.brand_color, EXCLUDED.brand_color),
               retail_receipt_shop_name = COALESCE(tenant_settings.retail_receipt_shop_name, EXCLUDED.retail_receipt_shop_name),
               receipt_logo_url = COALESCE(tenant_settings.receipt_logo_url, EXCLUDED.receipt_logo_url)`,
        [tenantId],
      );
      await client.query(
        `UPDATE branches
            SET address = COALESCE(address, 'Chona wala Road, Hasilpur, 62F'),
                phone = COALESCE(phone, '03218852041, 03014862590')
          WHERE tenant_id = $1 AND name = 'Branch 1'`,
        [tenantId],
      );
      // Remove demo naming/data from older builds (owner Dec 15:
      // demo naam/data hatao, asal naam). Demo items are deleted
      // only when no sale ever used them; real data is untouched.
      await client.query(
        `UPDATE users SET full_name = 'Owner'
          WHERE tenant_id = $1 AND full_name = 'Demo Owner'`,
        [tenantId],
      );
      await client.query(
        `UPDATE users SET full_name = 'Counter 1'
          WHERE tenant_id = $1 AND full_name = 'Demo Cashier'`,
        [tenantId],
      );
      await client.query(
        `UPDATE roles SET name = 'counter'
          WHERE tenant_id = $1 AND name = 'cashier'
            AND NOT EXISTS (SELECT 1 FROM roles WHERE tenant_id = $1 AND name = 'counter')`,
        [tenantId],
      );
      await client.query(
        `DELETE FROM retail_schemes
          WHERE tenant_id = $1 AND name LIKE 'Default discount — Demo%'`,
        [tenantId],
      );
      await client.query(
        `DELETE FROM products p
          WHERE p.tenant_id = $1
            AND p.name IN ('Demo Tea 250g', 'Demo Sugar 1kg')
            AND NOT EXISTS (
              SELECT 1 FROM retail_sale_lines l WHERE l.product_id = p.id
            )`,
        [tenantId],
      );
      // login.txt is the real name; migrate the old demo file.
      try {
        const oldFile = join(offlineDir, "login.txt");
        const loginFile = join(offlineDir, "login.txt");
        if (existsSync(oldFile) && !existsSync(loginFile)) {
          renameSync(oldFile, loginFile);
        }
        if (existsSync(loginFile)) {
          const text = readFileSync(loginFile, "utf8")
            .replace(/^.*offline login.*$/m, "Alkareem Cash and Carry offline login (this PC only — do not share)")
            .replace(/^Cashier:/m, "Counter:");
          writeFileSync(loginFile, text, { mode: 0o600 });
          chmodSync(loginFile, 0o600);
        }
      } catch { /* login file migration is best-effort */ }
      return { seeded: false, tenantId };
    }

    const ownerPassword = genPassword();
    const counterPassword = genPassword();
    const ownerPin = String(randomInt(1000, 10000));
    const counterPin = String(randomInt(1000, 10000));
    await client.query("BEGIN");
    const tenant = await client.query(
      `INSERT INTO tenants (name, slug, status, business_type)
       VALUES ('Alkareem Cash and Carry', 'cashcarry', 'active', 'retail') RETURNING id`,
    );
    const tenantId = tenant.rows[0].id;
    const branch = await client.query(
      `INSERT INTO branches (tenant_id, name, code, address, phone)
       VALUES ($1, 'Branch 1', 'MAIN', 'Chona wala Road, Hasilpur, 62F', '03218852041, 03014862590') RETURNING id`,
      [tenantId],
    );
    const branchId = branch.rows[0].id;
    await client.query(
      `INSERT INTO tenant_settings (tenant_id, brand_color, retail_receipt_shop_name, receipt_logo_url)
       VALUES ($1, '#1fa84a', 'Alkareem Cash and Carry', '/branding/alkareem-logo-slip.png')`,
      [tenantId],
    );
    const location = await client.query(
      `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
       VALUES ($1, 'Main Store', 'store', $2) RETURNING id`,
      [tenantId, branchId],
    );
    void location;

    for (const [roleName, fullName, email, password, pin] of [
      ["owner", "Owner", "owner@offline.local", ownerPassword, ownerPin],
      ["counter", "Counter 1", "counter@offline.local", counterPassword, counterPin],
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

    await client.query(
      `INSERT INTO printer_settings (tenant_id, branch_id, invoice_printer)
       VALUES ($1, $2, 'POS-80')`,
      [tenantId, branchId],
    );
    await client.query("COMMIT");

    const loginFile = join(offlineDir, "login.txt");
    writeFileSync(
      loginFile,
      [
        "Alkareem Cash and Carry offline login (this PC only — do not share)",
        `Owner:   owner@offline.local / ${ownerPassword} / PIN ${ownerPin}`,
        `Counter: counter@offline.local / ${counterPassword} / PIN ${counterPin}`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    chmodSync(loginFile, 0o600);
    console.log("[offline-pos] Alkareem Cash and Carry shop created. Login details: login.txt in the app data folder.");
    return { seeded: true, tenantId, branchId };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}
