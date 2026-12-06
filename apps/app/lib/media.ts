// Uploaded menu-item photos: files live on the app's persistent media
// volume (MEDIA_DIR, a Docker named volume in compose), namespaced per
// tenant:  <MEDIA_DIR>/<tenant_id>/<random-uuid>.<ext>
// menu_items.image_url stores the public path /api/media/<tenant>/<file>
// for uploads, or a full external http(s) URL when the tenant links one.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // ~2 MB

export const MEDIA_ROOT =
  process.env.MEDIA_DIR ?? path.join(process.cwd(), "uploads");

export type PhotoKind = { ext: "jpg" | "png" | "webp"; type: string };

/** Identify an image by its magic bytes — never trust the client name. */
export function sniffPhoto(buf: Buffer): PhotoKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", type: "image/jpeg" };
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: "png", type: "image/png" };
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { ext: "webp", type: "image/webp" };
  }
  return null;
}

export const PHOTO_FILE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/** Store a photo for a tenant; returns the public /api/media path. */
export async function storePhoto(
  tenantId: string,
  buf: Buffer,
  ext: PhotoKind["ext"],
): Promise<string> {
  const dir = path.join(MEDIA_ROOT, tenantId);
  await mkdir(dir, { recursive: true });
  const file = `${randomUUID()}.${ext}`;
  await writeFile(path.join(dir, file), buf);
  return `/api/media/${tenantId}/${file}`;
}

/** Parse one of OUR uploaded-photo paths; null for external URLs/null. */
export function uploadedPhotoParts(
  imageUrl: string | null | undefined,
): { tenantId: string; file: string } | null {
  if (!imageUrl || !imageUrl.startsWith("/api/media/")) return null;
  const rest = imageUrl.slice("/api/media/".length);
  const [tenantId, file] = rest.split("/");
  if (!tenantId || !file || !PHOTO_FILE_RE.test(file)) return null;
  return { tenantId, file };
}

/** Best-effort delete of an uploaded photo file (no-op for external URLs). */
export async function deleteUploadedPhoto(
  imageUrl: string | null | undefined,
): Promise<void> {
  const parts = uploadedPhotoParts(imageUrl);
  if (!parts) return;
  await unlink(path.join(MEDIA_ROOT, parts.tenantId, parts.file)).catch(
    () => undefined,
  );
}

export async function readUploadedPhoto(
  tenantId: string,
  file: string,
): Promise<Buffer | null> {
  if (!PHOTO_FILE_RE.test(file)) return null;
  try {
    return await readFile(path.join(MEDIA_ROOT, tenantId, file));
  } catch {
    return null;
  }
}
