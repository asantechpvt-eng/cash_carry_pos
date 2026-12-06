import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { fetchCountDetail, parseQty, saveCountLines } from "@/lib/inventory";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/inventory/counts/[id] — the count with its lines. While the
// count is open, expected_qty is the LIVE ledger figure; once closed,
// the lines carry the close-time snapshot + variance (+ value), i.e.
// this response IS the variance report for the count.
export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const detail = await withTenant(session.tenantId, (client) =>
    fetchCountDetail(client, id),
  );
  if (!detail) return notFound("Stock count not found");
  return NextResponse.json(detail);
}

// PUT /api/inventory/counts/[id] — save counted quantities:
//   { lines: [{ ingredientId, countedQty: number | null }] }
// null clears a line back to "not counted". Closed counts are frozen.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 500) {
    return badRequest("lines must be a non-empty array");
  }
  const parsed: { ingredientId: string; countedQty: number | null }[] = [];
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredientId is required`);
    }
    if (raw.countedQty === null || raw.countedQty === undefined) {
      parsed.push({ ingredientId: raw.ingredientId, countedQty: null });
      continue;
    }
    const qty = parseQty(raw.countedQty, { allowZero: true });
    if (qty === null) {
      return badRequest(`Line ${i + 1}: the counted quantity must be 0 or more`);
    }
    parsed.push({ ingredientId: raw.ingredientId, countedQty: qty });
  }
  // The write itself is the shared saveCountLines (lib/inventory.ts):
  // for a section-scoped count a line outside the scope refuses the
  // WHOLE save (Train 43 / G12) — unscoped behaviour is unchanged.
  const detail = await withTenant(session.tenantId, (client) =>
    saveCountLines(client, session, id, parsed),
  );
  if (detail === null) return notFound("Stock count not found");
  if (detail === "closed") return badRequest("This stock count is closed and frozen");
  if (detail === "out_of_scope") {
    return badRequest("That ingredient is not part of this count's section — the save was refused");
  }
  return NextResponse.json(detail);
}
