import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  optString,
  readJson,
  reqString,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { requirePermission } from "@/lib/retail-permissions";
import { demoGuard } from "@/lib/demo-guard";

// GET /api/branches — the tenant's branches (RLS scopes the rows; there is
// deliberately no tenant filter in the SQL, same as the home page).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT id, name, code, address, phone, is_active, opening_hours,
              created_at, updated_at
       FROM branches ORDER BY name`,
    );
    return res.rows;
  });
  return NextResponse.json({ branches: rows });
}

// POST /api/branches — create a branch (144, Phase B/D1: the
// department-store chain's Branch Management).
// Gated on requireFeature("multi_branch"): department_store and
// retail tenants pass the business-type gate for that key (retail
// since Dec 8, 2026 — owner order: Cash & Carry runs two branches);
// a bakery is single-branch by design, and restaurant tenants never
// had a branch-create flow to lose. Owner/supervisor only.
// A new branch gets its own "Main Store" location at once (the 147
// backfill pattern), so branch-scoped stock works from day one and
// the branch never sells from an empty location map.
export async function POST(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "multi_branch");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "branches_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 200);
  if (!name) return badRequest("Branch name is required");
  const code = optString(body.code, 40);
  if (code === undefined) return badRequest("code must be a string");
  const address = optString(body.address, 500);
  if (address === undefined) return badRequest("address must be a string");
  const phone = optString(body.phone, 40);
  if (phone === undefined) return badRequest("phone must be a string");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const dup = await client.query(
        "SELECT id FROM branches WHERE lower(name) = lower($1)",
        [name],
      );
      if (dup.rowCount) return { conflict: true as const };
      const res = await client.query(
        `INSERT INTO branches (tenant_id, name, code, address, phone)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id, name, code, address, phone, is_active, opening_hours, created_at, updated_at`,
        [session.tenantId, name, code, address, phone],
      );
      const branch = res.rows[0];
      await client.query(
        `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
         VALUES ($1, $2, 'store', $3)
         ON CONFLICT (tenant_id, name) DO NOTHING`,
        [session.tenantId, `Main Store — ${name}`, branch.id],
      );
      await audit(client, session, "retail.branch.create", "branch", branch.id as string, {
        name,
      });
      return { conflict: false as const, branch };
    });
    if (row.conflict) {
      return error(409, `A branch named "${name}" already exists`);
    }
    return NextResponse.json({ branch: row.branch }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
