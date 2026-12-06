// DB access for menu items (shared by the item routes).
import type { PoolClient } from "pg";
import type { ItemInput } from "@/lib/item-payload";
import type { DesiMenuFlags } from "@/lib/desi-menu";

const ITEM_COLS =
  "id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order, created_at, updated_at";

/**
 * One item's detail. The desi menu fields (043) are selected ONLY
 * when the caller's DesiMenuFlags allow them — each column rides on
 * its own flag, exactly like the writes in the item routes. With no
 * flags (e.g. the AI agent's callers, which never pass them) the
 * query and the returned shape are byte-identical to before 043.
 */
export async function fetchItemDetail(
  client: PoolClient,
  itemId: string,
  desi?: DesiMenuFlags,
) {
  const cols =
    ITEM_COLS +
    (desi?.kitchenSections ? ", kitchen_section" : "") +
    (desi?.signature ? ", is_signature" : "");
  const item = await client.query(
    `SELECT ${cols} FROM menu_items WHERE id = $1`,
    [itemId],
  );
  if (item.rowCount === 0) return null;
  const variants = await client.query(
    "SELECT id, name, price_paisa, price_delta_paisa, sort_order FROM item_variants WHERE item_id = $1 ORDER BY sort_order, name",
    [itemId],
  );
  const groups = await client.query(
    "SELECT group_id FROM item_addon_groups WHERE item_id = $1 ORDER BY sort_order",
    [itemId],
  );
  return {
    ...item.rows[0],
    variants: variants.rows,
    addon_group_ids: groups.rows.map((r) => r.group_id as string),
  };
}

/** Replace an item's variants / addon-group attachments when provided. */
export async function replaceChildren(
  client: PoolClient,
  tenantId: string,
  itemId: string,
  input: ItemInput,
) {
  if (input.variants !== undefined) {
    await client.query("DELETE FROM item_variants WHERE item_id = $1", [itemId]);
    for (const v of input.variants) {
      await client.query(
        `INSERT INTO item_variants (tenant_id, item_id, name, price_paisa, price_delta_paisa, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, itemId, v.name, v.price_paisa, v.price_delta_paisa, v.sort_order],
      );
    }
  }
  if (input.addon_group_ids !== undefined) {
    await client.query("DELETE FROM item_addon_groups WHERE item_id = $1", [itemId]);
    for (let i = 0; i < input.addon_group_ids.length; i++) {
      await client.query(
        `INSERT INTO item_addon_groups (tenant_id, item_id, group_id, sort_order)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, itemId, input.addon_group_ids[i], i],
      );
    }
  }
}
