import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { getMergePreview, MergeError } from "@/lib/ingredient-merge-server";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/inventory/ingredients/[id]/merge-preview?into=<keeperId>
// — exactly what a merge of [id] into the keeper would move
// (Train 42, gap G9). Owner-only, like the merge itself: the
// design makes Merge an owner action, so even its preview never
// opens for anyone else.
export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid ingredient id");
  const into = new URL(req.url).searchParams.get("into");
  if (!into || !isUuid(into)) return badRequest("into must be an ingredient id");
  try {
    const preview = await withTenant(session.tenantId, (client) =>
      getMergePreview(client, id, into),
    );
    return NextResponse.json({ preview });
  } catch (err) {
    if (err instanceof MergeError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
