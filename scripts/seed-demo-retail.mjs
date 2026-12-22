// Demo Cash & Carry seed (owner Dec 21, 2026) — idempotent, and the
// nightly reset simply re-runs this script: it deletes ONLY the
// demo tenant (slug "demo-retail", cascade) and rebuilds it from
// scratch in ONE transaction, so a failed run leaves yesterday's
// demo untouched.
//
//   DATABASE_URL=postgres://…/asantech_pos_demo_cashcarry \
//   DEMO_SEED_CONFIRM=demo-retail \
//   DEMO_OWNER_PASSWORD=… DEMO_PIN=… \
//   node scripts/seed-demo-retail.mjs
//
// Safety rails:
//   * DEMO_SEED_CONFIRM must equal the demo slug.
//   * The database name in DATABASE_URL must contain "demo"
//     (override only with DEMO_SEED_ALLOW_ANY_DB=1 — never on a
//     live database; this script deletes a tenant by slug).
//   * Connect as a role that can delete/provision tenants (the
//     same superuser/pos role scripts/seed.mjs uses).
//
// ONE demo login only (owner Dec 21, 2026: "filhal owner account
// bna do bsss"): username "demo1", role owner — no counter or
// supervisor login users. The plain username is stored as-is in
// users.email (Cash & Carry usernames have no @); login typed
// exactly "demo1" resolves through auth_lookup's exact match
// (migration 251) and the login form is a plain text Username
// field. The password and PIN are owner-chosen marketing
// credentials supplied ONLY by env at deploy/seed time
// (DEMO_OWNER_PASSWORD / DEMO_PIN, from the root-only server
// .env) — there are NO defaults in git, and the seed refuses to
// run without them. Re-running the seed (nightly reset) deletes
// and rebuilds the tenant, so it also restores these credentials.
//
// What it seeds: tenant "Demo Cash & Carry" (business_type retail,
// so ONLY retail screens exist — no restaurant/Menu/Roster/Karigar),
// one "Main Branch" (no address/phone), neutral blue branding,
// 72 generic products with barcodes/cost/retail/wholesale/stock,
// 8 generic customers, 6 generic suppliers, the single Owner
// login (till 99), and 6 sample sales today on the owner till
// whose totals tie exactly (subtotal − discount = total; stock
// deducted via sale batches).

import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const SLUG = "demo-retail";
const SHOP_NAME = "Demo Cash & Carry";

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
  // at login (see header). Owner till identity is 99.
  username: "demo1",
  role: "owner",
  till: 99,
};

// Generic catalogue: [name, category, unit, retail Rs, stock qty].
// Cost = 82% of retail, wholesale = 92% of retail (rounded to Rs).
const CATALOGUE = [
  ["Basmati Rice 5kg", "Grocery", "piece", 1850, 60],
  ["Basmati Rice 1kg", "Grocery", "piece", 390, 120],
  ["Wheat Flour 10kg", "Grocery", "piece", 1450, 45],
  ["Wheat Flour 5kg", "Grocery", "piece", 760, 70],
  ["Sugar 1kg", "Grocery", "piece", 165, 200],
  ["Sugar 5kg", "Grocery", "piece", 795, 50],
  ["Cooking Oil 1L", "Grocery", "piece", 545, 90],
  ["Cooking Oil 5L", "Grocery", "piece", 2650, 35],
  ["Desi Ghee 1kg", "Grocery", "piece", 1150, 40],
  ["Tea Leaves 250g", "Grocery", "piece", 480, 80],
  ["Tea Leaves 950g", "Grocery", "piece", 1690, 30],
  ["Milk Powder 400g", "Grocery", "piece", 720, 55],
  ["Red Lentils 1kg", "Grocery", "piece", 340, 85],
  ["Chickpeas 1kg", "Grocery", "piece", 420, 65],
  ["White Beans 1kg", "Grocery", "piece", 380, 60],
  ["Salt 800g", "Grocery", "piece", 70, 150],
  ["Red Chilli Powder 200g", "Spices", "piece", 260, 75],
  ["Turmeric Powder 200g", "Spices", "piece", 220, 75],
  ["Garam Masala 100g", "Spices", "piece", 310, 60],
  ["Black Pepper 100g", "Spices", "piece", 450, 40],
  ["Cumin Seeds 200g", "Spices", "piece", 390, 45],
  ["Coriander Powder 200g", "Spices", "piece", 210, 70],
  ["Biscuits Family Pack", "Snacks", "piece", 180, 140],
  ["Chocolate Bar 50g", "Snacks", "piece", 120, 180],
  ["Potato Chips Large", "Snacks", "piece", 150, 160],
  ["Salted Peanuts 200g", "Snacks", "piece", 280, 90],
  ["Mixed Nuts 500g", "Snacks", "piece", 1350, 25],
  ["Dates 500g", "Snacks", "piece", 650, 50],
  ["Cola Drink 1.5L", "Beverages", "piece", 190, 110],
  ["Cola Drink 345ml", "Beverages", "piece", 70, 240],
  ["Orange Juice 1L", "Beverages", "piece", 320, 70],
  ["Mineral Water 1.5L", "Beverages", "piece", 90, 200],
  ["Mineral Water 500ml", "Beverages", "piece", 50, 300],
  ["Energy Drink 250ml", "Beverages", "piece", 160, 100],
  ["Instant Noodles Pack", "Snacks", "piece", 85, 220],
  ["Pasta 400g", "Grocery", "piece", 240, 80],
  ["Tomato Ketchup 800g", "Grocery", "piece", 420, 55],
  ["Mayonnaise 500ml", "Grocery", "piece", 460, 45],
  ["Jam Mixed Fruit 450g", "Grocery", "piece", 380, 50],
  ["Honey 500g", "Grocery", "piece", 950, 30],
  ["Soap Bar 130g", "Personal Care", "piece", 140, 160],
  ["Shampoo 360ml", "Personal Care", "piece", 560, 65],
  ["Toothpaste 150g", "Personal Care", "piece", 290, 90],
  ["Toothbrush Soft", "Personal Care", "piece", 110, 140],
  ["Hand Wash 250ml", "Personal Care", "piece", 340, 70],
  ["Body Lotion 200ml", "Personal Care", "piece", 520, 45],
  ["Hair Oil 200ml", "Personal Care", "piece", 380, 55],
  ["Face Wash 100ml", "Personal Care", "piece", 450, 50],
  ["Laundry Detergent 1kg", "Household", "piece", 620, 75],
  ["Laundry Detergent 3kg", "Household", "piece", 1750, 30],
  ["Dish Wash Liquid 500ml", "Household", "piece", 330, 85],
  ["Floor Cleaner 1L", "Household", "piece", 410, 60],
  ["Bleach 1L", "Household", "piece", 260, 70],
  ["Tissue Box 150 Sheets", "Household", "piece", 230, 120],
  ["Toilet Paper 4 Rolls", "Household", "piece", 390, 80],
  ["Kitchen Towel Roll", "Household", "piece", 270, 75],
  ["Garbage Bags Large 30pc", "Household", "piece", 320, 65],
  ["Aluminium Foil Roll", "Household", "piece", 340, 55],
  ["Cling Film Roll", "Household", "piece", 290, 55],
  ["Match Box Pack of 10", "Household", "piece", 120, 150],
  ["Candle Pack of 6", "Household", "piece", 210, 60],
  ["AA Batteries 4pc", "Household", "piece", 360, 80],
  ["LED Bulb 12W", "Household", "piece", 420, 70],
  ["Notebook A4 200 Pages", "Stationery", "piece", 260, 90],
  ["Ball Pen Blue Pack of 10", "Stationery", "piece", 180, 110],
  ["Pencil Pack of 12", "Stationery", "piece", 150, 100],
  ["Eraser Pack of 4", "Stationery", "piece", 80, 120],
  ["Glue Stick 15g", "Stationery", "piece", 130, 85],
  ["Scissors Medium", "Stationery", "piece", 240, 50],
  ["Baby Diapers Medium 24pc", "Baby Care", "piece", 1250, 40],
  ["Baby Wipes 80pc", "Baby Care", "piece", 380, 75],
  ["Baby Shampoo 200ml", "Baby Care", "piece", 460, 45],
  ["Feeding Bottle 250ml", "Baby Care", "piece", 520, 35],
];

const CUSTOMERS = [
  "Ahmed Raza", "Fatima Noor", "Bilal Hussain", "Ayesha Khan",
  "Usman Tariq", "Maryam Iqbal", "Hassan Ali", "Zainab Shahid",
];
const SUPPLIERS = [
  "City Traders", "Fresh Foods Wholesale", "Daily Needs Distributors",
  "Metro General Supply", "Star Consumer Goods", "Green Valley Foods",
];

// Feature keys forced OFF for a retail tenant (mirror of
// offRowsForBusinessType("retail") in lib/business-type.ts — the
// business-type gate already forces these off; the rows make the
// stored state tell the same truth).
const OFF_FEATURE_KEYS = [
  "kds", "waiter", "rider", "reservations", "inventory",
  "staff_self_orders",
  "desi_kitchen_sections", "desi_signature", "desi_till_layout",
  "desi_special_orders", "desi_buffet", "desi_section_inventory",
  "bakery_karkhana", "bakery_advance_orders",
];

// Neutral demo colour scheme (blue/slate; success green = Cash+).
const COLOR_SCHEME = {
  light: {
    primary: "#2563eb", buttonBg: "#2563eb", buttonText: "#ffffff",
    accent: "#1d4ed8", success: "#10b981", background: "#f8fafc",
    surface: "#ffffff", text: "#0f172a",
  },
  dark: {
    primary: "#2563eb", buttonBg: "#2563eb", buttonText: "#ffffff",
    accent: "#60a5fa", success: "#10b981", background: "#0b1220",
    surface: "#111827", text: "#ffffff", // owner Dec 22: dark text white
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
      ownerHash, pinHash, "retail",
    ],
  );
  const tenantId = provisioned.rows[0].tenant_id;
  const branchId = provisioned.rows[0].branch_id;
  const ownerUserId = provisioned.rows[0].owner_user_id;

  // RLS context for everything below (works for pos_app too).
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [
    tenantId,
  ]);

  // One generic branch, no address/phone (nothing client-specific
  // can print on a slip). provision_tenant already made
  // "Main Branch" + "Main Store".
  await client.query(
    "UPDATE branches SET address = NULL, phone = NULL WHERE id = $1",
    [branchId],
  );

  // Neutral branding in settings: blue brand colour + full colour
  // scheme + slip shop name. No logo URL (text name prints).
  await client.query(
    `UPDATE tenant_settings
        SET brand_color = '#2563eb',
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

  // The ONLY login user: the provisioned owner (demo1). Stamp the
  // owner till identity (99) so till/My Today/drawer attribution
  // for demo1's own punching ties from the first login. No counter
  // or supervisor login users are created (owner Dec 21).
  await client.query(
    "UPDATE users SET till_counter_no = $2 WHERE id = $1",
    [ownerUserId, OWNER.till],
  );

  // Products + opening stock batches (Main Store location).
  const store = await client.query(
    `SELECT id FROM stock_locations
      WHERE tenant_id = $1 AND branch_id = $2 AND name = 'Main Store'
      LIMIT 1`,
    [tenantId, branchId],
  );
  const locationId = store.rows[0]?.id ?? null;
  const products = [];
  for (let i = 0; i < CATALOGUE.length; i++) {
    const [name, category, unit, retailRs, stock] = CATALOGUE[i];
    const retail = paisa(retailRs);
    const cost = paisa(Math.round(retailRs * 0.82));
    const wholesale = paisa(Math.round(retailRs * 0.92));
    const sku = `DEMO-${String(i + 1).padStart(3, "0")}`;
    const barcode = `896${String(100000000 + i + 1)}`;
    const p = await client.query(
      `INSERT INTO products
         (tenant_id, sku, barcode, name, category, cost_paisa,
          retail_price_paisa, wholesale_price_paisa, base_unit)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [tenantId, sku, barcode, name, category, cost, retail, wholesale, unit],
    );
    const batch = await client.query(
      `INSERT INTO stock_batches
         (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenantId, p.rows[0].id, `DEMO-B${i + 1}`, stock, cost, locationId],
    );
    products.push({
      id: p.rows[0].id, batchId: batch.rows[0].id, name, retail, stock,
    });
  }

  const customerIds = [];
  for (let i = 0; i < CUSTOMERS.length; i++) {
    const phone = `030000000${String(i + 1).padStart(2, "0")}`;
    const c = await client.query(
      `INSERT INTO customers (tenant_id, name, phone, phone_normalized)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [tenantId, CUSTOMERS[i], phone, `92${phone.slice(1)}`],
    );
    customerIds.push(c.rows[0].id);
  }
  for (let i = 0; i < SUPPLIERS.length; i++) {
    await client.query(
      `INSERT INTO suppliers (tenant_id, name, contact_name, phone)
       VALUES ($1,$2,$3,$4)`,
      [
        tenantId, SUPPLIERS[i], "Sales Desk",
        `032100000${String(i + 1).padStart(2, "0")}`,
      ],
    );
  }

  // Sample sales today on the owner till (counter_no 99, cashier
  // demo1 — the only login): [hoursAgo, customerIdx|null, method,
  // discountRs, [[productIdx, qty], …]]. Totals tie exactly.
  const SALES = [
    [5, 0, "cash", 0, [[0, 1], [4, 2], [9, 1]]],
    [4, null, "cash", 0, [[28, 2], [22, 3], [24, 2]]],
    [3, 1, "card", 100, [[6, 2], [10, 1], [48, 1], [40, 2]]],
    [2, null, "cash", 0, [[31, 6], [34, 4]]],
    [1, 2, "cash", 50, [[2, 1], [7, 1], [16, 2], [57, 1]]],
    [0, null, "card", 0, [[62, 2], [63, 1], [41, 1]]],
  ];
  let salesTotalPaisa = 0;
  for (let s = 0; s < SALES.length; s++) {
    const [hoursAgo, custIdx, method, discountRs, lines] = SALES[s];
    const lineRows = lines.map(([idx, qty]) => {
      const prod = products[idx];
      return { prod, qty, lineTotal: prod.retail * qty };
    });
    const subtotal = lineRows.reduce((a, l) => a + l.lineTotal, 0);
    const discount = paisa(discountRs);
    const total = subtotal - discount;
    salesTotalPaisa += total;
    const sale = await client.query(
      `INSERT INTO retail_sales
         (invoice_no, tenant_id, branch_id, counter_no, cashier_user_id,
          customer_id, status, payment_method, payment_status,
          amount_received_paisa, rate_type, subtotal_paisa,
          discount_paisa, total_paisa, given_paisa, change_paisa,
          sale_date, created_at, updated_at)
       VALUES ($1,$2,$3,99,$4,$5,'completed',$6,'paid',$7,'retail',
               $8,$9,$10,$7,0,CURRENT_DATE,
               now() - ($11 || ' hours')::interval,
               now() - ($11 || ' hours')::interval)
       RETURNING id`,
      [
        s + 1, tenantId, branchId, ownerUserId,
        custIdx === null ? null : customerIds[custIdx],
        method, total, subtotal, discount, total, String(hoursAgo),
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
        products: products.length,
        customers: CUSTOMERS.length,
        suppliers: SUPPLIERS.length,
        sampleSales: SALES.length,
        sampleSalesTotalRs: salesTotalPaisa / 100,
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
