import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  blockCloseWithHeldBillsEnabled,
  createHeldReceipt,
  listHeldReceipts,
  parseHeldBill,
} from "@/lib/retail-held-receipts";
import { pgErrorResponse } from "@/lib/pg-errors";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";

// /api/retail/counter/holds (Candela final, 179) — the SHARED half
// of receipt holding. A hold made on counter A is retrievable on
// counter B (same tenant): POST stores the full HeldBill payload,
// GET lists the tenant's holds newest first. The cap is
// enforced server-side (advisory-locked count-then-insert) —
// the client's strip count is never trusted, so two counters
// holding at once cannot both slip past the cap.
//
// Gating mirrors the counter route exactly (requireSession +
// retail_counter + the counter module + owner/supervisor/cashier):
// holding is a counter action, not catalog admin.
const HOLD_ROLES = ["owner", "supervisor", "cashier"] as const;

async function gates(session: SessionClaims) {
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "counter");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "hold_bills");
  if (permDenied) return permDenied;
  return null;
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session);
  if (denied) return denied;
  const { holds, blockClose } = await withTenant(
    session.tenantId,
    async (client) => ({
      holds: await listHeldReceipts(client, session.tenantId),
      // (252) The close screens read the owner's held-bill
      // close-block setting here — counters cannot read the
      // cash settings route, and the UI must never block a
      // close the owner has allowed (or allow one he blocked).
      blockClose: await blockCloseWithHeldBillsEnabled(
        client,
        session.tenantId,
      ),
    }),
  );
  return NextResponse.json({
    holds,
    block_close_with_held_bills: blockClose,
  });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gates(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseHeldBill(body.bill);
  if ("error" in parsed) return badRequest(parsed.error);
  // Optional branch + device key: the branch scopes the hold's
  // display, the device key says which counter held it. Both are
  // display-only — the hold belongs to the tenant either way.
  const branchId =
    typeof body.branchId === "string" && isUuid(body.branchId)
      ? body.branchId
      : null;
  const deviceKey =
    typeof body.deviceKey === "string" && body.deviceKey.trim().length > 0
      ? body.deviceKey.trim().slice(0, 128)
      : null;
  try {
    type Created =
      | {
          hold: {
            id: string;
            bill: Record<string, unknown>;
            heldBy: string | null;
            deviceKey: string | null;
            createdAt: string;
          };
          existing?: boolean;
        }
      | { error: string; status: number };
    const outcome: Created = await withTenant(
      session.tenantId,
      async (client) => {
        const identity = await ensureTillCounterNo(client, session.tenantId, session.userId);
        if (identity !== null) parsed.bill.counterNo = identity;
        return createHeldReceipt(client, {
          tenantId: session.tenantId,
          branchId,
          heldBy: session.userId,
          deviceKey,
          bill: parsed.bill,
        });
      },
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    // (181) A retry of a hold whose first POST response was lost
    // returns the existing row with 200 — the client treats it as
    // held, exactly like a 201, and never double-creates.
    return NextResponse.json(
      { hold: outcome.hold },
      { status: outcome.existing ? 200 : 201 },
    );
  } catch (err) {
    // pgErrorResponse returns null for unmapped errors — returning
    // it directly would widen this handler's return type to include
    // null, which Next 16's route validator rejects. Map-or-rethrow,
    // like the salespersons route.
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
