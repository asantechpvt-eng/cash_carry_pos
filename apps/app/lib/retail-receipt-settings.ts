// Retail receipt customisation settings — pure helpers (092,
// Xona parity Phase 6).
// tenant_settings is a FIXED-COLUMN table, so the receipt settings
// are real columns:
//   retail_receipt_thank_you_note text  (NULL = default note)
//   retail_receipt_qr_title        text  (NULL = "Scan to Pay")
//   retail_receipt_qr_image_url    text  (NULL = no QR section)
//   retail_receipt_shop_name      text  (193; NULL = the tenant's
//     Business Name — when set, the slip prints this name small
//     at the top instead, and tenants.name is untouched)
// The LOGO is deliberately not a column here: the receipt renders
// the tenant's existing receipt_logo_url (027, Invoice Studio) —
// one logo store for the whole tenant, no second copy.
// Defaults preserve current receipt behaviour for tenants that
// never open the setting: the same thank-you line as today, no QR
// section, no logo unless one was already uploaded.
// Client-safe (no server imports).

export const DEFAULT_THANK_YOU_NOTE = "Thank you for shopping with us.";
export const DEFAULT_QR_TITLE = "Scan to Pay";

/** A saved value longer than this is refused by the PATCH parser. */
export const MAX_THANK_YOU_NOTE_LENGTH = 200;
export const MAX_QR_TITLE_LENGTH = 60;
export const MAX_QR_IMAGE_URL_LENGTH = 500;
export const MAX_SHOP_NAME_LENGTH = 80;

/** The resolved receipt settings a receipt render consumes. */
export interface RetailReceiptSettings {
  /** (193) The name printed at the top of the slip; null = the
   *  tenant's Business Name (tenants.name) at today's size. */
  shopName: string | null;
  /** The tenant's logo (existing receipt_logo_url, 027); null = none. */
  logoUrl: string | null;
  /** Always a non-empty line: the saved note, or the default. */
  thankYouNote: string;
  /** Always a non-empty title: the saved title, or "Scan to Pay". */
  qrTitle: string;
  /** The uploaded QR image; null = no QR section on the receipt. */
  qrImageUrl: string | null;
}

export interface RetailReceiptSettingsRow {
  receipt_logo_url?: string | null;
  retail_receipt_thank_you_note?: string | null;
  retail_receipt_qr_title?: string | null;
  retail_receipt_qr_image_url?: string | null;
  retail_receipt_shop_name?: string | null;
}

function textOr(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

/** A QR image URL is either one of our uploaded-media paths
 *  (/api/media/<tenant>/<uuid>.<ext>) or a full external http(s)
 *  URL. Anything else is treated as unset — the receipt never
 *  renders an arbitrary string as an image source. */
export function isValidQrImageUrl(value: string): boolean {
  return (
    value.startsWith("/api/media/") ||
    value.startsWith("https://") ||
    value.startsWith("http://")
  );
}

export function resolveRetailReceiptSettings(
  row: RetailReceiptSettingsRow | null | undefined,
): RetailReceiptSettings {
  const qrImageUrl = textOr(row?.retail_receipt_qr_image_url);
  return {
    shopName: textOr(row?.retail_receipt_shop_name),
    logoUrl: textOr(row?.receipt_logo_url),
    thankYouNote:
      textOr(row?.retail_receipt_thank_you_note) ?? DEFAULT_THANK_YOU_NOTE,
    qrTitle: textOr(row?.retail_receipt_qr_title) ?? DEFAULT_QR_TITLE,
    qrImageUrl:
      qrImageUrl !== null && isValidQrImageUrl(qrImageUrl) ? qrImageUrl : null,
  };
}

export interface RetailReceiptPatch {
  retail_receipt_thank_you_note?: string | null;
  retail_receipt_qr_title?: string | null;
  retail_receipt_qr_image_url?: string | null;
  retail_receipt_shop_name?: string | null;
}

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

function parseTextField(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
  key: keyof RetailReceiptPatch,
  maxLength: number,
  patch: RetailReceiptPatch,
): { error?: string } {
  const { present, value } = pick(body, snake, camel);
  if (!present) return {};
  if (value !== null && typeof value !== "string") {
    return { error: `${snake} must be a string` };
  }
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length > maxLength) {
    return { error: `${snake} must be at most ${maxLength} characters` };
  }
  // An empty string clears back to NULL (the default applies).
  (patch as Record<string, unknown>)[key] = trimmed.length > 0 ? trimmed : null;
  return {};
}

/** Parse a PATCH body: snake_case column names or their camelCase
 *  spellings. A field sent as null (or an empty string) clears it;
 *  an absent field keeps the stored value. The QR image URL is
 *  normally written by the QR upload route, not by hand — but a
 *  PATCH may set it too, and then it must be a media path or an
 *  http(s) URL, never an arbitrary string. */
export function parseRetailReceiptPatch(
  body: Record<string, unknown>,
): { patch: RetailReceiptPatch } | { error: string } {
  const patch: RetailReceiptPatch = {};
  const note = parseTextField(
    body,
    "retail_receipt_thank_you_note",
    "retailReceiptThankYouNote",
    "retail_receipt_thank_you_note",
    MAX_THANK_YOU_NOTE_LENGTH,
    patch,
  );
  if (note.error) return { error: note.error };
  const title = parseTextField(
    body,
    "retail_receipt_qr_title",
    "retailReceiptQrTitle",
    "retail_receipt_qr_title",
    MAX_QR_TITLE_LENGTH,
    patch,
  );
  if (title.error) return { error: title.error };
  const shopName = parseTextField(
    body,
    "retail_receipt_shop_name",
    "retailReceiptShopName",
    "retail_receipt_shop_name",
    MAX_SHOP_NAME_LENGTH,
    patch,
  );
  if (shopName.error) return { error: shopName.error };
  const { present, value } = pick(body, "retail_receipt_qr_image_url", "retailReceiptQrImageUrl");
  if (present) {
    if (value !== null && typeof value !== "string") {
      return { error: "retail_receipt_qr_image_url must be a string" };
    }
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed.length > MAX_QR_IMAGE_URL_LENGTH) {
      return { error: `retail_receipt_qr_image_url must be at most ${MAX_QR_IMAGE_URL_LENGTH} characters` };
    }
    if (trimmed.length > 0 && !isValidQrImageUrl(trimmed)) {
      return { error: "retail_receipt_qr_image_url must be an uploaded image (/api/media/…) or an http(s) URL" };
    }
    patch.retail_receipt_qr_image_url = trimmed.length > 0 ? trimmed : null;
  }
  return { patch };
}

export function retailReceiptPatchIsEmpty(patch: RetailReceiptPatch): boolean {
  return Object.keys(patch).length === 0;
}
