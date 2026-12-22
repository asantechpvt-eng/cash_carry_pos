import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchMyPermissions,
  requireAnyPermission,
} from "@/lib/retail-permissions";
import { fetchNextRetailInvoiceNo } from "@/lib/retail-sale-store";
import {
  crossBranchSaleRefused,
  effectiveActorBranchId,
  fetchMainBranchId,
} from "@/lib/branch-stock";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

// GET /api/retail/counter/next-invoice?branchId=<uuid> — the
// lean refresh behind the till's "Invoice # N" beside the
// Customer button (owner Dec 22, 2026). The counter payload
// carries the number on load; after a sale / hold / retrieve /
// return / session change the till re-reads ONLY this, never
// the whole catalog, and never guesses last-bill + 1.
//
// Scope resolution mirrors the counter load and the sale
// transaction exactly: the counter is the signed-in user's own
// till identity (owner 99, Counter 1 user 1 — ensureTillCounterNo,
// the same stamp createRetailSale puts on the bill), and the
// branch is the page's pick when it is a real branch this user
// may sell from, else the actor's own branch, else Branch 1.
// A branch-bound cashier asking for another branch is refused
// plainly, never silently pooled. The answer is scope-tagged
// (branch + counter) so the till can drop a stale response
// instead of painting another counter's number. A no-till
// account cannot sell and gets nextInvoiceNo: null.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  // The same any-of ticks the counter load gates on.
  const permDenied = await requireAnyPermission(session, [
    "sell",
    "stock_view",
    "purchase",
    "products_manage",
  ]);
  if (permDenied) return permDenied;

  const branchIdParam = new URL(req.url).searchParams.get("branchId");
  const role = await sessionRole(session);
  const myPermissions = await fetchMyPermissions(session);

  const data = await withTenant(session.tenantId, async (client) => {
    const tillCounterNo = await ensureTillCounterNo(
      client,
      session.tenantId,
      session.userId,
    );
    const user = await client.query<{ branch_id: string | null }>(
      "SELECT branch_id FROM users WHERE id = $1",
      [session.userId],
    );
    const userBranchId = user.rows[0]?.branch_id ?? null;
    const mainBranchId = await fetchMainBranchId(client, session.tenantId);
    const businessTypeRow = await client.query<{
      business_type: string | null;
    }>("SELECT business_type FROM tenants WHERE id = $1", [session.tenantId]);
    const businessType = businessTypeRow.rows[0]?.business_type ?? null;
    const actorBranchId = effectiveActorBranchId(
      role,
      userBranchId,
      mainBranchId,
    );
    let branchId = actorBranchId;
    if (branchIdParam && isUuid(branchIdParam)) {
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [branchIdParam],
      );
      if (branch.rowCount === 0) {
        // Stale branch id falls back to the actor / Branch 1,
        // exactly like the counter load — never a dead till.
        branchId = actorBranchId ?? mainBranchId;
      } else {
        const refused = crossBranchSaleRefused({
          businessType,
          requestedBranchId: branchIdParam,
          cashierBranchId: userBranchId,
          role,
          mainBranchId,
          permissions: myPermissions,
        });
        if (refused) return { error: refused, status: 403 };
        branchId = branchIdParam;
      }
    }
    if (!branchId) {
      const first = await client.query(
        "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
      );
      branchId = (first.rows[0]?.id as string) ?? null;
    }
    return {
      nextInvoiceNo:
        branchId && tillCounterNo !== null
          ? await fetchNextRetailInvoiceNo(
              client,
              session.tenantId,
              branchId,
              tillCounterNo,
            )
          : null,
      nextInvoiceBranchId: branchId,
      nextInvoiceCounterNo: tillCounterNo,
    };
  });
  if ("error" in data && "status" in data) {
    return NextResponse.json({ error: data.error }, { status: data.status });
  }
  return NextResponse.json(data);
}
