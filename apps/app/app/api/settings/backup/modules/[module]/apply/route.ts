import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit } from "@/lib/api";
import { buildModulePlan } from "@/lib/module-csv-server";
import { moduleFromParam, ownerGate, readCsvUpload } from "../../shared";
import { demoGuard } from "@/lib/demo-guard";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/backup/modules/[module]/apply  (multipart: file)
 * Owner + PIN session. Re-plans the file INSIDE one transaction and
 * applies the valid rows (error rows are never applied). Any database
 * failure rolls the whole import back. Audit-logged.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ module: string }> },
) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const module = moduleFromParam((await params).module);
  if (!module) return NextResponse.json({ error: "Unknown module" }, { status: 404 });
  const gate = await ownerGate();
  if ("response" in gate) return gate.response;
  const { session } = gate;

  const upload = await readCsvUpload(req);
  if ("response" in upload) return upload.response;

  const result = await withTenant(session.tenantId, async (client) => {
    const self = await client.query<{ email: string }>(
      "SELECT email FROM users WHERE id = $1",
      [session.userId],
    );
    const plan = await buildModulePlan(client, session.tenantId, module, upload.text, {
      selfEmail: self.rows[0]?.email ?? "",
    });
    await plan.run();
    await audit(client, session, "backup.module_imported", "tenant", session.tenantId, {
      module,
      creates: plan.result.creates,
      updates: plan.result.updates,
      skipped: plan.result.skipped,
      errors: plan.result.errors.length,
    });
    return plan.result;
  });
  return NextResponse.json({ ok: true, ...result });
}
