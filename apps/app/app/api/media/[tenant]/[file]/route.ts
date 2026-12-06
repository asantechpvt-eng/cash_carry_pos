import { NextResponse } from "next/server";
import { isUuid } from "@/lib/api";
import { readUploadedPhoto } from "@/lib/media";

type Ctx = { params: Promise<{ tenant: string; file: string }> };

const TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

// GET /api/media/:tenant/:file — serves an uploaded menu photo. The
// filename is an unguessable random UUID (see lib/media.ts) and menu
// photos are presentational, so this read route is intentionally public;
// the strict filename pattern also makes path traversal impossible.
export async function GET(_req: Request, { params }: Ctx) {
  const { tenant, file } = await params;
  if (!isUuid(tenant)) return new NextResponse("Not found", { status: 404 });
  const buf = await readUploadedPhoto(tenant, file);
  if (!buf) return new NextResponse("Not found", { status: 404 });
  const ext = file.split(".").pop() ?? "";
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "content-type": TYPES[ext] ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
