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
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseCampaignBody } from "@/lib/campaign-payload";
import {
  fetchCampaignDetail,
  listCampaigns,
  promotionsOverview,
} from "@/lib/campaigns";

// Promotions manager API. The page carries money analytics, so the
// gate matches the loyalty admin gate: owner/supervisor only, behind
// the platform `promotions` feature switch.

// GET /api/promotions — campaigns (with this month's figures), the
// overview cards, and the tenant's stacking rule.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "promotions");
  if (featureDenied) return featureDenied;
  const data = await withTenant(session.tenantId, async (client) => {
    const campaigns = await listCampaigns(client);
    const overview = await promotionsOverview(client, campaigns);
    const { rows } = await client.query(
      "SELECT promotions_stacking FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    const stacking =
      rows[0]?.promotions_stacking === "combine" ? "combine" : "highest";
    return { campaigns, overview, stacking };
  });
  return NextResponse.json(data);
}

// POST /api/promotions — create a campaign (the manager UI writes
// only from its Preview → Confirm step).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "promotions");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCampaignBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      if (parsed.promo_code) {
        const dup = await client.query(
          "SELECT id FROM campaigns WHERE promo_code = $1",
          [parsed.promo_code],
        );
        if (dup.rows[0]) {
          throw Object.assign(
            new Error(`Promo code ${parsed.promo_code} is already in use`),
            { status: 409 },
          );
        }
      }
      const res = await client.query(
        `INSERT INTO campaigns
           (tenant_id, name, kind, value_percent, value_paisa, target_type,
            target_ids, badge_label, promo_code, valid_from, valid_to,
            weekdays, time_from, time_to, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING id`,
        [
          session.tenantId,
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
          session.userId,
        ],
      );
      const id = res.rows[0].id as string;
      await audit(client, session, "promotions.campaign.create", "campaign", id, {
        name: parsed.name,
        kind: parsed.kind,
        promo_code: parsed.promo_code,
      });
      return fetchCampaignDetail(client, id);
    });
    return NextResponse.json({ campaign: detail }, { status: 201 });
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
