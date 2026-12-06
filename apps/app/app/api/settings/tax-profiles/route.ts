import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { clearOtherDefaults } from "@/lib/tax-store";
import {
  requireRole,
  audit,
  badRequest,
  optBool,
  optPercent,
  readJson,
  reqString,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLS = "id, name, rate_percent, prices_include_tax, is_default, is_active, created_at, updated_at";

// GET/POST /api/settings/tax-profiles
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(`SELECT ${COLS} FROM tax_profiles ORDER BY name`);
    return res.rows;
  });
  return NextResponse.json({ taxProfiles: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Tax profile name is required (e.g. \"GST 18%\")");
  const rate = optPercent(body.ratePercent, true);
  if (rate === null) return badRequest("ratePercent must be a number between 0 and 100");
  const isDefault = optBool(body.isDefault) ?? false;
  const pricesIncludeTax = optBool(body.pricesIncludeTax) ?? false;
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (isDefault) await clearOtherDefaults(client);
      const res = await client.query(
        `INSERT INTO tax_profiles (tenant_id, name, rate_percent, prices_include_tax, is_default, is_active)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`,
        [session.tenantId, name, rate, pricesIncludeTax, isDefault, optBool(body.isActive) ?? true],
      );
      await audit(client, session, "settings.tax_profile.create", "tax_profile", res.rows[0].id, {
        name, rate_percent: rate, prices_include_tax: pricesIncludeTax,
      });
      return res.rows[0];
    });
    return NextResponse.json({ taxProfile: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
