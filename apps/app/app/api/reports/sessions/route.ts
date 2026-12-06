import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { listReportSessions, parseReportFilters } from "@/lib/reports";

// GET /api/reports/sessions?from=&to=&branchId=&cashierId=
// Till sessions (newest first) — the Z-report picker.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const sessions = await withTenant(session.tenantId, (client) =>
    listReportSessions(client, parsed.filters),
  );
  return NextResponse.json({ sessions });
}
