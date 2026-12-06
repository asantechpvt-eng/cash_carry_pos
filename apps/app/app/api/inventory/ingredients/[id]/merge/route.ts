import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { MergeError, performMerge } from "@/lib/ingredient-merge-server";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/ingredients/[id]/merge { intoId } — fold
// ingredient [id] (the duplicate) into the keeper intoId
// (Train 42, gap G9): configuration references repoint, on-hand
// stock moves via two reasoned adjustment movements per branch,
// the duplicate is deactivated with a pointer note, and the whole
// thing lands as one audit row — all in one transaction, so a
// failed merge changes nothing. Owner-only (design).
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid ingredient id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.intoId)) return badRequest("intoId must be an ingredient id");
  try {
    const summary = await withTenant(session.tenantId, (client) =>
      performMerge(client, session, id, body.intoId as string),
    );
    return NextResponse.json({ merged: summary });
  } catch (err) {
    if (err instanceof MergeError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
