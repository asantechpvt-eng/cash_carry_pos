// Shared parsing of menu-item request bodies (POST create / PUT replace).
// Prices may arrive as rupees (`price`) or integer paisa (`pricePaisa`).

import { isUuid, optBool, optInt, optString, reqString } from "@/lib/api";
import { priceToPaisa, rupeesToPaisa, asPaisa } from "@/lib/money";
import {
  KITCHEN_SECTIONS,
  parseKitchenSection,
  type KitchenSection,
} from "@/lib/desi-menu";

/**
 * Which desi menu fields (043) this parse may honour — the caller
 * (the item routes) resolves the tenant's business type + feature
 * state server-side (lib/desi-menu-server.ts) and passes the result
 * in. A field whose flag is off is STRIPPED: whatever the body says,
 * the parsed value is the inert default (null / false) and the route
 * does not write the column at all, so a non-desi tenant's behaviour
 * is exactly what it was before 043.
 */
export interface DesiFieldFlags {
  kitchenSections?: boolean;
  signature?: boolean;
}

export interface VariantInput {
  name: string;
  price_paisa: number | null;
  price_delta_paisa: number;
  sort_order: number;
}

export interface ItemInput {
  name: string;
  name_ur: string | null;
  description: string | null;
  image_url: string | null;
  sku: string | null;
  category_id: string | null;
  tax_profile_id: string | null;
  price_paisa: number;
  prep_minutes: number | null;
  // Desi menu fields (043): only ever non-default when the caller's
  // DesiFieldFlags allowed them (desi_restaurant + feature on).
  kitchen_section: KitchenSection | null;
  is_signature: boolean;
  is_available: boolean;
  sort_order: number;
  // "Suggest image" pick (lib/photo-suggest.ts): an opaque id minted by
  // GET /api/menu/photo-suggest. When present, the route downloads that
  // photo server-side and it replaces image_url wholesale.
  suggested_photo_id: string | null;
  variants: VariantInput[] | undefined; // undefined = not provided (PUT keeps)
  addon_group_ids: string[] | undefined;
}

function parseVariant(raw: unknown): VariantInput | string {
  if (!raw || typeof raw !== "object") return "Each variant must be an object";
  const v = raw as Record<string, unknown>;
  const name = reqString(v.name, 120);
  if (!name) return "Each variant needs a name";

  let price: number | null = null;
  if (v.price !== undefined && v.price !== null) {
    price = rupeesToPaisa(v.price);
    if (price === null) return `Variant "${name}": invalid price`;
  } else if (v.pricePaisa !== undefined && v.pricePaisa !== null) {
    price = asPaisa(v.pricePaisa);
    if (price === null) return `Variant "${name}": invalid pricePaisa`;
  }
  let delta = 0;
  if (v.priceDeltaPaisa !== undefined && v.priceDeltaPaisa !== null) {
    const d = optInt(v.priceDeltaPaisa, 0, -100_000_000, 100_000_000);
    if (d === null) return `Variant "${name}": priceDeltaPaisa must be an integer`;
    delta = d;
  }
  const sort = optInt(v.sortOrder, 0, -10000, 10000);
  if (sort === null) return `Variant "${name}": invalid sortOrder`;
  return { name, price_paisa: price, price_delta_paisa: delta, sort_order: sort };
}

export function parseItemBody(
  body: Record<string, unknown>,
  partial: boolean,
  desi: DesiFieldFlags = {},
): ItemInput | { error: string } {
  const name = reqString(body.name);
  if (!name) return { error: "Item name is required" };

  // Urdu name (schema 018): optional, trimmed; blank/absent clears it.
  const nameUr = optString(body.nameUr, 120);
  if (nameUr === undefined) {
    return { error: "nameUr must be a string of at most 120 characters" };
  }

  const price = priceToPaisa(body);
  if (price === null) {
    return {
      error:
        "Provide exactly one of price (rupees, e.g. \"380.50\") or pricePaisa (integer)",
    };
  }

  const description = optString(body.description, 1000);
  if (description === undefined) return { error: "description must be a string" };

  // imageUrl: null/blank clears the photo. Otherwise it must be an
  // external http(s) URL or one of our own uploaded-photo paths
  // (/api/media/<tenant>/<file>) — never an arbitrary local path.
  let imageUrl: string | null = null;
  if (body.imageUrl !== undefined && body.imageUrl !== null && body.imageUrl !== "") {
    if (typeof body.imageUrl !== "string" || body.imageUrl.length > 2000) {
      return { error: "imageUrl must be a string of at most 2000 characters" };
    }
    const candidate = body.imageUrl.trim();
    if (candidate.startsWith("/api/media/")) {
      imageUrl = candidate;
    } else {
      try {
        const u = new URL(candidate);
        if (u.protocol !== "http:" && u.protocol !== "https:") {
          return { error: "imageUrl must be an http(s) URL or an uploaded photo" };
        }
        imageUrl = candidate;
      } catch {
        return { error: "imageUrl must be an http(s) URL or an uploaded photo" };
      }
    }
  }
  // suggestedPhotoId: absent/null/blank = no suggestion. A malformed id
  // is a loud error, never silently ignored (the save would otherwise
  // drop the photo the user picked).
  let suggestedPhotoId: string | null = null;
  if (
    body.suggestedPhotoId !== undefined &&
    body.suggestedPhotoId !== null &&
    body.suggestedPhotoId !== ""
  ) {
    if (!isUuid(body.suggestedPhotoId)) {
      return { error: "suggestedPhotoId must be a photo suggestion id or null" };
    }
    suggestedPhotoId = body.suggestedPhotoId;
  }
  const sku = optString(body.sku, 64);
  if (sku === undefined) return { error: "sku must be a string" };

  const categoryId = body.categoryId ?? null;
  if (categoryId !== null && !isUuid(categoryId)) {
    return { error: "categoryId must be a category id or null" };
  }
  const taxProfileId = body.taxProfileId ?? null;
  if (taxProfileId !== null && !isUuid(taxProfileId)) {
    return { error: "taxProfileId must be a tax profile id or null" };
  }

  // Prep time (schema 032): optional whole minutes shown as the till
  // card's clock chip. Absent/null/blank = not set (no chip); a present
  // value must be an integer 1–600 — the same bound the DB CHECK holds.
  let prepMinutes: number | null = null;
  if (
    body.prepMinutes !== undefined &&
    body.prepMinutes !== null &&
    body.prepMinutes !== ""
  ) {
    const p = optInt(body.prepMinutes, -1, 1, 600);
    if (p === null || p === -1) {
      return { error: "prepMinutes must be a whole number of minutes (1–600) or blank" };
    }
    prepMinutes = p;
  }

  // Desi menu fields (schema 043): kitchenSection is validated
  // against the shared allowed list (lib/desi-menu.ts) — an unknown
  // value is a loud 400, never silently stored — but ONLY when the
  // tenant may use the field at all; otherwise it is stripped to
  // null without even being looked at. isSignature follows the same
  // rule (a non-boolean value under an enabled flag is an error; a
  // stripped one is simply false).
  let kitchenSection: KitchenSection | null = null;
  if (desi.kitchenSections) {
    const parsedSection = parseKitchenSection(body.kitchenSection);
    if (!parsedSection.ok) {
      return {
        error: `kitchenSection must be one of: ${KITCHEN_SECTIONS.join(", ")} (or blank for unset)`,
      };
    }
    kitchenSection = parsedSection.value;
  }
  let isSignature = false;
  if (desi.signature && body.isSignature !== undefined) {
    const sig = optBool(body.isSignature);
    if (sig === undefined) return { error: "isSignature must be a boolean" };
    isSignature = sig;
  }

  const isAvailable = partial
    ? (optBool(body.isAvailable) ?? true)
    : (optBool(body.isAvailable) ?? true);
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return { error: "sortOrder must be an integer" };

  let variants: VariantInput[] | undefined;
  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants)) return { error: "variants must be an array" };
    variants = [];
    const seen = new Set<string>();
    for (const raw of body.variants) {
      const parsed = parseVariant(raw);
      if (typeof parsed === "string") return { error: parsed };
      const key = parsed.name.toLowerCase();
      if (seen.has(key)) return { error: `Duplicate variant name "${parsed.name}"` };
      seen.add(key);
      variants.push(parsed);
    }
  } else if (!partial) {
    variants = [];
  }

  let addonGroupIds: string[] | undefined;
  if (body.addonGroupIds !== undefined) {
    if (!Array.isArray(body.addonGroupIds)) {
      return { error: "addonGroupIds must be an array of ids" };
    }
    addonGroupIds = [];
    for (const g of body.addonGroupIds) {
      if (!isUuid(g)) return { error: "addonGroupIds must be addon group ids" };
      if (!addonGroupIds.includes(g)) addonGroupIds.push(g);
    }
  } else if (!partial) {
    addonGroupIds = [];
  }

  return {
    name,
    name_ur: nameUr,
    description,
    image_url: imageUrl,
    sku,
    category_id: categoryId,
    tax_profile_id: taxProfileId,
    price_paisa: price,
    prep_minutes: prepMinutes,
    kitchen_section: kitchenSection,
    is_signature: isSignature,
    is_available: isAvailable,
    sort_order: sortOrder,
    variants,
    addon_group_ids: addonGroupIds,
    suggested_photo_id: suggestedPhotoId,
  };
}
