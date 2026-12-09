import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, hasPermission } from "@/lib/retail-permissions";
import { fetchActorBranchLock } from "@/lib/branch-stock";
import {
  fetchRetailSale,
  fetchRetailSaleProfitPaisa,
} from "@/lib/retail-sale-store";

// GET /api/retail/sales/[id] — one sale with its items, enriched
// with the names a receipt reprint needs (tenant, branch, customer,
// cashier). The Recent Bills list payload carries the items but not
// the names; this is the read the counter's Print action uses.
//
// Same gate sequence as every retail sale route: requireFeature
// ("retail_counter") runs the business-type gate FIRST (035), so a
// restaurant tenant gets a 403 here whatever its tenant_features
// rows say, and the row itself is read under the tenant's RLS — a
// sale id from another tenant simply does not exist here (404).
//
// (Bill Search, Nov 2026) The response also carries profit_paisa —
// the bill's profit estimate (the summary formula) — ONLY for
// owner/supervisor sessions; a cashier's read carries null, so no
// cost or profit figure ever reaches a cashier-role browser (the
// counter margin gate, C5).
const ROLES = ["owner", "supervisor", "cashier"] as const;

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "sales");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["sell", "reports_view"]);
  if (permDenied) return permDenied;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Sale not found");

  // (Bill Search, Nov 2026) Profit in Bill — owner / supervisor
  // only, the SAME rule as the counter margin gate (C5). A
  // cashier's detail read carries profit_paisa: null.
  const role = await sessionRole(session);
  const canViewProfit =
    (role === "owner" || role === "supervisor") &&
    (await hasPermission(session, "profit_view"));

  const sale = await withTenant(session.tenantId, async (client) => {
    const found = await fetchRetailSale(client, id);
    if (!found) return null;
    // Branch lock: staff only ever read their own branch's bills.
    if (role !== "owner") {
      const lock = await fetchActorBranchLock(
        client, session.tenantId, session.userId, role);
      if (found.branch_id !== lock.boundBranchId) return null;
    }
    const [tenant, branch, customer, cashier] = await Promise.all([
      client.query<{ name: string }>(
        "SELECT name FROM tenants WHERE id = $1",
        [session.tenantId],
      ),
      client.query<{ name: string; address: string | null; phone: string | null }>(
        // (Dec 2, slip design) address + phone for the printed slip.
        "SELECT name, address, phone FROM branches WHERE id = $1",
        [found.branch_id],
      ),
      found.customer_id
        ? client.query<{ name: string; phone: string | null }>(
            // (WhatsApp bill, owner Dec 8) phone for the one-click
            // wa.me bill share — name-only before.
            "SELECT name, phone FROM customers WHERE id = $1",
            [found.customer_id],
          )
        : Promise.resolve({ rows: [] as { name: string; phone: string | null }[] }),
      client.query<{ full_name: string }>(
        "SELECT full_name FROM users WHERE id = $1",
        [found.cashier_user_id],
      ),
    ]);
    const profit_paisa = canViewProfit
      ? await fetchRetailSaleProfitPaisa(client, {
          id: found.id as string,
          status: found.status as string,
          total_paisa: Number(found.total_paisa),
        })
      : null;
    return {
      ...found,
      tenant_name: tenant.rows[0]?.name ?? null,
      branch_name: branch.rows[0]?.name ?? null,
      branch_address: branch.rows[0]?.address ?? null,
      branch_phone: branch.rows[0]?.phone ?? null,
      customer_name:
        customer.rows[0]?.name ??
        ((found.walk_in_name as string | null) ?? null),
      customer_phone: customer.rows[0]?.phone ?? null,
      cashier_name: cashier.rows[0]?.full_name ?? null,
      profit_paisa,
    };
  });
  if (!sale) return notFound("Sale not found");
  return NextResponse.json({ sale });
}
