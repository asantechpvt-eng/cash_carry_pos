import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchBakeryCustomFields,
  fetchBakeryCustomValues,
  saveBakeryCustomValues,
  type BakeryCustomRecordType,
} from "@/lib/bakery-custom-fields";

const RECORD_TYPES = ["raw_material", "recipe", "production_order"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "karkhana");
}

function parseRecordType(raw: string | null): BakeryCustomRecordType | null {
  if (!raw) return null;
  return (RECORD_TYPES as readonly string[]).includes(raw)
    ? (raw as BakeryCustomRecordType)
    : null;
}

// GET /api/bakery/custom-values?recordType=recipe&recordId=<uuid> —
// the saved custom values for one record. Full access for now
// (owner decision, Nov 2026): module gate via requireRetailModule (roles OFF today = full access) — roles come later.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const recordType = parseRecordType(params.get("recordType"));
  const recordId = params.get("recordId") ?? "";
  if (!recordType) return badRequest("recordType must be raw_material, recipe or production_order");
  if (!isUuid(recordId)) return badRequest("recordId must be a valid id");
  const values = await withTenant(session.tenantId, (client) =>
    fetchBakeryCustomValues(client, session.tenantId, recordType, recordId),
  );
  return NextResponse.json({ recordType, recordId, values });
}

// PUT /api/bakery/custom-values — save the values for one record:
//   { recordType, recordId, values: { key: "text", ... } }
// Values are validated against the current definitions; unknown keys
// and invalid values are refused; empty values delete the row.
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const recordType = parseRecordType(
    typeof body.recordType === "string" ? body.recordType : null,
  );
  const recordId = typeof body.recordId === "string" ? body.recordId : "";
  if (!recordType) return badRequest("recordType must be raw_material, recipe or production_order");
  if (!isUuid(recordId)) return badRequest("recordId must be a valid id");
  if (!body.values || typeof body.values !== "object" || Array.isArray(body.values)) {
    return badRequest("values must be an object of field key → text");
  }
  const outcome = await withTenant(session.tenantId, async (client) => {
    const fields = await fetchBakeryCustomFields(client, session.tenantId);
    const err = await saveBakeryCustomValues(
      client,
      session.tenantId,
      recordType,
      recordId,
      body.values as Record<string, unknown>,
      fields[recordType],
    );
    if (err) return err;
    await audit(client, session, "bakery.custom_values.save", "bakery_custom_value", recordId, {
      record_type: recordType,
    });
    return null;
  });
  if (outcome) return badRequest(outcome.error);
  return NextResponse.json({ recordType, recordId, values: body.values });
}
