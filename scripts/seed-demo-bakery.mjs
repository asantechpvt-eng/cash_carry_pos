// Demo Bakery seed (owner Dec 22, 2026: copy the retail demo
// same-to-same, add ALL bakery features, name only "Demo Bakery",
// English only, no branding) — idempotent, and the nightly reset
// simply re-runs this script: it deletes ONLY the demo tenant
// (slug "demo-bakery", cascade) and rebuilds it from scratch in
// ONE transaction, so a failed run leaves yesterday's demo
// untouched.
//
//   DATABASE_URL=postgres://…/asantech_pos_demo_bakery \
//   DEMO_SEED_CONFIRM=demo-bakery \
//   DEMO_OWNER_PASSWORD=… DEMO_PIN=… \
//   node scripts/seed-demo-bakery.mjs
//
// Safety rails (same as scripts/seed-demo-retail.mjs):
//   * DEMO_SEED_CONFIRM must equal the demo slug.
//   * The database name in DATABASE_URL must contain "demo"
//     (override only with DEMO_SEED_ALLOW_ANY_DB=1 — never on a
//     live database; this script deletes a tenant by slug).
//   * Connect as a role that can delete/provision tenants (the
//     same superuser/pos role scripts/seed.mjs uses).
//
// ONE demo login only: username "demo1", role owner, till 99,
// assigned to the default Main Branch — no counter or baker login
// users. The password and PIN are owner-chosen marketing
// credentials supplied ONLY by env at deploy/seed time
// (DEMO_OWNER_PASSWORD / DEMO_PIN, from the root-only server
// .env) — there are NO defaults in git, and the seed refuses to
// run without them. Re-running the seed (nightly reset) deletes
// and rebuilds the tenant, so it also restores these credentials.
//
// What it seeds: tenant "Demo Bakery" (business_type bakery, so
// the retail till/products/customers/suppliers/ledgers PLUS every
// bakery screen exist — no restaurant Menu/Roster/tables/waiter;
// multi_branch is forced OFF by the business-type gate, so the
// single Main Branch is the default everywhere), one "Main
// Branch" (no address/phone), neutral cocoa/cream branding, 38
// generic finished products, 14 raw materials in the Production
// store, 3 production sections (Bread Making, Cake Making,
// Biscuit Making), 6 recipes, 2 production orders (one completed
// today consuming raw stock into a finished batch, one in
// progress), 2 advance cake orders (advance paid, balance due),
// cake sizes/options/pickup slots, 8 generic customers and 6
// generic suppliers with exact ledger balances, supplier
// purchases as received GRNs matching the raw stock, and 6 sample
// sales today whose totals tie exactly. Generic names and
// 0300-00000xx phones only.
//
// Exact seeded figures (the script also prints them from the
// rows it wrote, and verifies the ledger sums before COMMIT):
//   Sales today: 6 bills, subtotal Rs 14,180 − discount Rs 120
//     = Rs 14,060 (cash Rs 4,760 + card Rs 7,100 + credit
//     Rs 2,200).
//   Money received today outside sales: credit payment Rs 1,200
//     cash + advance Rs 2,000 cash + advance Rs 1,500 card.
//   Customer ledger: receivable Rs 9,250 (Rs 1,000 + 4,500 +
//     3,750) − advance credit Rs 3,500 (Rs 2,000 + 1,500)
//     = net balance Rs 5,750.
//   Supplier payable: GRN purchases Rs 159,725 + opening
//     Rs 8,500 − payments Rs 103,225 = Rs 65,000.

import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const SLUG = "demo-bakery";
const SHOP_NAME = "Demo Bakery";

if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
if (process.env.DEMO_SEED_CONFIRM !== SLUG) {
  console.error(`Refusing: set DEMO_SEED_CONFIRM=${SLUG} to run the demo seed.`);
  process.exit(1);
}
const dbName = (() => {
  try {
    return new URL(DATABASE_URL).pathname.replace(/^\//, "");
  } catch {
    return "";
  }
})();
if (!dbName.includes("demo") && process.env.DEMO_SEED_ALLOW_ANY_DB !== "1") {
  console.error(
    `Refusing: database "${dbName}" does not look like a demo database ` +
      `(name must contain "demo").`,
  );
  process.exit(1);
}

// Env-only credentials, fail closed before any DB connection:
// no literal password/PIN defaults exist in this repo.
const OWNER_PASSWORD = process.env.DEMO_OWNER_PASSWORD;
const PIN = process.env.DEMO_PIN;
if (!OWNER_PASSWORD || OWNER_PASSWORD.length < 4) {
  console.error(
    "Refusing: set DEMO_OWNER_PASSWORD (owner-chosen, root-only server .env).",
  );
  process.exit(1);
}
if (!PIN || !/^\d{4,6}$/.test(PIN)) {
  console.error(
    "Refusing: set DEMO_PIN to a 4-6 digit PIN (owner-chosen, root-only server .env).",
  );
  process.exit(1);
}
const OWNER = {
  name: "Owner",
  // Plain username, no @ — stored in users.email exactly as typed
  // at login. Owner till identity is 99.
  username: "demo1",
  role: "owner",
  till: 99,
};

// Production sections (departments-as-sections, 169).
const SECTIONS = ["Bread Making", "Cake Making", "Biscuit Making"];

// Finished catalogue: [name, category, section, unit, retail Rs,
// cost Rs, stock qty, shelf-life days]. Wholesale = 92% of retail
// (rounded to Rs), like the retail demo.
const CATALOGUE = [
  ["White Bread Large", "Bread", "Bread Making", "piece", 180, 110, 60, 3],
  ["White Bread Small", "Bread", "Bread Making", "piece", 120, 75, 80, 3],
  ["Brown Bread", "Bread", "Bread Making", "piece", 220, 140, 40, 3],
  ["Milk Bread", "Bread", "Bread Making", "piece", 200, 125, 50, 3],
  ["Burger Bun Pack of 6", "Buns", "Bread Making", "piece", 240, 150, 45, 4],
  ["Hot Dog Bun Pack of 6", "Buns", "Bread Making", "piece", 240, 150, 35, 4],
  ["Dinner Roll Pack of 12", "Buns", "Bread Making", "piece", 300, 190, 30, 4],
  ["Plain Rusk 500g", "Rusks", "Bread Making", "piece", 280, 175, 70, 30],
  ["Cake Rusk 500g", "Rusks", "Bread Making", "piece", 340, 220, 60, 30],
  ["Bread Crumbs 500g", "Bread", "Bread Making", "piece", 200, 120, 25, 60],
  ["Chocolate Cake 1kg", "Cakes", "Cake Making", "piece", 2400, 1500, 12, 5],
  ["Vanilla Cake 1kg", "Cakes", "Cake Making", "piece", 2200, 1350, 10, 5],
  ["Black Forest Cake 1kg", "Cakes", "Cake Making", "piece", 2800, 1750, 8, 5],
  ["Pineapple Cake 1kg", "Cakes", "Cake Making", "piece", 2600, 1600, 8, 5],
  ["Fruit Cake 500g", "Cakes", "Cake Making", "piece", 900, 560, 20, 15],
  ["Marble Cake 500g", "Cakes", "Cake Making", "piece", 800, 500, 24, 15],
  ["Vanilla Cupcake", "Cakes", "Cake Making", "piece", 150, 85, 120, 4],
  ["Chocolate Cupcake", "Cakes", "Cake Making", "piece", 170, 95, 120, 4],
  ["Brownie", "Cakes", "Cake Making", "piece", 250, 140, 80, 7],
  ["Swiss Roll", "Cakes", "Cake Making", "piece", 450, 280, 40, 7],
  ["Butter Biscuits 500g", "Biscuits", "Biscuit Making", "piece", 650, 400, 50, 45],
  ["Coconut Biscuits 500g", "Biscuits", "Biscuit Making", "piece", 600, 370, 45, 45],
  ["Zeera Biscuits 500g", "Biscuits", "Biscuit Making", "piece", 550, 340, 55, 45],
  ["Chocolate Chip Cookies 400g", "Biscuits", "Biscuit Making", "piece", 750, 470, 40, 45],
  ["Nan Khatai 500g", "Biscuits", "Biscuit Making", "piece", 700, 430, 40, 45],
  ["Mixed Bakery Biscuits 1kg", "Biscuits", "Biscuit Making", "piece", 1100, 680, 30, 45],
  ["Chicken Patties", "Savoury", "Bread Making", "piece", 180, 105, 90, 2],
  ["Vegetable Patties", "Savoury", "Bread Making", "piece", 140, 80, 90, 2],
  ["Chicken Bread", "Savoury", "Bread Making", "piece", 350, 215, 45, 3],
  ["Pizza Slice", "Savoury", "Bread Making", "piece", 300, 180, 50, 2],
  ["Cream Roll", "Pastries", "Cake Making", "piece", 160, 90, 100, 3],
  ["Jam Roll", "Pastries", "Cake Making", "piece", 150, 85, 90, 3],
  ["Glazed Doughnut", "Pastries", "Cake Making", "piece", 180, 100, 80, 3],
  ["Chocolate Doughnut", "Pastries", "Cake Making", "piece", 200, 115, 80, 3],
  ["Mixed Sweets", "Sweets", "Cake Making", "kg", 1600, 1000, 25, 10],
  ["Gulab Jamun", "Sweets", "Cake Making", "kg", 1400, 880, 20, 10],
  ["Milk Barfi", "Sweets", "Cake Making", "kg", 1700, 1080, 18, 12],
  ["Jalebi", "Sweets", "Cake Making", "kg", 900, 520, 15, 3],
];

// Raw materials: [name, unit, cost Rs per unit, stock qty,
// supplier index]. is_sellable = false, so they never appear on
// the counter. Stock sits in the Production store. Each
// supplier's raw lines are exactly that supplier's received GRN
// below, so purchase total = raw stock value (Rs 159,725).
const RAW_MATERIALS = [
  ["Refined Flour", "kg", 150, 100, 0],
  ["Whole Wheat Flour", "kg", 140, 50, 0],
  ["Yeast", "kg", 900, 5, 0],
  ["Butter", "kg", 1800, 20, 1],
  ["Milk", "litre", 220, 40, 1],
  ["Fresh Cream", "litre", 800, 15, 1],
  ["Sugar", "kg", 165, 75, 2],
  ["Salt", "kg", 60, 10, 2],
  ["Cocoa Powder", "kg", 2400, 6, 3],
  ["Baking Powder", "kg", 700, 4, 3],
  ["Vanilla Essence", "litre", 1500, 2, 3],
  ["Cooking Oil", "litre", 550, 30, 3],
  ["Eggs", "piece", 35, 300, 4],
  ["Chicken", "kg", 650, 25, 4],
];

// Recipes: [finished product name, section, yield qty, lines:
// [raw material name, qty per yield]]. One active recipe per
// finished product; lines reference raw materials only.
const RECIPES = [
  ["White Bread Large", "Bread Making", 20, [
    ["Refined Flour", 10], ["Yeast", 0.2], ["Salt", 0.2],
    ["Sugar", 0.5], ["Cooking Oil", 0.5], ["Milk", 2],
  ]],
  ["Burger Bun Pack of 6", "Bread Making", 30, [
    ["Refined Flour", 12], ["Yeast", 0.3], ["Sugar", 1],
    ["Butter", 1.5], ["Milk", 3], ["Salt", 0.2],
  ]],
  ["Chocolate Cake 1kg", "Cake Making", 10, [
    ["Refined Flour", 4], ["Sugar", 5], ["Cocoa Powder", 1],
    ["Butter", 3], ["Eggs", 60], ["Milk", 2], ["Baking Powder", 0.2],
  ]],
  ["Butter Biscuits 500g", "Biscuit Making", 40, [
    ["Refined Flour", 10], ["Butter", 6], ["Sugar", 5],
    ["Eggs", 40], ["Vanilla Essence", 0.1],
  ]],
  ["Chicken Patties", "Bread Making", 50, [
    ["Refined Flour", 8], ["Butter", 4], ["Chicken", 5],
    ["Salt", 0.2], ["Cooking Oil", 2],
  ]],
  ["Cake Rusk 500g", "Bread Making", 30, [
    ["Refined Flour", 9], ["Sugar", 4], ["Eggs", 45],
    ["Butter", 2], ["Baking Powder", 0.15], ["Milk", 1.5],
  ]],
];

const CUSTOMERS = [
  "Ali Hassan", "Fatima Noor", "Bilal Ahmed", "Ayesha Khan",
  "Usman Tariq", "Maryam Iqbal", "Hassan Raza", "Zainab Shahid",
];
const SUPPLIERS = [
  "Flour and Grain Suppliers",
  "Dairy Fresh Suppliers",
  "Sugar and Sweeteners Company",
  "Baking Ingredients Wholesale",
  "Eggs and Poultry Suppliers",
  "Packaging and General Store",
];
// Supplier payments (Rs) against the GRNs / opening above.
// Payable per supplier: 10,000 / 20,000 / 5,000 / 15,000 /
// 10,000 / 5,000 = Rs 65,000 total.
const SUPPLIER_PAYMENTS_RS = [16500, 36800, 7975, 21700, 16750, 3500];
const SUPPLIER_OPENING_RS = [0, 0, 0, 0, 0, 8500];

// Feature keys forced OFF for a bakery tenant (mirror of
// offRowsForBusinessType("bakery") in lib/business-type.ts — the
// business-type gate already forces these off; the rows make the
// stored state tell the same truth). multi_branch OFF is what
// keeps a bakery single-shop on its default Main Branch.
const OFF_FEATURE_KEYS = [
  "kds", "waiter", "rider", "reservations", "inventory",
  "staff_self_orders",
  "desi_kitchen_sections", "desi_signature", "desi_till_layout",
  "desi_special_orders", "desi_buffet", "desi_section_inventory",
  "multi_branch",
];
// The bakery's own modules, stored ON so the stored state tells
// the same truth (absence would also mean enabled).
const ON_FEATURE_KEYS = [
  "bakery_karkhana", "bakery_advance_orders", "departments",
];

// Neutral demo colour scheme (cocoa/cream; success green = Cash+).
const COLOR_SCHEME = {
  light: {
    primary: "#7c4a21", buttonBg: "#7c4a21", buttonText: "#ffffff",
    accent: "#9a6a35", success: "#10b981", background: "#faf6ef",
    surface: "#ffffff", text: "#2b1d10",
  },
  dark: {
    primary: "#b07f45", buttonBg: "#7c4a21", buttonText: "#ffffff",
    accent: "#d9b380", success: "#10b981", background: "#17100a",
    surface: "#241a10", text: "#f7efe3",
  },
};

const paisa = (rs) => Math.round(rs * 100);

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");

  // Idempotent reset: drop the previous demo tenant (cascade).
  // audit_log is append-only (trigger audit_log_immutable, migration
  // 165) and its FK cascade would abort the tenant delete once any
  // demo visitor has generated audit rows — so clear ONLY this demo
  // tenant's audit rows first, trigger disabled inside this same
  // transaction (rollback re-enables it; seed connects as pos).
  await client.query(
    "ALTER TABLE audit_log DISABLE TRIGGER audit_log_immutable",
  );
  await client.query(
    "DELETE FROM audit_log WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = $1)",
    [SLUG],
  );
  await client.query("DELETE FROM tenants WHERE slug = $1", [SLUG]);
  await client.query(
    "ALTER TABLE audit_log ENABLE TRIGGER audit_log_immutable",
  );

  const ownerHash = await bcrypt.hash(OWNER_PASSWORD, 10);
  const pinHash = await bcrypt.hash(PIN, 10);
  const provisioned = await client.query(
    `SELECT tenant_id, branch_id, owner_user_id
       FROM provision_tenant($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      SHOP_NAME, SLUG, "Demo", 0, OWNER.name, OWNER.username,
      ownerHash, pinHash, "bakery",
    ],
  );
  const tenantId = provisioned.rows[0].tenant_id;
  const branchId = provisioned.rows[0].branch_id;
  const ownerUserId = provisioned.rows[0].owner_user_id;

  // RLS context for everything below (works for pos_app too).
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [
    tenantId,
  ]);

  // One generic branch, active, no address/phone (nothing
  // client-specific can print on a slip). provision_tenant already
  // made "Main Branch" + "Main Store"; with multi_branch forced
  // OFF it is the default branch on the till and every screen.
  await client.query(
    "UPDATE branches SET address = NULL, phone = NULL, is_active = true WHERE id = $1",
    [branchId],
  );

  // Neutral branding in settings: cocoa brand colour + full colour
  // scheme + slip shop name. No logo URL (text name prints).
  await client.query(
    `UPDATE tenant_settings
        SET brand_color = '#7c4a21',
            color_scheme = $2::jsonb,
            retail_receipt_shop_name = $3
      WHERE tenant_id = $1`,
    [tenantId, JSON.stringify(COLOR_SCHEME), SHOP_NAME],
  );

  for (const key of OFF_FEATURE_KEYS) {
    await client.query(
      `INSERT INTO tenant_features (tenant_id, feature_key, enabled, updated_at)
       VALUES ($1, $2, false, now())
       ON CONFLICT (tenant_id, feature_key)
       DO UPDATE SET enabled = false, updated_at = now()`,
      [tenantId, key],
    );
  }
  for (const key of ON_FEATURE_KEYS) {
    await client.query(
      `INSERT INTO tenant_features (tenant_id, feature_key, enabled, updated_at)
       VALUES ($1, $2, true, now())
       ON CONFLICT (tenant_id, feature_key)
       DO UPDATE SET enabled = true, updated_at = now()`,
      [tenantId, key],
    );
  }

  // The ONLY login user: the provisioned owner (demo1), assigned
  // to the default Main Branch with the owner till identity (99)
  // so till/My Today/drawer attribution ties from the first login.
  await client.query(
    "UPDATE users SET till_counter_no = $2, branch_id = $3, is_active = true WHERE id = $1",
    [ownerUserId, OWNER.till, branchId],
  );

  // Locations: the provisioned Main Store (finished goods, counter
  // FEFO) plus the Production store room (raw materials; finished
  // production batches land here and move to the shop through
  // Transfers). kind 'godown' is the internal store-room kind;
  // the visible name is English: "Production".
  const store = await client.query(
    `SELECT id FROM stock_locations
      WHERE tenant_id = $1 AND branch_id = $2 AND name = 'Main Store'
      LIMIT 1`,
    [tenantId, branchId],
  );
  const storeLocationId = store.rows[0]?.id ?? null;
  if (!storeLocationId) {
    throw new Error("Main Store location missing after provisioning");
  }
  const productionLoc = await client.query(
    `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
     VALUES ($1, 'Production', 'godown', $2) RETURNING id`,
    [tenantId, branchId],
  );
  const productionLocationId = productionLoc.rows[0].id;

  // Production sections.
  const sectionIds = new Map();
  for (const name of SECTIONS) {
    const s = await client.query(
      `INSERT INTO departments (tenant_id, branch_id, name, is_production_section)
       VALUES ($1, $2, $3, true) RETURNING id`,
      [tenantId, branchId, name],
    );
    sectionIds.set(name, s.rows[0].id);
  }

  // The owner also belongs to Bread Making so the My Section
  // screen shows live section data in the demo (the API returns a
  // plain "no section assigned" message otherwise).
  await client.query(
    "UPDATE users SET bakery_department_id = $2 WHERE id = $1",
    [ownerUserId, sectionIds.get("Bread Making")],
  );

  // Finished products + opening stock batches (Main Store).
  const products = new Map();
  for (let i = 0; i < CATALOGUE.length; i++) {
    const [name, category, section, unit, retailRs, costRs, stock, shelf] =
      CATALOGUE[i];
    const retail = paisa(retailRs);
    const cost = paisa(costRs);
    const wholesale = paisa(Math.round(retailRs * 0.92));
    const sku = `DEMO-B${String(i + 1).padStart(3, "0")}`;
    const barcode = `896${String(200000000 + i + 1)}`;
    const p = await client.query(
      `INSERT INTO products
         (tenant_id, sku, barcode, name, category, department_id,
          cost_paisa, retail_price_paisa, wholesale_price_paisa,
          base_unit, is_sellable, shelf_life_days)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11) RETURNING id`,
      [
        tenantId, sku, barcode, name, category, sectionIds.get(section),
        cost, retail, wholesale, unit, shelf,
      ],
    );
    const batch = await client.query(
      `INSERT INTO stock_batches
         (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa,
          location_id, expiry_date)
       VALUES ($1,$2,$3,$4,$5,$6, CURRENT_DATE + $7::int) RETURNING id`,
      [
        tenantId, p.rows[0].id, `DEMO-B${i + 1}`, stock, cost,
        storeLocationId, shelf,
      ],
    );
    products.set(name, {
      id: p.rows[0].id, batchId: batch.rows[0].id, name, retail, cost,
      unit, shelf,
    });
  }

  // Raw materials + opening stock batches (Production store).
  // Retail/wholesale mirror cost: raw materials are never sold.
  const rawMaterials = new Map();
  for (let i = 0; i < RAW_MATERIALS.length; i++) {
    const [name, unit, costRs, stock, supplierIdx] = RAW_MATERIALS[i];
    const cost = paisa(costRs);
    const sku = `DEMO-R${String(i + 1).padStart(3, "0")}`;
    const p = await client.query(
      `INSERT INTO products
         (tenant_id, sku, name, category, cost_paisa,
          retail_price_paisa, wholesale_price_paisa, base_unit,
          is_sellable)
       VALUES ($1,$2,$3,'Raw Materials',$4,$4,$4,$5,false) RETURNING id`,
      [tenantId, sku, name, cost, unit],
    );
    const batch = await client.query(
      `INSERT INTO stock_batches
         (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenantId, p.rows[0].id, `DEMO-R${i + 1}`, stock, cost, productionLocationId],
    );
    rawMaterials.set(name, {
      id: p.rows[0].id, batchId: batch.rows[0].id, name, cost, unit,
      stock, supplierIdx,
    });
  }

  // Customers (generic names, 0300-00000xx phones, credit line set
  // so credit sales work in the demo) and suppliers.
  const customerIds = [];
  for (let i = 0; i < CUSTOMERS.length; i++) {
    const phone = `030000000${String(i + 1).padStart(2, "0")}`;
    const c = await client.query(
      `INSERT INTO customers
         (tenant_id, name, phone, phone_normalized, credit_limit_paisa)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [tenantId, CUSTOMERS[i], phone, `92${phone.slice(1)}`, paisa(50000)],
    );
    customerIds.push(c.rows[0].id);
  }
  const supplierIds = [];
  for (let i = 0; i < SUPPLIERS.length; i++) {
    const phone = `030000000${String(i + 11).padStart(2, "0")}`;
    const s = await client.query(
      `INSERT INTO suppliers (tenant_id, name, contact_name, phone)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [tenantId, SUPPLIERS[i], "Sales Desk", phone],
    );
    supplierIds.push(s.rows[0].id);
  }

  // Supplier purchases: one POSTED GRN per raw-material supplier
  // (3 days ago; the Supplier Ledger counts only status='posted'
  // GRNs as payable — 'received' would leave every supplier with
  // a negative balance), items exactly the raw stock above, then a
  // part payment (1 day ago). The packaging supplier carries an
  // opening balance instead (no stocked goods). Payable ties:
  // Rs 159,725 + 8,500 − 103,225 = Rs 65,000.
  let purchasesPaisa = 0;
  for (let s = 0; s < SUPPLIERS.length; s++) {
    const lines = RAW_MATERIALS.filter((r) => r[4] === s);
    if (lines.length > 0) {
      const total = lines.reduce(
        (a, [, , costRs, stock]) => a + paisa(costRs) * stock, 0,
      );
      purchasesPaisa += total;
      const grn = await client.query(
        `INSERT INTO retail_grns
           (tenant_id, branch_id, supplier_id, supplier_name, grn_no,
            status, received_by, received_at, total_cost_paisa,
            created_by, created_at, updated_at, posted_by, posted_at)
         VALUES ($1,$2,$3,$4,$5,'posted',$6,
                 now() - interval '3 days',$7,$6,
                 now() - interval '3 days', now() - interval '3 days',
                 $6, now() - interval '3 days')
         RETURNING id`,
        [
          tenantId, branchId, supplierIds[s], SUPPLIERS[s],
          `GRN-${s + 1}`, ownerUserId, total,
        ],
      );
      for (const [name, , costRs, stock] of lines) {
        const raw = rawMaterials.get(name);
        await client.query(
          `INSERT INTO retail_grn_items
             (tenant_id, grn_id, product_id, qty, cost_paisa, batch_no)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            tenantId, grn.rows[0].id, raw.id, stock, paisa(costRs),
            `DEMO-R${RAW_MATERIALS.findIndex((r) => r[0] === name) + 1}`,
          ],
        );
      }
    }
    if (SUPPLIER_OPENING_RS[s] > 0) {
      await client.query(
        `INSERT INTO supplier_transactions
           (tenant_id, supplier_id, kind, amount_paisa, note,
            created_by, branch_id, created_at)
         VALUES ($1,$2,'opening',$3,'Opening balance',$4,$5,
                 now() - interval '3 days')`,
        [
          tenantId, supplierIds[s], paisa(SUPPLIER_OPENING_RS[s]),
          ownerUserId, branchId,
        ],
      );
    }
    await client.query(
      `INSERT INTO supplier_transactions
         (tenant_id, supplier_id, kind, amount_paisa, note,
          created_by, branch_id, payment_method, created_at)
       VALUES ($1,$2,'payment',$3,'Part payment',$4,$5,'cash',
               now() - interval '1 day')`,
      [
        tenantId, supplierIds[s], -paisa(SUPPLIER_PAYMENTS_RS[s]),
        ownerUserId, branchId,
      ],
    );
  }

  // Recipes.
  const recipeIds = new Map();
  for (const [finishedName, section, yieldQty, lines] of RECIPES) {
    const finished = products.get(finishedName);
    const r = await client.query(
      `INSERT INTO bakery_recipes
         (tenant_id, finished_product_id, name, yield_qty, yield_unit,
          department_id)
       VALUES ($1,$2,$3,$4,'piece',$5) RETURNING id`,
      [
        tenantId, finished.id, `${finishedName} Recipe`, yieldQty,
        sectionIds.get(section),
      ],
    );
    recipeIds.set(finishedName, r.rows[0].id);
    for (const [rawName, qty] of lines) {
      const raw = rawMaterials.get(rawName);
      await client.query(
        `INSERT INTO bakery_recipe_lines
           (tenant_id, recipe_id, ingredient_product_id, qty_per_yield, unit)
         VALUES ($1,$2,$3,$4,$5)`,
        [tenantId, r.rows[0].id, raw.id, qty, raw.unit],
      );
    }
  }

  // Production order PRD-1: White Bread Large, planned 20,
  // completed today exactly as the app completes a department
  // order — raw stock issued to Bread Making (Production store
  // batches fall), then consumed against the issue, finished
  // batch of 20 lands in Production at the exact raw cost per
  // unit (Rs 2,489.50 / 20 = Rs 124.48, the app's rounding), and
  // the product's standing cost becomes that production cost.
  const breadRecipe = RECIPES[0];
  const bread = products.get("White Bread Large");
  const prd1 = await client.query(
    `INSERT INTO bakery_production_orders
       (tenant_id, order_no, recipe_id, planned_qty, status,
        planned_date, produced_by, started_at, completed_at,
        actual_yield_qty, wastage_qty, department_id)
     VALUES ($1,'PRD-1',$2,20,'completed',CURRENT_DATE,$3,
             now() - interval '3 hours', now() - interval '2 hours',
             20,0,$4)
     RETURNING id`,
    [
      tenantId, recipeIds.get("White Bread Large"), ownerUserId,
      sectionIds.get("Bread Making"),
    ],
  );
  let prd1RawCostPaisa = 0;
  for (const [rawName, qty] of breadRecipe[3]) {
    const raw = rawMaterials.get(rawName);
    prd1RawCostPaisa += Math.round(qty * raw.cost);
    await client.query(
      `INSERT INTO bakery_production_order_items
         (tenant_id, production_order_id, ingredient_product_id,
          ingredient_name, qty_per_yield, unit, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [tenantId, prd1.rows[0].id, raw.id, rawName, qty, raw.unit],
    );
    const issue = await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'issue',$5,$6,'production_order',$7,
               'Issued for PRD-1',$8)
       RETURNING id`,
      [
        tenantId, sectionIds.get("Bread Making"), raw.id, qty,
        raw.batchId, raw.cost, prd1.rows[0].id, ownerUserId,
      ],
    );
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand - $2, updated_at = now()
        WHERE id = $1`,
      [raw.batchId, qty],
    );
    await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, source_movement_id, ref_type, ref_id,
          note, created_by)
       VALUES ($1,$2,$3,$4,'consume',$5,$6,$7,'production_order',$8,
               'Consumed by PRD-1',$9)`,
      [
        tenantId, sectionIds.get("Bread Making"), raw.id, -qty,
        raw.batchId, raw.cost, issue.rows[0].id, prd1.rows[0].id,
        ownerUserId,
      ],
    );
    await client.query(
      `INSERT INTO bakery_production_consumption
         (tenant_id, production_order_id, ingredient_product_id,
          batch_id, qty, cost_paisa, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [tenantId, prd1.rows[0].id, raw.id, raw.batchId, qty, raw.cost],
    );
  }
  const prd1UnitCostPaisa = Math.round(prd1RawCostPaisa / 20);
  await client.query(
    `INSERT INTO stock_batches
       (tenant_id, product_id, batch_no, expiry_date, qty_on_hand,
        cost_paisa, location_id)
     VALUES ($1,$2,'PRD-1', CURRENT_DATE + $3::int, 20, $4, $5)`,
    [
      tenantId, bread.id, bread.shelf, prd1UnitCostPaisa,
      productionLocationId,
    ],
  );
  await client.query("UPDATE products SET cost_paisa = $1 WHERE id = $2", [
    prd1UnitCostPaisa, bread.id,
  ]);

  // Production order PRD-2: Chocolate Cake 1kg, planned 10, in
  // progress (recipe snapshot taken, raw stock ISSUED to Cake
  // Making exactly like PRD-1's issue leg, nothing consumed yet —
  // without the issue the app refuses completion with
  // SECTION_STOCK_SHORT, so a prospect could never finish it).
  const prd2 = await client.query(
    `INSERT INTO bakery_production_orders
       (tenant_id, order_no, recipe_id, planned_qty, status,
        planned_date, produced_by, started_at, department_id)
     VALUES ($1,'PRD-2',$2,10,'in_progress',CURRENT_DATE,$3,
             now() - interval '1 hour',$4)
     RETURNING id`,
    [
      tenantId, recipeIds.get("Chocolate Cake 1kg"), ownerUserId,
      sectionIds.get("Cake Making"),
    ],
  );
  for (const [rawName, qty] of RECIPES[2][3]) {
    const raw = rawMaterials.get(rawName);
    await client.query(
      `INSERT INTO bakery_production_order_items
         (tenant_id, production_order_id, ingredient_product_id,
          ingredient_name, qty_per_yield, unit, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [tenantId, prd2.rows[0].id, raw.id, rawName, qty, raw.unit],
    );
    await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'issue',$5,$6,'production_order',$7,
               'Issued for PRD-2',$8)`,
      [
        tenantId, sectionIds.get("Cake Making"), raw.id, qty,
        raw.batchId, raw.cost, prd2.rows[0].id, ownerUserId,
      ],
    );
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand - $2, updated_at = now()
        WHERE id = $1`,
      [raw.batchId, qty],
    );
  }

  // Cake matrix basics so the Cakes screen is alive: sizes,
  // options and pickup slots (generic).
  const CAKE_SIZES = [
    ["1 kg", 1, 8, 2400], ["2 kg", 2, 16, 4600], ["3 kg", 3, 24, 6700],
  ];
  for (let i = 0; i < CAKE_SIZES.length; i++) {
    const [name, kg, servings, priceRs] = CAKE_SIZES[i];
    await client.query(
      `INSERT INTO bakery_cake_sizes
         (tenant_id, name, weight_kg, servings, base_price_paisa, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, name, kg, servings, paisa(priceRs), i],
    );
  }
  const CAKE_OPTIONS = [
    ["tier", "Two tiers", 1500, "flat"],
    ["filling", "Chocolate filling", 400, "per_kg"],
    ["filling", "Pineapple filling", 350, "per_kg"],
    ["decoration", "Fresh cream decoration", 500, "flat"],
    ["decoration", "Photo print decoration", 800, "flat"],
  ];
  for (let i = 0; i < CAKE_OPTIONS.length; i++) {
    const [kind, name, priceRs, mode] = CAKE_OPTIONS[i];
    await client.query(
      `INSERT INTO bakery_cake_options
         (tenant_id, kind, name, price_paisa, price_mode, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, kind, name, paisa(priceRs), mode, i],
    );
  }
  const PICKUP_SLOTS = [
    ["Morning 10 AM - 12 PM", "10:00", "12:00"],
    ["Afternoon 3 PM - 5 PM", "15:00", "17:00"],
    ["Evening 6 PM - 8 PM", "18:00", "20:00"],
  ];
  for (let i = 0; i < PICKUP_SLOTS.length; i++) {
    const [label, start, end] = PICKUP_SLOTS[i];
    await client.query(
      `INSERT INTO bakery_pickup_slots
         (tenant_id, label, start_time, end_time, max_orders, sort_order)
       VALUES ($1,$2,$3,$4,5,$5)`,
      [tenantId, label, start, end, i],
    );
  }

  // Advance cake orders: advance collected today (each payment
  // also posts ONE negative credit_transactions payment, exactly
  // like the app — the negative balance IS the customer's credit),
  // balance due on delivery.
  //   ADV-1: customer 1, 2 x Chocolate Cake 1kg = Rs 4,800,
  //          advance Rs 2,000 cash, balance Rs 2,800, tomorrow.
  //   ADV-2: customer 2, Black Forest Rs 2,800 + 12 x Vanilla
  //          Cupcake Rs 1,800 = Rs 4,600, advance Rs 1,500 card,
  //          balance Rs 3,100, in two days.
  const ADVANCE_ORDERS = [
    {
      orderNo: "ADV-1", customerIdx: 0, deliveryInDays: 1,
      flavour: "Chocolate", size: "1 kg", message: "Happy Birthday",
      advanceRs: 2000, method: "cash",
      lines: [["Chocolate Cake 1kg", 2]],
    },
    {
      orderNo: "ADV-2", customerIdx: 1, deliveryInDays: 2,
      flavour: "Black Forest", size: "1 kg", message: "Congratulations",
      advanceRs: 1500, method: "card",
      lines: [["Black Forest Cake 1kg", 1], ["Vanilla Cupcake", 12]],
    },
  ];
  for (const adv of ADVANCE_ORDERS) {
    const total = adv.lines.reduce(
      (a, [name, qty]) => a + products.get(name).retail * qty, 0,
    );
    const order = await client.query(
      `INSERT INTO bakery_advance_orders
         (tenant_id, order_no, customer_id, delivery_date, status,
          advance_paisa, total_paisa, cake_size, cake_flavour,
          message_on_cake, created_by)
       VALUES ($1,$2,$3, CURRENT_DATE + $4::int, 'partial', $5, $6,
               $7,$8,$9,$10)
       RETURNING id`,
      [
        tenantId, adv.orderNo, customerIds[adv.customerIdx],
        adv.deliveryInDays, paisa(adv.advanceRs), total, adv.size,
        adv.flavour, adv.message, ownerUserId,
      ],
    );
    for (const [name, qty] of adv.lines) {
      const prod = products.get(name);
      await client.query(
        `INSERT INTO bakery_advance_order_items
           (tenant_id, order_id, product_id, product_name, qty,
            unit_price_paisa)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [tenantId, order.rows[0].id, prod.id, name, qty, prod.retail],
      );
    }
    await client.query(
      `INSERT INTO bakery_advance_payments
         (tenant_id, order_id, amount_paisa, method, received_by)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        tenantId, order.rows[0].id, paisa(adv.advanceRs), adv.method,
        ownerUserId,
      ],
    );
    await client.query(
      `INSERT INTO credit_transactions
         (tenant_id, customer_id, kind, amount_paisa, note,
          created_by, payment_method, till_counter_no)
       VALUES ($1,$2,'payment',$3,$4,$5,$6,99)`,
      [
        tenantId, customerIds[adv.customerIdx], -paisa(adv.advanceRs),
        `Advance for ${adv.orderNo}`, ownerUserId, adv.method,
      ],
    );
  }

  // Older customer ledger rows: opening balances part-paid before
  // today, so today's money stays exactly the sales + the rows
  // marked today below.
  //   Customer 4: opening Rs 6,400, paid Rs 1,900 → Rs 4,500 due.
  //   Customer 5: opening Rs 3,750 → Rs 3,750 due.
  await client.query(
    `INSERT INTO credit_transactions
       (tenant_id, customer_id, kind, amount_paisa, note, created_by, created_at)
     VALUES ($1,$2,'opening',$3,'Opening balance',$4, now() - interval '4 days')`,
    [tenantId, customerIds[3], paisa(6400), ownerUserId],
  );
  await client.query(
    `INSERT INTO credit_transactions
       (tenant_id, customer_id, kind, amount_paisa, note, created_by,
        payment_method, till_counter_no, created_at)
     VALUES ($1,$2,'payment',$3,'Part payment',$4,'cash',99,
             now() - interval '1 day')`,
    [tenantId, customerIds[3], -paisa(1900), ownerUserId],
  );
  await client.query(
    `INSERT INTO credit_transactions
       (tenant_id, customer_id, kind, amount_paisa, note, created_by, created_at)
     VALUES ($1,$2,'opening',$3,'Opening balance',$4, now() - interval '2 days')`,
    [tenantId, customerIds[4], paisa(3750), ownerUserId],
  );

  // Sample sales today on the owner till (counter_no 99, cashier
  // demo1 — the only login): [hoursAgo, customerIdx|null, method,
  // discountRs, [[productName, qty], …]]. Totals tie exactly:
  // subtotal Rs 14,180 − discount Rs 120 = Rs 14,060.
  const SALES = [
    [5, null, "cash", 0, [
      ["White Bread Large", 2], ["Milk Bread", 1], ["Plain Rusk 500g", 1],
    ]],
    [4, null, "cash", 0, [
      ["Chicken Patties", 6], ["Cream Roll", 4],
    ]],
    [3, 1, "card", 120, [
      ["Chocolate Cake 1kg", 1], ["Chocolate Cupcake", 6],
    ]],
    [2, null, "cash", 0, [
      ["Butter Biscuits 500g", 2], ["Cake Rusk 500g", 2], ["Brown Bread", 1],
    ]],
    [1, 2, "credit", 0, [
      ["Mixed Sweets", 0.5], ["Gulab Jamun", 0.5], ["Nan Khatai 500g", 1],
    ]],
    [0, null, "card", 0, [
      ["Black Forest Cake 1kg", 1], ["Brownie", 4],
    ]],
  ];
  let salesTotalPaisa = 0;
  let salesCashPaisa = 0;
  let salesCardPaisa = 0;
  let salesCreditPaisa = 0;
  for (let s = 0; s < SALES.length; s++) {
    const [hoursAgo, custIdx, method, discountRs, lines] = SALES[s];
    const lineRows = lines.map(([name, qty]) => {
      const prod = products.get(name);
      return { prod, qty, lineTotal: Math.round(prod.retail * qty) };
    });
    const subtotal = lineRows.reduce((a, l) => a + l.lineTotal, 0);
    const discount = paisa(discountRs);
    const total = subtotal - discount;
    salesTotalPaisa += total;
    if (method === "cash") salesCashPaisa += total;
    else if (method === "card") salesCardPaisa += total;
    else salesCreditPaisa += total;
    const isCredit = method === "credit";
    const sale = await client.query(
      `INSERT INTO retail_sales
         (invoice_no, tenant_id, branch_id, counter_no, cashier_user_id,
          customer_id, status, payment_method, payment_status,
          amount_received_paisa, rate_type, subtotal_paisa,
          discount_paisa, total_paisa, given_paisa, change_paisa,
          sale_date, created_at, updated_at)
       VALUES ($1,$2,$3,99,$4,$5,'completed',$6,$7,$8,'retail',
               $9,$10,$11,$8,0,CURRENT_DATE,
               now() - ($12 || ' hours')::interval,
               now() - ($12 || ' hours')::interval)
       RETURNING id`,
      [
        s + 1, tenantId, branchId, ownerUserId,
        custIdx === null ? null : customerIds[custIdx],
        method, isCredit ? "unpaid" : "paid",
        isCredit ? 0 : total, subtotal, discount, total,
        String(hoursAgo),
      ],
    );
    for (const l of lineRows) {
      const item = await client.query(
        `INSERT INTO retail_sale_items
           (tenant_id, sale_id, product_id, product_name, qty,
            factor_to_base, base_qty, unit_price_paisa, line_total_paisa)
         VALUES ($1,$2,$3,$4,$5,1,$5,$6,$7) RETURNING id`,
        [
          tenantId, sale.rows[0].id, l.prod.id, l.prod.name, l.qty,
          l.prod.retail, l.lineTotal,
        ],
      );
      await client.query(
        `INSERT INTO retail_sale_batches (tenant_id, sale_item_id, batch_id, qty)
         VALUES ($1,$2,$3,$4)`,
        [tenantId, item.rows[0].id, l.prod.batchId, l.qty],
      );
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand - $2, updated_at = now()
          WHERE id = $1`,
        [l.prod.batchId, l.qty],
      );
    }
    if (isCredit) {
      // The credit sale posts to the customer ledger in full;
      // the part payment below leaves exactly Rs 1,000 due.
      await client.query(
        `INSERT INTO credit_transactions
           (tenant_id, customer_id, kind, amount_paisa, sale_id, note,
            created_by, till_counter_no)
         VALUES ($1,$2,'credit_sale',$3,$4,'Credit sale',$5,99)`,
        [
          tenantId, customerIds[custIdx], total, sale.rows[0].id,
          ownerUserId,
        ],
      );
      await client.query(
        `INSERT INTO credit_transactions
           (tenant_id, customer_id, kind, amount_paisa, note,
            created_by, payment_method, till_counter_no)
         VALUES ($1,$2,'payment',$3,'Part payment',$4,'cash',99)`,
        [tenantId, customerIds[custIdx], -paisa(1200), ownerUserId],
      );
    }
  }

  // Verify the exact figures from the rows just written before
  // COMMIT — a mismatch rolls the whole seed back, so the demo
  // can never come up with untied hisaab.
  const custBal = await client.query(
    `SELECT COALESCE(SUM(amount_paisa),0)::bigint AS net,
            COALESCE(SUM(amount_paisa) FILTER (WHERE amount_paisa > 0),0)::bigint AS receivable,
            COALESCE(-SUM(amount_paisa) FILTER (WHERE amount_paisa < 0),0)::bigint AS credit
       FROM credit_transactions WHERE tenant_id = $1`,
    [tenantId],
  );
  // Receivable/credit here are gross ledger movements; the
  // per-customer balances are the demo truth, computed below.
  const custPer = await client.query(
    `SELECT customer_id, SUM(amount_paisa)::bigint AS balance
       FROM credit_transactions WHERE tenant_id = $1
      GROUP BY customer_id`,
    [tenantId],
  );
  let receivablePaisa = 0;
  let advanceCreditPaisa = 0;
  for (const row of custPer.rows) {
    const bal = Number(row.balance);
    if (bal > 0) receivablePaisa += bal;
    else advanceCreditPaisa += -bal;
  }
  const suppPayable = await client.query(
    `SELECT
       (SELECT COALESCE(SUM(total_cost_paisa),0) FROM retail_grns
         WHERE tenant_id = $1 AND status = 'posted')
       + (SELECT COALESCE(SUM(amount_paisa),0) FROM supplier_transactions
           WHERE tenant_id = $1) AS payable`,
    [tenantId],
  );
  const stockValue = await client.query(
    `SELECT COALESCE(SUM(qty_on_hand * cost_paisa),0)::bigint AS value_paisa
       FROM stock_batches WHERE tenant_id = $1`,
    [tenantId],
  );
  const expected = {
    salesTotalPaisa: paisa(14060),
    customerNetPaisa: paisa(5750),
    receivablePaisa: paisa(9250),
    advanceCreditPaisa: paisa(3500),
    supplierPayablePaisa: paisa(65000),
    purchasesPaisa: paisa(159725),
  };
  const actual = {
    salesTotalPaisa,
    customerNetPaisa: Number(custBal.rows[0].net),
    receivablePaisa,
    advanceCreditPaisa,
    supplierPayablePaisa: Number(suppPayable.rows[0].payable),
    purchasesPaisa,
  };
  for (const [key, want] of Object.entries(expected)) {
    if (actual[key] !== want) {
      throw new Error(
        `Seed figure mismatch: ${key} = ${actual[key]} paisa, expected ${want}`,
      );
    }
  }

  await client.query("COMMIT");
  console.log(
    JSON.stringify(
      {
        ok: true,
        tenant: SHOP_NAME,
        slug: SLUG,
        tenantId,
        branch: "Main Branch",
        // Username/role only — never the password or PIN.
        users: [{ name: OWNER.name, username: OWNER.username, role: OWNER.role }],
        finishedProducts: CATALOGUE.length,
        rawMaterials: RAW_MATERIALS.length,
        sections: SECTIONS,
        recipes: RECIPES.length,
        productionOrders: ["PRD-1 completed", "PRD-2 in_progress"],
        productionRawCostRs: prd1RawCostPaisa / 100,
        productionUnitCostRs: prd1UnitCostPaisa / 100,
        advanceOrders: [
          { orderNo: "ADV-1", totalRs: 4800, advanceRs: 2000, balanceRs: 2800 },
          { orderNo: "ADV-2", totalRs: 4600, advanceRs: 1500, balanceRs: 3100 },
        ],
        customers: CUSTOMERS.length,
        suppliers: SUPPLIERS.length,
        sampleSales: SALES.length,
        sampleSalesTotalRs: salesTotalPaisa / 100,
        sampleSalesCashRs: salesCashPaisa / 100,
        sampleSalesCardRs: salesCardPaisa / 100,
        sampleSalesCreditRs: salesCreditPaisa / 100,
        customerReceivableRs: receivablePaisa / 100,
        customerAdvanceCreditRs: advanceCreditPaisa / 100,
        customerNetBalanceRs: actual.customerNetPaisa / 100,
        supplierPurchasesRs: purchasesPaisa / 100,
        supplierPayableRs: actual.supplierPayablePaisa / 100,
        stockValueRs: Number(stockValue.rows[0].value_paisa) / 100,
      },
      null,
      2,
    ),
  );
} catch (err) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("Demo seed failed (rolled back):", err.message);
  process.exit(1);
} finally {
  await client.end();
}
