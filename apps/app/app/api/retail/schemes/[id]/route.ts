import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseSchemeBody } from "@/lib/retail-schemes";
import { deleteScheme, fetchAllSchemes, updateScheme } from "@/lib/retail-schemes-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// PATCH/DELETE /api/retail/schemes/[id] (061, Wave 2 b4).
// Owner/supervisor only, behind retail_catalog (035 gate first).

type Ctx = { params: Promise<{ id: string }> };
const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function PATCH(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "schemes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "promotions_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Scheme not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseSchemeBody(body, true);
  if ("error" in parsed) return badRequest(parsed.error);
  // Config validation depends on the scheme's type: when the patch
  // carries a config but no type, re-validate against the stored
  // type by re-parsing with it.
  let patch = parsed.scheme;
  if (patch.config !== undefined && patch.type === undefined) {
    const stored = await withTenant(session.tenantId, async (client) => {
      const all = await fetchAllSchemes(client);
      return all.find((s) => s.id === id) ?? null;
    });
    if (!stored) return notFound("Scheme not found");
    const reparsed = parseSchemeBody({ ...body, type: stored.type }, true);
    if ("error" in reparsed) return badRequest(reparsed.error);
    patch = reparsed.scheme;
  }
  try {
    const scheme = await withTenant(session.tenantId, async (client) => {
      const updated = await updateScheme(client, id, patch);
      if (updated) {
        await audit(client, session, "retail.scheme.update", "retail_scheme", id, { ...patch });
      }
      return updated;
    });
    if (!scheme) return notFound("Scheme not found");
    return NextResponse.json({ scheme });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "schemes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "promotions_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Scheme not found");
  const removed = await withTenant(session.tenantId, async (client) => {
    const ok = await deleteScheme(client, id);
    if (ok) await audit(client, session, "retail.scheme.delete", "retail_scheme", id, {});
    return ok;
  });
  if (!removed) return notFound("Scheme not found");
  return NextResponse.json({ deleted: true });
}
