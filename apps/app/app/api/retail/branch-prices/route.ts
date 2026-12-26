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
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import {
  parseBranchPricesBody,
} from "@/lib/retail-branch-prices";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/branch-prices — per-branch price overrides (164).
// GET ?branchId=<uuid> lists the branch's overrides (the counter
// fetches these through /api/retail/counter instead; this list is
// for the Branch Prices page). PUT replaces them wholesale — an
// empty overrides array clears them. PUT is owner/supervisor only;
// GET is any counter role. Every override is validated against the
// catalog (product active, unit belongs to the product, branch
// active) before anything is written, and the replace runs in the
// one withTenant transaction. The central price is never touched:
// clearing an override restores it.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "branch_prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (!branchId || !UUID_RE.test(branchId)) return badRequest("branchId must be a valid id");
const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchId);
  if (branchRefused) return forbidden(branchRefused);

  const overrides = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      `SELECT id FROM branches WHERE id = $1 AND is_active = true`,
      [branchId],
    );
    if (branch.rowCount === 0) return null;
    const res = await client.query(
      `SELECT branch_id, product_id, unit_id, retail_price_paisa, wholesale_price_paisa FROM retail_branch_prices
        WHERE branch_id = $1 ORDER BY product_id, unit_id NULLS FIRST`,
      [branchId],
    );
    return res.rows.map((r) => ({
      branchId: r.branch_id as string,
      productId: r.product_id as string,
      unitId: (r.unit_id as string | null) ?? null,
      retailPricePaisa: r.retail_price_paisa === null ? null : Number(r.retail_price_paisa),
      wholesalePricePaisa: r.wholesale_price_paisa === null ? null : Number(r.wholesale_price_paisa),
    }));
  });
  if (overrides === null) return badRequest("Branch not found");
  return NextResponse.json({ overrides });
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "branch_prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "salesman"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBranchPricesBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, parsed.branchId);
  if (branchRefused) return forbidden(branchRefused);

  try {
    const outcome: { count: number } | { error: string; status: number } =
      await withTenant(session.tenantId, async (client) => {
      const branch = await client.query(
        `SELECT id FROM branches WHERE id = $1 AND is_active = true`,
        [parsed.branchId],
      );
      if (branch.rowCount === 0) return { error: "Branch not found", status: 400 };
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
      // Identity-preserving replace (owner Dec 27, 2026):
      // the old DELETE-all + INSERT gave every override a
      // NEW id on every save, so the offline pull (keyed by
      // id) could never match the replacement to the row it
      // already held — stale price rows piled up on the
      // offline computer beside the new ones and a live price
      // change did not reliably take effect there. Now an
      // override that stays keeps its id (price + updated_at
      // updated in place), a new one inserts, and only the
      // overrides actually removed are deleted.
      const existing = await client.query(
        `SELECT id, product_id, unit_id FROM retail_branch_prices
          WHERE branch_id = $1`,
        [parsed.branchId],
      );
      const keyOf = (productId: unknown, unitId: unknown) =>
        `${String(productId)}|${unitId == null ? "" : String(unitId)}`;
      const existingByKey = new Map(
        existing.rows.map((r) => [keyOf(r.product_id, r.unit_id), String(r.id)]),
      );
      const kept = new Set<string>();
      for (const o of parsed.overrides) {
        const id = existingByKey.get(keyOf(o.product_id, o.unit_id));
        if (id) {
          kept.add(id);
          await client.query(
            `UPDATE retail_branch_prices
                SET retail_price_paisa = $2, wholesale_price_paisa = $3,
                    updated_at = now()
              WHERE id = $1`,
            [id, o.retail_price_paisa, o.wholesale_price_paisa],
          );
        } else {
          await client.query(
            `INSERT INTO retail_branch_prices
               (tenant_id, branch_id, product_id, unit_id, retail_price_paisa, wholesale_price_paisa)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [session.tenantId, parsed.branchId, o.product_id, o.unit_id, o.retail_price_paisa, o.wholesale_price_paisa],
          );
        }
      }
      for (const r of existing.rows) {
        if (!kept.has(String(r.id))) {
          await client.query(
            `DELETE FROM retail_branch_prices WHERE id = $1`,
            [r.id],
          );
        }
      }
      return { count: parsed.overrides.length };
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ count: outcome.count });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
