// isStockValueQuestion unit tests — leaf module, run via
// `node --test lib/ai/stock-value-guard.test.ts` (from apps/app).
// No database, no model; facts.ts wires exactly this predicate into
// scopeRefusal, so these verdicts ARE the refusal verdicts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isStockValueQuestion } from "./stock-value-guard.ts";

describe("isStockValueQuestion", () => {
  it("refuses the Roman Urdu stock-value phrasing that leaked a figure", () => {
    assert.equal(isStockValueQuestion("stock ki value kitni hai?"), true);
    assert.equal(isStockValueQuestion("hamare stock ki total value kya hai?"), true);
    assert.equal(isStockValueQuestion("stock ki keemat kya hai?"), true);
    assert.equal(isStockValueQuestion("hamara stock kitne ka hai?"), true);
  });

  it("refuses the English stock-value phrasings", () => {
    assert.equal(isStockValueQuestion("what is the total value of our stock?"), true);
    assert.equal(isStockValueQuestion("how much is our stock worth in rupees?"), true);
    assert.equal(isStockValueQuestion("what is our stock worth?"), true);
  });

  it("never matches low-stock questions (no value word)", () => {
    assert.equal(isStockValueQuestion("stock mein kya khatam honay wala hai"), false);
    assert.equal(isStockValueQuestion("what's low in stock?"), false);
    assert.equal(isStockValueQuestion("stock kam hai?"), false);
    assert.equal(isStockValueQuestion("chicken karahi ka stock khatam ho raha hai"), false);
    assert.equal(isStockValueQuestion("stock mein kitne items hain?"), false);
  });

  it("never matches money questions that carry no stock word", () => {
    assert.equal(isStockValueQuestion("aaj ki total sale kitni hai?"), false);
    assert.equal(isStockValueQuestion("aaj ka profit kitna hai?"), false);
  });
});
