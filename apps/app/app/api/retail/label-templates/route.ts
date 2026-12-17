import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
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
import { parseStickerDesign } from "@/lib/retail-label-templates";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/label-templates (owner Dec 9, 2026 — "Or khud
// sticker bnany ka option b ho"): the shop's OWN sticker
// templates, saved server-side per tenant (migration 212) so
// they survive device changes and show beside the built-in
// catalog. Read: any retail role (cashier prints too). Write:
// owner/supervisor, same gate as generating barcodes.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "purchaser"] as const;
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(roles: readonly string[]) {
  const session = await requireSession();
  if (!session) return { denied: unauthorized(), session: null };
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return { denied: featureDenied, session: null };
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return { denied: moduleDenied, session: null };
  const denied = await requireRole(session, [...roles]);
  if (denied) return { denied, session: null };
  const permDenied = await requirePermission(session, "labels");
  if (permDenied) return { denied: permDenied, session: null };
  return { denied: null, session };
}

export async function GET() {
  const { denied, session } = await gate(READ_ROLES);
  if (denied || !session) return denied;
  try {
    const rows = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, design, created_at, updated_at
           FROM retail_label_templates
          WHERE tenant_id = $1
          ORDER BY created_at ASC`,
        [session.tenantId],
      );
      return res.rows;
    });
    return NextResponse.json({ templates: rows });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function POST(req: Request) {
  const { denied, session } = await gate(WRITE_ROLES);
  if (denied || !session) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return badRequest("Give your template a name");
  const design = parseStickerDesign(body.design);
  if (!design) return badRequest("Template design is not valid — check size and fields");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO retail_label_templates (tenant_id, name, design, created_by)
         VALUES ($1, $2, $3::jsonb, $4)
         RETURNING id, name, design, created_at, updated_at`,
        [session.tenantId, name, JSON.stringify(design), session.userId ?? null],
      );
      await audit(client, session, "retail.label_template.create", "retail_label_template", res.rows[0].id, { name });
      return res.rows[0];
    });
    return NextResponse.json({ template: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function PUT(req: Request) {
  const { denied, session } = await gate(WRITE_ROLES);
  if (denied || !session) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.id)) return badRequest("Invalid template id");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) return badRequest("Give your template a name");
  const design = parseStickerDesign(body.design);
  if (!design) return badRequest("Template design is not valid — check size and fields");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE retail_label_templates
            SET name = $3, design = $4::jsonb, updated_at = now()
          WHERE tenant_id = $1 AND id = $2
          RETURNING id, name, design, created_at, updated_at`,
        [session.tenantId, body.id, name, JSON.stringify(design)],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "retail.label_template.update", "retail_label_template", body.id as string, { name });
      return res.rows[0];
    });
    if (!row) return notFound("Template not found");
    return NextResponse.json({ template: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(req: Request) {
  const { denied, session } = await gate(WRITE_ROLES);
  if (denied || !session) return denied;
  const body = await readJson(req);
  if (!body || !isUuid(body.id)) return badRequest("Invalid template id");
  try {
    const deleted = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `DELETE FROM retail_label_templates WHERE tenant_id = $1 AND id = $2 RETURNING name`,
        [session.tenantId, body.id],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "retail.label_template.delete", "retail_label_template", body.id as string, { name: res.rows[0].name });
      return res.rows[0].name as string;
    });
    if (!deleted) return notFound("Template not found");
    return NextResponse.json({ ok: true, name: deleted });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
