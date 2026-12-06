import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound, readJson } from "@/lib/api";
import { fetchCountDetail, parseQty, saveCountLines } from "@/lib/inventory";
import {
  mySectionCountGate,
  stripCountMoney,
} from "@/lib/my-section-count-server";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/inventory/my-section/counts/[id] — one of the caller's
// OWN section's counts, with its lines. A count scoped to any other
// section (or all sections) is a 404 here — it does not exist as
// far as this member is concerned (Train 43 / G12).
// PUT — save counted quantities through the shared save path;
// a line outside the section refuses the whole save.
export async function GET(_req: Request, { params }: Ctx) {
  const res = await mySectionCountGate();
  if (res.denied) return res.denied;
  const gate = res.gate;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const detail = await withTenant(gate.session.tenantId, async (client) => {
    const head = await client.query(
      "SELECT section_id FROM stock_counts WHERE id = $1",
      [id],
    );
    if (!head.rows[0] || head.rows[0].section_id !== gate.sectionId) return null;
    return fetchCountDetail(client, id);
  });
  if (!detail) return notFound("Stock count not found");
  return NextResponse.json(stripCountMoney(detail, gate.seeValues));
}

export async function PUT(req: Request, { params }: Ctx) {
  const res = await mySectionCountGate();
  if (res.denied) return res.denied;
  const gate = res.gate;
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
      return badRequest(`Line ${i + 1}: countedQty must be 0 or more (up to 3 decimals)`);
    }
    parsed.push({ ingredientId: raw.ingredientId, countedQty: qty });
  }
  const detail = await withTenant(gate.session.tenantId, async (client) => {
    const head = await client.query(
      "SELECT section_id FROM stock_counts WHERE id = $1",
      [id],
    );
    if (!head.rows[0] || head.rows[0].section_id !== gate.sectionId) return null;
    return saveCountLines(client, gate.session, id, parsed);
  });
  if (detail === null) return notFound("Stock count not found");
  if (detail === "closed") return badRequest("This stock count is closed and frozen");
  if (detail === "out_of_scope") {
    return badRequest("That ingredient is not part of your section — the save was refused");
  }
  return NextResponse.json(stripCountMoney(detail, gate.seeValues));
}
