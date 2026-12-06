// The base-price variant label (owner order, Oct 25 2026): the
// choosers (till + waiter) present an item's base price as the
// "Regular" way in, so a line rung at the base price of an item
// that HAS variants snapshots "Regular" as its variant name —
// the kitchen slip then names the size instead of printing
// nothing. Items with no variants snapshot null (no label).
// Kept in its own dependency-free module so node --test can
// drive it directly (lib/till.ts carries the @/ alias, which the
// plain test runner cannot resolve); the call site is
// resolveLine in lib/till.ts, proven by a real variant order on
// staging.
export async function resolveBaseVariantName(
  client: {
    query: (
      text: string,
      params?: unknown[],
    ) => Promise<{ rowCount: number | null }>;
  },
  itemId: string,
): Promise<string | null> {
  const hasVariants = await client.query(
    "SELECT 1 FROM item_variants WHERE item_id = $1 LIMIT 1",
    [itemId],
  );
  return (hasVariants.rowCount ?? 0) > 0 ? "Regular" : null;
}
