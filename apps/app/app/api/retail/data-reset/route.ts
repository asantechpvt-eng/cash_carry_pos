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
import {
  DATA_RESET_ROLES,
  parseDataResetBody,
  parseResetScope,
} from "@/lib/retail-data-reset";
import {
  DATA_RESET_RUNNING_MESSAGE,
  fetchLastReset,
  fetchResetCounts,
  findRecentDuplicateReset,
  runDataReset,
  tryDataResetLock,
} from "@/lib/retail-data-reset-store";
import { demoGuard } from "@/lib/demo-guard";

// /api/retail/data-reset (183, owner order Nov 29; tick options
// Dec 14) — Settings → Data Reset. Owner only + owner PIN. GET
// returns the last reset's info and, with ?preview=1, per-category
// counts for the tick list; POST runs a reset: snapshot first,
// then delete, one transaction (lib/retail-data-reset-store).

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

export async function GET(req: Request) {
  const { session, denied } = await gate();
  if (denied) return denied;
  const url = new URL(req.url);
  const lastReset = await withTenant(session!.tenantId, (client) =>
    fetchLastReset(client),
  );
  if (url.searchParams.get("preview") !== "1") {
    return NextResponse.json({ lastReset });
  }
  const scope =
    url.searchParams.get("scope") === "range"
      ? parseResetScope({
          type: "range",
          from: url.searchParams.get("from") ?? "",
          to: url.searchParams.get("to") ?? "",
        })
      : ({ type: "all" } as const);
  if ("error" in scope) return badRequest(scope.error);
  const branchParam = url.searchParams.get("branchId");
  const branchId =
    branchParam &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(branchParam)
      ? branchParam
      : null;
  const counts = await withTenant(session!.tenantId, (client) =>
    fetchResetCounts(client, scope, branchId),
  );
  return NextResponse.json({ lastReset, counts });
}

export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const { session, denied } = await gate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDataResetBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const outcome = await withTenant(session!.tenantId, async (client) => {
      // One reset at a time per tenant: a second caller (the page
      // retried, a second tab) is refused at once instead of
      // queueing behind a minutes-long reset and running it again.
      const locked = await tryDataResetLock(client, session!.tenantId);
      if (!locked) {
        return {
          status: 409,
          payload: { error: DATA_RESET_RUNNING_MESSAGE },
        } as const;
      }
      const approver = await verifySupervisorPin(client, parsed.pin);
      if (!approver || approver.roleName.toLowerCase() !== "owner") {
        return { status: 401, payload: { error: "Incorrect owner PIN" } } as const;
      }
      // Retry guard: an identical reset that already finished in
      // the last few minutes (its page timed out, the server did
      // not) returns its own result — it never runs twice.
      const duplicate = await findRecentDuplicateReset(client, parsed);
      if (duplicate) {
        return {
          status: 200,
          payload: {
            snapshotId: duplicate.snapshotId,
            counts: duplicate.counts,
            categoryCounts: duplicate.categoryCounts,
            stockShortfall: duplicate.stockShortfall,
            alreadyDone: true,
          },
        } as const;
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
    console.error("data-reset failed", err);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    // The reset runs in one transaction, so a failure clears
    // nothing — say so in plain English instead of a raw 500
    // (owner Dec 21, 2026: "Request failed (500)").
    return NextResponse.json(
      {
        error:
          "Data reset could not finish. No data was cleared. Please try again.",
      },
      { status: 500 },
    );
  }
}
