// Unit tests for the base-price variant label (lib/variant-
// snapshot.ts, owner order Oct 25 2026): a line rung at the base
// price of an item that HAS variants snapshots "Regular", so the
// kitchen slip names the size; an item with no variants snapshots
// null. The call site (resolveLine in lib/till.ts) is proven by a
// real variant order on staging — this file pins the decision
// itself. Run: node --test lib/variant-snapshot.test.ts
// (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveBaseVariantName } from "./variant-snapshot.ts";

const SOUP = "11111111-1111-4111-8111-111111111111";
const FRIES = "22222222-2222-4222-8222-222222222222";

function fakeClient(withVariants: boolean) {
  const seen: { text: string; params?: unknown[] }[] = [];
  return {
    seen,
    query: async (text: string, params?: unknown[]) => {
      seen.push({ text, params });
      return { rowCount: withVariants ? 1 : 0 };
    },
  };
}

test("an item with variants snapshots Regular", async () => {
  const client = fakeClient(true);
  assert.equal(await resolveBaseVariantName(client, SOUP), "Regular");
  assert.equal(client.seen.length, 1);
  assert.match(client.seen[0].text, /FROM item_variants WHERE item_id/);
  assert.deepEqual(client.seen[0].params, [SOUP]);
});

test("an item without variants snapshots nothing", async () => {
  const client = fakeClient(false);
  assert.equal(await resolveBaseVariantName(client, FRIES), null);
});

test("a null rowCount reads as no variants", async () => {
  const client = {
    query: async () => ({ rowCount: null }),
  };
  assert.equal(await resolveBaseVariantName(client, FRIES), null);
});
