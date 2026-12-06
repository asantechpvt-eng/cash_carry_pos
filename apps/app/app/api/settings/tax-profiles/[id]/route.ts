import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optPercent,
  optString,
  readJson,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { clearOtherDefaults } from "@/lib/tax-store";

type Ctx = { params: Promise<{ id: string }> };
const COLS = "id, name, rate_percent, prices_include_tax, is_default, is_active, created_at, updated_at";

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid tax profile id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const name = optString(body.name, 120);
  if (name === undefined || name === null) return badRequest("name is required");
  const rate = optPercent(body.ratePercent, true);
  if (rate === null) return badRequest("ratePercent must be a number between 0 and 100");
  const isDefault = optBool(body.isDefault) ?? false;
  const pricesIncludeTax = optBool(body.pricesIncludeTax) ?? false;

  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (isDefault) await clearOtherDefaults(client, id);
      const res = await client.query(
        `UPDATE tax_profiles SET name = $1, rate_percent = $2, is_default = $3,
           is_active = $4, prices_include_tax = $5, updated_at = now()
         WHERE id = $6 RETURNING ${COLS}`,
        [name, rate, isDefault, optBool(body.isActive) ?? true, pricesIncludeTax, id],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.tax_profile.update", "tax_profile", id, {
        name, rate_percent: rate, prices_include_tax: pricesIncludeTax,
      });
      return res.rows[0];
    });
    if (!row) return notFound("Tax profile not found");
    return NextResponse.json({ taxProfile: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid tax profile id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM tax_profiles WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.tax_profile.delete", "tax_profile", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Tax profile not found");
  return NextResponse.json({ ok: true });
}
