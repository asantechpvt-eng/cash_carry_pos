"use client";

// Sticker Templates (owner Dec 9, 2026 — "Sticker k templates b
// bnany hn barcode label ka alg page ho jaha templates nzr ayn hmy
// size k hisb sy like 25 by 32 etc or different size k , phr shelf
// stickers b hoty hn , etc baki ap dakho kn kn sy hoty eo sary
// hony chahye" + "Proper soch k sense k sath professional" +
// "Bilkul basics sa e na bna dyna"): a separate page with every
// sticker type at its standard size — thermal barcode rolls,
// shelf stickers, price tags, offer stickers, A4 sheets, custom
// roll size. Pick a template (previewed at true proportions),
// pick products + copies, toggle fields, print at exact mm size.
//
// Codes come from the product (main / pack-unit / alternate) or
// the server mint for barcodeless products — the same generate
// endpoint the product screen uses, never a second code system.
// The old Barcode Labels page (GRN sequence printing) stays as is.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { encodeCode128B } from "@/lib/barcode-code128";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "@/lib/retail-schemes";
import {
  LABEL_FIELD_LABELS,
  LABEL_GROUPS,
  LABEL_TEMPLATES,
  a4Margins,
  checkStickerFit,
  columnsOfDesign,
  customTemplate,
  defaultFields,
  moveField,
  newStickerDesign,
  previewScale,
  printPlan,
  setColumnCount,
  setColumnWidth,
  templateById,
  designToTemplate,
  fillRange,
  formatLabelExpiry,
  grnLabelPlan,
  MAX_LABEL_COPIES,
  labelRange,
  parseStickerDesign,
  sheetLine,
  sizeLine,
  type FieldAlign,
  type FieldStyle,
  type LabelFields,
  type LabelLayout,
  type LabelTemplate,
  type StickerDesign,
  type StickerFitTexts,
} from "@/lib/retail-label-templates";
import BarcodeSvg from "../../../components/BarcodeSvg";
import {
  ProductPager,
  fetchProductsByIds,
  usePagedProducts,
} from "../../components/usePagedProducts";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
} from "../../../components/ui";
import { demoShopName } from "@/lib/demo-mode";

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  retail_price_paisa: number;
  is_active: boolean;
  no_barcode_print?: boolean;
  not_for_discount?: boolean;
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  units?: { barcode: string | null }[];
  alt_barcodes?: { barcode: string }[];
  additional_attribute?: string | null;
}

interface StickerData {
  /** Batch expiry from the GRN line (already formatted). */
  expiry?: string;
  /** Batch manufacturing date from the GRN line (already
   *  formatted; owner Dec 12, 2026 — stickers must show MFG). */
  mfg?: string;
  name: string;
  sku: string;
  code: string;
  attribute: string;
  pricePaisa: number;
  oldPricePaisa: number | null;
  mrpPaisa: number;
}

function netPricePaisa(p: ProductRow): number {
  return p.not_for_discount === true
    ? p.retail_price_paisa
    : netUnitPriceAfterDefaultDiscount(
        p.retail_price_paisa,
        defaultDiscountValueFromPayload(p.default_discount),
      );
}

function stickerData(p: ProductRow, code: string, expiryDate?: string | null, mfgDate?: string | null): StickerData {
  const net = netPricePaisa(p);
  return {
    expiry: expiryDate ? formatLabelExpiry(expiryDate) : undefined,
    mfg: mfgDate ? formatLabelExpiry(mfgDate) : undefined,
    name: p.name,
    sku: p.sku,
    code,
    attribute: (p.additional_attribute ?? "").trim(),
    pricePaisa: net,
    oldPricePaisa: net < p.retail_price_paisa ? p.retail_price_paisa : null,
    mrpPaisa: p.retail_price_paisa,
  };
}

function printableCodes(p: ProductRow): string[] {
  const codes: string[] = [];
  if (p.barcode) codes.push(p.barcode);
  for (const u of p.units ?? []) {
    if (u.barcode && !codes.includes(u.barcode)) codes.push(u.barcode);
  }
  for (const a of p.alt_barcodes ?? []) {
    if (!codes.includes(a.barcode)) codes.push(a.barcode);
  }
  return codes;
}

const SAMPLE: StickerData = {
  // Sample expiry so ticking Expiry date in the designer/gallery
  // shows the EXP line at once (owner Dec 9: tick showed nothing).
  expiry: "31 Dec 2027",
  // Sample MFG the same way (owner Dec 12: the MFG tick showed
  // nothing) — ticking Manufacturing date shows MFG at once.
  mfg: "12 Dec 2026",
  name: "Tapal Danedar 950g",
  sku: "8961103602015",
  code: "8961103602015",
  attribute: "Halal certified",
  pricePaisa: 145000,
  oldPricePaisa: 160000,
  mrpPaisa: 160000,
};

interface PrintExtras {
  expiry: string;
  /** Manufacturing date typed once per print run (owner Dec 12,
   *  2026 — same pattern as the expiry print input). */
  mfg: string;
  weight: string;
  customText: string;
  /** Candela Color field — typed once per print run (the product
   *  record has no color column; never fake one). */
  color: string;
  /** Fallback Product Attribute for products with none saved. */
  attribute: string;
}

interface OwnTemplate {
  id: string;
  name: string;
  design: StickerDesign;
}

/** Drag-and-drop handlers for the designer canvas: the sticker
 *  itself is the canvas — a field is dragged by its wrapper and
 *  dropped on another field (insert before it) or on a column
 *  (append at the end). The print area never passes `drag`, so
 *  what prints is the same sticker with no handles. */
export interface StickerDragHandlers {
  selectedKey: keyof LabelFields | null;
  dropTarget: { col: number; index: number } | null;
  onSelectField: (key: keyof LabelFields) => void;
  onFieldDragStart: (key: keyof LabelFields) => void;
  onFieldDragOver: (col: number, index: number) => void;
  onFieldDrop: (col: number, index: number) => void;
  onColumnDragOver: (col: number) => void;
  onColumnDrop: (col: number) => void;
  onDragEnd: () => void;
}

/** One sticker at exact mm size. Font sizes ride the sticker
 *  height so a 25×32 and a 100×75 both read correctly.
 *
 *  Every field is a node in a list: the list is ordered by the
 *  design's order (single column) or grouped into the design's
 *  columns (2–3 columns), so the designer canvas, the page
 *  preview and the printed sticker are the same render — what
 *  you see is what prints. Per-field style (size / bold /
 *  alignment / space above / below) rides on the node; the
 *  wrapper only carries the spacing so print and preview stay
 *  identical. */
function Sticker({
  t,
  data,
  fields,
  shopName,
  extras,
  design,
  drag,
}: {
  t: LabelTemplate;
  data: StickerData;
  fields: LabelFields;
  shopName: string;
  extras?: PrintExtras;
  design?: StickerDesign | null;
  drag?: StickerDragHandlers;
}) {
  const h = t.heightMm;
  const fs = design?.fontScale ?? 1;
  const boldCls = design?.bold ? "font-black" : "";
  const nameMm = Math.max(1.9, h * 0.085) * fs;
  const priceMm =
    (t.layout === "shelf" || t.layout === "offer" || t.layout === "mrp" || t.layout === "weight"
      ? Math.max(3.4, h * 0.21)
      : t.layout === "tag"
        ? Math.max(3, h * 0.19)
        : Math.max(2.6, h * 0.13)) * fs;
  const smallMm = Math.max(1.6, h * 0.065) * fs;
  const barsMm = Math.max(5, h * (t.layout === "barcode" ? 0.34 : 0.22));
  let encodable = true;
  try {
    encodeCode128B(data.code);
  } catch {
    encodable = false;
  }
  const save =
    data.oldPricePaisa !== null && data.oldPricePaisa > data.pricePaisa
      ? data.oldPricePaisa - data.pricePaisa
      : null;
  // Per-field style (owner Dec 12, 2026 — fully customizable):
  // size multiplies the field's base size, bold overrides the
  // class weight, alignment moves the text (or the row).
  const styleFor = (k: keyof LabelFields): FieldStyle | undefined =>
    design?.fieldStyle?.[k];
  const sizeFor = (k: keyof LabelFields, baseMm: number) =>
    baseMm * (styleFor(k)?.fontScale ?? 1);
  const boldFor = (k: keyof LabelFields): number | undefined => {
    const b = styleFor(k)?.bold;
    return b === true ? 800 : b === false ? 400 : undefined;
  };
  const alignFor = (k: keyof LabelFields): FieldAlign | undefined =>
    styleFor(k)?.align;
  const padMm = design?.paddingMm ?? 0;

  interface FieldNode {
    key: keyof LabelFields;
    node: React.ReactNode;
  }
  const nodes: FieldNode[] = [];
  if (fields.shopName && shopName) {
    nodes.push({
      key: "shopName",
      node: (
        <p
          className="w-full font-black uppercase leading-tight tracking-wide"
          style={{
            fontSize: `${sizeFor("shopName", t.layout === "shop" ? Math.max(4, h * 0.24) * fs : smallMm)}mm`,
            fontWeight: boldFor("shopName"),
            textAlign: alignFor("shopName"),
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {shopName}
        </p>
      ),
    });
  }
  if (fields.name) {
    nodes.push({
      key: "name",
      node: (
        <p
          className="w-full font-semibold leading-tight"
          style={{
            fontSize: `${sizeFor("name", nameMm)}mm`,
            fontWeight: boldFor("name"),
            textAlign: alignFor("name"),
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {data.name}
        </p>
      ),
    });
  }
  if (fields.price) {
    nodes.push({
      key: "price",
      node: (
        <p
          className="font-black leading-none"
          style={{ fontSize: `${sizeFor("price", priceMm)}mm`, fontWeight: boldFor("price"), textAlign: alignFor("price") }}
        >
          {formatPaisa(data.pricePaisa)}
        </p>
      ),
    });
  }
  if (fields.oldPrice && data.oldPricePaisa !== null) {
    nodes.push({
      key: "oldPrice",
      node: (
        <p
          className="leading-none"
          style={{ fontSize: `${sizeFor("oldPrice", Math.max(2, h * 0.085))}mm`, fontWeight: boldFor("oldPrice"), textAlign: alignFor("oldPrice") }}
        >
          <span className="line-through">{formatPaisa(data.oldPricePaisa)}</span>
          {save !== null && (
            <span className="ml-1 font-bold text-red-600">SAVE {formatPaisa(save)}</span>
          )}
        </p>
      ),
    });
  }
  if (fields.mrp) {
    nodes.push({
      key: "mrp",
      node: (
        <p
          className="font-black leading-none"
          style={{ fontSize: `${sizeFor("mrp", priceMm)}mm`, fontWeight: boldFor("mrp"), textAlign: alignFor("mrp") }}
        >
          <span style={{ fontSize: `${smallMm * 1.2}mm` }}>MRP </span>
          {formatPaisa(data.mrpPaisa)}
        </p>
      ),
    });
  }
  if (fields.weight && (extras?.weight?.trim() || design?.weight?.trim())) {
    nodes.push({
      key: "weight",
      node: (
        <p
          className={`leading-none ${boldCls || "font-bold"}`}
          style={{ fontSize: `${sizeFor("weight", Math.max(2.6, h * 0.14) * fs)}mm`, fontWeight: boldFor("weight"), textAlign: alignFor("weight") }}
        >
          {extras?.weight?.trim() || design?.weight?.trim()}
        </p>
      ),
    });
  }
  if (fields.mfg && (data.mfg || extras?.mfg || design?.mfg)) {
    nodes.push({
      key: "mfg",
      node: (
        <p
          className="rounded-sm border border-black px-1 font-black uppercase leading-tight"
          style={{ fontSize: `${sizeFor("mfg", Math.max(2.4, h * 0.12) * fs)}mm`, fontWeight: boldFor("mfg"), textAlign: alignFor("mfg") }}
        >
          MFG {data.mfg || formatLabelExpiry(extras?.mfg || design?.mfg)}
        </p>
      ),
    });
  }
  if (fields.expiry && (data.expiry || extras?.expiry || design?.expiry)) {
    nodes.push({
      key: "expiry",
      node: (
        <p
          className="rounded-sm border border-black px-1 font-black uppercase leading-tight"
          style={{ fontSize: `${sizeFor("expiry", Math.max(2.4, h * 0.12) * fs)}mm`, fontWeight: boldFor("expiry"), textAlign: alignFor("expiry") }}
        >
          EXP {data.expiry || formatLabelExpiry(extras?.expiry || design?.expiry)}
        </p>
      ),
    });
  }
  if (fields.customText && (design?.customText || extras?.customText)) {
    nodes.push({
      key: "customText",
      node: (
        <p
          className={`leading-tight ${boldCls}`}
          style={{ fontSize: `${sizeFor("customText", Math.max(2, h * 0.09) * fs)}mm`, fontWeight: boldFor("customText"), textAlign: alignFor("customText") }}
        >
          {design?.customText || extras?.customText}
        </p>
      ),
    });
  }
  if (fields.sku) {
    nodes.push({
      key: "sku",
      node: (
        <p
          className="leading-none text-neutral-600"
          style={{ fontSize: `${sizeFor("sku", smallMm)}mm`, fontWeight: boldFor("sku"), textAlign: alignFor("sku") }}
        >
          SKU {data.sku}
        </p>
      ),
    });
  }
  if (
    (fields.color && (extras?.color?.trim() || design?.color?.trim())) ||
    (fields.attribute && (data.attribute || extras?.attribute?.trim() || design?.attribute?.trim()))
  ) {
    // Color and Product Attribute share one row (attribute left,
    // color right) — they drag as one field, keyed "color".
    const al = alignFor("color");
    nodes.push({
      key: "color",
      node: (
        <p
          className="flex w-full items-baseline gap-1 leading-tight"
          style={{
            fontSize: `${sizeFor("color", smallMm)}mm`,
            fontWeight: boldFor("color"),
            justifyContent:
              al === "center" ? "center" : al === "right" ? "flex-end" : "space-between",
          }}
        >
          <span className="min-w-0 truncate text-left">
            {fields.attribute ? data.attribute || extras?.attribute?.trim() || design?.attribute?.trim() || "" : ""}
          </span>
          {fields.color && (extras?.color?.trim() || design?.color?.trim()) ? (
            <span className="shrink-0 font-bold">{extras?.color?.trim() || design?.color?.trim()}</span>
          ) : null}
        </p>
      ),
    });
  }
  if (fields.barcode) {
    nodes.push({
      key: "barcode",
      node: (
        <div aria-hidden="true" className="flex w-full items-stretch" style={{ height: `${barsMm}mm` }}>
          {encodable ? (
            <BarcodeSvg value={data.code} height={28} moduleWidth={1} showValue={false} fluid />
          ) : (
            <span className="flex items-center justify-center text-neutral-500" style={{ fontSize: `${smallMm}mm` }}>
              Type the code below
            </span>
          )}
        </div>
      ),
    });
  }
  if (fields.codeNumber) {
    nodes.push({
      key: "codeNumber",
      node: (
        <p
          className="leading-none"
          style={{ fontSize: `${sizeFor("codeNumber", smallMm)}mm`, fontWeight: boldFor("codeNumber"), textAlign: alignFor("codeNumber"), letterSpacing: "0.12em" }}
        >
          {data.code}
        </p>
      ),
    });
  }

  // Order the nodes by the design, then group into columns.
  // Built-ins (no design) keep their fixed order.
  const ordered = design
    ? [...nodes].sort(
        (a, b) => design.order.indexOf(a.key) - design.order.indexOf(b.key),
      )
    : nodes;
  const multiCol = !!design && (design.columns ?? 1) > 1;
  const colKeys: (keyof LabelFields)[][] = multiCol
    ? columnsOfDesign(design)
    : [ordered.map((n) => n.key)];
  const byKey = new Map(ordered.map((n) => [n.key, n.node]));
  // The Offer badge is not a field — it stays pinned at the top
  // of the first column.
  const offerBadge =
    t.layout === "offer" ? (
      <p
        className="rounded-sm bg-red-600 px-1 font-black uppercase leading-tight text-white"
        style={{ fontSize: `${Math.max(2.2, h * 0.1)}mm` }}
      >
        Offer
      </p>
    ) : null;

  const wrapField = (key: keyof LabelFields, col: number, index: number) => {
    const st = styleFor(key);
    const isDrop =
      drag?.dropTarget?.col === col && drag?.dropTarget?.index === index;
    const isSelected = drag?.selectedKey === key;
    return (
      <div key={key} style={{ width: "100%" }}>
        {isDrop && (
          <div
            aria-hidden="true"
            style={{ height: "1mm", background: "#10b981", borderRadius: "0.5mm", marginBottom: "0.5mm" }}
          />
        )}
        <div
          data-field-key={key}
          data-drop-col={drag ? col : undefined}
          data-drop-index={drag ? index : undefined}
          draggable={!!drag}
          onDragStart={
            drag
              ? (e) => {
                  e.dataTransfer.setData("text/plain", key);
                  e.dataTransfer.effectAllowed = "move";
                  drag.onFieldDragStart(key);
                }
              : undefined
          }
          onDragOver={
            drag
              ? (e) => {
                  e.preventDefault();
                  // Do not let the event bubble to the column: the
                  // column would overwrite this field target with
                  // "append at the end of the column".
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "move";
                  drag.onFieldDragOver(col, index);
                }
              : undefined
          }
          onDrop={
            drag
              ? (e) => {
                  e.preventDefault();
                  // Same: the column's drop would re-move the field
                  // to the end of the column after this drop lands.
                  e.stopPropagation();
                  drag.onFieldDrop(col, index);
                }
              : undefined
          }
          onDragEnd={drag?.onDragEnd}
          onClick={drag ? () => drag.onSelectField(key) : undefined}
          role={drag ? "button" : undefined}
          aria-label={drag ? `Drag ${key} to move it` : undefined}
          style={{
            width: "100%",
            marginTop: st?.gapAboveMm ? `${st.gapAboveMm}mm` : undefined,
            marginBottom: st?.gapBelowMm ? `${st.gapBelowMm}mm` : undefined,
            cursor: drag ? "grab" : undefined,
            outline: isSelected
              ? "0.5mm solid #10b981"
              : isDrop
                ? "0.5mm dashed #10b981"
                : undefined,
            outlineOffset: "0.3mm",
            borderRadius: "0.5mm",
          }}
        >
          {byKey.get(key)}
        </div>
      </div>
    );
  };

  const colCount = colKeys.length;
  return (
    <div
      className="retail-sticker flex flex-col items-center justify-between overflow-hidden bg-white text-center text-black"
      style={{
        width: `${t.widthMm}mm`,
        height: `${t.heightMm}mm`,
        padding: `${Math.max(0.8, h * 0.035) + padMm}mm ${Math.max(1, t.widthMm * 0.04) + padMm}mm`,
        border: "0.25mm solid #bbb",
        borderRadius: "1.2mm",
        boxSizing: "border-box",
      }}
    >
      {multiCol ? (
        <div
          className="flex w-full flex-1 items-stretch"
          style={{ columnGap: "1.5mm", minHeight: 0 }}
        >
          {colKeys.map((keys, ci) => {
            const isColDrop =
              drag?.dropTarget?.col === ci && drag.dropTarget.index === keys.length;
            return (
              <div
                key={ci}
                data-column={ci}
                onDragOver={
                  drag
                    ? (e) => {
                        e.preventDefault();
                        drag.onColumnDragOver(ci);
                      }
                    : undefined
                }
                onDrop={
                  drag
                    ? (e) => {
                        e.preventDefault();
                        drag.onColumnDrop(ci);
                      }
                    : undefined
                }
                className="flex min-w-0 flex-col justify-between"
                style={{
                  flexGrow: design!.colWidths[ci] ?? Math.round(100 / colCount),
                  flexShrink: 1,
                  flexBasis: 0,
                  outline: isColDrop ? "0.5mm dashed #10b981" : undefined,
                  outlineOffset: "0.3mm",
                  borderRadius: "0.5mm",
                }}
              >
                {ci === 0 && offerBadge}
                {keys.map((key, i) => wrapField(key, ci, i))}
                {keys.length === 0 && drag && (
                  <p className="text-center text-neutral-400" style={{ fontSize: `${smallMm}mm` }}>
                    Drop a field here
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <>
          {offerBadge}
          {ordered.map((n) => wrapField(n.key, 0, ordered.findIndex((x) => x.key === n.key)))}
        </>
      )}
    </div>
  );
}

/** Gallery card preview: true proportions, scaled to the card.
 *  An own template passes its design so the gallery shows the
 *  custom layout, not the built-in default. */
function TemplatePreview({
  t,
  shopName,
  fields,
  design,
}: {
  t: LabelTemplate;
  shopName: string;
  fields?: LabelFields;
  design?: StickerDesign | null;
}) {
  const scale = previewScale(t, 190, 118);
  const MM_PX = 96 / 25.4;
  return (
    <div
      className="flex items-center justify-center overflow-hidden rounded-lg bg-inset/50"
      style={{ height: 132 }}
      aria-hidden="true"
    >
      <div
        style={{
          width: t.widthMm * MM_PX * scale,
          height: t.heightMm * MM_PX * scale,
          position: "relative",
          flexShrink: 0,
        }}
      >
        <div style={{ transform: `scale(${scale})`, transformOrigin: "top left", position: "absolute" }}>
          <Sticker t={t} data={SAMPLE} fields={fields ?? defaultFields(t)} shopName={shopName} extras={{ expiry: "", mfg: "", weight: "1 kg", customText: "Thank you for shopping", color: "Red", attribute: "" }} design={design ?? null} />
        </div>
      </div>
    </div>
  );
}

const STORAGE_KEY = "asantech.sticker-templates.v1";

export default function StickerTemplatesApp() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shopName, setShopName] = useState("");
  const [template, setTemplate] = useState<LabelTemplate>(
    () => templateById("roll-38x25") ?? LABEL_TEMPLATES[0],
  );
  const [fields, setFields] = useState<LabelFields>(() =>
    defaultFields(templateById("roll-38x25") ?? LABEL_TEMPLATES[0]),
  );
  const [customW, setCustomW] = useState("45");
  const [customH, setCustomH] = useState("35");
  const [customLayout, setCustomLayout] = useState<LabelLayout>("barcode");

  const paged = usePagedProducts<ProductRow>({}, setError);
  const products = paged.loaded ? paged.rows : null;
  interface SelEntry {
    product: ProductRow;
    copies: number;
    /** GRN batch facts when loaded from a GRN (owner Dec 9). */
    expiryDate?: string | null;
    /** GRN batch MFG (owner Dec 12, 2026). */
    mfgDate?: string | null;
    batchNo?: string | null;
    receivedQty?: number;
  }
  const [selected, setSelected] = useState<Map<string, SelEntry>>(new Map());
  const [grnInfo, setGrnInfo] = useState<{
    id: string; grn_no: string; supplier_name: string; status: string;
  } | null>(null);
  const [grnLoading, setGrnLoading] = useState(false);
  const [codeByProduct, setCodeByProduct] = useState<Map<string, string>>(new Map());
  const [minting, setMinting] = useState<string | null>(null);
  const [extras, setExtras] = useState<PrintExtras>({
    expiry: "",
    mfg: "",
    weight: "1 kg",
    customText: "Thank you for shopping",
    color: "",
    attribute: "",
  });
  const [ownTemplates, setOwnTemplates] = useState<OwnTemplate[]>([]);
  const [activeDesign, setActiveDesign] = useState<StickerDesign | null>(null);
  const [designerOpen, setDesignerOpen] = useState(false);
  const [designName, setDesignName] = useState("");
  const [design, setDesign] = useState<StickerDesign>(() =>
    newStickerDesign(templateById("roll-50x30")!),
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  // Drag-and-drop designer (owner Dec 12, 2026 — fully
  // customizable): dragKey is the field being dragged, dropTarget
  // is where it would land (column + position), selectedField is
  // the field whose size / bold / alignment / spacing is edited.
  const [dragKey, setDragKey] = useState<keyof LabelFields | null>(null);
  const [dropTarget, setDropTarget] = useState<{ col: number; index: number } | null>(null);
  const [selectedField, setSelectedField] = useState<keyof LabelFields | null>(null);

  /** Where a field sits in the design's columns (for the field
   *  list rows and the canvas drop targets). */
  const designCols = useMemo(() => columnsOfDesign(design), [design]);
  const fieldPlace = useMemo(() => {
    const map = new Map<keyof LabelFields, { col: number; index: number }>();
    designCols.forEach((list, col) => {
      list.forEach((key, index) => map.set(key, { col, index }));
    });
    return map;
  }, [designCols]);

  /** Sample text the fit check measures against (the preview's
   *  own sample values, so the warning matches the canvas). */
  const fitTexts: StickerFitTexts = useMemo(
    () => ({
      shopName: demoShopName(shopName || "Alkareem Cash and Carry"),
      name: SAMPLE.name,
      code: SAMPLE.code,
      weight: design.weight || "1 kg",
      customText: design.customText || "Thank you for shopping",
      color: design.color || "Red",
      attribute: design.attribute || SAMPLE.attribute,
    }),
    [shopName, design.weight, design.customText, design.color, design.attribute],
  );
  const designFit = useMemo(() => checkStickerFit(design, fitTexts), [design, fitTexts]);

  function dropField(col: number, index: number) {
    if (!dragKey) return;
    const key = dragKey;
    setDesign((d) => {
      // Dropping a field that is ticked off turns it on — it
      // lands on the sticker, so it must show.
      const ticked =
        d.fields[key] || (key === "attribute" ? d.fields.color : false)
          ? d
          : { ...d, fields: { ...d.fields, [key]: true } };
      return moveField(ticked, key, col, index);
    });
    setDragKey(null);
    setDropTarget(null);
  }

  const dragHandlers: StickerDragHandlers = {
    selectedKey: selectedField,
    dropTarget,
    onSelectField: (key) => setSelectedField(key),
    onFieldDragStart: (key) => {
      setDragKey(key);
      setSelectedField(key);
    },
    onFieldDragOver: (col, index) => setDropTarget({ col, index }),
    onFieldDrop: (col, index) => dropField(col, index),
    onColumnDragOver: (col) => {
      const len = designCols[col]?.length ?? 0;
      setDropTarget({ col, index: len });
    },
    onColumnDrop: (col) => {
      const len = designCols[col]?.length ?? 0;
      dropField(col, len);
    },
    onDragEnd: () => {
      setDragKey(null);
      setDropTarget(null);
    },
  };

  function setFieldStyle(key: keyof LabelFields, patch: Partial<FieldStyle>) {
    setDesign((d) => {
      const next = { ...(d.fieldStyle[key] ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete next[k as keyof FieldStyle];
        else (next as Record<string, unknown>)[k] = v;
      }
      const fieldStyle = { ...d.fieldStyle };
      if (Object.keys(next).length === 0) delete fieldStyle[key];
      else fieldStyle[key] = next;
      return { ...d, fieldStyle };
    });
  }

  /** Start the designer from the selected template (built-in or
   *  own): its size, style and default fields, one column — the
   *  built-in itself is never changed, the copy is saved as a
   *  new My Template. */
  function customizeSelectedTemplate() {
    setDesign(newStickerDesign(template));
    setDesignName("");
    setEditingId(null);
    setSelectedField(null);
    setDesignerOpen(true);
  }
  // Candela printing options (owner Dec 9 screenshot): Label's
  // Range vs No. of Labels, No. of Copies, Print Preview tick.
  const [printMode, setPrintMode] = useState<"labels" | "range">("labels");
  const [rowFrom, setRowFrom] = useState("1");
  const [rowTo, setRowTo] = useState("1");
  const [copiesEach, setCopiesEach] = useState("1");
  const [showPreview, setShowPreview] = useState(true);
  const [focusProduct, setFocusProduct] = useState<ProductRow | null>(null);
  const [savingDesign, setSavingDesign] = useState(false);

  async function loadOwnTemplates() {
    try {
      const res = await apiGet<{ templates: { id: string; name: string; design: unknown }[] }>(
        "/api/retail/label-templates",
      );
      setOwnTemplates(
        res.templates
          .map((t) => {
            const d = parseStickerDesign(t.design);
            return d ? { id: t.id, name: t.name, design: d } : null;
          })
          .filter((t): t is OwnTemplate => t !== null),
      );
    } catch {
      // Own templates are an extra — built-ins still work.
    }
  }

  useEffect(() => {
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.tenant?.name) setShopName(d.tenant.name);
      })
      .catch(() => {});
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as {
          template?: LabelTemplate;
          fields?: LabelFields;
        };
        if (saved.template?.id) {
          const known = templateById(saved.template.id) ?? saved.template;
          setTemplate(known);
          if (saved.fields) setFields(saved.fields);
        }
      }
    } catch {
      // A broken saved choice never blocks the page.
    }
    void loadOwnTemplates();
    // Product-first entry (Candela: Product Definition -> Barcode
    // Labels): ?product=<id> pre-loads that product, header shows
    // Product Code / Product Name like Candela.
    try {
      const pid = new URLSearchParams(window.location.search).get("product");
      if (pid) {
        apiGet<{ products: ProductRow[] }>(
          `/api/retail/products?light=1&ids=${encodeURIComponent(pid)}`,
        )
          .then((res) => {
            const prod = res.products?.[0];
            if (prod) {
              setFocusProduct(prod);
              setSelected(new Map([[prod.id, { product: prod, copies: 1 }]]));
            }
          })
          .catch(() => {});
      }
    } catch {
      // A bad product link never blocks the page.
    }
    // GRN entry (owner Dec 9, Nimbus copy): ?grn=<id> pre-loads
    // every received line, copies = received qty, batch expiry on
    // the sticker, GRN line order. Template/fields stay the last
    // used ones, so it is Print Labels -> Print. MFG loads the
    // same way (owner Dec 12, 2026).
    try {
      const gid = new URLSearchParams(window.location.search).get("grn");
      if (gid) {
        setGrnLoading(true);
        apiGet<{
          grn: {
            id: string; grn_no: string; supplier_name: string; status: string;
            items: { product_id: string | null; qty: number; batch_no: string | null; expiry_date: string | null; mfg_date: string | null }[];
          };
        }>(`/api/retail/grns/${encodeURIComponent(gid)}`)
          .then(async (res) => {
            const plan = grnLabelPlan(res.grn.items ?? []);
            const prods = await fetchProductsByIds<ProductRow>(
              [...new Set(plan.map((e) => e.productId))],
            );
            const byId = new Map(prods.map((pr) => [pr.id, pr]));
            const next = new Map<string, SelEntry>();
            let anyExpiry = false;
            let anyMfg = false;
            plan.forEach((e, i) => {
              const product = byId.get(e.productId);
              if (!product) return;
              if (e.expiryDate) anyExpiry = true;
              if (e.mfgDate) anyMfg = true;
              next.set(`grn-${i}-${e.productId}`, {
                product,
                copies: e.copies,
                expiryDate: e.expiryDate,
                mfgDate: e.mfgDate,
                batchNo: e.batchNo,
                receivedQty: e.receivedQty,
              });
            });
            setSelected(next);
            setGrnInfo({
              id: res.grn.id, grn_no: res.grn.grn_no,
              supplier_name: res.grn.supplier_name, status: res.grn.status,
            });
            if (anyExpiry) setFields((f) => ({ ...f, expiry: true }));
            if (anyMfg) setFields((f) => ({ ...f, mfg: true }));
            if (next.size === 0) {
              setError("This GRN has no items to print labels for — select products below.");
            }
          })
          .catch(() => setError("That GRN could not be loaded — select products below."))
          .finally(() => setGrnLoading(false));
      }
    } catch {
      // A bad GRN link never blocks the page.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ template, fields }));
    } catch {
      // Storage full/blocked — printing still works.
    }
  }, [template, fields]);

  function pickTemplate(t: LabelTemplate) {
    setTemplate(t);
    setFields(defaultFields(t));
    setActiveDesign(null);
  }

  function pickOwnTemplate(own: OwnTemplate) {
    setTemplate(designToTemplate(own.id, own.name, own.design));
    setFields(own.design.fields);
    setActiveDesign(own.design);
    // Saved design values fill the print inputs, so what was
    // designed (expiry/MFG/weight/color) is what prints.
    setExtras((e) => ({
      ...e,
      customText: own.design.customText || e.customText,
      expiry: own.design.expiry || e.expiry,
      mfg: own.design.mfg || e.mfg,
      weight: own.design.weight || e.weight,
      color: own.design.color || e.color,
      attribute: own.design.attribute || e.attribute,
    }));
  }

  async function saveDesign() {
    const name = designName.trim();
    if (!name) {
      setError("Give your template a name first.");
      return;
    }
    setSavingDesign(true);
    setError(null);
    try {
      if (editingId) {
        await fetch("/api/retail/label-templates", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: editingId, name, design }),
        }).then((r) => {
          if (!r.ok) throw new Error("save failed");
        });
      } else {
        await apiPost("/api/retail/label-templates", { name, design });
      }
      await loadOwnTemplates();
      setNotice(`Template "${name}" saved — it is in My Templates below.`);
      setDesignerOpen(false);
      setEditingId(null);
      setDesignName("");
    } catch {
      setError("Template could not be saved. Owner or supervisor login is needed.");
    } finally {
      setSavingDesign(false);
    }
  }

  async function deleteOwnTemplate(own: OwnTemplate) {
    try {
      const r = await fetch("/api/retail/label-templates", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: own.id }),
      });
      if (!r.ok) throw new Error("delete failed");
      await loadOwnTemplates();
      setNotice(`Template "${own.name}" deleted.`);
    } catch {
      setError("Template could not be deleted. Owner or supervisor login is needed.");
    }
  }

  function moveOrder(key: keyof LabelFields, dir: -1 | 1) {
    setDesign((d) => {
      const cols = columnsOfDesign(d);
      for (let ci = 0; ci < cols.length; ci++) {
        const i = cols[ci].indexOf(key === "attribute" ? "color" : key);
        if (i < 0) continue;
        return moveField(d, key, ci, i + dir);
      }
      return d;
    });
  }

  function setCopies(product: ProductRow, copies: number) {
    setSelected((cur) => {
      const next = new Map(cur);
      if (copies <= 0) next.delete(product.id);
      else {
        const prev = next.get(product.id);
        next.set(product.id, { ...prev, product, copies: Math.min(copies, MAX_LABEL_COPIES) });
      }
      return next;
    });
    // Manual pick: load the product's FEFO batch so the sticker
    // prints that batch's MFG + EXP (owner Dec 12 — batch dates win
    // over the design/print-time dates, same as the GRN flow).
    if (copies > 0) {
      void (async () => {
        try {
          const res = await fetch(`/api/retail/products/${product.id}/batches`);
          if (!res.ok) return;
          const body = (await res.json()) as {
            batches?: { expiry_date: string | null; mfg_date: string | null; qty_on_hand: number }[];
          };
          const rows = (body.batches ?? []).filter((b) => Number(b.qty_on_hand) > 0);
          if (!rows.length) return;
          rows.sort((a, b) =>
            String(a.expiry_date ?? "9999").localeCompare(String(b.expiry_date ?? "9999")),
          );
          const batch = rows[0];
          setSelected((cur) => {
            const entry = cur.get(product.id);
            if (!entry) return cur;
            const next = new Map(cur);
            next.set(product.id, {
              ...entry,
              expiryDate: batch.expiry_date ?? entry.expiryDate ?? null,
              mfgDate: batch.mfg_date ?? entry.mfgDate ?? null,
            });
            return next;
          });
        } catch {
          // Batch dates are best-effort; design dates still print.
        }
      })();
    }
  }

  function setEntryCopies(key: string, copies: number) {
    setSelected((cur) => {
      const entry = cur.get(key);
      if (!entry) return cur;
      const next = new Map(cur);
      if (copies <= 0) next.delete(key);
      else next.set(key, { ...entry, copies: Math.min(copies, MAX_LABEL_COPIES) });
      return next;
    });
  }

  async function mintBarcode(product: ProductRow) {
    setMinting(product.id);
    setError(null);
    try {
      const res = await apiPost<{ codes?: string[] }>(
        `/api/retail/products/${product.id}/barcodes/generate`,
        { mode: "same", count: 1 },
      );
      const code = res.codes?.[0];
      if (!code) throw new Error("No code returned");
      const updated: ProductRow = {
        ...product,
        alt_barcodes: [...(product.alt_barcodes ?? []), { barcode: code }],
      };
      setCodeByProduct((cur) => new Map(cur).set(product.id, code));
      setSelected((cur) => {
        const next = new Map(cur);
        let found = false;
        for (const [k, entry] of next) {
          if (entry.product.id === product.id) {
            next.set(k, { ...entry, product: updated });
            found = true;
          }
        }
        if (!found) next.set(product.id, { product: updated, copies: 1 });
        return next;
      });
      setNotice(`Barcode ${code} created for ${product.name} — it will scan at the counter.`);
    } catch {
      setError(`Barcode could not be created for ${product.name}. Owner or supervisor login is needed.`);
    } finally {
      setMinting(null);
    }
  }

  const baseItems = useMemo(() => {
    const out: { key: string; data: StickerData }[] = [];
    // From a GRN the stickers follow GRN line order (insertion
    // order); a manual pick reads in name order.
    const entries = [...selected.entries()];
    if (!grnInfo) {
      entries.sort((a, b) => a[1].product.name.localeCompare(b[1].product.name));
    }
    for (const [entryKey, { product, copies, expiryDate, mfgDate }] of entries) {
      if (product.no_barcode_print === true) continue;
      const codes = printableCodes(product);
      const code = codeByProduct.get(product.id) ?? codes[0] ?? product.sku;
      for (let i = 0; i < copies; i++) {
        out.push({ key: `${entryKey}-${i}`, data: stickerData(product, code, expiryDate, mfgDate) });
      }
    }
    return out;
  }, [selected, codeByProduct, grnInfo]);

  const range =
    printMode === "range" ? labelRange(template, Number(rowFrom), Number(rowTo)) : null;
  const printItems = useMemo(() => {
    const ranged = range ? fillRange(baseItems, range.labels) : baseItems;
    const each = Math.min(20, Math.max(1, Math.floor(Number(copiesEach)) || 1));
    if (each === 1) return ranged.map((it, i) => ({ ...it, key: `${it.key}-${i}` }));
    const out: { key: string; data: StickerData }[] = [];
    ranged.forEach((it, i) => {
      for (let c = 0; c < each; c++) out.push({ key: `${it.key}-${i}-${c}`, data: it.data });
    });
    return out;
  }, [baseItems, range, copiesEach]);

  const plan = printPlan(template, printItems.length + (range?.blanks ?? 0));
  const margins = template.media === "a4" ? a4Margins(template) : null;
  const previewData = printItems[0]?.data ?? SAMPLE;
  const custom = customTemplate(Number(customW), Number(customH), customLayout);

  const printCss = `
@media print {
  @page { size: ${plan.pageWidthMm}mm ${plan.pageHeightMm}mm; margin: 0; }
  body:has(.retail-sticker-print) *:not(:has(.retail-sticker-print)):not(.retail-sticker-print):not(.retail-sticker-print *) {
    display: none !important;
  }
  body:has(.retail-sticker-print) *:has(.retail-sticker-print) {
    position: static !important; height: auto !important; min-height: 0 !important;
    max-height: none !important; margin: 0 !important; padding: 0 !important;
    transform: none !important; overflow: visible !important;
    background: transparent !important; box-shadow: none !important;
  }
  .retail-sticker-print { display: block !important; }
  .retail-sticker { border: none !important; border-radius: 0 !important; }
  ${
    template.media === "a4" && margins
      ? `.retail-sticker-sheet { display: grid !important; grid-template-columns: repeat(${template.cols}, ${template.widthMm}mm); padding: ${margins.yMm}mm ${margins.xMm}mm; page-break-after: always; }`
      : `.retail-sticker-page { page-break-after: always; break-inside: avoid; }`
  }
}
@media screen { .retail-sticker-print { display: none; } }
`;

  const sheets: ({ key: string; data: StickerData } | null)[][] = [];
  if (template.media === "a4") {
    const blanks: null[] = Array.from({ length: range?.blanks ?? 0 }, () => null);
    const cells: ({ key: string; data: StickerData } | null)[] = [...blanks, ...printItems];
    for (let i = 0; i < cells.length; i += plan.perPage) {
      sheets.push(cells.slice(i, i + plan.perPage));
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <style>{printCss}</style>
      <PageHeader
        title="Sticker Templates"
        subtitle="Every sticker type at its real size — barcode rolls, shelf stickers, price tags, offer stickers and A4 sheets. Pick a template, pick products, print."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          <button
            type="button"
            className={btnCls}
            onClick={() => window.print()}
            disabled={printItems.length === 0}
          >
            Print {printItems.length > 0 ? `${printItems.length} Stickers` : "Stickers"}
          </button>
        }
      />
      <div className="retail-scroll space-y-4">
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {notice && (
          <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-200 flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" className="shrink-0 rounded-md px-1 leading-none opacity-70 hover:opacity-100">×</button>
          </p>
        )}

        {focusProduct && (
          <div className="flex flex-wrap items-center gap-x-8 gap-y-1 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <p className="text-sm text-ink">
              Product Code = <span className="font-bold">[{focusProduct.sku}]</span>
            </p>
            <p className="text-sm text-ink">
              Product Name = <span className="font-bold">[{focusProduct.name}]</span>
            </p>
            <p className="text-xs text-muted">Loaded from the product screen — pick a template and print.</p>
          </div>
        )}

        {grnLoading && (
          <p className="rounded-2xl border border-line bg-inset/40 px-4 py-3 text-sm text-muted">
            Loading the GRN items…
          </p>
        )}

        {grnInfo && (
          <Card title={`Print Labels — ${grnInfo.grn_no}`}>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <p className="text-ink">
                Supplier = <span className="font-bold">{grnInfo.supplier_name}</span>
              </p>
              <p className="text-ink">
                Status = <span className="font-bold">{grnInfo.status === "posted" ? "Posted" : grnInfo.status === "received" ? "Received" : "Draft"}</span>
              </p>
              <p className="text-muted">
                Labels are set to the received quantity of each item — change any quantity below,
                pick a template, then Print. Batch expiry and manufacturing date print on the
                sticker when the Expiry and Manufacturing fields are on.
              </p>
              <Link
                href={`/retail/stock/grn-detail?id=${grnInfo.id}`}
                className="font-medium text-emerald-300 hover:underline"
              >
                Back to GRN
              </Link>
            </div>
            <div className="mt-4 space-y-2">
              {[...selected.entries()]
                .filter(([k]) => k.startsWith("grn-"))
                .map(([key, entry]) => {
                  const p = entry.product;
                  const codes = printableCodes(p);
                  const noPrint = p.no_barcode_print === true;
                  return (
                    <div
                      key={key}
                      className={`flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset/30 px-4 py-3 ${noPrint ? "opacity-60" : ""}`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink">
                          {p.name}
                          {noPrint && (
                            <span className="ml-2 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">
                              No barcode print — will not print
                            </span>
                          )}
                          {codes.length === 0 && !noPrint && (
                            <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                              No barcode yet
                            </span>
                          )}
                        </span>
                        <span className="block text-xs text-muted">
                          Received {entry.receivedQty}
                          {entry.batchNo ? ` · Batch ${entry.batchNo}` : ""}
                          {entry.mfgDate ? ` · MFG ${formatLabelExpiry(entry.mfgDate)}` : ""}
                          {entry.expiryDate ? ` · Expiry ${formatLabelExpiry(entry.expiryDate)}` : ""}
                          {" · "}
                          {codes.length > 0 ? `Barcode ${codeByProduct.get(p.id) ?? codes[0]}` : "Generate a barcode so it scans at the counter"}
                          {" · "}
                          {formatPaisa(netPricePaisa(p))}
                        </span>
                      </span>
                      {codes.length === 0 && !noPrint && (
                        <button
                          type="button"
                          className={btnGhostCls}
                          disabled={minting === p.id}
                          onClick={() => mintBarcode(p)}
                        >
                          {minting === p.id ? "Creating…" : "Generate Barcode"}
                        </button>
                      )}
                      <label className="flex items-center gap-2 text-sm text-muted">
                        Labels
                        <input
                          type="number"
                          min="0"
                          max={MAX_LABEL_COPIES}
                          value={entry.copies}
                          disabled={noPrint}
                          onChange={(e) => setEntryCopies(key, Number(e.target.value))}
                          className="w-24 rounded-lg border border-line bg-inset px-2 py-1.5 text-center text-ink disabled:opacity-40"
                          aria-label={`Labels for ${p.name}`}
                        />
                      </label>
                      <button
                        type="button"
                        className="rounded-lg border border-line px-2.5 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
                        onClick={() => setEntryCopies(key, 0)}
                        aria-label={`Remove ${p.name} from labels`}
                      >
                        Remove
                      </button>
                    </div>
                  );
                })}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={btnCls}
                onClick={() => window.print()}
                disabled={printItems.length === 0}
              >
                Print {printItems.length} Labels
              </button>
              <p className="text-sm text-muted">
                Template: <span className="font-medium text-ink">{template.name} · {sizeLine(template)}</span>
                {" "}— your last template is remembered. Change it below if this roll is different.
              </p>
            </div>
          </Card>
        )}

        {LABEL_GROUPS.map((group) => (
          <Card key={group} title={group}>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
              {LABEL_TEMPLATES.filter((t) => t.group === group).map((t) => {
                const active = template.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => pickTemplate(t)}
                    aria-pressed={active}
                    className={`rounded-2xl border p-2.5 text-left transition ${
                      active
                        ? "border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40"
                        : "border-line bg-inset/30 hover:border-emerald-400/50"
                    }`}
                  >
                    <TemplatePreview t={t} shopName={shopName} />
                    <span className="mt-2 flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink">{t.name}</span>
                      <span className="shrink-0 rounded-full bg-inset px-2 py-0.5 text-[11px] font-bold text-muted">
                        {sizeLine(t)}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">{t.use}</span>
                    <span className="mt-0.5 block text-[11px] font-medium text-muted">{sheetLine(t)}</span>
                    {active && (
                      <span className="mt-1.5 inline-block rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold text-white">
                        Selected
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </Card>
        ))}

        <Card title="Custom Roll Size">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Width (mm)
              <input type="number" min="15" max="110" value={customW} onChange={(e) => setCustomW(e.target.value)} className={`${inputCls} mt-1 w-28`} aria-label="Custom width in millimetres" />
            </label>
            <label className="text-sm text-muted">
              Height (mm)
              <input type="number" min="10" max="150" value={customH} onChange={(e) => setCustomH(e.target.value)} className={`${inputCls} mt-1 w-28`} aria-label="Custom height in millimetres" />
            </label>
            <label className="text-sm text-muted">
              Style
              <select value={customLayout} onChange={(e) => setCustomLayout(e.target.value as LabelLayout)} className="mt-1 block rounded-lg border border-line bg-inset px-2 py-2 text-ink" aria-label="Custom sticker style">
                <option value="barcode">Barcode label</option>
                <option value="shelf">Shelf sticker</option>
                <option value="tag">Price tag</option>
                <option value="offer">Offer sticker</option>
              </select>
            </label>
            <button type="button" className={btnGhostCls} disabled={!custom} onClick={() => custom && pickTemplate(custom)}>
              Use Custom Size
            </button>
            {!custom && <p className="text-sm text-amber-200">Width 15–110 mm, height 10–150 mm.</p>}
            {template.id.startsWith("custom-") && (
              <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold text-white">
                Selected: {template.name}
              </span>
            )}
          </div>
        </Card>

        <Card title="My Templates">
          {ownTemplates.length === 0 && !designerOpen && (
            <p className="text-sm text-muted">
              No own templates yet — design your own sticker below and save it here for every day.
            </p>
          )}
          {ownTemplates.length > 0 && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
              {ownTemplates.map((own) => {
                const t = designToTemplate(own.id, own.name, own.design);
                const active = template.id === t.id;
                return (
                  <div
                    key={own.id}
                    className={`rounded-2xl border p-2.5 ${active ? "border-emerald-400 bg-emerald-500/10 ring-2 ring-emerald-400/40" : "border-line bg-inset/30"}`}
                  >
                    <button type="button" onClick={() => pickOwnTemplate(own)} aria-pressed={active} className="block w-full text-left">
                      <TemplatePreview t={t} shopName={shopName} fields={own.design.fields} design={own.design} />
                      <span className="mt-2 flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">{own.name}</span>
                        <span className="shrink-0 rounded-full bg-inset px-2 py-0.5 text-[11px] font-bold text-muted">
                          {sizeLine(t)}
                        </span>
                      </span>
                    </button>
                    <span className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-muted transition hover:text-ink"
                        onClick={() => {
                          setDesign(own.design);
                          setDesignName(own.name);
                          setEditingId(own.id);
                          setDesignerOpen(true);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="rounded-lg border border-red-500/40 px-2.5 py-1 text-xs font-medium text-red-300 transition hover:bg-red-500/10"
                        onClick={() => deleteOwnTemplate(own)}
                      >
                        Delete
                      </button>
                      {active && <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[11px] font-bold text-white">Selected</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={`${btnCls} mt-4`}
              onClick={() => {
                setDesignerOpen((o) => !o);
                setEditingId(null);
              }}
            >
              {designerOpen ? "Close Designer" : "＋ Design My Own Sticker"}
            </button>
            <button
              type="button"
              className={`${btnGhostCls} mt-4`}
              onClick={customizeSelectedTemplate}
              title="Start from the selected template — its size, style and fields — then change it and save it as your own"
            >
              Customize Selected Template
            </button>
          </div>

          {designerOpen && (
            <div className="mt-4 grid gap-4 rounded-2xl border border-line bg-inset/30 p-4 lg:grid-cols-[1fr_340px]">
              <div className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="text-sm text-muted">
                    Template name
                    <input value={designName} onChange={(e) => setDesignName(e.target.value)} placeholder="e.g. My Shelf Sticker" className={`${inputCls} mt-1 w-52`} aria-label="Template name" />
                  </label>
                  <label className="text-sm text-muted">
                    Width (mm)
                    <input type="number" min="15" max="110" value={design.widthMm} onChange={(e) => setDesign((d) => ({ ...d, widthMm: Number(e.target.value) }))} className={`${inputCls} mt-1 w-24`} aria-label="Designer width" />
                  </label>
                  <label className="text-sm text-muted">
                    Height (mm)
                    <input type="number" min="10" max="150" value={design.heightMm} onChange={(e) => setDesign((d) => ({ ...d, heightMm: Number(e.target.value) }))} className={`${inputCls} mt-1 w-24`} aria-label="Designer height" />
                  </label>
                  <label className="text-sm text-muted">
                    Style
                    <select value={design.layout} onChange={(e) => setDesign((d) => ({ ...d, layout: e.target.value as LabelLayout }))} className="mt-1 block rounded-lg border border-line bg-inset px-2 py-2 text-ink" aria-label="Designer style">
                      <option value="barcode">Barcode label</option>
                      <option value="shelf">Shelf sticker</option>
                      <option value="tag">Price tag</option>
                      <option value="offer">Offer sticker</option>
                      <option value="expiry">Expiry sticker</option>
                      <option value="weight">Weight sticker</option>
                      <option value="mrp">MRP sticker</option>
                      <option value="shop">Shop name sticker</option>
                    </select>
                  </label>
                </div>
                <div>
                  <p className="mb-2 text-sm font-medium text-ink">Fields — tick what prints, drag a field onto the sticker or into a column, arrows set the order</p>
                  <div className="space-y-1.5">
                    {design.order.map((key) => {
                      const meta = LABEL_FIELD_LABELS.find((f) => f.key === key);
                      if (!meta) return null;
                      const place = fieldPlace.get(key === "attribute" ? "color" : key);
                      const isSelected = selectedField === key;
                      return (
                        <div
                          key={key}
                          data-field-row={key}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", key);
                            e.dataTransfer.effectAllowed = "move";
                            setDragKey(key);
                            setSelectedField(key);
                          }}
                          onDragOver={
                            place
                              ? (e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "move";
                                  setDropTarget({ col: place.col, index: place.index });
                                }
                              : undefined
                          }
                          onDrop={
                            place
                              ? (e) => {
                                  e.preventDefault();
                                  dropField(place.col, place.index);
                                }
                              : undefined
                          }
                          onDragEnd={() => {
                            setDragKey(null);
                            setDropTarget(null);
                          }}
                          onClick={() => setSelectedField(key)}
                          className={`flex cursor-grab items-center gap-2 rounded-lg border px-3 py-1.5 active:cursor-grabbing ${
                            isSelected
                              ? "border-emerald-400 bg-emerald-500/10"
                              : "border-line bg-inset/40"
                          }`}
                        >
                          <span className="cursor-grab text-muted" aria-hidden="true" title="Drag to move">⠿</span>
                          <input
                            type="checkbox"
                            checked={design.fields[key]}
                            onChange={(e) => setDesign((d) => ({ ...d, fields: { ...d.fields, [key]: e.target.checked } }))}
                            onClick={(e) => e.stopPropagation()}
                            className="h-4 w-4"
                            aria-label={`Designer field ${meta.label}`}
                          />
                          <span className="flex-1 text-sm text-ink">{meta.label}</span>
                          {design.columns > 1 && place && (
                            <span className="rounded-full bg-inset px-2 py-0.5 text-[11px] font-bold text-muted">
                              Column {place.col + 1}
                            </span>
                          )}
                          <button type="button" onClick={(e) => { e.stopPropagation(); moveOrder(key, -1); }} aria-label={`Move ${meta.label} up`} className="rounded px-1.5 text-muted transition hover:text-ink">↑</button>
                          <button type="button" onClick={(e) => { e.stopPropagation(); moveOrder(key, 1); }} aria-label={`Move ${meta.label} down`} className="rounded px-1.5 text-muted transition hover:text-ink">↓</button>
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-muted">
                    Drag a field onto the sticker to place it, or drag it here to reorder.
                    Dropping a field that is ticked off turns it on.
                  </p>
                </div>
                <div className="rounded-xl border border-line bg-inset/40 p-3">
                  <p className="text-sm font-medium text-ink">Columns</p>
                  <div className="mt-2 flex gap-2" role="group" aria-label="Number of columns">
                    {[1, 2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={design.columns === n}
                        onClick={() => setDesign((d) => setColumnCount(d, n))}
                        className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition ${
                          design.columns === n
                            ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                            : "border-line bg-inset/40 text-muted hover:text-ink"
                        }`}
                      >
                        {n} {n === 1 ? "column" : "columns"}
                      </button>
                    ))}
                  </div>
                  {design.columns > 1 && (
                    <div className="mt-3 space-y-2">
                      {design.colWidths.map((w, ci) => (
                        <label key={ci} className="block text-sm text-muted">
                          Column {ci + 1} width — {w}%
                          <input
                            type="range"
                            min="10"
                            max="80"
                            step="1"
                            value={w}
                            onChange={(e) => setDesign((d) => setColumnWidth(d, ci, Number(e.target.value)))}
                            className="mt-1 block w-full"
                            aria-label={`Column ${ci + 1} width percent`}
                          />
                        </label>
                      ))}
                      <p className="text-xs text-muted">Drag any field into a column on the sticker — the widths always add up to 100%.</p>
                    </div>
                  )}
                  <label className="mt-3 block text-sm text-muted">
                    Space inside the edges — {design.paddingMm} mm
                    <input
                      type="range"
                      min="0"
                      max="5"
                      step="0.5"
                      value={design.paddingMm}
                      onChange={(e) => setDesign((d) => ({ ...d, paddingMm: Number(e.target.value) }))}
                      className="mt-1 block w-full"
                      aria-label="Space inside the sticker edges in millimetres"
                    />
                  </label>
                </div>
                {selectedField && (() => {
                  const meta = LABEL_FIELD_LABELS.find((f) => f.key === selectedField);
                  const st = design.fieldStyle[selectedField] ?? {};
                  const step = (delta: number, which: "gapAboveMm" | "gapBelowMm") => {
                    const cur = st[which] ?? 0;
                    const next = Math.min(6, Math.max(0, Math.round((cur + delta) * 10) / 10));
                    setFieldStyle(selectedField, { [which]: next === 0 ? undefined : next });
                  };
                  return (
                    <div className="rounded-xl border border-emerald-400/50 bg-emerald-500/10 p-3">
                      <p className="text-sm font-medium text-ink">
                        Selected field: {meta?.label ?? selectedField}
                      </p>
                      <div className="mt-3 flex flex-wrap items-end gap-4">
                        <label className="text-sm text-muted">
                          Text size — {Math.round((st.fontScale ?? 1) * 100)}%
                          <input
                            type="range"
                            min="0.7"
                            max="1.6"
                            step="0.05"
                            value={st.fontScale ?? 1}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              setFieldStyle(selectedField, { fontScale: v === 1 ? undefined : v });
                            }}
                            className="mt-1 block w-44"
                            aria-label={`Text size for ${meta?.label ?? selectedField}`}
                          />
                        </label>
                        <label className="flex items-center gap-2 text-sm text-ink">
                          <input
                            type="checkbox"
                            checked={st.bold === true}
                            onChange={(e) => setFieldStyle(selectedField, { bold: e.target.checked ? true : undefined })}
                            className="h-4 w-4"
                          />
                          Bold
                        </label>
                        <span className="text-sm text-muted">
                          Align
                          <span className="mt-1 flex gap-1" role="group" aria-label="Alignment">
                            {(["left", "center", "right"] as const).map((a) => (
                              <button
                                key={a}
                                type="button"
                                aria-pressed={st.align === a}
                                onClick={() => setFieldStyle(selectedField, { align: st.align === a ? undefined : a })}
                                className={`rounded-lg border px-2.5 py-1 text-xs font-medium capitalize transition ${
                                  st.align === a
                                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                                    : "border-line bg-inset/40 text-muted hover:text-ink"
                                }`}
                              >
                                {a}
                              </button>
                            ))}
                          </span>
                        </span>
                      </div>
                      <div className="mt-3 flex flex-wrap items-end gap-4">
                        <span className="text-sm text-muted">
                          Space above — {st.gapAboveMm ?? 0} mm
                          <span className="mt-1 flex gap-1">
                            <button type="button" onClick={() => step(-0.5, "gapAboveMm")} aria-label="Less space above" className="rounded-lg border border-line px-2.5 py-1 text-sm text-ink">−</button>
                            <button type="button" onClick={() => step(0.5, "gapAboveMm")} aria-label="More space above" className="rounded-lg border border-line px-2.5 py-1 text-sm text-ink">＋</button>
                          </span>
                        </span>
                        <span className="text-sm text-muted">
                          Space below — {st.gapBelowMm ?? 0} mm
                          <span className="mt-1 flex gap-1">
                            <button type="button" onClick={() => step(-0.5, "gapBelowMm")} aria-label="Less space below" className="rounded-lg border border-line px-2.5 py-1 text-sm text-ink">−</button>
                            <button type="button" onClick={() => step(0.5, "gapBelowMm")} aria-label="More space below" className="rounded-lg border border-line px-2.5 py-1 text-sm text-ink">＋</button>
                          </span>
                        </span>
                        <button
                          type="button"
                          className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-muted transition hover:text-ink"
                          onClick={() => setDesign((d) => {
                            const fieldStyle = { ...d.fieldStyle };
                            delete fieldStyle[selectedField];
                            return { ...d, fieldStyle };
                          })}
                        >
                          Reset this field
                        </button>
                      </div>
                    </div>
                  );
                })()}
                <div className="flex flex-wrap items-end gap-4">
                  <label className="text-sm text-muted">
                    Text size
                    <input type="range" min="0.7" max="1.6" step="0.05" value={design.fontScale} onChange={(e) => setDesign((d) => ({ ...d, fontScale: Number(e.target.value) }))} className="mt-1 block w-44" aria-label="Designer text size" />
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={design.bold} onChange={(e) => setDesign((d) => ({ ...d, bold: e.target.checked }))} className="h-4 w-4" />
                    Extra bold
                  </label>
                  <label className="text-sm text-muted">
                    Custom text
                    <input value={design.customText} onChange={(e) => setDesign((d) => ({ ...d, customText: e.target.value }))} placeholder="e.g. Fresh Stock" className={`${inputCls} mt-1 w-52`} aria-label="Designer custom text" />
                  </label>
                  {design.fields.mfg && (
                    <label className="text-sm text-muted">
                      Manufacturing date
                      <input type="date" value={design.mfg} onChange={(e) => setDesign((d) => ({ ...d, mfg: e.target.value }))} className={`${inputCls} mt-1 w-44`} aria-label="Designer manufacturing date" />
                    </label>
                  )}
                  {design.fields.expiry && (
                    <label className="text-sm text-muted">
                      Expiry date
                      <input type="date" value={design.expiry} onChange={(e) => setDesign((d) => ({ ...d, expiry: e.target.value }))} className={`${inputCls} mt-1 w-44`} aria-label="Designer expiry date" />
                    </label>
                  )}
                  {design.fields.weight && (
                    <label className="text-sm text-muted">
                      Weight
                      <input value={design.weight} onChange={(e) => setDesign((d) => ({ ...d, weight: e.target.value }))} placeholder="e.g. 1 kg" className={`${inputCls} mt-1 w-32`} aria-label="Designer weight" />
                    </label>
                  )}
                  {design.fields.color && (
                    <label className="text-sm text-muted">
                      Color
                      <input value={design.color} onChange={(e) => setDesign((d) => ({ ...d, color: e.target.value }))} placeholder="e.g. Red" className={`${inputCls} mt-1 w-32`} aria-label="Designer color" />
                    </label>
                  )}
                  {design.fields.attribute && (
                    <label className="text-sm text-muted">
                      Product Attribute
                      <input value={design.attribute} onChange={(e) => setDesign((d) => ({ ...d, attribute: e.target.value }))} placeholder="e.g. Halal certified" className={`${inputCls} mt-1 w-44`} aria-label="Designer attribute" />
                    </label>
                  )}
                </div>
                {design.fields.mfg && !design.mfg && (
                  <p className="text-xs text-muted">
                    Manufacturing date is ticked — pick the date above and it prints on every sticker.
                    A batch MFG from a GRN still wins for that batch.
                  </p>
                )}
                {design.fields.expiry && !design.expiry && (
                  <p className="text-xs text-muted">
                    Expiry date is ticked — pick the date above and it prints on every sticker.
                    A batch expiry from a GRN still wins for that batch.
                  </p>
                )}
                <button type="button" className={btnCls} disabled={savingDesign} onClick={saveDesign}>
                  {savingDesign ? "Saving…" : editingId ? "Save Changes" : "Save My Template"}
                </button>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium text-ink">Live preview — drag a field to move it, click a field to change it — {design.widthMm} × {design.heightMm} mm</p>
                <div className="flex items-center justify-center rounded-lg bg-inset/50 py-5">
                  {customTemplate(design.widthMm, design.heightMm, design.layout) ? (
                    <div
                      style={{
                        width: design.widthMm * (96 / 25.4) * previewScale(designToTemplate("preview", "Preview", design), 290, 230),
                        height: design.heightMm * (96 / 25.4) * previewScale(designToTemplate("preview", "Preview", design), 290, 230),
                        position: "relative",
                      }}
                    >
                      <div style={{ transform: `scale(${previewScale(designToTemplate("preview", "Preview", design), 290, 230)})`, transformOrigin: "top left", position: "absolute" }}>
                        <Sticker t={designToTemplate("preview", "Preview", design)} data={{ ...SAMPLE, mfg: design.mfg ? formatLabelExpiry(design.mfg) : SAMPLE.mfg, expiry: design.expiry ? formatLabelExpiry(design.expiry) : SAMPLE.expiry }} fields={design.fields} shopName={shopName} extras={{ ...extras, mfg: "", expiry: "", weight: design.weight ? "" : "1 kg", color: design.color ? "" : "Red", attribute: "" }} design={design} drag={dragHandlers} />
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-amber-200">Width 15–110 mm, height 10–150 mm.</p>
                  )}
                </div>
                {design.columns > 1 && (
                  <p className="mt-2 text-center text-xs text-muted">
                    {design.colWidths.map((w, ci) => `Column ${ci + 1} — ${w}%`).join(" · ")}
                  </p>
                )}
                {designFit.fits ? (
                  <p className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    Fits this sticker size — nothing is cut off.
                  </p>
                ) : (
                  <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200" role="alert">
                    {designFit.hint}
                  </p>
                )}
                <p className="mt-2 text-xs text-muted">
                  What you see here is what prints — the print preview and the printed sticker use this same layout.
                </p>
              </div>
            </div>
          )}
        </Card>

        <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
          <Card title="Select Products">
            <div className="mb-4 max-w-md">
              <input className={inputCls} placeholder="Search by name, SKU or barcode" value={paged.search} onChange={(e) => paged.setSearch(e.target.value)} aria-label="Search products" />
            </div>
            {products === null && !error && <p className="text-sm text-muted">Loading products…</p>}
            {products !== null && products.length === 0 && <EmptyNote>No products found.</EmptyNote>}
            <div className="space-y-2">
              {(products ?? []).map((p) => {
                const copies = selected.get(p.id)?.copies ?? 0;
                const noPrint = p.no_barcode_print === true;
                const codes = printableCodes(p);
                return (
                  <div key={p.id} className={`flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset/30 px-4 py-3 ${noPrint ? "opacity-60" : ""}`}>
                    <label className="flex min-w-0 flex-1 items-center gap-3">
                      <input type="checkbox" checked={copies > 0} disabled={noPrint} onChange={(e) => setCopies(p, e.target.checked ? Math.max(copies, 1) : 0)} className="h-5 w-5 shrink-0" aria-label={`Select ${p.name} for stickers`} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">
                          {p.name}
                          {noPrint && <span className="ml-2 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-bold text-red-300">No barcode print</span>}
                        </span>
                        <span className="block text-xs text-muted">
                          {p.sku} · {codes.length > 0 ? `Barcode ${codes[0]}` : "No barcode yet"} · {formatPaisa(netPricePaisa(p))}
                        </span>
                      </span>
                    </label>
                    {codes.length === 0 && !noPrint && (
                      <button type="button" className={btnGhostCls} disabled={minting === p.id} onClick={() => mintBarcode(p)}>
                        {minting === p.id ? "Creating…" : "Generate Barcode"}
                      </button>
                    )}
                    {codes.length > 1 && (
                      <label className="flex items-center gap-2 text-sm text-muted">
                        Code
                        <select
                          value={codeByProduct.get(p.id) ?? codes[0]}
                          disabled={noPrint}
                          onChange={(e) => setCodeByProduct((cur) => new Map(cur).set(p.id, e.target.value))}
                          className="max-w-44 rounded-lg border border-line bg-inset px-2 py-1.5 text-ink disabled:opacity-40"
                          aria-label={`Barcode to print for ${p.name}`}
                        >
                          {codes.map((c) => (
                            <option key={c} value={c}>{c === p.barcode ? `${c} (main)` : c}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="flex items-center gap-2 text-sm text-muted">
                      Copies
                      <input type="number" min="0" max={MAX_LABEL_COPIES} value={copies} disabled={noPrint} onChange={(e) => setCopies(p, Number(e.target.value))} className="w-20 rounded-lg border border-line bg-inset px-2 py-1.5 text-center text-ink disabled:opacity-40" aria-label={`Copies for ${p.name}`} />
                    </label>
                  </div>
                );
              })}
            </div>
            <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
          </Card>

          <div className="space-y-4">
            <Card title="Sticker Fields">
              <div className="flex flex-wrap gap-2">
                {LABEL_FIELD_LABELS.map(({ key, label }) => {
                  const on = fields[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFields((f) => ({ ...f, [key]: !f[key] }))}
                      className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                        on
                          ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                          : "border-line bg-inset/40 text-muted hover:text-ink"
                      }`}
                    >
                      {on ? "✓ " : ""}{label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-4 space-y-2">
                {fields.mfg && (
                  <label className="block text-sm text-muted">
                    Manufacturing date (prints on every sticker)
                    <input type="date" value={extras.mfg} onChange={(e) => setExtras((x) => ({ ...x, mfg: e.target.value }))} className={`${inputCls} mt-1`} aria-label="Manufacturing date to print" />
                  </label>
                )}
                {fields.expiry && (
                  <label className="block text-sm text-muted">
                    Expiry date (prints on every sticker)
                    <input type="date" value={extras.expiry} onChange={(e) => setExtras((x) => ({ ...x, expiry: e.target.value }))} className={`${inputCls} mt-1`} aria-label="Expiry date to print" />
                  </label>
                )}
                {fields.weight && (
                  <label className="block text-sm text-muted">
                    Weight (prints on every sticker)
                    <input value={extras.weight} onChange={(e) => setExtras((x) => ({ ...x, weight: e.target.value }))} placeholder="e.g. 1 kg, 500 g" className={`${inputCls} mt-1`} aria-label="Weight to print" />
                  </label>
                )}
                {fields.color && (
                  <label className="block text-sm text-muted">
                    Color (prints on every sticker)
                    <input value={extras.color} onChange={(e) => setExtras((x) => ({ ...x, color: e.target.value }))} placeholder="e.g. Red, Blue, White" className={`${inputCls} mt-1`} aria-label="Color to print" />
                  </label>
                )}
                {fields.attribute && (
                  <label className="block text-sm text-muted">
                    Product Attribute (only for items with none saved)
                    <input value={extras.attribute} onChange={(e) => setExtras((x) => ({ ...x, attribute: e.target.value }))} placeholder="e.g. Halal certified" className={`${inputCls} mt-1`} aria-label="Product attribute to print" />
                  </label>
                )}
                {fields.customText && (
                  <label className="block text-sm text-muted">
                    Custom text
                    <input value={extras.customText} onChange={(e) => setExtras((x) => ({ ...x, customText: e.target.value }))} placeholder="e.g. Thank you for shopping" className={`${inputCls} mt-1`} aria-label="Custom text to print" />
                  </label>
                )}
              </div>
              <p className="mt-3 text-xs text-muted">
                Price is the price the customer pays (after the item&apos;s default discount). Old
                price shows only when a discount makes the price lower.
              </p>
            </Card>

            <Card title="Printing Options">
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="radio"
                    name="sticker-print-mode"
                    checked={printMode === "labels"}
                    onChange={() => setPrintMode("labels")}
                    className="h-4 w-4"
                  />
                  No. of Labels
                  <span className="text-xs text-muted">(copies per product, left side)</span>
                </label>
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="radio"
                    name="sticker-print-mode"
                    checked={printMode === "range"}
                    disabled={template.media !== "a4"}
                    onChange={() => setPrintMode("range")}
                    className="h-4 w-4"
                  />
                  Label&apos;s Range
                  <span className="text-xs text-muted">
                    {template.media === "a4"
                      ? "(partly-used A4 sheet — start from a row)"
                      : "(A4 sheets only — a roll is Sheet 1 × 1)"}
                  </span>
                </label>
                {printMode === "range" && template.media === "a4" && (
                  <div className="grid grid-cols-3 gap-2 pl-6">
                    <label className="text-sm text-muted">
                      Row From
                      <input type="number" min="1" max={template.rows ?? 1} value={rowFrom} onChange={(e) => setRowFrom(e.target.value)} className={`${inputCls} mt-1`} aria-label="Row from" />
                    </label>
                    <label className="text-sm text-muted">
                      Row To
                      <input type="number" min="1" max={template.rows ?? 1} value={rowTo} onChange={(e) => setRowTo(e.target.value)} className={`${inputCls} mt-1`} aria-label="Row to" />
                    </label>
                    <div className="text-sm text-muted">
                      Total Rows
                      <p className="mt-1 rounded-lg border border-line bg-inset/40 px-2 py-2 text-center font-bold text-ink" aria-label="Total rows">
                        {range ? range.totalRows : "—"}
                      </p>
                    </div>
                    <p className="col-span-3 text-xs text-muted">
                      {range
                        ? `${range.labels} labels in rows ${range.rowFrom}–${range.rowTo}; the first ${range.blanks} used positions stay blank. Selected stickers fill the rows in order.`
                        : `Rows run 1–${template.rows ?? 1} on this sheet — Row To must be Row From or later.`}
                    </p>
                  </div>
                )}
                <div className="flex flex-wrap items-end gap-4 pt-1">
                  <label className="text-sm text-muted">
                    No. of Copies
                    <input type="number" min="1" max="20" value={copiesEach} onChange={(e) => setCopiesEach(e.target.value)} className={`${inputCls} mt-1 w-24`} aria-label="Number of copies" />
                  </label>
                  <label className="flex items-center gap-2 pb-2 text-sm text-ink">
                    <input type="checkbox" checked={showPreview} onChange={(e) => setShowPreview(e.target.checked)} className="h-4 w-4" />
                    Print Preview
                  </label>
                </div>
              </div>
            </Card>

            <Card title="Preview">
              {showPreview ? (
              <div className="flex items-center justify-center rounded-lg bg-inset/50 py-5">
                <div
                  style={{
                    width: template.widthMm * (96 / 25.4) * previewScale(template, 300, 240),
                    height: template.heightMm * (96 / 25.4) * previewScale(template, 300, 240),
                    position: "relative",
                  }}
                >
                  <div style={{ transform: `scale(${previewScale(template, 300, 240)})`, transformOrigin: "top left", position: "absolute" }}>
                    <Sticker t={template} data={previewData} fields={fields} shopName={shopName} extras={extras} design={activeDesign} />
                  </div>
                </div>
              </div>
              ) : (
                <p className="rounded-lg bg-inset/50 px-3 py-4 text-center text-sm text-muted">
                  Print Preview is off — tick it in Printing Options to see the sticker.
                </p>
              )}
              <dl className="mt-4 space-y-1.5 text-sm">
                <div className="flex justify-between"><dt className="text-muted">Template</dt><dd className="font-medium text-ink">{template.name}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Size</dt><dd className="font-medium text-ink">{sizeLine(template)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Sheet</dt><dd className="font-medium text-ink">{sheetLine(template)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">No of Barcode</dt><dd className="font-medium text-ink">{printItems.length}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">Stickers</dt><dd className="font-medium text-ink">{printItems.length}</dd></div>
                <div className="flex justify-between">
                  <dt className="text-muted">{template.media === "a4" ? "A4 sheets" : "Roll stickers"}</dt>
                  <dd className="font-medium text-ink">{plan.pages}</dd>
                </div>
              </dl>
              <button type="button" className={`${btnCls} mt-4 w-full`} onClick={() => window.print()} disabled={printItems.length === 0}>
                Print Stickers
              </button>
              <p className="mt-3 text-xs text-muted">
                In the print window choose your label printer and set scale to 100% (Actual size).
                Scan the first printed sticker at the counter to check it reads before a full batch.
              </p>
              <p className="mt-2 text-sm">
                <Link href="/retail/stock/labels" className="text-muted transition hover:text-ink">
                  GRN sequence labels →
                </Link>
              </p>
            </Card>
          </div>
        </div>
      </div>

      {/* Print-only area: exact mm stickers, one per roll page or
          gridded on A4 sheets. */}
      <div className="retail-sticker-print" aria-hidden="true">
        {template.media === "a4"
          ? sheets.map((sheet, si) => (
              <div key={si} className="retail-sticker-sheet">
                {sheet.map((item, ci) =>
                  item ? (
                    <Sticker key={item.key} t={template} data={item.data} fields={fields} shopName={shopName} extras={extras} design={activeDesign} />
                  ) : (
                    <div key={`blank-${si}-${ci}`} style={{ width: `${template.widthMm}mm`, height: `${template.heightMm}mm` }} />
                  ),
                )}
              </div>
            ))
          : printItems.map((item) => (
              <div key={item.key} className="retail-sticker-page">
                <Sticker t={template} data={item.data} fields={fields} shopName={shopName} extras={extras} design={activeDesign} />
              </div>
            ))}
      </div>
    </div>
  );
}
