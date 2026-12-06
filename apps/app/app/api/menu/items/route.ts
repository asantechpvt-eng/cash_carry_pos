import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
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

// GET /api/menu/items — items with variants and attached addon groups.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const items = await withTenant(session.tenantId, async (client) => {
    // Desi menu fields (043): resolved once for the whole list —
    // non-desi tenants get the flags off and a byte-identical list.
    const desi = await desiMenuFlagsInContext(client);
    const res = await client.query(
      "SELECT id FROM menu_items ORDER BY sort_order, name",
    );
    const out = [];
    for (const row of res.rows) {
      out.push(await fetchItemDetail(client, row.id, desi));
    }
    return out;
  });
  return NextResponse.json({ items });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // Desi menu fields (043): the tenant's business type + feature
  // state decide whether kitchenSection / isSignature are honoured
  // (validated + written) or stripped — resolved server-side before
  // the parse, which enforces the per-field rule.
  const desi = await withTenant(session.tenantId, (client) =>
    desiMenuFlagsInContext(client),
  );
  const parsed = parseItemBody(body, false, desi);
  if ("error" in parsed) return badRequest(parsed.error);

  // "Suggest image" pick: download + verify + store the chosen stock
  // photo BEFORE any write — a failed download fails the whole save
  // loudly (the item is never created with a missing/broken photo).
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
    const detail = await withTenant(session.tenantId, async (client) => {
      // Desi columns ride along ONLY under their flags — with both
      // off this is the original INSERT, byte for byte.
      const extraCols =
        (desi.kitchenSections ? ", kitchen_section" : "") +
        (desi.signature ? ", is_signature" : "");
      const extraVals = [
        ...(desi.kitchenSections ? [parsed.kitchen_section] : []),
        ...(desi.signature ? [parsed.is_signature] : []),
      ];
      const extraPlaceholders = extraVals.map((_, i) => `,$${13 + i}`).join("");
      const res = await client.query(
        `INSERT INTO menu_items
           (tenant_id, category_id, name, name_ur, description, image_url, sku, price_paisa, prep_minutes, tax_profile_id, is_available, sort_order${extraCols})
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12${extraPlaceholders}) RETURNING id`,
        [
          session.tenantId,
          parsed.category_id,
          parsed.name,
          parsed.name_ur,
          parsed.description,
          parsed.image_url,
          parsed.sku,
          parsed.price_paisa,
          parsed.prep_minutes,
          parsed.tax_profile_id,
          parsed.is_available,
          parsed.sort_order,
          ...extraVals,
        ],
      );
      const itemId = res.rows[0].id as string;
      await replaceChildren(client, session.tenantId, itemId, parsed);
      await audit(client, session, "menu.item.create", "menu_item", itemId, {
        name: parsed.name,
        price_paisa: parsed.price_paisa,
      });
      if (suggested) {
        await audit(client, session, "menu.photo_suggested", "menu_item", itemId, {
          provider: suggested.photo.provider,
          source: suggested.photo.source,
          photographer: suggested.photo.photographer,
          source_url: suggested.photo.pageUrl,
          image_url: suggested.photo.fullUrl,
          stored_as: suggested.publicPath,
        });
      }
      return fetchItemDetail(client, itemId, desi);
    });
    return NextResponse.json({ item: detail }, { status: 201 });
  } catch (err) {
    // The item write failed after the suggested photo was stored —
    // remove the orphaned file (same pattern as the photo upload route).
    if (suggested) await deleteUploadedPhoto(suggested.publicPath);
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
