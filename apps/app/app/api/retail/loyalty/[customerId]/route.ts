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
import { customerExists } from "@/lib/retail-credit-store";
import {
  fetchLoyaltyBalance,
  fetchLoyaltyHistory,
  insertLoyaltyTx,
} from "@/lib/retail-loyalty-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Loyalty points for one customer (063, Wave 2 b6).
//   GET  — balance + recent history. Owner/supervisor/cashier,
//          behind retail_counter (035 gate first). The counter uses
//          this when a customer is attached to a bill.
//   POST — a manual points adjustment { points } (signed, non-zero).
//          Owner/supervisor only; recorded as an 'adjust' row.
type Ctx = { params: Promise<{ customerId: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "customers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (denied) return denied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const data = await withTenant(session.tenantId, async (client) => {
    if (!(await customerExists(client, customerId))) return null;
    return {
      balance: await fetchLoyaltyBalance(client, customerId),
      history: await fetchLoyaltyHistory(client, customerId),
      settings: await fetchRetailWave2Settings(client),
    };
  });
  if (!data) return notFound("Customer not found");
  return NextResponse.json({
    customer_id: customerId,
    balance_points: data.balance,
    loyalty_enabled: data.settings.retail_loyalty_enabled,
    paisa_per_point: data.settings.retail_loyalty_paisa_per_point,
    points_per_100rs: data.settings.retail_loyalty_points_per_100rs,
    history: data.history,
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "customers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "discount");
  if (permDenied) return permDenied;
  const { customerId } = await params;
  if (!isUuid(customerId)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const points = body.points;
  if (typeof points !== "number" || !Number.isInteger(points) || points === 0 || Math.abs(points) > 1_000_000) {
    return badRequest("points must be a non-zero whole number (positive adds, negative removes)");
  }
  try {
    type Outcome = { balance_points: number } | { error: string } | { missing: true };
    const outcome: Outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchRetailWave2Settings(client);
      if (!settings.retail_loyalty_enabled) {
        return { error: "Loyalty points are not enabled for this shop" };
      }
      if (!(await customerExists(client, customerId))) return { missing: true };
      const balance = await fetchLoyaltyBalance(client, customerId);
      if (balance + points < 0) {
        return { error: "This adjustment would take the customer's points balance below zero" };
      }
      await insertLoyaltyTx(client, {
        tenantId: session.tenantId,
        customerId,
        saleId: null,
        type: "adjust",
        points,
        paisaValue: 0,
        createdBy: session.userId,
      });
      await audit(client, session, "retail.loyalty.adjust", "customer", customerId, { points });
      return { balance_points: balance + points };
    });
    if ("missing" in outcome) return notFound("Customer not found");
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
