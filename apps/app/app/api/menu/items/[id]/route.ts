import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseItemBody } from "@/lib/item-payload";
import { fetchItemDetail, replaceChildren } from "@/lib/item-store";
import { desiMenuFlagsInContext } from "@/lib/desi-menu-server";
import { deleteUploadedPhoto } from "@/lib/media";
import {
  PhotoSuggestError,
  resolveSuggestedPhoto,
  type ResolvedSuggestion,
} from "@/lib/photo-suggest";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid item id");
  const detail = await withTenant(session.tenantId, async (client) =>
    fetchItemDetail(client, id, await desiMenuFlagsInContext(client)),
  );
  if (!detail) return notFound("Item not found");
  return NextResponse.json({ item: detail });
}

// PUT is a full replace (same body shape as POST): variants and addon
// group attachments are replaced wholesale when provided.
export async function PUT(req: Request, { params }: Ctx) {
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // Desi menu fields (043): business type + feature state decide
  // whether kitchenSection / isSignature are honoured or stripped —
  // resolved server-side before the parse (see lib/desi-menu-server).
  const desi = await withTenant(session.tenantId, (client) =>
    desiMenuFlagsInContext(client),
  );
  const parsed = parseItemBody(body, true, desi);
  if ("error" in parsed) return badRequest(parsed.error);

  // "Suggest image" pick: download + verify + store BEFORE any write —
  // a failed download fails the whole save loudly and leaves the item
  // (and its current photo) exactly as it was.
  let suggested: ResolvedSuggestion | null = null;
  if (parsed.suggested_photo_id) {
    try {
      suggested = await resolveSuggestedPhoto(
        session.tenantId,
        parsed.suggested_photo_id,
      );
      parsed.image_url = suggested.publicPath;
    } catch (err) {
      if (err instanceof PhotoSuggestError) return badRequest(err.userMessage);
      throw err;
    }
  }

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const prev = await client.query(
        "SELECT image_url FROM menu_items WHERE id = $1",
        [id],
      );
      if (prev.rowCount === 0) return null;
      const previousUrl = prev.rows[0].image_url as string | null;
      // Desi columns are written ONLY under their flags — with both
      // off this UPDATE is the original statement, byte for byte, and
      // any stored desi values survive a non-desi write untouched.
      const desiSets: string[] = [];
      const desiVals: unknown[] = [];
      if (desi.kitchenSections) {
        desiVals.push(parsed.kitchen_section);
        desiSets.push(`kitchen_section = $${11 + desiVals.length}`);
      }
      if (desi.signature) {
        desiVals.push(parsed.is_signature);
        desiSets.push(`is_signature = $${11 + desiVals.length}`);
      }
      const res = await client.query(
        `UPDATE menu_items SET
           category_id = $1, name = $2, name_ur = $3, description = $4, sku = $5,
           price_paisa = $6, tax_profile_id = $7, is_available = $8,
           sort_order = $9, image_url = $10, prep_minutes = $11${desiSets.length ? `, ${desiSets.join(", ")}` : ""}, updated_at = now()
         WHERE id = $${12 + desiVals.length} RETURNING id`,
        [
          parsed.category_id,
          parsed.name,
          parsed.name_ur,
          parsed.description,
          parsed.sku,
          parsed.price_paisa,
          parsed.tax_profile_id,
          parsed.is_available,
          parsed.sort_order,
          parsed.image_url,
          parsed.prep_minutes,
          ...desiVals,
          id,
        ],
      );
      if (res.rowCount === 0) return null;
      await replaceChildren(client, session.tenantId, id, parsed);
      await audit(client, session, "menu.item.update", "menu_item", id, {
        name: parsed.name,
        price_paisa: parsed.price_paisa,
      });
      if (suggested) {
        await audit(client, session, "menu.photo_suggested", "menu_item", id, {
          provider: suggested.photo.provider,
          source: suggested.photo.source,
          photographer: suggested.photo.photographer,
          source_url: suggested.photo.pageUrl,
          image_url: suggested.photo.fullUrl,
          stored_as: suggested.publicPath,
        });
      }
      return { previousUrl, detail: await fetchItemDetail(client, id, desi) };
    });
    if (!outcome) {
      if (suggested) await deleteUploadedPhoto(suggested.publicPath);
      return notFound("Item not found");
    }
    // The stored photo was replaced — remove the previous uploaded file
    // (no-op when it was an external URL or the same path).
    if (suggested && outcome.previousUrl && outcome.previousUrl !== suggested.publicPath) {
      await deleteUploadedPhoto(outcome.previousUrl);
    }
    return NextResponse.json({ item: outcome.detail });
  } catch (err) {
    if (suggested) await deleteUploadedPhoto(suggested.publicPath);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid item id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM menu_items WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "menu.item.delete", "menu_item", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Item not found");
  return NextResponse.json({ ok: true });
}
