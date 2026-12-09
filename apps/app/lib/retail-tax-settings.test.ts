// Unit tests for the retail tax & FBR readiness helpers
// (lib/retail-tax-settings.ts, migration 040).
// Run: node --test lib/retail-tax-settings.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fbrReadiness,
  fbrStatusMessage,
  parseRetailTaxPatch,
  resolveRetailTaxSettings,
  retailTaxPatchIsEmpty,
} from "./retail-tax-settings.ts";

test("no settings row and no tax profile resolves to safe defaults", () => {
  const s = resolveRetailTaxSettings(null, null);
  assert.equal(s.retail_tax_inclusive, false);
  assert.equal(s.retail_gst_rate, 0);
  assert.equal(s.retail_gst_rate_source, "none");
  assert.equal(s.fbr_enabled, false);
  assert.equal(s.fbr_pos_id, null);
  assert.equal(s.fbr_invoice_prefix, null);
});

test("GST rate defaults from the default tax profile when not stored", () => {
  const s = resolveRetailTaxSettings(
    { retail_tax_inclusive: null, retail_gst_rate: null, fbr_enabled: null },
    "18.000",
  );
  assert.equal(s.retail_gst_rate, 18);
  assert.equal(s.retail_gst_rate_source, "tax_profile");
});

test("a stored retail GST rate wins over the tax profile rate", () => {
  const s = resolveRetailTaxSettings({ retail_gst_rate: "17.500" }, "18");
  assert.equal(s.retail_gst_rate, 17.5);
  assert.equal(s.retail_gst_rate_source, "stored");
});

test("stored text fields are trimmed; blank reads as empty", () => {
  const s = resolveRetailTaxSettings(
    { fbr_pos_id: "  123456  ", fbr_invoice_prefix: "   " },
    null,
  );
  assert.equal(s.fbr_pos_id, "123456");
  assert.equal(s.fbr_invoice_prefix, null);
});

test("patch accepts snake_case and camelCase spellings", () => {
  const a = parseRetailTaxPatch({
    retail_tax_inclusive: true,
    retail_gst_rate: 18,
    fbr_enabled: true,
    fbr_pos_id: "POS-1",
    fbr_invoice_prefix: "RT",
  });
  assert.deepEqual(a, {
    patch: {
      retail_tax_inclusive: true,
      retail_gst_rate: 18,
      fbr_enabled: true,
      fbr_pos_id: "POS-1",
      fbr_invoice_prefix: "RT",
    },
  });
  const b = parseRetailTaxPatch({ retailTaxInclusive: false, retailGstRate: 5.5, fbrPosId: "" });
  assert.deepEqual(b, {
    patch: { retail_tax_inclusive: false, retail_gst_rate: 5.5, fbr_pos_id: null },
  });
});

test("patch is partial: absent keys stay absent, null clears nullable fields", () => {
  const only = parseRetailTaxPatch({ fbr_enabled: true });
  assert.deepEqual(only, { patch: { fbr_enabled: true } });
  if ("patch" in only) assert.equal(retailTaxPatchIsEmpty(only.patch), false);
  const cleared = parseRetailTaxPatch({ retail_gst_rate: null, fbr_pos_id: null });
  assert.deepEqual(cleared, { patch: { retail_gst_rate: null, fbr_pos_id: null } });
  const empty = parseRetailTaxPatch({});
  if ("patch" in empty) assert.equal(retailTaxPatchIsEmpty(empty.patch), true);
});

test("patch rejects malformed values with professional English errors", () => {
  for (const body of [
    { retail_gst_rate: -1 },
    { retail_gst_rate: 100.5 },
    { retail_gst_rate: "18" },
    { retail_gst_rate: 18.0001 },
    { retail_tax_inclusive: "yes" },
    { fbr_enabled: 1 },
    { fbr_pos_id: 42 },
    { fbr_pos_id: "x".repeat(61) },
    { fbr_invoice_prefix: "x".repeat(31) },
  ]) {
    const parsed = parseRetailTaxPatch(body as Record<string, unknown>);
    assert.ok("error" in parsed, JSON.stringify(body));
  }
});

test("fbr readiness: inactive, missing POS ID, ready — with exact status lines", () => {
  assert.equal(fbrReadiness({ fbr_enabled: false, fbr_pos_id: null }), "inactive");
  assert.equal(
    fbrStatusMessage({ fbr_enabled: false, fbr_pos_id: null }),
    "FBR integration is not active. Your invoices are not being sent to FBR.",
  );
  assert.equal(fbrReadiness({ fbr_enabled: true, fbr_pos_id: null }), "missing_pos_id");
  assert.equal(
    fbrStatusMessage({ fbr_enabled: true, fbr_pos_id: "" }),
    "FBR POS ID is required before activation can complete.",
  );
  assert.equal(fbrReadiness({ fbr_enabled: true, fbr_pos_id: "123" }), "ready");
  // Even the ready message must never claim invoices are transmitted.
  assert.match(
    fbrStatusMessage({ fbr_enabled: true, fbr_pos_id: "123" }),
    /not being sent to FBR/,
  );
});

test("(217) registration details resolve with safe defaults", () => {
  const s = resolveRetailTaxSettings(null, null);
  assert.equal(s.ntn, null);
  assert.equal(s.strn, null);
  assert.equal(s.tax_business_name, null);
  assert.equal(s.tax_business_address, null);
  assert.equal(s.fbr_environment, "sandbox");
  assert.equal(s.pra_enabled, false);
  assert.equal(s.pra_registration_no, null);
  const filled = resolveRetailTaxSettings(
    { ntn: " 1234567-8 ", fbr_environment: "production", pra_enabled: true },
    null,
  );
  assert.equal(filled.ntn, "1234567-8");
  assert.equal(filled.fbr_environment, "production");
  assert.equal(filled.pra_enabled, true);
  // Anything that is not exactly "production" reads as sandbox.
  assert.equal(
    resolveRetailTaxSettings({ fbr_environment: "live" }, null).fbr_environment,
    "sandbox",
  );
});

test("(217) patch parses registration details, rejects bad environment", () => {
  const ok = parseRetailTaxPatch({
    ntn: "1234567-8",
    strn: "12-34-5678-901-23",
    taxBusinessName: "Shop Name",
    taxBusinessAddress: "Main Road",
    fbrEnvironment: "sandbox",
    praEnabled: true,
    praRegistrationNo: "PRA-1",
  });
  assert.deepEqual(ok, {
    patch: {
      ntn: "1234567-8",
      strn: "12-34-5678-901-23",
      tax_business_name: "Shop Name",
      tax_business_address: "Main Road",
      fbr_environment: "sandbox",
      pra_enabled: true,
      pra_registration_no: "PRA-1",
    },
  });
  for (const body of [
    { fbr_environment: "live" },
    { pra_enabled: "yes" },
    { ntn: "x".repeat(31) },
    { tax_business_address: "x".repeat(501) },
  ]) {
    const parsed = parseRetailTaxPatch(body as Record<string, unknown>);
    assert.ok("error" in parsed, JSON.stringify(body).slice(0, 60));
  }
});
