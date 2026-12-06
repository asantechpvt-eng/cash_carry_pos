// Near-expiry markdown (167, Phase 1) — pure rules.
// Run: npm test (apps/app/package.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  effectiveMarkdownPercent,
  productMarkdownPercent,
  type MarkdownRule,
} from "./retail-markdown.ts";

const RULE_OFF: MarkdownRule = { enabled: false, percent: 20, hoursBeforeExpiry: 24 };
const RULE_ON: MarkdownRule = { enabled: true, percent: 20, hoursBeforeExpiry: 24 };
// 2026-11-10 10:00 PKT — a batch expiring 2026-11-11 is 14h away.
const NOW = new Date("2026-11-10T10:00:00+05:00");

test("manual markdown wins over the rule and over everything", () => {
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: 30, expiryDate: "2027-06-01", qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    30,
  );
  // Manual 0 clears the markdown even inside the rule window.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: 0, expiryDate: "2026-11-11", qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    null,
  );
});

test("rule applies only inside the window, only with stock, never when expired", () => {
  // Expiring today (ends 23:59, ~14h away, inside 24h) → 20%.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: "2026-11-10", qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    20,
  );
  // Expiring in 3 days (62h away) → outside the window.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: "2026-11-13", qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    null,
  );
  // Rule off → nothing, even inside the window.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: "2026-11-10", qtyOnHand: 5 },
      RULE_OFF,
      NOW,
    ),
    null,
  );
  // No stock → nothing.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: "2026-11-10", qtyOnHand: 0 },
      RULE_ON,
      NOW,
    ),
    null,
  );
  // Already expired → waste, never a sale price.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: "2026-11-09", qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    null,
  );
  // No expiry date → the rule cannot judge it.
  assert.equal(
    effectiveMarkdownPercent(
      { manualPercent: null, expiryDate: null, qtyOnHand: 5 },
      RULE_ON,
      NOW,
    ),
    null,
  );
});

test("product markdown follows the FEFO batch (nearest expiry with stock)", () => {
  assert.equal(
    productMarkdownPercent(
      [
        { manualPercent: null, expiryDate: "2026-11-20", qtyOnHand: 10 },
        { manualPercent: null, expiryDate: "2026-11-10", qtyOnHand: 0 },
        { manualPercent: null, expiryDate: "2026-11-10", qtyOnHand: 3 },
      ],
      RULE_ON,
      NOW,
    ),
    20,
  );
  // No batch qualifies → null.
  assert.equal(
    productMarkdownPercent(
      [{ manualPercent: null, expiryDate: "2026-12-01", qtyOnHand: 10 }],
      RULE_ON,
      NOW,
    ),
    null,
  );
});
