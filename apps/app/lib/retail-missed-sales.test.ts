// Retail Missed Sales (Dec 1, Candela completion T3 — Candela
// O6) — node --test. The body parser is the API's gate: free
// text the customer asked for, an optional qty, and an optional
// catalog link (existence is the store's check, shape is here).
import test from "node:test";
import assert from "node:assert/strict";
import { parseMissedSaleBody, roundMissedQty } from "./retail-missed-sales.ts";

const UUID = "11111111-2222-3333-4444-555555555555";

test("missed sale: name + qty parse; qty defaults to 1; note trims", () => {
  assert.deepEqual(parseMissedSaleBody({ productName: "Chai Patti" }), {
    input: {
      productName: "Chai Patti",
      qty: 1,
      note: null,
      productId: null,
    },
  });
  assert.deepEqual(
    parseMissedSaleBody({
      productName: "  Sugar  ",
      qty: "2.5",
      note: "  asked at 9pm ",
      productId: UUID,
    }),
    {
      input: {
        productName: "Sugar",
        qty: 2.5,
        note: "asked at 9pm",
        productId: UUID,
      },
    },
  );
  // Empty qty string = omitted (the popup sends "" when blank).
  assert.equal(
    parseMissedSaleBody({ productName: "Rice", qty: "" }).input?.qty,
    1,
  );
  // Blank note = no note.
  assert.equal(
    parseMissedSaleBody({ productName: "Rice", note: "   " }).input?.note,
    null,
  );
});

test("missed sale: bad bodies reject with a reason", () => {
  assert.ok(parseMissedSaleBody({}).error);
  assert.ok(parseMissedSaleBody({ productName: "   " }).error);
  assert.ok(parseMissedSaleBody({ productName: "x".repeat(201) }).error);
  assert.ok(parseMissedSaleBody({ productName: "Rice", qty: 0 }).error);
  assert.ok(parseMissedSaleBody({ productName: "Rice", qty: -2 }).error);
  assert.ok(parseMissedSaleBody({ productName: "Rice", qty: "abc" }).error);
  assert.ok(
    parseMissedSaleBody({ productName: "Rice", qty: 0.0001 }).error,
    "a qty that rounds to zero on the 3dp grid rejects",
  );
  assert.ok(
    parseMissedSaleBody({ productName: "Rice", note: "n".repeat(501) }).error,
  );
  assert.ok(
    parseMissedSaleBody({ productName: "Rice", productId: "not-a-uuid" }).error,
    "a malformed product id rejects (it is never silently dropped)",
  );
});

test("missed sale: qty rounds to the 3dp the column stores", () => {
  assert.equal(roundMissedQty(0.3454), 0.345);
  assert.equal(roundMissedQty(2), 2);
  assert.equal(
    parseMissedSaleBody({ productName: "Rice", qty: "1.2345" }).input?.qty,
    1.235,
  );
});

test("missed sale route: cashier name reads users.full_name (drive-caught Dec 1)", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = dirname(fileURLToPath(import.meta.url));
  const route = readFileSync(
    join(root, "../app/api/retail/missed-sales/route.ts"),
    "utf8",
  );
  assert.ok(
    route.includes("SELECT full_name AS name FROM users"),
    "the users table column is full_name (001) — SELECT name 500s at runtime",
  );
  assert.ok(
    !route.includes('"SELECT name FROM users'),
    "the broken SELECT name form must not come back",
  );
});
