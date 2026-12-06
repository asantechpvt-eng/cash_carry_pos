import { NextResponse } from "next/server";
import { badRequest, requireRole, requireSession, unauthorized } from "@/lib/api";
import { isModuleName, type ModuleName } from "@/lib/module-csv";
import type { SessionClaims } from "@/lib/auth";

/** Every backup/module endpoint is owner-only behind a PIN session. */
export async function ownerGate(): Promise<
  { session: SessionClaims } | { response: NextResponse }
> {
  const session = await requireSession();
  if (!session) return { response: unauthorized() };
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return { response: denied };
  return { session };
}

export function moduleFromParam(raw: string): ModuleName | null {
  return isModuleName(raw) ? raw : null;
}

export const MAX_CSV_BYTES = 8 * 1024 * 1024;

export async function readCsvUpload(
  req: Request,
): Promise<{ text: string } | { response: NextResponse }> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return { response: badRequest("Expected a file upload") };
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return { response: badRequest("Choose a CSV file first") };
  }
  if (file.size > MAX_CSV_BYTES) {
    return {
      response: badRequest("That file is too large for a module CSV (8 MB max)"),
    };
  }
  const text = await file.text();
  if (!text.trim()) {
    return { response: badRequest("The file is empty") };
  }
  return { text };
}

/** A CSV download with the UTF-8 BOM so Excel reads names correctly. */
export function csvDownload(csv: string, filename: string): NextResponse {
  return new NextResponse("\uFEFF" + csv.replace(/^\uFEFF/, ""), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}
