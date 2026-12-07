// DB access for retail price tiers (056, Wave 1 b3). All queries run
// inside the caller's withTenant transaction (RLS confines rows to
// the caller's tenant).
import type { PoolClient } from "pg";
import type { PriceTier, TierInput } from "@/lib/retail-tiers";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export function tierRow(row: Record<string, unknown>): PriceTier {
  return {
    id: row.id as string,
    product_id: row.product_id as string,
    unit_id: (row.unit_id as string | null) ?? null,
    min_qty: num(row.min_qty),
    retail_price_paisa: num(row.retail_price_paisa),
    wholesale_price_paisa:
      row.wholesale_price_paisa === null || row.wholesale_price_paisa === undefined
        ? null
        : num(row.wholesale_price_paisa),
  };
}

export async function fetchProductTiers(
  client: PoolClient,
  productId: string,
): Promise<PriceTier[]> {
  const res = await client.query(
    `SELECT id, product_id, unit_id, min_qty, retail_price_paisa, wholesale_price_paisa
       FROM retail_price_tiers WHERE product_id = $1 ORDER BY min_qty, unit_id NULLS FIRST`,
    [productId],
  );
  return res.rows.map((r) => tierRow(r));
}

export async function fetchAllTiersByProduct(
  client: PoolClient,
  productIds?: readonly string[],
): Promise<Map<string, PriceTier[]>> {
  const res = await client.query(
    productIds
      ? `SELECT id, product_id, unit_id, min_qty, retail_price_paisa, wholesale_price_paisa
           FROM retail_price_tiers WHERE product_id = ANY($1) ORDER BY min_qty, unit_id NULLS FIRST`
      : `SELECT id, product_id, unit_id, min_qty, retail_price_paisa, wholesale_price_paisa
           FROM retail_price_tiers ORDER BY min_qty, unit_id NULLS FIRST`,
    productIds ? [productIds] : [],
  );
  const byProduct = new Map<string, PriceTier[]>();
  for (const row of res.rows) {
    const tier = tierRow(row);
    const list = byProduct.get(tier.product_id) ?? [];
    list.push(tier);
    byProduct.set(tier.product_id, list);
  }
  return byProduct;
}

/** Replace a product's tiers wholesale (PUT semantics, like units). */
export async function replaceProductTiers(
  client: PoolClient,
  tenantId: string,
  productId: string,
  tiers: TierInput[],
): Promise<PriceTier[]> {
  await client.query("DELETE FROM retail_price_tiers WHERE product_id = $1", [productId]);
  for (const tier of tiers) {
    await client.query(
      `INSERT INTO retail_price_tiers
         (tenant_id, product_id, unit_id, min_qty, retail_price_paisa, wholesale_price_paisa)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, productId, tier.unit_id, tier.min_qty, tier.retail_price_paisa, tier.wholesale_price_paisa],
    );
  }
  return fetchProductTiers(client, productId);
}

/** Whether quantity-break pricing is switched on for this tenant
 *  (056; default true, inert for products without tiers). */
export async function fetchTierPricingEnabled(client: PoolClient): Promise<boolean> {
  const res = await client.query(
    "SELECT retail_tier_pricing_enabled FROM tenant_settings LIMIT 1",
  );
  if (res.rowCount === 0) return true;
  return res.rows[0].retail_tier_pricing_enabled !== false;
}
