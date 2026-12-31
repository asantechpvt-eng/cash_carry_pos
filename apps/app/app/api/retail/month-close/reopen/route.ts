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
import { parseMonthCloseBody } from "@/lib/retail-month-close";
import { reopenRetailMonth } from "@/lib/retail-month-close-store";

// POST /api/retail/month-close/reopen (183) — reopen a closed
// month. Owner-only + PIN-gated, audit-logged in the store.
const ROLES = ["owner"] as const;

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseMonthCloseBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const approver = await verifySupervisorPassword(client, parsed.password);
      if (!approver) {
        return { status: 401, payload: { error: "Incorrect password" } } as const;
      }
      const result = await reopenRetailMonth(client, session, parsed.month);
      if ("error" in result) {
        return { status: result.status, payload: { error: result.error } } as const;
      }
      return { status: 200, payload: { closed: result.closed } } as const;
    });
    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
