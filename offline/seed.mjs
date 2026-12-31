// Offline POS shop seed — first start creates the real shop:
// Alkareem Cash and Carry (same name/slug/branding as live
// cashcarry), Branch 1, Waqas (owner) + Counter 1 + Counter 2
// accounts (har system alag login), POS-80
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
import { repairBranchMapping } from "./branch-repair.mjs";
import { healLocalLogins, rewriteLoginFilePins } from "./local-login-repair.mjs";
import {
  SERVER_ACCOUNT_EMAIL,
  SERVER_ACCOUNT_NAME,
  SERVER_ACCOUNT_ROLE,
  resolveServerSeedCredentials,
  serverLoginLine,
} from "./server-account.mjs";
import { correctDec30CashExtra } from "./cash-extra-correction.mjs";
import { normalizeUserName } from "./user-name.mjs";

function genPassword() {
  return randomBytes(9).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10) + "7!";
}

// Server account (owner Dec 31, 2026; migration 268): ONE flagged
// account (users.is_server_account) whose only job is to keep the
// server on and show its status page. Created here — and only
// here — because the seed/launcher runs on the main install (the
// computer that runs the local server); a counter computer never
// runs the seed, so it never gains this account locally, and the
// app refuses this login anywhere except the main computer's own
// offline app anyway. The role carries NO permissions ('{}').
// Created ONCE: an existing flagged account (or the seed email)
// is left completely alone, so a password/PIN the owner changed
// in Users is never overwritten by a later start. Returns the
// login.txt line to record when (and only when) it created the
// account.
async function ensureServerAccount(client, tenantId, branchId, loginText) {
  const existing = await client.query(
    `SELECT id FROM users
      WHERE tenant_id = $1
        AND (is_server_account = true OR lower(email) = $2)
      LIMIT 1`,
    [tenantId, SERVER_ACCOUNT_EMAIL],
  );
  if (existing.rowCount > 0) return null;
  let role = await client.query(
    "SELECT id FROM roles WHERE tenant_id = $1 AND name = $2 LIMIT 1",
    [tenantId, SERVER_ACCOUNT_ROLE],
  );
  if (role.rowCount === 0) {
    role = await client.query(
      "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, $2, '{}') RETURNING id",
      [tenantId, SERVER_ACCOUNT_ROLE],
    );
  }
  const creds = resolveServerSeedCredentials(loginText);
  const user = await client.query(
    `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, is_server_account)
     VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
    [tenantId, branchId ?? null, role.rows[0].id, SERVER_ACCOUNT_NAME, creds.email],
  );
  await client.query(
    "INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES ($1, $2, $3, $4)",
    [user.rows[0].id, tenantId, await bcrypt.hash(creds.password, 10), await bcrypt.hash(creds.pin, 10)],
  );
  return serverLoginLine(creds);
}

export async function seedShop(adminUrl, offlineDir) {
  // Database recovery (57P03) par ruk kar retry — launcher ki
  // tarah seed bhi heal loop ki wajah na bane. Har retry par
  // naya client (failed pg client dobara connect nahi hota).
  let client = null;
  for (let attempt = 0; ; attempt++) {
    client = new pg.Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: 10_000,
      query_timeout: 45_000,
      statement_timeout: 45_000,
      lock_timeout: 10_000,
    });
    try { await client.connect(); break; }
    catch (e) {
      try { client.connection?.stream?.destroy(); } catch { /* gone */ }
      const starting = e && (e.code === "57P03" || e.code === "ECONNREFUSED" ||
        /database system is starting up/i.test(String(e.message || "")));
      if (!starting || attempt >= 120) throw e;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
  try {
    const existing = await client.query(
      "SELECT id, slug FROM tenants WHERE slug IN ('cashcarry', 'offline-demo') ORDER BY slug LIMIT 1",
    );
    // Fast path (owner Dec 17 audit: har phase timing): is version
    // par shop check ek dafa ho chuka ho aur tenant asal cashcarry
    // ho to ~15 upgrade/heal queries har start par dobara nahi.
    // Update par version badalta hai, heal phir chal jata hai;
    // live import apna login/branch heal khud karta hai.
    const seedMarker = join(offlineDir, `.seed-checked-${process.env.OFFLINE_VERSION || "dev"}`);
    if (existing.rowCount > 0 && existing.rows[0].slug === "cashcarry" && existsSync(seedMarker)) {
      return { seeded: false, tenantId: existing.rows[0].id, fastPath: true };
    }
    if (existing.rowCount > 0) {
      const tenantId = existing.rows[0].id;
      // Upgrade path: older builds seeded a demo store, so login
      // showed generic ASAN POS instead of the real shop.
      // Rename to the live shop identity + branding settings;
      // accounts and data stay exactly as they are.
      await client.query(
        `UPDATE tenants SET name = 'Alkareem Cash and Carry', slug = 'cashcarry',
                business_type = 'retail'
          WHERE id = $1 AND (name <> 'Alkareem Cash and Carry' OR slug <> 'cashcarry'
                OR business_type IS DISTINCT FROM 'retail')`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, brand_color, retail_receipt_shop_name, receipt_logo_url, retail_negative_stock_mode)
         VALUES ($1, '#c1272d', 'Alkareem Cash and Carry', '/branding/alkareem-logo-slip.png', 'allow')
         ON CONFLICT (tenant_id) DO UPDATE
           SET brand_color = COALESCE(tenant_settings.brand_color, EXCLUDED.brand_color),
               retail_receipt_shop_name = COALESCE(tenant_settings.retail_receipt_shop_name, EXCLUDED.retail_receipt_shop_name),
               receipt_logo_url = COALESCE(tenant_settings.receipt_logo_url, EXCLUDED.receipt_logo_url)
         WHERE tenant_settings.brand_color IS NULL
            OR tenant_settings.retail_receipt_shop_name IS NULL
            OR tenant_settings.receipt_logo_url IS NULL`,
        [tenantId],
      );
      // Out-of-stock popup (owner Dec 16): live mode is "allow"
      // (Yes/No popup). An install that never completed a sync
      // still carries the old seed "block" — align it now; after
      // a sync, tenant_settings pulls in full every time and
      // live stays the source of truth.
      await client.query(
        `UPDATE tenant_settings SET retail_negative_stock_mode = 'allow'
          WHERE tenant_id = $1
            AND retail_negative_stock_mode IS DISTINCT FROM 'allow'
            AND NOT EXISTS (
              SELECT 1 FROM offline_sync_state
               WHERE id = 1 AND full_import_completed_at IS NOT NULL
            )`,
        [tenantId],
      ).catch(() => {});
      await client.query(
        `UPDATE branches
            SET address = COALESCE(address, 'Chona wala Road, Hasilpur, 62F'),
                phone = COALESCE(phone, '03218852041, 03014862590')
          WHERE tenant_id = $1 AND name = 'Branch 1'
            AND (address IS NULL OR phone IS NULL)`,
        [tenantId],
      );
      // Remove demo naming/data from older builds (owner Dec 15:
      // demo naam/data hatao, asal naam). Demo items are deleted
      // only when no sale ever used them; real data is untouched.
      // Rename se bhi same-name duplicate nahi (owner Dec 19):
      // naam pehle se kisi aur user ka ho to purana naam rehta hai.
      await client.query(
        `UPDATE users SET full_name = 'Waqas'
          WHERE tenant_id = $1 AND full_name IN ('Demo Owner', 'Owner')
            AND NOT EXISTS (
              SELECT 1 FROM users x
               WHERE x.tenant_id = $1 AND x.id <> users.id
                 AND lower(regexp_replace(x.full_name, '[^a-zA-Z0-9]+', ' ', 'g')) = 'waqas')`,
        [tenantId],
      );
      await client.query(
        `UPDATE users SET full_name = 'Counter 1'
          WHERE tenant_id = $1 AND full_name = 'Demo Cashier'
            AND NOT EXISTS (
              SELECT 1 FROM users x
               WHERE x.tenant_id = $1 AND x.id <> users.id
                 AND lower(regexp_replace(x.full_name, '[^a-zA-Z0-9]+', ' ', 'g')) IN ('counter 1', 'counter1'))`,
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
      const demoProducts = await client.query(
        `SELECT 1 FROM products WHERE tenant_id = $1
           AND name IN ('Demo Tea 250g', 'Demo Sugar 1kg') LIMIT 1`,
        [tenantId],
      ).catch(() => ({ rowCount: 0 }));
      if (demoProducts.rowCount) await client.query(
        `DELETE FROM products p
          WHERE p.tenant_id = $1
            AND p.name IN ('Demo Tea 250g', 'Demo Sugar 1kg')
            AND NOT EXISTS (
              SELECT 1 FROM retail_sale_items l WHERE l.product_id = p.id
            )`,
        [tenantId],
      );
      // Har system alag login: Counter 2 account bhi ho taake
      // doosra counter apne account se login kare (single-login
      // rule ke saath ek account do jagah nahi khulta).
      let extraLoginLine = "";
      const counter2 = await client.query(
        "SELECT id FROM users WHERE tenant_id = $1 AND email = 'counter2@offline.local'",
        [tenantId],
      );
      // Same name wala user pehle se ho (live import / owner ka
      // banaya) to seed doosra Counter 2 kabhi nahi banayega.
      const counter2Name = await client.query(
        "SELECT full_name, email FROM users WHERE tenant_id = $1",
        [tenantId],
      ).catch(() => ({ rows: [] }));
      const counter2NameTaken = counter2Name.rows.some(
        (r) => !String(r.email ?? "").startsWith("deleted-")
          && normalizeUserName(r.full_name) === "counter 2",
      );
      if (counter2.rowCount === 0 && !counter2NameTaken) {
        let role = await client.query(
          "SELECT id FROM roles WHERE tenant_id = $1 AND name = 'counter' LIMIT 1",
          [tenantId],
        );
        if (role.rowCount === 0) {
          role = await client.query(
            "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, 'counter', '{}') RETURNING id",
            [tenantId],
          );
        }
        const branch = await client.query(
          "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at LIMIT 1",
          [tenantId],
        );
        const password = genPassword();
        const pin = String(randomInt(1000, 10000));
        const user = await client.query(
          `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
           VALUES ($1, $2, $3, 'Counter 2', 'counter2@offline.local') RETURNING id`,
          [tenantId, branch.rows[0]?.id ?? null, role.rows[0].id],
        );
        await client.query(
          "INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash) VALUES ($1, $2, $3, $4)",
          [user.rows[0].id, tenantId, await bcrypt.hash(password, 10), await bcrypt.hash(pin, 10)],
        );
        extraLoginLine = `Counter 2: counter2@offline.local / ${password} / PIN ${pin}`;
      }
      // Server account (owner Dec 31, 2026; migration 268): the
      // main install gains its one Server login on upgrade too —
      // created once, never re-credentialed (see the helper).
      let serverLine = null;
      try {
        const branchForServer = await client.query(
          "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at LIMIT 1",
          [tenantId],
        );
        const loginTextForServer = existsSync(join(offlineDir, "login.txt"))
          ? readFileSync(join(offlineDir, "login.txt"), "utf8")
          : null;
        serverLine = await ensureServerAccount(
          client,
          tenantId,
          branchForServer.rows[0]?.id ?? null,
          loginTextForServer,
        );
      } catch (e) {
        console.log(`[server-account] seed pass failed: ${e?.message || e}`);
      }
      // Local login self-heal (owner Dec 16): an install broken
      // by the old import deactivation reactivates Waqas +
      // Counter 1/2 on update/start, credentials from login.txt.
      try {
        const loginText = existsSync(join(offlineDir, "login.txt"))
          ? readFileSync(join(offlineDir, "login.txt"), "utf8")
          : null;
        // Simplified PINs (owner's direct order, Dec 31, 2026):
        // Owner 0 / Counter 1 → 1 / Counter 2 → 2, applied ONCE
        // per install. The marker file is the memory: while it
        // is absent heal applies the digits; afterwards login.txt
        // is rewritten to the same digits and the marker is
        // written, so no later start ever reverts a PIN the
        // owner changed himself.
        const simplifiedPinMarker = join(offlineDir, "pin-simple-197.done");
        const applySimplifiedPins = !existsSync(simplifiedPinMarker);
        const healed = await healLocalLogins(client, tenantId, loginText, {
          applySimplifiedPins,
        });
        if (applySimplifiedPins) {
          if (loginText) {
            writeFileSync(
              join(offlineDir, "login.txt"),
              rewriteLoginFilePins(loginText),
              { mode: 0o600 },
            );
          }
          writeFileSync(
            simplifiedPinMarker,
            JSON.stringify({ at: new Date().toISOString() }),
            { mode: 0o600 },
          );
        }
        // Login-name-changed notice (owner Dec 28, 2026): when
        // heal retired this PC's owner login in favour of the
        // live same-name account, persist WHICH name works now
        // so the login screen can say so — never a silent change.
        const noticeMarker = healed.find((h) => h.startsWith("notice:login-name:"));
        if (noticeMarker) {
          writeFileSync(
            join(offlineDir, "login-name-notice.json"),
            JSON.stringify({
              loginName: noticeMarker.slice("notice:login-name:".length),
              at: new Date().toISOString(),
            }),
            { mode: 0o600 },
          );
        }
      } catch { /* login heal is best-effort, never blocks start */ }
      // Branch mapping repair (owner Dec 16): existing installs
      // heal on update — users/locations/local rows pointing at
      // an inactive seed branch map onto Branch 1, no sync needed.
      await repairBranchMapping(client, tenantId).catch(() => {});
      // Cash Extra correction (owner Dec 30, 2026): reverses
      // the ONE wrong Cash Extra entry the Rs 0 settle wrote on
      // 27 Dec's card-only day. Keyed to that exact record —
      // a no-op on every other computer and after it has run.
      // The outcome is LOGGED, never swallowed (v1.1.192: the
      // old silent catch is how this correction vanished on the
      // owner's MAIN under 190/191), and the launcher ALSO runs
      // it standalone on every start — this seed pass is only
      // the second line of defence, never the only one.
      await correctDec30CashExtra(client, tenantId)
        .then((r) => console.log(`[cash-extra-correction] seed pass: ${JSON.stringify(r)}`))
        .catch((e) => console.log(`[cash-extra-correction] seed pass failed: ${e?.message || e}`));
      // login.txt is the real name; migrate the old demo file.
      try {
        const oldFile = join(offlineDir, "demo-login.txt");
        const loginFile = join(offlineDir, "login.txt");
        if (existsSync(oldFile) && !existsSync(loginFile)) {
          renameSync(oldFile, loginFile);
        }
        if (existsSync(loginFile)) {
          let text = readFileSync(loginFile, "utf8")
            .replace(/^.*offline login.*$/m, "Alkareem Cash and Carry offline login (this PC only — do not share)")
            .replace(/^Cashier:/m, "Counter 1:")
            .replace(/^Owner:/m, "Waqas (Owner):");
          if (extraLoginLine && !text.includes("counter2@offline.local")) {
            text = text.replace(/\n*$/, "\n") + extraLoginLine + "\n";
          }
          if (serverLine && !text.includes(SERVER_ACCOUNT_EMAIL)) {
            text = text.replace(/\n*$/, "\n") + serverLine + "\n";
          }
          writeFileSync(loginFile, text, { mode: 0o600 });
          chmodSync(loginFile, 0o600);
        } else if (extraLoginLine || serverLine) {
          writeFileSync(loginFile, [
            "Alkareem Cash and Carry offline login (this PC only — do not share)",
            ...(extraLoginLine ? [extraLoginLine] : []),
            ...(serverLine ? [serverLine] : []),
            "",
          ].join("\n"), { mode: 0o600 });
          chmodSync(loginFile, 0o600);
        }
      } catch { /* login file migration is best-effort */ }
      try { writeFileSync(seedMarker, new Date().toISOString()); } catch { /* best effort */ }
      return { seeded: false, tenantId };
    }

    const ownerPassword = genPassword();
    const counterPassword = genPassword();
    const counter2Password = genPassword();
    const ownerPin = String(randomInt(1000, 10000));
    const counterPin = String(randomInt(1000, 10000));
    const counter2Pin = String(randomInt(1000, 10000));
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
      `INSERT INTO tenant_settings (tenant_id, brand_color, retail_receipt_shop_name, receipt_logo_url, retail_negative_stock_mode)
       VALUES ($1, '#c1272d', 'Alkareem Cash and Carry', '/branding/alkareem-logo-slip.png', 'allow')`,
      [tenantId],
    );
    const location = await client.query(
      `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
       VALUES ($1, 'Main Store', 'store', $2) RETURNING id`,
      [tenantId, branchId],
    );
    void location;

    const roleIds = {};
    for (const [roleName, fullName, email, password, pin] of [
      ["owner", "Waqas", "owner@offline.local", ownerPassword, ownerPin],
      ["counter", "Counter 1", "counter@offline.local", counterPassword, counterPin],
      ["counter", "Counter 2", "counter2@offline.local", counter2Password, counter2Pin],
    ]) {
      if (!roleIds[roleName]) {
        const role = await client.query(
          "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, $2, $3) RETURNING id",
          [tenantId, roleName, JSON.stringify(roleName === "owner" ? { all: true } : {})],
        );
        roleIds[roleName] = role.rows[0].id;
      }
      const role = { rows: [{ id: roleIds[roleName] }] };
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
    // Server account (owner Dec 31, 2026; migration 268): fresh
    // installs get it in the same transaction, with the documented
    // default credentials (offline/server-account.mjs), written to
    // login.txt below like every other seed login.
    const freshServerLine = await ensureServerAccount(client, tenantId, branchId, null);
    await client.query("COMMIT");

    const loginFile = join(offlineDir, "login.txt");
    writeFileSync(
      loginFile,
      [
        "Alkareem Cash and Carry offline login (this PC only — do not share)",
        `Waqas (Owner): owner@offline.local / ${ownerPassword} / PIN ${ownerPin}`,
        `Counter 1: counter@offline.local / ${counterPassword} / PIN ${counterPin}`,
        `Counter 2: counter2@offline.local / ${counter2Password} / PIN ${counter2Pin}`,
        ...(freshServerLine ? [freshServerLine] : []),
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    chmodSync(loginFile, 0o600);
    try {
      writeFileSync(
        join(offlineDir, `.seed-checked-${process.env.OFFLINE_VERSION || "dev"}`),
        new Date().toISOString());
    } catch { /* best effort */ }
    console.log("[offline-pos] Alkareem Cash and Carry shop created. Login details: login.txt in the app data folder.");
    return { seeded: true, tenantId, branchId };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}
