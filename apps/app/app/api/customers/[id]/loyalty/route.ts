import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  isUuid,
  notFound,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import {
  getLoyaltySettings,
  loyaltyBalance,
} from "@/lib/loyalty";

// GET /api/customers/[id]/loyalty — the customer's points story:
// settings snapshot, live balance, its paisa value, and the ledger
// (newest first). The balance is the chain sum — the same figure the
// till checks before a redemption.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer not found");
  const data = await withTenant(session.tenantId, async (client) => {
    const cust = await client.query(
      "SELECT id, name FROM customers WHERE id = $1",
      [id],
    );
    if (cust.rowCount === 0) return null;
    const settings = await getLoyaltySettings(client);
    const balance = await loyaltyBalance(client, id);
    const entries = await client.query(
      `SELECT l.id, l.order_id, o.order_number, l.kind, l.points,
              l.balance_after, l.note, l.created_at
         FROM loyalty_ledger l
         LEFT JOIN orders o ON o.id = l.order_id
        WHERE l.customer_id = $1
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 200`,
      [id],
    );
    return {
      customer: cust.rows[0],
      settings,
      balance_points: balance,
      balance_value_paisa: balance * settings.point_value_paisa,
      entries: entries.rows,
    };
  });
  if (!data) return notFound("Customer not found");
  return NextResponse.json(data);
}
