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
import { postGrn } from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import { MoneyJournalError } from "@/lib/retail-money-movement-store";

// POST /api/retail/grns/[id]/post — post a received GRN (180,
// Candela final Goods Receipts Posting). In ONE transaction
// (withTenant): the GRN flips received -> posted (posted_by /
// posted_at set) and every line merges into stock_batches — same
// product + batch_no + expiry + MFG sums quantities (see planBatchMerges
// in lib/retail-stock.ts), otherwise a new batch row is inserted.
// The supplier payable moves here, not at receive: the ledger
// reads 'posted' GRNs. Posting an already-posted GRN (or a draft)
// is a 400 and changes nothing, so stock can never be doubled by
// a retry. (157) Body may carry { locationId }: REQUIRED for
// bakery / department_store tenants — the location of the receiving
// branch, into which the batches land. Retail requires it too
// since Dec 8, 2026 (Branch Switcher — retail is branch-scoped).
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
  if (rawLocation !== undefined && rawLocation !== null && rawLocation !== "" && !locationId) {
    return badRequest("locationId must be a valid id");
  }
  if (locationId && !isUuid(locationId)) return badRequest("locationId must be a valid id");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      postGrn(client, session, id, { locationId }),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ grn: outcome.grn });
  } catch (err) {
    if (err instanceof MoneyJournalError) return badRequest(err.message);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
