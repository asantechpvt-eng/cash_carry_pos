import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  optBool,
  optString,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { getFbrSettings, publicFbrSettings } from "@/lib/fbr";

// GET /api/settings/fbr?branchId= — the branch's FBR configuration.
// The API token is a credential: it is NEVER returned (only has_token).
// The tenant's NTN/STRN ride along (they live on tenant_settings and
// are printed on receipts + embedded in the QR payload).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (!branchId || !isUuid(branchId)) return badRequest("branchId is required");
  const data = await withTenant(session.tenantId, async (client) => {
    const settings = await getFbrSettings(client, branchId);
    const seller = await client.query(
      "SELECT ntn, strn FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return {
      fbr: publicFbrSettings(settings),
      ntn: seller.rows[0]?.ntn ?? null,
      strn: seller.rows[0]?.strn ?? null,
    };
  });
  return NextResponse.json(data);
}

// PUT /api/settings/fbr — { branchId, enabled, mode, posId, apiUrl,
// apiToken?, clearToken?, ntn?, strn? }.
// Guarantee #11 enforced here: FBR cannot be switched ON without a
// POS ID and the tenant's NTN — "Enabled" with nothing behind it (the
// NOSH failure) is refused at the door. apiToken is write-only: omit
// it to keep the stored token, send clearToken to remove it. NTN/STRN
// are only updated when the keys are present (this screen owns them).
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const branchId = body.branchId as string;
  const enabled = optBool(body.enabled) ?? false;
  const mode = body.mode ?? "test";
  if (mode !== "test" && mode !== "live") {
    return badRequest('mode must be "test" or "live"');
  }
  const posId = optString(body.posId, 60);
  if (posId === undefined) return badRequest("posId must be a string");
  const apiUrl = optString(body.apiUrl, 500);
  if (apiUrl === undefined) return badRequest("apiUrl must be a string");
  if (apiUrl && !/^https:\/\//i.test(apiUrl)) {
    return badRequest("apiUrl must be an https URL");
  }
  let apiToken: string | null | undefined;
  if (body.clearToken === true) apiToken = null;
  else if (body.apiToken !== undefined) {
    const t = optString(body.apiToken, 500);
    if (t === undefined) return badRequest("apiToken must be a string");
    apiToken = t; // may be null (= clear) or the new secret
  }
  const ntn = body.ntn === undefined ? undefined : optString(body.ntn, 30);
  if (ntn === undefined && body.ntn !== undefined) {
    return badRequest("ntn must be a string");
  }
  const strn = body.strn === undefined ? undefined : optString(body.strn, 30);
  if (strn === undefined && body.strn !== undefined) {
    return badRequest("strn must be a string");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (branch.rowCount === 0) {
      return { failure: true, status: 400, payload: { error: "Branch not found" } } as const;
    }
    // Seller identity first (this same request may be supplying it).
    if (ntn !== undefined || strn !== undefined) {
      const current = await client.query(
        "SELECT ntn, strn FROM tenant_settings WHERE tenant_id = $1",
        [session.tenantId],
      );
      await client.query(
        `INSERT INTO tenant_settings (tenant_id, ntn, strn)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET
           ntn = EXCLUDED.ntn, strn = EXCLUDED.strn, updated_at = now()`,
        [
          session.tenantId,
          ntn !== undefined ? ntn : (current.rows[0]?.ntn ?? null),
          strn !== undefined ? strn : (current.rows[0]?.strn ?? null),
        ],
      );
    }
    const seller = await client.query(
      "SELECT ntn FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    const effectiveNtn = seller.rows[0]?.ntn ?? null;
    if (enabled && !posId) {
      return {
        failure: true, status: 400,
        payload: {
          error: "FBR cannot be enabled without a POS ID — register the branch with FBR and enter its POS ID first",
          code: "POS_ID_REQUIRED",
        },
      } as const;
    }
    if (enabled && !effectiveNtn) {
      return {
        failure: true, status: 400,
        payload: {
          error: "FBR cannot be enabled without the business NTN — add it on this screen first",
          code: "NTN_REQUIRED",
        },
      } as const;
    }
    const existing = await getFbrSettings(client, branchId);
    const tokenToStore =
      apiToken !== undefined ? apiToken : (existing?.api_token ?? null);
    const res = await client.query(
      `INSERT INTO fbr_settings (tenant_id, branch_id, enabled, mode, pos_id, api_url, api_token)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, branch_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, mode = EXCLUDED.mode,
         pos_id = EXCLUDED.pos_id, api_url = EXCLUDED.api_url,
         api_token = EXCLUDED.api_token, updated_at = now()
       RETURNING *`,
      [session.tenantId, branchId, enabled, mode, posId, apiUrl, tokenToStore],
    );
    await audit(client, session, "settings.fbr.update", "fbr_settings", res.rows[0].id, {
      branch_id: branchId,
      enabled,
      mode,
      pos_id: posId,
      token_changed: apiToken !== undefined,
    });
    return { fbr: publicFbrSettings(res.rows[0]), ntn: effectiveNtn };
  });
  if ("failure" in result) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
