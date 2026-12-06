// Table QR cards — the pure pieces shared by the settings screens
// (and the verification script): the URLs a printed card encodes and
// the card's data shape. Rendering lives in the components; NOTHING
// here touches the DOM, a database, or a QR web service — codes are
// generated locally with the `qrcode` package at render time, so the
// whole feature works on a till with no internet.

export type QrCardTemplate = "portrait" | "square";

export const QR_CARD_TEMPLATES: { id: QrCardTemplate; label: string; hint: string }[] = [
  {
    id: "portrait",
    label: "Portrait placard",
    hint: "Tall table-tent card — stands in a menu holder or acrylic stand",
  },
  {
    id: "square",
    label: "Square card",
    hint: "Compact square — counter, wall, or laminated on the table",
  },
];

/** The public storefront URL a generic (no-table) card encodes. */
export function storefrontUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/store/${slug}`;
}

/** The URL a table card encodes: the same public storefront with the
 *  table's stable id attached. The storefront resolves the id
 *  against live tables — renamed tables keep working, deleted ones
 *  degrade to ordinary ordering (see lib/storefront.ts). */
export function tableStorefrontUrl(origin: string, slug: string, tableId: string): string {
  return `${storefrontUrl(origin, slug)}?table=${encodeURIComponent(tableId)}`;
}

export interface QrCardData {
  /** Stable key for lists/printing (table id, or "generic:<branchId>"). */
  key: string;
  kind: "table" | "generic";
  url: string;
  /** Table name for table cards ("T1"); null for the generic card. */
  tableName: string | null;
  /** Floor/zone name when the table sits on one; shown as a sub-line. */
  floorName: string | null;
  /** Branch the card belongs to (named on the card so staff place it
   *  at the right branch; the storefront itself is per-tenant). */
  branchName: string;
}
