import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { dispatchTransfer } from "@/lib/retail-transfer-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/transfers/[id]/dispatch — draft -> in_transit.
// In ONE transaction: every line is deducted from the source
// location (the chosen batch alone when one was picked, otherwise
// FEFO across the source location's batches) and each slice is
// recorded in stock_transfer_batches. Insufficient stock at the
// source is a 409 and nothing is written — planning finishes before
// any deduction is applied (see lib/retail-transfer-store.ts).
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "transfers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid transfer id");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      dispatchTransfer(client, session, id),
    );
    if ("error" in outcome) {
      return outcome.missing
        ? notFound(outcome.error)
        : error(outcome.status, outcome.error);
    }
    return NextResponse.json({ transfer: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
