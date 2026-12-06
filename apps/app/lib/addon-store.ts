// DB access for addon groups (shared by the addon-group routes).
import type { PoolClient } from "pg";
import type { AddonGroupInput } from "@/lib/addon-payload";

export async function fetchGroupDetail(client: PoolClient, groupId: string) {
  const group = await client.query(
    "SELECT id, name, min_select, max_select, sort_order, created_at, updated_at FROM addon_groups WHERE id = $1",
    [groupId],
  );
  if (group.rowCount === 0) return null;
  const addons = await client.query(
    "SELECT id, name, price_paisa, is_active, sort_order FROM item_addons WHERE group_id = $1 ORDER BY sort_order, name",
    [groupId],
  );
  return { ...group.rows[0], addons: addons.rows };
}

/** Replace a group's addons when the payload provides them. */
export async function replaceAddons(
  client: PoolClient,
  tenantId: string,
  groupId: string,
  input: AddonGroupInput,
) {
  if (input.addons === undefined) return;
  await client.query("DELETE FROM item_addons WHERE group_id = $1", [groupId]);
  for (const a of input.addons) {
    await client.query(
      `INSERT INTO item_addons (tenant_id, group_id, name, price_paisa, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, groupId, a.name, a.price_paisa, a.is_active, a.sort_order],
    );
  }
}
