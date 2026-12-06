// Unit tests for the retail receipt customisation settings
// (lib/retail-receipt-settings.ts, 092 — Xona parity Phase 6):
// the resolver that turns a tenant_settings row into what the
// receipt renders, and the PATCH parser the settings route uses.
// Run: node --test lib/retail-receipt-settings.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_QR_TITLE,
  DEFAULT_THANK_YOU_NOTE,
  parseRetailReceiptPatch,
  resolveRetailReceiptSettings,
  retailReceiptPatchIsEmpty,
  type RetailReceiptSettingsRow,
} from "./retail-receipt-settings.ts";

const LOGO = "/api/media/tenant-1/11111111-2222-3333-4444-555555555555.png";
const QR = "/api/media/tenant-1/66666666-7777-8888-9999-000000000000.png";

test("resolve: no row at all keeps today's receipt exactly", () => {
  const s = resolveRetailReceiptSettings(null);
  // (193) No slip shop name = the Business Name prints, as today.
  assert.equal(s.shopName, null);
  assert.equal(s.logoUrl, null);
  assert.equal(s.thankYouNote, DEFAULT_THANK_YOU_NOTE);
  assert.equal(s.thankYouNote, "Thank you for shopping with us.");
  assert.equal(s.qrTitle, DEFAULT_QR_TITLE);
  assert.equal(s.qrImageUrl, null);
});

test("resolve: a row with every column null behaves like no row", () => {
  const row: RetailReceiptSettingsRow = {
    receipt_logo_url: null,
    retail_receipt_thank_you_note: null,
    retail_receipt_qr_title: null,
    retail_receipt_qr_image_url: null,
  };
  const s = resolveRetailReceiptSettings(row);
  assert.equal(s.logoUrl, null);
  assert.equal(s.thankYouNote, DEFAULT_THANK_YOU_NOTE);
  assert.equal(s.qrTitle, DEFAULT_QR_TITLE);
  assert.equal(s.qrImageUrl, null);
});

test("resolve: blank strings are unset, not printed", () => {
  const s = resolveRetailReceiptSettings({
    receipt_logo_url: "   ",
    retail_receipt_thank_you_note: "",
    retail_receipt_qr_title: "  ",
    retail_receipt_qr_image_url: "",
  });
  assert.equal(s.logoUrl, null);
  assert.equal(s.thankYouNote, DEFAULT_THANK_YOU_NOTE);
  assert.equal(s.qrTitle, DEFAULT_QR_TITLE);
  assert.equal(s.qrImageUrl, null);
});

test("resolve: logo + custom note + QR title + QR image all come through", () => {
  const s = resolveRetailReceiptSettings({
    receipt_logo_url: LOGO,
    retail_receipt_thank_you_note: "Shukriya — phir tashreef laayein!",
    retail_receipt_qr_title: "JazzCash se pay karein",
    retail_receipt_qr_image_url: QR,
  });
  assert.equal(s.logoUrl, LOGO);
  assert.equal(s.thankYouNote, "Shukriya — phir tashreef laayein!");
  assert.equal(s.qrTitle, "JazzCash se pay karein");
  assert.equal(s.qrImageUrl, QR);
});

test("resolve: a QR image without a saved title gets the default title", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_qr_image_url: QR,
  });
  assert.equal(s.qrImageUrl, QR);
  assert.equal(s.qrTitle, "Scan to Pay");
});

test("resolve: a saved title without a QR image keeps the title but no image renders", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_qr_title: "Scan to Pay",
  });
  assert.equal(s.qrTitle, "Scan to Pay");
  assert.equal(s.qrImageUrl, null);
});

test("resolve: an external https QR image is accepted", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_qr_image_url: "https://example.com/pay-qr.png",
  });
  assert.equal(s.qrImageUrl, "https://example.com/pay-qr.png");
});

test("resolve: a QR value that is neither a media path nor http(s) is dropped", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_qr_image_url: "javascript:alert(1)",
  });
  assert.equal(s.qrImageUrl, null);
  const relative = resolveRetailReceiptSettings({
    retail_receipt_qr_image_url: "uploads/evil.png",
  });
  assert.equal(relative.qrImageUrl, null);
});

test("resolve: values are trimmed", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_thank_you_note: "  Thank you!  ",
    retail_receipt_qr_title: "  Scan to Pay  ",
  });
  assert.equal(s.thankYouNote, "Thank you!");
  assert.equal(s.qrTitle, "Scan to Pay");
});

test("parse: camelCase and snake_case spellings both work", () => {
  const parsed = parseRetailReceiptPatch({
    retailReceiptThankYouNote: "Thanks!",
    retail_receipt_qr_title: "Scan to Pay",
  });
  assert.ok(!("error" in parsed));
  assert.deepEqual(parsed.patch, {
    retail_receipt_thank_you_note: "Thanks!",
    retail_receipt_qr_title: "Scan to Pay",
  });
});

test("parse: null and empty string both clear a field", () => {
  const parsed = parseRetailReceiptPatch({
    retail_receipt_thank_you_note: null,
    retail_receipt_qr_title: "",
    retail_receipt_qr_image_url: null,
  });
  assert.ok(!("error" in parsed));
  assert.deepEqual(parsed.patch, {
    retail_receipt_thank_you_note: null,
    retail_receipt_qr_title: null,
    retail_receipt_qr_image_url: null,
  });
});

test("parse: absent fields are left out (the stored value keeps)", () => {
  const parsed = parseRetailReceiptPatch({ retail_receipt_qr_title: "Pay here" });
  assert.ok(!("error" in parsed));
  assert.deepEqual(parsed.patch, { retail_receipt_qr_title: "Pay here" });
  assert.equal(retailReceiptPatchIsEmpty(parsed.patch), false);
  assert.equal(retailReceiptPatchIsEmpty({}), true);
});

test("parse: over-long note and title are refused", () => {
  const longNote = parseRetailReceiptPatch({
    retail_receipt_thank_you_note: "x".repeat(201),
  });
  assert.ok("error" in longNote);
  const longTitle = parseRetailReceiptPatch({
    retail_receipt_qr_title: "x".repeat(61),
  });
  assert.ok("error" in longTitle);
});

// (193) The slip shop name: its own setting, separate from the
// tenant's Business Name (tenants.name).
test("resolve: a saved slip shop name comes through, trimmed; blank is unset", () => {
  const s = resolveRetailReceiptSettings({
    retail_receipt_shop_name: "  Alkareem Cash and Carry  ",
  });
  assert.equal(s.shopName, "Alkareem Cash and Carry");
  assert.equal(
    resolveRetailReceiptSettings({ retail_receipt_shop_name: "   " }).shopName,
    null,
  );
  assert.equal(
    resolveRetailReceiptSettings({ retail_receipt_shop_name: null }).shopName,
    null,
  );
});

test("parse: slip shop name accepts both spellings, clears on null/empty, refuses over-long", () => {
  const camel = parseRetailReceiptPatch({
    retailReceiptShopName: "Alkareem Cash and Carry",
  });
  assert.ok(!("error" in camel));
  assert.deepEqual(camel.patch, {
    retail_receipt_shop_name: "Alkareem Cash and Carry",
  });
  const snake = parseRetailReceiptPatch({
    retail_receipt_shop_name: "Alkareem Cash and Carry",
  });
  assert.ok(!("error" in snake));
  assert.deepEqual(snake.patch, {
    retail_receipt_shop_name: "Alkareem Cash and Carry",
  });
  const cleared = parseRetailReceiptPatch({ retail_receipt_shop_name: "" });
  assert.ok(!("error" in cleared));
  assert.deepEqual(cleared.patch, { retail_receipt_shop_name: null });
  const long = parseRetailReceiptPatch({
    retail_receipt_shop_name: "x".repeat(81),
  });
  assert.ok("error" in long);
});

test("parse: non-string values and bad QR URLs are refused", () => {
  const badType = parseRetailReceiptPatch({ retail_receipt_qr_title: 42 });
  assert.ok("error" in badType);
  const badUrl = parseRetailReceiptPatch({
    retail_receipt_qr_image_url: "javascript:alert(1)",
  });
  assert.ok("error" in badUrl);
  const goodUrl = parseRetailReceiptPatch({
    retail_receipt_qr_image_url: "/api/media/t/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png",
  });
  assert.ok(!("error" in goodUrl));
});
