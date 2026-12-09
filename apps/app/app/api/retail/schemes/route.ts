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
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseSchemeBody } from "@/lib/retail-schemes";
import { fetchAllSchemes, fetchSchemesPage, insertScheme } from "@/lib/retail-schemes-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail schemes (061, Wave 2 b4). Behind requireFeature
// ("retail_catalog") — the 035 business-type gate runs first, so a
// restaurant tenant gets 403. Reads: owner/supervisor/cashier.
// Writes: owner/supervisor.

const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "schemes");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  // (speed round 2) Paged mode: q + limit/offset server-side with
  // total. Without limit the full list loads exactly as before.
  const sp = new URL(req.url).searchParams;
  const limitRaw = sp.get("limit");
  let limit: number | undefined;
  if (limitRaw !== null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return badRequest("limit must be a whole number between 1 and 500");
    }
  }
  const offsetRaw = sp.get("offset");
  let offset = 0;
  if (offsetRaw !== null) {
    offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return badRequest("offset must be a whole number >= 0");
    }
  }
  const data = await withTenant(session.tenantId, async (client) => {
    const settings = await fetchRetailWave2Settings(client);
    // (Dec 9) Branches ride along for the branch-scope picker.
    const branchesRes = await client.query(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    const branches = branchesRes.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
    }));
    if (limit === undefined) {
      return { schemes: await fetchAllSchemes(client), settings, branches };
    }
    const page = await fetchSchemesPage(client, {
      q: sp.get("q") ?? "",
      limit,
      offset,
    });
    return { schemes: page.schemes, total: page.total, settings, branches };
  });
  return NextResponse.json(data);
}

export async function POST(req: Request) {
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseSchemeBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const input = parsed.scheme;
  if (input.name === undefined || input.type === undefined || input.config === undefined) {
    return badRequest("name, type and config are required");
  }
  try {
    const scheme = await withTenant(session.tenantId, async (client) => {
      const created = await insertScheme(client, session.tenantId, {
        name: input.name as string,
        type: input.type as NonNullable<typeof input.type>,
        config: input.config as NonNullable<typeof input.config>,
        starts_at: input.starts_at ?? null,
        ends_at: input.ends_at ?? null,
        is_active: input.is_active ?? true,
      });
      await audit(client, session, "retail.scheme.create", "retail_scheme", created.id, {
        name: created.name,
        type: created.type,
      });
      return created;
    });
    return NextResponse.json({ scheme }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
