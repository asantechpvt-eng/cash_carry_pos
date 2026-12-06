// Tests for lib/retail-wave3-settings.ts (Wave 3, 065).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailWave3Patch,
  resolveRetailWave3Settings,
  retailWave3PatchIsEmpty,
} from "./retail-wave3-settings.ts";

test("defaults preserve pre-Wave-3 behaviour", () => {
  assert.deepEqual(resolveRetailWave3Settings(null), {
    retail_scale_barcode_enabled: false,
    retail_scale_barcode_prefix: "22",
    retail_gst_on_bills_enabled: false,
    retail_tax_authority: "FBR",
  });
});

test("stored row resolves; bad prefix/authority fall back", () => {
  const s = resolveRetailWave3Settings({
    retail_scale_barcode_enabled: true,
    retail_scale_barcode_prefix: "29",
    retail_gst_on_bills_enabled: true,
    retail_tax_authority: "SRB",
  });
  assert.deepEqual(s, {
    retail_scale_barcode_enabled: true,
    retail_scale_barcode_prefix: "29",
    retail_gst_on_bills_enabled: true,
    retail_tax_authority: "SRB",
  });
  const bad = resolveRetailWave3Settings({
    retail_scale_barcode_prefix: "2",
    retail_tax_authority: "IRS",
  });
  assert.equal(bad.retail_scale_barcode_prefix, "22");
  assert.equal(bad.retail_tax_authority, "FBR");
});

test("patch parsing accepts snake and camel keys and validates", () => {
  assert.deepEqual(
    parseRetailWave3Patch({ retailGstOnBillsEnabled: true, retail_tax_authority: "KPRA" }),
    { patch: { retail_gst_on_bills_enabled: true, retail_tax_authority: "KPRA" } },
  );
  assert.equal("error" in parseRetailWave3Patch({ retailScaleBarcodePrefix: "222" }), true);
  assert.equal("error" in parseRetailWave3Patch({ retailScaleBarcodePrefix: "ab" }), true);
  assert.equal("error" in parseRetailWave3Patch({ retailTaxAuthority: "IRS" }), true);
  assert.equal("error" in parseRetailWave3Patch({ retailGstOnBillsEnabled: "yes" }), true);
  const empty = parseRetailWave3Patch({});
  assert.equal("patch" in empty && retailWave3PatchIsEmpty(empty.patch), true);
});
