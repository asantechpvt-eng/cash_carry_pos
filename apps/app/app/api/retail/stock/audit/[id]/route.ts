import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchAuditDetail } from "@/lib/retail-audit-store";

// GET /api/retail/stock/audit/[id]?page=&page_size=&q=&category=
// — one audit session with its lines, paged server-side (100 per
// page) so a 46,822-product catalog never ships to the browser.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const { id } = await params;
  const url = new URL(req.url);
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    200,
    Math.max(1, Number(url.searchParams.get("page_size") ?? "100") || 100),
  );
  const q = url.searchParams.get("q");
  const category = url.searchParams.get("category");
  const audit = await withTenant(session.tenantId, (client) =>
    fetchAuditDetail(client, id, {
      page,
      pageSize,
      q: q ?? undefined,
      category: category ?? undefined,
    }),
  );
  if (!audit) return notFound("Audit not found");
  return NextResponse.json({ audit });
}
