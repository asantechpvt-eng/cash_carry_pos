import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { priceToPaisa } from "@/lib/money";
import { theftRadarThresholds } from "@/lib/reports-full";

// PUT /api/reports/theft-radar/thresholds — the tenant's Theft Radar
// limits. Settings writes are owner-only + PIN (platform RBAC model);
// absent keys keep the stored values, exactly like the general
// settings endpoint's keep-current fields. Amounts accept rupees
// ("singleAmount") or paisa ("singleAmountPaisa").
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const optCount = (
    value: unknown,
    max: number,
  ): number | null | undefined => {
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > max
    ) {
      return null;
    }
    return value;
  };
  const discountPercent = optCount(body.discountPercent, 100);
  if (discountPercent === null) {
    return badRequest("discountPercent must be an integer between 0 and 100");
  }
  const voidCount = optCount(body.voidCount, 1000);
  if (voidCount === null) {
    return badRequest("voidCount must be an integer between 0 and 1000");
  }
  const amountField = (
    rupeesKey: string,
    paisaKey: string,
  ): number | null | undefined => {
    if (body[rupeesKey] === undefined && body[paisaKey] === undefined) {
      return undefined;
    }
    return priceToPaisa({ price: body[rupeesKey], pricePaisa: body[paisaKey] });
  };
  const singleAmount = amountField("singleAmount", "singleAmountPaisa");
  if (singleAmount === null) {
    return badRequest("singleAmount must be a non-negative amount");
  }
  const sessionVariance = amountField("sessionVariance", "sessionVariancePaisa");
  if (sessionVariance === null) {
    return badRequest("sessionVariance must be a non-negative amount");
  }

  const thresholds = await withTenant(session.tenantId, async (client) => {
    const current = await theftRadarThresholds(client, session.tenantId);
    const next = {
      discount_percent: discountPercent ?? current.discount_percent,
      void_count: voidCount ?? current.void_count,
      single_amount_paisa: singleAmount ?? current.single_amount_paisa,
      session_variance_paisa: sessionVariance ?? current.session_variance_paisa,
    };
    await client.query(
      `INSERT INTO tenant_settings
         (tenant_id, radar_discount_percent, radar_void_count,
          radar_single_amount_paisa, radar_session_variance_paisa)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id) DO UPDATE SET
         radar_discount_percent = EXCLUDED.radar_discount_percent,
         radar_void_count = EXCLUDED.radar_void_count,
         radar_single_amount_paisa = EXCLUDED.radar_single_amount_paisa,
         radar_session_variance_paisa = EXCLUDED.radar_session_variance_paisa,
         updated_at = now()`,
      [
        session.tenantId,
        next.discount_percent,
        next.void_count,
        next.single_amount_paisa,
        next.session_variance_paisa,
      ],
    );
    await audit(
      client,
      session,
      "reports.theft_radar.thresholds",
      "tenant_settings",
      session.tenantId,
      { ...next },
    );
    return next;
  });
  return NextResponse.json({ thresholds });
}
