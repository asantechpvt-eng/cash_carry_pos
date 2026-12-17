import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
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
import { GrnFlowError, receiveAndPostGrn } from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/grns/[id]/receive — receive a GRN in ONE flow
// (audit Dec 15): in ONE transaction (withTenant) the draft flips
// draft -> received -> posted, stock lands in the receiving
// location and the supplier payable moves — there is no separate
// Post step to forget. Body may carry { locationId } to choose the
// receiving location; omitted, it defaults to the GRN branch's
// main store. A legacy received-but-unposted GRN is posted by the
// same call. A posted GRN is a 400 and changes nothing; any post
// failure rolls the whole flow back, so the GRN stays a draft.
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid GRN id");
  const body = await readJson(req).catch(() => null);
  const rawLocation = body?.locationId ?? body?.location_id;
  const locationId =
    typeof rawLocation === "string" && rawLocation.trim() !== ""
      ? rawLocation.trim()
      : null;
  if (locationId && !isUuid(locationId)) {
    return badRequest("locationId must be a valid id");
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      receiveAndPostGrn(client, session, id, { locationId }),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ grn: outcome.grn });
  } catch (err) {
    if (err instanceof GrnFlowError) {
      return err.missing ? notFound(err.message) : badRequest(err.message);
    }
    if (err instanceof MoneyJournalError) return badRequest(err.message);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
