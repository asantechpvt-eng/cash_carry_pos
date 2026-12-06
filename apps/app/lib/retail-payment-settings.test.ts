// Unit tests for the counter payment settings
// (lib/retail-payment-settings.ts): Card defaults ON — it was
// always available on the counter before Phase 2 — while JazzCash
// and EasyPaisa default OFF (new tenders, owner switches them on).
// Run: node --test lib/retail-payment-settings.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailPaymentPatch,
  resolveRetailPaymentSettings,
  retailPaymentPatchIsEmpty,
} from "./retail-payment-settings.ts";

test("payment settings: Card defaults ON, JazzCash/EasyPaisa default OFF", () => {
  assert.deepEqual(resolveRetailPaymentSettings(null), {
    retail_card_payments_enabled: true,
    retail_jazzcash_enabled: false,
    retail_easypaisa_enabled: false,
  });
  assert.deepEqual(resolveRetailPaymentSettings({}), {
    retail_card_payments_enabled: true,
    retail_jazzcash_enabled: false,
    retail_easypaisa_enabled: false,
  });
});

test("payment settings: an explicit Card OFF is respected", () => {
  assert.deepEqual(
    resolveRetailPaymentSettings({
      retail_card_payments_enabled: false,
      retail_jazzcash_enabled: true,
      retail_easypaisa_enabled: null,
    }),
    {
      retail_card_payments_enabled: false,
      retail_jazzcash_enabled: true,
      retail_easypaisa_enabled: false,
    },
  );
});

test("payment patch: snake_case and camelCase spellings both parse", () => {
  const parsed = parseRetailPaymentPatch({
    retail_jazzcash_enabled: true,
    retailEasypaisaEnabled: true,
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.patch.retail_jazzcash_enabled, true);
    assert.equal(parsed.patch.retail_easypaisa_enabled, true);
    assert.equal(parsed.patch.retail_card_payments_enabled, undefined);
  }
});

test("payment patch: non-boolean values are rejected, empty is empty", () => {
  assert.ok("error" in parseRetailPaymentPatch({ retail_card_payments_enabled: "on" }));
  assert.equal(retailPaymentPatchIsEmpty({}), true);
  assert.equal(retailPaymentPatchIsEmpty({ retail_card_payments_enabled: false }), false);
});
