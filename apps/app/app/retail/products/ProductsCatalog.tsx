"use client";

// Retail Catalog screen (Retail POS C1) — /retail/products.
// The retail counterpart of the restaurant Menu → Items screen, and
// it follows that screen's rules exactly: the New/Edit form NEVER
// writes directly — submit only validates and advances to a Preview
// step ("Nothing is saved yet"), and the preview's Confirm button is
// the single write path (POST create / PUT update against
// /api/retail/products, 036).
//
// Data shape: list rows are the API's detail shape (snake_case
// columns, integer paisa, units included). The list payload carries
// NO stock figure, so cards show a stock badge only when a row
// happens to carry batches; the exact stock figure lives on the
// detail panel, derived from GET /[id]'s batches. Nothing is
// invented where the API provides nothing.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  buildProductPayload,
  emptyProductDraft,
  emptyUnitDraft,
  generateBarcode12,
  productToDraft,
  stockFromBatches,
  validateProductDraft,
  weightedAverageCostPaisa,
  type DraftErrors,
  type RetailBatchRow,
  type RetailProductDraft,
  type RetailProductRow,
} from "@/lib/retail-catalog";
import { retailUnitLabel } from "@/lib/retail-card";
import { childFactorLabel, childUnits, nestedChainLabel } from "@/lib/retail-barcodes";
import { retailStickersHtml } from "@/lib/retail-stickers";
import { printReceiptHtmlViaBrowser } from "@/lib/retail-classic-print";
import BarcodeSvg from "../../components/BarcodeSvg";
import {
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
} from "@/lib/retail-schemes";
import {
  parseGroupingName,
  type GroupingKind,
  type GroupingLists,
  type GroupingRow,
} from "@/lib/retail-product-grouping";
import { RetailProductCard } from "../components/RetailProductCard";
import { SafeDownloadButton } from "../components/SafeDownload";
import { DeleteProductButton } from "../components/DeleteProductButton";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  StatCard,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";
import {
  CategoryChipBar,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  useRetailCategories,
} from "../components/PremiumFilterBar";
import { IconChevronRight, IconDownload, IconInventory, IconPlus } from "../../components/icons";

/** (owner Dec 6) A product's customer-facing price: net of its
 *  standing Default Discount (the payload resolves it from the
 *  active scheme), with the saving for display. A Not For
 *  Discount product never nets — schemes never see its lines at
 *  sale time. The form's price fields stay the base price (they
 *  edit it); only displays net. */
function netRetailPrice(p: {
  retail_price_paisa: number;
  not_for_discount?: boolean | null;
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
}): { netPaisa: number; savingPaisa: number } {
  const saving =
    p.not_for_discount === true
      ? 0
      : defaultDiscountUnitSavingPaisa(
          p.retail_price_paisa,
          defaultDiscountValueFromPayload(p.default_discount),
        );
  return { netPaisa: p.retail_price_paisa - saving, savingPaisa: saving };
}

/** (owner Dec 14) A parent product's child items (nested units):
 *  "ACC KAJU 500G — 0.5 of parent · Rs 1,400 · barcode 121213".
 *  The list payload already carries units; this only words them
 *  so parent/child is obvious at a glance. */
function childItemLines(p: RetailProductRow): string[] {
  return childUnits(
    (p.units ?? []).map((u) => ({
      unitName: u.unit_name,
      factorToBase: Number(u.factor_to_base),
      barcode: u.barcode,
      retailPricePaisa: u.retail_price_paisa,
    })),
  ).map(
    (u) =>
      `Child: ${u.unitName || "Child item"} — ${childFactorLabel(u.factorToBase)}${
        u.retailPricePaisa !== null ? ` · ${formatPaisa(u.retailPricePaisa)}` : ""
      }${u.barcode ? ` · barcode ${u.barcode}` : ""}`,
  );
}

function SummaryRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <dt className="shrink-0 text-sm text-muted">{label}</dt>
      <dd className="text-right text-sm font-medium text-ink">{children}</dd>
    </div>
  );
}

/** Read-only pack-size matrix: one row per pack unit, columns
 *  Barcode / Rate (Rs) / Factor — the detail panel and the preview
 *  step render the product through this same table. (Dec 2,
 *  one-price wholesale: one price per product/unit — the
 *  Wholesale Price column is gone; a Wholesale price is typed by
 *  the cashier at the counter.) */
function UnitsMatrix({
  units,
  baseUnit,
  productRetailPaisa,
}: {
  units: {
    unitName: string;
    barcode: string | null;
    factor: string;
    retailPaisa: number | null;
  }[];
  baseUnit: string;
  productRetailPaisa: number;
}) {
  if (units.length === 0) {
    return (
      <p className="text-sm text-muted">
        Sold only by the {baseUnit}. Add child items (carton, pack, or a smaller size) to sell the same product in other sizes.
      </p>
    );
  }
  return (
    <div className={tableWrapCls}>
      <table className="w-full text-sm">
        <thead className={theadCls}>
          <tr>
            <th className={thCls}>Child Item</th>
            <th className={thCls}>Barcode</th>
            <th className={thNumCls}>Retail Price</th>
            <th className={thNumCls}>Purchase Conv. Factor</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {units.map((u, i) => (
            <tr key={i} className={trCls}>
              <td className={`${tdCls} font-medium`}>
                {u.unitName}
                {Number(u.factor) > 0 && Number(u.factor) !== 1 && (
                  <span className="block text-xs font-medium text-emerald-600">
                    Child item — {childFactorLabel(Number(u.factor))}
                  </span>
                )}
              </td>
              <td className={tdCls}>{u.barcode ?? "—"}</td>
              <td className={tdNumCls}>
                {u.retailPaisa === null ? (
                  <span className="text-faint">{formatPaisa(productRetailPaisa)} (product rate)</span>
                ) : (
                  formatPaisa(u.retailPaisa)
                )}
              </td>
              <td className={tdNumCls}>
                ×{u.factor} <span className="text-faint">{baseUnit}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Counter-card mock for the preview step — the shared retail
 *  imageless card (RetailProductCard) composed as a static
 *  look-at-it tile (deliberately not a button), exactly like the
 *  menu item form's till-tile preview. Retail products carry no
 *  photos (owner decision, Oct 2026), so the card is text-only. */
function CounterCardPreview({ draft }: { draft: RetailProductDraft }) {
  const grossPaisa = rupeesToPaisa(draft.retailPrice.trim()) ?? 0;
  const costPaisa = rupeesToPaisa(draft.costPrice.trim()) ?? 0;
  const unitCount = draft.units.filter((u) => u.unitName.trim()).length;
  // (owner Dec 6) The preview mirrors the counter card exactly —
  // net of the draft's Default Discount, saving pill included.
  const ddValue = draft.defaultDiscountValue.trim();
  const savingPaisa =
    ddValue === ""
      ? 0
      : defaultDiscountUnitSavingPaisa(
          grossPaisa,
          draft.defaultDiscountType === "percent"
            ? { type: "percent_off", percent: Number(ddValue) || 0 }
            : {
                type: "flat_off",
                amountPaisa: rupeesToPaisa(ddValue) ?? 0,
              },
        );
  return (
    <div className="w-full max-w-60">
      <RetailProductCard
        name={draft.name || "—"}
        category={draft.category || null}
        pricePaisa={grossPaisa - savingPaisa}
        discountPaisa={savingPaisa}
        priceSuffix={`/ ${retailUnitLabel(draft.baseUnit || "piece")}`}
        fromLabel={unitCount > 0}
        code={draft.barcode || draft.sku || null}
        extraLine={`Cost ${formatPaisa(costPaisa)}${
          unitCount > 0 ? ` · ${unitCount} unit${unitCount === 1 ? "" : "s"}` : ""
        }`}
        inactive={!draft.isActive}
      />
    </div>
  );
}

/** Collapsible open/close section for the product form (Dec 1, owner
 *  order: the form was one endless scroll — sections now open/close
 *  with one tap, the essential ones open by default). A section whose
 *  fields carry a validation error opens itself and shows a red dot
 *  on its header, so an error is never hidden inside a closed
 *  section. Presentation only — every field inside is unchanged. */
function FormSection({
  title,
  defaultOpen,
  hasError,
  wide,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  hasError?: boolean;
  /** Full-width group (row editors: pack sizes, barcodes, BOM, tiers). */
  wide?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  useEffect(() => {
    if (hasError) setOpen(true);
  }, [hasError]);
  return (
    <section
      aria-label={title}
      className={`mb-1.5 break-inside-avoid rounded-xl border border-line ${wide ? "pf-wide" : ""}`}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-t-xl px-2.5 py-1 text-left transition-colors hover:bg-inset/40"
      >
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
        <span className="text-[13px] font-semibold text-ink2">{title}</span>
        {hasError && (
          <span className="h-2 w-2 shrink-0 rounded-full bg-red-400" aria-label="This section has errors" />
        )}
        <IconChevronRight
          className={`ml-auto h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-200 ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && <div className="px-2.5 pb-1.5 pt-0.5">{children}</div>}
    </section>
  );
}

/** One Candela-style form row (Dec 2, owner reference photo: label
 *  on the LEFT, field on the RIGHT, tight rows, zero wasted
 *  space). The label column is fixed-width and right-aligned so
 *  every field starts at the same x; the control takes the rest.
 *  Presentation only — the control inside is unchanged. */
function Row({
  label,
  alignTop,
  children,
}: {
  label: string;
  /** Textareas: label sits at the top of the taller control. */
  alignTop?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={`flex gap-2 ${alignTop ? "items-start" : "items-center"}`}>
      <span
        className={`w-[126px] shrink-0 text-right text-[11px] font-medium leading-[1.15] text-muted ${alignTop ? "pt-1.5" : ""}`}
      >
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Quantity-break price tiers editor (056, Wave 1 b3) — its own
 *  save path (PUT /api/retail/products/[id]/tiers), separate from
 *  the product Preview → Confirm flow, and labelled as such. A tier
 *  row: scope (whole product or one pack unit), the minimum qty at
 *  which it applies, the tier retail price, and an optional tier
 *  wholesale price (blank = the normal wholesale price applies). */
function TierEditor({
  productId,
  units,
}: {
  productId: string;
  units: { id: string; unit_name: string }[];
}) {
  interface TierDraft {
    unitId: string;
    minQty: string;
    retailPrice: string;
    wholesalePrice: string;
  }
  const [rows, setRows] = useState<TierDraft[] | null>(null);
  const [tierError, setTierError] = useState<string | null>(null);
  const [tierNotice, setTierNotice] = useState<string | null>(null);
  const [tierBusy, setTierBusy] = useState(false);

  const loadTiers = useCallback(async () => {
    try {
      const data = await apiGet<{
        tiers: {
          unit_id: string | null;
          min_qty: number;
          retail_price_paisa: number;
          wholesale_price_paisa: number | null;
        }[];
      }>(`/api/retail/products/${productId}/tiers`);
      setRows(
        (data.tiers ?? []).map((t) => ({
          unitId: t.unit_id ?? "",
          minQty: String(t.min_qty),
          retailPrice: String(t.retail_price_paisa / 100),
          wholesalePrice:
            t.wholesale_price_paisa === null ? "" : String(t.wholesale_price_paisa / 100),
        })),
      );
    } catch (e) {
      setTierError(e instanceof Error ? e.message : "Price tiers could not be loaded");
      setRows([]);
    }
  }, [productId]);
  useEffect(() => { void loadTiers(); }, [loadTiers]);

  async function saveTiers() {
    if (!rows) return;
    setTierError(null);
    setTierNotice(null);
    const tiers: Record<string, unknown>[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const minQty = Number(row.minQty);
      const retail = rupeesToPaisa(row.retailPrice.trim());
      const wholesale = row.wholesalePrice.trim() === "" ? null : rupeesToPaisa(row.wholesalePrice.trim());
      if (!Number.isFinite(minQty) || minQty <= 0) {
        setTierError(`Tier ${i + 1}: minimum quantity must be above 0.`);
        return;
      }
      if (retail === null) {
        setTierError(`Tier ${i + 1}: retail price must be a valid amount.`);
        return;
      }
      if (row.wholesalePrice.trim() !== "" && wholesale === null) {
        setTierError(`Tier ${i + 1}: wholesale price must be a valid amount.`);
        return;
      }
      tiers.push({
        unitId: row.unitId || null,
        minQty,
        retailPricePaisa: retail,
        wholesalePricePaisa: wholesale,
      });
    }
    setTierBusy(true);
    try {
      const res = await fetch(`/api/retail/products/${productId}/tiers`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tiers }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Price tiers could not be saved.");
      setTierNotice("Price tiers saved.");
      await loadTiers();
    } catch (e) {
      setTierError(e instanceof Error ? e.message : "Price tiers could not be saved.");
    } finally {
      setTierBusy(false);
    }
  }

  return (
    <div>
      {rows === null ? (
        <p className="mt-1 text-sm text-muted">Loading price tiers…</p>
      ) : (
        <>
          <div className="space-y-1.5">
            {rows.map((row, i) => (
              <div key={i} className="grid gap-2 md:grid-cols-[1fr_0.7fr_1fr_1fr_auto]">
                <select
                  value={row.unitId}
                  onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, unitId: e.target.value } : x)))}
                  className={inputCls}
                  aria-label="Tier scope"
                >
                  <option value="">Whole product (base unit)</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>{u.unit_name}</option>
                  ))}
                </select>
                <input value={row.minQty} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, minQty: e.target.value } : x)))} className={inputCls} placeholder="Min qty" inputMode="decimal" aria-label="Tier minimum quantity" />
                <input value={row.retailPrice} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, retailPrice: e.target.value } : x)))} className={inputCls} placeholder="Retail price Rs" inputMode="decimal" aria-label="Tier retail price" />
                <input value={row.wholesalePrice} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, wholesalePrice: e.target.value } : x)))} className={inputCls} placeholder="Wholesale Rs (optional)" inputMode="decimal" aria-label="Tier wholesale price" />
                <button type="button" className={btnDangerCls} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
              </div>
            ))}
            {rows.length === 0 && <p className="text-sm text-muted">No price tiers for this product.</p>}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" className={btnGhostCls} onClick={() => setRows([...rows, { unitId: "", minQty: "", retailPrice: "", wholesalePrice: "" }])}>
              + Add tier
            </button>
            <button type="button" className={btnCls} disabled={tierBusy} onClick={() => void saveTiers()}>
              {tierBusy ? "Saving…" : "Save price tiers"}
            </button>
          </div>
        </>
      )}
      {tierNotice && (
        <p className="mt-2 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{tierNotice}</span>
          <button type="button" onClick={() => setTierNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {tierError && (
        <p className="mt-2 text-sm text-red-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{tierError}</span>
          <button type="button" onClick={() => setTierError(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
    </div>
  );
}

/** (155) Department row for the filter chips + the product form's
 *  department select. */
interface DepartmentRow {
  id: string;
  branch_id: string | null;
  name: string;
  code: string | null;
  is_active: boolean;
}

/** (171, Candela C3) One BOM line, as the bom API returns it. */
interface BomLine {
  component_product_id: string;
  component_name: string;
  component_sku: string;
  qty: number;
  stock_qty: number;
}

/** (171, Candela C3) One alternate barcode, as the barcodes API returns it. */
interface AltBarcodeRow {
  id: string;
  barcode: string;
  label: string | null;
}

export default function ProductsCatalog({
  initialCategory,
  initialNewCategory,
}: {
  /** Deep link from /retail/categories: filter the list to one category ("" = uncategorised). */
  initialCategory?: string;
  /** Deep link from /retail/categories "Add new category": prefill the add-product form. */
  initialNewCategory?: string;
}) {
  const [products, setProducts] = useState<RetailProductRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  // (155) Departments — fetched best-effort: a tenant without the
  // module (restaurant) gets a 403 here and simply has no
  // departments, so the chips and the form select stay hidden.
  // Retail passes the gate (Dec 7, 2026 + Dec 8, 2026 parent
  // decision A), so a retail tenant with departments rows sees
  // the chips and the form select.
  const [departments, setDepartments] = useState<DepartmentRow[]>([]);
  const [deptFilter, setDeptFilter] = useState<string>("all");
  // Premium filter (owner Dec 7): supplier — the rows already
  // carry supplier_id and the suppliers list is already loaded,
  // so this filters on screen.
  const [supplierFilter, setSupplierFilter] = useState<string>("all");
  // (170, Candela C2) Grouping hierarchy + suppliers — best-effort
  // like departments: a 403 means the module is off, not a failure.
  const [grouping, setGrouping] = useState<GroupingLists>({
    lineItems: [],
    subcategories: [],
    productGroups: [],
  });
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  // Category filter (owner Dec 8, 2026): options + counts from
  // GET /api/retail/categories — the same GROUP BY the Categories
  // page renders, so the counts can never disagree with it.
  const categoryList = useRetailCategories();
  const categories = categoryList?.options ?? null;
  // Inline "+" popup for a new grouping row (owner rule: attribute
  // fields add/edit via popup with a shortcut method). The parent
  // defaults to the form's current selection for that level.
  const [groupingPopup, setGroupingPopup] = useState<{
    kind: GroupingKind;
    name: string;
    parentId: string;
  } | null>(null);
  const [groupingBusy, setGroupingBusy] = useState(false);
  const [groupingError, setGroupingError] = useState<string | null>(null);
  // (171, Candela C3) Bill of materials + alternate barcodes — loaded
  // when an existing product is edited; both save through their own
  // APIs immediately (like the grouping "+" popups), not through the
  // product form's preview/confirm submit.
  const [bom, setBom] = useState<BomLine[] | null>(null);
  const [bomDraft, setBomDraft] = useState<{ componentProductId: string; qty: string }[]>([]);
  const [bomBusy, setBomBusy] = useState(false);
  const [bomError, setBomError] = useState<string | null>(null);
  const [bomAdd, setBomAdd] = useState<{ componentProductId: string; qty: string } | null>(null);
  const [altBarcodes, setAltBarcodes] = useState<AltBarcodeRow[] | null>(null);
  const [altBusy, setAltBusy] = useState(false);
  const [altError, setAltError] = useState<string | null>(null);
  const [altPopup, setAltPopup] = useState<{ barcode: string; label: string } | null>(null);
  // (owner Dec 8, 2026) Multiple barcode generation: same code many
  // labels, or a unique series — generate + print in one click.
  const [genMode, setGenMode] = useState<"same" | "unique">("same");
  const [genCount, setGenCount] = useState("20");
  const [genBusy, setGenBusy] = useState(false);
  // Popups (owner Dec 6): Esc closes the topmost one from
  // anywhere — never mid-save.
  useEscapeClose(groupingPopup !== null, () => {
    if (!groupingBusy) setGroupingPopup(null);
  });
  useEscapeClose(altPopup !== null, () => {
    if (!altBusy) setAltPopup(null);
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    initialNewCategory
      ? `Adding a product in the new category “${initialNewCategory}” — save it below to make the category real.`
      : null,
  );
  const [search, setSearch] = useState("");
  // (speed-46810, owner Dec 8) The catalog is 46,810 rows — the
  // list is a server page now (100 rows), not a full download.
  // Search + filters run in SQL (same nine fields the old client
  // haystacks matched). `total` is the filtered count for the
  // pager; the server counts are the true catalog totals for the
  // header cards + the form's category suggestions.
  const PAGE_SIZE = 100;
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [serverActiveCount, setServerActiveCount] = useState(0);
  const [serverUnitCount, setServerUnitCount] = useState(0);
  const [serverCategoryCount, setServerCategoryCount] = useState(0);
  const [serverCategories, setServerCategories] = useState<string[]>([]);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  const loadSeqRef = useRef(0);
  // Category filter from the Categories page (null = no filter).
  const [categoryFilter, setCategoryFilter] = useState<string | null>(
    initialCategory ?? null,
  );
  // Any filter/search change restarts at page 1.
  useEffect(() => {
    setPage(0);
  }, [debouncedSearch, deptFilter, supplierFilter, categoryFilter]);
  const [view, setView] = useState<"card" | "table">("card");

  // Detail panel (selected product + its batches from GET /[id]).
  const [detail, setDetail] = useState<{
    product: RetailProductRow;
    batches: RetailBatchRow[];
    /** (171, Candela C3) BOM of the detail product, when it is an
     *  assembly product; null = not loaded / not an assembly. */
    bom?: BomLine[] | null;
  } | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);

  // New/Edit form + Preview → Confirm.
  const [draft, setDraft] = useState<RetailProductDraft>({
    ...emptyProductDraft,
    category: initialNewCategory ?? "",
  });
  const [editing, setEditing] = useState<RetailProductRow | null>(null);
  // Owner Dec 14, 2026: "Add product ko by default collapse
  // lgao" — the Add/Edit form starts COLLAPSED on page load
  // (header only), so the product list is right there. Edit
  // from the list (or the top Add product button) opens it
  // expanded and smooth-scrolls the screen to it. The one
  // exception: arriving via ?newCategory= means the owner
  // came here to add, so the form starts open.
  const [formOpen, setFormOpen] = useState(Boolean(initialNewCategory));
  const [step, setStep] = useState<"form" | "preview">("form");
  const [fieldErrors, setFieldErrors] = useState<DraftErrors>({});
  const [busy, setBusy] = useState(false);

  const formRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // (speed-46810) The list page: one server page (100 rows) with
  // the current search + filters as SQL params. A stale response
  // (an older page landing after a newer one) is dropped.
  const loadCatalog = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      // Category filter (owner Dec 8, 2026): the list fetches
      // server-side filtered, so picking a category never loads
      // the whole catalog to show a slice of it — at 46,810
      // products this is the difference between instant and a
      // multi-megabyte fetch. "" = uncategorised. Search,
      // department, supplier and the page ride the same params.
      const params = new URLSearchParams();
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(page * PAGE_SIZE));
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (deptFilter !== "all") params.set("department_id", deptFilter);
      if (supplierFilter !== "all") params.set("supplier_id", supplierFilter);
      if (categoryFilter !== null) params.set("category", categoryFilter);
      const data = await apiGet<{
        products: RetailProductRow[];
        total: number;
        activeCount: number;
        unitCount: number;
        categoryCount: number;
        categories: string[];
      }>(`/api/retail/products?${params.toString()}`);
      if (seq !== loadSeqRef.current) return;
      setProducts(data.products ?? []);
      setTotal(data.total ?? 0);
      setServerActiveCount(data.activeCount ?? 0);
      setServerUnitCount(data.unitCount ?? 0);
      setServerCategoryCount(data.categoryCount ?? 0);
      setServerCategories(data.categories ?? []);
      // A delete that empties the page steps back one page.
      if ((data.products ?? []).length === 0 && page > 0 && (data.total ?? 0) > 0) {
        setPage(page - 1);
      }
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(e instanceof Error ? e.message : "Failed to load products");
    } finally {
      if (seq === loadSeqRef.current) setLoaded(true);
    }
  }, [debouncedSearch, deptFilter, supplierFilter, categoryFilter, page]);
  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Departments / grouping / suppliers are best-effort (see the
  // state note above): a 403 means the tenant has no departments
  // module, not a failure.
  const loadAux = useCallback(async () => {
    try {
      const deptData = await apiGet<{ departments: DepartmentRow[] }>("/api/retail/departments");
      setDepartments((deptData.departments ?? []).filter((d) => d.is_active !== false));
    } catch {
      setDepartments([]);
    }
    // (170, Candela C2) Grouping lists + suppliers, same
    // best-effort rule.
    try {
      const g = await apiGet<GroupingLists>("/api/retail/product-grouping");
      setGrouping({
        lineItems: g.lineItems ?? [],
        subcategories: g.subcategories ?? [],
        productGroups: g.productGroups ?? [],
      });
    } catch {
      setGrouping({ lineItems: [], subcategories: [], productGroups: [] });
    }
    try {
      const s = await apiGet<{ suppliers: { id: string; name: string }[] }>("/api/retail/suppliers");
      setSuppliers(s.suppliers ?? []);
    } catch {
      setSuppliers([]);
    }
  }, []);
  useEffect(() => {
    void loadAux();
  }, [loadAux]);

  // Re-fetch the current page in place (the form draft is
  // untouched — load only replaces list data). Used after a
  // save / deactivate and by the header refresh button.
  const load = useCallback(async () => {
    await loadCatalog();
  }, [loadCatalog]);

  // Header refresh button: re-fetch the product list in place
  // (the form draft is untouched — load only replaces list data).
  useRetailRefresh(() => load());

  const scrollToForm = () =>
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });

  /** Owner Dec 14, 2026: Edit/Add opens the (collapsed-by-
   *  default) form expanded and the screen smooth-scrolls to
   *  it — "edit product ka collapse open ho k screen waha
   *  pohnch jay". Focus lands on the first field (Product
   *  name) once the open render has painted. */
  function openFormAndScroll() {
    setFormOpen(true);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        scrollToForm();
        nameInputRef.current?.focus({ preventScroll: true });
      });
    });
  }

  function resetForm() {
    setDraft(emptyProductDraft);
    setEditing(null);
    setStep("form");
    setFieldErrors({});
    setBom(null);
    setBomDraft([]);
    setBomError(null);
    setBomAdd(null);
    setAltBarcodes(null);
    setAltError(null);
    setAltPopup(null);
    // Cancel / save done: back to the collapsed header, so
    // the list is right below the notice — no endless form.
    setFormOpen(false);
  }

  /** Cancel from the form/preview: collapse and bring the
   *  (now one-line) form header + list back into view. */
  function cancelForm() {
    resetForm();
    requestAnimationFrame(() => scrollToForm());
  }

  function startNew() {
    resetForm();
    openFormAndScroll();
  }

  // (170, Candela C2) Save the grouping popup: create the row, then
  // select it on the draft so the cashier never re-picks it.
  async function saveGroupingPopup() {
    if (!groupingPopup) return;
    const parsed = parseGroupingName(groupingPopup.name);
    if ("error" in parsed) {
      setGroupingError(parsed.error);
      return;
    }
    setGroupingBusy(true);
    setGroupingError(null);
    try {
      const res = await fetch("/api/retail/product-grouping", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: groupingPopup.kind,
          name: parsed.name,
          parentId: groupingPopup.parentId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Could not save.");
      const row = data.row as GroupingRow;
      setGrouping((g) => {
        if (groupingPopup.kind === "line-item") {
          return { ...g, lineItems: [...g.lineItems, row].sort((a, b) => a.name.localeCompare(b.name)) };
        }
        if (groupingPopup.kind === "subcategory") {
          return { ...g, subcategories: [...g.subcategories, row].sort((a, b) => a.name.localeCompare(b.name)) };
        }
        return { ...g, productGroups: [...g.productGroups, row].sort((a, b) => a.name.localeCompare(b.name)) };
      });
      if (groupingPopup.kind === "line-item") set({ lineItemId: row.id });
      if (groupingPopup.kind === "subcategory") set({ subcategoryId: row.id });
      if (groupingPopup.kind === "product-group") set({ productGroupId: row.id });
      setGroupingPopup(null);
    } catch (e) {
      setGroupingError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setGroupingBusy(false);
    }
  }

  function startEdit(product: RetailProductRow) {
    setEditing(product);
    setDraft(productToDraft(product));
    setStep("form");
    setFieldErrors({});
    setError(null);
    void loadBom(product.id);
    void loadAltBarcodes(product.id);
    openFormAndScroll();
  }

  // (171, Candela C3) BOM + alternate barcodes for the product being
  // edited. Best-effort: a failure leaves the section with an error
  // line instead of blocking the form.
  async function loadBom(productId: string) {
    setBom(null);
    setBomDraft([]);
    setBomError(null);
    try {
      const res = await apiGet<{ bom: BomLine[] }>(`/api/retail/products/${productId}/bom`);
      setBom(res.bom ?? []);
      setBomDraft(
        (res.bom ?? []).map((l) => ({ componentProductId: l.component_product_id, qty: String(l.qty) })),
      );
    } catch (e) {
      setBomError(e instanceof Error ? e.message : "Could not load the bill of materials.");
    }
  }

  async function loadAltBarcodes(productId: string) {
    setAltBarcodes(null);
    setAltError(null);
    try {
      const res = await apiGet<{ barcodes: AltBarcodeRow[] }>(`/api/retail/products/${productId}/barcodes`);
      setAltBarcodes(res.barcodes ?? []);
    } catch (e) {
      setAltError(e instanceof Error ? e.message : "Could not load alternate barcodes.");
    }
  }

  async function saveBom() {
    if (!editing) return;
    const lines = bomDraft
      .filter((l) => l.componentProductId !== "")
      .map((l) => ({ componentProductId: l.componentProductId, qty: Number(l.qty) }));
    if (lines.some((l) => !Number.isFinite(l.qty) || l.qty <= 0)) {
      setBomError("Every component quantity must be more than 0.");
      return;
    }
    setBomBusy(true);
    setBomError(null);
    try {
      const res = await apiPut<{ bom: BomLine[] }>(`/api/retail/products/${editing.id}/bom`, { lines });
      setBom(res.bom ?? []);
      setBomDraft(
        (res.bom ?? []).map((l) => ({ componentProductId: l.component_product_id, qty: String(l.qty) })),
      );
      setBomAdd(null);
      setNotice("Bill of materials saved.");
    } catch (e) {
      setBomError(e instanceof Error ? e.message : "Could not save the bill of materials.");
    } finally {
      setBomBusy(false);
    }
  }

  async function saveAltBarcode() {
    if (!editing || !altPopup) return;
    setAltBusy(true);
    setAltError(null);
    try {
      const res = await apiPost<{ barcode: AltBarcodeRow }>(`/api/retail/products/${editing.id}/barcodes`, {
        barcode: altPopup.barcode,
        label: altPopup.label.trim() === "" ? undefined : altPopup.label.trim(),
      });
      setAltBarcodes((cur) => [...(cur ?? []), res.barcode]);
      setAltPopup(null);
      setNotice(`Alternate barcode ${res.barcode.barcode} added.`);
    } catch (e) {
      setAltError(e instanceof Error ? e.message : "Could not save the barcode.");
    } finally {
      setAltBusy(false);
    }
  }

  /** Generate barcodes + print labels in one click (owner Dec 8,
   *  2026). Same mode prints `count` copies of the one code; unique
   *  mode prints each generated code once. Saved codes scan at the
   *  counter immediately. */
  async function generateAndPrintBarcodes() {
    if (!editing) return;
    const count = Math.floor(Number(genCount));
    if (!Number.isFinite(count) || count < 1 || count > 200) {
      setAltError("Labels must be between 1 and 200.");
      return;
    }
    setGenBusy(true);
    setAltError(null);
    try {
      const res = await apiPost<{
        mode: "same" | "unique";
        codes: string[];
        created: AltBarcodeRow[];
      }>(`/api/retail/products/${editing.id}/barcodes/generate`, {
        mode: genMode,
        count,
      });
      if (res.created.length > 0) {
        setAltBarcodes((cur) => [...(cur ?? []), ...res.created]);
      }
      const pricePaisa = rupeesToPaisa(draft.retailPrice.trim()) ?? 0;
      const labelCodes =
        res.mode === "same"
          ? Array.from({ length: count }, () => res.codes[0])
          : res.codes;
      printReceiptHtmlViaBrowser(
        retailStickersHtml(
          labelCodes.map((code) => ({
            name: draft.name.trim() || editing.name,
            pricePaisa,
            code,
          })),
        ),
      );
      setNotice(
        res.mode === "same"
          ? `${count} labels of barcode ${res.codes[0]} sent to print.`
          : `${res.codes.length} unique barcodes generated and sent to print — each one scans to this product.`,
      );
    } catch (e) {
      setAltError(e instanceof Error ? e.message : "Could not generate barcodes.");
    } finally {
      setGenBusy(false);
    }
  }

  async function deleteAltBarcode(barcodeId: string) {    if (!editing) return;
    if (!confirm("Remove this alternate barcode? Scans of it will stop resolving to this product.")) return;
    setAltBusy(true);
    setAltError(null);
    try {
      // apiDelete carries no body, and the route reads { id } from
      // the body — so this one goes through fetch directly.
      const res = await fetch(`/api/retail/products/${editing.id}/barcodes`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: barcodeId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Could not remove the barcode.");
      setAltBarcodes((cur) => (cur ?? []).filter((b) => b.id !== barcodeId));
    } catch (e) {
      setAltError(e instanceof Error ? e.message : "Could not remove the barcode.");
    } finally {
      setAltBusy(false);
    }
  }

  async function selectProduct(product: RetailProductRow) {
    setDetailBusy(true);
    setError(null);
    try {
      const data = await apiGet<{ product: RetailProductRow; batches: RetailBatchRow[] }>(
        `/api/retail/products/${product.id}`,
      );
      // (171, Candela C3) The BOM rides the detail panel for
      // assembly products; a failure just hides the section.
      let bom: BomLine[] | null = null;
      if (data.product.product_type === "assembly") {
        try {
          const bomRes = await apiGet<{ bom: BomLine[] }>(`/api/retail/products/${product.id}/bom`);
          bom = bomRes.bom ?? [];
        } catch {
          bom = null;
        }
      }
      setDetail({ product: data.product, batches: data.batches ?? [], bom });
    } catch (e) {
      // Fall back to the list row (which already carries the units);
      // batches stay unknown, so no stock figure is shown.
      setDetail({ product, batches: [] });
      setError(e instanceof Error ? e.message : "Failed to load product details");
    } finally {
      setDetailBusy(false);
    }
  }

  async function onDeactivate(product: RetailProductRow) {
    if (!confirm(`Deactivate product "${product.name}"? It will no longer be sold, but its stock history is kept.`)) return;
    setError(null);
    try {
      await apiDelete(`/api/retail/products/${product.id}`);
      if (detail?.product.id === product.id) setDetail(null);
      if (editing?.id === product.id) resetForm();
      await load();
      setNotice(`"${product.name}" deactivated.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Deactivate failed");
    }
  }

  // Permanent delete (owner Dec 8, 2026) — the shared
  // DeleteProductButton ran the two-step confirm and the DELETE;
  // here we only clear any open panel/form for the gone product
  // and reload the list.
  async function onProductDeleted(productId: string, name: string) {
    if (detail?.product.id === productId) setDetail(null);
    if (editing?.id === productId) resetForm();
    await load();
    setNotice(`"${name}" deleted permanently.`);
  }

  /** Form submit = validate, then show the preview. NO write here. */
  function onGoPreview(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const errs = validateProductDraft(draft);
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setStep("preview");
  }

  /** THE ONLY WRITE PATH — the preview's Confirm button. */
  async function onConfirm() {
    setBusy(true);
    setError(null);
    try {
      const payload = buildProductPayload(draft);
      if (editing) {
        await apiPut(`/api/retail/products/${editing.id}`, payload);
        setNotice(`"${draft.name.trim()}" updated.`);
      } else {
        await apiPost<{ product: RetailProductRow }>(
          "/api/retail/products",
          payload,
        );
        setNotice(`"${draft.name.trim()}" added to the catalog.`);
      }
      const wasEditing = editing;
      resetForm();
      await load();
      // Saved: form collapsed (resetForm), bring its header +
      // the success notice + list back into view.
      requestAnimationFrame(() => scrollToForm());
      if (wasEditing && detail?.product.id === wasEditing.id) setDetail(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  // ---- derived ------------------------------------------------------------
  // (170, Candela C2) Grouping + supplier name lookups for the
  // list and the detail panel.
  const groupingName = (rows: GroupingRow[], id: string | null | undefined): string | null =>
    !id ? null : (rows.find((r) => r.id === id)?.name ?? null);
  const supplierName = (id: string | null | undefined): string | null =>
    !id ? null : (suppliers.find((s) => s.id === id)?.name ?? null);
  // (speed-46810) The list is a server page: search + filters
  // already ran in SQL (same nine fields the old client
  // haystacks matched), so `products` IS the visible page — no
  // client filtering, and the header cards read the server's
  // true catalog totals, never the page.
  const visible = products;
  const shownVisible = products;
  // Category filter (owner Dec 8, 2026): the picked option, for
  // the filter bar's chip and picker value. The id is the raw
  // category name ("" = uncategorised); the sub-line carries the
  // count, so the chip reads "Category: Grocery · 120 products".
  const pickedCategory =
    categoryFilter === null
      ? null
      : (categories?.find((o) => o.id === categoryFilter) ?? null);
  const categoryChipLabel =
    categoryFilter === null
      ? null
      : pickedCategory
        ? `Category: ${pickedCategory.label} · ${pickedCategory.sub ?? ""}`.trim()
        : `Category: ${categoryFilter === "" ? "Uncategorised" : categoryFilter}`;
  const departmentName = (id: string | null): string =>
    id === null
      ? "General"
      : (departments.find((d) => d.id === id)?.name ?? "General");
  const activeCount = serverActiveCount;
  const unitCount = serverUnitCount;
  const categoryCount = serverCategoryCount;
  // Existing categories for the form's suggestion list (Xona's
  // searchable category dropdown, without its 30-char cap).
  const categoryOptions = serverCategories;

  const previewRetailPaisa = rupeesToPaisa(draft.retailPrice.trim()) ?? 0;
  const errCls = "border-red-500/60 ring-2 ring-red-500/25";
  const set = (patch: Partial<RetailProductDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const detailStock = detail ? stockFromBatches(detail.batches) : null;

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Product Definition"
        subtitle="AsanTech Retail POS — the product catalog: prices, barcodes and pack sizes for the counter."
        back="sidebar"
        tone="light"
        actions={
          <>
            <Link href="/retail/products/import" className={`${btnGhostCls} inline-flex items-center gap-1.5`}>
              <IconDownload className="h-4 w-4" /> Bulk import
            </Link>
            <Link href="/retail/prices" className={`${btnGhostCls} inline-flex items-center gap-1.5`}>
              Price Control
            </Link>
            <SafeDownloadButton
              url={
                categoryFilter === null
                  ? "/api/retail/exports/products"
                  : `/api/retail/exports/products?category=${encodeURIComponent(categoryFilter)}`
              }
              className={`${btnGhostCls} inline-flex items-center gap-1.5`}
            >
              Export CSV
            </SafeDownloadButton>
            <button type="button" onClick={startNew} className={`${btnCls} inline-flex items-center gap-1.5`}>
              <IconPlus className="h-4 w-4" /> Add product
            </button>
          </>
        }
      />

      <div className="retail-scroll space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Products" value={String(total)} sub={`${activeCount} active`} icon={<IconInventory className="h-5 w-5" />} />
        <StatCard label="Pack units" value={String(unitCount)} sub="Cartons, packs and other pack sizes" icon={<IconInventory className="h-5 w-5" />} />
        <StatCard label="Categories" value={String(categoryCount)} sub="Distinct product categories" icon={<IconInventory className="h-5 w-5" />} />
      </div>

      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      {/* ---------------- New / Edit + Preview → Confirm ---------------- */}
      <div ref={formRef} className="retail-product-form scroll-mt-4">
        <Card
          collapsible
          open={formOpen}
          onOpenChange={setFormOpen}
          title={
            step === "preview"
              ? editing
                ? `Preview changes — ${draft.name || editing.name}`
                : "Preview — new product"
              : editing
                ? `Edit product — ${editing.name}`
                : "Add product"
          }
        >
          {step === "preview" ? (
            <div className="flex flex-col">
              <div className="space-y-4 lg:max-h-[calc(100dvh-13rem)] lg:overflow-y-auto lg:pr-1">
              <p className="text-sm text-muted">
                Check everything before it goes into the catalog.{" "}
                <span className="text-ink2">Nothing is saved yet</span> — you can go
                back and edit, and the product is only written when you confirm.
              </p>
              <div className="grid gap-4 md:grid-cols-[auto_1fr] md:gap-6">
                <div>
                  <CounterCardPreview draft={draft} />
                  <p className="mt-2 max-w-60 text-center text-xs text-faint">
                    How this product appears on the counter.
                  </p>
                </div>
                <div>
                  <dl className="divide-y divide-line">
                    <SummaryRow label="Product Name">{draft.name}</SummaryRow>
                    <SummaryRow label="Product Code">{draft.sku}</SummaryRow>
                    <SummaryRow label="Barcode">{draft.barcode.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Brand">{draft.brand.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Category">{draft.category.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Line Item">{groupingName(grouping.lineItems, draft.lineItemId) ?? "—"}</SummaryRow>
                    <SummaryRow label="Sub Category">{groupingName(grouping.subcategories, draft.subcategoryId) ?? "—"}</SummaryRow>
                    <SummaryRow label="Product Group">{groupingName(grouping.productGroups, draft.productGroupId) ?? "—"}</SummaryRow>
                    <SummaryRow label="Department">{draft.departmentId ? departmentName(draft.departmentId) : "General"}</SummaryRow>
                    <SummaryRow label="Supplier">{supplierName(draft.supplierId) ?? "—"}</SummaryRow>
                    <SummaryRow label="Tax Code">{draft.taxCode.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Sales Tax (Purchase)">
                      {draft.purchaseTaxPercent.trim()
                        ? `${draft.purchaseTaxPercent.trim()}%${draft.purchaseTaxBasis ? ` at ${draft.purchaseTaxBasis === "retail" ? "Retail" : "Purchase"} Price` : ""}`
                        : "—"}
                    </SummaryRow>
                    <SummaryRow label="Sales Tax (Sales)">
                      {draft.salesTaxMode === "percent"
                        ? `${draft.salesTaxPercent.trim()}%`
                        : draft.salesTaxMode === "value"
                          ? `${formatPaisa(rupeesToPaisa(draft.salesTaxValue.trim()) ?? 0)} per bill line`
                          : draft.salesTaxMode === "exempt"
                            ? "Exempt — no tax"
                            : "Shop GST rate"}
                    </SummaryRow>
                    <SummaryRow label="Price Date">{draft.priceEffectiveDate.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Product Type">{draft.productType === "assembly" ? "Assembly (components in a later batch)" : "Basic"}</SummaryRow>
                    <SummaryRow label="Average Cost (Unit)">
                      {editing && editing.average_cost_paisa !== null && editing.average_cost_paisa !== undefined
                        ? `${formatPaisa(editing.average_cost_paisa)} per ${draft.baseUnit.trim() || "piece"}`
                        : "— (no stock yet)"}
                    </SummaryRow>
                    <SummaryRow label="Optimal">{draft.optimalStock.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Maximum">{draft.maximumStock.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Technical Detail">{draft.technicalDetail.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Internal Comments">{draft.internalComments.trim() || "—"}</SummaryRow>
                    <SummaryRow label="Attributes">
                      {[
                        draft.ageGroup.trim(),
                        draft.packagingType.trim(),
                        draft.calSeason.trim(),
                        draft.productGender.trim(),
                        draft.quality.trim(),
                        draft.lifeType.trim(),
                        draft.acquireType.trim(),
                        draft.purchaseType.trim(),
                        draft.additionalAttribute.trim(),
                      ].filter(Boolean).join(" · ") || "—"}
                    </SummaryRow>
                    <SummaryRow label="Flags">
                      {[
                        draft.notForDiscount ? "Not For Discount" : "",
                        !draft.allowPriceChange ? "No price change" : "",
                        !draft.allowBelowCostSale ? "No below-cost sale" : "",
                        draft.noBarcodePrint ? "No Barcode Print" : "",
                        draft.floatingPrice ? "Floating Price" : "",
                        !draft.userPrice ? "No user price" : "",
                      ].filter(Boolean).join(" · ") || "None"}
                    </SummaryRow>
                    <SummaryRow label="Sellable">{draft.isSellable ? "Yes — on the counter" : "No — not sold at the counter"}</SummaryRow>
                    <SummaryRow label="Cost price">
                      {draft.costPrice.trim() ? formatPaisa(rupeesToPaisa(draft.costPrice.trim()) ?? 0) : "—"}
                    </SummaryRow>
                    <SummaryRow label="Retail Price (Unit)">{formatPaisa(previewRetailPaisa)}</SummaryRow>
                    <SummaryRow label="Default Discount">
                      {draft.defaultDiscountValue.trim() === ""
                        ? "—"
                        : draft.defaultDiscountType === "percent"
                          ? `${draft.defaultDiscountValue.trim()}% off`
                          : `${formatPaisa(rupeesToPaisa(draft.defaultDiscountValue.trim()) ?? 0)} off`}
                    </SummaryRow>
                    <SummaryRow label="Base unit">{draft.baseUnit.trim() || "piece"}</SummaryRow>
                    <SummaryRow label="Minimum">
                      {draft.lowStockAlert.trim() === ""
                        ? "Shop default"
                        : `${draft.lowStockAlert.trim()} ${draft.baseUnit.trim() || "piece"}`}
                    </SummaryRow>
                    <SummaryRow label="Shelf life">
                      {draft.shelfLifeDays.trim() === ""
                        ? "No auto-expiry"
                        : `${draft.shelfLifeDays.trim()} days — finished goods expire this long after production`}
                    </SummaryRow>
                    <SummaryRow label="Active">{draft.isActive ? "Yes — sold at the counter" : "No — deactivated"}</SummaryRow>
                  </dl>
                  <p className="mb-2 mt-5 text-sm font-medium text-ink2">Pack sizes</p>
                  <UnitsMatrix
                    baseUnit={draft.baseUnit.trim() || "piece"}
                    productRetailPaisa={previewRetailPaisa}
                    units={draft.units
                      .filter((u) => u.unitName.trim())
                      .map((u) => ({
                        unitName: u.unitName.trim(),
                        barcode: u.barcode.trim() || null,
                        factor: u.factorToBase.trim() || "1",
                        retailPaisa: u.retailPrice.trim() ? rupeesToPaisa(u.retailPrice.trim()) : null,
                      }))}
                  />
                </div>
              </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <button type="button" className={btnGhostCls} disabled={busy} onClick={() => setStep("form")}>
                  ← Edit
                </button>
                <button type="button" className={btnCls} disabled={busy} onClick={() => void onConfirm()}>
                  {busy ? "Saving…" : editing ? "Confirm & Save changes" : "Confirm & Add product"}
                </button>
                <button type="button" className={btnGhostCls} disabled={busy} onClick={cancelForm}>
                  Cancel
                </button>
              </div>
              <ErrorBox error={error} onDismiss={() => setError(null)} />
            </div>
          ) : (
            <form onSubmit={onGoPreview} onKeyDown={handleEnterToNextField} className="flex flex-col">
              {/* Candela C2: the dense grouped Product Definition
                  form — Identity, Classification, Attributes,
                  Supplier & Tax, Pricing, Inventory, Notes — in
                  AsanTech styling, English UI. Dec 1 compact pass
                  (owner order): collapsible open/close sections in
                  a bounded scroll region, small dense fields, the
                  Active + Preview/Cancel actions pinned in the
                  footer below — presentation only. Dec 2 tightening
                  (owner: helper lines under fields make extra space,
                  labels belong in placeholders, Candela fields sit
                  close together): text/number inputs carry their
                  label in the placeholder (aria-label keeps the
                  name), helper lines removed, sections read as
                  tidy divider rows with the green accent bar.
                  Dec 2 Candela-density pass (owner reference photo:
                  label LEFT, field RIGHT, tight rows, grouped
                  boxes, everything on one screen): fields are
                  label-left rows, sections are compact bordered
                  groups packed in two columns, placeholders carry
                  only the example — structure Candela, colours
                  AsanTech. */}
              <div className="lg:columns-2 lg:gap-2 lg:max-h-[calc(100dvh-12rem)] lg:overflow-y-auto lg:pr-1">
              <FormSection
                title="Identity"
                defaultOpen
                hasError={Boolean(fieldErrors.name || fieldErrors.sku)}
              >
                <div className="grid gap-y-1">
                <Row label="Product name">
                  <input
                    ref={nameInputRef}
                    value={draft.name}
                    onChange={(e) => { set({ name: e.target.value }); if (fieldErrors.name) setFieldErrors((f) => ({ ...f, name: undefined })); }}
                    className={`${inputCls} ${fieldErrors.name ? errCls : ""}`}
                    placeholder="e.g. Pepsi 500ml"
                    aria-label="Product name"
                    aria-invalid={Boolean(fieldErrors.name)}
                  />
                  {fieldErrors.name && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.name}</span>}
                </Row>
                <Row label="Product Code">
                  <input
                    value={draft.sku}
                    onChange={(e) => { set({ sku: e.target.value }); if (fieldErrors.sku) setFieldErrors((f) => ({ ...f, sku: undefined })); }}
                    className={`${inputCls} ${fieldErrors.sku ? errCls : ""}`}
                    placeholder="e.g. PEP-500"
                    aria-label="Product Code"
                    aria-invalid={Boolean(fieldErrors.sku)}
                  />
                  {fieldErrors.sku && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.sku}</span>}
                </Row>
                <Row label="Barcode">
                  <span className="flex gap-2">
                    <input value={draft.barcode} onChange={(e) => set({ barcode: e.target.value })} className={inputCls} placeholder="e.g. 8961100000000" aria-label="Barcode" />
                    <button
                      type="button"
                      className={`${btnGhostCls} shrink-0`}
                      onClick={() => set({ barcode: generateBarcode12() })}
                      title="Generate a new 12-digit barcode"
                    >
                      Generate
                    </button>
                  </span>
                </Row>
                <Row label="Brand">
                  <input value={draft.brand} onChange={(e) => set({ brand: e.target.value })} className={inputCls} placeholder="e.g. Pepsi" aria-label="Brand" />
                </Row>
                </div>
              </FormSection>
              <FormSection title="Classification">
                <div className="grid gap-y-1">
                <Row label="Category">
                  <input
                    value={draft.category}
                    onChange={(e) => set({ category: e.target.value })}
                    className={inputCls}
                    placeholder="e.g. Drinks"
                    aria-label="Category"
                    list="retail-category-options"
                  />
                  <datalist id="retail-category-options">
                    {categoryOptions.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </Row>
                <Row label="Line Item">
                  <span className="flex gap-2">
                    <select
                      className={selectCls}
                      value={draft.lineItemId}
                      onChange={(e) => set({ lineItemId: e.target.value })}
                      aria-label="Line item"
                    >
                      <option value="">No line item</option>
                      {grouping.lineItems.map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`${btnGhostCls} shrink-0`}
                      onClick={() => { setGroupingError(null); setGroupingPopup({ kind: "line-item", name: "", parentId: "" }); }}
                      title="Add a new line item"
                    >
                      + Add
                    </button>
                  </span>
                </Row>
                <Row label="Sub Category">
                  <span className="flex gap-2">
                    <select
                      className={selectCls}
                      value={draft.subcategoryId}
                      onChange={(e) => set({ subcategoryId: e.target.value })}
                      aria-label="Sub category"
                    >
                      <option value="">No sub-category</option>
                      {grouping.subcategories.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                          {groupingName(grouping.lineItems, g.parent_id)
                            ? ` — under ${groupingName(grouping.lineItems, g.parent_id)}`
                            : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`${btnGhostCls} shrink-0`}
                      onClick={() => { setGroupingError(null); setGroupingPopup({ kind: "subcategory", name: "", parentId: draft.lineItemId }); }}
                      title="Add a new sub-category"
                    >
                      + Add
                    </button>
                  </span>
                </Row>
                <Row label="Product Group">
                  <span className="flex gap-2">
                    <select
                      className={selectCls}
                      value={draft.productGroupId}
                      onChange={(e) => set({ productGroupId: e.target.value })}
                      aria-label="Product group"
                    >
                      <option value="">No product group</option>
                      {grouping.productGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                          {groupingName(grouping.subcategories, g.parent_id)
                            ? ` — under ${groupingName(grouping.subcategories, g.parent_id)}`
                            : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`${btnGhostCls} shrink-0`}
                      onClick={() => { setGroupingError(null); setGroupingPopup({ kind: "product-group", name: "", parentId: draft.subcategoryId }); }}
                      title="Add a new product group"
                    >
                      + Add
                    </button>
                  </span>
                </Row>
                {departments.length > 0 && (
                  <Row label="Department">
                    <select
                      className={selectCls}
                      value={draft.departmentId}
                      onChange={(e) => set({ departmentId: e.target.value })}
                    >
                      <option value="">General</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </Row>
                )}
                </div>
              </FormSection>
              <FormSection
                title="Pricing & stock"
                defaultOpen
                hasError={Boolean(
                  fieldErrors.lowStockAlert ||
                    fieldErrors.shelfLifeDays ||
                    fieldErrors.baseUnit ||
                    fieldErrors.costPrice ||
                    fieldErrors.retailPrice ||
                    fieldErrors.defaultDiscountValue,
                )}
              >
                <div className="grid gap-y-1">
                <Row label="Minimum stock">
                  <input
                    value={draft.lowStockAlert}
                    onChange={(e) => { set({ lowStockAlert: e.target.value }); if (fieldErrors.lowStockAlert) setFieldErrors((f) => ({ ...f, lowStockAlert: undefined })); }}
                    className={`${inputCls} ${fieldErrors.lowStockAlert ? errCls : ""}`}
                    placeholder="e.g. 5"
                    inputMode="numeric"
                    aria-label="Minimum"
                    aria-invalid={Boolean(fieldErrors.lowStockAlert)}
                  />
                  {fieldErrors.lowStockAlert && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.lowStockAlert}</span>}
                </Row>
                <Row label="Shelf life (days)">
                  <input
                    value={draft.shelfLifeDays}
                    onChange={(e) => { set({ shelfLifeDays: e.target.value }); if (fieldErrors.shelfLifeDays) setFieldErrors((f) => ({ ...f, shelfLifeDays: undefined })); }}
                    className={`${inputCls} ${fieldErrors.shelfLifeDays ? errCls : ""}`}
                    placeholder="e.g. 7"
                    inputMode="numeric"
                    aria-label="Shelf life (days)"
                    aria-invalid={Boolean(fieldErrors.shelfLifeDays)}
                  />
                  {fieldErrors.shelfLifeDays && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.shelfLifeDays}</span>}
                </Row>
                <div className="flex items-center">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={draft.isSellable}
                      onChange={(e) => set({ isSellable: e.target.checked })}
                    />
                    Sellable on the counter
                  </label>
                </div>
                <Row label="Base unit">
                  <input
                    value={draft.baseUnit}
                    onChange={(e) => { set({ baseUnit: e.target.value }); if (fieldErrors.baseUnit) setFieldErrors((f) => ({ ...f, baseUnit: undefined })); }}
                    className={`${inputCls} ${fieldErrors.baseUnit ? errCls : ""}`}
                    placeholder="e.g. piece"
                    aria-label="Base unit"
                    aria-invalid={Boolean(fieldErrors.baseUnit)}
                  />
                  {fieldErrors.baseUnit && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.baseUnit}</span>}
                </Row>
                <Row label="Cost price (Rs)">
                  <input
                    inputMode="decimal"
                    value={draft.costPrice}
                    onChange={(e) => { set({ costPrice: e.target.value }); if (fieldErrors.costPrice) setFieldErrors((f) => ({ ...f, costPrice: undefined })); }}
                    className={`${inputCls} ${fieldErrors.costPrice ? errCls : ""}`}
                    placeholder="e.g. 60.00"
                    aria-label="Cost price (Rs)"
                    aria-invalid={Boolean(fieldErrors.costPrice)}
                  />
                  {fieldErrors.costPrice && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.costPrice}</span>}
                </Row>
                <Row label="Retail Price (Unit)">
                  <input
                    inputMode="decimal"
                    value={draft.retailPrice}
                    onChange={(e) => { set({ retailPrice: e.target.value }); if (fieldErrors.retailPrice) setFieldErrors((f) => ({ ...f, retailPrice: undefined })); }}
                    className={`${inputCls} ${fieldErrors.retailPrice ? errCls : ""}`}
                    placeholder="e.g. 80.00"
                    aria-label="Retail Price (Unit)"
                    aria-invalid={Boolean(fieldErrors.retailPrice)}
                  />
                  {fieldErrors.retailPrice && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.retailPrice}</span>}
                </Row>
                {/* (Dec 2, owner order — one-price wholesale:
                    "product ki price ab ak e hogi") The Wholesale
                    Price field is gone: one price per product. In
                    Wholesale the cashier types the price himself
                    at the counter. The DB column stays (no
                    migration); counter pricing no longer reads
                    it. */}
                {/* (Dec 2, owner order) Default Discount — the
                    standing discount on this product (Rs 70 item,
                    Rs 5 off). Backed by the product's discount
                    scheme; a Promotion-page flat/percent scheme
                    for the product shows here too. Blank = none. */}
                <Row label="Default Discount">
                  <div className="flex gap-2">
                    <span className="w-[62px] shrink-0">
                      <select
                        className={selectCls}
                        value={draft.defaultDiscountType}
                        onChange={(e) => set({ defaultDiscountType: e.target.value as "flat" | "percent" })}
                        aria-label="Default Discount type"
                      >
                        <option value="flat">Rs</option>
                        <option value="percent">%</option>
                      </select>
                    </span>
                    <input
                      inputMode="decimal"
                      value={draft.defaultDiscountValue}
                      onChange={(e) => { set({ defaultDiscountValue: e.target.value }); if (fieldErrors.defaultDiscountValue) setFieldErrors((f) => ({ ...f, defaultDiscountValue: undefined })); }}
                      className={`${inputCls} ${fieldErrors.defaultDiscountValue ? errCls : ""}`}
                      placeholder={draft.defaultDiscountType === "percent" ? "e.g. 10" : "e.g. 5.00"}
                      aria-label="Default Discount"
                      aria-invalid={Boolean(fieldErrors.defaultDiscountValue)}
                    />
                  </div>
                  {fieldErrors.defaultDiscountValue && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.defaultDiscountValue}</span>}
                </Row>
                </div>
                <p className="mt-1 text-xs text-muted">
                  <a href="/retail/prices" className="font-semibold text-emerald-400 underline underline-offset-2">Change Price</a>
                </p>
              </FormSection>
              <FormSection title="Attributes">
                <div className="grid gap-y-1">
                  <Row label="Age Group">
                    <input value={draft.ageGroup} onChange={(e) => set({ ageGroup: e.target.value })} className={inputCls} placeholder="e.g. Adult" aria-label="Age Group" />
                  </Row>
                  <Row label="Packaging Type">
                    <input value={draft.packagingType} onChange={(e) => set({ packagingType: e.target.value })} className={inputCls} placeholder="e.g. Box" aria-label="Packaging Type" />
                  </Row>
                  <Row label="Cal. Season">
                    <input value={draft.calSeason} onChange={(e) => set({ calSeason: e.target.value })} className={inputCls} placeholder="e.g. Winter" aria-label="Cal. Season" />
                  </Row>
                  <Row label="Product Gender">
                    <input value={draft.productGender} onChange={(e) => set({ productGender: e.target.value })} className={inputCls} placeholder="e.g. Unisex" aria-label="Product Gender" />
                  </Row>
                  <Row label="Quality">
                    <input value={draft.quality} onChange={(e) => set({ quality: e.target.value })} className={inputCls} placeholder="e.g. Premium" aria-label="Quality" />
                  </Row>
                  <Row label="Life Type">
                    <input value={draft.lifeType} onChange={(e) => set({ lifeType: e.target.value })} className={inputCls} placeholder="e.g. Long life" aria-label="Life Type" />
                  </Row>
                  <Row label="Acquire Type">
                    <input value={draft.acquireType} onChange={(e) => set({ acquireType: e.target.value })} className={inputCls} placeholder="e.g. Purchase" aria-label="Acquire Type" />
                  </Row>
                  <Row label="Purchase Type">
                    <input value={draft.purchaseType} onChange={(e) => set({ purchaseType: e.target.value })} className={inputCls} placeholder="e.g. Local" aria-label="Purchase Type" />
                  </Row>
                  <Row label="Additional Attribute">
                    <input value={draft.additionalAttribute} onChange={(e) => set({ additionalAttribute: e.target.value })} className={inputCls} placeholder="e.g. Halal certified" aria-label="Additional Attribute" />
                  </Row>
                </div>
              </FormSection>
              <FormSection
                title="Supplier & tax"
                hasError={Boolean(
                  fieldErrors.purchaseTaxPercent ||
                    fieldErrors.salesTaxPercent ||
                    fieldErrors.salesTaxValue,
                )}
              >
                <div className="grid gap-y-1">
                  <Row label="Supplier">
                    <select
                      className={selectCls}
                      value={draft.supplierId}
                      onChange={(e) => set({ supplierId: e.target.value })}
                      aria-label="Supplier"
                    >
                      <option value="">No supplier</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </Row>
                  <Row label="Tax Code">
                    <input value={draft.taxCode} onChange={(e) => set({ taxCode: e.target.value })} className={inputCls} placeholder="e.g. GST-STD" aria-label="Tax Code" />
                  </Row>
                  <Row label="Sales Tax (Purchase) %">
                    <input
                      value={draft.purchaseTaxPercent}
                      onChange={(e) => { set({ purchaseTaxPercent: e.target.value }); if (fieldErrors.purchaseTaxPercent) setFieldErrors((f) => ({ ...f, purchaseTaxPercent: undefined })); }}
                      className={`${inputCls} ${fieldErrors.purchaseTaxPercent ? errCls : ""}`}
                      placeholder="e.g. 2.5"
                      inputMode="decimal"
                      aria-label="Sales Tax (Purchase)"
                      aria-invalid={Boolean(fieldErrors.purchaseTaxPercent)}
                    />
                    {fieldErrors.purchaseTaxPercent && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.purchaseTaxPercent}</span>}
                  </Row>
                  <Row label="Sales Tax (Purchase) Basis">
                    <select
                      className={selectCls}
                      value={draft.purchaseTaxBasis}
                      onChange={(e) => set({ purchaseTaxBasis: e.target.value })}
                      aria-label="Purchase tax basis"
                    >
                      <option value="">Not set</option>
                      <option value="retail">At Retail Price</option>
                      <option value="purchase">At Purchase Price</option>
                    </select>
                  </Row>
                  <Row label="Sales Tax (Sales)">
                    <select
                      className={selectCls}
                      value={draft.salesTaxMode}
                      onChange={(e) => set({ salesTaxMode: e.target.value })}
                      aria-label="Sales tax mode"
                    >
                      <option value="inherit">Shop GST rate (default)</option>
                      <option value="percent">Own rate (%)</option>
                      <option value="value">Fixed value (Rs per bill line)</option>
                      <option value="exempt">Exempt — no tax</option>
                    </select>
                  </Row>
                  {draft.salesTaxMode === "percent" && (
                    <Row label="Percentage">
                      <input
                        value={draft.salesTaxPercent}
                        onChange={(e) => { set({ salesTaxPercent: e.target.value }); if (fieldErrors.salesTaxPercent) setFieldErrors((f) => ({ ...f, salesTaxPercent: undefined })); }}
                        className={`${inputCls} ${fieldErrors.salesTaxPercent ? errCls : ""}`}
                        placeholder="e.g. 5"
                        inputMode="decimal"
                        aria-label="Percentage"
                        aria-invalid={Boolean(fieldErrors.salesTaxPercent)}
                      />
                      {fieldErrors.salesTaxPercent && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.salesTaxPercent}</span>}
                    </Row>
                  )}
                  {draft.salesTaxMode === "value" && (
                    <Row label="Value">
                      <input
                        value={draft.salesTaxValue}
                        onChange={(e) => { set({ salesTaxValue: e.target.value }); if (fieldErrors.salesTaxValue) setFieldErrors((f) => ({ ...f, salesTaxValue: undefined })); }}
                        className={`${inputCls} ${fieldErrors.salesTaxValue ? errCls : ""}`}
                        placeholder="Rs per bill line — e.g. 2.50"
                        inputMode="decimal"
                        aria-label="Value"
                        aria-invalid={Boolean(fieldErrors.salesTaxValue)}
                      />
                      {fieldErrors.salesTaxValue && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.salesTaxValue}</span>}
                    </Row>
                  )}
                </div>
              </FormSection>
              <FormSection
                title="Price details"
                hasError={Boolean(fieldErrors.priceEffectiveDate)}
              >
                <div className="grid gap-y-1">
                  <Row label="Price Date">
                    <input
                      type="date"
                      value={draft.priceEffectiveDate}
                      onChange={(e) => { set({ priceEffectiveDate: e.target.value }); if (fieldErrors.priceEffectiveDate) setFieldErrors((f) => ({ ...f, priceEffectiveDate: undefined })); }}
                      className={`${inputCls} ${fieldErrors.priceEffectiveDate ? errCls : ""}`}
                      aria-invalid={Boolean(fieldErrors.priceEffectiveDate)}
                    />
                    {fieldErrors.priceEffectiveDate && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.priceEffectiveDate}</span>}
                  </Row>
                  <Row label="Product Type">
                    <select
                      className={selectCls}
                      value={draft.productType}
                      onChange={(e) => set({ productType: e.target.value })}
                      aria-label="Product type"
                    >
                      <option value="basic">Basic</option>
                      <option value="assembly">Assembly</option>
                    </select>
                  </Row>
                  {editing && editing.average_cost_paisa !== null && editing.average_cost_paisa !== undefined && (
                    <Row label="Average Cost (Unit)">
                      <p className="text-sm font-medium text-ink">{formatPaisa(editing.average_cost_paisa)} per {draft.baseUnit.trim() || "piece"}</p>
                    </Row>
                  )}
                </div>
              </FormSection>
              <FormSection
                title="Inventory Level"
                hasError={Boolean(fieldErrors.optimalStock || fieldErrors.maximumStock)}
              >
                <div className="grid gap-y-1">
                  <Row label="Optimal stock">
                    <input
                      value={draft.optimalStock}
                      onChange={(e) => { set({ optimalStock: e.target.value }); if (fieldErrors.optimalStock) setFieldErrors((f) => ({ ...f, optimalStock: undefined })); }}
                      className={`${inputCls} ${fieldErrors.optimalStock ? errCls : ""}`}
                      placeholder="e.g. 20"
                      inputMode="numeric"
                      aria-label="Optimal"
                      aria-invalid={Boolean(fieldErrors.optimalStock)}
                    />
                    {fieldErrors.optimalStock && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.optimalStock}</span>}
                  </Row>
                  <Row label="Maximum stock">
                    <input
                      value={draft.maximumStock}
                      onChange={(e) => { set({ maximumStock: e.target.value }); if (fieldErrors.maximumStock) setFieldErrors((f) => ({ ...f, maximumStock: undefined })); }}
                      className={`${inputCls} ${fieldErrors.maximumStock ? errCls : ""}`}
                      placeholder="e.g. 50"
                      inputMode="numeric"
                      aria-label="Maximum"
                      aria-invalid={Boolean(fieldErrors.maximumStock)}
                    />
                    {fieldErrors.maximumStock && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.maximumStock}</span>}
                  </Row>
                </div>
              </FormSection>
              <FormSection title="Notes">
                <div className="grid gap-y-1">
                  <Row label="Technical Detail" alignTop>
                    <textarea
                      value={draft.technicalDetail}
                      onChange={(e) => set({ technicalDetail: e.target.value })}
                      className={inputCls}
                      rows={2}
                      placeholder="e.g. Packed in 900g boxes, 12 per carton"
                      aria-label="Technical Detail"
                    />
                  </Row>
                  <Row label="Internal Comments (staff only)" alignTop>
                    <textarea
                      value={draft.internalComments}
                      onChange={(e) => set({ internalComments: e.target.value })}
                      className={inputCls}
                      rows={2}
                      placeholder="e.g. Do not put on the front shelf"
                      aria-label="Internal Comments"
                    />
                  </Row>
                </div>
              </FormSection>
              <FormSection title="Product flags">
                <div className="grid gap-x-3 gap-y-1 sm:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.notForDiscount} onChange={(e) => set({ notForDiscount: e.target.checked })} />
                    <span>Not For Discount</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.allowPriceChange} onChange={(e) => set({ allowPriceChange: e.target.checked })} />
                    <span>Allow price change</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.allowBelowCostSale} onChange={(e) => set({ allowBelowCostSale: e.target.checked })} />
                    <span>Allow below cost sale</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.noBarcodePrint} onChange={(e) => set({ noBarcodePrint: e.target.checked })} />
                    <span>No Barcode Print</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.floatingPrice} onChange={(e) => set({ floatingPrice: e.target.checked })} />
                    <span>Floating Price</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked={draft.userPrice} onChange={(e) => set({ userPrice: e.target.checked })} />
                    <span>User Price</span>
                  </label>
                </div>
              </FormSection>

              {/* Dec 2 Candela-density pass: Alternate Barcodes sits
                  BEFORE the wide Pack sizes section so no half-width
                  box follows a column-spanning box — Chrome fragments
                  a bordered box that follows a spanner across the
                  column boundary (empty box artifact). */}
              {/* (171, Candela C3) Alternate barcodes — the dedicated
                  list Candela's Nested/Alternate Barcodes tab carries.
                  Nested unit barcodes (from the pack sizes below) are
                  shown read-only; alternates are added/removed here
                  and save immediately, like the grouping popups. */}
              <FormSection
                key={`alt-${editing?.id ?? "new"}`}
                title={`Alternate Barcodes${altBarcodes && altBarcodes.length > 0 ? ` (${altBarcodes.length})` : ""}`}
                defaultOpen
                wide
              >
                {!editing ? (
                  <p className="text-sm text-muted">Save the product first, then add alternate barcodes.</p>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-muted">
                      Every barcode below scans to this product — counter, stock audit, GRN receive and search.
                    </p>
                    {(draft.units ?? [])
                      .filter((u) => u.barcode.trim())
                      .map((u, i) => (
                        <div key={`unit-${i}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset/30 px-3 py-2">
                          <span className="rounded-md bg-white px-2 py-1">
                            <BarcodeSvg value={u.barcode.trim()} height={22} moduleWidth={1} showValue={false} />
                          </span>
                          <span className="text-sm text-ink">
                            {u.barcode.trim()}
                            <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                              {u.unitName.trim() || "Pack"} · nested
                            </span>
                          </span>
                        </div>
                      ))}
                    {(altBarcodes ?? []).map((b) => (
                      <div key={b.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-inset/30 px-3 py-2">
                        <span className="rounded-md bg-white px-2 py-1">
                          <BarcodeSvg value={b.barcode} height={22} moduleWidth={1} showValue={false} />
                        </span>
                        <span className="min-w-0 flex-1 text-sm text-ink">
                          {b.barcode}
                          {b.label ? <span className="ml-2 text-xs text-muted">— {b.label}</span> : null}
                        </span>
                        <button type="button" className={btnDangerCls} disabled={altBusy} onClick={() => void deleteAltBarcode(b.id)}>
                          Remove
                        </button>
                      </div>
                    ))}
                    {altBarcodes !== null && altBarcodes.length === 0 && (draft.units ?? []).filter((u) => u.barcode.trim()).length === 0 && (
                      <p className="text-sm text-muted">No alternate barcodes yet.</p>
                    )}
                    {altError && (
                      <p className="text-sm text-red-300 flex items-start justify-between gap-2">
                        <span className="min-w-0 flex-1">{altError}</span>
                        <button type="button" onClick={() => setAltError(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
                      </p>
                    )}
                    <button type="button" className={btnGhostCls} onClick={() => setAltPopup({ barcode: "", label: "" })}>
                      + Add alternate barcode
                    </button>
                    {/* Multiple barcode generation (owner Dec 8, 2026):
                        generate + print in one click. */}
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-3">
                      <p className="text-sm font-semibold text-ink">Generate barcodes &amp; print labels</p>
                      <p className="mt-0.5 text-xs text-muted">
                        No company barcode? Generate your own here — printed labels scan to this product straight away.
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <div className="flex overflow-hidden rounded-lg border border-line" role="group" aria-label="Barcode generation mode">
                          <button
                            type="button"
                            aria-pressed={genMode === "same"}
                            onClick={() => setGenMode("same")}
                            className={`px-3 py-1.5 text-sm font-medium ${genMode === "same" ? "bg-emerald-600 text-white" : "bg-inset text-muted"}`}
                          >
                            Same barcode, many labels
                          </button>
                          <button
                            type="button"
                            aria-pressed={genMode === "unique"}
                            onClick={() => setGenMode("unique")}
                            className={`px-3 py-1.5 text-sm font-medium ${genMode === "unique" ? "bg-emerald-600 text-white" : "bg-inset text-muted"}`}
                          >
                            Unique series
                          </button>
                        </div>
                        <label className="flex items-center gap-2 text-sm text-muted">
                          Labels
                          <input
                            type="number"
                            min="1"
                            max="200"
                            value={genCount}
                            onChange={(e) => setGenCount(e.target.value)}
                            className="w-20 rounded-lg border border-line bg-inset px-2 py-1.5 text-center text-ink"
                            aria-label="Number of labels"
                          />
                        </label>
                        <button type="button" className={btnCls} disabled={genBusy} onClick={() => void generateAndPrintBarcodes()}>
                          {genBusy ? "Generating…" : "Generate & Print"}
                        </button>
                      </div>
                      <p className="mt-1.5 text-xs text-muted">
                        {genMode === "same"
                          ? "One barcode, printed on every label — best for shelf stickers."
                          : "A different barcode on every label, in series — best when every piece needs its own number."}
                      </p>
                      <p className="mt-2 text-sm">
                        <Link
                          href={`/retail/stock/label-templates?product=${editing.id}`}
                          className="font-medium text-emerald-300 transition hover:text-emerald-200"
                        >
                          Barcode Labels — all sticker templates for this product →
                        </Link>
                      </p>
                    </div>
                  </div>
                )}
              </FormSection>

              <FormSection key={`child-${editing?.id ?? "new"}`} title="Child Items (Nested Barcodes)" hasError={Boolean(fieldErrors.units)} wide>
                <p className="mb-2 text-xs text-muted">
                  This product is the parent. Each child item has its own barcode and price — a carton,
                  a pack, or a smaller size like 500G of a 1KG parent (contains 0.5). Scanning the child
                  barcode sells that child item; stock is counted in {draft.baseUnit.trim() || "piece"}s,
                  so it always stays exact. The Default Discount divides the same way: Rs 100 off the
                  parent is Rs 50 off a 0.5 child.
                </p>
                {draft.units.some((u) => Number(u.factorToBase) > 1) && (
                  <p className="mb-2 inline-block rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-semibold text-emerald-300">
                    {nestedChainLabel(
                      draft.units.map((u) => ({
                        unitName: u.unitName.trim(),
                        factorToBase: Number(u.factorToBase) || 0,
                        barcode: u.barcode.trim() || null,
                        retailPricePaisa: null,
                      })),
                      draft.baseUnit.trim() || "piece",
                    )}
                  </p>
                )}
                <div className="space-y-2">
                  {draft.units.map((u, i) => (
                    // (Dec 2, one-price wholesale) One price per
                    // pack size too — the unit Wholesale Price
                    // input is gone with the product's.
                    <div key={i} className="rounded-xl border border-line bg-inset/30 px-3 py-2">
                      <div className="grid gap-2 md:grid-cols-[1fr_1fr_auto_0.6fr_1fr_auto]">
                        <input value={u.unitName} onChange={(e) => set({ units: draft.units.map((x, j) => (j === i ? { ...x, unitName: e.target.value } : x)) })} className={inputCls} placeholder="Carton" aria-label="Unit name" />
                        <input value={u.barcode} onChange={(e) => set({ units: draft.units.map((x, j) => (j === i ? { ...x, barcode: e.target.value } : x)) })} className={inputCls} placeholder="Level barcode" aria-label="Unit barcode" />
                        <button
                          type="button"
                          className={btnGhostCls}
                          title="Generate a barcode for this level"
                          onClick={() => set({ units: draft.units.map((x, j) => (j === i ? { ...x, barcode: generateBarcode12() } : x)) })}
                        >
                          Generate
                        </button>
                        <input value={u.factorToBase} onChange={(e) => set({ units: draft.units.map((x, j) => (j === i ? { ...x, factorToBase: e.target.value } : x)) })} className={inputCls} placeholder="Contains (e.g. 120)" inputMode="decimal" aria-label="Pieces in this level" />
                        <input value={u.retailPrice} onChange={(e) => set({ units: draft.units.map((x, j) => (j === i ? { ...x, retailPrice: e.target.value } : x)) })} className={inputCls} placeholder="Level Price Rs" inputMode="decimal" aria-label="Unit retail price" />
                        <button type="button" className={btnDangerCls} onClick={() => set({ units: draft.units.filter((_, j) => j !== i) })}>Remove</button>
                      </div>
                      {Number(u.factorToBase) > 0 && Number(u.factorToBase) !== 1 && (
                        <p className="mt-1 text-xs text-muted">
                          Child of {draft.name.trim() || "this product"} — 1 {u.unitName.trim() || "child item"} = {u.factorToBase} {draft.baseUnit.trim() || "piece"} ({childFactorLabel(Number(u.factorToBase))})
                          {u.barcode.trim() ? ` · scan ${u.barcode.trim()} to sell one ${u.unitName.trim() || "child item"}` : " · add or generate its barcode so it can be scanned"}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
                {fieldErrors.units && <span className="mt-1 block text-xs font-normal text-red-300">{fieldErrors.units}</span>}
                <button type="button" className={`${btnGhostCls} mt-2`} onClick={() => set({ units: [...draft.units, { ...emptyUnitDraft }] })}>
                  + Add child item (carton / pack / smaller size)
                </button>
              </FormSection>

              {/* (171, Candela C3) Assembly (BOM) — only for assembly
                  products. The definition lives here on the product;
                  the assemble / unassemble actions run on the
                  Assembly page under Stock. */}
              {draft.productType === "assembly" && (
                <FormSection title="Assembly (Bill of Materials)" defaultOpen wide>
                  {!editing ? (
                    <p className="text-sm text-muted">Save the product first, then define its bill of materials.</p>
                  ) : (
                    <div className="space-y-1">
                      {bomDraft.map((line, i) => {
                        const product = products.find((p) => p.id === line.componentProductId);
                        const stock = bom?.find((b) => b.component_product_id === line.componentProductId)?.stock_qty;
                        return (
                          <div key={i} className="grid gap-2 md:grid-cols-[1fr_0.5fr_auto]">
                            <select
                              className={selectCls}
                              value={line.componentProductId}
                              onChange={(e) =>
                                setBomDraft(bomDraft.map((x, j) => (j === i ? { ...x, componentProductId: e.target.value } : x)))
                              }
                              aria-label="Component product"
                            >
                              <option value="">Pick a component…</option>
                              {products
                                .filter((p) => p.id !== editing.id && p.is_active)
                                .map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.sku})
                                  </option>
                                ))}
                            </select>
                            <input
                              className={inputCls}
                              type="number"
                              min="0"
                              step="any"
                              value={line.qty}
                              onChange={(e) =>
                                setBomDraft(bomDraft.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))
                              }
                              placeholder="Qty per unit"
                              aria-label="Quantity per finished unit"
                            />
                            <button
                              type="button"
                              className={btnDangerCls}
                              onClick={() => setBomDraft(bomDraft.filter((_, j) => j !== i))}
                            >
                              Remove
                            </button>
                            {product && (
                              <span className="text-xs text-muted md:col-span-3">
                                {stock !== undefined ? `${stock} on hand` : ""}
                              </span>
                            )}
                          </div>
                        );
                      })}
                      {bomAdd && (
                        <div className="grid gap-2 md:grid-cols-[1fr_0.5fr_auto]">
                          <select
                            className={selectCls}
                            value={bomAdd.componentProductId}
                            onChange={(e) => setBomAdd({ ...bomAdd, componentProductId: e.target.value })}
                            aria-label="Component product"
                          >
                            <option value="">Pick a component…</option>
                            {products
                              .filter((p) => p.id !== editing.id && p.is_active)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.sku})
                                </option>
                              ))}
                          </select>
                          <input
                            className={inputCls}
                            type="number"
                            min="0"
                            step="any"
                            value={bomAdd.qty}
                            onChange={(e) => setBomAdd({ ...bomAdd, qty: e.target.value })}
                            placeholder="Qty per unit"
                            aria-label="Quantity per finished unit"
                          />
                          <button
                            type="button"
                            className={btnGhostCls}
                            disabled={!bomAdd.componentProductId}
                            onClick={() => {
                              setBomDraft([...bomDraft, bomAdd]);
                              setBomAdd(null);
                            }}
                          >
                            Add
                          </button>
                        </div>
                      )}
                      {bomError && (
                        <p className="text-sm text-red-300 flex items-start justify-between gap-2">
                          <span className="min-w-0 flex-1">{bomError}</span>
                          <button type="button" onClick={() => setBomError(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={btnGhostCls} onClick={() => setBomAdd({ componentProductId: "", qty: "1" })}>
                          + Add component
                        </button>
                        <button type="button" className={btnCls} disabled={bomBusy} onClick={() => void saveBom()}>
                          {bomBusy ? "Saving…" : "Save bill of materials"}
                        </button>
                      </div>
                    </div>
                  )}
                </FormSection>
              )}

              {editing && (
                <FormSection title="Quantity price tiers" wide>
                  <TierEditor
                    productId={editing.id}
                    units={(editing.units ?? []).map((u) => ({ id: u.id, unit_name: u.unit_name }))}
                  />
                </FormSection>
              )}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.isActive} onChange={(e) => set({ isActive: e.target.checked })} />
                  Active
                </label>
                <div className="ml-auto flex items-center gap-2">
                  <button type="submit" className={btnCls}>{editing ? "Preview changes →" : "Preview product →"}</button>
                  <button type="button" className={btnGhostCls} onClick={cancelForm}>Cancel</button>
                </div>
              </div>
              <ErrorBox error={error} onDismiss={() => setError(null)} />
            </form>
          )}
          {/* (170, Candela C2) Inline "+" popup for a grouping row —
              the owner's popup+shortcut rule: add without leaving
              the product form; the new row is selected at once. */}
          {groupingPopup && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
              role="dialog"
              aria-modal="true"
              aria-label={
                groupingPopup.kind === "line-item"
                  ? "Add line item"
                  : groupingPopup.kind === "subcategory"
                    ? "Add sub-category"
                    : "Add product group"
              }
            >
              <div
                className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-xl"
                onKeyDown={(e) => handleEnterToNextField(e, () => void saveGroupingPopup())}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-base font-semibold text-ink">
                    {groupingPopup.kind === "line-item"
                      ? "Add line item"
                      : groupingPopup.kind === "subcategory"
                        ? "Add sub-category"
                        : "Add product group"}
                  </p>
                  <DialogCloseButton
                    onClose={() => {
                      if (!groupingBusy) setGroupingPopup(null);
                    }}
                    label="Close add group"
                  />
                </div>
                <div className="mt-4 space-y-4">
                  <Field label="Product Name">
                    <input
                      value={groupingPopup.name}
                      onChange={(e) => setGroupingPopup({ ...groupingPopup, name: e.target.value })}
                      className={inputCls}
                      placeholder={
                        groupingPopup.kind === "line-item"
                          ? "e.g. Grocery"
                          : groupingPopup.kind === "subcategory"
                            ? "e.g. Basmati Rice"
                            : "e.g. Premium Rice"
                      }
                      autoFocus
                      maxLength={120}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void saveGroupingPopup();
                        } else if (e.key === "Escape") {
                          setGroupingPopup(null);
                        }
                      }}
                    />
                  </Field>
                  {groupingPopup.kind === "subcategory" && (
                    <Field label="Line Item" hint="The line item this sub-category belongs under.">
                      <select
                        className={selectCls}
                        value={groupingPopup.parentId}
                        onChange={(e) => setGroupingPopup({ ...groupingPopup, parentId: e.target.value })}
                        aria-label="Parent line item"
                      >
                        <option value="">No line item</option>
                        {grouping.lineItems.map((g) => (
                          <option key={g.id} value={g.id}>{g.name}</option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {groupingPopup.kind === "product-group" && (
                    <Field label="Sub Category" hint="The sub-category this group belongs under.">
                      <select
                        className={selectCls}
                        value={groupingPopup.parentId}
                        onChange={(e) => setGroupingPopup({ ...groupingPopup, parentId: e.target.value })}
                        aria-label="Parent sub-category"
                      >
                        <option value="">No sub-category</option>
                        {grouping.subcategories.map((g) => (
                          <option key={g.id} value={g.id}>{g.name}</option>
                        ))}
                      </select>
                    </Field>
                  )}
                </div>
                {groupingError && (
                  <p className="mt-3 text-sm text-red-300 flex items-start justify-between gap-2">
                    <span className="min-w-0 flex-1">{groupingError}</span>
                    <button type="button" onClick={() => setGroupingError(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
                  </p>
                )}
                <div className="mt-5 flex flex-wrap gap-2">
                  <button type="button" className={btnCls} disabled={groupingBusy} onClick={() => void saveGroupingPopup()}>
                    {groupingBusy ? "Saving…" : "Save"}
                  </button>
                  <button type="button" className={btnGhostCls} disabled={groupingBusy} onClick={() => setGroupingPopup(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* (171, Candela C3) Add alternate barcode popup — same
              overlay pattern as the grouping popup. */}
          {altPopup && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
              role="dialog"
              aria-modal="true"
              aria-label="Add alternate barcode"
            >
              <div
                className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-xl"
                onKeyDown={(e) => handleEnterToNextField(e, () => void saveAltBarcode())}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-base font-semibold text-ink">Add alternate barcode</p>
                  <DialogCloseButton
                    onClose={() => {
                      if (!altBusy) setAltPopup(null);
                    }}
                    label="Close add alternate barcode"
                  />
                </div>
                <div className="mt-4 space-y-4">
                  <Field label="Barcode">
                    <input
                      value={altPopup.barcode}
                      onChange={(e) => setAltPopup({ ...altPopup, barcode: e.target.value })}
                      className={inputCls}
                      placeholder="e.g. 8964000010999"
                      autoFocus
                      maxLength={64}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void saveAltBarcode();
                        } else if (e.key === "Escape") {
                          setAltPopup(null);
                        }
                      }}
                    />
                  </Field>
                  <Field label="Label (optional)" hint="A note for the staff — e.g. “old pack”, “supplier code”.">
                    <input
                      value={altPopup.label}
                      onChange={(e) => setAltPopup({ ...altPopup, label: e.target.value })}
                      className={inputCls}
                      placeholder="Old pack"
                      maxLength={120}
                    />
                  </Field>
                </div>
                {altError && (
                  <p className="mt-3 text-sm text-red-300 flex items-start justify-between gap-2">
                    <span className="min-w-0 flex-1">{altError}</span>
                    <button type="button" onClick={() => setAltError(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
                  </p>
                )}
                <div className="mt-5 flex flex-wrap gap-2">
                  <button type="button" className={btnCls} disabled={altBusy} onClick={() => void saveAltBarcode()}>
                    {altBusy ? "Saving…" : "Save"}
                  </button>
                  <button type="button" className={btnGhostCls} disabled={altBusy} onClick={() => setAltPopup(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* ---------------- Detail panel ---------------- */}
      {detail && (
        <Card
          title={`Product Definition — ${detail.product.name}`}
          action={
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhostCls} onClick={() => startEdit(detail.product)}>Edit</button>
              <Link
                href={`/retail/reports?report=price-change-history&product_id=${detail.product.id}`}
                className={btnGhostCls}
              >
                Price history
              </Link>
              {detail.product.is_active && (
                <button type="button" className={btnDangerCls} onClick={() => void onDeactivate(detail.product)}>Deactivate</button>
              )}
              <DeleteProductButton
                productId={detail.product.id}
                productName={detail.product.name}
                onDeleted={(id, name) => void onProductDeleted(id, name)}
              />
              <button type="button" className={btnGhostCls} onClick={() => setDetail(null)}>← Back to products</button>
            </div>
          }
        >
          <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
            <dl className="divide-y divide-line">
              <SummaryRow label="Product Code">{detail.product.sku}</SummaryRow>
              <SummaryRow label="Barcode">{detail.product.barcode ?? "—"}</SummaryRow>
              <SummaryRow label="Brand">{detail.product.brand ?? "—"}</SummaryRow>
              <SummaryRow label="Category">{detail.product.category ?? "—"}</SummaryRow>
              <SummaryRow label="Line Item">{groupingName(grouping.lineItems, detail.product.line_item_id) ?? "—"}</SummaryRow>
              <SummaryRow label="Sub Category">{groupingName(grouping.subcategories, detail.product.subcategory_id) ?? "—"}</SummaryRow>
              <SummaryRow label="Product Group">{groupingName(grouping.productGroups, detail.product.product_group_id) ?? "—"}</SummaryRow>
              <SummaryRow label="Department">{departmentName(detail.product.department_id)}</SummaryRow>
              <SummaryRow label="Supplier">{detail.product.supplier_name ?? supplierName(detail.product.supplier_id) ?? "—"}</SummaryRow>
              <SummaryRow label="Tax Code">{detail.product.tax_code ?? "—"}</SummaryRow>
              <SummaryRow label="Sales Tax (Purchase)">
                {detail.product.purchase_tax_percent !== null && detail.product.purchase_tax_percent !== undefined
                  ? `${Number(detail.product.purchase_tax_percent)}%${detail.product.purchase_tax_basis ? ` at ${detail.product.purchase_tax_basis === "retail" ? "Retail" : "Purchase"} Price` : ""}`
                  : "—"}
              </SummaryRow>
              <SummaryRow label="Sales Tax (Sales)">
                {detail.product.sales_tax_mode === "percent"
                  ? `${Number(detail.product.sales_tax_percent ?? 0)}%`
                  : detail.product.sales_tax_mode === "value"
                    ? `${formatPaisa(detail.product.sales_tax_value_paisa ?? 0)} per bill line`
                    : detail.product.sales_tax_mode === "exempt"
                      ? "Exempt — no tax"
                      : "Shop GST rate"}
              </SummaryRow>
              <SummaryRow label="Price Date">{detail.product.price_effective_date ? detail.product.price_effective_date.slice(0, 10) : "—"}</SummaryRow>
              <SummaryRow label="Creation Date">{detail.product.created_at ? detail.product.created_at.slice(0, 10) : "—"}</SummaryRow>
              <SummaryRow label="Product Type">{detail.product.product_type === "assembly" ? "Assembly (components in a later batch)" : "Basic"}</SummaryRow>
              <SummaryRow label="Alternate Barcodes">
                {(detail.product.alt_barcodes ?? []).length > 0
                  ? (detail.product.alt_barcodes ?? []).map((b) => b.barcode).join(" · ")
                  : "—"}
              </SummaryRow>
              {detail.product.product_type === "assembly" && detail.bom && (
                <SummaryRow label="Bill of Materials">
                  {detail.bom.length > 0
                    ? detail.bom.map((b) => `${b.component_name} × ${b.qty}`).join(" · ")
                    : "No components defined yet"}
                </SummaryRow>
              )}
              <SummaryRow label="Average Cost (Unit)">
                {(() => {
                  const avg = detail.product.average_cost_paisa ?? weightedAverageCostPaisa(detail.batches);
                  return avg === null || avg === undefined
                    ? "— (no stock yet)"
                    : `${formatPaisa(avg)} per ${detail.product.base_unit}`;
                })()}
              </SummaryRow>
              <SummaryRow label="Optimal">{detail.product.optimal_stock ?? "—"}</SummaryRow>
              <SummaryRow label="Maximum">{detail.product.maximum_stock ?? "—"}</SummaryRow>
              <SummaryRow label="Technical Detail">{detail.product.technical_detail ?? "—"}</SummaryRow>
              <SummaryRow label="Internal Comments">{detail.product.internal_comments ?? "—"}</SummaryRow>
              <SummaryRow label="Attributes">
                {[
                  detail.product.age_group,
                  detail.product.packaging_type,
                  detail.product.cal_season,
                  detail.product.product_gender,
                  detail.product.quality,
                  detail.product.life_type,
                  detail.product.acquire_type,
                  detail.product.purchase_type,
                  detail.product.additional_attribute,
                ].filter(Boolean).join(" · ") || "—"}
              </SummaryRow>
              <SummaryRow label="Flags">
                {[
                  detail.product.not_for_discount ? "Not For Discount" : "",
                  detail.product.allow_price_change === false ? "No price change" : "",
                  detail.product.allow_below_cost_sale === false ? "No below-cost sale" : "",
                  detail.product.no_barcode_print ? "No Barcode Print" : "",
                  detail.product.floating_price ? "Floating Price" : "",
                  detail.product.user_price === false ? "No user price" : "",
                ].filter(Boolean).join(" · ") || "None"}
              </SummaryRow>
              <SummaryRow label="Sellable">
                {detail.product.is_sellable !== false ? "Yes — on the counter" : "No — not sold at the counter"}
              </SummaryRow>
              <SummaryRow label="Cost price">{formatPaisa(detail.product.cost_paisa)}</SummaryRow>
              <SummaryRow label="Retail Price (Unit)">
                {(() => {
                  // (owner Dec 6) The price the customer pays —
                  // net of the Default Discount below it.
                  const { netPaisa, savingPaisa } = netRetailPrice(detail.product);
                  return savingPaisa > 0
                    ? `${formatPaisa(netPaisa)} (was ${formatPaisa(detail.product.retail_price_paisa)})`
                    : formatPaisa(netPaisa);
                })()}
              </SummaryRow>
              <SummaryRow label="Default Discount">
                {detail.product.default_discount?.type === "flat_off"
                  ? `${formatPaisa(detail.product.default_discount.amount_paisa)} off`
                  : detail.product.default_discount?.type === "percent_off"
                    ? `${detail.product.default_discount.percent}% off`
                    : "—"}
              </SummaryRow>
              <SummaryRow label="Base unit">{detail.product.base_unit}</SummaryRow>
              <SummaryRow label="Minimum">
                {detail.product.low_stock_alert === null || detail.product.low_stock_alert === undefined
                  ? "Shop default"
                  : `${detail.product.low_stock_alert} ${detail.product.base_unit}`}
              </SummaryRow>
              <SummaryRow label="Shelf life">
                {detail.product.shelf_life_days === null || detail.product.shelf_life_days === undefined
                  ? "No auto-expiry"
                  : `${detail.product.shelf_life_days} days`}
              </SummaryRow>
              <SummaryRow label="Stock on hand">
                {detailStock === null
                  ? "—"
                  : `${detailStock} ${detail.product.base_unit}${detailStock <= 0 ? " — out of stock" : ""}`}
              </SummaryRow>
              <SummaryRow label="Status">
                {detail.product.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="red">Inactive</Pill>}
              </SummaryRow>
            </dl>
            <div>
              <p className="mb-2 text-sm font-medium text-ink2">Pack sizes</p>
              <UnitsMatrix
                baseUnit={detail.product.base_unit}
                productRetailPaisa={detail.product.retail_price_paisa}
                units={(detail.product.units ?? []).map((u) => ({
                  unitName: u.unit_name,
                  barcode: u.barcode,
                  factor: String(u.factor_to_base),
                  retailPaisa: u.retail_price_paisa,
                }))}
              />
              <div className="mt-5">
                <TierEditor
                  productId={detail.product.id}
                  units={(detail.product.units ?? []).map((u) => ({ id: u.id, unit_name: u.unit_name }))}
                />
              </div>
              {detail.batches.length > 0 && (
                <>
                  <p className="mb-2 mt-5 text-sm font-medium text-ink2">Stock batches</p>
                  <div className={tableWrapCls}>
                    <table className="w-full text-sm">
                      <thead className={theadCls}>
                        <tr>
                          <th className={thCls}>Batch</th>
                          <th className={thCls}>Expiry</th>
                          <th className={thNumCls}>On hand</th>
                          <th className={thNumCls}>Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {detail.batches.map((b) => (
                          <tr key={b.id} className={trCls}>
                            <td className={tdCls}>{b.batch_no ?? "—"}</td>
                            <td className={tdCls}>{b.expiry_date ?? "—"}</td>
                            <td className={tdNumCls}>{b.qty_on_hand}</td>
                            <td className={tdNumCls}>{formatPaisa(b.cost_paisa)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* ---------------- Catalog list ---------------- */}
      <Card
        title="All Products List"
        action={
          <div className="flex rounded-xl border border-line bg-inset p-1" role="group" aria-label="Catalog view">
            {(["card", "table"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  view === v ? "bg-grad-primary text-white shadow" : "text-muted hover:text-ink"
                }`}
              >
                {v === "card" ? "Card View" : "Table View"}
              </button>
            ))}
          </div>
        }
      >
        {/* Category chips (owner Dec 8, 2026: "upar ak choti bar"
            — one slim line on top: All (N) + one chip per category
            with its count; the bar scrolls horizontally inside
            itself, so the page never grows taller. The collapsible
            picker below is the way to reach any of 177 categories
            by typing — both drive the same filter. */}
        <CategoryChipBar
          list={categoryList}
          value={categoryFilter}
          onPick={setCategoryFilter}
          onClear={() => setCategoryFilter(null)}
        />
        {/* Category filter (owner Dec 8, 2026): collapsible, so the
            list stays clean — collapsed it is one line with the
            active category chip + the live count; expand it to pick
            a category (searchable — 177 categories after the
            Retaillion import). Picking refetches server-side, so
            one category never loads the whole catalog. */}
        <PremiumFilterBar
          title="Filter by category"
          hasActiveFilters={categoryFilter !== null}
          onClear={() => setCategoryFilter(null)}
          resultText={`${total} product${total === 1 ? "" : "s"}`}
          defaultCollapsed
          actions={
            <Link href="/retail/categories" className={btnGhostCls}>
              All categories
            </Link>
          }
          activeChips={
            categoryChipLabel
              ? [{ key: "category", label: categoryChipLabel, onRemove: () => setCategoryFilter(null) }]
              : []
          }
        >
          <FilterPicker
            label="Category"
            placeholder="Type a category name"
            options={categories}
            value={pickedCategory}
            onPick={(o) => setCategoryFilter(o.id)}
            onClear={() => setCategoryFilter(null)}
            ariaLabel="Filter products by category"
          />
        </PremiumFilterBar>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="min-w-[280px] flex-1">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={inputCls}
              placeholder="Search by name, SKU, barcode, brand, category, sub-category, group or supplier"
              aria-label="Search products"
            />
          </div>
          {suppliers.length > 0 && (
            <FilterSelect
              label="Supplier"
              value={supplierFilter}
              onChange={setSupplierFilter}
              options={[
                { value: "all", label: "All suppliers" },
                { value: "none", label: "No supplier" },
                ...suppliers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          )}
          {supplierFilter !== "all" && (
            <span className="text-xs text-muted">
              Supplier: {supplierFilter === "none" ? "No supplier" : (suppliers.find((s) => s.id === supplierFilter)?.name ?? supplierFilter)} ·{" "}
              <button type="button" className="font-semibold text-emerald-400 hover:underline" onClick={() => setSupplierFilter("all")}>
                Clear
              </button>
            </span>
          )}
        </div>

        {/* (155) Department filter chips — only when the tenant has
            departments. Products with no department show under
            "General". */}
        {departments.length > 0 && (
          <div
            className="mb-4 flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter products by department"
          >
            {[
              { id: "all", name: "All" },
              { id: "general", name: "General" },
              ...departments.map((d) => ({ id: d.id, name: d.name })),
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setDeptFilter(chip.id)}
                aria-pressed={deptFilter === chip.id}
                className={
                  deptFilter === chip.id
                    ? "rounded-full bg-grad-primary px-3.5 py-1.5 text-sm font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.97]"
                    : "rounded-full border border-line bg-panel px-3.5 py-1.5 text-sm font-semibold text-muted transition duration-200 hover:text-ink active:scale-[0.97]"
                }
              >
                {chip.name}
              </button>
            ))}
          </div>
        )}

        {!loaded ? (
          <p className="text-sm text-muted">Loading products…</p>
        ) : total === 0 && !search && categoryFilter === null && deptFilter === "all" && supplierFilter === "all" ? (
          <EmptyNote>
            No products yet. Add the first product above, or use Bulk import to
            load a spreadsheet.
          </EmptyNote>
        ) : total === 0 ? (
          <EmptyNote>
            No products match
            {categoryFilter !== null
              ? ` in category “${categoryFilter === "" ? "Uncategorised" : categoryFilter}”`
              : ""}
            {search ? ` for “${search}”` : ""}.
          </EmptyNote>
        ) : view === "card" ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {shownVisible.map((p) => {
              // The list payload has no stock figure; a badge is shown
              // ONLY if the row itself carries batches (see lib note).
              const stock = stockFromBatches(p.batches);
              const childLines = childItemLines(p);
              const unitCount = childLines.length;
              const { netPaisa, savingPaisa } = netRetailPrice(p);
              return (
                <div key={p.id} className="flex flex-col gap-2">
                  <RetailProductCard
                    name={p.name}
                    category={p.category}
                    pricePaisa={netPaisa}
                    discountPaisa={savingPaisa}
                    priceSuffix={`/ ${retailUnitLabel(p.base_unit)}`}
                    fromLabel={unitCount > 0}
                    stockQty={stock}
                    inactive={!p.is_active}
                    activePill
                    code={p.barcode ?? p.sku}
                    extraLine={`Cost ${formatPaisa(p.cost_paisa)}${
                      unitCount > 0
                        ? ` · Parent · ${unitCount} child item${unitCount === 1 ? "" : "s"}`
                        : ""
                    }${p.department_id ? ` · ${departmentName(p.department_id)}` : ""}${
                      p.not_for_discount ? " · No discount" : ""
                    }${p.floating_price ? " · Floating price" : ""}`}
                    onClick={() => void selectProduct(p)}
                    ariaLabel={`View ${p.name}`}
                  />
                  {childLines.length > 0 && (
                    <span className="block space-y-0.5 px-0.5">
                      {childLines.map((line) => (
                        <span key={line} className="block text-xs font-medium text-emerald-600">
                          ↳ {line}
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="flex gap-2 px-0.5">
                    <button type="button" className={btnGhostCls} onClick={() => startEdit(p)}>Edit</button>
                    {p.is_active && (
                      <button type="button" className={btnDangerCls} onClick={() => void onDeactivate(p)}>Deactivate</button>
                    )}
                    <DeleteProductButton
                      productId={p.id}
                      productName={p.name}
                      onDeleted={(id, name) => void onProductDeleted(id, name)}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Product Code</th>
                  <th className={thCls}>Barcode</th>
                  <th className={thCls}>Product Name</th>
                  <th className={thCls}>Brand</th>
                  <th className={thCls}>Category</th>
                  <th className={thCls}>Sub Category</th>
                  <th className={thCls}>Supplier</th>
                  <th className={thCls}>Department</th>
                  <th className={thNumCls}>Cost</th>
                  <th className={thNumCls}>Retail Price</th>
                  <th className={thCls}>Creation Date</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shownVisible.map((p) => (
                  <tr key={p.id} className={trCls}>
                    <td className={`${tdCls} font-medium`}>{p.sku}</td>
                    <td className={tdCls}>{p.barcode ?? "—"}</td>
                    <td className={tdCls}>
                      <button type="button" className="font-medium text-ink underline-offset-2 hover:underline" onClick={() => void selectProduct(p)}>
                        {p.name}
                      </button>
                      {childItemLines(p).length > 0 && (
                        <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                          Parent · {childItemLines(p).length} child item{childItemLines(p).length === 1 ? "" : "s"}
                        </span>
                      )}
                      {childItemLines(p).map((line) => (
                        <span key={line} className="block pl-3 text-xs font-medium text-emerald-600">
                          ↳ {line}
                        </span>
                      ))}
                    </td>
                    <td className={tdCls}>{p.brand ?? "—"}</td>
                    <td className={tdCls}>{p.category ?? "—"}</td>
                    <td className={tdCls}>{groupingName(grouping.subcategories, p.subcategory_id) ?? "—"}</td>
                    <td className={tdCls}>{supplierName(p.supplier_id) ?? "—"}</td>
                    <td className={tdCls}>{departmentName(p.department_id)}</td>
                    <td className={tdNumCls}>{formatPaisa(p.cost_paisa)}</td>
                    <td className={tdNumCls}>
                      {(() => {
                        const { netPaisa, savingPaisa } = netRetailPrice(p);
                        return (
                          <>
                            {formatPaisa(netPaisa)}
                            {savingPaisa > 0 && (
                              <span className="block text-[10px] font-semibold text-emerald-400">
                                −{formatPaisa(savingPaisa)}
                              </span>
                            )}
                          </>
                        );
                      })()}
                    </td>
                    <td className={tdCls}>{p.created_at ? p.created_at.slice(0, 10) : "—"}</td>
                    <td className={tdCls}>
                      {p.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="red">Inactive</Pill>}
                    </td>
                    <td className={tdCls}>
                      <span className="flex gap-2">
                        <button type="button" className={btnGhostCls} onClick={() => startEdit(p)}>Edit</button>
                        {p.is_active && (
                          <button type="button" className={btnDangerCls} onClick={() => void onDeactivate(p)}>Deactivate</button>
                        )}
                        <DeleteProductButton
                          productId={p.id}
                          productName={p.name}
                          onDeleted={(id, name) => void onProductDeleted(id, name)}
                        />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {/* (speed-46810) Pager — 100 rows a page; the list is a
            server page, so the range below is the filtered total. */}
        {total > PAGE_SIZE && (
          <div className="mt-3 flex items-center justify-center gap-3 text-xs text-muted">
            <button
              type="button"
              className={btnGhostCls}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              ← Previous
            </button>
            <span>
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
            </span>
            <button
              type="button"
              className={btnGhostCls}
              disabled={(page + 1) * PAGE_SIZE >= total}
              onClick={() => setPage(page + 1)}
            >
              Next →
            </button>
          </div>
        )}
        {detailBusy && <p className="mt-3 text-sm text-muted">Loading product details…</p>}
      </Card>
      </div>
    </div>
  );
}
