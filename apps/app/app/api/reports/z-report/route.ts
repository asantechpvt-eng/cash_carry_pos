import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, isUuid, notFound, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { zReport } from "@/lib/reports";

// GET /api/reports/z-report?sessionId=
// The session's Z-report: for a closed session the cash figures are the
// ones stored at close (expected / blind / variance) — the Z can never
// tell a different story from the drawer that was counted.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const sessionId = new URL(req.url).searchParams.get("sessionId");
  if (!isUuid(sessionId)) return badRequest("sessionId is required");
  const report = await withTenant(session.tenantId, (client) =>
    zReport(client, sessionId),
  );
  if (!report) return notFound("Session not found");
  return NextResponse.json({ z: report });
}
