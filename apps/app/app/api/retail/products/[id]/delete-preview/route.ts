import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchProductDeletePreview } from "@/lib/retail-product-delete-store";

// GET /api/retail/products/[id]/delete-preview — what a permanent
// delete would remove (stock qty/value per branch, history lines
// kept), shown in the two-step confirm. Owner/supervisor only,
// same gate as the delete itself.
const WRITE_ROLES = ["owner", "supervisor"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "delete_product");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const preview = await withTenant(session.tenantId, (client) =>
    fetchProductDeletePreview(client, id),
  );
  if (!preview) return notFound("Product not found");
  return NextResponse.json({ preview });
}
