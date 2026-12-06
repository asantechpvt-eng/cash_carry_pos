// Unit tests for the bakery P1 cake matrix pure rules
// (lib/bakery-cake-matrix.ts, 164). Run:
// npm test lib/bakery-cake-matrix.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dailyCakeLimitRefusal,
  isDailyCakeLimitReached,
  isPickupSlotFull,
  parseCakeConfig,
  parseCakeOptionBody,
  parseCakeOptionPatch,
  parseCakeSizeBody,
  parseCakeSizePatch,
  parsePickupSlotBody,
  parsePickupSlotPatch,
  pickupSlotFullRefusal,
  priceCustomCake,
} from "./bakery-cake-matrix.ts";

const SIZE_1KG = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "1 kg",
  weightKg: 1,
  servings: 8,
  basePricePaisa: 150000,
  isActive: true,
};
const SIZE_2KG = { ...SIZE_1KG, name: "2 kg", weightKg: 2, servings: 16, basePricePaisa: 280000 };

test("cake price: size base + flat options, per-kg options scale with weight", () => {
  const price = priceCustomCake({
    size: SIZE_1KG,
    tiers: [{ id: "a", name: "2 tiers", pricePaisa: 20000, priceMode: "flat" }],
    fillings: [{ id: "b", name: "Chocolate ganache", pricePaisa: 15000, priceMode: "per_kg" }],
    decorations: [{ id: "c", name: "Fondant topper", pricePaisa: 10000, priceMode: "flat" }],
    pricingBasis: "per_kg",
  });
  // 150000 + 20000 + 15000 + 10000 = 195000; per kg = 195000.
  assert.equal(price.totalPaisa, 195000);
  assert.equal(price.perUnitPaisa, 195000);
  assert.equal(price.perUnitLabel, "per kg");
  // Same cake, 2 kg: the per-kg filling doubles.
  const twoKg = priceCustomCake({
    size: SIZE_2KG,
    tiers: [{ id: "a", name: "2 tiers", pricePaisa: 20000, priceMode: "flat" }],
    fillings: [{ id: "b", name: "Chocolate ganache", pricePaisa: 15000, priceMode: "per_kg" }],
    decorations: [{ id: "c", name: "Fondant topper", pricePaisa: 10000, priceMode: "flat" }],
    pricingBasis: "per_kg",
  });
  assert.equal(twoKg.totalPaisa, 280000 + 20000 + 30000 + 10000);
  assert.equal(twoKg.perUnitPaisa, Math.round(twoKg.totalPaisa / 2));
});

test("cake price: per-serving quote divides by servings, never by weight", () => {
  const price = priceCustomCake({
    size: SIZE_1KG,
    tiers: [],
    fillings: [],
    decorations: [],
    pricingBasis: "per_serving",
  });
  assert.equal(price.totalPaisa, 150000);
  assert.equal(price.perUnitPaisa, Math.round(150000 / 8));
  assert.equal(price.perUnitLabel, "per serving");
  // The whole-cake total never changes with the quote basis.
  const perKg = priceCustomCake({
    size: SIZE_1KG,
    tiers: [],
    fillings: [],
    decorations: [],
    pricingBasis: "per_kg",
  });
  assert.equal(perKg.totalPaisa, price.totalPaisa);
});

test("cake config parse: ids must be valid, duplicates refuse, prices never come from the client", () => {
  const ok = parseCakeConfig({
    sizeId: SIZE_1KG.id,
    tierOptionIds: [],
    fillingOptionIds: [],
    decorationOptionIds: [],
  });
  assert.equal("config" in ok, true);
  assert.match(
    (parseCakeConfig({ sizeId: "not-a-uuid", tierOptionIds: [], fillingOptionIds: [], decorationOptionIds: [] }) as { error: string }).error,
    /size/,
  );
  assert.match(
    (parseCakeConfig({
      sizeId: SIZE_1KG.id,
      tierOptionIds: [SIZE_1KG.id, SIZE_1KG.id],
      fillingOptionIds: [],
      decorationOptionIds: [],
    }) as { error: string }).error,
    /only once/,
  );
});

test("daily cake limit: 0 means no limit, booked == limit is full, the refusal names the day", () => {
  assert.equal(isDailyCakeLimitReached(4, 5), false);
  assert.equal(isDailyCakeLimitReached(5, 5), true);
  assert.equal(isDailyCakeLimitReached(99, 0), false);
  assert.match(dailyCakeLimitRefusal("2026-11-12", 5), /2026-11-12/);
  assert.equal(isPickupSlotFull(1, 2), false);
  assert.equal(isPickupSlotFull(2, 2), true);
  assert.match(pickupSlotFullRefusal("10:00 – 12:00"), /10:00/);
});

test("matrix create bodies: a size needs weight + servings + price, an option needs a kind + mode, a slot needs times", () => {
  assert.equal(
    "size" in parseCakeSizeBody({ name: "1 kg", weightKg: 1, servings: 8, basePricePaisa: 150000 }),
    true,
  );
  assert.match(
    (parseCakeSizeBody({ name: "1 kg", weightKg: 0, servings: 8, basePricePaisa: 150000 }) as { error: string }).error,
    /weight/,
  );
  assert.equal(
    "option" in parseCakeOptionBody({ kind: "filling", name: "Ganache", pricePaisa: 15000, priceMode: "per_kg" }),
    true,
  );
  assert.match(
    (parseCakeOptionBody({ kind: "icing", name: "Ganache", pricePaisa: 15000, priceMode: "flat" }) as { error: string }).error,
    /kind/,
  );
  assert.equal(
    "slot" in parsePickupSlotBody({ label: "Morning", startTime: "10:00", endTime: "12:00", maxOrders: 3 }),
    true,
  );
  assert.match(
    (parsePickupSlotBody({ label: "Morning", startTime: "12:00", endTime: "10:00", maxOrders: 3 }) as { error: string }).error,
    /start|end|time/i,
  );
});

test("matrix patch bodies: partial, at least one field, a bad mode refuses", () => {
  const sizePatch = parseCakeSizePatch({ basePricePaisa: 160000 });
  assert.equal("patch" in sizePatch, true);
  assert.match(
    (parseCakeSizePatch({}) as { error: string }).error,
    /at least one/,
  );
  const optionPatch = parseCakeOptionPatch({ priceMode: "per_kg" });
  assert.equal("patch" in optionPatch, true);
  assert.match(
    (parseCakeOptionPatch({ priceMode: "per_slice" }) as { error: string }).error,
    /priceMode|flat|per_kg/,
  );
  const slotPatch = parsePickupSlotPatch({ isActive: false });
  assert.equal("patch" in slotPatch, true);
});
