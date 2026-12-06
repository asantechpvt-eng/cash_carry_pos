// Tenant Backup & Export — the file format, its validator, and the
// summary the owner sees before a restore.
//
// The file is the restaurant's OWN data, downloaded by the owner:
//   { format: "asantech-pos-backup", version: 1, exported_at, tenant,
//     data: { …setup sections… }, history: { orders (read-only) } }
//
// Two hard rules live here and in lib/backup-server.ts:
//   * NO credential material ever travels in a backup. Staff rows carry
//     identity only (email, name, role, active). The validator REJECTS
//     any file whose rows smuggle a password_hash / pin_hash key, so a
//     tampered file cannot inject one either — restore never reads them.
//   * History (orders / invoices) is export-only context. Restore never
//     reads `history`; the validator doesn't even check its shape beyond
//     counting it for the summary.
//
// This module is pure (no DB, no Next) so it is unit-tested directly.

export const BACKUP_FORMAT = "asantech-pos-backup";
export const BACKUP_VERSION = 1;

/** Row-count ceilings per section — a backup bigger than this is not a
 *  backup, it's an abuse attempt; restore refuses it. */
export const SECTION_CAPS: Record<string, number> = {
  branches: 500,
  floors: 2_000,
  tables: 5_000,
  tax_profiles: 500,
  payment_methods: 500,
  service_charges: 500,
  categories: 5_000,
  menu_items: 50_000,
  item_variants: 100_000,
  addon_groups: 5_000,
  item_addons: 50_000,
  item_addon_groups: 100_000,
  deals: 10_000,
  deal_items: 100_000,
  discount_reasons: 1_000,
  discount_rules: 5_000,
  customers: 200_000,
  suppliers: 20_000,
  ingredients: 50_000,
  recipes: 50_000,
  recipe_lines: 200_000,
  staff: 5_000,
  fbr_settings: 500,
  kitchen_stations: 500,
  category_stations: 10_000,
  inventory_sections: 500,
  expense_categories: 1_000,
  expense_templates: 5_000,
  employee_profiles: 5_000,
};

/** Array sections under `data`, in dependency order. */
export const DATA_SECTIONS = [
  "branches",
  "floors",
  "tables",
  "tax_profiles",
  "payment_methods",
  "service_charges",
  "categories",
  "ingredients",
  "suppliers",
  "customers",
  "menu_items",
  "item_variants",
  "addon_groups",
  "item_addons",
  "item_addon_groups",
  "discount_reasons",
  "discount_rules",
  "deals",
  "deal_items",
  "recipes",
  "recipe_lines",
] as const;

export type DataSection = (typeof DATA_SECTIONS)[number];

/**
 * Sections added after format v1 shipped (kitchen stations + routing,
 * inventory sections, expense categories/templates, employee payroll
 * profiles). They are OPTIONAL in the file: a backup written by an
 * older version simply doesn't carry them, and restore then leaves
 * those tables completely untouched (see `presentSections`). A file
 * that DOES carry one must carry it whole and valid.
 */
export const OPTIONAL_SECTIONS = [
  "kitchen_stations",
  "category_stations",
  "inventory_sections",
  "expense_categories",
  "expense_templates",
  "employee_profiles",
] as const;

export type OptionalSection = (typeof OPTIONAL_SECTIONS)[number];

export interface BackupSummary {
  branches: number;
  floors: number;
  tables: number;
  taxProfiles: number;
  paymentMethods: number;
  serviceCharges: number;
  categories: number;
  menuItems: number;
  itemVariants: number;
  addonGroups: number;
  itemAddons: number;
  deals: number;
  discountRules: number;
  discountReasons: number;
  customers: number;
  suppliers: number;
  ingredients: number;
  recipes: number;
  staff: number;
  kitchenStations: number;
  inventorySections: number;
  expenseCategories: number;
  expenseTemplates: number;
  employeeProfiles: number;
  historyOrders: number;
  historyTruncated: boolean;
}

export interface BackupTenant {
  id: string;
  slug: string;
  name: string;
}

export interface ParsedBackup {
  tenant: BackupTenant;
  exportedAt: string | null;
  /**
   * Sections actually present in the file. Mandatory sections are
   * always listed; OPTIONAL_SECTIONS appear only when the file carries
   * them — restore must not touch a table whose section is absent.
   */
  presentSections: string[];
  /** data[section] row arrays, keyed by section name (+ fbr_settings). */
  sections: Record<string, Record<string, unknown>[]>;
  /** data.settings single-row objects (may be null per key). */
  settings: {
    tenant_settings: Record<string, unknown> | null;
    storefront_settings: Record<string, unknown> | null;
    loyalty_settings: Record<string, unknown> | null;
  };
  staff: Record<string, unknown>[];
  summary: BackupSummary;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

const CREDENTIAL_KEYS = ["password_hash", "pin_hash", "password", "pin"];

function hasCredentialKey(row: Record<string, unknown>): string | null {
  for (const k of CREDENTIAL_KEYS) {
    if (k in row) return k;
  }
  return null;
}

function rowsOf(
  data: Record<string, unknown>,
  section: string,
  errors: string[],
): Record<string, unknown>[] {
  const v = data[section];
  if (v === undefined) {
    errors.push(`Missing section: data.${section}`);
    return [];
  }
  if (!Array.isArray(v)) {
    errors.push(`data.${section} must be a list`);
    return [];
  }
  const cap = SECTION_CAPS[section] ?? 100_000;
  if (v.length > cap) {
    errors.push(`data.${section} has ${v.length} rows — over the limit of ${cap}`);
  }
  const out: Record<string, unknown>[] = [];
  for (const row of v) {
    if (!isObj(row)) {
      errors.push(`data.${section} contains a row that is not an object`);
      return [];
    }
    out.push(row);
  }
  return out;
}

/** Ids of a section (validated uuids), or null after pushing an error. */
function idSet(
  section: string,
  rows: Record<string, unknown>[],
  errors: string[],
): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!isUuid(row.id)) {
      errors.push(`data.${section}: every row needs a valid id`);
      return ids;
    }
    if (ids.has(row.id)) {
      errors.push(`data.${section}: duplicate id ${row.id}`);
      return ids;
    }
    ids.add(row.id);
  }
  return ids;
}

function checkRef(
  errors: string[],
  section: string,
  row: Record<string, unknown>,
  field: string,
  targets: Set<string>,
  targetName: string,
  nullable: boolean,
): void {
  const v = row[field];
  if (v === null || v === undefined) {
    if (!nullable) {
      errors.push(`data.${section}: a row is missing ${field}`);
    }
    return;
  }
  if (!isUuid(v) || !targets.has(v)) {
    errors.push(
      `data.${section}: ${field} points at a ${targetName} that is not in the file`,
    );
  }
}

function checkName(
  errors: string[],
  section: string,
  row: Record<string, unknown>,
): void {
  if (typeof row.name !== "string" || row.name.trim() === "") {
    errors.push(`data.${section}: every row needs a name`);
  }
}

/**
 * Validate a parsed backup file against the CURRENT tenant's slug.
 * Collects every problem it can find (not just the first) so the owner
 * sees the full list. On success returns the parsed, normalised backup.
 */
export function validateBackupFile(
  input: unknown,
  expectedSlug: string,
): { ok: true; backup: ParsedBackup } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(input)) {
    return { ok: false, errors: ["The file is not a backup file (expected a JSON object)"] };
  }
  if (input.format !== BACKUP_FORMAT) {
    errors.push(
      `Wrong file type: format must be "${BACKUP_FORMAT}"`,
    );
  }
  if (input.version !== BACKUP_VERSION) {
    errors.push(
      `Unsupported backup version: ${String(input.version)} (this system reads version ${BACKUP_VERSION})`,
    );
  }
  const tenantRaw = isObj(input.tenant) ? input.tenant : null;
  if (!tenantRaw) {
    errors.push("Missing tenant information in the file");
  }
  const tenant: BackupTenant = {
    id: isUuid(tenantRaw?.id) ? (tenantRaw.id as string) : "",
    slug: typeof tenantRaw?.slug === "string" ? tenantRaw.slug : "",
    name: typeof tenantRaw?.name === "string" ? tenantRaw.name : "",
  };
  if (isObj(tenantRaw)) {
    if (!tenant.slug) errors.push("The file's tenant slug is missing");
    if (!tenant.name) errors.push("The file's business name is missing");
    if (tenant.slug && tenant.slug !== expectedSlug) {
      errors.push(
        `This backup belongs to a different business (file: "${tenant.slug}", this business: "${expectedSlug}"). Restoring another business's file is not allowed.`,
      );
    }
  }
  const exportedAt =
    typeof input.exported_at === "string" ? input.exported_at : null;

  if (!isObj(input.data)) {
    errors.push("Missing data section in the file");
    return { ok: false, errors };
  }
  const data = input.data;

  const sections: Record<string, Record<string, unknown>[]> = {};
  const presentSections: string[] = [];
  for (const section of DATA_SECTIONS) {
    sections[section] = rowsOf(data, section, errors);
    presentSections.push(section);
  }
  sections.fbr_settings = rowsOf(
    isObj(data.settings) ? (data.settings as Record<string, unknown>) : {},
    "fbr_settings",
    errors,
  );
  presentSections.push("fbr_settings");
  // Optional (post-v1) sections: absent is fine — restore skips those
  // tables entirely. Present means fully validated below.
  for (const section of OPTIONAL_SECTIONS) {
    if (data[section] !== undefined) {
      sections[section] = rowsOf(data, section, errors);
      presentSections.push(section);
    } else {
      sections[section] = [];
    }
  }

  // Credential smuggling check — applies to EVERY row of every section.
  for (const [section, rows] of Object.entries(sections)) {
    for (const row of rows) {
      const bad = hasCredentialKey(row);
      if (bad) {
        errors.push(
          `data.${section}: a row contains "${bad}" — backups never contain passwords or PINs, so this file was not produced by AsanTech POS`,
        );
        break;
      }
    }
  }

  // Single-row settings.
  const settingsRaw = isObj(data.settings) ? data.settings : {};
  const singleSettings = {
    tenant_settings: isObj(settingsRaw.tenant_settings)
      ? settingsRaw.tenant_settings
      : null,
    storefront_settings: isObj(settingsRaw.storefront_settings)
      ? settingsRaw.storefront_settings
      : null,
    loyalty_settings: isObj(settingsRaw.loyalty_settings)
      ? settingsRaw.loyalty_settings
      : null,
  };
  for (const key of Object.keys(singleSettings)) {
    const row = singleSettings[key as keyof typeof singleSettings];
    if (row && hasCredentialKey(row)) {
      errors.push(`data.settings.${key} contains credential material — not a genuine backup`);
    }
  }

  // Staff rows.
  const staff = rowsOf(data, "staff", errors);
  for (const row of staff) {
    const bad = hasCredentialKey(row);
    if (bad) {
      errors.push(
        `data.staff: a row contains "${bad}" — backups never contain passwords or PINs, so this file was not produced by AsanTech POS`,
      );
      break;
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // ---- id sets + internal reference consistency ----------------------
  // (item_addon_groups has no id column — its identity is the
  // item_id+group_id pair, duplicate-checked in its own block below.)
  const ids: Record<string, Set<string>> = {};
  for (const section of DATA_SECTIONS) {
    if (section === "item_addon_groups") continue;
    ids[section] = idSet(section, sections[section], errors);
  }
  for (const section of OPTIONAL_SECTIONS) {
    // category_stations is keyless (branch+category pair), like
    // item_addon_groups — duplicate-checked in its own block below.
    if (section === "category_stations") continue;
    if (presentSections.includes(section)) {
      ids[section] = idSet(section, sections[section], errors);
    }
  }
  const fbrIds = idSet("fbr_settings", sections.fbr_settings, errors);
  void fbrIds;

  for (const row of sections.branches) checkName(errors, "branches", row);
  for (const row of sections.floors) {
    checkName(errors, "floors", row);
    checkRef(errors, "floors", row, "branch_id", ids.branches, "branch", false);
  }
  for (const row of sections.tables) {
    checkName(errors, "tables", row);
    checkRef(errors, "tables", row, "branch_id", ids.branches, "branch", false);
    checkRef(errors, "tables", row, "floor_id", ids.floors, "floor", true);
  }
  for (const row of sections.tax_profiles) checkName(errors, "tax_profiles", row);
  for (const row of sections.payment_methods) checkName(errors, "payment_methods", row);
  for (const row of sections.service_charges) checkName(errors, "service_charges", row);

  // Categories: parents + cycle check.
  for (const row of sections.categories) {
    checkName(errors, "categories", row);
    checkRef(errors, "categories", row, "parent_id", ids.categories, "category", true);
    if (row.parent_id === row.id) {
      errors.push("data.categories: a category is its own parent");
    }
  }
  {
    const parentOf = new Map<string, string | null>();
    for (const row of sections.categories) {
      parentOf.set(row.id as string, (row.parent_id as string | null) ?? null);
    }
    let cycleFound = false;
    for (const row of sections.categories) {
      if (cycleFound) break;
      const seen = new Set<string>();
      let cur: string | null = row.id as string;
      while (cur) {
        if (seen.has(cur)) {
          errors.push("data.categories: parent chain contains a cycle");
          cycleFound = true;
          break;
        }
        seen.add(cur);
        cur = parentOf.get(cur) ?? null;
      }
    }
  }

  for (const row of sections.menu_items) {
    checkName(errors, "menu_items", row);
    if (
      typeof row.price_paisa !== "number" ||
      !Number.isInteger(row.price_paisa) ||
      row.price_paisa < 0
    ) {
      errors.push("data.menu_items: price_paisa must be a non-negative integer (paisa)");
    }
    checkRef(errors, "menu_items", row, "category_id", ids.categories, "category", true);
    checkRef(errors, "menu_items", row, "tax_profile_id", ids.tax_profiles, "tax profile", true);
  }
  for (const row of sections.item_variants) {
    checkName(errors, "item_variants", row);
    checkRef(errors, "item_variants", row, "item_id", ids.menu_items, "menu item", false);
  }
  for (const row of sections.addon_groups) checkName(errors, "addon_groups", row);
  for (const row of sections.item_addons) {
    checkName(errors, "item_addons", row);
    checkRef(errors, "item_addons", row, "group_id", ids.addon_groups, "add-on group", false);
  }
  {
    const seenPairs = new Set<string>();
    for (const row of sections.item_addon_groups) {
      checkRef(errors, "item_addon_groups", row, "item_id", ids.menu_items, "menu item", false);
      checkRef(errors, "item_addon_groups", row, "group_id", ids.addon_groups, "add-on group", false);
      const pair = `${row.item_id}:${row.group_id}`;
      if (seenPairs.has(pair)) {
        errors.push("data.item_addon_groups: duplicate item/group link");
      }
      seenPairs.add(pair);
    }
  }
  for (const row of sections.discount_reasons) checkName(errors, "discount_reasons", row);
  for (const row of sections.discount_rules) {
    checkName(errors, "discount_rules", row);
    checkRef(errors, "discount_rules", row, "reason_id", ids.discount_reasons, "discount reason", true);
  }
  for (const row of sections.deals) checkName(errors, "deals", row);
  for (const row of sections.deal_items) {
    checkRef(errors, "deal_items", row, "deal_id", ids.deals, "deal", false);
    checkRef(errors, "deal_items", row, "item_id", ids.menu_items, "menu item", false);
  }
  for (const row of sections.customers) {
    checkName(errors, "customers", row);
    if (typeof row.phone !== "string" || row.phone.trim() === "") {
      errors.push("data.customers: every customer needs a phone number");
    }
    checkRef(errors, "customers", row, "merged_into_id", ids.customers, "customer", true);
    if (row.merged_into_id === row.id) {
      errors.push("data.customers: a customer cannot be merged into itself");
    }
  }
  for (const row of sections.suppliers) checkName(errors, "suppliers", row);
  for (const row of sections.ingredients) {
    checkName(errors, "ingredients", row);
    if (!["g", "kg", "ml", "l", "pcs"].includes(String(row.unit))) {
      errors.push(`data.ingredients: unit must be one of g, kg, ml, l, pcs`);
    }
    checkRef(errors, "ingredients", row, "section_id", ids.inventory_sections ?? new Set(), "inventory section", true);
    checkRef(errors, "ingredients", row, "supplier_id", ids.suppliers, "supplier", true);
  }
  for (const row of sections.recipes) {
    checkRef(errors, "recipes", row, "menu_item_id", ids.menu_items, "menu item", false);
    checkRef(errors, "recipes", row, "variant_id", ids.item_variants, "variant", true);
  }
  for (const row of sections.recipe_lines) {
    checkRef(errors, "recipe_lines", row, "recipe_id", ids.recipes, "recipe", false);
    // 054: a line is either an ingredient line or an "other" line
    // (masala, coal — a named cost with no stock). Pre-054 files have
    // no kind field and are all ingredient lines.
    const kind = row.kind === undefined ? "ingredient" : row.kind;
    if (kind === "ingredient") {
      checkRef(errors, "recipe_lines", row, "ingredient_id", ids.ingredients, "ingredient", false);
    } else if (kind === "other") {
      if (typeof row.custom_name !== "string" || row.custom_name.trim() === "") {
        errors.push("data.recipe_lines: an 'other' line needs a name (custom_name)");
      }
      if (typeof row.custom_unit !== "string" || row.custom_unit.trim() === "") {
        errors.push("data.recipe_lines: an 'other' line needs a unit (custom_unit)");
      }
      if (
        row.custom_cost_paisa !== null &&
        row.custom_cost_paisa !== undefined &&
        (typeof row.custom_cost_paisa !== "number" ||
          !Number.isInteger(row.custom_cost_paisa) ||
          row.custom_cost_paisa < 0)
      ) {
        errors.push("data.recipe_lines: custom_cost_paisa must be a non-negative integer (paisa)");
      }
    } else {
      errors.push(`data.recipe_lines: kind must be "ingredient" or "other"`);
    }
  }
  {
    const fbrBranches = new Set<string>();
    for (const row of sections.fbr_settings) {
      checkRef(errors, "fbr_settings", row, "branch_id", ids.branches, "branch", false);
      if (typeof row.branch_id === "string") {
        if (fbrBranches.has(row.branch_id)) {
          errors.push("data.settings.fbr_settings: two rows for the same branch");
        }
        fbrBranches.add(row.branch_id);
      }
    }
  }
  // ---- Optional (post-v1) sections, validated only when present ----
  const staffIds = new Set(
    staff.filter((r) => isUuid(r.id)).map((r) => r.id as string),
  );
  if (presentSections.includes("kitchen_stations")) {
    const defaultPerBranch = new Set<string>();
    for (const row of sections.kitchen_stations) {
      checkName(errors, "kitchen_stations", row);
      checkRef(errors, "kitchen_stations", row, "branch_id", ids.branches, "branch", false);
      if (row.is_default === true && typeof row.branch_id === "string") {
        if (defaultPerBranch.has(row.branch_id)) {
          errors.push("data.kitchen_stations: two default stations for the same branch");
        }
        defaultPerBranch.add(row.branch_id);
      }
    }
  }
  if (presentSections.includes("category_stations")) {
    const seenPairs = new Set<string>();
    for (const row of sections.category_stations) {
      checkRef(errors, "category_stations", row, "branch_id", ids.branches, "branch", false);
      checkRef(errors, "category_stations", row, "category_id", ids.categories, "category", false);
      checkRef(errors, "category_stations", row, "station_id", ids.kitchen_stations ?? new Set(), "kitchen station", false);
      const pair = `${row.branch_id}:${row.category_id}`;
      if (seenPairs.has(pair)) {
        errors.push("data.category_stations: duplicate branch/category route");
      }
      seenPairs.add(pair);
    }
  }
  if (presentSections.includes("inventory_sections")) {
    for (const row of sections.inventory_sections) {
      checkName(errors, "inventory_sections", row);
    }
  }
  if (presentSections.includes("expense_categories")) {
    for (const row of sections.expense_categories) {
      checkName(errors, "expense_categories", row);
      if (
        row.account_code !== null &&
        row.account_code !== undefined &&
        typeof row.account_code !== "string"
      ) {
        errors.push("data.expense_categories: account_code must be text");
      }
    }
  }
  if (presentSections.includes("expense_templates")) {
    for (const row of sections.expense_templates) {
      checkRef(errors, "expense_templates", row, "branch_id", ids.branches, "branch", false);
      checkRef(errors, "expense_templates", row, "category_id", ids.expense_categories ?? new Set(), "expense category", false);
      checkRef(errors, "expense_templates", row, "created_by", staffIds, "staff member", true);
      if (
        typeof row.amount_paisa !== "number" ||
        !Number.isInteger(row.amount_paisa) ||
        row.amount_paisa <= 0
      ) {
        errors.push("data.expense_templates: amount_paisa must be a positive integer (paisa)");
      }
      if (
        typeof row.day_of_month !== "number" ||
        row.day_of_month < 1 ||
        row.day_of_month > 31
      ) {
        errors.push("data.expense_templates: day_of_month must be 1–31");
      }
    }
  }
  if (presentSections.includes("employee_profiles")) {
    for (const row of sections.employee_profiles) {
      checkRef(errors, "employee_profiles", row, "user_id", staffIds, "staff member", false);
      for (const field of ["monthly_salary_paisa", "daily_rate_paisa"]) {
        const v = row[field];
        if (
          v !== null &&
          v !== undefined &&
          (typeof v !== "number" || !Number.isInteger(v) || v < 0)
        ) {
          errors.push(`data.employee_profiles: ${field} must be a non-negative integer (paisa)`);
        }
      }
    }
  }

  // Staff identity rows: no ids required to be unique across the file's
  // own history — we match by id/email at restore time — but a role and
  // a name are required, and a branch reference must resolve.
  for (const row of staff) {
    if (typeof row.full_name !== "string" || row.full_name.trim() === "") {
      errors.push("data.staff: every staff row needs a full_name");
    }
    // role may be null (the role was deleted in the source system) —
    // restore skips such rows and reports them; it must not block the
    // whole file.
    if (
      row.role !== null &&
      row.role !== undefined &&
      typeof row.role !== "string"
    ) {
      errors.push("data.staff: role must be text");
    }
    if (
      row.email !== null &&
      row.email !== undefined &&
      (typeof row.email !== "string" || !row.email.includes("@"))
    ) {
      errors.push("data.staff: email looks invalid");
    }
    checkRef(errors, "staff", row, "branch_id", ids.branches, "branch", true);
    checkRef(errors, "staff", row, "section_id", ids.inventory_sections ?? new Set(), "inventory section", true);
  }

  if (errors.length > 0) return { ok: false, errors };

  const history = isObj(input.history) ? input.history : {};
  const historyOrders = Array.isArray(history.orders) ? history.orders : [];

  const summary: BackupSummary = {
    branches: sections.branches.length,
    floors: sections.floors.length,
    tables: sections.tables.length,
    taxProfiles: sections.tax_profiles.length,
    paymentMethods: sections.payment_methods.length,
    serviceCharges: sections.service_charges.length,
    categories: sections.categories.length,
    menuItems: sections.menu_items.length,
    itemVariants: sections.item_variants.length,
    addonGroups: sections.addon_groups.length,
    itemAddons: sections.item_addons.length,
    deals: sections.deals.length,
    discountRules: sections.discount_rules.length,
    discountReasons: sections.discount_reasons.length,
    customers: sections.customers.length,
    suppliers: sections.suppliers.length,
    ingredients: sections.ingredients.length,
    recipes: sections.recipes.length,
    staff: staff.length,
    kitchenStations: sections.kitchen_stations.length,
    inventorySections: sections.inventory_sections.length,
    expenseCategories: sections.expense_categories.length,
    expenseTemplates: sections.expense_templates.length,
    employeeProfiles: sections.employee_profiles.length,
    historyOrders: historyOrders.length,
    historyTruncated: history.truncated === true,
  };

  return {
    ok: true,
    backup: {
      tenant,
      exportedAt,
      presentSections,
      sections,
      settings: singleSettings,
      staff,
      summary,
    },
  };
}

/**
 * Encode one restore value as a node-pg query parameter.
 *
 * node-pg serializes a JS array as a Postgres array literal
 * ({"Spoiled","Expired"}), which a jsonb column rejects outright
 * (22P02 invalid input syntax for type json) — a tenant whose
 * stock_reason_chips (a jsonb ARRAY) was customized could export a
 * backup that no restore could ever apply. Composite values (arrays
 * and plain objects) bound for a json/jsonb column therefore travel
 * as an explicit JSON string. Scalars pass through byte-identical:
 * the restore writes every settings/setup column through this
 * decision, and stringifying a plain text/number/boolean column
 * would corrupt it. When the column type is unknown, a composite
 * value can only be JSON-shaped data, so it is stringified as the
 * safe default; a composite value bound for a KNOWN non-json column
 * keeps today's raw behaviour (e.g. a real Postgres array column
 * wants the JS array as-is).
 */
export function encodeRestoreParam(
  value: unknown,
  dataType: string | undefined,
): unknown {
  if (value === null || value === undefined) return value;
  const composite =
    Array.isArray(value) ||
    (typeof value === "object" &&
      !(value instanceof Date) &&
      !(value instanceof Uint8Array));
  if (!composite) return value;
  if (
    dataType === undefined ||
    dataType === "jsonb" ||
    dataType === "json"
  ) {
    return JSON.stringify(value);
  }
  return value;
}

/** Parse raw file text into JSON, with the size guard applied first. */
export function parseBackupText(
  text: string,
  maxBytes: number,
): { ok: true; value: unknown } | { ok: false; errors: string[] } {
  if (new TextEncoder().encode(text).length > maxBytes) {
    return {
      ok: false,
      errors: [`The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB — too large for a backup file`],
    };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, errors: ["The file is not valid JSON"] };
  }
}
