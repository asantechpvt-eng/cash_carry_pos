import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, optString, readJson } from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  createBranchTransfer,
  fetchBranchTransfers,
  inventoryGate,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/inventory/transfers — completed branch transfers with
// their lines, newest first.
export async function GET() {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const transfers = await withTenant(session.tenantId, (client) =>
    fetchBranchTransfers(client),
  );
  return NextResponse.json({ transfers });
}

// POST /api/inventory/transfers — move stock between branches:
//   { fromBranchId, toBranchId, lines: [{ ingredientId, qtyBase }], note? }
// The transfer executes immediately and atomically: the source
// branch must actually hold every quantity (no negative stock here),
// then paired transfer_out / transfer_in ledger movements are
// written in the same transaction. See lib/inventory-extras.ts.
export async function POST(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.fromBranchId)) return badRequest("fromBranchId is required");
  if (!isUuid(body.toBranchId)) return badRequest("toBranchId is required");
  if (body.fromBranchId === body.toBranchId) {
    return badRequest("Source and destination branches must be different");
  }
  const note = body.note === undefined ? null : optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
    return badRequest("lines must be a non-empty array (max 100)");
  }
  const lines: { ingredientId: string; qtyBase: number }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredientId is required`);
    }
    if (seen.has(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredient listed twice`);
    }
    seen.add(raw.ingredientId);
    const qty = parseQty(raw.qtyBase, {});
    if (qty === null) {
      return badRequest(`Line ${i + 1}: quantity must be above 0 (up to 3 decimals, in base units)`);
    }
    lines.push({ ingredientId: raw.ingredientId, qtyBase: qty });
  }
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      for (const branchId of [body.fromBranchId, body.toBranchId] as string[]) {
        const branch = await client.query(
          "SELECT id FROM branches WHERE id = $1 AND is_active = true",
          [branchId],
        );
        if (branch.rowCount === 0) return { ok: false as const, error: "A branch was not found (or is inactive) — nothing was transferred" };
      }
      return createBranchTransfer(client, session, {
        fromBranchId: body.fromBranchId as string,
        toBranchId: body.toBranchId as string,
        lines,
        note,
      });
    });
    if (!result.ok) return badRequest(result.error);
    return NextResponse.json({ transfer: result.transfer }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
