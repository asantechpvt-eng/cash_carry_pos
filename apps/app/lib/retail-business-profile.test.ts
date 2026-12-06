// Unit tests for the Retail Business Profile validation
// (lib/retail-business-profile.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-business-profile.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBusinessProfilePatch } from "./retail-business-profile.ts";

test("parseBusinessProfilePatch accepts a full profile save", () => {
  assert.deepEqual(
    parseBusinessProfilePatch({
      businessName: "  Asan Cash & Carry  ",
      address: "Main Bazaar, Hasilpur",
      phone: "0300 1234567",
    }),
    {
      patch: {
        businessName: "Asan Cash & Carry",
        address: "Main Bazaar, Hasilpur",
        phone: "0300 1234567",
      },
    },
  );
});

test("parseBusinessProfilePatch is partial: absent keys keep stored values", () => {
  assert.deepEqual(parseBusinessProfilePatch({ phone: "0300 1112223" }), {
    patch: { phone: "0300 1112223" },
  });
});

test("parseBusinessProfilePatch clears address/phone with an empty string", () => {
  assert.deepEqual(parseBusinessProfilePatch({ address: "", phone: "   " }), {
    patch: { address: null, phone: null },
  });
});

test("parseBusinessProfilePatch never clears the business name", () => {
  for (const body of [{ businessName: "" }, { businessName: "   " }, { businessName: null }]) {
    const res = parseBusinessProfilePatch(body) as { error: string };
    assert.match(res.error, /Business name is required/);
  }
});

test("parseBusinessProfilePatch rejects empty and over-long values", () => {
  assert.ok("error" in parseBusinessProfilePatch({}));
  assert.ok("error" in parseBusinessProfilePatch(null));
  assert.ok("error" in parseBusinessProfilePatch({ businessName: 42 }));
  assert.match(
    (parseBusinessProfilePatch({ businessName: "x".repeat(121) }) as { error: string }).error,
    /120 characters/,
  );
  assert.match(
    (parseBusinessProfilePatch({ address: "x".repeat(501) }) as { error: string }).error,
    /500 characters/,
  );
  assert.match(
    (parseBusinessProfilePatch({ phone: "x".repeat(41) }) as { error: string }).error,
    /40 characters/,
  );
});
