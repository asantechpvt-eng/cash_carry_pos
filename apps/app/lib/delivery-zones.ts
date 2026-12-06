// Delivery zones (schema 028): tenant-defined named areas, each with
// its own delivery fee. Shared parsing for the Settings API plus the
// zone lookup the till order paths validate against.
//
// A zone is a label + a suggested fee, never a pricing rule of its own:
// choosing one at the till only AUTO-FILLS the delivery fee field —
// the fee stored on the order is still the order's delivery_fee_paisa,
// computed by the same code path as before zones existed (explicit 0 =
// waived, blank at the till = the tenant's flat fee). An order's
// delivery_zone_id records WHICH area it went to; nothing downstream
// re-derives money from the zone.
import type { PoolClient } from "pg";
import { optBool, optInt, reqString } from "@/lib/api";
import { asPaisa, rupeesToPaisa } from "@/lib/money";

export const DELIVERY_ZONE_COLS = `id, name, fee_paisa, is_active, sort_order, created_at, updated_at`;

export interface DeliveryZoneInput {
  name: string;
  fee_paisa: number;
  is_active: boolean;
  sort_order: number;
}

export function parseDeliveryZoneBody(
  body: Record<string, unknown>,
): DeliveryZoneInput | { error: string } {
  const name = reqString(body.name, 120);
  if (!name) return { error: "Zone name is required" };
  // The fee arrives as exactly one of fee (rupees, what the Settings
  // form sends) or feePaisa (API callers). 0 is a real fee — a
  // free-delivery area — so it is accepted, unlike a service charge.
  const hasR = body.fee !== undefined && body.fee !== null;
  const hasP = body.feePaisa !== undefined && body.feePaisa !== null;
  if (hasR === hasP) {
    return { error: "Zone fee needs exactly one of fee (rupees) or feePaisa" };
  }
  const feePaisa = hasR ? rupeesToPaisa(body.fee) : asPaisa(body.feePaisa);
  if (feePaisa === null || feePaisa < 0 || feePaisa > 100_000_000) {
    return { error: "Zone fee must be a non-negative amount" };
  }
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return { error: "sortOrder must be an integer" };
  return {
    name,
    fee_paisa: feePaisa,
    is_active: optBool(body.isActive) ?? true,
    sort_order: sortOrder,
  };
}

export interface DeliveryZoneLite {
  id: string;
  name: string;
  fee_paisa: number;
}

/** The zone a till order claims, or null when it does not exist here.
 *  Runs inside the caller's withTenant context, so RLS already confines
 *  the read to this tenant. Only ACTIVE zones may be stamped onto a
 *  new/edited order — a deactivated area stops being offered, and an
 *  order mid-flight at deactivation keeps the zone it already has
 *  (this lookup is not used to re-validate stored rows). */
export async function findActiveZone(
  client: PoolClient,
  zoneId: string,
): Promise<DeliveryZoneLite | null> {
  const res = await client.query<DeliveryZoneLite>(
    `SELECT id, name, fee_paisa FROM delivery_zones
      WHERE id = $1 AND is_active = true`,
    [zoneId],
  );
  return res.rows[0] ?? null;
}
