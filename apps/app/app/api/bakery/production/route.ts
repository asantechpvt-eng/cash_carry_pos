import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseProductionBody } from "@/lib/bakery-production";
import { createProductionOrder, fetchProductionOrders } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery production orders (149, Phase B/D4) — same gates as the
// recipes routes: requireBakeryTenant first, then bakery_karkhana.
// A karigar creates/works only their own orders (the store enforces
// it); owner/supervisor work any order.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

// GET /api/bakery/production?status=draft|in_progress|completed|cancelled
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const status = new URL(req.url).searchParams.get("status") ?? undefined;
  // 169 — filter by department (section): a UUID, or "none" for
  // orders with no department.
  const deptParam = new URL(req.url).searchParams.get("departmentId");
  const departmentId =
    deptParam === "none" ? null : deptParam === null ? undefined : deptParam;
  const orders = await withTenant(session.tenantId, (client) =>
    fetchProductionOrders(client, { status, departmentId }),
  );
  return NextResponse.json({ orders });
}

// POST /api/bakery/production — create a DRAFT order:
//   { recipeId, plannedQty, plannedDate?, producedBy? }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseProductionBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createProductionOrder(client, session, parsed.order),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ order: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
