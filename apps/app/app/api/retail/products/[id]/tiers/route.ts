import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseTiersBody, type PriceTier } from "@/lib/retail-tiers";
import { fetchProductTiers, replaceProductTiers } from "@/lib/retail-tiers-store";

// /api/retail/products/[id]/tiers — quantity-break price tiers
// (056, Wave 1 b3). GET lists the product's tiers; PUT replaces them
// wholesale (the product form's tier editor saves through here).
// Gated like every retail catalog route: requireFeature runs the
// 035 business-type gate first.

const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const data = await withTenant(session.tenantId, async (client) => {
    const product = await client.query("SELECT id FROM products WHERE id = $1", [id]);
    if (product.rowCount === 0) return null;
    return { tiers: await fetchProductTiers(client, id) };
  });
  if (!data) return notFound("Product not found");
  return NextResponse.json(data);
}

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "prices");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  type Outcome =
    | { missing: true }
    | { error: string }
    | { tiers: PriceTier[] };
  const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
    const product = await client.query("SELECT id FROM products WHERE id = $1", [id]);
    if (product.rowCount === 0) return { missing: true as const };
    const units = await client.query("SELECT id FROM product_units WHERE product_id = $1", [id]);
    const validUnitIds = new Set<string>(units.rows.map((r) => r.id as string));
    const parsed = parseTiersBody(body, validUnitIds);
    if ("error" in parsed) return { error: parsed.error as string };
    const tiers = await replaceProductTiers(client, session.tenantId, id, parsed.tiers);
    await audit(client, session, "retail.product.tiers.update", "product", id, {
      tier_count: tiers.length,
    });
    return { tiers };
  });
  if ("missing" in outcome) return notFound("Product not found");
  if ("error" in outcome) return badRequest(outcome.error);
  return NextResponse.json({ tiers: outcome.tiers });
}
