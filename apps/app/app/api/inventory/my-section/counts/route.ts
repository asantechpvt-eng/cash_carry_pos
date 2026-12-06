import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, readJson, reqString } from "@/lib/api";
import { findOpenCountConflict, openStockCount } from "@/lib/inventory";
import { mySectionCountGate } from "@/lib/my-section-count-server";

// GET /api/inventory/my-section/counts — the counts of the caller's
// OWN section at their branch, newest first (Train 43 / G12). The
// scope is forced to the member's assigned section server-side; no
// parameter can widen it. Variance VALUE totals are nulled for
// roles outside the stock-value set.
// POST — open a count for the caller's own section. Same machinery
// and same one-open-per-scope rule as every other counting surface.
export async function GET() {
  const res = await mySectionCountGate();
  if (res.denied) return res.denied;
  const gate = res.gate;
  if (!gate.branchId) return NextResponse.json({ counts: [] });
  const rows = await withTenant(gate.session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT c.*, b.name AS branch_name, s.name AS section_name,
              (SELECT COALESCE(SUM(l.variance_value_paisa), 0)::int
                 FROM stock_count_lines l WHERE l.count_id = c.id) AS total_variance_value_paisa,
              (SELECT count(*)::int FROM stock_count_lines l
                WHERE l.count_id = c.id AND l.counted_qty IS NOT NULL) AS counted_lines,
              (SELECT count(*)::int FROM stock_count_lines l
                WHERE l.count_id = c.id) AS total_lines
         FROM stock_counts c
         JOIN branches b ON b.id = c.branch_id
         LEFT JOIN inventory_sections s ON s.id = c.section_id
        WHERE c.branch_id = $1 AND c.section_id = $2
        ORDER BY c.created_at DESC
        LIMIT 100`,
      [gate.branchId, gate.sectionId],
    );
    return res.rows;
  });
  const counts = gate.seeValues
    ? rows
    : rows.map((r) => ({ ...r, total_variance_value_paisa: null }));
  return NextResponse.json({ counts });
}

export async function POST(req: Request) {
  const res = await mySectionCountGate();
  if (res.denied) return res.denied;
  const gate = res.gate;
  if (!gate.branchId) return badRequest("There is no active branch to count");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const note = body.note === undefined || body.note === null ? null : reqString(body.note, 500);
  if (body.note !== undefined && body.note !== null && note === null) {
    return badRequest("note must be a non-empty string");
  }
  const branchId = gate.branchId;
  const result = await withTenant(gate.session.tenantId, async (client) => {
    const clash = await findOpenCountConflict(client, branchId, gate.sectionId);
    if (clash) return { conflict: clash.conflictId, message: clash.message };
    const count = await openStockCount(
      client,
      gate.session,
      branchId,
      note,
      gate.sectionId,
    );
    return { count };
  });
  if ("conflict" in result) {
    return NextResponse.json(
      {
        error: result.message,
        code: "COUNT_ALREADY_OPEN",
        openCountId: result.conflict,
      },
      { status: 409 },
    );
  }
  return NextResponse.json({ count: result.count }, { status: 201 });
}
