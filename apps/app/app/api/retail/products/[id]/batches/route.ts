import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
  forbidden,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { hasPermission } from "@/lib/retail-permissions";
import {
  branchBatchWhereClause,
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
  resolveBranchStockScope,
} from "@/lib/branch-stock";

// GET /api/retail/products/[id]/batches?branchId= (190, Candela
// completion T7 — Candela J19 batch details). The product's
// stock batches at the counter's branch, FEFO order, for the
// counter's read-only batch-details popup. Cost rides only for
// owner/supervisor (the counter's canViewMargin rule) — a
// cashier's payload carries cost_paisa: null. Behind
// requireFeature ("retail_catalog") + the products module;
// owner/supervisor/cashier read.

const READ_ROLES = ["owner", "supervisor", "cashier"] as const;

type Ctx = { params: Promise<{ id: string }> };

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const branchParam = new URL(req.url).searchParams.get("branchId");
  const branchId = branchParam && isUuid(branchParam) ? branchParam : null;
  const role = await sessionRole(session);
const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, role),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
  const effectiveBranchId = lockedBranchId(branchLock, branchParam);
  const canViewCost =
    (role === "owner" || role === "supervisor") &&
    (await hasPermission(session, "profit_view"));

  const data = await withTenant(session.tenantId, async (client) => {
    const product = await client.query(
      "SELECT id, name, base_unit FROM products WHERE id = $1",
      [id],
    );
    if (product.rowCount === 0) return null;
    const scope = await resolveBranchStockScope(client, session.tenantId, effectiveBranchId);
    const clause = branchBatchWhereClause(scope, 2);
    const batches = await client.query(
      `SELECT id, batch_no, expiry_date::text AS expiry_date, mfg_date::text AS mfg_date,
              qty_on_hand, cost_paisa, received_at
         FROM stock_batches
        WHERE product_id = $1 AND qty_on_hand <> 0${clause.sql}
        ORDER BY expiry_date NULLS LAST, received_at, id`,
      [id, ...clause.params],
    );
    return {
      product: {
        id: product.rows[0].id as string,
        name: product.rows[0].name as string,
        base_unit: product.rows[0].base_unit as string,
      },
      batches: batches.rows.map((b) => ({
        id: b.id as string,
        batch_no: (b.batch_no as string | null) ?? null,
        expiry_date: (b.expiry_date as string | null) ?? null,
        mfg_date: (b.mfg_date as string | null) ?? null,
        qty_on_hand: num(b.qty_on_hand),
        cost_paisa: canViewCost ? num(b.cost_paisa) : null,
        received_at: b.received_at ? new Date(b.received_at as string).toISOString() : null,
      })),
    };
  });
  if (!data) return notFound("Product not found");
  return NextResponse.json(data);
}
