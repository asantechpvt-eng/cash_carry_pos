// Tests for lib/retail-fbr.ts (Wave 3 i2) — the machinery is BUILT
// BUT INACTIVE: these tests pin that honesty in place.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FBR_NOT_ACTIVE_MESSAGE,
  FBR_TRANSMISSION_ACTIVE,
  buildFbrInvoiceNo,
  buildFbrQueuePayload,
  fbrQueueingActive,
} from "./retail-fbr.ts";

test("activation is hard-off: queueing can never be active in this build", () => {
  assert.equal(FBR_TRANSMISSION_ACTIVE, false);
  assert.equal(fbrQueueingActive({ fbr_enabled: true }), false);
  assert.equal(fbrQueueingActive({ fbr_enabled: false }), false);
  assert.equal(FBR_NOT_ACTIVE_MESSAGE, "FBR integration is not active — credentials not configured");
});

test("invoice numbers come from prefix + zero-padded sequence", () => {
  assert.equal(buildFbrInvoiceNo("RT", 42), "RT-000042");
  assert.equal(buildFbrInvoiceNo(null, 7), "000007");
  assert.equal(buildFbrInvoiceNo("  ", 1), "000001");
});

test("queue payload snapshots the sale figures exactly, with no submission claims", () => {
  const payload = buildFbrQueuePayload(
    {
      id: "sale-1",
      created_at: "2026-10-19T05:00:00.000Z",
      counter_no: "1",
      payment_method: "cash",
      subtotal_paisa: "11800",
      discount_paisa: 0,
      tax_paisa: "1800",
      tax_rate_percent: "18",
      tax_inclusive: true,
      tax_authority: "FBR",
      total_paisa: 11800,
      items: [
        { product_name: "Rice 5kg", qty: "1", unit_price_paisa: "11800", line_total_paisa: 11800, tax_paisa: "1800" },
      ],
    },
    "RT-000042",
  );
  assert.equal(payload.invoice_no, "RT-000042");
  assert.equal(payload.tax_paisa, 1800);
  assert.deepEqual(payload.items, [
    { product_name: "Rice 5kg", qty: 1, unit_price_paisa: 11800, line_total_paisa: 11800, tax_paisa: 1800 },
  ]);
  const text = JSON.stringify(payload).toLowerCase();
  assert.equal(text.includes("submitted"), false);
  assert.equal(text.includes("verified"), false);
  assert.equal(text.includes("credential"), false);
});
