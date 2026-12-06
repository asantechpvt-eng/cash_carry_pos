import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchDepartmentBalances,
  fetchDepartmentStockHistory,
} from "@/lib/bakery-section-stock-store";
import { fetchOwnDepartmentId } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// A section's stock (169) — the ledger balance per raw material
// plus the movement history. Reads: owner / supervisor / karigar.
// A karigar reads ONLY their own department — never another's.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "section_stock");
}

async function karigarScope(
  session: SessionClaims,
  departmentId: string,
): Promise<{ error: string; status: number } | null> {
  if (session.role !== "karigar") return null;
  const own = await withTenant(session.tenantId, (client) =>
    fetchOwnDepartmentId(client, session.tenantId, session.userId),
  );
  if (own !== departmentId)
    return { error: "You can only see your own department's stock", status: 403 };
  return null;
}

// GET /api/bakery/sections/[id]/stock?productId=&limit=
//   { balances: [...], history: [...] }
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const scope = await karigarScope(session, id);
  if (scope) return error(scope.status, scope.error);
  const url = new URL(req.url);
  const productId = url.searchParams.get("productId") ?? undefined;
  const limit = Number(url.searchParams.get("limit") ?? "50") || 50;
  try {
    const result = await withTenant(session.tenantId, async (client) => ({
      balances: await fetchDepartmentBalances(client, session.tenantId, id),
      history: await fetchDepartmentStockHistory(client, session.tenantId, id, {
        productId,
        limit,
      }),
    }));
    return NextResponse.json(result);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
