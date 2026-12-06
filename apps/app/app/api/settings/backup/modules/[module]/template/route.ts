import { NextResponse } from "next/server";
import { moduleTemplateCsv } from "@/lib/module-csv";
import { csvDownload, moduleFromParam, ownerGate } from "../../shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/settings/backup/modules/[module]/template
 * Owner + PIN session. A blank CSV with the module's headings and
 * one example row to copy.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ module: string }> },
) {
  const module = moduleFromParam((await params).module);
  if (!module) return NextResponse.json({ error: "Unknown module" }, { status: 404 });
  const gate = await ownerGate();
  if ("response" in gate) return gate.response;
  return csvDownload(moduleTemplateCsv(module), `asantech-${module}-template.csv`);
}
