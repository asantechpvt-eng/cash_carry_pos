import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  MAX_PHOTO_BYTES,
  deleteUploadedPhoto,
  sniffPhoto,
  storePhoto,
} from "@/lib/media";
import { fetchProductDetail } from "@/lib/retail-product-store";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/retail/products/:id/image — multipart form-data with a
// "file" field. The retail counterpart of POST
// /api/menu/items/:id/image, reusing that route's exact media pipeline
// (lib/media.ts): the photo is stored on the media volume under the
// tenant's namespace and products.photo_url is pointed at the public
// /api/media/<tenant>/<file> path; a previous uploaded photo is
// removed. Same limits as menu photos — 2 MB maximum, JPG / PNG /
// WebP identified by magic bytes (sniffPhoto), never by client name.
// External image URLs are NOT set here — they go through the product
// create/update body (photoUrl). Gated exactly like the other catalog
// writes: requireFeature("retail_catalog") (which runs the 035
// business-type gate first) + owner/supervisor.
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");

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
      "SELECT photo_url FROM products WHERE id = $1",
      [id],
    );
    if (res.rowCount === 0) return null; // sentinel: product does not exist
    return { previousUrl: res.rows[0].photo_url as string | null };
  });
  if (prepared === null) return notFound("Product not found");
  const previousUrl = prepared.previousUrl;

  const publicPath = await storePhoto(session.tenantId, buf, kind.ext);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        "UPDATE products SET photo_url = $1, updated_at = now() WHERE id = $2 RETURNING id",
        [publicPath, id],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "retail.product.photo", "product", id, {
        photo_url: publicPath,
      });
      return fetchProductDetail(client, id);
    });
    if (!detail) {
      await deleteUploadedPhoto(publicPath);
      return notFound("Product not found");
    }
    if (previousUrl && previousUrl !== publicPath) {
      await deleteUploadedPhoto(previousUrl);
    }
    return NextResponse.json({ product: detail });
  } catch (err) {
    await deleteUploadedPhoto(publicPath);
    throw err;
  }
}

// DELETE /api/retail/products/:id/image — remove the product's photo
// entirely (deletes the uploaded file when the photo was an upload),
// mirroring DELETE /api/menu/items/:id/image.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");

  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT photo_url FROM products WHERE id = $1",
      [id],
    );
    if (res.rowCount === 0) return null;
    const previousUrl = res.rows[0].photo_url as string | null;
    await client.query(
      "UPDATE products SET photo_url = NULL, updated_at = now() WHERE id = $1",
      [id],
    );
    await audit(client, session, "retail.product.photo.remove", "product", id);
    return { previousUrl, detail: await fetchProductDetail(client, id) };
  });
  if (!result) return notFound("Product not found");
  await deleteUploadedPhoto(result.previousUrl);
  return NextResponse.json({ product: result.detail });
}
