import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit } from "@/lib/api";
import { exportModuleCsv } from "@/lib/module-csv-server";
import { csvDownload, moduleFromParam, ownerGate, todayStamp } from "../../shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/backup/modules/[module]/export
 * Owner + PIN session. Downloads the module's current data as CSV —
 * assembled under RLS for the session tenant only.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ module: string }> },
) {
  const module = moduleFromParam((await params).module);
  if (!module) return NextResponse.json({ error: "Unknown module" }, { status: 404 });
  const gate = await ownerGate();
  if ("response" in gate) return gate.response;
  const { session } = gate;

  const csv = await withTenant(session.tenantId, async (client) => {
    const text = await exportModuleCsv(client, module);
    await audit(client, session, "backup.module_exported", "tenant", session.tenantId, {
      module,
    });
    return text;
  });
  return csvDownload(csv, `asantech-${module}-${todayStamp()}.csv`);
}
