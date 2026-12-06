// DB access for deals (shared by the deal routes).
import type { PoolClient } from "pg";
import { dealScheduleState, karachiMoment } from "@asantech/billing";
import type { DealInput } from "@/lib/deal-payload";

export async function fetchDealDetail(client: PoolClient, dealId: string) {
  // Date/time columns are cast to text so the API speaks plain
  // 'YYYY-MM-DD' / 'HH:MM:SS' strings (node-pg would otherwise hand
  // back Date objects whose serialisation depends on the process TZ).
  const deal = await client.query(
    `SELECT id, name, description, price_paisa,
            valid_from::text AS valid_from, valid_to::text AS valid_to,
            weekdays, time_from::text AS time_from, time_to::text AS time_to,
            applies_to, is_active, sort_order, created_at, updated_at
     FROM deals WHERE id = $1`,
    [dealId],
  );
  if (deal.rowCount === 0) return null;
  const items = await client.query(
    `SELECT di.id, di.item_id, mi.name AS item_name, di.qty, di.slot_label, di.sort_order
     FROM deal_items di JOIN menu_items mi ON mi.id = di.item_id
     WHERE di.deal_id = $1 ORDER BY di.sort_order, mi.name`,
    [dealId],
  );
  const row = deal.rows[0];
  return {
    ...row,
    // Schema 019: the schedule's display state at this moment —
    // 'always' | 'active_now' | 'scheduled' | 'expired' (see
    // dealScheduleState in @asantech/billing). Channel-neutral: the
    // manager sees the window; applies_to rides along separately.
    schedule_state: dealScheduleState(
      {
        validFrom: row.valid_from,
        validTo: row.valid_to,
        weekdays: row.weekdays,
        timeFrom: row.time_from,
        timeTo: row.time_to,
      },
      karachiMoment(new Date()),
    ),
    items: items.rows,
  };
}

export async function replaceDealItems(
  client: PoolClient,
  tenantId: string,
  dealId: string,
  input: DealInput,
) {
  await client.query("DELETE FROM deal_items WHERE deal_id = $1", [dealId]);
  for (const it of input.items) {
    await client.query(
      `INSERT INTO deal_items (tenant_id, deal_id, item_id, qty, slot_label, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantId, dealId, it.item_id, it.qty, it.slot_label, it.sort_order],
    );
  }
}
