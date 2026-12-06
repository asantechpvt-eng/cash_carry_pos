// DB access for retail customer types (185, Candela completion T2)
// — shared by the customer-types API and the counter route (the
// popup's type picker rides the counter payload). Queries run
// inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import type { RetailCustomerType } from "@/lib/retail-customer-types";

/** Active customer types for the tenant, default first then by
 *  name — the order every picker shows them in. */
export async function listCustomerTypes(
  client: PoolClient,
): Promise<RetailCustomerType[]> {
  const res = await client.query(
    `SELECT id, name, discount_percent, is_default, is_active
       FROM retail_customer_types
      WHERE is_active = true
      ORDER BY is_default DESC, lower(name)`,
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    discount_percent: r.discount_percent as string,
    is_default: r.is_default === true,
    is_active: r.is_active === true,
  }));
}
