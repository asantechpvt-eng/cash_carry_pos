// Sticker templates (owner Dec 9, 2026 — "Sticker k templates b
// bnany hn barcode label ka alg page ho jaha templates nzr ayn hmy
// size k hisb sy like 25 by 32 etc or different size k , phr shelf
// stickers b hoty hn , etc baki ap dakho kn kn sy hoty eo sary
// hony chahye" + "Proper soch k sense k sath professional" +
// "Bilkul basics sa e na bna dyna"): the pure catalog behind the
// Sticker Templates page — every sticker type a cash & carry
// actually sticks on products and shelves, at the standard sizes
// label rolls and A4 sheets are sold in. Kept DB-free so the
// catalog, the print maths and the field defaults are unit-tested
// without a browser.
//
// The templates are the DESIGN + SIZE layer only. Barcode codes
// themselves still come from the product (main / pack-unit /
// alternate) or the server mint (lib/retail-barcodes.ts) — this
// module never invents a code.

export type LabelLayout = "barcode" | "shelf" | "tag" | "offer" | "expiry" | "weight" | "mrp" | "shop";
export type LabelGroup =
  | "Barcode Labels"
  | "Shelf Stickers"
  | "Price Tags"
  | "Offer Stickers"
  | "Expiry Stickers"
  | "Weight Stickers"
  | "MRP Stickers"
  | "Shop Name Stickers"
  | "A4 Sheets";

export interface LabelTemplate {
  id: string;
  name: string;
  group: LabelGroup;
  layout: LabelLayout;
  /** Sticker width / height in millimetres — the size printed on
   *  the roll or sheet the shop buys. */
  widthMm: number;
  heightMm: number;
  /** "roll" = thermal roll, one sticker per printed page at exact
   *  mm size. "a4" = grid on an A4 sheet. */
  media: "roll" | "a4";
  /** A4 grid only: stickers across / down one sheet. */
  cols?: number;
  rows?: number;
  /** One plain-English line: what this sticker is for. */
  use: string;
}

export const LABEL_GROUPS: readonly LabelGroup[] = [
  "Barcode Labels",
  "Shelf Stickers",
  "Price Tags",
  "Offer Stickers",
  "Expiry Stickers",
  "Weight Stickers",
  "MRP Stickers",
  "Shop Name Stickers",
  "A4 Sheets",
];

export const LABEL_TEMPLATES: readonly LabelTemplate[] = [
  // --- Barcode labels: thermal roll, one across -----------------
  { id: "roll-25x32", name: "Barcode 25 × 32", group: "Barcode Labels", layout: "barcode", widthMm: 25, heightMm: 32, media: "roll", use: "Small items — the classic cash & carry sticker" },
  { id: "roll-32x25", name: "Barcode 32 × 25", group: "Barcode Labels", layout: "barcode", widthMm: 32, heightMm: 25, media: "roll", use: "Wide small label, name on one line" },
  { id: "roll-38x25", name: "Barcode 38 × 25", group: "Barcode Labels", layout: "barcode", widthMm: 38, heightMm: 25, media: "roll", use: "Everyday product label with price" },
  { id: "roll-40x30", name: "Barcode 40 × 30", group: "Barcode Labels", layout: "barcode", widthMm: 40, heightMm: 30, media: "roll", use: "Roomier label — long names fit" },
  { id: "roll-50x25", name: "Barcode 50 × 25", group: "Barcode Labels", layout: "barcode", widthMm: 50, heightMm: 25, media: "roll", use: "Wide label for bottles and jars" },
  { id: "roll-50x30", name: "Barcode 50 × 30", group: "Barcode Labels", layout: "barcode", widthMm: 50, heightMm: 30, media: "roll", use: "Standard big label with shop name" },
  { id: "roll-56x28", name: "Barcode 56 × 28", group: "Barcode Labels", layout: "barcode", widthMm: 56, heightMm: 28, media: "roll", use: "Classic 2.2\" × 1.1\" label — code, price, name, color" },
  { id: "roll-58x40", name: "Barcode 58 × 40", group: "Barcode Labels", layout: "barcode", widthMm: 58, heightMm: 40, media: "roll", use: "58mm printer roll — packs and cartons" },
  { id: "roll-75x50", name: "Barcode 75 × 50", group: "Barcode Labels", layout: "barcode", widthMm: 75, heightMm: 50, media: "roll", use: "Carton / wholesale pack label" },
  { id: "roll-100x50", name: "Barcode 100 × 50", group: "Barcode Labels", layout: "barcode", widthMm: 100, heightMm: 50, media: "roll", use: "Big carton label, readable from far" },
  { id: "roll-100x75", name: "Barcode 100 × 75", group: "Barcode Labels", layout: "barcode", widthMm: 100, heightMm: 75, media: "roll", use: "Largest carton label with full detail" },
  // --- Shelf stickers: price first, read from the aisle ---------
  { id: "shelf-50x30", name: "Shelf 50 × 30", group: "Shelf Stickers", layout: "shelf", widthMm: 50, heightMm: 30, media: "roll", use: "Shelf edge — big price, small barcode" },
  { id: "shelf-70x40", name: "Shelf 70 × 40", group: "Shelf Stickers", layout: "shelf", widthMm: 70, heightMm: 40, media: "roll", use: "Shelf edge — price readable from the aisle" },
  { id: "shelf-100x30", name: "Shelf Strip 100 × 30", group: "Shelf Stickers", layout: "shelf", widthMm: 100, heightMm: 30, media: "roll", use: "Long shelf strip under a product row" },
  { id: "shelf-100x40", name: "Shelf Price 100 × 40", group: "Shelf Stickers", layout: "shelf", widthMm: 100, heightMm: 40, media: "roll", use: "Big price board for the shelf front" },
  // --- Price tags: garments, loose goods, hang tags -------------
  { id: "tag-40x25", name: "Price Tag 40 × 25", group: "Price Tags", layout: "tag", widthMm: 40, heightMm: 25, media: "roll", use: "Small price tag — price first" },
  { id: "tag-58x40", name: "Price Tag 58 × 40", group: "Price Tags", layout: "tag", widthMm: 58, heightMm: 40, media: "roll", use: "Hang tag with shop name and price" },
  // --- Offer stickers: was / now / save -------------------------
  { id: "offer-50x30", name: "Offer 50 × 30", group: "Offer Stickers", layout: "offer", widthMm: 50, heightMm: 30, media: "roll", use: "Discount sticker — old price struck through" },
  { id: "offer-70x50", name: "Offer 70 × 50", group: "Offer Stickers", layout: "offer", widthMm: 70, heightMm: 50, media: "roll", use: "Big offer sticker for the shelf front" },
  // --- Expiry stickers: date first, near-expiry shelves --------
  { id: "expiry-40x30", name: "Expiry 40 × 30", group: "Expiry Stickers", layout: "expiry", widthMm: 40, heightMm: 30, media: "roll", use: "Item + expiry date big and clear" },
  { id: "expiry-50x30", name: "Expiry 50 × 30", group: "Expiry Stickers", layout: "expiry", widthMm: 50, heightMm: 30, media: "roll", use: "Expiry date with price and barcode" },
  { id: "expiry-58x40", name: "Expiry 58 × 40", group: "Expiry Stickers", layout: "expiry", widthMm: 58, heightMm: 40, media: "roll", use: "Big expiry sticker for cartons" },
  // --- Weight stickers: scale-label sense -----------------------
  { id: "weight-50x30", name: "Weight 50 × 30", group: "Weight Stickers", layout: "weight", widthMm: 50, heightMm: 30, media: "roll", use: "Item + weight + price, loose goods" },
  { id: "weight-58x40", name: "Weight 58 × 40", group: "Weight Stickers", layout: "weight", widthMm: 58, heightMm: 40, media: "roll", use: "Weight and price big, barcode below" },
  { id: "weight-40x30", name: "Weight 40 × 30", group: "Weight Stickers", layout: "weight", widthMm: 40, heightMm: 30, media: "roll", use: "Small weight sticker for packets" },
  // --- MRP stickers: printed MRP prominent ----------------------
  { id: "mrp-40x25", name: "MRP 40 × 25", group: "MRP Stickers", layout: "mrp", widthMm: 40, heightMm: 25, media: "roll", use: "MRP big, our price below" },
  { id: "mrp-50x30", name: "MRP 50 × 30", group: "MRP Stickers", layout: "mrp", widthMm: 50, heightMm: 30, media: "roll", use: "MRP + price + barcode" },
  { id: "mrp-58x40", name: "MRP 58 × 40", group: "MRP Stickers", layout: "mrp", widthMm: 58, heightMm: 40, media: "roll", use: "Big MRP sticker for packs" },
  // --- Shop / branch name stickers: branding --------------------
  { id: "shop-50x25", name: "Shop Name 50 × 25", group: "Shop Name Stickers", layout: "shop", widthMm: 50, heightMm: 25, media: "roll", use: "Shop name branding sticker" },
  { id: "shop-70x40", name: "Shop Name 70 × 40", group: "Shop Name Stickers", layout: "shop", widthMm: 70, heightMm: 40, media: "roll", use: "Big shop / branch name sticker" },
  { id: "shop-100x50", name: "Shop Name 100 × 50", group: "Shop Name Stickers", layout: "shop", widthMm: 100, heightMm: 50, media: "roll", use: "Carton branding with shop name" },
  // --- A4 sheets: normal office printer -------------------------
  { id: "a4-63x34", name: "A4 Sheet 63.5 × 33.9", group: "A4 Sheets", layout: "barcode", widthMm: 63.5, heightMm: 33.9, media: "a4", cols: 3, rows: 7, use: "21 labels per A4 sheet (3 × 7)" },
  { id: "a4-48x25", name: "A4 Sheet 48.5 × 25.4", group: "A4 Sheets", layout: "barcode", widthMm: 48.5, heightMm: 25.4, media: "a4", cols: 4, rows: 10, use: "40 labels per A4 sheet (4 × 10)" },
  { id: "a4-99x38", name: "A4 Sheet 99.1 × 38.1", group: "A4 Sheets", layout: "shelf", widthMm: 99.1, heightMm: 38.1, media: "a4", cols: 2, rows: 7, use: "14 shelf labels per A4 sheet (2 × 7)" },
  { id: "a4-38x21", name: "A4 Sheet 38.1 × 21.2", group: "A4 Sheets", layout: "barcode", widthMm: 38.1, heightMm: 21.2, media: "a4", cols: 5, rows: 13, use: "65 small labels per A4 sheet (5 × 13)" },
];

export function templateById(id: string): LabelTemplate | null {
  return LABEL_TEMPLATES.find((t) => t.id === id) ?? null;
}

/** A shop-measured roll size the catalog does not list. Bounds are
 *  the physical truth of label printers: nothing under 15mm wide
 *  scans reliably, nothing over 110mm fits a desktop roll. */
export function customTemplate(widthMm: number, heightMm: number, layout: LabelLayout): LabelTemplate | null {
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm)) return null;
  if (widthMm < 15 || widthMm > 110 || heightMm < 10 || heightMm > 150) return null;
  const w = Math.round(widthMm * 10) / 10;
  const h = Math.round(heightMm * 10) / 10;
  return {
    id: `custom-${w}x${h}-${layout}`,
    name: `Custom ${w} × ${h}`,
    group: "Barcode Labels",
    layout,
    widthMm: w,
    heightMm: h,
    media: "roll",
    use: "Your own roll size",
  };
}

// --- Fields -------------------------------------------------------

export interface LabelFields {
  shopName: boolean;
  name: boolean;
  price: boolean;
  oldPrice: boolean;
  mrp: boolean;
  weight: boolean;
  expiry: boolean;
  /** Manufacturing date (owner Dec 12, 2026 — stickers must show
   *  MFG): same tick pattern as expiry, prints "MFG <date>". */
  mfg: boolean;
  customText: boolean;
  barcode: boolean;
  codeNumber: boolean;
  sku: boolean;
  /** Candela label fields (owner Dec 9 screenshot): Color is typed
   *  once per print run; Attribute prints the product's own
   *  additional_attribute. Both render only when they have text. */
  color: boolean;
  attribute: boolean;
}

export const LABEL_FIELD_LABELS: readonly { key: keyof LabelFields; label: string }[] = [
  { key: "shopName", label: "Shop name" },
  { key: "name", label: "Item name" },
  { key: "price", label: "Price" },
  { key: "oldPrice", label: "Old price (struck)" },
  { key: "mrp", label: "MRP" },
  { key: "weight", label: "Weight" },
  { key: "expiry", label: "Expiry date" },
  { key: "mfg", label: "Manufacturing date" },
  { key: "customText", label: "Custom text" },
  { key: "barcode", label: "Barcode bars" },
  { key: "codeNumber", label: "Code number" },
  { key: "sku", label: "SKU" },
  { key: "color", label: "Color" },
  { key: "attribute", label: "Product Attribute" },
];

/** Sensible defaults per layout — a shelf sticker leads with the
 *  price, an offer sticker shows the struck old price, a barcode
 *  label keeps the bars big. Tiny stickers drop the shop name. */
export function defaultFields(t: LabelTemplate): LabelFields {
  const tiny = t.widthMm * t.heightMm < 1200;
  switch (t.layout) {
    case "shelf":
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: false, weight: false, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "tag":
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: false, weight: false, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "offer":
      return { shopName: !tiny, name: true, price: true, oldPrice: true, mrp: false, weight: false, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "expiry":
      // Expiry stickers carry MFG too (owner Dec 12, 2026 — the
      // pack prints MFG + EXP together); the MFG renders only when
      // the batch / print run / design has a date.
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: false, weight: false, expiry: true, mfg: true, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "weight":
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: false, weight: true, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "mrp":
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: true, weight: false, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: false, attribute: false };
    case "shop":
      return { shopName: true, name: false, price: false, oldPrice: false, mrp: false, weight: false, expiry: false, mfg: false, customText: true, barcode: false, codeNumber: false, sku: false, color: false, attribute: false };
    default:
      // Candela barcode-label sense: code + price on top, name,
      // color and attribute under the bars — on by default, they
      // print only when the product / print run has the text.
      return { shopName: !tiny, name: true, price: true, oldPrice: false, mrp: false, weight: false, expiry: false, mfg: false, customText: false, barcode: true, codeNumber: true, sku: false, color: true, attribute: true };
  }
}

// --- Print maths --------------------------------------------------

export interface PrintPlan {
  /** Stickers on one printed page (1 for a roll). */
  perPage: number;
  pages: number;
  /** @page size for the print stylesheet. */
  pageWidthMm: number;
  pageHeightMm: number;
}

export function printPlan(t: LabelTemplate, totalLabels: number): PrintPlan {
  const total = Math.max(0, Math.floor(totalLabels));
  if (t.media === "a4") {
    const perPage = (t.cols ?? 1) * (t.rows ?? 1);
    return {
      perPage,
      pages: total === 0 ? 0 : Math.ceil(total / perPage),
      pageWidthMm: 210,
      pageHeightMm: 297,
    };
  }
  return {
    perPage: 1,
    pages: total,
    pageWidthMm: t.widthMm,
    pageHeightMm: t.heightMm,
  };
}

/** A4 sheet margins that centre the grid: leftover paper split
 *  evenly on both sides, so pre-cut sheets line up. */
export function a4Margins(t: LabelTemplate): { xMm: number; yMm: number } {
  const cols = t.cols ?? 1;
  const rows = t.rows ?? 1;
  return {
    xMm: Math.max(0, (210 - cols * t.widthMm) / 2),
    yMm: Math.max(0, (297 - rows * t.heightMm) / 2),
  };
}

/** Preview scale: fit the sticker's true proportions inside a box
 *  of maxW × maxH CSS pixels (96dpi: 1mm ≈ 3.78px), never upscale
 *  a tiny sticker past 2× — it would stop looking like the real
 *  thing. */
export function previewScale(t: LabelTemplate, maxWPx: number, maxHPx: number): number {
  const MM_PX = 96 / 25.4;
  const fit = Math.min(maxWPx / (t.widthMm * MM_PX), maxHPx / (t.heightMm * MM_PX));
  return Math.min(fit, 2);
}


// --- Candela size sense (owner Dec 9 screenshot) ------------------
// Candela shows Width 2.2" Height 1.1" Sheet 1 x 1 No of Barcode: 1.
// Shops buy rolls in both units, so every size shows mm + inches
// and the sheet layout, exactly like that line.

export function mmToInches(mm: number): string {
  return (mm / 25.4).toFixed(1);
}

export function sizeLine(t: LabelTemplate): string {
  return `${t.widthMm} × ${t.heightMm} mm · ${mmToInches(t.widthMm)}" × ${mmToInches(t.heightMm)}"`;
}

export function sheetLine(t: LabelTemplate): string {
  if (t.media === "a4") {
    const cols = t.cols ?? 1;
    const rows = t.rows ?? 1;
    return `Sheet ${cols} × ${rows} · ${cols * rows} labels per sheet`;
  }
  return "Sheet 1 × 1 · 1 label at a time (roll)";
}

/** Candela "Label's Range": print only Row From..Row To of a sheet
 *  (a partly-used sheet keeps its remaining labels). Returns the
 *  blank positions to skip on the first sheet and how many labels
 *  the range holds, or null when the range is not printable. */
export interface LabelRange {
  rowFrom: number;
  rowTo: number;
  totalRows: number;
  blanks: number;
  labels: number;
}

export function labelRange(t: LabelTemplate, rowFrom: number, rowTo: number): LabelRange | null {
  if (t.media !== "a4") return null;
  const cols = t.cols ?? 1;
  const rows = t.rows ?? 1;
  const from = Math.floor(rowFrom);
  const to = Math.floor(rowTo);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  if (from < 1 || to < from || to > rows) return null;
  return {
    rowFrom: from,
    rowTo: to,
    totalRows: to - from + 1,
    blanks: (from - 1) * cols,
    labels: (to - from + 1) * cols,
  };
}

/** Fill a range with the selected stickers in order, repeating the
 *  set when the range is bigger (Candela prints the same product
 *  across the rows) and stopping at the range end when it is
 *  smaller. Empty selection stays empty. */
export function fillRange<T>(items: readonly T[], labels: number): T[] {
  if (items.length === 0 || labels <= 0) return [];
  const out: T[] = [];
  for (let i = 0; i < labels; i++) out.push(items[i % items.length]);
  return out;
}

// --- Own templates (designer) -------------------------------------
// Owner Dec 9: "Or khud sticker bnany ka option b ho" — design
// your own sticker and save it as a named, reusable template.
// The design is validated here (pure) before it is stored
// server-side per tenant (migration 212).

export interface StickerDesign {
  widthMm: number;
  heightMm: number;
  layout: LabelLayout;
  fields: LabelFields;
  /** Field render order, top to bottom. */
  order: (keyof LabelFields)[];
  /** 0.7–1.6 multiplier on every font size. */
  fontScale: number;
  bold: boolean;
  customText: string;
  /** Print-run values saved with the design (owner Dec 9: expiry
   *  tick in the designer showed nothing — the tick had no date
   *  behind it). Expiry is an ISO date (YYYY-MM-DD) or "". MFG is
   *  the same (owner Dec 12, 2026 — the MFG tick had no date). */
  expiry: string;
  mfg: string;
  weight: string;
  color: string;
  attribute: string;
}

export const ALL_FIELD_KEYS: readonly (keyof LabelFields)[] = [
  "shopName", "name", "mrp", "price", "oldPrice", "weight",
  "mfg", "expiry", "customText", "sku", "color", "attribute", "barcode", "codeNumber",
];

export function parseStickerDesign(raw: unknown): StickerDesign | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const layouts: LabelLayout[] = ["barcode", "shelf", "tag", "offer", "expiry", "weight", "mrp", "shop"];
  if (!layouts.includes(d.layout as LabelLayout)) return null;
  const base = customTemplate(Number(d.widthMm), Number(d.heightMm), d.layout as LabelLayout);
  if (!base) return null;
  const rawFields = (d.fields ?? {}) as Record<string, unknown>;
  const fields = {} as LabelFields;
  for (const k of ALL_FIELD_KEYS) fields[k] = rawFields[k] === true;
  const rawOrder = Array.isArray(d.order) ? d.order : [];
  const order = rawOrder.filter(
    (k): k is keyof LabelFields => ALL_FIELD_KEYS.includes(k as keyof LabelFields),
  );
  for (const k of ALL_FIELD_KEYS) if (!order.includes(k)) order.push(k);
  const fontScale = Number(d.fontScale);
  return {
    widthMm: base.widthMm,
    heightMm: base.heightMm,
    layout: d.layout as LabelLayout,
    fields,
    order,
    fontScale: Number.isFinite(fontScale) ? Math.min(1.6, Math.max(0.7, fontScale)) : 1,
    bold: d.bold === true,
    customText: typeof d.customText === "string" ? d.customText.slice(0, 60) : "",
    expiry:
      typeof d.expiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.expiry.trim())
        ? d.expiry.trim()
        : "",
    mfg:
      typeof d.mfg === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.mfg.trim())
        ? d.mfg.trim()
        : "",
    weight: typeof d.weight === "string" ? d.weight.slice(0, 30) : "",
    color: typeof d.color === "string" ? d.color.slice(0, 30) : "",
    attribute: typeof d.attribute === "string" ? d.attribute.slice(0, 60) : "",
  };
}

export function designToTemplate(id: string, name: string, d: StickerDesign): LabelTemplate {
  return {
    id: `own-${id}`,
    name,
    group: "Barcode Labels",
    layout: d.layout,
    widthMm: d.widthMm,
    heightMm: d.heightMm,
    media: "roll",
    use: "Your own template",
  };
}

// --- GRN label printing (owner Dec 9, Nimbus copy) ----------------
// Print Labels straight from a GRN: every received line becomes a
// label entry with copies = received qty (editable on the page),
// in GRN line order, carrying that batch's expiry + MFG (owner
// Dec 12, 2026 — stickers must show MFG). Same product + same
// batch + same expiry + same MFG lines merge; different batches
// stay separate so each sticker shows its own expiry and MFG.

export const MAX_LABEL_COPIES = 5000;

export interface GrnLabelLine {
  product_id: string | null;
  qty: number;
  batch_no?: string | null;
  expiry_date?: string | null;
  mfg_date?: string | null;
}

export interface GrnLabelEntry {
  productId: string;
  copies: number;
  receivedQty: number;
  batchNo: string | null;
  expiryDate: string | null;
  mfgDate: string | null;
}

/** Labels for a received qty: whole stickers, at least one for any
 *  positive receipt (2.5 kg still needs a sticker), capped so a
 *  huge receipt cannot freeze the print page. */
export function labelCopiesForReceivedQty(qty: number): number {
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  return Math.min(MAX_LABEL_COPIES, Math.max(1, Math.round(qty)));
}

export function grnLabelPlan(lines: readonly GrnLabelLine[]): GrnLabelEntry[] {
  const out: GrnLabelEntry[] = [];
  const byKey = new Map<string, GrnLabelEntry>();
  for (const line of lines) {
    if (!line.product_id || !(line.qty > 0)) continue;
    const batchNo = line.batch_no?.trim() ? line.batch_no.trim() : null;
    const expiryDate = line.expiry_date?.trim() ? line.expiry_date.trim().slice(0, 10) : null;
    const mfgDate = line.mfg_date?.trim() ? line.mfg_date.trim().slice(0, 10) : null;
    const key = `${line.product_id}|${batchNo ?? ""}|${expiryDate ?? ""}|${mfgDate ?? ""}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.receivedQty += line.qty;
      existing.copies = labelCopiesForReceivedQty(existing.receivedQty);
    } else {
      const entry: GrnLabelEntry = {
        productId: line.product_id,
        copies: labelCopiesForReceivedQty(line.qty),
        receivedQty: line.qty,
        batchNo,
        expiryDate,
        mfgDate,
      };
      byKey.set(key, entry);
      out.push(entry);
    }
  }
  return out;
}

/** "2027-12-31" -> "31 Dec 2027" for the sticker; anything else
 *  passes through unchanged (never invent a date). */
export function formatLabelExpiry(iso: string | null | undefined): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return iso.trim();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[Number(m[2]) - 1];
  if (!month) return iso.trim();
  return `${Number(m[3])} ${month} ${m[1]}`;
}
