import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { buildModulePlan } from "@/lib/module-csv-server";
import { moduleFromParam, ownerGate, readCsvUpload } from "../../shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/settings/backup/modules/[module]/preview  (multipart: file)
 * Owner + PIN session. Parses the CSV and counts what an import
 * WOULD do — new rows, updates, skips and every error row with its
 * row number — without changing anything.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ module: string }> },
) {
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
    return plan.result;
  });
  return NextResponse.json({ ok: true, ...result });
}
