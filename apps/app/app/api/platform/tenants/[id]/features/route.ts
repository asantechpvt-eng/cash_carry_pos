import { NextResponse } from "next/server";
import { platformListTenants, withTenant } from "@asantech/db";
import { isUuid, readJson } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { getTenantFeatures } from "@/lib/features";
import {
  FEATURE_KEYS,
  isFeatureKey,
  type FeatureKey,
} from "@/lib/feature-keys";

// GET /api/platform/tenants/[id]/features — the tenant's full effective
// feature set (013): every toggleable key with its effective state.
// Absence-means-enabled in the table, so the answer is always complete
// even for a tenant the platform has never touched.
//
// PUT /api/platform/tenants/[id]/features — { features: { key: bool } }.
// Partial updates are fine: only the named keys are written (as
// override rows), unknown keys and non-boolean values are a loud 400.
// The write runs inside the AFFECTED tenant's RLS context and is
// audited into that tenant's audit_log as a platform action — the same
// doors every other platform action uses. Tenant sessions can never
// reach this route (no platform scope in their tokens).

async function loadTenantOr404(id: string) {
  const tenants = await platformListTenants();
  return tenants.find((t) => t.tenant_id === id) ?? null;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await loadTenantOr404(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const features = await withTenant(id, (client) =>
    getTenantFeatures(client, id),
  );
  return NextResponse.json({ features });
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await loadTenantOr404(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const body = await readJson(req);
  const raw = body?.features;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return NextResponse.json(
      { error: "Body must be { features: { <key>: boolean } }" },
      { status: 400 },
    );
  }
  const changes: { key: FeatureKey; enabled: boolean }[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!isFeatureKey(key)) {
      return NextResponse.json(
        {
          error: `Unknown feature key "${key}". Toggleable keys: ${FEATURE_KEYS.join(", ")}`,
        },
        { status: 400 },
      );
    }
    if (typeof value !== "boolean") {
      return NextResponse.json(
        { error: `Feature "${key}" must be a boolean` },
        { status: 400 },
      );
    }
    changes.push({ key, enabled: value });
  }
  if (changes.length === 0) {
    return NextResponse.json(
      { error: "No features to update" },
      { status: 400 },
    );
  }
  const features = await withTenant(id, async (client) => {
    for (const change of changes) {
      await client.query(
        `INSERT INTO tenant_features (tenant_id, feature_key, enabled, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (tenant_id, feature_key)
         DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
        [id, change.key, change.enabled],
      );
    }
    return getTenantFeatures(client, id);
  });
  await platformAudit(id, admin, "platform.tenant_features_updated", id, {
    changes: Object.fromEntries(changes.map((c) => [c.key, c.enabled])),
  });
  return NextResponse.json({ features });
}
