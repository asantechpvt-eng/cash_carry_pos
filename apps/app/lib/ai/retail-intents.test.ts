// Unit tests for the retail AI intents (T9 3.1) — pure keyword
// matching + product-name extraction. The DB paths run in the
// staging drive, not here.
// Run: node --test --import ./test-loader.mjs lib/ai/retail-intents.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchRetailIntent, productNameCandidate } from "./retail-intents.ts";

test("sales today intents (English + Roman Urdu)", () => {
  assert.equal(matchRetailIntent("What are today's sales?"), "retail_sales_today");
  assert.equal(matchRetailIntent("aaj ki sale kitni hui?"), "retail_sales_today");
  assert.equal(matchRetailIntent("aaj kitna bika?"), "retail_sales_today");
});

test("khata intents — total and named customer", () => {
  assert.equal(matchRetailIntent("How much khata is outstanding?"), "retail_khata");
  assert.equal(matchRetailIntent("Bilal ka khata kitna hai?"), "retail_khata");
  assert.equal(matchRetailIntent("udhaar kitna baqi hai?"), "retail_khata");
});

test("low stock / expiring / top items", () => {
  assert.equal(matchRetailIntent("What's low in stock?"), "retail_low_stock");
  assert.equal(matchRetailIntent("konsi cheezein khatam honay wali hain?"), "retail_low_stock");
  assert.equal(matchRetailIntent("What is expiring soon?"), "retail_expiring");
  assert.equal(matchRetailIntent("expiry date wali cheezein batao"), "retail_expiring");
  assert.equal(matchRetailIntent("What are today's top items?"), "retail_top_items");
  assert.equal(matchRetailIntent("sab se zyada bikne wala item?"), "retail_top_items");
});

test("product stock / price by name", () => {
  assert.equal(matchRetailIntent("cheeni ka stock kitna hai?"), "retail_product_stock");
  assert.equal(matchRetailIntent("atta ki price kya hai?"), "retail_product_price");
  assert.equal(matchRetailIntent("dalda ghee ka rate?"), "retail_product_price");
  // Regression (T9 drive): a price question carrying the generic
  // quantity word kitni/kitna must stay a price question — the
  // stock branch used to swallow it.
  assert.equal(matchRetailIntent("cheeni ki qeemat kitni hai?"), "retail_product_price");
  assert.equal(matchRetailIntent("atta ka rate kitna hai?"), "retail_product_price");
  assert.equal(matchRetailIntent("cheeni kitne ki hai?"), "retail_product_price");
  assert.equal(matchRetailIntent("cheeni kitna baki hai?"), "retail_product_stock");
});

test("help + unknown", () => {
  assert.equal(matchRetailIntent("help"), "retail_help");
  assert.equal(matchRetailIntent("what is the weather?"), null);
  assert.equal(matchRetailIntent(""), null);
});

test("productNameCandidate strips intent words, keeps the name", () => {
  assert.equal(productNameCandidate("cheeni ka stock kitna hai?"), "cheeni");
  assert.equal(productNameCandidate("Dalda Ghee ki price?"), "dalda ghee");
  assert.equal(productNameCandidate("Bilal ka khata kitna hai?"), "bilal khata");
  assert.equal(productNameCandidate("aaj ki sale?"), "aaj sale");
  assert.equal(productNameCandidate(""), "");
});
