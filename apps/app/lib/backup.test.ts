// Unit tests for the tenant backup validator (lib/backup.ts).
// Run: node --test lib/backup.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeRestoreParam, parseBackupText, validateBackupFile } from "./backup.ts";

const U = {
  tenant: "56565656-5656-4565-8565-565656565656",
  branch: "11111111-1111-4111-8111-111111111111",
  floor: "22222222-2222-4222-8222-222222222222",
  table: "33333333-3333-4333-8333-333333333333",
  tax: "44444444-4444-4444-8444-444444444444",
  pay: "55555555-5555-4555-8555-555555555555",
  category: "66666666-6666-4666-8666-666666666666",
  item: "77777777-7777-4777-8777-777777777777",
  variant: "88888888-8888-4888-8888-888888888888",
  group: "99999999-9999-4999-8999-999999999999",
  addon: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  deal: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  customer: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  supplier: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  ingredient: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  recipe: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  recipeLine: "12121212-1212-4121-8121-121212121212",
  staff: "34343434-3434-4343-8343-343434343434",
};

function fixture(): Record<string, unknown> {
  return {
    format: "asantech-pos-backup",
    version: 1,
    exported_at: "2026-10-15T10:00:00.000Z",
    tenant: { id: U.tenant, slug: "demo", name: "Demo Restaurant" },
    data: {
      branches: [
        { id: U.branch, name: "Main Branch", code: null, is_active: true },
      ],
      floors: [
        { id: U.floor, branch_id: U.branch, name: "Main Hall", is_active: true },
      ],
      tables: [
        {
          id: U.table,
          branch_id: U.branch,
          floor_id: U.floor,
          name: "T1",
          seats: 4,
          is_active: true,
        },
      ],
      tax_profiles: [
        { id: U.tax, name: "GST 18%", rate_percent: "18", is_default: true, is_active: true },
      ],
      payment_methods: [
        { id: U.pay, name: "Cash", type: "cash", is_active: true },
      ],
      service_charges: [],
      categories: [
        { id: U.category, parent_id: null, name: "Burgers", is_active: true },
      ],
      ingredients: [
        { id: U.ingredient, name: "Chicken", unit: "g", is_active: true },
      ],
      suppliers: [{ id: U.supplier, name: "Meat Co", is_active: true }],
      customers: [
        {
          id: U.customer,
          name: "Walk-in",
          phone: "03001234567",
          merged_into_id: null,
          is_active: true,
        },
      ],
      menu_items: [
        {
          id: U.item,
          category_id: U.category,
          name: "Zinger Burger",
          price_paisa: 38000,
          tax_profile_id: U.tax,
          is_available: true,
        },
      ],
      item_variants: [
        { id: U.variant, item_id: U.item, name: "Large", price_paisa: 48000 },
      ],
      addon_groups: [
        { id: U.group, name: "Extras", min_select: 0, max_select: 3 },
      ],
      item_addons: [
        { id: U.addon, group_id: U.group, name: "Extra Cheese", price_paisa: 5000 },
      ],
      item_addon_groups: [{ item_id: U.item, group_id: U.group, sort_order: 0 }],
      discount_reasons: [],
      discount_rules: [],
      deals: [
        { id: U.deal, name: "Duo Deal", price_paisa: 69900, is_active: true },
      ],
      deal_items: [
        { id: "45454545-4545-4454-8454-454545454545", deal_id: U.deal, item_id: U.item, qty: 2 },
      ],
      recipes: [
        { id: U.recipe, menu_item_id: U.item, variant_id: null },
      ],
      recipe_lines: [
        { id: U.recipeLine, recipe_id: U.recipe, ingredient_id: U.ingredient, qty_per_unit: "120" },
      ],
      settings: {
        tenant_settings: { tenant_id: U.tenant, currency_code: "PKR" },
        storefront_settings: null,
        loyalty_settings: null,
        fbr_settings: [],
      },
      staff: [
        {
          id: U.staff,
          full_name: "Cashier One",
          email: "cashier@demo.pk",
          phone: null,
          branch_id: U.branch,
          role: "cashier",
          is_active: true,
        },
      ],
    },
    history: { truncated: false, orders: [{ id: "99999999-8888-4777-8666-555555555555" }] },
  };
}

function clone(v: unknown): Record<string, any> {
  return JSON.parse(JSON.stringify(v)) as Record<string, any>;
}

test("a well-formed backup for the same tenant validates, with exact summary counts", () => {
  const res = validateBackupFile(fixture(), "demo");
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.backup.tenant.slug, "demo");
  assert.equal(res.backup.summary.branches, 1);
  assert.equal(res.backup.summary.menuItems, 1);
  assert.equal(res.backup.summary.itemVariants, 1);
  assert.equal(res.backup.summary.recipes, 1);
  assert.equal(res.backup.summary.staff, 1);
  assert.equal(res.backup.summary.historyOrders, 1);
  assert.equal(res.backup.summary.historyTruncated, false);
});

test("wrong tenant slug is rejected", () => {
  const res = validateBackupFile(fixture(), "cheezenes");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("different business")));
});

test("bad version is rejected", () => {
  const f = clone(fixture());
  f.version = 2;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("version")));
});

test("wrong format marker is rejected", () => {
  const f = clone(fixture());
  f.format = "some-other-pos";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("malformed JSON is rejected by the parser", () => {
  const res = parseBackupText("{not json", 1024 * 1024);
  assert.equal(res.ok, false);
});

test("oversized file text is rejected by the parser", () => {
  const res = parseBackupText("x".repeat(2048), 1024);
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors[0].includes("larger"));
});

test("a missing section is rejected", () => {
  const f = clone(fixture());
  delete f.data.customers;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("data.customers")));
});

test("a staff row carrying a password hash is rejected outright", () => {
  const f = clone(fixture());
  f.data.staff[0].password_hash = "$2b$10$abcdefghijklmnopqrstuu";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("password_hash")));
});

test("a menu row carrying credential material is rejected outright", () => {
  const f = clone(fixture());
  f.data.menu_items[0].pin_hash = "$2b$10$abcdefghijklmnopqrstuu";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("duplicate ids inside a section are rejected", () => {
  const f = clone(fixture());
  f.data.branches.push({ id: U.branch, name: "Copy", is_active: true });
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("duplicate id")));
});

test("a menu item pointing at a category outside the file is rejected", () => {
  const f = clone(fixture());
  f.data.menu_items[0].category_id = "00000000-0000-4000-8000-000000000000";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("category")));
});

test("a category parent cycle is rejected", () => {
  const f = clone(fixture());
  const other = "78787878-7878-4787-8787-787878787878";
  f.data.categories.push({ id: other, parent_id: U.category, name: "Sub" });
  f.data.categories[0].parent_id = other;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("cycle")));
});

test("a customer merged into itself is rejected", () => {
  const f = clone(fixture());
  f.data.customers[0].merged_into_id = U.customer;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("an ingredient with an unknown unit is rejected", () => {
  const f = clone(fixture());
  f.data.ingredients[0].unit = "buckets";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("a recipe line pointing at a missing ingredient is rejected", () => {
  const f = clone(fixture());
  f.data.recipe_lines[0].ingredient_id = "00000000-0000-4000-8000-000000000000";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("negative menu prices are rejected", () => {
  const f = clone(fixture());
  f.data.menu_items[0].price_paisa = -5;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
});

test("a staff row without a role still validates (restore skips it later)", () => {
  const f = clone(fixture());
  f.data.staff[0].role = null;
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, true);
});

// ---- v1.1 additions: recipe "other" lines + optional sections ----

const X = {
  section: "56565656-1111-4111-8111-111111111111",
  station: "56565656-2222-4222-8222-222222222222",
  expCat: "56565656-3333-4333-8333-333333333333",
  expTpl: "56565656-4444-4444-8444-444444444444",
  profile: "56565656-5555-4555-8555-555555555555",
  otherLine: "56565656-6666-4666-8666-666666666666",
};

test("optional sections absent: file still validates and restore leaves them untouched", () => {
  const res = validateBackupFile(fixture(), "demo");
  assert.equal(res.ok, true);
  if (!res.ok) return;
  for (const s of [
    "kitchen_stations",
    "category_stations",
    "inventory_sections",
    "expense_categories",
    "expense_templates",
    "employee_profiles",
  ]) {
    assert.equal(res.backup.presentSections.includes(s), false, s);
  }
  assert.equal(res.backup.summary.kitchenStations, 0);
  assert.equal(res.backup.summary.employeeProfiles, 0);
});

test("a recipe 'other' line (masala/coal, no ingredient) validates", () => {
  const f = clone(fixture());
  f.data.recipe_lines.push({
    id: X.otherLine,
    recipe_id: U.recipe,
    ingredient_id: null,
    qty_per_unit: "1",
    kind: "other",
    custom_name: "Masala Mix",
    custom_unit: "pack",
    custom_cost_paisa: 1250,
  });
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, true, JSON.stringify(!res.ok && res.errors));
});

test("an 'other' recipe line without a name is rejected", () => {
  const f = clone(fixture());
  f.data.recipe_lines.push({
    id: X.otherLine,
    recipe_id: U.recipe,
    ingredient_id: null,
    qty_per_unit: "1",
    kind: "other",
    custom_name: "",
    custom_unit: "pack",
    custom_cost_paisa: 100,
  });
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("custom_name")));
});

test("an unknown recipe-line kind is rejected", () => {
  const f = clone(fixture());
  f.data.recipe_lines[0].kind = "spice";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("kind")));
});

function withOptionalSections(): Record<string, any> {
  const f = clone(fixture());
  f.data.inventory_sections = [{ id: X.section, name: "Pakistani", is_active: true }];
  f.data.ingredients[0].section_id = X.section;
  f.data.staff[0].section_id = X.section;
  f.data.kitchen_stations = [
    { id: X.station, branch_id: U.branch, name: "Tandoor", is_default: true, is_active: true },
  ];
  f.data.category_stations = [
    { branch_id: U.branch, category_id: U.category, station_id: X.station },
  ];
  f.data.expense_categories = [
    { id: X.expCat, name: "Rent", account_code: "5010", is_active: true },
  ];
  f.data.expense_templates = [
    {
      id: X.expTpl,
      branch_id: U.branch,
      category_id: X.expCat,
      amount_paisa: 8000000,
      day_of_month: 5,
      note: "Monthly rent",
      paid_from: "cash",
      is_active: true,
      created_by: U.staff,
    },
  ];
  f.data.employee_profiles = [
    {
      id: X.profile,
      user_id: U.staff,
      designation: "Cashier",
      monthly_salary_paisa: 2000000,
      salary_type: "fixed",
      daily_rate_paisa: null,
      join_date: "2026-01-15",
      employment_status: "active",
    },
  ];
  return f;
}

test("optional sections present and consistent validate, with summary counts", () => {
  const res = validateBackupFile(withOptionalSections(), "demo");
  assert.equal(res.ok, true, JSON.stringify(!res.ok && res.errors));
  if (!res.ok) return;
  for (const s of [
    "kitchen_stations",
    "category_stations",
    "inventory_sections",
    "expense_categories",
    "expense_templates",
    "employee_profiles",
  ]) {
    assert.equal(res.backup.presentSections.includes(s), true, s);
  }
  assert.equal(res.backup.summary.kitchenStations, 1);
  assert.equal(res.backup.summary.inventorySections, 1);
  assert.equal(res.backup.summary.expenseCategories, 1);
  assert.equal(res.backup.summary.expenseTemplates, 1);
  assert.equal(res.backup.summary.employeeProfiles, 1);
});

test("a present-but-broken optional section is rejected (station → missing branch)", () => {
  const f = withOptionalSections();
  f.data.kitchen_stations[0].branch_id = "99999999-9999-4999-8999-999999999999";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("kitchen_stations")));
});

test("an employee profile for a staff member outside the file is rejected", () => {
  const f = withOptionalSections();
  f.data.employee_profiles[0].user_id = "99999999-9999-4999-8999-999999999999";
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("employee_profiles")));
});

test("two default kitchen stations for one branch are rejected", () => {
  const f = withOptionalSections();
  f.data.kitchen_stations.push({
    id: "56565656-7777-4777-8777-777777777777",
    branch_id: U.branch,
    name: "BBQ",
    is_default: true,
    is_active: true,
  });
  const res = validateBackupFile(f, "demo");
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.ok(res.errors.some((e) => e.includes("two default stations")));
});

test("a truncated backup file is refused by the parser", () => {
  const text = JSON.stringify(fixture());
  const res = parseBackupText(text.slice(0, Math.floor(text.length / 2)), 32 * 1024 * 1024);
  assert.equal(res.ok, false);
});

// ---- encodeRestoreParam: the jsonb serialization decision ----------
// Regression guard for the restore 500: node-pg turns a JS array into
// a Postgres array literal ({"a","b"}), which jsonb rejects (22P02).

test("an array bound for a jsonb column is JSON-stringified", () => {
  const chips = ["Spoiled", "Expired", "Leaked pack"];
  const out = encodeRestoreParam(chips, "jsonb");
  assert.equal(out, '["Spoiled","Expired","Leaked pack"]');
  assert.deepEqual(JSON.parse(out as string), chips);
});

test("an object bound for a jsonb column is JSON-stringified", () => {
  const layout = { panel: "right", widgets: { kpi: true } };
  const out = encodeRestoreParam(layout, "jsonb");
  assert.equal(out, JSON.stringify(layout));
});

test("an array bound for a json column is JSON-stringified", () => {
  assert.equal(encodeRestoreParam([1, 2], "json"), "[1,2]");
});

test("a composite value with unknown column type is JSON-stringified (safe default)", () => {
  assert.equal(encodeRestoreParam(["a"], undefined), '["a"]');
  assert.equal(encodeRestoreParam({ a: 1 }, undefined), '{"a":1}');
});

test("a composite value bound for a known non-json column passes raw", () => {
  // e.g. a real Postgres array column wants the JS array as-is.
  const arr = ["a", "b"];
  assert.equal(encodeRestoreParam(arr, "ARRAY"), arr);
  assert.equal(encodeRestoreParam(arr, "text"), arr);
});

test("scalars pass through byte-identical whatever the column type", () => {
  assert.equal(encodeRestoreParam("paper", "jsonb"), "paper");
  assert.equal(encodeRestoreParam("#b45309", "character varying"), "#b45309");
  assert.equal(encodeRestoreParam(8, "numeric"), 8);
  assert.equal(encodeRestoreParam(0, "integer"), 0);
  assert.equal(encodeRestoreParam(true, "boolean"), true);
  assert.equal(encodeRestoreParam(false, "jsonb"), false);
  assert.equal(encodeRestoreParam("", "text"), "");
});

test("null and undefined pass through untouched", () => {
  assert.equal(encodeRestoreParam(null, "jsonb"), null);
  assert.equal(encodeRestoreParam(undefined, "jsonb"), undefined);
  assert.equal(encodeRestoreParam(null, undefined), null);
});

test("dates and buffers are not treated as JSON composites", () => {
  const d = new Date("2026-10-22T00:00:00.000Z");
  assert.equal(encodeRestoreParam(d, "jsonb"), d);
  const b = Buffer.from("x");
  assert.equal(encodeRestoreParam(b, undefined), b);
});
