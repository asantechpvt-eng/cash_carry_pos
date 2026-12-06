// Tests for lib/retail-counter-settings.ts (187, Candela completion T4; 188, T5; 190, T7).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canRoleBackdate,
  canRoleEditPrice,
  parseRetailCounterPatch,
  resolveDefaultSalesperson,
  resolveRetailCounterSettings,
  retailCounterPatchIsEmpty,
} from "./retail-counter-settings.ts";

test("defaults preserve pre-T4 behaviour", () => {
  const s = resolveRetailCounterSettings(null);
  assert.equal(s.retail_cashier_price_edit_enabled, true);
  assert.equal(s.retail_negative_stock_mode, "block");
  assert.equal(s.retail_auto_hold_on_new_enabled, false);
  assert.equal(s.retail_default_salesperson_id, null);
  // (188, T5) Item-wise salesperson defaults OFF — no SP Code
  // column anywhere until the owner switches it on.
  assert.equal(s.retail_item_wise_salesperson_enabled, false);
  // (190, T7) Distinct-item rescan defaults OFF (today's merge);
  // cashier back-dating defaults ON (today: every role may).
  assert.equal(s.retail_separate_line_per_scan, false);
  assert.equal(s.retail_cashier_backdate_enabled, true);
});

test("resolve reads stored values and falls back on invalid ones", () => {
  const s = resolveRetailCounterSettings({
    retail_cashier_price_edit_enabled: false,
    retail_negative_stock_mode: "warn",
    retail_auto_hold_on_new_enabled: true,
    retail_default_salesperson_id: "11111111-1111-4111-8111-111111111111",
    retail_item_wise_salesperson_enabled: true,
  });
  assert.equal(s.retail_cashier_price_edit_enabled, false);
  assert.equal(s.retail_negative_stock_mode, "warn");
  assert.equal(s.retail_auto_hold_on_new_enabled, true);
  assert.equal(s.retail_default_salesperson_id, "11111111-1111-4111-8111-111111111111");
  assert.equal(s.retail_item_wise_salesperson_enabled, true);

  const t7 = resolveRetailCounterSettings({
    retail_separate_line_per_scan: true,
    retail_cashier_backdate_enabled: false,
  });
  assert.equal(t7.retail_separate_line_per_scan, true);
  assert.equal(t7.retail_cashier_backdate_enabled, false);

  const bad = resolveRetailCounterSettings({
    retail_negative_stock_mode: "sometimes",
    retail_default_salesperson_id: "not-a-uuid",
  });
  assert.equal(bad.retail_negative_stock_mode, "block");
  assert.equal(bad.retail_default_salesperson_id, null);
});

test("resolveDefaultSalesperson (owner Dec 2 2026): fresh bill starts on the tenant default", () => {
  const list = [
    { id: "11111111-1111-4111-8111-111111111111", name: "Bilal", is_active: true },
    { id: "22222222-2222-4222-8222-222222222222", name: "Asif", is_active: true },
    { id: "33333333-3333-4333-8333-333333333333", name: "Old Hand", is_active: false },
  ];
  // Default set + active → that salesperson is pre-selected.
  const picked = resolveDefaultSalesperson(
    { retail_default_salesperson_id: "22222222-2222-4222-8222-222222222222" },
    list,
  );
  assert.equal(picked?.id, "22222222-2222-4222-8222-222222222222");
  assert.equal(picked?.name, "Asif");
  // No default set → unselected ("—"), exactly as before.
  assert.equal(resolveDefaultSalesperson({ retail_default_salesperson_id: null }, list), null);
  // Default deactivated → unselected, never a ghost pick.
  assert.equal(
    resolveDefaultSalesperson(
      { retail_default_salesperson_id: "33333333-3333-4333-8333-333333333333" },
      list,
    ),
    null,
  );
  // Default id no longer in the shop's list → unselected.
  assert.equal(
    resolveDefaultSalesperson(
      { retail_default_salesperson_id: "99999999-9999-4999-8999-999999999999" },
      list,
    ),
    null,
  );
  // Empty list → unselected.
  assert.equal(
    resolveDefaultSalesperson(
      { retail_default_salesperson_id: "11111111-1111-4111-8111-111111111111" },
      [],
    ),
    null,
  );
});

test("canRoleEditPrice: owner/supervisor always, cashier follows the setting", () => {
  const on = { retail_cashier_price_edit_enabled: true };
  const off = { retail_cashier_price_edit_enabled: false };
  assert.equal(canRoleEditPrice("owner", off), true);
  assert.equal(canRoleEditPrice("supervisor", off), true);
  assert.equal(canRoleEditPrice("cashier", on), true);
  assert.equal(canRoleEditPrice("cashier", off), false);
  assert.equal(canRoleEditPrice(null, on), false);
  assert.equal(canRoleEditPrice(undefined, on), false);
  assert.equal(canRoleEditPrice("waiter", on), false);
});

test("patch parser accepts snake and camel, rejects bad values", () => {
  const ok = parseRetailCounterPatch({
    retailCashierPriceEditEnabled: false,
    retail_negative_stock_mode: "allow",
    retailAutoHoldOnNewEnabled: true,
    retailDefaultSalespersonId: null,
    retailItemWiseSalespersonEnabled: true,
  });
  assert.ok("patch" in ok);
  if ("patch" in ok) {
    assert.equal(ok.patch.retail_cashier_price_edit_enabled, false);
    assert.equal(ok.patch.retail_negative_stock_mode, "allow");
    assert.equal(ok.patch.retail_auto_hold_on_new_enabled, true);
    assert.equal(ok.patch.retail_default_salesperson_id, null);
    assert.equal(ok.patch.retail_item_wise_salesperson_enabled, true);
    assert.equal(retailCounterPatchIsEmpty(ok.patch), false);
  }

  assert.ok("error" in parseRetailCounterPatch({ retail_negative_stock_mode: "maybe" }));
  assert.ok("error" in parseRetailCounterPatch({ retailCashierPriceEditEnabled: "yes" }));
  assert.ok("error" in parseRetailCounterPatch({ retailItemWiseSalespersonEnabled: "on" }));
  assert.ok("error" in parseRetailCounterPatch({ retailDefaultSalespersonId: 42 }));
  const empty = parseRetailCounterPatch({});
  assert.ok("patch" in empty && retailCounterPatchIsEmpty(empty.patch));
});

test("canRoleBackdate (190, Candela O3): owner/supervisor always, cashier follows the setting", () => {
  const on = { retail_cashier_backdate_enabled: true };
  const off = { retail_cashier_backdate_enabled: false };
  assert.equal(canRoleBackdate("owner", off), true);
  assert.equal(canRoleBackdate("supervisor", off), true);
  assert.equal(canRoleBackdate("cashier", on), true);
  assert.equal(canRoleBackdate("cashier", off), false);
  assert.equal(canRoleBackdate(null, on), false);
  assert.equal(canRoleBackdate(undefined, on), false);
  assert.equal(canRoleBackdate("waiter", on), false);
});

test("patch parser accepts the T7 booleans (snake + camel) and rejects bad values", () => {
  const ok = parseRetailCounterPatch({
    retailSeparateLinePerScan: true,
    retail_cashier_backdate_enabled: false,
  });
  assert.ok("patch" in ok);
  if ("patch" in ok) {
    assert.equal(ok.patch.retail_separate_line_per_scan, true);
    assert.equal(ok.patch.retail_cashier_backdate_enabled, false);
  }
  assert.ok("error" in parseRetailCounterPatch({ retailSeparateLinePerScan: "yes" }));
  assert.ok("error" in parseRetailCounterPatch({ retail_cashier_backdate_enabled: 1 }));
});
