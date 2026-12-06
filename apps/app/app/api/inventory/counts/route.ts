import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  reqString,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { findOpenCountConflict, openStockCount } from "@/lib/inventory";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/inventory/counts[?branchId=&status=] — count sessions with
// their per-count variance totals (for closed counts).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const status = q.get("status");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  if (status !== null && status !== "open" && status !== "closed") {
    return badRequest("status must be open or closed");
  }
  const rows = await withTenant(session.tenantId, async (client) => {
    const where: string[] = [];
    const values: unknown[] = [];
    if (branchId) { values.push(branchId); where.push(`c.branch_id = $${values.length}`); }
    if (status) { values.push(status); where.push(`c.status = $${values.length}`); }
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
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY c.created_at DESC
        LIMIT 100`,
      values,
    );
    return res.rows;
  });
  return NextResponse.json({ counts: rows });
}

// POST /api/inventory/counts — open a physical count for a branch.
// Lines are prefilled for every active ingredient — or, with a
// `sectionId` (Train 43 / G12), only that section's, and the count
// stays scoped to it. At most ONE open count per branch+scope: a
// second open is a 409 naming the existing count (no silently stuck
// "in progress" counts — the competitor failure). Two DIFFERENT
// sections may count at once; an all-sections count excludes any
// other open count (lib/count-scope.ts).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const note = body.note === undefined || body.note === null ? null : reqString(body.note, 500);
  if (body.note !== undefined && body.note !== null && note === null) {
    return badRequest("note must be a non-empty string");
  }
  const sectionId =
    body.sectionId === undefined || body.sectionId === null ? null : body.sectionId;
  if (sectionId !== null && !isUuid(sectionId)) return badRequest("sectionId is invalid");
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [body.branchId],
      );
      if (branch.rowCount === 0) return { missing: true as const };
      if (sectionId !== null) {
        const sec = await client.query(
          "SELECT id FROM inventory_sections WHERE id = $1 AND is_active = true",
          [sectionId],
        );
        if (sec.rowCount === 0) return { missingSection: true as const };
      }
      const clash = await findOpenCountConflict(
        client,
        body.branchId as string,
        sectionId as string | null,
      );
      if (clash) return { conflict: clash.conflictId, message: clash.message };
      const count = await openStockCount(
        client,
        session,
        body.branchId as string,
        note,
        sectionId as string | null,
      );
      return { count };
    });
    if ("missing" in result) return badRequest("Branch not found");
    if ("missingSection" in result) return badRequest("Section not found");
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
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
