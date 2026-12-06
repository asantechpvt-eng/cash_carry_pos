import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { verifySupervisorPin } from "@/lib/pin";
import { pgErrorResponse } from "@/lib/pg-errors";
import { DATA_RESET_ROLES, parseDataResetBody } from "@/lib/retail-data-reset";
import { fetchLastReset, runDataReset } from "@/lib/retail-data-reset-store";

// /api/retail/data-reset (183, owner order Nov 29) — Settings →
// Data Reset. Owner + Manager (supervisor) + PIN-gated. GET returns
// the last reset's info (for the Restore button); POST runs a
// reset: snapshot first, then delete, one transaction
// (lib/retail-data-reset-store).

async function gate() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return { denied: moduleDenied };
  const denied = await requireRole(session, [...DATA_RESET_ROLES]);
  if (denied) return { denied };
  return { session };
}

export async function GET() {
  const { session, denied } = await gate();
  if (denied) return denied;
  const lastReset = await withTenant(session!.tenantId, (client) =>
    fetchLastReset(client),
  );
  return NextResponse.json({ lastReset });
}

export async function POST(req: Request) {
  const { session, denied } = await gate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDataResetBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const outcome = await withTenant(session!.tenantId, async (client) => {
      const approver = await verifySupervisorPin(client, parsed.pin);
      if (!approver) {
        return { status: 401, payload: { error: "Incorrect PIN" } } as const;
      }
      const result = await runDataReset(client, session!, parsed);
      return {
        status: 200,
        payload: {
          snapshotId: result.snapshotId,
          counts: result.counts,
          categoryCounts: result.categoryCounts,
          stockShortfall: result.stockShortfall,
        },
      } as const;
    });
    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
