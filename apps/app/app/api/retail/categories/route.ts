import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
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
import { parseCategoryRename } from "@/lib/retail-categories";
import {
  fetchCategorySummary,
  renameRetailCategory,
} from "@/lib/retail-category-store";

// /api/retail/categories (Xona full-parity, Nov 2026) — the
// dedicated categories list Xona has. Every route is behind
// requireFeature("retail_catalog"), whose check runs the
// business-type gate FIRST (035): a restaurant tenant gets a 403
// here whatever its tenant_features rows say.
//
// Categories are DERIVED, not stored: there is no categories
// table, so an empty category cannot exist — the list is the
// distinct names on active products, with product counts and
// stock values (see lib/retail-categories.ts). "Add New Category"
// therefore means adding a product in a new name (the Categories
// page links to the catalog with the name prefilled); PATCH
// renames a name across every product carrying it, merging into
// an existing name when the target already exists.
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "categories");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const categories = await withTenant(session.tenantId, (client) =>
    fetchCategorySummary(client),
  );
  return NextResponse.json({ categories });
}

export async function PATCH(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "categories");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCategoryRename(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, async (client) => {
    const result = await renameRetailCategory(client, parsed.rename);
    if (result.updated === 0) return result;
    await audit(
      client,
      session,
      "retail.category.rename",
      "product",
      `category:${parsed.rename.from || "(uncategorised)"}`,
      {
        from: parsed.rename.from,
        to: parsed.rename.to,
        products_updated: result.updated,
      },
    );
    return result;
  });
  if (outcome.updated === 0) {
    return error(404, "That category no longer exists — reload the list and try again.");
  }
  return NextResponse.json({ updated: outcome.updated });
}
