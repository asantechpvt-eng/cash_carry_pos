// Unit tests for the Desi / Fastfood Restaurant template
// (lib/desi-template.ts, migration 084).
// Run: node --test lib/desi-template.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DESI_TEMPLATE_FEATURES,
  DESI_TEMPLATE_FEATURES_OFF,
  DESI_TEMPLATE_FEATURES_ON,
  DESI_TEMPLATE_FLOOR,
  DESI_TEMPLATE_SERVICE_CHARGE,
  DESI_TEMPLATE_SETTINGS,
  DESI_TEMPLATE_TABLES,
  DESI_TEMPLATE_VALUE,
  desiTemplateLabel,
  isDesiTemplate,
} from "./desi-template.ts";
import {
  FEATURE_KEYS,
  type FeatureKey,
} from "./feature-keys.ts";
import {
  DESI_PHASE2_OFF_KEYS,
  RETAIL_FEATURE_KEYS,
  offRowsForBusinessType,
} from "./business-type.ts";

test("template ON list is exactly the 20 KKR-verified features (no more, no fewer)", () => {
  assert.deepEqual([...DESI_TEMPLATE_FEATURES_ON].sort(), [
    "accounting",
    "ai",
    "customers",
    "desi_buffet",
    "desi_kitchen_sections",
    "desi_signature",
    "desi_special_orders",
    "desi_till_layout",
    "feedback",
    "inventory",
    "kds",
    "loyalty",
    "online_store",
    "payroll",
    "promotions",
    "reports",
    "reservations",
    "rider",
    "staff_self_orders",
    "waiter",
  ]);
  assert.equal(DESI_TEMPLATE_FEATURES_ON.length, 20);
});

test("template OFF list is exactly the 4 retail keys (no more, no fewer)", () => {
  assert.deepEqual([...DESI_TEMPLATE_FEATURES_OFF].sort(), [
    "retail_catalog",
    "retail_counter",
    "udhaar",
    "wholesale",
  ]);
  assert.equal(DESI_TEMPLATE_FEATURES_OFF.length, 4);
});

test("ON + OFF together are exactly the 24 rows the migration writes", () => {
  const all = [...DESI_TEMPLATE_FEATURES_ON, ...DESI_TEMPLATE_FEATURES_OFF];
  assert.equal(all.length, 24);
  assert.equal(new Set(all).size, 24, "no key listed twice");
  for (const key of all) {
    assert.ok(
      (FEATURE_KEYS as readonly string[]).includes(key),
      `${key} must be a known feature key`,
    );
  }
  // The full map agrees with the two lists.
  assert.equal(Object.keys(DESI_TEMPLATE_FEATURES).length, 24);
  for (const key of DESI_TEMPLATE_FEATURES_ON) {
    assert.equal(DESI_TEMPLATE_FEATURES[key], true);
  }
  for (const key of DESI_TEMPLATE_FEATURES_OFF) {
    assert.equal(DESI_TEMPLATE_FEATURES[key], false);
  }
});

test("Phase 2 desi keys are ON in the template — KKR's live rows win over the Phase 2 label", () => {
  // lib/feature-keys.ts calls these "registered-only Phase 2 keys"
  // and offRowsForBusinessType seeds them OFF for a plain desi
  // tenant — but KKR's live rows have them ON, so the template
  // writes them ON. If KKR ever flips them, this test must flip too.
  for (const key of DESI_PHASE2_OFF_KEYS) {
    assert.equal(DESI_TEMPLATE_FEATURES[key], true, `${key} is ON in the template`);
  }
  assert.ok(DESI_TEMPLATE_FEATURES_ON.includes("desi_buffet"));
  assert.ok(DESI_TEMPLATE_FEATURES_ON.includes("desi_special_orders"));
});

test("desi_section_inventory is NOT in the template — KKR has no row for it (absence-means-enabled)", () => {
  const key: FeatureKey = "desi_section_inventory";
  assert.ok(!DESI_TEMPLATE_FEATURES_ON.includes(key));
  assert.ok(!DESI_TEMPLATE_FEATURES_OFF.includes(key));
  assert.ok(!(key in DESI_TEMPLATE_FEATURES));
});

test("retail keys are never ON in the preset", () => {
  for (const key of RETAIL_FEATURE_KEYS) {
    assert.equal(DESI_TEMPLATE_FEATURES[key], false, `${key} must be OFF`);
    assert.ok(DESI_TEMPLATE_FEATURES_OFF.includes(key));
    assert.ok(!DESI_TEMPLATE_FEATURES_ON.includes(key));
  }
});

test("preset never includes KKR-specific data", () => {
  const blob = JSON.stringify({
    on: DESI_TEMPLATE_FEATURES_ON,
    off: DESI_TEMPLATE_FEATURES_OFF,
    settings: DESI_TEMPLATE_SETTINGS,
    charge: DESI_TEMPLATE_SERVICE_CHARGE,
    floor: DESI_TEMPLATE_FLOOR,
    tables: DESI_TEMPLATE_TABLES,
  });
  for (const forbidden of [
    "Asli Desi Zaika",
    "Hasilpur",
    "#0f766e",
    "#b45309",
    "0f766e",
    "b45309",
  ]) {
    assert.ok(!blob.includes(forbidden), `preset must not contain ${forbidden}`);
  }
  // No brand colour anywhere in the preset: NULL in the DB means
  // the code default #F97316.
  assert.ok(!("brandColor" in DESI_TEMPLATE_SETTINGS));
  assert.ok(!("brand_color" in DESI_TEMPLATE_SETTINGS));
});

test("settings defaults match the KKR-verified values", () => {
  assert.deepEqual(DESI_TEMPLATE_SETTINGS, {
    kitchenMode: "paper",
    chargesDineInOnly: true,
    desiStickyPanel: true,
    currencyCode: "PKR",
    currencySymbol: "Rs",
    receiptPaperWidthMm: 80,
  });
});

test("service charge is the single 8% Service Charge row", () => {
  assert.deepEqual(DESI_TEMPLATE_SERVICE_CHARGE, {
    name: "Service Charge",
    chargeType: "percent",
    valuePercent: 8,
    appliesTo: "all",
    isActive: true,
    sortOrder: 0,
  });
});

test("day-one dining structure is Main Hall + tables T1–T4", () => {
  assert.deepEqual(DESI_TEMPLATE_FLOOR, { name: "Main Hall", sortOrder: 0 });
  assert.deepEqual(
    DESI_TEMPLATE_TABLES.map((t) => t.name),
    ["T1", "T2", "T3", "T4"],
  );
  for (const table of DESI_TEMPLATE_TABLES) {
    assert.equal(table.seats, 4);
  }
});

test("template label helper", () => {
  assert.equal(DESI_TEMPLATE_VALUE, "desi_restaurant");
  assert.equal(isDesiTemplate("desi_restaurant"), true);
  assert.equal(isDesiTemplate(null), false);
  assert.equal(isDesiTemplate(undefined), false);
  assert.equal(isDesiTemplate("restaurant"), false);
  assert.equal(desiTemplateLabel("desi_restaurant"), "Desi Restaurant template");
  assert.equal(desiTemplateLabel(null), "—");
  assert.equal(desiTemplateLabel(""), "—");
});

test("non-desi types unaffected: offRows/gate behaviour is unchanged by the template", () => {
  // The template lives in provision_tenant only; the existing
  // seedBusinessTypeOffRows path (used by the switch route and by
  // non-desi creation) keeps its pinned behaviour.
  const restaurant = offRowsForBusinessType("restaurant").map((r) => r.feature_key);
  assert.ok(restaurant.includes("retail_counter"));
  assert.ok(restaurant.includes("desi_buffet"));
  assert.ok(restaurant.includes("desi_special_orders"));
  const retail = offRowsForBusinessType("retail").map((r) => r.feature_key);
  assert.ok(retail.includes("kds"));
  assert.ok(retail.includes("desi_kitchen_sections"));
  const desi = offRowsForBusinessType("desi_restaurant").map((r) => r.feature_key);
  // Plain desi seeding (switch route / legacy path) still writes
  // the Phase 2 keys OFF — only the creation template writes ON.
  assert.ok(desi.includes("desi_buffet"));
  assert.ok(desi.includes("desi_special_orders"));
  assert.ok(desi.includes("retail_counter"));
  assert.ok(!desi.includes("desi_kitchen_sections"));
});
