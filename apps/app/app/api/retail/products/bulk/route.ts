import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { isBulkAction, parseBulkIds } from "@/lib/retail-product-bulk";
import {
  bulkSetActive,
  bulkSetCategory,
  deleteProductsPermanently,
  fetchBulkDeletePreview,
} from "@/lib/retail-product-bulk-store";

// POST /api/retail/products/bulk — bulk actions for the Stock
// screen tick boxes (owner order Dec 9, 2026 ~08:33 PKT: tick
// products, select-all sort/filter-wise, delete or any action in
// bulk). Actions: preview-delete (confirm figures), delete
// (permanent, same engine + history detach as the single
// delete), set-category, deactivate, activate. Owner/supervisor
// only — a cashier is a 403 on every action, preview included.
// One request carries at most BULK_MAX_IDS ids; the screen
// chunks larger selections with progress. Audit: one
// retail.product.delete row per deleted product (same shape as
// the single delete) plus one bulk summary row per action.
const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isBulkAction(body.action)) {
    return badRequest(
      "action must be one of: preview-delete, delete, set-category, deactivate, activate",
    );
  }
  const action = body.action;
  const permDenied = await requirePermission(
    session,
    action === "delete" || action === "preview-delete"
      ? "delete_product"
      : "products_manage",
  );
  if (permDenied) return permDenied;
  const parsed = parseBulkIds(body.ids);
  if ("error" in parsed) return badRequest(parsed.error);
  const ids = parsed.ids;

  if (action === "preview-delete") {
    const preview = await withTenant(session.tenantId, (client) =>
      fetchBulkDeletePreview(client, ids),
    );
    return NextResponse.json({ preview });
  }

  if (action === "delete") {
    const result = await withTenant(session.tenantId, async (client) => {
      const outcome = await deleteProductsPermanently(client, ids);
      for (const deleted of outcome.deleted) {
        const preview = outcome.previews.get(deleted.id);
        await audit(client, session, "retail.product.delete", "product", deleted.id, {
          name: deleted.name,
          sku: deleted.sku,
          barcode: preview?.barcode ?? null,
          stock_qty_removed: preview?.stock_qty ?? 0,
          stock_value_paisa_removed: preview?.stock_value_paisa ?? 0,
          batch_count: preview?.batch_count ?? 0,
          branches: preview?.branches ?? [],
          sale_lines_kept: preview?.sale_lines ?? 0,
          grn_lines_kept: preview?.grn_lines ?? 0,
          bulk: true,
        });
      }
      await audit(client, session, "retail.product.bulk-delete", "product", null, {
        requested: ids.length,
        deleted: outcome.deleted.length,
        blocked: outcome.blocked.map((b) => b.name),
        missing: outcome.missing.length,
        schemes_removed: outcome.schemesRemoved,
      });
      return outcome;
    });
    return NextResponse.json({
      ok: true,
      deleted: result.deleted,
      blocked: result.blocked,
      missing: result.missing,
    });
  }

  if (action === "set-category") {
    const raw = body.category;
    if (raw !== null && typeof raw !== "string") {
      return badRequest("category must be a name or null");
    }
    const category =
      typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
    if (category !== null && category.length > 120) {
      return badRequest("category must be at most 120 characters");
    }
    const updated = await withTenant(session.tenantId, async (client) => {
      const done = await bulkSetCategory(client, ids, category);
      await audit(client, session, "retail.product.bulk-category", "product", null, {
        category,
        requested: ids.length,
        updated: done.length,
        product_ids: done,
      });
      return done;
    });
    return NextResponse.json({ ok: true, updated });
  }

  // deactivate / activate — the Inactive option, in bulk.
  const isActive = action === "activate";
  const updated = await withTenant(session.tenantId, async (client) => {
    const done = await bulkSetActive(client, ids, isActive);
    await audit(
      client,
      session,
      isActive ? "retail.product.bulk-activate" : "retail.product.bulk-deactivate",
      "product",
      null,
      { requested: ids.length, updated: done.length, product_ids: done },
    );
    return done;
  });
  return NextResponse.json({ ok: true, updated });
}
