"use client";

// Retail GRN — Add Purchase (owner Dec 23, 2026): the old
// multi-step receiving wizard is GONE. The whole purchase is
// added in ONE popup-style screen, Candela-style — and it FITS
// that one screen at 1366x768 with no page scroll anywhere
// (owner, same day: "Candela mein purchase add ek hi screen par
// hai, scroll kahin bhi nahi karna parta"): compact density
// (.grn-one-screen in globals.css), the item picker opens as a
// dropdown over the screen, and only the lines grid's own box
// scrolls internally when a delivery has many lines. Supplier and
// bill details, the item picker, the editable lines grid,
// landed-cost expenses / taxes / adjustment, the live totals and
// the supplier benefit are all on this one screen at the same
// time — no Next / Previous steps anywhere. The Landed-cost and
// Supplier scheme / benefit sections start collapsed (owner
// Dec 24, 2026) so the items list fits 13–14 products before
// its own scroll. Column checkboxes beside the search field
// show or hide the optional columns
// (Batch, MFG, Expiry, Discount %, Purchase Tax %, Comments,
// Retail Price, Product Detail); the choice is remembered on
// this PC. Nothing is saved while typing: one click on
// "Confirm & Receive Stock" creates the GRN and records it as
// received (POST /api/retail/grns, then
// POST /api/retail/grns/[id]/receive) — receive is ONE flow
// (audit Dec 15): confirming receives AND posts, so stock lands
// in the branch main store and the supplier payable moves in the
// same action. "Hold" saves the same payload as a draft without
// receiving. Payload, validations and GRN math are exactly the
// wizard's — presentation only, no formula change.

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiGet, apiPost, apiPut } from "@/lib/client";
import {
  buildProductPayload,
  emptyProductDraft,
  productToDraft,
  validateProductDraft,
  type DraftErrors,
  type RetailProductDraft,
  type RetailProductRow,
} from "@/lib/retail-catalog";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  ProductPager,
  usePagedProducts,
} from "../../components/usePagedProducts";
import { GRN_WIZARD_BOTTOM_CLEARANCE_CLASS } from "@/lib/retail-grn-wizard-layout";
import {
  codeLookupCandidates,
  filterRetailProductSearch,
  isExactRetailProductCode,
  isNumericProductQuery,
  retailProductDisplayName,
  scanCodeDigits,
} from "@/lib/retail-product-search";
import { supplierSuggestions } from "@/lib/retail-supplier-search";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountValueFromPayload,
  netUnitPriceAfterDefaultDiscount,
} from "@/lib/retail-schemes";
import {
  formatConversions,
  formatPacks,
  grnGrandTotalPaisa,
  grnLineDiscountPaisa,
  grnLinePurchaseTaxPaisa,
  grnLineTotalPaisa,
} from "@/lib/retail-stock";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";

interface ProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  base_unit: string;
  cost_paisa: number;
  retail_price_paisa: number;
  is_active: boolean;
  not_for_discount?: boolean;
  /** (owner Dec 6) The standing Default Discount (the products
   *  payload resolves it) — the retail reference price on this
   *  screen shows net of it. Cost figures never net. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** (172, Candela C4) Purchase-tax %/basis — the default purchase-tax
   *  % offered on each GRN line (editable per line). */
  purchase_tax_percent: number | null;
  purchase_tax_basis: "retail" | "purchase" | null;
  /** (DOE #25/#40) Sellable packs above the base unit — the
   *  products API returns units with every product. */
  units?: { unit_name: string; factor_to_base: number }[];
  average_cost_paisa?: number | null;
}
/** (owner Dec 6) The retail reference price this screen shows:
 *  net of the item's Default Discount (what the customer pays).
 *  Cost figures never net. */
function netRetailPaisa(p: {
  retail_price_paisa: number;
  not_for_discount?: boolean;
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
}): number {
  return p.not_for_discount === true
    ? p.retail_price_paisa
    : netUnitPriceAfterDefaultDiscount(
        p.retail_price_paisa,
        defaultDiscountValueFromPayload(p.default_discount),
      );
}

interface SupplierRow { id: string; name: string; phone?: string | null; address?: string | null }
interface BranchRowLite { id: string; name: string }
interface PurchaseOrderRow { id: string; po_no: string; supplier_name: string; status: string }

interface Line {
  product: ProductRow;
  qty: number;
  costRupees: string;
  batchNo: string;
  expiryDate: string;
  /** Manufacturing date (owner Dec 12, 2026 — stickers must show
   *  MFG): defaults to the GRN date (today), editable per line. */
  mfgDate: string;
  /** (172, Candela C4) In-GRN discount % on this line. */
  discountPercent: string;
  /** (172, Candela C4) Purchase-tax % on this line (defaults to the
   *  product's C2 purchase-tax %). */
  purchaseTaxPercent: string;
  /** (172, Candela C4) Per-line comment (shown on the GRN detail). */
  comment: string;
}

/** Optional lines-grid columns, toggled by the checkboxes above
 *  the grid (owner Dec 23, 2026). The choice is remembered on
 *  this PC only — it changes what is SHOWN, never what is saved:
 *  a hidden column keeps its value and still goes in the payload. */
type ColKey = "batch" | "mfg" | "expiry" | "discount" | "tax" | "comment" | "retail" | "detail";
const COLUMNS: { key: ColKey; label: string }[] = [
  { key: "batch", label: "Batch No." },
  { key: "mfg", label: "MFG Date" },
  { key: "expiry", label: "Expiry Date" },
  { key: "discount", label: "Discount %" },
  { key: "tax", label: "Purchase Tax %" },
  { key: "comment", label: "Comments" },
  { key: "retail", label: "Retail Price" },
  { key: "detail", label: "Product Detail" },
];
/** Section group in the style of the Product Add popup's
 *  FormSection (owner Dec 23, 2026: "Purchase Add popup bhi
 *  Product Add popup jaisa ho, sections ke sath"): a bordered
 *  box with the green accent bar + section title on its header
 *  row. The main sections (Supplier & Bill, Items) never
 *  collapse — they stay visible on the one screen at the same
 *  time, and Totals sits inside Items under the product list.
 *  The two optional sections (Landed-cost expenses and
 *  Supplier scheme / benefit) use GrnFoldSection below and start
 *  closed (owner Dec 24, 2026), so the items list gets the room.
 *  Presentation only. */
function GrnSection({
  title,
  grow,
  className,
  children,
}: {
  title: string;
  /** The Items section takes the leftover height; its body is a
   *  flex column so the lines grid inside can flex with it. */
  grow?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`rounded-xl border border-line ${grow ? "flex min-h-0 flex-1 flex-col" : "shrink-0"} ${className ?? ""}`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line/60 px-2.5 py-1">
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
        <span className="text-[13px] font-semibold text-ink2">{title}</span>
      </div>
      <div className={grow ? "flex min-h-0 flex-1 flex-col px-2.5 py-1.5" : "px-2.5 py-1.5"}>{children}</div>
    </section>
  );
}

/** Collapsible section — same bordered box + accent bar as
 *  GrnSection, but the header is a toggle and the body starts
 *  CLOSED (owner Dec 24, 2026: "Landed-cost expenses taxes
 *  adjustment aur Supplier scheme benefit sections ko collapse
 *  laga do, by default band"). Used only for those two optional
 *  sections, so the room they free goes to the items list, where
 *  13–14 products fit on the one screen before the grid scrolls.
 *  Collapsing never clears anything: the field state lives in
 *  ReceiveApp, the values still count in the totals and still
 *  save with the GRN. Presentation only. */
function GrnFoldSection({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-label={title}
      className={`shrink-0 rounded-xl border border-line ${className ?? ""}`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1 text-left"
      >
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
        <span className="text-[13px] font-semibold text-ink2">{title}</span>
        <span aria-hidden className="ml-auto text-xs text-muted">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="border-t border-line/60 px-2.5 py-1.5">{children}</div>}
    </section>
  );
}

/** (owner Dec 28, 2026) Product Definition INSIDE Add Purchase:
 *  a popup over this screen — the purchase underneath is never
 *  closed, navigated away from or reset. Search a product, edit
 *  it (rates first-class), save, close the popup and the same
 *  half-filled purchase is still there; the picker list is
 *  refreshed by the parent, so adding the item afterwards uses
 *  the NEW rate. The edit runs through the catalog's own draft
 *  machinery (productToDraft / validateProductDraft /
 *  buildProductPayload / PUT /api/retail/products/<id>) — the
 *  full draft rides along, so fields this popup does not show
 *  (units, grouping, taxes, BOM) are preserved exactly. */
function ProductDefinitionPopup({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RetailProductRow[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RetailProductDraft | null>(null);
  const [fieldErrors, setFieldErrors] = useState<DraftErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const data = await apiGet<{ products: RetailProductRow[] }>(
          `/api/retail/products?q=${encodeURIComponent(q)}&limit=50`,
        );
        if (live) setResults(data.products ?? []);
      } catch {
        if (live) setResults([]);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  async function pickProduct(row: RetailProductRow) {
    setError(null);
    setSavedName(null);
    try {
      // The full row (the light list row can omit fields the
      // draft must carry through untouched).
      const data = await apiGet<{ product: RetailProductRow }>(
        `/api/retail/products/${row.id}`,
      );
      setEditingId(row.id);
      setDraft(productToDraft(data.product));
      setFieldErrors({});
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load that product.");
    }
  }

  function startNew() {
    setError(null);
    setSavedName(null);
    setEditingId(null);
    setDraft({ ...emptyProductDraft });
    setFieldErrors({});
  }

  function set<K extends keyof RetailProductDraft>(key: K, value: RetailProductDraft[K]) {
    setDraft((cur) => (cur ? { ...cur, [key]: value } : cur));
  }

  async function save() {
    if (!draft) return;
    const errs = validateProductDraft(draft);
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const payload = buildProductPayload(draft);
      if (editingId) {
        await apiPut(`/api/retail/products/${editingId}`, payload);
      } else {
        await apiPost("/api/retail/products", payload);
      }
      setSavedName(draft.name.trim());
      setDraft(null);
      setEditingId(null);
      setQuery("");
      setResults(null);
      // The parent refreshes its picker list — the item added
      // after this popup closes carries the new rate.
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the product.");
    } finally {
      setBusy(false);
    }
  }

  const fieldCls = "mt-1";
  const errText = (msg?: string) =>
    msg ? <span className="mt-0.5 block text-[11px] font-medium text-red-400">{msg}</span> : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Product Definition"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-line bg-panel shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">Product Definition</h2>
            <p className="text-xs text-muted">
              The purchase underneath stays exactly as you left it — edit, save, close, and carry on.
            </p>
          </div>
          <button
            type="button"
            className="rounded-md px-2 text-lg leading-none text-muted transition hover:text-ink"
            aria-label="Close Product Definition"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-56 flex-1">
              <input
                className={inputCls}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search a product by name, SKU or barcode"
                aria-label="Search products to edit"
                autoFocus
              />
            </div>
            <button type="button" className={btnGhostCls} onClick={startNew}>
              + New product
            </button>
          </div>

          {savedName && (
            <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-300">
              “{savedName}” saved. Close this popup and add it to the purchase — the new rate applies.
            </p>
          )}
          {error && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</p>
          )}

          {query.trim() && results !== null && draft === null && (
            <div className="max-h-52 overflow-y-auto rounded-xl border border-line">
              {results.length === 0 ? (
                <p className="px-3 py-2 text-[13px] text-muted">No products found for this search.</p>
              ) : (
                results.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void pickProduct(p)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-inset/60"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium text-ink">{retailProductDisplayName(p)}</span>
                      <span className="block truncate text-[11px] text-muted">
                        {p.sku}
                        {p.barcode ? ` · ${p.barcode}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-[12px] text-muted">
                      Cost {formatPaisa(p.cost_paisa)} · Retail {formatPaisa(p.retail_price_paisa)}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {draft && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-medium text-ink2">
                  Product name
                  <input className={`${inputCls} ${fieldCls}`} value={draft.name} onChange={(e) => set("name", e.target.value)} aria-label="Product name" />
                  {errText(fieldErrors.name)}
                </label>
                <label className="block text-xs font-medium text-ink2">
                  SKU
                  <input className={`${inputCls} ${fieldCls}`} value={draft.sku} onChange={(e) => set("sku", e.target.value)} aria-label="Product SKU" />
                  {errText(fieldErrors.sku)}
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Barcode
                  <input className={`${inputCls} ${fieldCls}`} value={draft.barcode} onChange={(e) => set("barcode", e.target.value)} aria-label="Product barcode" />
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Brand
                  <input className={`${inputCls} ${fieldCls}`} value={draft.brand} onChange={(e) => set("brand", e.target.value)} aria-label="Product brand" />
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Category
                  <input className={`${inputCls} ${fieldCls}`} value={draft.category} onChange={(e) => set("category", e.target.value)} aria-label="Product category" />
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Base unit
                  <input className={`${inputCls} ${fieldCls}`} value={draft.baseUnit} onChange={(e) => set("baseUnit", e.target.value)} aria-label="Product base unit" />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="block text-xs font-medium text-ink2">
                  Cost price (Rs)
                  <input className={`${inputCls} ${fieldCls}`} value={draft.costPrice} onChange={(e) => set("costPrice", e.target.value)} inputMode="decimal" aria-label="Cost price" />
                  {errText(fieldErrors.costPrice)}
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Retail price (Rs)
                  <input className={`${inputCls} ${fieldCls}`} value={draft.retailPrice} onChange={(e) => set("retailPrice", e.target.value)} inputMode="decimal" aria-label="Retail price" />
                  {errText(fieldErrors.retailPrice)}
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Wholesale price (Rs)
                  <input className={`${inputCls} ${fieldCls}`} value={draft.wholesalePrice} onChange={(e) => set("wholesalePrice", e.target.value)} inputMode="decimal" aria-label="Wholesale price" />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                {/* (owner Jan 2, 2027) Default Discount — the SAME
                    field the Products add/edit form carries (type
                    Rs / % + value, backed by the product's discount
                    scheme; blank = none). The draft machinery
                    (productToDraft / validateProductDraft /
                    buildProductPayload) already carries it, so a
                    save here sets the product's standing discount
                    exactly like a save from Products, and the till
                    applies it the same way. */}
                <label className="block text-xs font-medium text-ink2">
                  Default Discount
                  <span className={`flex gap-2 ${fieldCls}`}>
                    <select
                      className={selectCls}
                      value={draft.defaultDiscountType}
                      onChange={(e) => set("defaultDiscountType", e.target.value as "flat" | "percent")}
                      aria-label="Default Discount type"
                    >
                      <option value="flat">Rs</option>
                      <option value="percent">%</option>
                    </select>
                    <input
                      className={`${inputCls} w-28`}
                      value={draft.defaultDiscountValue}
                      onChange={(e) => set("defaultDiscountValue", e.target.value)}
                      inputMode="decimal"
                      placeholder={draft.defaultDiscountType === "percent" ? "e.g. 10" : "e.g. 5.00"}
                      aria-label="Default Discount"
                    />
                  </span>
                  {errText(fieldErrors.defaultDiscountValue)}
                </label>
                <label className="block text-xs font-medium text-ink2">
                  Low-stock alert (blank = shop default)
                  <input className={`${inputCls} ${fieldCls} w-36`} value={draft.lowStockAlert} onChange={(e) => set("lowStockAlert", e.target.value)} inputMode="numeric" aria-label="Low-stock alert" />
                </label>
                <label className="flex cursor-pointer items-center gap-2 pt-4 text-[13px] text-ink2">
                  <input type="checkbox" checked={draft.isActive} onChange={(e) => set("isActive", e.target.checked)} />
                  Active (can be sold)
                </label>
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
                <button type="button" className={btnGhostCls} onClick={() => { setDraft(null); setEditingId(null); }} disabled={busy}>
                  Back to search
                </button>
                <button type="button" className={btnCls} onClick={() => void save()} disabled={busy}>
                  {busy ? "Saving…" : editingId ? "Save product" : "Add product"}
                </button>
              </div>
            </div>
          )}

          {draft === null && (
            <div className="flex items-center justify-end border-t border-line pt-3">
              <button type="button" className={btnGhostCls} onClick={onClose}>
                Close — back to the purchase
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const COLS_STORAGE_KEY = "retail-grn-columns-v1";
const DEFAULT_COLS: Record<ColKey, boolean> = {
  batch: true,
  mfg: true,
  expiry: true,
  discount: true,
  tax: true,
  comment: true,
  retail: true,
  detail: true,
};

export default function ReceiveApp() {
  const router = useRouter();
  // Close (✕) returns to the screen this popup was OPENED from
  // (owner Dec 24, 2026: "jahan se popup open kiya wahi screen
  // aani chahiye cross par") — Add Purchase is reached from the
  // Stock page, the Goods Received Notes list and the Purchase
  // Counter, so a fixed link dumps the owner on the wrong screen.
  // Go back through the in-app history when there is a page
  // behind us; a direct land (fresh tab / deep link) falls back
  // to the Goods Received Notes list.
  const closeToOrigin = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push("/retail/purchases");
    }
  };
  const [supplierName, setSupplierName] = useState("");
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  // Supplier suggestions (owner Dec 24, 2026) — same combobox as
  // the Purchase Counter: typing drops the matching existing
  // suppliers under the field; click, Enter or ArrowUp/Down picks
  // one. Free text still works for a new supplier.
  const [supOpen, setSupOpen] = useState(false);
  const [supHighlight, setSupHighlight] = useState(0);
  const supListRef = useRef<HTMLDivElement>(null);
  const supplierMatches = useMemo(
    () => (supplierId ? [] : supplierSuggestions(suppliers, supplierName)),
    [suppliers, supplierName, supplierId],
  );
  const selectSupplier = (s: SupplierRow) => {
    setSupplierName(s.name);
    setSupplierId(s.id);
    setSupOpen(false);
  };
  const [branchId, setBranchId] = useState("");
  const [branches, setBranches] = useState<BranchRowLite[]>([]);
  const [cols, setCols] = useState<Record<ColKey, boolean>>(DEFAULT_COLS);

  // Column choices are per-PC presentation only — read them after
  // mount (localStorage is not available during render) and save
  // every change back.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLS_STORAGE_KEY);
      if (raw) setCols({ ...DEFAULT_COLS, ...(JSON.parse(raw) as Partial<Record<ColKey, boolean>>) });
    } catch { /* defaults stay */ }
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(cols));
    } catch { /* presentation only — never blocks receiving */ }
  }, [cols]);

  // (speed round 3) Server page (100 rows) + server search for
  // the item picker — the whole catalog never downloads. Added
  // lines keep their product row, so paging/searching never
  // loses a line.
  const [error, setError] = useState<string | null>(null);
  const paged = usePagedProducts<ProductRow>(undefined, setError);
  const products = paged.loaded ? paged.rows : null;
  const search = paged.search;
  const setSearch = paged.setSearch;
  const [lines, setLines] = useState<Line[]>([]);
  // Item picker results open as a dropdown OVER the screen (like
  // the till search) — they never take layout height, so the one
  // screen never has to scroll to reach the grid or the totals.
  const [pickerOpen, setPickerOpen] = useState(false);
  // (owner Dec 28, 2026) Product Definition popup over this
  // screen — the purchase state below is untouched while it is
  // open; on save the picker list reloads so a re-added item
  // carries the new rate.
  const [defOpen, setDefOpen] = useState(false);
  // (owner Dec 28, 2026) Full keyboard flow on the item picker,
  // exactly like the till and like the supplier field above:
  // typing a code/barcode and pressing Enter adds the exact
  // product straight to the lines; typing a name shows the
  // suggestions and ArrowUp/Down + Enter adds the highlighted
  // one — no mouse needed anywhere in the flow.
  const [pickerHighlight, setPickerHighlight] = useState(0);
  const pickerListRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // (172, Candela C4) GRN header depth — invoice/bill/due/payment/
  // comments + the purchase order this delivery belongs to.
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceAmountRs, setInvoiceAmountRs] = useState("");
  const [billNo, setBillNo] = useState("");
  const [billDate, setBillDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  // (owner Dec 28, 2026) Payment Mode opens on Credit, every
  // time — the shop buys on credit by default, so nobody has
  // to select it by hand on each purchase. Fully changeable
  // in the select; resetPurchase restores the same default.
  const [paymentMode, setPaymentMode] = useState("credit");
  const [grnComments, setGrnComments] = useState("");
  const [poId, setPoId] = useState("");
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderRow[]>([]);
  // Landed-cost expenses + advance tax + adjustment — edited in
  // the totals section, where the breakdown shows them live.
  const [loadingRs, setLoadingRs] = useState("");
  const [freightRs, setFreightRs] = useState("");
  const [otherRs, setOtherRs] = useState("");
  const [advanceTaxPercent, setAdvanceTaxPercent] = useState("");
  const [advanceTaxRs, setAdvanceTaxRs] = useState("");
  const [adjAmountRs, setAdjAmountRs] = useState("");

  // (DOE #21) Per-line product detail — on-hand, average cost,
  // pack sizes and the last posted cost — for the "Show detail"
  // expander on each line. Fetched once for all lines when the
  // first expander opens, then cached for this purchase.
  interface ProductDetail {
    product_id: string;
    name: string;
    sku: string;
    base_unit: string;
    retail_price_paisa: number | null;
    /** (owner Dec 6) The standing Default Discount — the Retail
     *  reference figure shows net of it. */
    default_discount?:
      | { type: "flat_off"; amount_paisa: number }
      | { type: "percent_off"; percent: number }
      | null;
    on_hand_qty: number;
    avg_cost_paisa: number | null;
    packs: { unit_name: string; factor_to_base: number }[];
  }
  interface ProductInfoResponse {
    line_info: Record<string, ProductDetail>;
    last_costs: { product_id: string; cost_paisa: number; grn_no: string; received_at: string | null }[];
  }
  const [productInfo, setProductInfo] = useState<ProductInfoResponse | null>(null);
  const [detailOpen, setDetailOpen] = useState<Record<string, boolean>>({});
  const [detailLoading, setDetailLoading] = useState(false);

  async function ensureProductInfo(productId: string) {
    // A line added after the first fetch is not in the cache yet —
    // refetch the whole set when the opened product is missing.
    if (productInfo !== null && productInfo.line_info[productId]) return;
    if (detailLoading || lines.length === 0) return;
    setDetailLoading(true);
    try {
      const ids = lines.map((l) => l.product.id).join(",");
      const res = await apiGet<ProductInfoResponse>(
        `/api/retail/grns/product-info?ids=${encodeURIComponent(ids)}`,
      );
      setProductInfo(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }

  function toggleDetail(productId: string) {
    setDetailOpen((cur) => ({ ...cur, [productId]: !cur[productId] }));
    void ensureProductInfo(productId);
  }

  // (DOE #25) How many whole packs the line quantity is — "24 pcs
  // = 2 Cartons" — shown beside the conversion sentence. Only
  // whole packs are shown; a part pack stays in base units.
  function packQtyText(l: Line): string {
    const parts: string[] = [];
    for (const u of l.product.units ?? []) {
      const factor = Number(u.factor_to_base);
      if (!(factor > 1) || !(l.qty > 0)) continue;
      const n = l.qty / factor;
      if (Number.isInteger(n)) parts.push(`${n} ${u.unit_name}`);
    }
    return parts.join(" · ");
  }

  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ id: string; grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: number } | null>(null);
  const [held, setHeld] = useState<{ grn_no: string; grand_total_paisa: number; items: number } | null>(null);
  const [draftWarning, setDraftWarning] = useState<string | null>(null);

  // Optional vendor scheme / benefit (061, Wave 2 b4): recorded
  // against the created GRN after receiving. Tracking only — free
  // quantities enter stock as ordinary lines above (at zero cost).
  const [benefitType, setBenefitType] = useState("");
  const [benefitDescription, setBenefitDescription] = useState("");
  const [benefitAmountRs, setBenefitAmountRs] = useState("");
  const [benefitQty, setBenefitQty] = useState("");
  const [benefitNote, setBenefitNote] = useState<string | null>(null);

  // Optional lookups: existing suppliers (inventory module) and branches.
  // Both are best-effort — free-text supplier entry always works.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const s = await apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers");
        if (live) setSuppliers(s.suppliers ?? []);
      } catch { /* free-text supplier entry remains available */ }
      try {
        const b = await apiGet<{ branches: BranchRowLite[] }>("/api/branches");
        if (live) setBranches(b.branches ?? []);
      } catch { /* branch stays unset (nullable on the GRN) */ }
      // (172, Candela C4) Open purchase orders, so a delivery can be
      // linked to its PO. Best-effort — a GRN without a PO is fine.
      try {
        const lists = await Promise.all(
          ["approved", "ordered", "partially_received"].map((status) =>
            apiGet<{ purchase_orders: PurchaseOrderRow[] }>(`/api/retail/purchase-orders?status=${status}`),
          ),
        );
        if (live) {
          setPurchaseOrders(lists.flatMap((r) => r.purchase_orders ?? []));
        }
      } catch { /* PO link stays unset */ }
    })();
    return () => { live = false; };
  }, []);



  // (owner Dec 23, 2026) The item list must NOT sit open under
  // the search box: nothing shows until the cashier searches,
  // and the results follow the till rule — a code search is the
  // shared exact-code filter (filterRetailProductSearch), a name
  // search the shared name filter. Placeholder names ("..") fall
  // back to the product code via retailProductDisplayName.
  const searchActive = search.trim().length > 0;
  const visibleProducts = searchActive
    ? filterRetailProductSearch(products ?? [], search)
    : [];

  function addProduct(p: ProductRow) {
    setLines((cur) => {
      if (cur.some((l) => l.product.id === p.id)) return cur;
      // Expiry is OPTIONAL (owner Dec 7, 2026) — a new line starts
      // with no expiry date; the cashier may add one, and a given
      // date must be today or later. Expiry stays per-batch — the
      // product form has no single expiry date. MFG (owner Dec 12,
      // 2026) starts at the GRN date (today) — the pack date is
      // editable, and the server defaults a blank MFG the same way.
      return [...cur, {
        product: p,
        qty: 1,
        costRupees: paisaToRupeesInput(p.cost_paisa),
        batchNo: "",
        expiryDate: "",
        mfgDate: new Date().toISOString().slice(0, 10),
        // (172, Candela C4) Discount starts at 0; purchase tax starts
        // at the product's C2 purchase-tax % (0 when the product has
        // none) — both editable per line in the grid.
        discountPercent: "0",
        purchaseTaxPercent: String(p.purchase_tax_percent ?? 0),
        comment: "",
      }];
    });
    // (owner Dec 23, 2026) Once a product is added, the search
    // field clears, the results dropdown closes and focus returns
    // to the search box — the cashier can scan / type the next
    // item straight away instead of deleting the old search by
    // hand while the old results stay open over the grid.
    setSearch("");
    setPickerOpen(false);
    setPickerHighlight(0);
    searchInputRef.current?.focus();
  }

  function updateLine(id: string, patch: Partial<Line>) {
    setLines((cur) => cur.map((l) => (l.product.id === id ? { ...l, ...patch } : l)));
  }

  // (172, Candela C4) Client-side GRN math — the same pure helpers
  // the server uses, so the totals the user sees are the GRN the
  // server stores. Landed cost is allocated pro-rata by line gross.
  const lineCostPaisa = (l: Line) => rupeesToPaisa(l.costRupees) ?? 0;
  const lineGross = (l: Line) => grnLineTotalPaisa({ qty: l.qty, cost_paisa: lineCostPaisa(l) });
  const lineDiscount = (l: Line) =>
    grnLineDiscountPaisa(lineGross(l), Number(l.discountPercent) || 0);
  const linePurchaseTax = (l: Line) =>
    grnLinePurchaseTaxPaisa({
      qty: l.qty,
      cost_paisa: lineCostPaisa(l),
      retail_price_paisa: l.product.retail_price_paisa,
      purchase_tax_percent: Number(l.purchaseTaxPercent) || 0,
      purchase_tax_basis: l.product.purchase_tax_basis,
    });
  const lineNetTotal = (l: Line) => lineGross(l) - lineDiscount(l);
  const goodsTotal = lines.reduce((sum, l) => sum + lineGross(l), 0);
  // Total quantity across all lines — shown at the LEFT of the totals
  // strip (owner Dec 24, 2026: Goods total ki jagah total quantity).
  const totalQty = lines.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
  const discountTotal = lines.reduce((sum, l) => sum + lineDiscount(l), 0);
  const purchaseTaxTotal = lines.reduce((sum, l) => sum + linePurchaseTax(l), 0);
  const landedTotal =
    (rupeesToPaisa(loadingRs) ?? 0) + (rupeesToPaisa(freightRs) ?? 0) + (rupeesToPaisa(otherRs) ?? 0);
  // Advance tax: the Rs value is the authority when typed; when only
  // a % is typed it is computed on the net goods value.
  const advanceTaxPaisa =
    advanceTaxRs.trim() !== ""
      ? (rupeesToPaisa(advanceTaxRs) ?? 0)
      : advanceTaxPercent.trim() !== ""
        ? Math.round(((goodsTotal - discountTotal) * (Number(advanceTaxPercent) || 0)) / 100)
        : 0;
  const adjPaisa = parseSignedRupees(adjAmountRs);
  const grandTotal = grnGrandTotalPaisa({
    goods_paisa: goodsTotal,
    discount_paisa: discountTotal,
    landed_paisa: landedTotal,
    purchase_tax_paisa: purchaseTaxTotal,
    advance_tax_paisa: advanceTaxPaisa,
    adj_paisa: adjPaisa ?? 0,
  });
  const invoiceAmountPaisa = invoiceAmountRs.trim() === "" ? null : (rupeesToPaisa(invoiceAmountRs) ?? null);

  function parseSignedRupees(value: string): number | null {
    const s = value.trim();
    if (s === "") return null;
    const m = /^(-?)(\d+)(\.\d{1,2})?$/.exec(s);
    if (!m) return null;
    const sign = m[1] === "-" ? -1 : 1;
    const frac = (m[3] ?? ".").slice(1).padEnd(2, "0");
    return sign * (parseInt(m[2], 10) * 100 + parseInt(frac, 10));
  }

  const lineTotal = (l: Line) => lineNetTotal(l);
  const colSpan = useMemo(
    () =>
      5 +
      COLUMNS.filter((c) => c.key !== "detail" && cols[c.key]).length,
    [cols],
  );

  // (owner Dec 23, 2026) Lines-grid column widths, sized by
  // field type: Product is the wide reading column, Comments is
  // long free text, dates are medium (a native date input needs
  // its picker icon), Qty / Cost / % fields stay small — they
  // only ever hold short numbers. The grid is a fixed-layout
  // table whose columns keep these widths in EVERY checkbox
  // combination: with all columns on, the table is wider than a
  // 1366 laptop, so the grid box scrolls sideways instead of
  // squeezing the fixed-width inputs until they overlap and
  // clip (Comments on karne se layout kharab ho raha tha). The
  // table's min-width is the exact sum of the visible columns,
  // so no combination can ever compress a column below its width.
  const GRID_COL_WIDTHS: Record<string, number> = {
    product: 260,
    qty: 112,
    cost: 100,
    batch: 110,
    mfg: 142,
    expiry: 142,
    discount: 76,
    tax: 76,
    comment: 190,
    retail: 92,
    total: 104,
  };
  const gridColWidths = useMemo(() => {
    const widths = [
      GRID_COL_WIDTHS.product,
      GRID_COL_WIDTHS.qty,
      GRID_COL_WIDTHS.cost,
    ];
    for (const c of COLUMNS) {
      if (c.key === "detail") continue;
      if (cols[c.key]) widths.push(GRID_COL_WIDTHS[c.key]);
    }
    widths.push(GRID_COL_WIDTHS.total, cols.detail ? 138 : 76);
    return widths;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols]);
  const gridMinWidth = gridColWidths.reduce((a, b) => a + b, 0);

  // ONE validation for the whole popup (the old per-step checks,
  // merged unchanged): supplier, at least one line, every line's
  // qty / cost / dates / discount / tax, then the header amounts.
  // Runs before BOTH save actions, so nothing invalid can be
  // received or held from this screen.
  function validateAll(): string | null {
    if (!supplierName.trim()) return "Supplier is required";
    if (lines.length === 0) return "Add at least one product";
    const today = new Date().toISOString().slice(0, 10);
    for (const l of lines) {
      if (!(l.qty > 0)) return `Quantity for ${l.product.name} must be above 0`;
      if (rupeesToPaisa(l.costRupees) === null) return `Cost for ${l.product.name} must be a valid amount`;
      // Expiry is optional (owner Dec 7, 2026) — only a given
      // date is checked, and it must be today or later.
      if (l.expiryDate && l.expiryDate < today) return `Expiry Date for ${l.product.name} must be today or later — expired stock cannot be received`;
      // MFG (owner Dec 12, 2026) — a given date must be today or
      // earlier, and on or before the expiry when both are given.
      if (l.mfgDate && l.mfgDate > today) return `MFG Date for ${l.product.name} must be today or earlier — a future manufacturing date cannot be received`;
      if (l.mfgDate && l.expiryDate && l.mfgDate > l.expiryDate) return `MFG Date for ${l.product.name} must be on or before the Expiry Date`;
      const disc = Number(l.discountPercent);
      if (l.discountPercent.trim() !== "" && (!Number.isFinite(disc) || disc < 0 || disc > 100)) {
        return `Discount for ${l.product.name} must be a percentage between 0 and 100`;
      }
      const tax = Number(l.purchaseTaxPercent);
      if (l.purchaseTaxPercent.trim() !== "" && (!Number.isFinite(tax) || tax < 0 || tax > 100)) {
        return `Purchase Tax for ${l.product.name} must be a percentage between 0 and 100`;
      }
    }
    if (invoiceAmountRs.trim() !== "" && rupeesToPaisa(invoiceAmountRs) === null) {
      return "Invoice Amount must be a valid amount";
    }
    for (const [label, value] of [["Loading Expense", loadingRs], ["Freight Expense", freightRs], ["Other Expense", otherRs]] as const) {
      if (value.trim() !== "" && rupeesToPaisa(value) === null) return `${label} must be a valid amount`;
    }
    const advPct = Number(advanceTaxPercent);
    if (advanceTaxPercent.trim() !== "" && (!Number.isFinite(advPct) || advPct < 0 || advPct > 100)) {
      return "Advance Tax % must be a percentage between 0 and 100";
    }
    if (advanceTaxRs.trim() !== "" && rupeesToPaisa(advanceTaxRs) === null) {
      return "Val must be a valid amount";
    }
    if (adjAmountRs.trim() !== "" && parseSignedRupees(adjAmountRs) === null) {
      return "Adj. Amount must be a valid amount (a negative value is allowed)";
    }
    return null;
  }

  // (172, Candela C4) The full GRN payload, including the header
  // depth and per-line discount / purchase tax / comments. The
  // server derives the discount, tax, landed and grand totals.
  function grnPayload() {
    return {
      supplierName: supplierName.trim(),
      supplierId,
      branchId: branchId || null,
      poId: poId || null,
      invoiceNo: invoiceNo.trim() || null,
      invoiceAmountPaisa: invoiceAmountPaisa,
      billNo: billNo.trim() || null,
      billDate: billDate || null,
      dueDate: dueDate || null,
      paymentMode: paymentMode || null,
      comments: grnComments.trim() || null,
      loadingExpensePaisa: rupeesToPaisa(loadingRs) ?? 0,
      freightExpensePaisa: rupeesToPaisa(freightRs) ?? 0,
      otherExpensePaisa: rupeesToPaisa(otherRs) ?? 0,
      advanceTaxPercent: advanceTaxPercent.trim() === "" ? null : Number(advanceTaxPercent),
      advanceTaxPaisa: advanceTaxPaisa,
      adjAmountPaisa: adjPaisa ?? 0,
      items: lines.map((l) => ({
        productId: l.product.id,
        qty: l.qty,
        costPaisa: rupeesToPaisa(l.costRupees) ?? 0,
        batchNo: l.batchNo.trim() || null,
        expiryDate: l.expiryDate || null,
        mfgDate: l.mfgDate || null,
        discountPercent: l.discountPercent.trim() === "" ? null : Number(l.discountPercent),
        purchaseTaxPercent: l.purchaseTaxPercent.trim() === "" ? null : Number(l.purchaseTaxPercent),
        comment: l.comment.trim() || null,
      })),
    };
  }

  async function confirmAndReceive() {
    const problem = validateAll();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    setDraftWarning(null);
    try {
      const created = await apiPost<{ grn: { id: string; grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: unknown[] } }>(
        "/api/retail/grns",
        grnPayload(),
      );
      try {
        const received = await apiPost<{ grn: { grn_no: string; total_cost_paisa: number; grand_total_paisa: number; items: unknown[] } }>(
          `/api/retail/grns/${created.grn.id}/receive`,
          {},
        );
        setDone({
          id: created.grn.id,
          grn_no: received.grn.grn_no,
          total_cost_paisa: received.grn.total_cost_paisa,
          grand_total_paisa: received.grn.grand_total_paisa,
          items: received.grn.items.length,
        });
        if (benefitType) {
          try {
            await apiPost("/api/retail/grns/vendor-benefits", {
              grnId: created.grn.id,
              benefitType,
              description: benefitDescription.trim(),
              amountPaisa: benefitAmountRs.trim() === "" ? 0 : (rupeesToPaisa(benefitAmountRs) ?? 0),
              qty: benefitQty.trim() === "" ? undefined : Number(benefitQty),
            });
            setBenefitNote("Supplier benefit recorded for this GRN — see Supplier Schemes & Benefits on the Stock screen.");
          } catch {
            setBenefitNote("The GRN was received, but the supplier benefit could not be recorded. Record it from Supplier Schemes & Benefits on the Stock screen.");
          }
        }
      } catch (e) {
        // The draft exists but stock was NOT received — say so plainly.
        setDraftWarning(
          `Draft ${created.grn.grn_no} was created but receiving failed: ${(e as Error).message}. ` +
          "The stock has not been added. Receive the draft again from the Stock screen once the problem is fixed.",
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // (172, Candela C4) Hold: save the draft WITHOUT receiving it.
  // The stock is not added; the draft sits in the Held GRNs list on
  // the Stock screen, where it can be received later (Retrieve).
  async function saveDraft() {
    const problem = validateAll();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    setDraftWarning(null);
    try {
      const created = await apiPost<{ grn: { id: string; grn_no: string; grand_total_paisa: number; items: unknown[] } }>(
        "/api/retail/grns",
        grnPayload(),
      );
      setHeld({
        grn_no: created.grn.grn_no,
        grand_total_paisa: created.grn.grand_total_paisa,
        items: created.grn.items.length,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function resetPurchase() {
    setDone(null);
    setHeld(null);
    setLines([]);
    setProductInfo(null);
    setDetailOpen({});
    setSupplierName("");
    setSupplierId(null);
    setInvoiceNo("");
    setInvoiceAmountRs("");
    setBillNo("");
    setBillDate("");
    setDueDate("");
    setPaymentMode("credit");
    setGrnComments("");
    setPoId("");
    setLoadingRs("");
    setFreightRs("");
    setOtherRs("");
    setAdvanceTaxPercent("");
    setAdvanceTaxRs("");
    setAdjAmountRs("");
    setBenefitType("");
    setBenefitDescription("");
    setBenefitAmountRs("");
    setBenefitQty("");
    setBenefitNote(null);
  }

  if (held) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="GRN Hold" subtitle="The draft is saved and the stock has NOT been added yet." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} />
        {/* Bottom clearance — see lib/retail-grn-wizard-layout.ts: the fixed Asan FAB dock (92px) covered this page's bottom row at 1366x768; pb-32 on the scroll region lets the bottom row scroll 36px clear — same geometry inside the fixed-height root. */}
        <div className={`retail-scroll space-y-4 ${GRN_WIZARD_BOTTOM_CLEARANCE_CLASS}`}>
        <Card title="Draft Saved — Held">
          <div className="space-y-2 text-sm">
            <p><span className="text-muted">GRN number:</span> <strong className="text-ink">{held.grn_no}</strong></p>
            <p><span className="text-muted">Items:</span> <strong className="text-ink">{held.items}</strong></p>
            <p><span className="text-muted">Total Amount:</span> <strong className="text-ink">{formatPaisa(held.grand_total_paisa)}</strong></p>
            <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{supplierName}</strong></p>
            <p className="text-muted">Receive it from the Held GRNs list on the Stock screen when the delivery is checked.</p>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href="/retail/stock" className={btnCls}>Back to Stock</Link>
            <button type="button" className={btnGhostCls} onClick={resetPurchase}>
              Receive Another Delivery
            </button>
          </div>
        </Card>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="retail-neat retail-fit space-y-4">
        <PageHeader title="GRN Received" subtitle="The Goods Receipt Note is received — the stock is now on hand and the supplier payable has moved." back={{ href: "/retail/stock", label: "Stock", iconOnly: true }} />
        {/* Bottom clearance — see lib/retail-grn-wizard-layout.ts: the fixed Asan FAB dock (92px) covered this page's bottom row at 1366x768; pb-32 on the scroll region lets the bottom row scroll 36px clear — same geometry inside the fixed-height root. */}
        <div className={`retail-scroll space-y-4 ${GRN_WIZARD_BOTTOM_CLEARANCE_CLASS}`}>
        <Card title="Receiving Complete">
          <div className="space-y-2 text-sm">
            <p><span className="text-muted">GRN number:</span> <strong className="text-ink">{done.grn_no}</strong></p>
            <p><span className="text-muted">Items received:</span> <strong className="text-ink">{done.items}</strong></p>
            <p><span className="text-muted">Total cost:</span> <strong className="text-ink">{formatPaisa(done.total_cost_paisa)}</strong></p>
            <p><span className="text-muted">Total Amount:</span> <strong className="text-ink">{formatPaisa(done.grand_total_paisa)}</strong></p>
            {invoiceNo.trim() && <p><span className="text-muted">Invoice No.:</span> <strong className="text-ink">{invoiceNo.trim()}</strong></p>}
            <p><span className="text-muted">Supplier:</span> <strong className="text-ink">{supplierName}</strong></p>
            <p className="text-muted">Stock added to the branch main store. The supplier payable now includes this GRN.</p>
            {benefitNote && <p className="text-muted">{benefitNote}</p>}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link href={`/retail/stock/label-templates?grn=${done.id}`} className={btnCls}>Print Labels</Link>
            <Link href="/retail/purchases" className={btnGhostCls}>Back to Goods Received Notes</Link>
            <button type="button" className={btnGhostCls} onClick={resetPurchase}>
              Receive Another Delivery
            </button>
          </div>
        </Card>
        </div>
      </div>
    );
  }

  return (
    <div
      className="retail-neat retail-fit grn-one-screen space-y-2"
      onKeyDown={(e) => handleEnterToNextField(e, () => {})}
    >
      <PageHeader
        title="Goods Receipt Note — Add Purchase"
        subtitle="Supplier, items, rates and totals on one screen — nothing is saved until Confirm & Receive Stock."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        actions={
          /* Close (✕) — the popup's one clear exit. Returns to
             the screen the popup was opened from (owner Dec 24,
             2026), NOT a fixed link: see closeToOrigin above.
             The ← above stays the sidebar toggle (owner rule
             Nov 9). */
          <DialogCloseButton
            onClose={closeToOrigin}
            label="Close — back to the previous screen"
          />
        }
      />
      {/* Layout (owner Dec 24, 2026, laptop photo — supersedes
          the Dec 23 one-screen fit): the forced fixed-height fit
          squeezed the sections on a laptop's shorter screen and
          an opened collapse painted OVER the next section. Now
          the Add Purchase Card scrolls vertically (see
          .grn-one-screen in globals.css), every section keeps
          its natural height and never overlaps, the lines grid
          keeps its own capped internal scroll, and the action
          row stays pinned in the footer below, right-aligned so
          the Asan FAB dock (bottom-left) can never cover it. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {draftWarning && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{draftWarning}</span>
          <button type="button" onClick={() => setDraftWarning(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      {/* ONE popup panel — every section below is visible and
          editable at the same time; there are no steps. */}
      <Card title="Add Purchase">
        {/* Sections like the Product Add popup (owner Dec 23,
            2026): every part of the purchase sits in its own
            named, bordered section group — Supplier & Bill,
            Items, Landed Costs, Totals, Supplier Benefit — all
            open on the one screen at the same time. */}
        <GrnSection title="Supplier & Bill">
        <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="Supplier">
            <div className="relative">
              <input
                className={inputCls}
                value={supplierName}
                onChange={(e) => {
                  setSupplierName(e.target.value);
                  setSupplierId(null);
                  setSupHighlight(0);
                  setSupOpen(true);
                }}
                onFocus={() => setSupOpen(true)}
                onBlur={() => setSupOpen(false)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!supOpen) {
                      setSupOpen(true);
                      return;
                    }
                    if (supplierMatches.length === 0) return;
                    setSupHighlight((h) => {
                      const next =
                        e.key === "ArrowDown"
                          ? Math.min(h + 1, supplierMatches.length - 1)
                          : Math.max(h - 1, 0);
                      supListRef.current
                        ?.querySelector(`[data-supplier-idx="${next}"]`)
                        ?.scrollIntoView({ block: "nearest" });
                      return next;
                    });
                  } else if (e.key === "Enter") {
                    if (supOpen && supplierMatches.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      const pick = supplierMatches[supHighlight] ?? supplierMatches[0];
                      if (pick) selectSupplier(pick);
                    }
                  } else if (e.key === "Escape") {
                    setSupOpen(false);
                  }
                }}
                placeholder="Type a supplier name"
                aria-label="Supplier name"
                role="combobox"
                aria-expanded={supOpen && supplierMatches.length > 0}
                aria-controls="add-purchase-supplier-list"
              />
              {supOpen && supplierMatches.length > 0 && (
                <div
                  ref={supListRef}
                  id="add-purchase-supplier-list"
                  className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-56 overflow-y-auto rounded-xl border border-line bg-panel shadow-xl"
                >
                  {supplierMatches.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      data-supplier-idx={idx}
                      aria-selected={idx === supHighlight}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        selectSupplier(s);
                      }}
                      onMouseEnter={() => setSupHighlight(idx)}
                      className={`flex w-full items-center px-3 py-2 text-left transition ${
                        idx === supHighlight ? "bg-inset" : "hover:bg-inset/60"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-semibold leading-snug text-ink">
                          {s.name}
                        </span>
                        <span className="block truncate text-[11px] leading-snug text-muted">
                          {s.phone ? s.phone : "No phone"}
                          {s.address ? ` · ${s.address}` : ""}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Field>
          {branches.length > 0 && (
            <Field label="Branch (optional)">
              <select className={selectCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">No specific branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
          )}
          {purchaseOrders.length > 0 && (
            <Field label="Purchase Order">
              <select className={selectCls} value={poId} onChange={(e) => setPoId(e.target.value)}>
                <option value="">No purchase order — a standalone delivery</option>
                {purchaseOrders.map((p) => <option key={p.id} value={p.id}>{p.po_no} · {p.supplier_name} ({p.status})</option>)}
              </select>
            </Field>
          )}
          <Field label="Invoice No.">
            <input className={inputCls} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="e.g. INV-2026-118" maxLength={60} />
          </Field>
          <Field label="Invoice Amount">
            <input className={inputCls} type="number" min="0" step="0.01" value={invoiceAmountRs} onChange={(e) => setInvoiceAmountRs(e.target.value)} placeholder="As billed by the supplier" />
          </Field>
          <Field label="Bill No.">
            <input className={inputCls} value={billNo} onChange={(e) => setBillNo(e.target.value)} placeholder="Supplier's bill number" maxLength={60} />
          </Field>
          <Field label="Bill Date">
            <input className={inputCls} type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} />
          </Field>
          <Field label="Due Date">
            <input className={inputCls} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Field label="Payment Mode">
            <select className={selectCls} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
              <option value="">— Not recorded —</option>
              <option value="cash">Cash</option>
              <option value="credit">Credit</option>
            </select>
          </Field>
          <div className="sm:col-span-3 lg:col-span-2">
            <Field label="Comments">
              <input className={inputCls} value={grnComments} onChange={(e) => setGrnComments(e.target.value)} placeholder="e.g. Paid half on delivery" maxLength={1000} />
            </Field>
          </div>
        </div>
        </GrnSection>

        <GrnSection title="Items" grow>
        {/* Item picker — search / scan; results open as a dropdown
            over the screen and a click adds the item to the lines
            grid directly below. The dropdown takes no layout
            height, so nothing on this screen ever moves or scrolls
            to make room for results. */}
        <div className="relative">
          {/* ONE inline row (owner Dec 24, 2026, final word: "ye
              inline kro"): the search field, the Search button and
              the Columns tick bar all sit on the SAME line, the way
              the screenshot showed them before the tick bar was
              moved to its own row. There is NO label above the
              search field any more (owner Dec 24, 2026: woh label
              bhi khatam karo) and no hint line under it. Column
              checkboxes show / hide the
              optional grid columns (owner Dec 23, 2026); hiding a
              column never clears its values, they still save with
              the GRN. Clear Rates / Clear Qty ride at the end of
              this same row. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="w-full max-w-xl sm:w-auto sm:min-w-64 sm:flex-1">
              <input ref={searchInputRef} className={inputCls} placeholder="Scan barcode or search by name" value={search} onChange={(e) => { setSearch(e.target.value); setPickerOpen(true); setPickerHighlight(0); }} onFocus={() => setPickerOpen(true)} onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!pickerOpen) { setPickerOpen(true); return; }
                  if (visibleProducts.length === 0) return;
                  setPickerHighlight((h) => {
                    const next = e.key === "ArrowDown"
                      ? Math.min(h + 1, visibleProducts.length - 1)
                      : Math.max(h - 1, 0);
                    pickerListRef.current
                      ?.querySelector(`[data-picker-idx="${next}"]`)
                      ?.scrollIntoView({ block: "nearest" });
                    return next;
                  });
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  // (owner Dec 28, 2026) Enter ADDS, like the
                  // till: an exact code/barcode adds that exact
                  // product (the shared filter only ever returns
                  // the exact code row for a digits query, and
                  // isExactRetailProductCode double-checks it);
                  // a name search adds the highlighted
                  // suggestion. When nothing can be added yet
                  // (results still loading / no match), Enter
                  // just opens/refreshes the results as before.
                  const q = search.trim();
                  // (owner Jan 2, 2027) A letter-prefixed scan
                  // resolves on its digits tail too — the shared
                  // candidates, in order (full code first).
                  const exact =
                    isNumericProductQuery(q) || scanCodeDigits(q) !== null
                      ? codeLookupCandidates(q)
                          .map((c) =>
                            visibleProducts.find((p) =>
                              isExactRetailProductCode(p, c),
                            ),
                          )
                          .find((p) => p !== undefined)
                      : undefined;
                  const pick = exact ?? (pickerOpen ? visibleProducts[Math.min(pickerHighlight, visibleProducts.length - 1)] : undefined);
                  const alreadyAdded = pick ? lines.some((l) => l.product.id === pick.id) : false;
                  if (pick && !alreadyAdded) {
                    addProduct(pick);
                  } else {
                    setPickerOpen(true);
                    paged.reload();
                  }
                } else if (e.key === "Escape") {
                  setPickerOpen(false);
                }
              }} aria-label="Search products" role="combobox" aria-expanded={pickerOpen && visibleProducts.length > 0} aria-controls="add-purchase-product-list" />
            </div>
            <button type="button" className={btnGhostCls} onClick={() => { setPickerOpen(true); paged.reload(); }}>Search</button>
            <button type="button" className={btnGhostCls} onClick={() => setDefOpen(true)}>Product Definition</button>
            <span className="text-xs font-medium text-ink2">Columns:</span>
            {COLUMNS.map((c) => (
              <label key={c.key} className="flex cursor-pointer items-center gap-1 text-xs text-ink2">
                <input
                  type="checkbox"
                  checked={cols[c.key]}
                  onChange={(e) => setCols((cur) => ({ ...cur, [c.key]: e.target.checked }))}
                />
                {c.label}
              </label>
            ))}
            {lines.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines((cur) => cur.map((l) => ({ ...l, costRupees: paisaToRupeesInput(l.product.cost_paisa) })))}
                >
                  Clear Rates
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines((cur) => cur.map((l) => ({ ...l, qty: 1 })))}
                >
                  Clear Qty
                </button>
              </div>
            )}
          </div>
          {searchActive && products === null && <p className="mt-1 text-xs text-muted">Loading products…</p>}
          {pickerOpen && searchActive && products !== null && (
            <div className="absolute inset-x-0 top-full z-30 mt-1 max-w-3xl rounded-xl border border-line bg-panel shadow-2xl">
              <div className="flex items-center justify-between border-b border-line px-3 py-1.5">
                <span className="text-xs font-medium text-muted">{visibleProducts.length === 0 ? "No products found for this search — add the product in the retail catalog first." : "Enter adds the highlighted product — use ↑ ↓ to choose, or click."}</span>
                <button type="button" className="rounded-md px-1.5 text-sm leading-none text-muted transition hover:text-ink" aria-label="Close product results" onClick={() => setPickerOpen(false)}>×</button>
              </div>
              {visibleProducts.length > 0 && (
                <div ref={pickerListRef} id="add-purchase-product-list" role="listbox" className="grid max-h-56 gap-1 overflow-y-auto p-2 sm:grid-cols-2 lg:grid-cols-3">
                  {visibleProducts.map((p, idx) => {
                    const added = lines.some((l) => l.product.id === p.id);
                    const highlighted = idx === Math.min(pickerHighlight, visibleProducts.length - 1);
                    return (
                      <button key={p.id} type="button" disabled={added} data-picker-idx={idx} aria-selected={highlighted} onMouseEnter={() => setPickerHighlight(idx)} onClick={() => addProduct(p)} className={`rounded-lg border px-2.5 py-1.5 text-left transition brand-hover-border disabled:opacity-50 ${highlighted ? "border-ink/40 bg-inset" : "border-line bg-inset/40"}`}>
                        <span className="block truncate text-[13px] font-medium text-ink">{retailProductDisplayName(p)}</span>
                        <span className="block truncate text-[11px] text-muted">{p.sku}{p.barcode ? ` · ${p.barcode}` : ""} · {formatPaisa(netRetailPaisa(p))} · per {p.base_unit}{formatPacks(p.units ?? []) !== "—" ? ` · Pack: ${formatPacks(p.units ?? [])}` : ""}</span>
                        <span className="block text-[11px] font-semibold text-emerald-300">{added ? "Added" : "Add to this delivery"}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="border-t border-line px-2 py-1">
                <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
              </div>
            </div>
          )}
        </div>

        {/* Lines grid — every line fully editable in place:
            qty, cost, and whichever optional columns are on. */}
        {lines.length === 0 ? (
          <div className="mt-2 shrink-0">
            <EmptyNote>No products selected yet. Search above and add at least one product.</EmptyNote>
          </div>
        ) : (
          <div className={`grn-lines mt-2 ${tableWrapCls}`}>
            <table className="w-full table-fixed text-sm" style={{ minWidth: gridMinWidth }}>
              <colgroup>
                {gridColWidths.map((w, i) => (
                  <col key={i} style={{ width: w }} />
                ))}
              </colgroup>
              <thead className={`${theadCls} [&_th]:bg-inset`}>
                <tr>
                  <th className={thCls}>Product</th>
                  <th className={thNumCls}>Qty</th>
                  <th className={thNumCls}>Cost</th>
                  {cols.batch && <th className={thCls}>Batch No.</th>}
                  {cols.mfg && <th className={thCls}>MFG Date</th>}
                  {cols.expiry && <th className={thCls}>Expiry Date</th>}
                  {cols.discount && <th className={thNumCls}>Discount %</th>}
                  {cols.tax && <th className={thNumCls}>Purchase Tax %</th>}
                  {cols.comment && <th className={thCls}>Comments</th>}
                  {cols.retail && <th className={thNumCls}>Retail Price</th>}
                  <th className={thNumCls}>Total Amt</th>
                  <th className={thCls}> </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <Fragment key={l.product.id}>
                  <tr className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>
                      {/* (owner Dec 24, 2026, professional pass) ONE
                          line per product: bold name + muted code /
                          unit / pack facts inline, truncated — the
                          old stacked 2–3 line cell was what really
                          made every row tall, however short the
                          fields got. Full facts stay in the title. */}
                      <span
                        className="flex min-w-0 items-baseline gap-1.5"
                        title={`${retailProductDisplayName(l.product)} — ${l.product.sku} · per ${l.product.base_unit} · Pack: ${formatPacks(l.product.units ?? [])}${formatConversions(l.product.units ?? [], l.product.base_unit).length > 0 ? ` · Conversion: ${formatConversions(l.product.units ?? [], l.product.base_unit).join(" · ")}` : ""}`}
                      >
                        <span className="shrink-0 truncate text-xs font-bold leading-none text-ink">{retailProductDisplayName(l.product)}</span>
                        <span className="truncate text-[10px] leading-none text-muted">
                          {l.product.sku} · per {l.product.base_unit} · Pack: {formatPacks(l.product.units ?? [])}
                          {formatConversions(l.product.units ?? [], l.product.base_unit).length > 0 && (
                            <> · {formatConversions(l.product.units ?? [], l.product.base_unit).join(" · ")}{packQtyText(l) && <> · this line: {l.qty} {l.product.base_unit} = {packQtyText(l)}</>}</>
                          )}
                        </span>
                      </span>
                    </td>
                    <td className={tdNumCls}>
                      {/* Segmented stepper: ONE bordered pill —
                          minus | value | plus — so the buttons sit
                          flush with the field at one height instead
                          of three loose boxes drifting apart
                          (owner Dec 24, 2026: plus minus adjust
                          nahi hain). Styled by .grn-stepper in
                          globals.css. */}
                      <span className="grn-stepper">
                        <button type="button" aria-label="Decrease quantity" onClick={() => updateLine(l.product.id, { qty: Math.max(0, Math.round((l.qty - 1) * 1000) / 1000) })}>−</button>
                        <input className="tnum" type="number" min="0" step="0.001" value={l.qty} onChange={(e) => updateLine(l.product.id, { qty: Number(e.target.value) })} aria-label={`Quantity for ${l.product.name}`} />
                        <button type="button" aria-label="Increase quantity" onClick={() => updateLine(l.product.id, { qty: Math.round((l.qty + 1) * 1000) / 1000 })}>+</button>
                      </span>
                    </td>
                    <td className={tdNumCls}>
                      <input className={`${inputCls} mt-0 w-full text-right`} type="number" min="0" step="0.01" value={l.costRupees} onChange={(e) => updateLine(l.product.id, { costRupees: e.target.value })} aria-label={`Cost for ${l.product.name}`} />
                    </td>
                    {cols.batch && (
                      <td className={tdCls}>
                        <input className={`${inputCls} mt-0 w-full`} value={l.batchNo} onChange={(e) => updateLine(l.product.id, { batchNo: e.target.value })} placeholder="e.g. B-2026-10" aria-label={`Batch No. for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.mfg && (
                      <td className={tdCls}>
                        <input className={`${inputCls} mt-0 w-full`} type="date" value={l.mfgDate} onChange={(e) => updateLine(l.product.id, { mfgDate: e.target.value })} aria-label={`MFG Date for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.expiry && (
                      <td className={tdCls}>
                        <input className={`${inputCls} mt-0 w-full`} type="date" value={l.expiryDate} onChange={(e) => updateLine(l.product.id, { expiryDate: e.target.value })} aria-label={`Expiry Date for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.discount && (
                      <td className={tdNumCls}>
                        <input className={`${inputCls} mt-0 w-full text-right`} type="number" min="0" max="100" step="0.01" value={l.discountPercent} onChange={(e) => updateLine(l.product.id, { discountPercent: e.target.value })} placeholder="0" aria-label={`Discount % for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.tax && (
                      <td className={tdNumCls}>
                        <input className={`${inputCls} mt-0 w-full text-right`} type="number" min="0" max="100" step="0.001" value={l.purchaseTaxPercent} onChange={(e) => updateLine(l.product.id, { purchaseTaxPercent: e.target.value })} placeholder="0" aria-label={`Purchase Tax % for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.comment && (
                      <td className={tdCls}>
                        <input className={`${inputCls} mt-0 w-full`} value={l.comment} onChange={(e) => updateLine(l.product.id, { comment: e.target.value })} placeholder="e.g. Fresh stock" maxLength={200} aria-label={`Comments for ${l.product.name}`} />
                      </td>
                    )}
                    {cols.retail && <td className={tdNumCls}>{formatPaisa(netRetailPaisa(l.product))}</td>}
                    <td className={tdNumCls}>
                      <strong className="text-ink">{formatPaisa(lineTotal(l))}</strong>
                      {lineDiscount(l) > 0 && <span className="block text-[10px] leading-tight text-muted">Discount {formatPaisa(lineDiscount(l))}</span>}
                      {linePurchaseTax(l) > 0 && <span className="block text-[10px] leading-tight text-muted">Purchase Tax {formatPaisa(linePurchaseTax(l))}</span>}
                    </td>
                    <td className={tdCls}>
                      <span className="flex gap-1">
                        {cols.detail && (
                          <button type="button" className={btnGhostCls} onClick={() => toggleDetail(l.product.id)} aria-expanded={detailOpen[l.product.id] ?? false}>
                            {detailOpen[l.product.id] ? "Hide Detail" : "Detail"}
                          </button>
                        )}
                        <button type="button" className={btnGhostCls} onClick={() => setLines((cur) => cur.filter((x) => x.product.id !== l.product.id))}>Delete</button>
                      </span>
                    </td>
                  </tr>
                  {cols.detail && detailOpen[l.product.id] && (
                    <tr key={`${l.product.id}-detail`} className="border-t border-line">
                      <td className={tdCls} colSpan={colSpan}>
                        {detailLoading && !productInfo ? (
                          <span className="text-muted">Loading product detail…</span>
                        ) : (() => {
                          const info = productInfo?.line_info[l.product.id];
                          if (!info) return <span className="text-muted">No detail available for this product yet.</span>;
                          const last = productInfo?.last_costs.find((c) => c.product_id === l.product.id);
                          return (
                            <span className="space-y-1">
                              <span className="block"><span className="text-muted">On hand:</span> <strong className="text-ink">{info.on_hand_qty} {info.base_unit}</strong>
                                <span className="text-muted"> · Avg cost: </span><strong className="text-ink">{info.avg_cost_paisa === null ? "—" : formatPaisa(info.avg_cost_paisa)}</strong>
                                <span className="text-muted"> · Retail: </span><strong className="text-ink">{info.retail_price_paisa === null ? "—" : formatPaisa(netRetailPaisa({ retail_price_paisa: info.retail_price_paisa, default_discount: info.default_discount }))}</strong></span>
                              <span className="block"><span className="text-muted">Last posted:</span> <strong className="text-ink">{last ? `${formatPaisa(last.cost_paisa)} (${last.grn_no}${last.received_at ? ` · ${last.received_at.slice(0, 10)}` : ""})` : "Never posted before"}</strong></span>
                              <span className="block"><span className="text-muted">Pack:</span> <strong className="text-ink">{formatPacks(info.packs)}</strong></span>
                            </span>
                          );
                        })()}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Totals live INSIDE the Items section, right under the
            product list — Candela style (owner Dec 24, 2026:
            "Totals ko product list ke andar neeche banao, ek
            screen par sab"). Always visible, never part of the
            Landed-cost collapse: total quantity at the left,
            discount, landed, taxes and adjustment in one strip,
            Total Amount prominent at the right (owner Dec 24,
            2026: left par quantity, Goods total strip se khatam).
            Same figures as before — display only. */}
        {lines.length > 0 && (
          <div className="mt-2 shrink-0 border-t border-line pt-1.5">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs">
              <span className="flex items-baseline gap-1.5"><span className="text-muted">Total Qty</span> <strong className="text-ink">{Number(totalQty.toFixed(3))}</strong></span>
              {discountTotal > 0 && <span className="flex items-baseline gap-1.5"><span className="text-muted">Discount</span> <strong className="text-ink">− {formatPaisa(discountTotal)}</strong></span>}
              {landedTotal > 0 && <span className="flex items-baseline gap-1.5"><span className="text-muted">Landed cost</span> <strong className="text-ink">+ {formatPaisa(landedTotal)}</strong></span>}
              {purchaseTaxTotal > 0 && <span className="flex items-baseline gap-1.5"><span className="text-muted">Purchase Tax</span> <strong className="text-ink">+ {formatPaisa(purchaseTaxTotal)}</strong></span>}
              {advanceTaxPaisa > 0 && <span className="flex items-baseline gap-1.5"><span className="text-muted">Advance Tax</span> <strong className="text-ink">+ {formatPaisa(advanceTaxPaisa)}</strong></span>}
              {(adjPaisa ?? 0) !== 0 && <span className="flex items-baseline gap-1.5"><span className="text-muted">Adjustment</span> <strong className="text-ink">{(adjPaisa ?? 0) > 0 ? "+ " : "− "}{formatPaisa(Math.abs(adjPaisa ?? 0))}</strong></span>}
              <span className="ml-auto flex items-baseline gap-2"><span className="text-[13px] font-semibold text-ink">Total Amount</span> <strong className="text-base font-bold text-ink">{formatPaisa(grandTotal)}</strong></span>
            </div>
            {invoiceAmountPaisa !== null && invoiceAmountPaisa !== grandTotal && (
              <p className="mt-0.5 text-[11px] text-amber-200">Invoice Amount {formatPaisa(invoiceAmountPaisa)} differs from the computed Total Amount by {formatPaisa(Math.abs(invoiceAmountPaisa - grandTotal))} — check the supplier's bill before receiving.</p>
            )}
          </div>
        )}

        </GrnSection>

        {/* (172, Candela C4) Landed-cost expenses, advance tax and
            adjustment — its own full-width fold under the Items
            section (Totals is NOT in here; it lives under the
            product list). Landed cost goes into the batch cost;
            purchase/advance tax do not. The section starts
            COLLAPSED (owner Dec 24, 2026) so the items list gets
            the room; its values still show in the totals strip
            under the list and still save while it is closed. */}
        <GrnFoldSection title="Landed-cost expenses, taxes & adjustment">
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Field label="Loading Expense">
              <input className={inputCls} type="number" min="0" step="0.01" value={loadingRs} onChange={(e) => setLoadingRs(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Freight Expense">
              <input className={inputCls} type="number" min="0" step="0.01" value={freightRs} onChange={(e) => setFreightRs(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Other Expense">
              <input className={inputCls} type="number" min="0" step="0.01" value={otherRs} onChange={(e) => setOtherRs(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Advance Tax %">
              <input
                className={inputCls}
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={advanceTaxPercent}
                onChange={(e) => { setAdvanceTaxPercent(e.target.value); if (e.target.value.trim() !== "") setAdvanceTaxRs(""); }}
                placeholder="0"
              />
            </Field>
            <Field label="Val" hint="Advance Tax value in rupees.">
              <input className={inputCls} type="number" min="0" step="0.01" value={advanceTaxRs} onChange={(e) => setAdvanceTaxRs(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Adj. Amount">
              <input className={inputCls} type="text" inputMode="decimal" value={adjAmountRs} onChange={(e) => setAdjAmountRs(e.target.value)} placeholder="0" />
            </Field>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-muted">Advance Tax: type a % or the Rs amount directly — the Rs amount is stored. Landed cost joins the batch cost; Purchase Tax and Advance Tax are not part of the cost.</p>
        </GrnFoldSection>

        {/* Supplier scheme / benefit (optional) — recorded against
            the created GRN after receiving. Tracking only; it does
            not change stock. Starts COLLAPSED like Landed-cost
            (owner Dec 24, 2026). */}
        <GrnFoldSection title="Supplier scheme / benefit (optional)">
          <p className="mb-1 text-[11px] text-muted">Rebate tracking only — it does not change stock.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Benefit type">
              <select className={inputCls} value={benefitType} onChange={(e) => setBenefitType(e.target.value)}>
                <option value="">— None —</option>
                <option value="free_qty">Free Quantity</option>
                <option value="discount">Discount</option>
                <option value="rebate_due">Rebate Due</option>
              </select>
            </Field>
            <Field label="Description">
              <input className={inputCls} value={benefitDescription} onChange={(e) => setBenefitDescription(e.target.value)} placeholder="e.g. Festive offer" />
            </Field>
            <Field label="Amount (Rs)">
              <input className={inputCls} type="text" inputMode="decimal" value={benefitAmountRs} onChange={(e) => setBenefitAmountRs(e.target.value)} placeholder="0" />
            </Field>
            <Field label="Free quantity">
              <input className={inputCls} type="text" inputMode="decimal" value={benefitQty} onChange={(e) => setBenefitQty(e.target.value)} placeholder="—" />
            </Field>
          </div>
        </GrnFoldSection>

        <p className="mt-2 shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/[0.07] px-3 py-1.5 text-[11px] leading-snug text-amber-200">
          Nothing is saved yet. “Confirm &amp; Receive Stock” creates the GRN and receives it in the same action — stock and the supplier payable move at once. “Hold” saves a draft without adding stock.
        </p>
      </Card>

      {defOpen && (
        <ProductDefinitionPopup
          onClose={() => {
            setDefOpen(false);
            searchInputRef.current?.focus();
          }}
          onSaved={() => paged.reload()}
        />
      )}

      {/* Pinned footer — always on screen, right-aligned so the
          bottom-left Asan FAB dock can never cover the actions. */}
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        <Link href="/retail/purchases" className="mr-2 text-xs text-muted transition hover:text-ink">Cancel and return to Goods Received Notes</Link>
        <button type="button" className={btnGhostCls} onClick={() => void saveDraft()} disabled={busy}>
          {busy ? "Saving…" : "Hold"}
        </button>
        <button type="button" className={btnCls} onClick={() => void confirmAndReceive()} disabled={busy}>
          {busy ? "Receiving…" : "Confirm & Receive Stock"}
        </button>
      </div>
      </div>
    </div>
  );
}
