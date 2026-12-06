// Tenant Backup & Export — server side: assembly, the safety snapshot,
// and the restore applier. Everything runs inside withTenant() so RLS
// scopes every query to the signed-in tenant; tenant_id is never taken
// from the client or from the file.
//
// RESTORE BOUNDARY (also stated in the Settings UI):
//   * Setup data is replaced from the file: branches, floors, tables,
//     tax profiles, payment methods, service charges, menu (categories,
//     items, variants, add-on groups/add-ons/links), deals, discount
//     reasons/rules, customers, suppliers, ingredients + recipes, and
//     the tenant/storefront/loyalty settings rows. Post-v1 sections —
//     kitchen stations + category routing, inventory sections, expense
//     categories + recurring templates, employee payroll profiles —
//     are replaced ONLY when the file carries them; a file without a
//     section leaves that table completely untouched. Item photos in
//     the bundle are written back by the caller after commit.
//   * The download is a ZIP bundle: data.json (the object assembled
//     here) + media/ with the tenant's uploaded item photos.
//   * Rows are kept with their ids (the slug check guarantees the file
//     belongs to THIS tenant, so its ids are this tenant's own).
//   * Reconcile order matters: most setup tables carry a natural
//     unique key on (tenant, name) — and the menu API RE-CREATES
//     variants/add-ons with fresh ids on every item edit, while other
//     rows are renamed in place. A naive insert of the file's rows
//     therefore collides with the current holder of a name. The
//     applier first clears the names of in-file rows that were
//     renamed, then prunes rows absent from the file (freeing every
//     remaining name), and only then upserts the file's rows.
//   * Rows that exist now but are NOT in the file are deleted — EXCEPT
//     anything accounting history still points at. Those are switched
//     off instead of deleted: branches are only ever deactivated
//     (orders.branch_id is ON DELETE CASCADE — deleting a branch would
//     erase its orders), and customers / suppliers / ingredients /
//     menu items referenced by orders, khata, loyalty, stock or
//     purchasing history are deactivated, never deleted.
//   * Orders & invoice history are NEVER touched by a restore.
//   * Staff: accounts missing from the system are created INACTIVE
//     with no password and no PIN (login impossible until the owner
//     sets a password). Existing accounts — including the restoring
//     owner's own — are never modified. Passwords/PINs are never in
//     the file, so there is nothing to restore them from.
//   * FBR settings: the api_token is a secret and is NEVER exported.
//     Restore upserts a branch's FBR row WITHOUT the token (the token
//     already on the server is preserved), and never deletes FBR rows.
//   * Current stock levels are a ledger (stock_movements), not setup —
//     restore does not move stock. Recipes are setup and ARE restored.

import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import { MEDIA_ROOT, PHOTO_FILE_RE, uploadedPhotoParts } from "./media";
import { createZip, type ZipEntry } from "./zip";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  encodeRestoreParam,
  parseBackupText,
  type BackupSummary,
  type ParsedBackup,
} from "./backup";
import { looksLikeZip, readZip, ZipError } from "./zip";

export const MAX_HISTORY_ORDERS = 50_000;
export const MAX_RESTORE_BYTES = 32 * 1024 * 1024;
const SAFETY_SNAPSHOTS_KEPT = 5;

type Row = Record<string, unknown>;

async function rows(
  client: PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<Row[]> {
  const r = await client.query(sql, params);
  return r.rows as Row[];
}

async function oneRow(
  client: PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<Row | null> {
  const r = await client.query(sql, params);
  return (r.rows[0] as Row) ?? null;
}

/** The tenant's own name/slug — read from the tenants table itself. */
export async function currentTenantIdentity(
  client: PoolClient,
  tenantId: string,
): Promise<{ id: string; slug: string; name: string } | null> {
  return oneRow(client, `SELECT id, slug, name FROM tenants WHERE id = $1`, [
    tenantId,
  ]) as Promise<{ id: string; slug: string; name: string } | null>;
}

/** Verify a PIN against the signed-in user's OWN pin hash. */
export async function verifyOwnPin(
  client: PoolClient,
  userId: string,
  pin: string,
): Promise<"ok" | "no-pin" | "wrong"> {
  const cred = await oneRow(
    client,
    `SELECT pin_hash FROM user_credentials WHERE user_id = $1`,
    [userId],
  );
  if (!cred || typeof cred.pin_hash !== "string" || !cred.pin_hash) {
    return "no-pin";
  }
  const ok = await bcrypt.compare(pin, cred.pin_hash as string);
  return ok ? "ok" : "wrong";
}

// ---------------------------------------------------------------------
// Export assembly
// ---------------------------------------------------------------------

export interface AssembledBackup {
  file: Record<string, unknown>;
  summary: BackupSummary;
}

export interface DecodedBackupUpload {
  value: unknown;
  /** media/ entries from a ZIP bundle (empty for a legacy JSON file). */
  media: ZipEntry[];
  format: "zip" | "json";
}

/**
 * Decode an uploaded backup file. The current format is the ZIP
 * bundle (data.json + media/); the pre-ZIP bare-JSON download is
 * still accepted so a backup the owner saved earlier keeps working.
 * Anything else — garbage, a truncated ZIP, a ZIP without data.json —
 * is refused with a plain message.
 */
export function decodeBackupUpload(
  bytes: Buffer,
): { ok: true; decoded: DecodedBackupUpload } | { ok: false; errors: string[] } {
  if (looksLikeZip(bytes)) {
    let entries: ZipEntry[];
    try {
      entries = readZip(bytes, {
        maxEntries: 20_000,
        maxEntryBytes: MAX_RESTORE_BYTES,
      });
    } catch (e) {
      return {
        ok: false,
        errors: [
          e instanceof ZipError
            ? e.message
            : "The ZIP file could not be read — it may be damaged",
        ],
      };
    }
    const dataEntry = entries.find((e) => e.name === "data.json");
    if (!dataEntry) {
      return {
        ok: false,
        errors: ["This ZIP does not contain a backup (no data.json inside)"],
      };
    }
    const parsed = parseBackupText(
      dataEntry.data.toString("utf8"),
      MAX_RESTORE_BYTES,
    );
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    return {
      ok: true,
      decoded: {
        value: parsed.value,
        media: entries.filter((e) => e.name.startsWith("media/")),
        format: "zip",
      },
    };
  }
  const parsed = parseBackupText(bytes.toString("utf8"), MAX_RESTORE_BYTES);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  return {
    ok: true,
    decoded: { value: parsed.value, media: [], format: "json" },
  };
}

export async function assembleBackup(
  client: PoolClient,
  tenantId: string,
): Promise<AssembledBackup> {
  const tenant = await currentTenantIdentity(client, tenantId);
  if (!tenant) throw new Error("Tenant not found");

  const q = (sql: string) => rows(client, sql);
  const branches = await q(
    `SELECT id, name, code, address, phone, is_active, opening_hours, created_at, updated_at
       FROM branches ORDER BY name`,
  );
  const floors = await q(
    `SELECT id, branch_id, name, is_active, sort_order, created_at, updated_at
       FROM floors ORDER BY sort_order, name`,
  );
  const tables = await q(
    `SELECT id, branch_id, floor_id, name, seats, is_active, sort_order, created_at, updated_at
       FROM dining_tables ORDER BY sort_order, name`,
  );
  const taxProfiles = await q(
    `SELECT id, name, rate_percent, is_default, is_active, prices_include_tax, created_at, updated_at
       FROM tax_profiles ORDER BY name`,
  );
  const paymentMethods = await q(
    `SELECT id, name, type, is_active, sort_order, is_credit, is_staff_self, is_owner_khata, created_at, updated_at
       FROM payment_methods ORDER BY sort_order, name`,
  );
  const serviceCharges = await q(
    `SELECT id, name, charge_type, value_percent, value_paisa, applies_to, is_active, sort_order, created_at, updated_at
       FROM service_charges ORDER BY sort_order, name`,
  );
  const categories = await q(
    `SELECT id, parent_id, name, is_active, sort_order, created_at, updated_at
       FROM menu_categories ORDER BY sort_order, name`,
  );
  const menuItems = await q(
    `SELECT id, category_id, name, name_ur, description, sku, price_paisa, tax_profile_id,
            is_available, sort_order, image_url, prep_minutes, kitchen_section, is_signature,
            created_at, updated_at
       FROM menu_items ORDER BY sort_order, name`,
  );
  const itemVariants = await q(
    `SELECT id, item_id, name, price_paisa, price_delta_paisa, sort_order, created_at, updated_at
       FROM item_variants ORDER BY sort_order, name`,
  );
  const addonGroups = await q(
    `SELECT id, name, min_select, max_select, sort_order, created_at, updated_at
       FROM addon_groups ORDER BY sort_order, name`,
  );
  const itemAddons = await q(
    `SELECT id, group_id, name, price_paisa, is_active, sort_order, created_at, updated_at
       FROM item_addons ORDER BY sort_order, name`,
  );
  const itemAddonGroups = await q(
    `SELECT item_id, group_id, sort_order, created_at
       FROM item_addon_groups ORDER BY sort_order`,
  );
  const discountReasons = await q(
    `SELECT id, name, is_active, sort_order, created_at, updated_at
       FROM discount_reasons ORDER BY sort_order, name`,
  );
  const discountRules = await q(
    `SELECT id, name, discount_type, value_percent, value_paisa, min_bill_paisa, cap_paisa,
            requires_approval, reason_id, valid_from, valid_to, is_active, created_at, updated_at
       FROM discount_rules ORDER BY name`,
  );
  const deals = await q(
    `SELECT id, name, description, price_paisa, valid_from, valid_to, weekdays, time_from, time_to,
            applies_to, is_active, sort_order, created_at, updated_at
       FROM deals ORDER BY sort_order, name`,
  );
  const dealItems = await q(
    `SELECT id, deal_id, item_id, qty, slot_label, sort_order, created_at
       FROM deal_items ORDER BY sort_order`,
  );
  const customers = await q(
    `SELECT id, name, phone, phone_normalized, phone2, email, address, notes, merged_into_id,
            is_active, is_owner_khata, date_of_birth, created_at, updated_at
       FROM customers ORDER BY name`,
  );
  const suppliers = await q(
    `SELECT id, name, contact_name, phone, email, address, notes, is_active, created_at, updated_at
       FROM suppliers ORDER BY name`,
  );
  const ingredients = await q(
    `SELECT id, name, unit, cost_per_unit_paisa, cost_rate_milli_paisa, reorder_level, is_active, sort_order,
            category, purchase_unit_label, purchase_unit_qty, custom_details, section_id, supplier_id,
            created_at, updated_at
       FROM ingredients ORDER BY sort_order, name`,
  );
  const recipes = await q(
    `SELECT id, menu_item_id, variant_id, created_at, updated_at
       FROM recipes ORDER BY created_at`,
  );
  const recipeLines = await q(
    `SELECT id, recipe_id, ingredient_id, qty_per_unit, kind, custom_name, custom_unit, custom_cost_paisa, created_at
       FROM recipe_lines ORDER BY created_at`,
  );
  const kitchenStations = await q(
    `SELECT id, branch_id, name, is_default, is_active, sort_order, created_at, updated_at
       FROM kitchen_stations ORDER BY sort_order, name`,
  );
  const categoryStations = await q(
    `SELECT branch_id, category_id, station_id, created_at, updated_at
       FROM category_stations ORDER BY created_at`,
  );
  const inventorySections = await q(
    `SELECT id, name, is_active, sort_order, created_at, updated_at
       FROM inventory_sections ORDER BY sort_order, name`,
  );
  const expenseCategories = await q(
    `SELECT c.id, c.name, c.account_id, a.code AS account_code, c.is_system, c.is_active, c.created_at, c.updated_at
       FROM expense_categories c
       LEFT JOIN accounts a ON a.id = c.account_id
      ORDER BY c.name`,
  );
  const expenseTemplates = await q(
    `SELECT id, branch_id, category_id, amount_paisa, day_of_month, note, paid_from, is_active, created_by, created_at, updated_at
       FROM expense_recurring_templates ORDER BY created_at`,
  );
  const employeeProfiles = await q(
    `SELECT id, user_id, designation, monthly_salary_paisa, salary_basis_days, join_date, employment_status,
            commission_percent, device_user_id, salary_type, daily_rate_paisa, leave_allowance_days,
            created_at, updated_at
       FROM employee_profiles ORDER BY created_at`,
  );

  // Single-row settings: to_jsonb captures every column at the current
  // schema version, so nothing silently goes missing. tenant_settings
  // holds no secrets; the FBR token lives in fbr_settings and is
  // deliberately NOT selected below (only non-secret columns).
  const tenantSettings = await oneRow(
    client,
    `SELECT to_jsonb(t) AS j FROM tenant_settings t WHERE t.tenant_id = $1`,
    [tenantId],
  );
  const storefrontSettings = await oneRow(
    client,
    `SELECT to_jsonb(t) AS j FROM storefront_settings t WHERE t.tenant_id = $1`,
    [tenantId],
  );
  const loyaltySettings = await oneRow(
    client,
    `SELECT to_jsonb(t) AS j FROM loyalty_settings t WHERE t.tenant_id = $1`,
    [tenantId],
  );
  const fbrSettings = await q(
    `SELECT id, branch_id, enabled, mode, pos_id, api_url, created_at, updated_at
       FROM fbr_settings ORDER BY created_at`,
  );

  // Staff identity only — email, name, role, branch, active. Credentials
  // are never selected, so they can never leak into a file.
  const staff = await q(
    `SELECT u.id, u.full_name, u.email, u.phone, u.branch_id, u.section_id, r.name AS role, u.is_active, u.created_at
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
      ORDER BY u.full_name`,
  );

  // Orders + invoices history (read-only context in the file).
  const totalOrders = await oneRow(client, `SELECT count(*)::int AS n FROM orders`);
  const historyOrders = await q(
    `SELECT id, branch_id, order_number, trading_day, type, table_id, customer_id, rider_user_id,
            status, source, online_status, subtotal_paisa, discount_total_paisa, discount_name,
            service_total_paisa, service_breakdown, tax_total_paisa, tax_breakdown,
            delivery_fee_paisa, grand_total_paisa,
            fbr_invoice_no, fbr_status, delivery_address, paid_at, created_at, updated_at
       FROM orders ORDER BY created_at DESC LIMIT ${MAX_HISTORY_ORDERS}`,
  );
  const orderIds = historyOrders.map((o) => o.id as string);
  const itemsByOrder = new Map<string, Row[]>();
  const paymentsByOrder = new Map<string, Row[]>();
  if (orderIds.length > 0) {
    const items = await rows(
      client,
      `SELECT id, order_id, item_id, deal_id, variant_id, name_snapshot, variant_name_snapshot,
              qty, unit_price_paisa, line_discount_paisa, tax_rate_percent, tax_paisa, addons,
              kot_round, is_voided, sort_order, created_at
         FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY sort_order`,
      [orderIds],
    );
    for (const it of items) {
      const list = itemsByOrder.get(it.order_id as string) ?? [];
      list.push(it);
      itemsByOrder.set(it.order_id as string, list);
    }
    const payments = await rows(
      client,
      `SELECT id, order_id, payment_method_id, method_name_snapshot, method_type_snapshot,
              amount_paisa, tendered_paisa, change_paisa, created_at
         FROM order_payments WHERE order_id = ANY($1::uuid[]) ORDER BY created_at`,
      [orderIds],
    );
    for (const p of payments) {
      const list = paymentsByOrder.get(p.order_id as string) ?? [];
      list.push(p);
      paymentsByOrder.set(p.order_id as string, list);
    }
  }
  const historyTruncated =
    (totalOrders?.n as number) > historyOrders.length;
  const history = historyOrders.map((o) => ({
    ...o,
    items: itemsByOrder.get(o.id as string) ?? [],
    payments: paymentsByOrder.get(o.id as string) ?? [],
  }));

  const file: Record<string, unknown> = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: new Date().toISOString(),
    tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
    data: {
      branches,
      floors,
      tables,
      tax_profiles: taxProfiles,
      payment_methods: paymentMethods,
      service_charges: serviceCharges,
      categories,
      menu_items: menuItems,
      item_variants: itemVariants,
      addon_groups: addonGroups,
      item_addons: itemAddons,
      item_addon_groups: itemAddonGroups,
      discount_reasons: discountReasons,
      discount_rules: discountRules,
      deals,
      deal_items: dealItems,
      customers,
      suppliers,
      ingredients,
      recipes,
      recipe_lines: recipeLines,
      kitchen_stations: kitchenStations,
      category_stations: categoryStations,
      inventory_sections: inventorySections,
      expense_categories: expenseCategories,
      expense_templates: expenseTemplates,
      employee_profiles: employeeProfiles,
      settings: {
        tenant_settings: (tenantSettings?.j as Row) ?? null,
        storefront_settings: (storefrontSettings?.j as Row) ?? null,
        loyalty_settings: (loyaltySettings?.j as Row) ?? null,
        fbr_settings: fbrSettings,
      },
      staff,
    },
    history: { truncated: historyTruncated, orders: history },
  };

  const summary: BackupSummary = {
    branches: branches.length,
    floors: floors.length,
    tables: tables.length,
    taxProfiles: taxProfiles.length,
    paymentMethods: paymentMethods.length,
    serviceCharges: serviceCharges.length,
    categories: categories.length,
    menuItems: menuItems.length,
    itemVariants: itemVariants.length,
    addonGroups: addonGroups.length,
    itemAddons: itemAddons.length,
    deals: deals.length,
    discountRules: discountRules.length,
    discountReasons: discountReasons.length,
    customers: customers.length,
    suppliers: suppliers.length,
    ingredients: ingredients.length,
    recipes: recipes.length,
    staff: staff.length,
    kitchenStations: kitchenStations.length,
    inventorySections: inventorySections.length,
    expenseCategories: expenseCategories.length,
    expenseTemplates: expenseTemplates.length,
    employeeProfiles: employeeProfiles.length,
    historyOrders: history.length,
    historyTruncated,
  };
  return { file, summary };
}

// ---------------------------------------------------------------------
// ZIP bundle — the download format: data.json + media/<photo files>.
// Only photos OUR upload path stored (per-tenant files on the media
// volume) travel in the bundle; external image URLs stay links.
// ---------------------------------------------------------------------

export interface MediaCollection {
  entries: ZipEntry[];
  /** Referenced photo files that were missing on disk. */
  missing: number;
}

export async function collectTenantMedia(
  client: PoolClient,
  tenantId: string,
): Promise<MediaCollection> {
  const itemRows = await rows(
    client,
    `SELECT DISTINCT image_url FROM menu_items WHERE image_url IS NOT NULL`,
  );
  const files = new Set<string>();
  for (const r of itemRows) {
    const parts = uploadedPhotoParts(r.image_url as string);
    if (parts && parts.tenantId === tenantId) files.add(parts.file);
  }
  const entries: ZipEntry[] = [];
  let missing = 0;
  for (const file of [...files].sort()) {
    try {
      const data = await readFile(path.join(MEDIA_ROOT, tenantId, file));
      entries.push({ name: `media/${file}`, data });
    } catch {
      missing++;
    }
  }
  return { entries, missing };
}

export interface AssembledZip {
  zip: Buffer;
  file: Record<string, unknown>;
  summary: BackupSummary;
  mediaCount: number;
  mediaMissing: number;
}

export async function assembleBackupZip(
  client: PoolClient,
  tenantId: string,
): Promise<AssembledZip> {
  const assembled = await assembleBackup(client, tenantId);
  const media = await collectTenantMedia(client, tenantId);
  const zip = createZip([
    {
      name: "data.json",
      data: Buffer.from(JSON.stringify(assembled.file, null, 2), "utf8"),
    },
    ...media.entries,
  ]);
  return {
    zip,
    file: assembled.file,
    summary: assembled.summary,
    mediaCount: media.entries.length,
    mediaMissing: media.missing,
  };
}

/**
 * Write the photos from a restored bundle back to the tenant's media
 * folder. Runs AFTER the database restore commits (files cannot roll
 * back with the transaction; a photo that fails to write is reported,
 * never fatal — the item rows already point at the path, and the owner
 * can re-upload a photo that didn't make it).
 */
export async function writeRestoredMedia(
  tenantId: string,
  entries: ZipEntry[],
): Promise<{ written: number; skipped: number }> {
  let written = 0;
  let skipped = 0;
  const dir = path.join(MEDIA_ROOT, tenantId);
  for (const entry of entries) {
    if (!entry.name.startsWith("media/")) continue;
    const file = entry.name.slice("media/".length);
    if (!PHOTO_FILE_RE.test(file)) {
      skipped++;
      continue;
    }
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, file), entry.data);
      written++;
    } catch {
      skipped++;
    }
  }
  return { written, skipped };
}

// ---------------------------------------------------------------------
// Safety snapshot — written to disk BEFORE any restore touches data.
// Location: the tenant media volume (MEDIA_DIR), next to the tenant's
// photos: <MEDIA_DIR>/<tenant_id>/backups/safety-<timestamp>.json.
// The app container cannot write the host's /var/backups (not mounted),
// and this directory is never served by the media route (it only serves
// photo files directly under the tenant folder).
// ---------------------------------------------------------------------

async function storeSafetyFile(
  tenantId: string,
  name: string,
  data: string | Buffer,
): Promise<string> {
  const dir = path.join(MEDIA_ROOT, tenantId, "backups");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), data);
  // Keep only the newest few snapshots per tenant (JSON and ZIP eras
  // share one retention list — the stamp sorts both the same way).
  const files = (await readdir(dir))
    .filter((f) => f.startsWith("safety-") && (f.endsWith(".json") || f.endsWith(".zip")))
    .sort();
  const excess = files.slice(0, Math.max(0, files.length - SAFETY_SNAPSHOTS_KEPT));
  for (const f of excess) {
    await unlink(path.join(dir, f)).catch(() => undefined);
  }
  return name;
}

export async function writeSafetySnapshot(
  tenantId: string,
  contents: string,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return storeSafetyFile(tenantId, `safety-${stamp}.json`, contents);
}

/** The pre-restore safety copy in the current (ZIP bundle) format. */
export async function writeSafetySnapshotZip(
  tenantId: string,
  zip: Buffer,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return storeSafetyFile(tenantId, `safety-${stamp}.zip`, zip);
}

const SAFETY_NAME_RE = /^safety-[0-9TZ.\-]+\.(json|zip)$/;

export interface SafetySnapshotInfo {
  name: string;
  bytes: number;
  createdAt: string;
}

/** Safety snapshots kept on the server for this tenant, newest first. */
export async function listSafetySnapshots(
  tenantId: string,
): Promise<SafetySnapshotInfo[]> {
  const dir = path.join(MEDIA_ROOT, tenantId, "backups");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: SafetySnapshotInfo[] = [];
  for (const name of names.filter((f) => SAFETY_NAME_RE.test(f)).sort().reverse()) {
    try {
      const buf = await readFile(path.join(dir, name));
      // The stamp is embedded in the name (ISO with - for : and .).
      const stamp = name.replace(/^safety-/, "").replace(/\.(json|zip)$/, "");
      out.push({ name, bytes: buf.length, createdAt: stamp });
    } catch {
      // A file that vanished mid-list is simply not offered.
    }
  }
  return out;
}

/** Read one safety snapshot for download. The name is strictly
 *  validated — it can never escape the tenant's backups folder. */
export async function readSafetySnapshot(
  tenantId: string,
  name: string,
): Promise<Buffer | null> {
  if (!SAFETY_NAME_RE.test(name)) return null;
  try {
    return await readFile(path.join(MEDIA_ROOT, tenantId, "backups", name));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------
// Restore applier — runs inside ONE withTenant transaction.
// ---------------------------------------------------------------------

export interface SectionResult {
  restored: number;
  removed: number;
  switchedOff: number;
}

export interface RestoreResult {
  sections: Record<string, SectionResult>;
  staffCreated: number;
  staffSkipped: number;
  staffSkippedNoRole: string[];
  employeeProfilesRestored: number;
  employeeProfilesSkipped: number;
}

function blankResult(): SectionResult {
  return { restored: 0, removed: 0, switchedOff: 0 };
}

/** Column → effective data type for one table (json detection for
 *  encodeRestoreParam: a jsonb column reports 'jsonb' directly; a
 *  USER-DEFINED type resolves through its udt_name). */
async function columnTypes(
  client: PoolClient,
  table: string,
): Promise<Map<string, string>> {
  const res = await client.query(
    `SELECT column_name, data_type, udt_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Map<string, string>(
    res.rows.map(
      (r: { column_name: string; data_type: string; udt_name: string }) => [
        r.column_name,
        r.data_type === "USER-DEFINED" ? r.udt_name : r.data_type,
      ],
    ),
  );
}

/** Insert-or-update rows by id, in chunks. Only listed columns travel;
 *  tenant_id is forced to the session tenant. Composite values bound
 *  for jsonb columns (ingredients.custom_details is a jsonb array,
 *  branches.opening_hours a jsonb object) are encoded via
 *  encodeRestoreParam — passed raw, node-pg would serialize an array
 *  as a Postgres array literal that jsonb rejects. */
async function upsertRows(
  client: PoolClient,
  tenantId: string,
  table: string,
  columns: string[],
  data: Row[],
): Promise<number> {
  if (data.length === 0) return 0;
  const types = await columnTypes(client, table);
  const cols = ["id", "tenant_id", ...columns.filter((c) => c !== "id" && c !== "tenant_id")];
  const updates = cols
    .filter((c) => c !== "id")
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(", ");
  const CHUNK = 100;
  let done = 0;
  for (let i = 0; i < data.length; i += CHUNK) {
    const chunk = data.slice(i, i + CHUNK);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => {
      const cells = cols.map((c) => {
        values.push(
          c === "tenant_id"
            ? tenantId
            : encodeRestoreParam(row[c] ?? null, types.get(c)),
        );
        return `$${values.length}`;
      });
      return `(${cells.join(", ")})`;
    });
    await client.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")}
       ON CONFLICT (id) DO UPDATE SET ${updates}`,
      values,
    );
    done += chunk.length;
  }
  return done;
}

/** Set one column on rows (two-pass parent linking, merged_into, …). */
async function patchColumn(
  client: PoolClient,
  table: string,
  column: string,
  data: Row[],
): Promise<void> {
  for (const row of data) {
    await client.query(
      `UPDATE ${table} SET ${column} = $2 WHERE id = $1`,
      [row.id, row[column] ?? null],
    );
  }
}

interface ReferenceCheck {
  table: string;
  column: string;
}

/**
 * Remove rows that exist now but are absent from the file.
 * `mode: "delete"` hard-deletes, but any id still referenced by one of
 * `references` (history tables) is switched off via `offColumn` instead.
 * `mode: "off-only"` never deletes (branches).
 */
async function pruneAbsent(
  client: PoolClient,
  table: string,
  keepIds: Set<string>,
  mode: "delete" | "off-only",
  offColumn: string,
  references: ReferenceCheck[] = [],
): Promise<SectionResult> {
  const result = blankResult();
  const current = await rows(client, `SELECT id FROM ${table}`);
  const absent = current
    .map((r) => r.id as string)
    .filter((id) => !keepIds.has(id));
  if (absent.length === 0) return result;

  if (mode === "off-only") {
    const r = await client.query(
      `UPDATE ${table} SET ${offColumn} = false WHERE id = ANY($1::uuid[]) AND ${offColumn} = true`,
      [absent],
    );
    result.switchedOff = r.rowCount ?? 0;
    return result;
  }

  const deletable: string[] = [];
  const switchOff: string[] = [];
  for (const id of absent) {
    let referenced = false;
    for (const ref of references) {
      const hit = await oneRow(
        client,
        `SELECT 1 AS x FROM ${ref.table} WHERE ${ref.column} = $1 LIMIT 1`,
        [id],
      );
      if (hit) {
        referenced = true;
        break;
      }
    }
    (referenced ? switchOff : deletable).push(id);
  }
  if (deletable.length > 0) {
    const r = await client.query(
      `DELETE FROM ${table} WHERE id = ANY($1::uuid[])`,
      [deletable],
    );
    result.removed = r.rowCount ?? 0;
  }
  if (switchOff.length > 0) {
    const r = await client.query(
      `UPDATE ${table} SET ${offColumn} = false WHERE id = ANY($1::uuid[]) AND ${offColumn} = true`,
      [switchOff],
    );
    result.switchedOff = r.rowCount ?? 0;
  }
  return result;
}

function mergePrune(into: SectionResult, extra: SectionResult): void {
  into.removed += extra.removed;
  into.switchedOff += extra.switchedOff;
}

/**
 * Free the natural unique keys before a restore upsert. Every
 * name-keyed setup table keys on (tenant_id, …, name); when a row was
 * RENAMED after the export, the file's row for that id carries the old
 * name — and another row may have been renamed INTO that name since.
 * For each in-file row whose current name differs from the file's,
 * park the current name on a per-row placeholder ('~r~' + id, unique
 * by construction). The upsert that follows then writes the file's
 * true names with nothing left holding them. Rows whose name already
 * matches are untouched.
 */
async function clearNaturalKeys(
  client: PoolClient,
  table: string,
  fileRows: Row[],
): Promise<void> {
  if (fileRows.length === 0) return;
  const fileNameById = new Map(
    fileRows.map((r) => [r.id as string, r.name as string]),
  );
  const ids = [...fileNameById.keys()];
  const current = await rows(
    client,
    `SELECT id, name FROM ${table} WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const changed = current
    .filter((r) => fileNameById.get(r.id as string) !== r.name)
    .map((r) => r.id as string);
  if (changed.length === 0) return;
  await client.query(
    `UPDATE ${table} SET name = '~r~' || id::text WHERE id = ANY($1::uuid[])`,
    [changed],
  );
}

/** Overlay a single-row settings object onto the tenant's row. Only
 *  keys that are real columns of the table are applied (schema-drift
 *  safe); tenant_id / created_at are never overwritten. */
async function restoreSingleRowSettings(
  client: PoolClient,
  tenantId: string,
  table: "tenant_settings" | "storefront_settings" | "loyalty_settings",
  fileRow: Row | null,
): Promise<void> {
  if (!fileRow) return;
  const types = await columnTypes(client, table);
  const realCols = new Set<string>(types.keys());
  await client.query(
    `INSERT INTO ${table} (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId],
  );
  const keys = Object.keys(fileRow).filter(
    (k) => realCols.has(k) && k !== "tenant_id" && k !== "created_at" && k !== "updated_at",
  );
  if (keys.length === 0) return;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  // jsonb settings values (tenant_settings.stock_reason_chips is a
  // jsonb ARRAY; till_panel_layout / home_widgets are jsonb objects)
  // must travel as JSON strings — encodeRestoreParam leaves every
  // scalar byte-identical to the previous raw pass.
  await client.query(
    `UPDATE ${table} SET ${sets}, updated_at = now() WHERE tenant_id = $1`,
    [tenantId, ...keys.map((k) => encodeRestoreParam(fileRow[k] ?? null, types.get(k)))],
  );
}

export async function applyRestore(
  client: PoolClient,
  tenantId: string,
  restoringUserId: string,
  backup: ParsedBackup,
): Promise<RestoreResult> {
  const S = backup.sections;
  const result: RestoreResult = {
    sections: {},
    staffCreated: 0,
    staffSkipped: 0,
    staffSkippedNoRole: [],
    employeeProfilesRestored: 0,
    employeeProfilesSkipped: 0,
  };
  const keep = (section: string) =>
    new Set(S[section].map((r) => r.id as string));
  // Optional sections: a file that doesn't carry one leaves that
  // table COMPLETELY untouched (no prune, no upsert).
  const has = (section: string) => backup.presentSections.includes(section);

  // ---- Settings single-rows ----------------------------------------
  await restoreSingleRowSettings(client, tenantId, "tenant_settings", backup.settings.tenant_settings);
  await restoreSingleRowSettings(client, tenantId, "storefront_settings", backup.settings.storefront_settings);
  await restoreSingleRowSettings(client, tenantId, "loyalty_settings", backup.settings.loyalty_settings);

  // ---- Phase 0: free the natural unique keys -----------------------
  // Runs BEFORE any upsert (see clearNaturalKeys): renamed rows park
  // their current name on a placeholder so the file's names are free.
  await clearNaturalKeys(client, "branches", S.branches);
  await clearNaturalKeys(client, "floors", S.floors);
  await clearNaturalKeys(client, "dining_tables", S.tables);
  await clearNaturalKeys(client, "tax_profiles", S.tax_profiles);
  await clearNaturalKeys(client, "payment_methods", S.payment_methods);
  await clearNaturalKeys(client, "service_charges", S.service_charges);
  await clearNaturalKeys(client, "addon_groups", S.addon_groups);
  await clearNaturalKeys(client, "item_addons", S.item_addons);
  await clearNaturalKeys(client, "item_variants", S.item_variants);
  await clearNaturalKeys(client, "discount_reasons", S.discount_reasons);
  await clearNaturalKeys(client, "discount_rules", S.discount_rules);
  await clearNaturalKeys(client, "deals", S.deals);
  if (has("inventory_sections")) {
    await clearNaturalKeys(client, "inventory_sections", S.inventory_sections);
  }
  if (has("expense_categories")) {
    await clearNaturalKeys(client, "expense_categories", S.expense_categories);
  }
  if (has("kitchen_stations")) {
    await clearNaturalKeys(client, "kitchen_stations", S.kitchen_stations);
  }

  // ---- Phase P: prune rows absent from the file --------------------
  // BEFORE the upserts, so a newer row that re-created a file row's
  // name (the menu API mints fresh variant/add-on ids on every edit)
  // is already gone when the file's row is inserted. Reverse
  // dependency order. History-referenced rows are switched off, never
  // deleted; branches are never deleted at all. Results accumulate in
  // `pruned` and merge into the section tallies after Phase A.
  const pruned: Record<string, SectionResult> = {};
  const acc = (section: string, extra: SectionResult) => {
    pruned[section] = pruned[section] ?? blankResult();
    mergePrune(pruned[section], extra);
  };
  acc("branches", await pruneAbsent(client, "branches", keep("branches"), "off-only", "is_active"));
  acc("deals", await pruneAbsent(client, "deals", keep("deals"), "delete", "is_active", [
    { table: "order_items", column: "deal_id" },
  ]));
  acc("discount_rules", await pruneAbsent(client, "discount_rules", keep("discount_rules"), "delete", "is_active"));
  acc("discount_reasons", await pruneAbsent(client, "discount_reasons", keep("discount_reasons"), "delete", "is_active"));
  // item_variants has no is_active flag and order_items.variant_id is
  // a NO ACTION foreign key: an absent variant that orders already
  // reference can neither be deleted nor switched off. Keep the row
  // (order history stays resolvable) but park its name on the same
  // placeholder, freeing the natural key for the file's generation.
  {
    const current = await rows(client, `SELECT id FROM item_variants`);
    const keepIds = keep("item_variants");
    const absent = current
      .map((r) => r.id as string)
      .filter((id) => !keepIds.has(id));
    const res = blankResult();
    if (absent.length > 0) {
      const referenced = new Set(
        (await rows(
          client,
          `SELECT DISTINCT variant_id AS id FROM order_items WHERE variant_id = ANY($1::uuid[])`,
          [absent],
        )).map((r) => r.id as string),
      );
      const deletable = absent.filter((id) => !referenced.has(id));
      const kept = absent.filter((id) => referenced.has(id));
      if (deletable.length > 0) {
        const r = await client.query(
          `DELETE FROM item_variants WHERE id = ANY($1::uuid[])`,
          [deletable],
        );
        res.removed = r.rowCount ?? 0;
      }
      if (kept.length > 0) {
        const r = await client.query(
          `UPDATE item_variants SET name = '~r~' || id::text WHERE id = ANY($1::uuid[])`,
          [kept],
        );
        res.switchedOff = r.rowCount ?? 0;
      }
    }
    acc("item_variants", res);
  }
  acc("item_addons", await pruneAbsent(client, "item_addons", keep("item_addons"), "delete", "is_active"));
  acc("addon_groups", await pruneAbsent(client, "addon_groups", keep("addon_groups"), "delete", "is_active"));
  acc("menu_items", await pruneAbsent(client, "menu_items", keep("menu_items"), "delete", "is_available", [
    { table: "order_items", column: "item_id" },
  ]));
  acc("categories", await pruneAbsent(client, "menu_categories", keep("categories"), "delete", "is_active", [
    { table: "menu_items", column: "category_id" },
  ]));
  acc("customers", await pruneAbsent(client, "customers", keep("customers"), "delete", "is_active", [
    { table: "orders", column: "customer_id" },
    { table: "khata_entries", column: "customer_id" },
    { table: "loyalty_ledger", column: "customer_id" },
  ]));
  acc("ingredients", await pruneAbsent(client, "ingredients", keep("ingredients"), "delete", "is_active", [
    { table: "stock_movements", column: "ingredient_id" },
    // goods_receipt_lines reach ingredients only through
    // purchase_order_lines (po_line_id), so this check covers GRNs too.
    { table: "purchase_order_lines", column: "ingredient_id" },
    { table: "branch_transfer_lines", column: "ingredient_id" },
    { table: "stock_count_lines", column: "ingredient_id" },
    { table: "production_recipe_lines", column: "ingredient_id" },
    { table: "production_recipes", column: "output_ingredient_id" },
  ]));
  acc("suppliers", await pruneAbsent(client, "suppliers", keep("suppliers"), "delete", "is_active", [
    { table: "purchase_orders", column: "supplier_id" },
  ]));
  acc("service_charges", await pruneAbsent(client, "service_charges", keep("service_charges"), "delete", "is_active"));
  acc("payment_methods", await pruneAbsent(client, "payment_methods", keep("payment_methods"), "delete", "is_active", [
    { table: "order_payments", column: "payment_method_id" },
  ]));
  acc("tax_profiles", await pruneAbsent(client, "tax_profiles", keep("tax_profiles"), "delete", "is_active", [
    { table: "menu_items", column: "tax_profile_id" },
  ]));
  acc("tables", await pruneAbsent(client, "dining_tables", keep("tables"), "delete", "is_active", [
    { table: "orders", column: "table_id" },
    { table: "reservations", column: "table_id" },
  ]));
  acc("floors", await pruneAbsent(client, "floors", keep("floors"), "delete", "is_active", [
    { table: "dining_tables", column: "floor_id" },
  ]));
  if (has("inventory_sections")) {
    acc("inventory_sections", await pruneAbsent(client, "inventory_sections", keep("inventory_sections"), "delete", "is_active", [
      { table: "ingredients", column: "section_id" },
      { table: "users", column: "section_id" },
      { table: "stock_demands", column: "section_id" },
    ]));
  }
  if (has("kitchen_stations")) {
    // kot_tickets.station_id is ON DELETE CASCADE — a station with
    // any ticket history must be switched off, never deleted.
    acc("kitchen_stations", await pruneAbsent(client, "kitchen_stations", keep("kitchen_stations"), "delete", "is_active", [
      { table: "kot_tickets", column: "station_id" },
      { table: "category_stations", column: "station_id" },
    ]));
  }
  if (has("expense_categories")) {
    acc("expense_categories", await pruneAbsent(client, "expense_categories", keep("expense_categories"), "delete", "is_active", [
      { table: "expenses", column: "category_id" },
    ]));
  }
  if (has("expense_templates")) {
    // Drafts cascade from their template; a template the file
    // doesn't have is one the owner removed after the backup.
    acc("expense_templates", await pruneAbsent(client, "expense_recurring_templates", keep("expense_templates"), "delete", "is_active"));
  }

  // ---- Phase A: upserts in dependency order -------------------------
  const branchRes = blankResult();
  branchRes.restored = await upsertRows(client, tenantId, "branches", [
    "name", "code", "address", "phone", "is_active", "opening_hours", "created_at", "updated_at",
  ], S.branches);
  result.sections.branches = branchRes;

  // Inventory sections (069) — restored early: ingredients and staff
  // rows further down reference them by id.
  if (has("inventory_sections")) {
    const secRes = blankResult();
    secRes.restored = await upsertRows(client, tenantId, "inventory_sections", [
      "name", "is_active", "sort_order", "created_at", "updated_at",
    ], S.inventory_sections);
    result.sections.inventory_sections = secRes;
  }

  // Kitchen stations: clear the default flags first so the
  // one-default-per-branch partial index never fights the file's
  // default row (same pattern as tax profiles below).
  if (has("kitchen_stations")) {
    await client.query(`UPDATE kitchen_stations SET is_default = false WHERE is_default = true`);
    const ksRes = blankResult();
    ksRes.restored = await upsertRows(client, tenantId, "kitchen_stations", [
      "branch_id", "name", "is_default", "is_active", "sort_order", "created_at", "updated_at",
    ], S.kitchen_stations);
    result.sections.kitchen_stations = ksRes;
  }

  // FBR settings per branch — token column is never written or deleted.
  for (const row of S.fbr_settings) {
    await client.query(
      `INSERT INTO fbr_settings (id, tenant_id, branch_id, enabled, mode, pos_id, api_url, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, now()), COALESCE($9, now()))
       ON CONFLICT (tenant_id, branch_id) DO UPDATE
         SET enabled = EXCLUDED.enabled, mode = EXCLUDED.mode,
             pos_id = EXCLUDED.pos_id, api_url = EXCLUDED.api_url,
             updated_at = now()`,
      [
        row.id, tenantId, row.branch_id, row.enabled ?? false,
        row.mode ?? "test", row.pos_id ?? null, row.api_url ?? null,
        row.created_at ?? null, row.updated_at ?? null,
      ],
    );
  }

  const floorRes = blankResult();
  floorRes.restored = await upsertRows(client, tenantId, "floors", [
    "branch_id", "name", "is_active", "sort_order", "created_at", "updated_at",
  ], S.floors);
  result.sections.floors = floorRes;

  const tableRes = blankResult();
  tableRes.restored = await upsertRows(client, tenantId, "dining_tables", [
    "branch_id", "floor_id", "name", "seats", "is_active", "sort_order", "created_at", "updated_at",
  ], S.tables);
  result.sections.tables = tableRes;

  // Tax profiles: clear the default flag first so the one-default
  // partial unique index never fights the incoming default row.
  await client.query(`UPDATE tax_profiles SET is_default = false WHERE is_default = true`);
  const taxRes = blankResult();
  taxRes.restored = await upsertRows(client, tenantId, "tax_profiles", [
    "name", "rate_percent", "is_default", "is_active", "prices_include_tax", "created_at", "updated_at",
  ], S.tax_profiles);
  result.sections.tax_profiles = taxRes;

  const payRes = blankResult();
  payRes.restored = await upsertRows(client, tenantId, "payment_methods", [
    "name", "type", "is_active", "sort_order", "is_credit", "is_staff_self", "is_owner_khata", "created_at", "updated_at",
  ], S.payment_methods);
  result.sections.payment_methods = payRes;

  const scRes = blankResult();
  scRes.restored = await upsertRows(client, tenantId, "service_charges", [
    "name", "charge_type", "value_percent", "value_paisa", "applies_to", "is_active", "sort_order", "created_at", "updated_at",
  ], S.service_charges);
  result.sections.service_charges = scRes;

  // Categories: insert with parents nulled first (a child may precede
  // its parent in the file), then link parents in a second pass.
  const catRes = blankResult();
  catRes.restored = await upsertRows(
    client, tenantId, "menu_categories",
    ["name", "is_active", "sort_order", "created_at", "updated_at"],
    S.categories,
  );
  await patchColumn(client, "menu_categories", "parent_id", S.categories);
  result.sections.categories = catRes;

  // Exact rates (070): a pre-070 backup has no cost_rate_milli_paisa
  // on its ingredient rows — derive it from the legacy rate with the
  // migration's own backfill rule (× 1000, exact) BEFORE the upsert,
  // so the restore neither writes NULL into the NOT NULL column nor
  // loses the rate's precision story (pre-070 rates were whole paisa,
  // so × 1000 loses nothing).
  for (const row of S.ingredients) {
    if (row.cost_rate_milli_paisa === undefined || row.cost_rate_milli_paisa === null) {
      row.cost_rate_milli_paisa = Number(row.cost_per_unit_paisa ?? 0) * 1000;
    }
  }
  const ingRes = blankResult();
  ingRes.restored = await upsertRows(client, tenantId, "ingredients", [
    "name", "unit", "cost_per_unit_paisa", "cost_rate_milli_paisa", "reorder_level", "is_active", "sort_order",
    "category", "purchase_unit_label", "purchase_unit_qty", "custom_details", "section_id", "supplier_id",
    "created_at", "updated_at",
  ], S.ingredients);
  result.sections.ingredients = ingRes;

  const supRes = blankResult();
  supRes.restored = await upsertRows(client, tenantId, "suppliers", [
    "name", "contact_name", "phone", "email", "address", "notes", "is_active", "created_at", "updated_at",
  ], S.suppliers);
  result.sections.suppliers = supRes;

  // Customers: merged_into links resolve in a second pass.
  const custRes = blankResult();
  custRes.restored = await upsertRows(
    client, tenantId, "customers",
    ["name", "phone", "phone_normalized", "phone2", "email", "address", "notes", "is_active", "is_owner_khata", "date_of_birth", "created_at", "updated_at"],
    S.customers,
  );
  await patchColumn(client, "customers", "merged_into_id", S.customers);
  result.sections.customers = custRes;

  const itemRes = blankResult();
  itemRes.restored = await upsertRows(client, tenantId, "menu_items", [
    "category_id", "name", "name_ur", "description", "sku", "price_paisa", "tax_profile_id",
    "is_available", "sort_order", "image_url", "prep_minutes", "kitchen_section", "is_signature", "created_at", "updated_at",
  ], S.menu_items);
  result.sections.menu_items = itemRes;

  const varRes = blankResult();
  varRes.restored = await upsertRows(client, tenantId, "item_variants", [
    "item_id", "name", "price_paisa", "price_delta_paisa", "sort_order", "created_at", "updated_at",
  ], S.item_variants);
  result.sections.item_variants = varRes;

  const agRes = blankResult();
  agRes.restored = await upsertRows(client, tenantId, "addon_groups", [
    "name", "min_select", "max_select", "sort_order", "created_at", "updated_at",
  ], S.addon_groups);
  result.sections.addon_groups = agRes;

  const iaRes = blankResult();
  iaRes.restored = await upsertRows(client, tenantId, "item_addons", [
    "group_id", "name", "price_paisa", "is_active", "sort_order", "created_at", "updated_at",
  ], S.item_addons);
  result.sections.item_addons = iaRes;

  // Item↔addon-group links: replaced wholesale from the file.
  await client.query(`DELETE FROM item_addon_groups`);
  for (const row of S.item_addon_groups) {
    await client.query(
      `INSERT INTO item_addon_groups (tenant_id, item_id, group_id, sort_order)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [tenantId, row.item_id, row.group_id, row.sort_order ?? 0],
    );
  }

  // Category → station routing: replaced wholesale from the file
  // (keyless rows, like item_addon_groups above).
  if (has("category_stations")) {
    await client.query(`DELETE FROM category_stations`);
    const csRes = blankResult();
    for (const row of S.category_stations) {
      await client.query(
        `INSERT INTO category_stations (tenant_id, branch_id, category_id, station_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [tenantId, row.branch_id, row.category_id, row.station_id],
      );
      csRes.restored++;
    }
    result.sections.category_stations = csRes;
  }

  const drRes = blankResult();
  drRes.restored = await upsertRows(client, tenantId, "discount_reasons", [
    "name", "is_active", "sort_order", "created_at", "updated_at",
  ], S.discount_reasons);
  result.sections.discount_reasons = drRes;

  const druleRes = blankResult();
  druleRes.restored = await upsertRows(client, tenantId, "discount_rules", [
    "name", "discount_type", "value_percent", "value_paisa", "min_bill_paisa", "cap_paisa",
    "requires_approval", "reason_id", "valid_from", "valid_to", "is_active", "created_at", "updated_at",
  ], S.discount_rules);
  result.sections.discount_rules = druleRes;

  const dealRes = blankResult();
  dealRes.restored = await upsertRows(client, tenantId, "deals", [
    "name", "description", "price_paisa", "valid_from", "valid_to", "weekdays", "time_from",
    "time_to", "applies_to", "is_active", "sort_order", "created_at", "updated_at",
  ], S.deals);
  result.sections.deals = dealRes;

  // Deal contents: replaced wholesale from the file.
  await client.query(`DELETE FROM deal_items`);
  const diRes = blankResult();
  diRes.restored = await upsertRows(client, tenantId, "deal_items", [
    "deal_id", "item_id", "qty", "slot_label", "sort_order", "created_at",
  ], S.deal_items);
  result.sections.deal_items = diRes;

  // Recipes: replaced wholesale (headers cascade their lines away).
  await client.query(`DELETE FROM recipes`);
  const recRes = blankResult();
  recRes.restored = await upsertRows(client, tenantId, "recipes", [
    "menu_item_id", "variant_id", "created_at", "updated_at",
  ], S.recipes);
  result.sections.recipes = recRes;
  const rlRes = blankResult();
  rlRes.restored = await upsertRows(client, tenantId, "recipe_lines", [
    "recipe_id", "ingredient_id", "qty_per_unit", "kind", "custom_name", "custom_unit", "custom_cost_paisa", "created_at",
  ], S.recipe_lines);
  result.sections.recipe_lines = rlRes;

  // Expense categories: the chart of accounts is NOT part of the
  // backup (it is seeded per tenant and never deleted), so the file's
  // account is resolved by its CODE inside this tenant; the file's
  // account_id is the fallback. Unresolvable = fail the restore
  // loudly (full rollback) rather than restore a broken category.
  if (has("expense_categories")) {
    const accountRows = await rows(client, `SELECT id, code FROM accounts`);
    const accountByCode = new Map(accountRows.map((a) => [String(a.code), a.id as string]));
    const accountIds = new Set(accountRows.map((a) => a.id as string));
    const prepared = S.expense_categories.map((row) => {
      const byCode =
        typeof row.account_code === "string" ? accountByCode.get(row.account_code) : undefined;
      const fallback =
        typeof row.account_id === "string" && accountIds.has(row.account_id)
          ? (row.account_id as string)
          : undefined;
      const accountId = byCode ?? fallback;
      if (!accountId) {
        throw new Error(
          `Expense category "${String(row.name)}" points at an account that does not exist in this business — restore stopped, nothing was changed`,
        );
      }
      return { ...row, account_id: accountId };
    });
    const ecRes = blankResult();
    ecRes.restored = await upsertRows(client, tenantId, "expense_categories", [
      "name", "account_id", "is_system", "is_active", "created_at", "updated_at",
    ], prepared);
    result.sections.expense_categories = ecRes;
  }

  // Recurring expense templates: created_by is remapped to the
  // restoring owner when the file's creator isn't an existing user
  // (e.g. their account was removed after the backup was taken).
  if (has("expense_templates")) {
    const userRows = await rows(client, `SELECT id FROM users`);
    const userIds = new Set(userRows.map((u) => u.id as string));
    const prepared = S.expense_templates.map((row) => ({
      ...row,
      created_by:
        typeof row.created_by === "string" && userIds.has(row.created_by)
          ? row.created_by
          : restoringUserId,
    }));
    const etRes = blankResult();
    etRes.restored = await upsertRows(client, tenantId, "expense_recurring_templates", [
      "branch_id", "category_id", "amount_paisa", "day_of_month", "note", "paid_from", "is_active", "created_by", "created_at", "updated_at",
    ], prepared);
    result.sections.expense_templates = etRes;
  }

  // Fold the Phase P prune tallies into the section results.
  for (const [section, res] of Object.entries(pruned)) {
    result.sections[section] = result.sections[section] ?? blankResult();
    mergePrune(result.sections[section], res);
  }

  // ---- Phase C: staff — create ONLY missing accounts ----------------
  // Existing accounts are never modified; the restoring owner's own
  // account is skipped before any matching. New accounts are created
  // inactive with NULL password + PIN: they cannot sign in until the
  // owner sets a password in Settings → Staff.
  const roleRows = await rows(client, `SELECT id, name FROM roles`);
  const roleByName = new Map(
    roleRows.map((r) => [String(r.name).toLowerCase(), r.id as string]),
  );
  const existing = await rows(client, `SELECT id, lower(email) AS email FROM users`);
  const existingIds = new Set(existing.map((r) => r.id as string));
  const existingEmails = new Set(
    existing.map((r) => r.email as string | null).filter(Boolean) as string[],
  );
  const existingIdByEmail = new Map(
    existing
      .filter((r) => typeof r.email === "string")
      .map((r) => [r.email as string, r.id as string]),
  );
  // Live section ids (post-restore state) — a created staff member
  // keeps the file's section only if that section exists now.
  const liveSectionIds = new Set(
    (await rows(client, `SELECT id FROM inventory_sections`)).map((r) => r.id as string),
  );
  // File user id → the actual user id it resolved to (existing or
  // newly created). Employee profiles below key off this map.
  const userIdMap = new Map<string, string>();
  for (const s of backup.staff) {
    const fileId = typeof s.id === "string" ? s.id : null;
    const email = typeof s.email === "string" ? s.email.toLowerCase() : null;
    if (fileId === restoringUserId) {
      if (fileId) userIdMap.set(fileId, restoringUserId);
      result.staffSkipped++;
      continue;
    }
    if ((fileId && existingIds.has(fileId)) || (email && existingEmails.has(email))) {
      if (fileId) {
        const actual =
          fileId && existingIds.has(fileId)
            ? fileId
            : email
              ? existingIdByEmail.get(email)
              : undefined;
        if (actual) userIdMap.set(fileId, actual);
      }
      result.staffSkipped++;
      continue;
    }
    const roleId = roleByName.get(String(s.role ?? "").toLowerCase());
    if (!roleId) {
      result.staffSkipped++;
      result.staffSkippedNoRole.push(String(s.full_name ?? email ?? "staff"));
      continue;
    }
    const sectionId =
      typeof s.section_id === "string" && liveSectionIds.has(s.section_id)
        ? s.section_id
        : null;
    const ins = await client.query(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, phone, is_active, section_id)
       VALUES ($1, $2, $3, $4, $5, $6, false, $7)
       RETURNING id`,
      [
        tenantId,
        (s.branch_id as string | null) ?? null,
        roleId,
        s.full_name,
        email,
        (s.phone as string | null) ?? null,
        sectionId,
      ],
    );
    const newId = (ins.rows[0] as { id: string }).id;
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, NULL, NULL)`,
      [newId, tenantId],
    );
    existingIds.add(newId);
    if (email) existingEmails.add(email);
    if (fileId) userIdMap.set(fileId, newId);
    result.staffCreated++;
  }

  // ---- Phase D: employee payroll profiles ---------------------------
  // Keyed by the RESOLVED user (Phase C's map), upserted on the
  // (tenant, user) identity. Profiles of staff rows that resolved to
  // nobody (skipped for a missing role, account never created) are
  // counted as skipped — never attached to the wrong person.
  if (has("employee_profiles")) {
    for (const p of S.employee_profiles) {
      const actualUserId =
        typeof p.user_id === "string" ? userIdMap.get(p.user_id) : undefined;
      if (!actualUserId) {
        result.employeeProfilesSkipped++;
        continue;
      }
      const upd = await client.query(
        `UPDATE employee_profiles SET
           designation = $3, monthly_salary_paisa = $4, salary_basis_days = $5,
           join_date = $6, employment_status = $7, commission_percent = $8,
           device_user_id = $9, salary_type = $10, daily_rate_paisa = $11,
           leave_allowance_days = $12, updated_at = now()
         WHERE tenant_id = $1 AND user_id = $2`,
        [
          tenantId,
          actualUserId,
          (p.designation as string | null) ?? null,
          (p.monthly_salary_paisa as number) ?? 0,
          (p.salary_basis_days as number) ?? 30,
          (p.join_date as string | null) ?? null,
          (p.employment_status as string) ?? "active",
          (p.commission_percent as number) ?? 0,
          (p.device_user_id as string | null) ?? null,
          (p.salary_type as string) ?? "fixed",
          (p.daily_rate_paisa as number) ?? 0,
          (p.leave_allowance_days as number | null) ?? null,
        ],
      );
      if ((upd.rowCount ?? 0) === 0) {
        await client.query(
          `INSERT INTO employee_profiles
             (tenant_id, user_id, designation, monthly_salary_paisa, salary_basis_days,
              join_date, employment_status, commission_percent, device_user_id,
              salary_type, daily_rate_paisa, leave_allowance_days)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            tenantId,
            actualUserId,
            (p.designation as string | null) ?? null,
            (p.monthly_salary_paisa as number) ?? 0,
            (p.salary_basis_days as number) ?? 30,
            (p.join_date as string | null) ?? null,
            (p.employment_status as string) ?? "active",
            (p.commission_percent as number) ?? 0,
            (p.device_user_id as string | null) ?? null,
            (p.salary_type as string) ?? "fixed",
            (p.daily_rate_paisa as number) ?? 0,
            (p.leave_allowance_days as number | null) ?? null,
          ],
        );
      }
      result.employeeProfilesRestored++;
    }
  }

  return result;
}
