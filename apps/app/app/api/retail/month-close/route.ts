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
import {
  closeRetailMonth,
  listClosedMonths,
} from "@/lib/retail-month-close-store";

// /api/retail/month-close (183, owner order Nov 29) — Settings →
// Month Closing. Owner-only; closing needs the PIN. GET lists
// closed months with their frozen summaries; POST closes a month.
const ROLES = ["owner"] as const;

async function gate() {
  const session = await requireSession();
  if (!session) return { denied: unauthorized() };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied };
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return { denied: moduleDenied };
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return { denied };
  return { session };
}

export async function GET() {
  const { session, denied } = await gate();
  if (denied) return denied;
  const months = await withTenant(session!.tenantId, (client) =>
    listClosedMonths(client),
  );
  return NextResponse.json({ months });
}

export async function POST(req: Request) {
  const { session, denied } = await gate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseMonthCloseBody(body);
  if ("error" in parsed) return badRequest(parsed.error);

  try {
    const outcome = await withTenant(session!.tenantId, async (client) => {
      const approver = await verifySupervisorPassword(client, parsed.password);
      if (!approver) {
        return { status: 401, payload: { error: "Incorrect password" } } as const;
      }
      const result = await closeRetailMonth(client, session!, parsed.month);
      if ("error" in result) {
        return { status: result.status, payload: { error: result.error } } as const;
      }
      return { status: 201, payload: { closed: result.closed } } as const;
    });
    return NextResponse.json(outcome.payload, { status: outcome.status });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
