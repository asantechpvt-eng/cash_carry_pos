import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STOCK_REASONS,
  MAX_STOCK_REASON_LENGTH,
  normalizeStockReasons,
  validateStockReasonsInput,
} from "./stock-reasons.ts";

describe("normalizeStockReasons", () => {
  it("falls back to the defaults for null / non-array / empty shapes", () => {
    for (const raw of [null, undefined, "Spoiled", 42, {}, [], ["", "  ", 7]]) {
      assert.deepEqual(normalizeStockReasons(raw), [...DEFAULT_STOCK_REASONS]);
    }
  });

  it("keeps a stored list, cleaned and deduped case-insensitively", () => {
    assert.deepEqual(
      normalizeStockReasons(["  Spoiled ", "spoiled", "Stale  bread", "Expired"]),
      ["Spoiled", "Stale bread", "Expired"],
    );
  });

  it("drops over-long stored labels instead of breaking the read", () => {
    const long = "x".repeat(MAX_STOCK_REASON_LENGTH + 1);
    assert.deepEqual(normalizeStockReasons([long, "Expired"]), ["Expired"]);
    assert.deepEqual(normalizeStockReasons([long]), [...DEFAULT_STOCK_REASONS]);
  });
});

describe("validateStockReasonsInput", () => {
  it("accepts a clean list and normalizes whitespace", () => {
    const res = validateStockReasonsInput(["Spoiled", "  Staff   meal "]);
    assert.deepEqual(res, { ok: true, value: ["Spoiled", "Staff meal"] });
  });

  it("rejects non-arrays, empties and blanks", () => {
    assert.equal(validateStockReasonsInput("Spoiled").ok, false);
    assert.equal(validateStockReasonsInput([]).ok, false);
    assert.equal(validateStockReasonsInput(["Spoiled", " "]).ok, false);
    assert.equal(validateStockReasonsInput([42]).ok, false);
  });

  it("rejects case-insensitive duplicates and over-long labels", () => {
    assert.equal(validateStockReasonsInput(["Spoiled", "SPOILED"]).ok, false);
    assert.equal(
      validateStockReasonsInput(["x".repeat(MAX_STOCK_REASON_LENGTH + 1)]).ok,
      false,
    );
    assert.equal(
      validateStockReasonsInput(["x".repeat(MAX_STOCK_REASON_LENGTH)]).ok,
      true,
    );
  });

  it("caps the list size", () => {
    const many = Array.from({ length: 31 }, (_, i) => `Reason ${i}`);
    assert.equal(validateStockReasonsInput(many).ok, false);
    assert.equal(validateStockReasonsInput(many.slice(0, 30)).ok, true);
  });
});
