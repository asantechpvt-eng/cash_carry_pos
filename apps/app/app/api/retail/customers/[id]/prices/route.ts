import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  parseCustomerPricesBody,
} from "@/lib/retail-customer-prices";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/customers/[id]/prices — per-customer price overrides
// (088, Xona parity Phase 2). GET lists the customer's overrides
// (the counter fetches these when a customer is attached, so the
// preview can price lines at the customer's own rates); PUT
// replaces them wholesale — an empty overrides array clears them.
// PUT is owner/supervisor only; GET is any counter role. Every
// override is validated against the catalog (product active, unit
// belongs to the product) before anything is written, and the
// replace runs in the one withTenant transaction.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const { id } = await params;
  if (!UUID_RE.test(id)) return badRequest("customerId must be a valid id");
  const overrides = await withTenant(session.tenantId, async (client) => {
    const customer = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND is_active = true`,
      [id],
    );
    if (customer.rowCount === 0) return null;
    const res = await client.query(
      `SELECT product_id, unit_id, price_paisa FROM retail_customer_prices
        WHERE customer_id = $1 ORDER BY product_id, unit_id NULLS FIRST`,
      [id],
    );
    return res.rows.map((r) => ({
      productId: r.product_id as string,
      unitId: (r.unit_id as string | null) ?? null,
      pricePaisa: Number(r.price_paisa),
    }));
  });
  if (overrides === null) return badRequest("Customer not found");
  return NextResponse.json({ overrides });
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "price_change");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!UUID_RE.test(id)) return badRequest("customerId must be a valid id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCustomerPricesBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome: { count: number } | { error: string; status: number } =
      await withTenant(session.tenantId, async (client) => {
      const customer = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND is_active = true`,
        [id],
      );
      if (customer.rowCount === 0) return { error: "Customer not found", status: 400 };
      // Validate every override against the catalog before writing.
      for (const o of parsed.overrides) {
        const product = await client.query(
          `SELECT id FROM products WHERE id = $1 AND is_active = true`,
          [o.product_id],
        );
        if (product.rowCount === 0) {
          return { error: `Product ${o.product_id} was not found or is inactive`, status: 400 };
        }
        if (o.unit_id) {
          const unit = await client.query(
            `SELECT id FROM product_units WHERE id = $1 AND product_id = $2`,
            [o.unit_id, o.product_id],
          );
          if (unit.rowCount === 0) {
            return { error: `Unit ${o.unit_id} does not belong to product ${o.product_id}`, status: 400 };
          }
        }
      }
      // Identity-preserving replace (owner Dec 27, 2026),
      // same rule as branch prices: an override that stays
      // keeps its id (price + updated_at updated in place),
      // a new one inserts, only removed ones are deleted —
      // a DELETE-all + INSERT gave every row a new id on
      // every save and the offline pull could never match
      // the replacement to the row it already held, so stale
      // customer prices piled up offline.
      const existing = await client.query(
        `SELECT id, product_id, unit_id FROM retail_customer_prices
          WHERE customer_id = $1`,
        [id],
      );
      const keyOf = (productId: unknown, unitId: unknown) =>
        `${String(productId)}|${unitId == null ? "" : String(unitId)}`;
      const existingByKey = new Map(
        existing.rows.map((r) => [keyOf(r.product_id, r.unit_id), String(r.id)]),
      );
      const kept = new Set<string>();
      for (const o of parsed.overrides) {
        const existingId = existingByKey.get(keyOf(o.product_id, o.unit_id));
        if (existingId) {
          kept.add(existingId);
          await client.query(
            `UPDATE retail_customer_prices
                SET price_paisa = $2, updated_at = now()
              WHERE id = $1`,
            [existingId, o.price_paisa],
          );
        } else {
          await client.query(
            `INSERT INTO retail_customer_prices
               (tenant_id, customer_id, product_id, unit_id, price_paisa)
             VALUES ($1, $2, $3, $4, $5)`,
            [session.tenantId, id, o.product_id, o.unit_id, o.price_paisa],
          );
        }
      }
      for (const r of existing.rows) {
        if (!kept.has(String(r.id))) {
          await client.query(
            `DELETE FROM retail_customer_prices WHERE id = $1`,
            [r.id],
          );
        }
      }
      return { count: parsed.overrides.length };
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ overrides: parsed.overrides, count: outcome.count });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
