import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { fetchItemDetail } from "@/lib/item-store";
import { desiMenuFlagsInContext } from "@/lib/desi-menu-server";
import {
  MAX_PHOTO_BYTES,
  deleteUploadedPhoto,
  sniffPhoto,
  storePhoto,
} from "@/lib/media";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/menu/items/:id/image — multipart form-data with a "file" field.
// The photo is stored on the media volume under the tenant's namespace and
// menu_items.image_url is pointed at it; a previous uploaded photo is
// removed. External image URLs are NOT set here — they go through the
// item create/update body (imageUrl).
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid item id");

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return badRequest("Attach the photo as form field \"file\"");
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return badRequest("Photo is too large — maximum 2 MB");
  }
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_PHOTO_BYTES) {
    return badRequest("Photo is too large — maximum 2 MB");
  }
  const kind = sniffPhoto(buf);
  if (!kind) {
    return badRequest("Photo must be a JPG, PNG or WebP image");
  }

  const prepared = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT image_url FROM menu_items WHERE id = $1",
      [id],
    );
    if (res.rowCount === 0) return null; // sentinel: item does not exist
    return { previousUrl: res.rows[0].image_url as string | null };
  });
  if (prepared === null) return notFound("Item not found");
  const previousUrl = prepared.previousUrl;

  const publicPath = await storePhoto(session.tenantId, buf, kind.ext);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        "UPDATE menu_items SET image_url = $1, updated_at = now() WHERE id = $2 RETURNING id",
        [publicPath, id],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "menu.item.photo", "menu_item", id, {
        image_url: publicPath,
      });
      return fetchItemDetail(client, id, await desiMenuFlagsInContext(client));
    });
    if (!detail) {
      await deleteUploadedPhoto(publicPath);
      return notFound("Item not found");
    }
    if (previousUrl && previousUrl !== publicPath) {
      await deleteUploadedPhoto(previousUrl);
    }
    return NextResponse.json({ item: detail });
  } catch (err) {
    await deleteUploadedPhoto(publicPath);
    throw err;
  }
}

// DELETE /api/menu/items/:id/image — remove the item's photo entirely
// (deletes the uploaded file when the photo was an upload).
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid item id");

  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT image_url FROM menu_items WHERE id = $1",
      [id],
    );
    if (res.rowCount === 0) return null;
    const previousUrl = res.rows[0].image_url as string | null;
    await client.query(
      "UPDATE menu_items SET image_url = NULL, updated_at = now() WHERE id = $1",
      [id],
    );
    await audit(client, session, "menu.item.photo.remove", "menu_item", id);
    return {
      previousUrl,
      detail: await fetchItemDetail(client, id, await desiMenuFlagsInContext(client)),
    };
  });
  if (!result) return notFound("Item not found");
  await deleteUploadedPhoto(result.previousUrl);
  return NextResponse.json({ item: result.detail });
}
