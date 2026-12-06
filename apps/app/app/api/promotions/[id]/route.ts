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
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseCampaignBody } from "@/lib/campaign-payload";
import { fetchCampaignDetail } from "@/lib/campaigns";

type Ctx = { params: Promise<{ id: string }> };

// Owner/supervisor + the promotions feature gate, like the list.
async function gate(session: Awaited<ReturnType<typeof requireSession>>) {
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  return requireFeature(session, "promotions");
}

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid campaign id");
  const detail = await withTenant(session!.tenantId, (client) =>
    fetchCampaignDetail(client, id),
  );
  if (!detail) return notFound("Campaign not found");
  return NextResponse.json({ campaign: detail });
}

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid campaign id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCampaignBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session!.tenantId, async (client) => {
      const existing = await fetchCampaignDetail(client, id);
      if (!existing) return null;
      if (parsed.promo_code) {
        const dup = await client.query(
          "SELECT id FROM campaigns WHERE promo_code = $1 AND id <> $2",
          [parsed.promo_code, id],
        );
        if (dup.rows[0]) {
          throw Object.assign(
            new Error(`Promo code ${parsed.promo_code} is already in use`),
            { status: 409 },
          );
        }
      }
      await client.query(
        `UPDATE campaigns SET name = $1, kind = $2, value_percent = $3,
           value_paisa = $4, target_type = $5, target_ids = $6::jsonb,
           badge_label = $7, promo_code = $8, valid_from = $9, valid_to = $10,
           weekdays = $11, time_from = $12, time_to = $13, is_active = $14,
           updated_at = now()
         WHERE id = $15`,
        [
          parsed.name,
          parsed.kind,
          parsed.value_percent,
          parsed.value_paisa,
          parsed.target_type,
          JSON.stringify(parsed.target_ids),
          parsed.badge_label,
          parsed.promo_code,
          parsed.valid_from,
          parsed.valid_to,
          parsed.weekdays,
          parsed.time_from,
          parsed.time_to,
          parsed.is_active,
          id,
        ],
      );
      await audit(client, session!, "promotions.campaign.update", "campaign", id, {
        name: parsed.name,
        is_active: parsed.is_active,
      });
      return fetchCampaignDetail(client, id);
    });
    if (!detail) return notFound("Campaign not found");
    return NextResponse.json({ campaign: detail });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status === 409) {
      return NextResponse.json({ error: e.message ?? "Conflict" }, { status: 409 });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE removes the campaign. Past redemptions keep their name
// snapshot (campaign_id is set NULL by the FK), so history survives.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  const denied = await gate(session);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid campaign id");
  const removed = await withTenant(session!.tenantId, async (client) => {
    const existing = await fetchCampaignDetail(client, id);
    if (!existing) return false;
    await client.query("DELETE FROM campaigns WHERE id = $1", [id]);
    await audit(client, session!, "promotions.campaign.delete", "campaign", id, {
      name: existing.name,
    });
    return true;
  });
  if (!removed) return notFound("Campaign not found");
  return NextResponse.json({ ok: true });
}
