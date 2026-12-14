import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import {
  parseRolePermissionsBody,
  RETAIL_MODULE_KEYS,
  normalizeRetailRole,
  RETAIL_MATRIX_ROLES,
  type RolePermissionRow,
} from "@/lib/retail-roles-core";
import { requireRetailModule } from "@/lib/retail-roles";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/roles — the role / permission matrix (164). GET
// returns the matrix (every role × module, default allowed) plus
// the roles switch; PUT replaces the matrix wholesale — an empty
// permissions array clears all restrictions. Owner only, behind
// retail_catalog. The owner can never be restricted (the parser
// refuses owner rows, and the server gate ignores the matrix for
// owners), so a bad matrix can never lock the owner out.
//
// The matrix only takes effect when retail_roles_enabled is ON
// (Settings → Phase 4). With it OFF, or with no rows, everyone
// keeps exactly the access they have today.

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "roles");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const data = await withTenant(session.tenantId, async (client) => {
    const settingsRes = await client.query(
      `SELECT retail_roles_enabled FROM tenant_settings LIMIT 1`,
    );
    const rolesEnabled = settingsRes.rows[0]?.retail_roles_enabled === true;
    const res = await client.query(
      `SELECT role, module, allowed FROM retail_role_permissions ORDER BY role, module`,
    );
    const rows = res.rows as RolePermissionRow[];
    // The matrix the page renders: every role × module, default
    // allowed, with stored rows overlaid. The owner row is always
    // allowed and is never editable.
    const permissions: RolePermissionRow[] = [];
    for (const role of RETAIL_MATRIX_ROLES) {
      for (const module of RETAIL_MODULE_KEYS) {
        const stored = rows.find((r) => normalizeRetailRole(r.role) === role && r.module === module);
        permissions.push({
          role,
          module,
          allowed: role === "owner" ? true : (stored?.allowed ?? true),
        });
      }
    }
    return { rolesEnabled, permissions };
  });
  return NextResponse.json(data);
}

export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "roles");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRolePermissionsBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const count = await withTenant(session.tenantId, async (client) => {
      await client.query(`DELETE FROM retail_role_permissions`);
      for (const p of parsed.permissions) {
        await client.query(
          `INSERT INTO retail_role_permissions
             (tenant_id, role, module, allowed)
           VALUES ($1, $2, $3, $4)`,
          [session.tenantId, p.role, p.module, p.allowed],
        );
      }
      await audit(client, session, "retail.roles.update", "retail_role_permissions", session.tenantId, {
        rows: parsed.permissions.length,
        denied: parsed.permissions.filter((p) => !p.allowed).length,
      });
      return parsed.permissions.length;
    });
    return NextResponse.json({ count });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
