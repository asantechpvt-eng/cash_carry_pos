import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { verifySupervisorPassword } from "@/lib/approver";
import { pgErrorResponse } from "@/lib/pg-errors";
import { DATA_RESET_ROLES } from "@/lib/retail-data-reset";
import {
  DATA_RESET_RUNNING_MESSAGE,
  restoreLastReset,
  tryDataResetLock,
} from "@/lib/retail-data-reset-store";

// POST /api/retail/data-reset/restore (183) — restore the LAST
// data reset from its snapshot. Owner only + owner PIN, like the
// reset itself.

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...DATA_RESET_ROLES]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const password = body.password;
  if (typeof password !== "string" || password.length === 0) {
    return badRequest("Enter your password to restore the data");
  }

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      // Same one-at-a-time lock as the reset itself, so a restore
      // can never overlap a reset (or a second restore).
      const locked = await tryDataResetLock(client, session.tenantId);
      if (!locked) {
        return {
          status: 409,
          payload: { error: DATA_RESET_RUNNING_MESSAGE },
        } as const;
      }
      const approver = await verifySupervisorPassword(client, password);
      if (!approver || approver.roleName.toLowerCase() !== "owner") {
        return { status: 401, payload: { error: "Incorrect owner password" } } as const;
      }
      const result = await restoreLastReset(client, session);
      if ("error" in result) {
        return { status: result.status, payload: { error: result.error } } as const;
      }
      return {
        status: 200,
        payload: {
          snapshotId: result.snapshotId,
          restoredCounts: result.restoredCounts,
        },
      } as const;
    });
    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    console.error("data-reset restore failed", err);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    return NextResponse.json(
      {
        error:
          "Data restore could not finish. Nothing was changed. Please try again.",
      },
      { status: 500 },
    );
  }
}
