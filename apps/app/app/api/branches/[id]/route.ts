import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";
import { validateOpeningHours } from "@/lib/branch-hours";
import { requirePermission } from "@/lib/retail-permissions";
import { demoGuard } from "@/lib/demo-guard";

type Ctx = { params: Promise<{ id: string }> };
const COLS = `id, name, code, address, phone, is_active, opening_hours,
  created_at, updated_at`;

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid branch id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(`SELECT ${COLS} FROM branches WHERE id = $1`, [id]);
    return res.rows[0] ?? null;
  });
  if (!row) return notFound("Branch not found");
  return NextResponse.json({ branch: row });
}

// PUT — branch details incl. opening_hours (jsonb: {mon: ["09:00","23:00"], ...}).
export async function PUT(req: Request, { params }: Ctx) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const permDenied = await requirePermission(session, "branches_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid branch id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const fields: Record<string, unknown> = {};
  for (const key of ["name", "code", "address", "phone"] as const) {
    if (body[key] !== undefined) {
      const v = optString(body[key], key === "address" ? 500 : 120);
      if (v === undefined || (key === "name" && !v)) {
        return badRequest(`${key} must be a valid string`);
      }
      fields[key] = v;
    }
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.openingHours !== undefined) {
    // (166, Phase 3 People/Shop) — the shape used to be unchecked:
    // any JSON object was stored. Validate it here so a bad shape is
    // a plain 400 and what lands in jsonb is always normalised
    // (every day present, closed days null).
    const validated = validateOpeningHours(body.openingHours);
    if (!validated.ok) return badRequest(validated.error);
    fields.opening_hours = JSON.stringify(validated.hours);
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");

  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const { sets, values } = buildUpdate(fields);
      // jsonb column needs its parameter cast.
      const setClause = sets
        .map((s) => (s.startsWith("opening_hours") ? s + "::jsonb" : s))
        .join(", ");
      values.push(id);
      const res = await client.query(
        `UPDATE branches SET ${setClause}, updated_at = now()
         WHERE id = $${values.length} RETURNING ${COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.branch.update", "branch", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Branch not found");
    return NextResponse.json({ branch: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
