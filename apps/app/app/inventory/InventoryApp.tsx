"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiDelete, apiGet, apiPost, apiPut, type BranchRow } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput } from "@/lib/money";
import { tradingDayOf } from "@/lib/notification-kinds";
import { downloadCsv } from "@/lib/csv-download";
import { IconDownload, IconPlus, IconReports } from "../components/icons";

const money = formatPaisa;

/** Calendar today in Asia/Karachi as YYYY-MM-DD — export file-name
 *  stamps only. Period defaults must use tradingDayOf (the shared
 *  trading-day helper, which since the midnight promotion IS the
 *  Karachi calendar date), never a forked local date computation. */
function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
import type {
  BranchTransferRow,
  CogsReport,
  GoodsReceiptRow,
  IngredientRow,
  LowStockRow,
  MovementRow,
  ProductionRecipeRow,
  ProductionRunRow,
  PurchaseOrderRow,
  RecipeCoverage,
  RecipeRow,
  SectionPlReport,
  StockCountDetail,
  StockCountListRow,
  StockInOutReport,
  StockLevelRow,
  SupplierRow,
  VarianceSummaryRow,
} from "@/lib/client";
import { Card, DialogCloseButton, Field, btnCls, btnGhostCls, inputCls } from "../components/ui";
import Modal from "../components/Modal";
import { NewSupplierPanel } from "../components/NewSupplierPanel";
import { QtyUnitInput, RateUnitInput, type QtyMode, type RateMode } from "../components/UnitInputs";
import {
  baseQtyToEntered,
  baseUnitOfEntry,
  defaultQtyMode,
  enteredQtyToBase,
  enteredRateToMilliPaisa,
  milliPaisaToEnteredRate,
  prefillQtyMode,
  switcherIngredient,
  trimQty,
  type UnitEntryIngredient,
} from "@/lib/unit-entry";
import { stockStatusOf, STOCK_STATUS_LABELS } from "@/lib/stock-status";
import { formatStockQty, formatStockQtyText } from "@/lib/stock-format";
import type { MergePreview } from "@/lib/ingredient-merge";
import StockQty from "../components/StockQty";
import CountSheet from "../components/CountSheet";
import {
  DEFAULT_STOCK_REASONS,
  normalizeStockReasons,
} from "@/lib/stock-reasons";
import {
  baseMilliPaisaToRateRupees,
  baseMilliRateLabel,
  convertRateInputValue,
  humanRateLabel,
  humanRateUnit,
  rateToBaseMilliPaisa,
  rateUpdatedMessage,
} from "@/lib/inventory-custom";
import QuickPurchaseDialog, { UnitChoiceToggle } from "./QuickPurchaseDialog";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import {
  copiedEditorLines,
  editorCostPaisa,
  editorDetailsFromRecipe,
  editorLineCostPaisa,
  editorLinesFromRecipe,
  findRecipeForScope,
  otherLineQtyMode,
  otherLineSwitcher,
  type EditorLine,
} from "@/lib/recipe-editor";
import { formatUsageQty, usageDisplayRows, usageTotals } from "@/lib/ingredient-usage";
import { daysOfStockText } from "@/lib/days-of-stock";
import { formatBreakdownLine } from "@/lib/stock-in-out";
import {
  groupIngredientsBySection,
  type IngredientSectionGroup,
  type SectionLite,
} from "@/lib/ingredient-sections";
import { groupRowsBySection } from "@/lib/section-grouping";
import { filterStockGroups, filterStockRows } from "@/lib/stock-search";
import { dominantSectionId, recipeMatchesSearch } from "@/lib/recipe-sections";
import { sectionColorFor } from "@/lib/section-colors";
import {
  CollapseAllRow,
  CollapsibleCard,
  SectionBox,
  SectionDot,
  useCollapseSet,
} from "../components/SectionBox";
import {
  countedBaseUnits,
  countedDisplay,
  parseSupplierOrderLine,
  standingRatePrefill,
  supplierOrderLineAmountPaisa,
  supplierOrderTotalPaisa,
  type SupplierOrderIngredient,
  type SupplierOrderLineDraft,
} from "@/lib/supplier-order";
import IngredientPicker, {
  type IngredientPickerOption,
} from "../components/IngredientPicker";

/** Touch band (≤1100px): tappables inside the ingredient rows get a
 *  real 44px target — the same treatment (and the same band) the
 *  role-mobile pass gave the Demands / My Section surfaces. Desktop
 *  rendering is untouched. */
const TOUCH =
  "inline-flex min-h-11 items-center justify-center";

type Tab =
  | "stock" | "ingredients" | "movements" | "recipes" | "counts"
  | "suppliers" | "purchase" | "transfers" | "production" | "sectionpl";

const UNITS = ["g", "kg", "ml", "l", "pcs"] as const;
const MANUAL_KINDS = ["purchase", "adjustment", "wastage"] as const;
const ALL_KINDS = [
  "purchase", "adjustment", "wastage", "deduction", "reversal", "count_variance",
  "transfer_out", "transfer_in", "production_out", "production_in",
] as const;

function factorOf(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}
function baseOf(unit: string): string {
  if (unit === "kg" || unit === "g") return "g";
  if (unit === "l" || unit === "ml") return "ml";
  return "pcs";
}

/** 1500 g with unit kg → "1.5 kg"; 250 g → "250 g"; trims trailing zeros. */
export function fmtQty(qty: number, unit: string): string {
  const f = factorOf(unit);
  const v = f === 1 ? qty : qty / f;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${f === 1 ? baseOf(unit) : unit}`;
}

/** A stored PO line for the printed supplier order + the PO detail
 *  view: the quantity spoken in HUMAN units via formatStockQty
 *  ("2 kg (2,000 g)", never a bare "2000 g"), with the rate re-based
 *  to that same primary unit so the pair always agrees ("Rs 640 /
 *  kg" beside "2 kg"). Display only — stored figures never change. */
export function poLineDisplay(
  qtyBase: number,
  unit: string,
  unitCostPaisa: number,
): { qty: string; ratePaisa: number; rateUnit: string } {
  const sq = formatStockQty(qtyBase, baseOf(unit));
  const qty = sq.secondary ? `${sq.primary} (${sq.secondary})` : sq.primary;
  const rateUnit = sq.primary.split(" ").pop() ?? baseOf(unit);
  const per = rateUnit === "kg" || rateUnit === "L" ? 1000 : 1;
  return { qty, ratePaisa: Math.round(unitCostPaisa * per), rateUnit };
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

/** The three stock states as chips — OUT is deliberately the loudest:
 *  solid red, so a finished ingredient can never hide in the list. */
function statusChip(s: StockLevelRow) {
  const st = stockStatusOf(s.stock_qty, s.reorder_level);
  if (st === "out") {
    return (
      <span className="rounded bg-red-500 px-1.5 py-0.5 text-xs font-bold tracking-wide text-white">
        OUT OF STOCK
      </span>
    );
  }
  if (st === "low") {
    return (
      <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-semibold text-red-300">LOW</span>
    );
  }
  return (
    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs font-semibold text-emerald-300">OK</span>
  );
}

/** Movement kinds in the owner's words, never the database's. */
const KIND_LABELS: Record<string, string> = {
  purchase: "Purchase (stock in)",
  adjustment: "Adjustment",
  wastage: "Wastage",
  deduction: "Sale deduction",
  reversal: "Refund return",
  count_variance: "Stock count difference",
  transfer_out: "Transfer out (to another branch)",
  transfer_in: "Transfer in (from another branch)",
  production_out: "Production — used",
  production_in: "Production — made",
};

/** Units in the owner's words. */
const UNIT_LABELS: Record<string, string> = {
  g: "g (grams)",
  kg: "kg (kilograms)",
  ml: "ml (millilitres)",
  l: "l (litres)",
  pcs: "pcs (pieces)",
};

/* ---- Customization (054): "Other…" everywhere ----
 * The owner's rule: wherever a predefined field does not cover what a
 * kitchen actually has, the user types their own under "Other…" and it
 * becomes part of their record — categories, purchase units, recipe
 * line units, and repeatable custom detail rows. */

/** Unit labels offered for purchase units and "Other" recipe lines.
 *  Mirrors CUSTOM_UNIT_PRESETS in lib/inventory.ts (kept in step by
 *  hand — a preset is only a convenience; any typed label is valid). */
const CUSTOM_UNIT_PRESETS = [
  "kg", "g", "L", "ml", "pcs", "dozen", "packet", "tin", "bottle", "box",
];

type CustomDetail = { label: string; value: string };

/** Repeatable label+value rows ("Add other detail"). The list updates
 *  live as rows are added — the owner's "nechy list m b adjust hoti
 *  rhy". Rows with an empty label are dropped on save. */
function CustomDetailsEditor({
  details, onChange,
}: {
  details: CustomDetail[];
  onChange: (d: CustomDetail[]) => void;
}) {
  return (
    <div className="w-full space-y-2">
      {details.map((d, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          <Field label={i === 0 ? "Detail name" : ""}>
            <input
              className={inputCls}
              value={d.label}
              onChange={(e) =>
                onChange(details.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))
              }
              placeholder="e.g. Brand"
            />
          </Field>
          <Field label={i === 0 ? "Detail" : ""}>
            <input
              className={inputCls}
              value={d.value}
              onChange={(e) =>
                onChange(details.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
              }
              placeholder="e.g. Shan"
            />
          </Field>
          <button
            type="button"
            className="text-red-400 underline"
            onClick={() => onChange(details.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      {details.length < 10 && (
        <button
          type="button"
          className={btnGhostCls}
          onClick={() => onChange([...details, { label: "", value: "" }])}
        >
          + Add other detail
        </button>
      )}
      <p className="text-xs text-faint">
        Anything this form does not ask for — brand, storage, shelf life — add
        it here under your own name. It is saved with the record.
      </p>
    </div>
  );
}

/** A select whose options end in "Other…" — choosing it swaps in a text
 *  input. `value` is the effective text: a chosen option's value, or
 *  the typed text while Other is active. */
function OtherSelect({
  value, onChange, options, otherPlaceholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  otherPlaceholder: string;
}) {
  const isPreset = options.includes(value);
  const [otherMode, setOtherMode] = useState(false);
  const active = otherMode || (value !== "" && !isPreset);
  return active ? (
    <span className="flex items-center gap-2">
      <input
        className={inputCls}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={otherPlaceholder}
        autoFocus
      />
      <button
        type="button"
        className="text-xs text-faint underline"
        onClick={() => {
          setOtherMode(false);
          onChange("");
        }}
      >
        List
      </button>
    </span>
  ) : (
    <select
      className={inputCls}
      value={value}
      onChange={(e) => {
        if (e.target.value === "__other__") setOtherMode(true);
        else onChange(e.target.value);
      }}
    >
      <option value="">— Select —</option>
      {options.map((o) => (
        <option key={o} value={o}>{o}</option>
      ))}
      <option value="__other__">Other…</option>
    </select>
  );
}

/** Friendly first-run panel: what a section is for + the first step. */
function EmptyState({
  icon, title, children, action,
}: {
  icon: string;
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-dashed border-line2 bg-gradient-to-b from-raised/35 to-transparent px-4 py-6 text-center">
      <p className="text-2xl" aria-hidden>{icon}</p>
      <p className="mt-1 font-semibold text-ink">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-sm text-muted">{children}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

interface MenuItemLite {
  id: string;
  name: string;
  is_available?: boolean;
  variants?: { id: string; name: string }[];
}

export default function InventoryApp() {
  const [tab, setTab] = useState<Tab>("stock");
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [ingredients, setIngredients] = useState<IngredientRow[]>([]);
  /* Kitchen sections (069, desi pack) — loaded once here for the
   * section-wise surfaces (Stock boxes, the usage / in-out groups,
   * movement chips, recipe groups). The endpoint only exists for
   * desi tenants; elsewhere it 403s and every surface below keeps
   * its flat rendering, exactly as before. The Ingredients tab
   * keeps its own fetch (Train 34) — this list is not shared with
   * it, so each surface degrades independently. */
  const [sections, setSections] = useState<SectionLite[]>([]);
  useEffect(() => {
    apiGet<{ sections: SectionLite[] }>("/api/inventory/sections")
      .then((d) => setSections(d.sections))
      .catch(() => setSections([]));
  }, []);
  /* The caller's own role (from /api/me — display only, the API is
   * the real gate). The Section Profit tab is PROFIT: it renders
   * only for the finance roles (lib/finance-roles.ts — owner +
   * accountant), exactly the list its API route enforces. */
  const [myRole, setMyRole] = useState("");
  useEffect(() => {
    apiGet<{ role: string | null }>("/api/me")
      .then((d) => setMyRole((d.role ?? "").toLowerCase()))
      .catch(() => setMyRole(""));
  }, []);
  const canSeeSectionPl = ACCOUNTING_BOOKS_ROLES.includes(myRole);
  const [sectionPl, setSectionPl] = useState<SectionPlReport | null>(null);
  /** ingredient id → its home section id (null = untagged), over
   *  the FULL list: a since-deactivated ingredient still appears in
   *  period reports, and its rows must group under its section. */
  const sectionByIngredient = useMemo(
    () => new Map(ingredients.map((i) => [i.id, i.section_id])),
    [ingredients],
  );
  const [stock, setStock] = useState<StockLevelRow[]>([]);
  const [stockValue, setStockValue] = useState(0);
  const [lowAll, setLowAll] = useState<LowStockRow[]>([]);
  const [coverage, setCoverage] = useState<RecipeCoverage | null>(null);
  const [coverageExpanded, setCoverageExpanded] = useState(false);
  /** Coverage click-through (Ease Pack): the dish whose name was
   *  tapped in the coverage card's list — the Recipes tab loads it
   *  into its editor and clears this via onJumpHandled. */
  const [recipeJumpId, setRecipeJumpId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // The period opens on the current TRADING day (tradingDayOf, the
  // shared helper in lib/notification-kinds.ts — since the midnight
  // promotion that IS the Asia/Karachi calendar date, the same day
  // Reports / the Owner Dashboard book to). Do not fork this with a
  // local today computation: the helper is the single definition.
  const today = tradingDayOf(new Date());
  // Quick-pick reasons for wastage / adjustments (Train 40, G10): the
  // tenant's list from Settings → Stock Reasons; the product defaults
  // until the fetch lands (and if it fails — the chips are a
  // convenience, never a blocker).
  const [reasonChips, setReasonChips] = useState<string[]>([...DEFAULT_STOCK_REASONS]);
  useEffect(() => {
    apiGet<{ reasons: string[] }>("/api/inventory/reasons")
      .then((r) => setReasonChips(normalizeStockReasons(r.reasons)))
      .catch(() => { /* keep the defaults */ });
  }, []);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [cogs, setCogs] = useState<CogsReport | null>(null);
  const [inOut, setInOut] = useState<StockInOutReport | null>(null);
  const [variance, setVariance] = useState<VarianceSummaryRow | null>(null);

  const flash = (msg: string) => {
    setNotice(msg);
    setError("");
  };
  const fail = (msg: string) => {
    setError(msg);
    setNotice("");
  };

  const loadBasics = useCallback(async () => {
    const [b, ing, low, cov] = await Promise.all([
      apiGet<{ branches: BranchRow[] }>("/api/branches"),
      apiGet<{ ingredients: IngredientRow[] }>("/api/inventory/ingredients?includeInactive=true"),
      apiGet<{ lowStock: LowStockRow[] }>("/api/inventory/low-stock"),
      apiGet<{ coverage: RecipeCoverage }>("/api/inventory/coverage"),
    ]);
    setBranches(b.branches);
    setIngredients(ing.ingredients);
    setLowAll(low.lowStock);
    setCoverage(cov.coverage);
    setBranchId((prev) => prev || b.branches[0]?.id || "");
  }, []);

  const loadStock = useCallback(async () => {
    if (!branchId) return;
    const s = await apiGet<{ stock: StockLevelRow[]; total_value_paisa: number }>(
      `/api/inventory/stock?branchId=${branchId}`,
    );
    setStock(s.stock);
    setStockValue(s.total_value_paisa);
  }, [branchId]);

  const loadReports = useCallback(async () => {
    if (!branchId) return;
    const qs = `from=${from}&to=${to}&branchId=${branchId}`;
    const [c, v, io] = await Promise.all([
      apiGet<{ cogs: CogsReport }>(`/api/inventory/cogs?${qs}`),
      apiGet<{ variance: VarianceSummaryRow }>(`/api/inventory/variance?${qs}`),
      apiGet<{ inOut: StockInOutReport }>(`/api/inventory/in-out?${qs}`),
    ]);
    setCogs(c.cogs);
    setVariance(v.variance);
    setInOut(io.inOut);
  }, [branchId, from, to]);

  /* Section Profit loads apart from loadReports on purpose: the
   * report is finance-gated, so it is fetched ONLY while its tab is
   * open for a role allowed to see it — every other role's session
   * never even asks (the API would 403 regardless). */
  const loadSectionPl = useCallback(async () => {
    if (!branchId || !canSeeSectionPl) return;
    const qs = `from=${from}&to=${to}&branchId=${branchId}`;
    const r = await apiGet<{ sectionPl: SectionPlReport }>(
      `/api/inventory/section-pl?${qs}`,
    );
    setSectionPl(r.sectionPl);
  }, [branchId, from, to, canSeeSectionPl]);

  useEffect(() => {
    if (tab !== "sectionpl") return;
    loadSectionPl().catch((e) =>
      fail(e instanceof Error ? e.message : "Failed to load section profit"),
    );
  }, [tab, loadSectionPl]);

  const reloadAll = useCallback(async () => {
    try {
      await loadBasics();
      await loadStock();
      await loadReports();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Failed to load inventory");
    }
  }, [loadBasics, loadStock, loadReports]);

  useEffect(() => {
    void reloadAll();
  }, [reloadAll]);

  const branchLow = useMemo(
    () => lowAll.filter((l) => l.branch_id === branchId),
    [lowAll, branchId],
  );

  /** Action-bar export: the stock list exactly as loaded for the
   *  selected branch (quantities in each ingredient's own unit). */
  const exportStockCsv = () => {
    const branch = branches.find((b) => b.id === branchId);
    const slug = (branch?.name ?? "branch").toLowerCase().replace(/[^a-z0-9]+/g, "-");
    downloadCsv(`stock-${slug}-${todayPkt()}.csv`, [
      ["Ingredient", "Stock", "Unit cost (Rs)", "Stock value (Rs)", "Reorder level", "Status"],
      ...stock.map((s) => [
        s.name,
        fmtQty(s.stock_qty, s.unit),
        paisaToRupeesInput(Math.round((s.cost_rate_milli_paisa * factorOf(s.unit)) / 1000)),
        paisaToRupeesInput(s.stock_value_paisa),
        fmtQty(s.reorder_level, s.unit),
        STOCK_STATUS_LABELS[stockStatusOf(s.stock_qty, s.reorder_level)],
      ]),
    ]);
  };

  const activeIngredients = useMemo(
    () => ingredients.filter((i) => i.is_active),
    [ingredients],
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink">📦 Inventory</h1>
          <p className="text-sm text-muted">
            Ingredients, recipes, stock &amp; food cost — stock updates itself
            the moment a sale is paid.
          </p>
        </div>
        {/* List action bar (Axsura-parity pack): Export the loaded
            stock list, jump to Reports, primary Add rightmost. No
            manual "Sync" button — stock sync is automatic. */}
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/" className={btnGhostCls}>← Home</Link>
          <button
            type="button"
            onClick={exportStockCsv}
            disabled={stock.length === 0}
            className={`${btnGhostCls} inline-flex items-center gap-1.5 disabled:opacity-50`}
          >
            <IconDownload className="h-4 w-4" /> Export
          </button>
          <Link href="/reports?tab=items" className={`${btnGhostCls} inline-flex items-center gap-1.5`}>
            <IconReports className="h-4 w-4" /> Reports
          </Link>
          <button
            type="button"
            onClick={() => setTab("ingredients")}
            className={`${btnCls} inline-flex items-center gap-1.5`}
          >
            <IconPlus className="h-4 w-4" /> Add ingredient
          </button>
        </div>
      </header>

      {error && (
        <p className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p>
      )}
      {notice && (
        <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{notice}</p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Branch">
          <select
            className={inputCls}
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>

      {/* Summary cards — items-start so a tall card never stretches the
          others; each card keeps its own natural height. */}
      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <div className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl transition duration-200 hover:-translate-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-faint">Recipe coverage</p>
          <p className="tnum mt-3 text-[clamp(16px,2.2vw,27px)] font-bold leading-none tracking-tight text-ink">
            {coverage ? `${coverage.coverage_percent}%` : "—"}
          </p>
          <p className="mt-1.5 text-[13px] text-muted">
            {coverage
              ? `${coverage.mapped_items} of ${coverage.total_items} active items mapped` +
                (coverage.unmapped_items.length ? "" : " — every item mapped 🎉")
              : ""}
          </p>
          {coverage && coverage.unmapped_items.length > 0 && (
            <>
              <button
                type="button"
                aria-expanded={coverageExpanded}
                onClick={() => setCoverageExpanded((v) => !v)}
                className="mt-2 inline-flex min-h-10 items-center px-1 text-[13px] font-medium text-muted underline decoration-dotted underline-offset-2 transition hover:text-ink"
              >
                {coverageExpanded
                  ? "Hide items"
                  : `Show the ${coverage.unmapped_items.length} items without a recipe`}
              </button>
              {coverageExpanded && (
                <div className="mt-2 max-h-[180px] overflow-y-auto pr-1">
                  <p className="mb-1 text-xs text-faint">
                    Tap a dish to open it in the recipe editor.
                  </p>
                  <ul className="space-y-0.5 text-[13px] text-muted">
                    {coverage.unmapped_items.map((u) => (
                      <li key={u.id}>
                        <button
                          type="button"
                          className="text-left underline decoration-dotted underline-offset-2 transition hover:text-ink"
                          onClick={() => {
                            setRecipeJumpId(u.id);
                            setTab("recipes");
                          }}
                        >
                          {u.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
        <div className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl transition duration-200 hover:-translate-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-faint">Stock value (branch)</p>
          <p className="tnum mt-3 text-[clamp(16px,2.2vw,27px)] font-bold leading-none tracking-tight text-ink">{money(stockValue)}</p>
          <p className="mt-1.5 text-[13px] text-muted">What the stock on your shelves is worth, at today&apos;s ingredient costs.</p>
        </div>
        <div className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl transition duration-200 hover:-translate-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-faint">Low stock (branch)</p>
          <p className={`tnum mt-3 text-[clamp(16px,2.2vw,27px)] font-bold leading-none tracking-tight ${branchLow.length ? "text-red-400" : "text-ink"}`}>
            {branchLow.length}
          </p>
          <p className="mt-1.5 text-[13px] text-muted">
            {branchLow.length
              ? branchLow.map((l) => {
                  const days = daysOfStockText(l.days_of_stock ?? null);
                  return `${l.name} (${formatStockQtyText(l.stock_qty, l.base_unit)}${days ? ` · ${days}` : ""})`;
                }).join(", ")
              : "Nothing at or below reorder level."}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl transition duration-200 hover:-translate-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-faint">{`Food cost ${from === to ? "(day)" : "(period)"}`}</p>
          <p className="tnum mt-3 text-[clamp(16px,2.2vw,27px)] font-bold leading-none tracking-tight text-ink">
            {cogs && cogs.food_cost_percent != null ? `${cogs.food_cost_percent}%` : "—"}
          </p>
          <p className="mt-1.5 text-[13px] text-muted">
            {cogs
              ? `Ingredients used cost ${money(cogs.cogs_paisa)} out of ${money(cogs.gross_sales_paisa)} sales in this period (refunds already adjusted).`
              : ""}
          </p>
        </div>
      </div>

      {/* Tabs — Section Profit appears only for the finance roles
          (owner + accountant); every other role never sees the tab,
          and its API refuses them regardless. */}
      <div className="flex flex-wrap gap-2">
        {((["stock", "ingredients", "movements", "recipes", "counts", "suppliers", "purchase", "transfers", "production"] as Tab[])
          .concat(canSeeSectionPl ? ["sectionpl" as Tab] : [])
        ).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={
              tab === t
                ? "min-h-10 rounded-xl bg-grad-primary px-3 py-1.5 text-sm font-semibold text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15 transition duration-200 max-[1100px]:min-h-11"
                : "min-h-10 rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-3 py-1.5 text-sm font-medium text-ink2 shadow-sm transition duration-200 brand-ghost-hover hover:bg-raised hover:text-ink max-[1100px]:min-h-11"
            }
          >
            {t === "stock" && "Stock"}
            {t === "ingredients" && "Ingredients"}
            {t === "movements" && "Movements"}
            {t === "recipes" && "Recipes"}
            {t === "counts" && "Stock Counts"}
            {t === "suppliers" && "Suppliers"}
            {t === "purchase" && "Purchase Orders"}
            {t === "transfers" && "Transfers"}
            {t === "production" && "Production"}
            {t === "sectionpl" && "Section Profit"}
          </button>
        ))}
      </div>

      {tab === "stock" && (
        <>
          <IngredientUsageCard
            cogs={cogs}
            hasUnmapped={!!coverage && coverage.unmapped_items.length > 0}
            sections={sections}
            sectionByIngredient={sectionByIngredient}
          />
          <StockInOutCard
            inOut={inOut}
            sections={sections}
            sectionByIngredient={sectionByIngredient}
          />
          <StockTab
            stock={stock}
            ingredients={activeIngredients}
            sections={sections}
            branchId={branchId}
            reasonChips={reasonChips}
            onGoIngredients={() => setTab("ingredients")}
            onDone={async (msg) => { flash(msg); await reloadAll(); }}
            onError={fail}
          />
        </>
      )}
      {tab === "ingredients" && (
        <IngredientsTab
          ingredients={ingredients}
          stock={stock}
          branchId={branchId}
          myRole={myRole}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
          isOwner={myRole === "owner"}
        />
      )}
      {tab === "movements" && (
        <MovementsTab
          ingredients={ingredients}
          pickerIngredients={activeIngredients}
          sections={sections}
          branchId={branchId}
          reasonChips={reasonChips}
          refreshKey={`${stockValue}-${ingredients.length}`}
          onError={fail}
        />
      )}
      {tab === "recipes" && (
        <RecipesTab
          ingredients={activeIngredients}
          allIngredients={ingredients}
          sections={sections}
          stock={stock}
          coverage={coverage}
          jumpItemId={recipeJumpId}
          onJumpHandled={() => setRecipeJumpId(null)}
          onGoIngredients={() => setTab("ingredients")}
          onIngredientCreated={(ing) => setIngredients((prev) => [...prev, ing])}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "counts" && (
        <CountsTab
          branchId={branchId}
          sections={sections}
          variance={variance}
          periodLabel={`${from} → ${to}`}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "suppliers" && (
        <SuppliersTab
          ingredients={ingredients}
          stock={stock}
          branches={branches}
          branchId={branchId}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "purchase" && (
        <PurchaseOrdersTab
          branches={branches}
          ingredients={activeIngredients}
          defaultBranchId={branchId}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "transfers" && (
        <TransfersTab
          branches={branches}
          ingredients={activeIngredients}
          defaultBranchId={branchId}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "production" && (
        <ProductionTab
          branches={branches}
          ingredients={activeIngredients}
          allIngredients={ingredients}
          defaultBranchId={branchId}
          onDone={async (msg) => { flash(msg); await reloadAll(); }}
          onError={fail}
        />
      )}
      {tab === "sectionpl" && canSeeSectionPl && (
        <SectionPlCard report={sectionPl} />
      )}
    </div>
  );
}

/* ---------------- Ingredient usage (selected period) ----------------
 * The per-ingredient breakdown behind the Food cost card: the COGS
 * report has always computed by_ingredient, this card is its first
 * rendering. Figures are the report's own — the totals row is built
 * to tie exactly to the Food cost card's "Ingredients used cost" for
 * the same From/To period (see lib/ingredient-usage.ts). */
function IngredientUsageCard({
  cogs,
  hasUnmapped,
  sections,
  sectionByIngredient,
}: {
  cogs: CogsReport | null;
  hasUnmapped: boolean;
  /** The tenant's kitchen sections; empty where the sections
   *  surface does not exist — the card then renders flat, exactly
   *  as it always has. */
  sections: SectionLite[];
  /** ingredient id → home section id, for grouping the rows. */
  sectionByIngredient: Map<string, string | null>;
}) {
  const rows = cogs ? usageDisplayRows(cogs.by_ingredient) : [];
  const totals = cogs ? usageTotals(cogs.by_ingredient, cogs.other_cogs_paisa) : null;
  const showTable = cogs !== null && (rows.length > 0 || cogs.other_cogs_paisa !== 0);
  /* Section-wise grouping (owner order, Oct 21, 2026): where the
   * tenant has sections, the used ingredients fold under their
   * home section's subheader (colour dot + name + the section's
   * value subtotal), each section's rows staying value-descending
   * as usageDisplayRows ordered them. Grouping only partitions
   * the rows — the "Other recipe items" row stays ungrouped at
   * the end and the totals row is the report's own, so the card
   * still ties to the Food cost card to the paisa. */
  const groups =
    sections.length > 0
      ? groupRowsBySection(rows, sections, (r) => sectionByIngredient.get(r.ingredient_id) ?? null)
      : [];
  const grouped = groups.length > 0;
  /* The groups fold like every other section-grouped surface
   * (owner order, Oct 22, 2026: "inko b collapse bnao jasy dosry
   * bnay huy"): the shared SectionBox accordion, its own view key,
   * remembered per device, open by default. The box header carries
   * the section's value total — the same sum the old static
   * subheader row showed — so a collapsed group still tells its
   * story and no figure changes anywhere. */
  const usageBoxes = useCollapseSet("usage");
  const usageRow = (r: (typeof rows)[number]) => (
    <tr key={r.ingredient_id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
      <td className="px-3.5 py-3 font-medium text-ink">{r.ingredient_name}</td>
      <td className="px-3.5 py-3 tnum text-ink2">{formatUsageQty(r.qty_used, r.unit)}</td>
      <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(r.value_paisa)}</td>
    </tr>
  );
  return (
    <Card title="Ingredient usage">
      {!cogs ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-muted">
            What paid sales used in the period selected above, by ingredient.
          </p>
          {showTable ? (
            grouped ? (
              <>
                {/* One collapsible box per section (the shared
                    SectionBox, as on the Ingredients / Stock /
                    Recipes surfaces): the header band carries the
                    section's colour + name + its value total, and
                    folds the section's rows away. The "Other"
                    row and the grand total stay ungrouped below,
                    the report's own figures, unchanged. */}
                <div className="mt-3 space-y-4">
                  <CollapseAllRow
                    onCollapseAll={() => usageBoxes.setAll(groups.map((g) => g.key), false)}
                    onExpandAll={() => usageBoxes.setAll(groups.map((g) => g.key), true)}
                  />
                  {groups.map((g) => (
                    <SectionBox
                      key={g.key}
                      name={g.name}
                      sectionId={g.sectionId}
                      dashed={g.sectionId === null}
                      open={usageBoxes.isOpen(g.key)}
                      onToggle={() => usageBoxes.toggle(g.key)}
                      meta={
                        <>
                          {g.rows.length}{" "}
                          {g.rows.length === 1 ? "ingredient" : "ingredients"}
                          {" · "}
                          <span className="tnum font-semibold text-ink">
                            {money(g.rows.reduce((sum, r) => sum + r.value_paisa, 0))}
                          </span>
                        </>
                      }
                    >
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead className="bg-inset/60">
                            <tr>
                              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Qty used</th>
                              <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Value</th>
                            </tr>
                          </thead>
                          <tbody>{g.rows.map(usageRow)}</tbody>
                        </table>
                      </div>
                    </SectionBox>
                  ))}
                </div>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    {cogs.other_cogs_paisa !== 0 && (
                      <tbody>
                        <tr className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                          <td className="px-3.5 py-3 text-ink2">Other recipe items (non-stock)</td>
                          <td className="px-3.5 py-3 tnum text-muted">—</td>
                          <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(cogs.other_cogs_paisa)}</td>
                        </tr>
                      </tbody>
                    )}
                    <tfoot>
                      <tr className="border-t border-line bg-inset/60 font-semibold">
                        <td className="px-3.5 py-3 text-ink">
                          Total — {totals!.ingredientLines} ingredient{totals!.ingredientLines === 1 ? "" : "s"}
                        </td>
                        <td className="px-3.5 py-3 tnum text-muted">—</td>
                        <td className="px-3.5 py-3 text-right tnum text-ink">{money(totals!.totalValuePaisa)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-inset/60">
                    <tr>
                      <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                      <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Qty used</th>
                      <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(usageRow)}
                    {cogs.other_cogs_paisa !== 0 && (
                      <tr className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                        <td className="px-3.5 py-3 text-ink2">Other recipe items (non-stock)</td>
                        <td className="px-3.5 py-3 tnum text-muted">—</td>
                        <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(cogs.other_cogs_paisa)}</td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line bg-inset/60 font-semibold">
                      <td className="px-3.5 py-3 text-ink">
                        Total — {totals!.ingredientLines} ingredient{totals!.ingredientLines === 1 ? "" : "s"}
                      </td>
                      <td className="px-3.5 py-3 tnum text-muted">—</td>
                      <td className="px-3.5 py-3 text-right tnum text-ink">{money(totals!.totalValuePaisa)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          ) : (
            <p className="mt-3 text-sm text-muted">
              No ingredient usage in this period — usage is recorded when a
              paid sale consumes recipe ingredients.
            </p>
          )}
          {hasUnmapped && (
            <p className="mt-3 text-xs text-faint">
              Usage is calculated from recipes — items without a recipe do
              not deduct stock.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/* ---------------- Section profit & loss (selected period) ----------------
 * Per kitchen section: the sales its dishes earned, the food cost
 * they consumed, and the profit between them (lib/section-pl.ts has
 * the full definitions). Owner + accountant only — the tab that
 * mounts this card is rendered for the finance roles alone and the
 * API behind it refuses everyone else, so this component never has
 * to defend itself. Money is the established formatPaisa; the
 * percents arrive ready-computed (null renders as an em dash — a
 * section with no sales has no margin, never a fake 0%). */
function SectionPlCard({ report }: { report: SectionPlReport | null }) {
  const pct = (v: number | null) => (v == null ? "—" : `${v}%`);
  const profitCls = (v: number) => (v < 0 ? "text-red-400" : "text-emerald-400");
  const rowCells = (r: SectionPlReport["rows"][number], bold = false) => (
    <>
      <td className="px-3.5 py-3 font-medium text-ink">
        <span className="inline-flex items-center gap-2">
          <SectionDot section={{ id: r.section_id, name: r.name }} />
          {r.name}
        </span>
      </td>
      <td className={`px-3.5 py-3 text-right tnum ${bold ? "font-semibold text-ink" : "text-ink2"}`}>{money(r.sales_paisa)}</td>
      <td className={`px-3.5 py-3 text-right tnum ${bold ? "font-semibold text-ink" : "text-ink2"}`}>{money(r.spend_paisa)}</td>
      <td className={`px-3.5 py-3 text-right tnum ${bold ? "font-semibold" : "font-medium"} ${profitCls(r.profit_paisa)}`}>{money(r.profit_paisa)}</td>
      <td className={`px-3.5 py-3 text-right tnum ${bold ? "font-semibold text-ink" : "text-ink2"}`}>{pct(r.margin_percent)}</td>
      <td className={`px-3.5 py-3 text-right tnum ${bold ? "font-semibold text-ink" : "text-ink2"}`}>{pct(r.food_cost_percent)}</td>
    </>
  );
  return (
    <Card title="Section profit & loss">
      {!report ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-muted">
            Sales are what each section&apos;s dishes earned in the period
            selected above; spend is the cost of the ingredients those sales
            used, counted under each ingredient&apos;s own section.
          </p>
          <p className="mt-1 text-sm text-muted">
            Food cost only — rent, salaries and other expenses are not included.
          </p>
          {report.totals.sales_paisa > 0 && (
            <p className="mt-1 text-sm text-muted">
              {money(report.unattributed_sales_paisa)} of sales (
              {report.unattributed_percent}%) came from dishes with no recipe,
              so no section can be credited with them.
            </p>
          )}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Section</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Sales</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Spend (food cost)</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Profit</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Margin %</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Food-cost %</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr
                    key={r.section_id ?? "unattributed"}
                    className="border-t border-line transition-colors duration-150 hover:bg-raised/45"
                  >
                    {rowCells(r)}
                  </tr>
                ))}
                <tr className="border-t-2 border-line">
                  {rowCells(
                    {
                      section_id: null,
                      name: "Total",
                      sales_paisa: report.totals.sales_paisa,
                      spend_paisa: report.totals.spend_paisa,
                      profit_paisa: report.totals.profit_paisa,
                      margin_percent: report.totals.margin_percent,
                      food_cost_percent: report.totals.food_cost_percent,
                    },
                    true,
                  )}
                </tr>
              </tbody>
            </table>
          </div>
          {report.totals.sales_paisa === 0 && report.totals.spend_paisa === 0 && (
            <p className="mt-3 text-sm text-muted">
              No paid sales in this period yet — the sections appear here as
              sales are paid.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/* ---------------- Stock in & out (selected period) ----------------
 * The whole ledger for the period, folded per ingredient: what came
 * IN (purchases, returns, transfers in, production), what went OUT
 * (sales, wastage, transfers out, production use), and the net.
 * Sibling of the usage card — same From/To period, one level wider:
 * usage counts sale deductions only, this card counts every
 * movement kind (see lib/stock-in-out.ts for the kind mapping and
 * the tie-out invariants). */
function StockInOutCard({
  inOut,
  sections,
  sectionByIngredient,
}: {
  inOut: StockInOutReport | null;
  /** As on the usage card: empty → the flat table, unchanged. */
  sections: SectionLite[];
  sectionByIngredient: Map<string, string | null>;
}) {
  const rows = inOut?.rows ?? [];
  const breakdownLine = inOut ? formatBreakdownLine(inOut.breakdown, money) : "";
  /* Section-wise grouping, the usage card's sibling treatment:
   * rows fold under their home section's subheader, which carries
   * that section's In / Out / Net VALUE subtotals in their own
   * columns. Partition only — the totals row is the report's own
   * and ΣIn − ΣOut still equals Σ signed values to the paisa. */
  const groups =
    sections.length > 0
      ? groupRowsBySection(rows, sections, (r) => sectionByIngredient.get(r.ingredient_id) ?? null)
      : [];
  const grouped = groups.length > 0;
  /* The usage card's sibling collapse (same owner order, Oct 22,
   * 2026): the shared SectionBox accordion under its own view
   * key, remembered per device, open by default. The box header
   * carries the section's In / Out / Net totals — the same sums
   * the old static subheader row showed — so no figure changes. */
  const inOutBoxes = useCollapseSet("stock-in-out");
  const inOutRow = (r: (typeof rows)[number]) => (
    <tr key={r.ingredient_id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
      <td className="px-3.5 py-3 font-medium text-ink">{r.ingredient_name}</td>
      <td className="px-3.5 py-3 tnum text-ink2">
        {r.in_qty > 0 ? (
          <>
            {/* Audit v2 #6: quantities here are BASE units while
                r.unit is the display unit — formatUsageQty divided
                by the display factor and printed "540000 g".
                formatStockQtyText renders the human pair
                "540 kg (540,000 g)" like every other surface. */}
            {formatStockQtyText(r.in_qty, baseUnitOfEntry(r.unit))}
            <span className="block text-xs text-faint">{money(r.in_value_paisa)}</span>
          </>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td className="px-3.5 py-3 tnum text-ink2">
        {r.out_qty > 0 ? (
          <>
            {formatStockQtyText(r.out_qty, baseUnitOfEntry(r.unit))}
            <span className="block text-xs text-faint">{money(r.out_value_paisa)}</span>
          </>
        ) : (
          <span className="text-muted">—</span>
        )}
      </td>
      <td className="px-3.5 py-3 tnum text-ink2">
        {formatStockQtyText(r.net_qty, baseUnitOfEntry(r.unit))}
        <span className="block text-xs text-faint">{money(r.net_value_paisa)}</span>
      </td>
    </tr>
  );
  return (
    <Card title="Stock in & out">
      {!inOut ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <p className="text-sm text-muted">
            Everything that came in or went out in the period selected
            above, by ingredient.
          </p>
          {rows.length > 0 ? (
            <>
              {grouped ? (
                <>
                  {/* One collapsible box per section (the shared
                      SectionBox, as on the usage card above): the
                      header band carries the section's colour +
                      name + its In / Out / Net totals, and folds
                      the section's rows away. The grand total stays
                      ungrouped below, the report's own, unchanged. */}
                  <div className="mt-3 space-y-4">
                    <CollapseAllRow
                      onCollapseAll={() => inOutBoxes.setAll(groups.map((g) => g.key), false)}
                      onExpandAll={() => inOutBoxes.setAll(groups.map((g) => g.key), true)}
                    />
                    {groups.map((g) => (
                      <SectionBox
                        key={g.key}
                        name={g.name}
                        sectionId={g.sectionId}
                        dashed={g.sectionId === null}
                        open={inOutBoxes.isOpen(g.key)}
                        onToggle={() => inOutBoxes.toggle(g.key)}
                        meta={
                          <>
                            In{" "}
                            <span className="tnum font-semibold text-ink">
                              {money(g.rows.reduce((sum, r) => sum + r.in_value_paisa, 0))}
                            </span>
                            {" · "}Out{" "}
                            <span className="tnum font-semibold text-ink">
                              {money(g.rows.reduce((sum, r) => sum + r.out_value_paisa, 0))}
                            </span>
                            {" · "}Net{" "}
                            <span className="tnum font-semibold text-ink">
                              {money(g.rows.reduce((sum, r) => sum + r.net_value_paisa, 0))}
                            </span>
                          </>
                        }
                      >
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead className="bg-inset/60">
                              <tr>
                                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">In</th>
                                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Out</th>
                                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Net</th>
                              </tr>
                            </thead>
                            <tbody>{g.rows.map(inOutRow)}</tbody>
                          </table>
                        </div>
                      </SectionBox>
                    ))}
                  </div>
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-sm">
                      <tfoot>
                        <tr className="border-t border-line bg-inset/60 font-semibold">
                          <td className="px-3.5 py-3 text-ink">
                            Total — {inOut.totals.ingredient_lines} ingredient{inOut.totals.ingredient_lines === 1 ? "" : "s"}
                          </td>
                          <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.in_value_paisa)}</td>
                          <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.out_value_paisa)}</td>
                          <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.net_value_paisa)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-inset/60">
                      <tr>
                        <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                        <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">In</th>
                        <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Out</th>
                        <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Net</th>
                      </tr>
                    </thead>
                    <tbody>{rows.map(inOutRow)}</tbody>
                    <tfoot>
                      <tr className="border-t border-line bg-inset/60 font-semibold">
                        <td className="px-3.5 py-3 text-ink">
                          Total — {inOut.totals.ingredient_lines} ingredient{inOut.totals.ingredient_lines === 1 ? "" : "s"}
                        </td>
                        <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.in_value_paisa)}</td>
                        <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.out_value_paisa)}</td>
                        <td className="px-3.5 py-3 tnum text-ink">{money(inOut.totals.net_value_paisa)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              {breakdownLine && (
                <p className="mt-3 text-xs text-faint">{breakdownLine}</p>
              )}
            </>
          ) : (
            <p className="mt-3 text-sm text-muted">
              No stock movements in this period.
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/* ---------------- Quick reason chips (Train 40, G10) ---------------- */

/** One-tap reasons above a reason box. A tap fills the box with
 *  exactly that text (the movement then carries it as its note,
 *  identical to typing); the box stays fully editable for anything
 *  the list does not cover. The list itself is the tenant's own —
 *  Settings → Stock Reasons. */
function ReasonChips({
  reasons, value, onPick,
}: {
  reasons: string[];
  value: string;
  onPick: (reason: string) => void;
}) {
  return (
    <div className="basis-full">
      <div className="flex flex-wrap items-center gap-1.5">
        {reasons.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onPick(r)}
            className={`min-h-10 rounded-full border px-3 text-[13px] transition-colors max-[1100px]:min-h-11 ${
              value === r
                ? "border-emerald-400/50 bg-emerald-500/15 font-medium text-emerald-200"
                : "border-line bg-inset/60 text-ink2 hover:border-line2 hover:text-ink"
            }`}
          >
            {r}
          </button>
        ))}
        <Link href="/settings/stock-reasons" className="ml-1 text-xs text-muted underline">
          Manage reasons
        </Link>
      </div>
    </div>
  );
}

/* ---------------- Stock tab ---------------- */

function StockTab({
  stock, ingredients, sections, branchId, reasonChips, onGoIngredients, onDone, onError,
}: {
  stock: StockLevelRow[];
  ingredients: IngredientRow[];
  /** The tenant's kitchen sections; empty where the sections
   *  surface does not exist — the tab then renders the one flat
   *  table it has always rendered. */
  sections: SectionLite[];
  branchId: string;
  reasonChips: string[];
  onGoIngredients: () => void;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [ingredientId, setIngredientId] = useState("");
  const [qty, setQty] = useState("");
  /* The Stock-in quantity's toggle side (unit-choice rule): null
   * = not touched yet — the field then shows the selected
   * ingredient's default (the kg / L side of its family, whatever
   * unit the ingredient is stored in); picking another ingredient
   * resets to its default the same way. The Movements record form
   * works exactly like this. */
  const [qtyMode, setQtyMode] = useState<QtyMode | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // Adjust-stock state: one ingredient at a time, corrected through a
  // reasoned adjustment movement — the ledger is never rewritten.
  const [adjustId, setAdjustId] = useState<string | null>(null);
  const [adjQty, setAdjQty] = useState("");
  const [adjMode, setAdjMode] = useState<QtyMode>("entry");
  const [adjReason, setAdjReason] = useState("");
  const [adjError, setAdjError] = useState("");
  const [adjBusy, setAdjBusy] = useState(false);

  const selected = ingredients.find((i) => i.id === ingredientId);
  /* The Stock-in form's switcher view of the picked ingredient —
   * the family view (kg / L side offered whatever the stored
   * unit is), the same seam the Adjust dialog below speaks in. */
  const stockInSw = selected ? switcherIngredient(selected) : null;
  const stockInMode: QtyMode = qtyMode ?? (stockInSw ? defaultQtyMode(stockInSw) : "base");
  const stockInQtyBase =
    stockInSw && qty.trim() !== "" && Number.isFinite(Number(qty)) && Number(qty) > 0
      ? enteredQtyToBase(Number(qty), stockInMode, stockInSw)
      : null;
  const adjustTarget = stock.find((s) => s.ingredient_id === adjustId) ?? null;

  /** The unit family the Adjust dialog speaks in: the spoken unit
   *  first (kg / L) whatever the ingredient's own display unit is,
   *  so the toggle is always [g | kg] / [ml | L] with kg (resp. L)
   *  as the default — the owner's rule (Oct 22, 2026: "zyada to kg
   *  m add hota h stock"). pcs ingredients get no toggle. The
   *  conversion itself is the shared lib/unit-entry seam — no
   *  forked math lives here. */
  function adjustUnitIngredient(unit: string): UnitEntryIngredient {
    const base = baseUnitOfEntry(unit);
    if (base === "g") return { unit: "kg" };
    if (base === "ml") return { unit: "l" };
    return { unit: "pcs" };
  }

  /* The typed correction in BASE units, for the dialog's live line
   *  ("= +800 g · new stock will be …") — the typist never does the
   *  conversion in his head (staff-facing simplicity rule). */
  const adjQtyNum = Number(adjQty);
  const adjQtyBase =
    adjustTarget && adjQty.trim() !== "" && Number.isFinite(adjQtyNum) && adjQtyNum !== 0
      ? enteredQtyToBase(adjQtyNum, adjMode, adjustUnitIngredient(adjustTarget.unit))
      : null;

  const counts = useMemo(() => {
    let low = 0;
    let out = 0;
    let value = 0;
    for (const s of stock) {
      const st = stockStatusOf(s.stock_qty, s.reorder_level);
      if (st === "low") low++;
      else if (st === "out") out++;
      value += s.stock_value_paisa;
    }
    return { low, out, value };
  }, [stock]);

  /* Section boxes (owner order, Oct 21, 2026 — "hr chez unki
   * sections k hisb sy show hon"): the current-stock table folds
   * into one box per section, the Train 34 pattern — every section
   * keeps its box even when nothing in it is stocked yet, the
   * unassigned in a dashed box last, and each box header carries
   * its section's ingredient count and total stock value (so the
   * boxes' values sum to the summary strip's Total stock value).
   * A level's section is its ingredient's own tag, joined here. */
  const stockGroups = useMemo(() => {
    if (sections.length === 0) return [];
    const sectionOf = new Map(ingredients.map((i) => [i.id, i.section_id]));
    return groupRowsBySection(
      stock,
      sections,
      (s) => sectionOf.get(s.ingredient_id) ?? null,
      { includeEmptySections: true },
    );
  }, [stock, ingredients, sections]);
  const stockBoxes = useCollapseSet("stock");

  /* Board search (owner order, Oct 22, 2026 — "stock search krny
   * ka b option add kro"): filters the rows the board already
   * holds (lib/stock-search) — nothing is fetched per keystroke.
   * While a query runs, matching boxes render OPEN whatever the
   * saved collapse state says, and the saved state is never
   * written to, so clearing the query restores the board exactly
   * as it was. The summary strip below always speaks for the FULL
   * stock; the search only adds its "N matching" note to it. */
  const [search, setSearch] = useState("");
  const stockSearch = useMemo(
    () => filterStockGroups(stockGroups, search),
    [stockGroups, search],
  );
  const visibleStock = useMemo(
    () => filterStockRows(stock, search),
    [stock, search],
  );
  const searching = stockSearch.searching;
  const matchCount =
    sections.length === 0 ? visibleStock.length : stockSearch.totalMatches;
  const groupsToRender = searching ? stockSearch.groups : stockGroups;
  const noStockMatch = (
    <p className="py-4 text-sm text-muted">
      No ingredient matches &apos;{search.trim()}&apos;.
    </p>
  );

  /** One stock level row — the presentation the flat table has
   *  always used; the section boxes render through the same path. */
  function stockRow(s: StockLevelRow) {
    return (
      <tr key={s.ingredient_id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
        <td className="px-3.5 py-3 font-medium text-ink">{s.name}</td>
        <td className="px-3.5 py-3 tnum text-ink2"><StockQty qty={s.stock_qty} baseUnit={s.base_unit} /></td>
        <td className="px-3.5 py-3 tnum text-muted"><StockQty qty={s.reorder_level} baseUnit={s.base_unit} /></td>
        <td className="px-3.5 py-3 text-ink2">{statusChip(s)}</td>
        <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(s.stock_value_paisa)}</td>
        <td className="px-3.5 py-3 text-right">
          <button type="button" className={`${TOUCH} text-emerald-300 underline`} onClick={() => startAdjust(s)}>
            Adjust
          </button>
        </td>
      </tr>
    );
  }

  /** The stock table chrome, shared by the flat list and every
   *  section box so they can never drift apart. */
  function stockTable(rows: StockLevelRow[]) {
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-inset/60">
            <tr>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Stock</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Reorder level</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Status</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Value</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint" />
            </tr>
          </thead>
          <tbody>{rows.map(stockRow)}</tbody>
        </table>
      </div>
    );
  }

  function startAdjust(s: StockLevelRow) {
    setAdjustId(s.ingredient_id);
    setAdjQty("");
    setAdjMode(defaultQtyMode(adjustUnitIngredient(s.unit)));
    setAdjReason("");
    setAdjError("");
  }

  async function adjust(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;
    const q = Number(adjQty);
    if (!Number.isFinite(q) || q === 0) {
      return setAdjError("Enter the correction quantity — plus adds stock, minus removes it (it cannot be 0)");
    }
    if (!adjReason.trim()) {
      return setAdjError("A reason is required for an adjustment — it stays in the movement history");
    }
    const qtyBase = enteredQtyToBase(q, adjMode, adjustUnitIngredient(adjustTarget.unit));
    setAdjBusy(true);
    setAdjError("");
    try {
      await apiPost("/api/inventory/movements", {
        branchId,
        ingredientId: adjustTarget.ingredient_id,
        kind: "adjustment",
        qtyDelta: qtyBase,
        note: adjReason.trim(),
      });
      const name = adjustTarget.name;
      const msg = `Stock adjusted: ${name} ${qtyBase > 0 ? "+" : ""}${fmtQty(qtyBase, adjustTarget.unit)} — ${adjReason.trim()}`;
      setAdjustId(null);
      await onDone(msg);
    } catch (err) {
      setAdjError(err instanceof Error ? err.message : "Adjustment failed");
    } finally {
      setAdjBusy(false);
    }
  }
  useEffect(() => {
    if (!ingredientId && ingredients[0]) setIngredientId(ingredients[0].id);
  }, [ingredients, ingredientId]);

  async function purchase(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const q = Number(qty);
    if (!Number.isFinite(q) || q <= 0) return onError("Enter a positive quantity");
    const qtyBase = enteredQtyToBase(q, stockInMode, switcherIngredient(selected));
    setBusy(true);
    try {
      await apiPost("/api/inventory/movements", {
        branchId,
        ingredientId: selected.id,
        kind: "purchase",
        qtyDelta: qtyBase,
        note: note || undefined,
      });
      setQty("");
      setNote("");
      await onDone(`Purchase recorded: ${selected.name} +${fmtQty(qtyBase, selected.unit)}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Purchase failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Current stock — always up to date">
        {stock.length === 0 ? (
          <EmptyState
            icon="🧺"
            title="No ingredients yet"
            action={
              <button type="button" className={btnCls} onClick={onGoIngredients}>
                Add your first ingredient →
              </button>
            }
          >
            This is where you see how much of everything your kitchen has.
            Add what your kitchen uses — chicken, buns, oil — then record a
            purchase below and watch the stock appear here.
          </EmptyState>
        ) : (
          <>
            {/* Board search: filters the rows already on screen —
                a section's name in the query shows that section. */}
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input
                type="search"
                className={`${inputCls} min-h-11 w-full shrink-0 sm:w-72`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search stock — e.g. chicken"
                aria-label="Search current stock by ingredient or section name"
              />
              {searching && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className={`${btnGhostCls} min-h-11`}
                >
                  ✕ Clear
                </button>
              )}
            </div>
            {/* At-a-glance strip: how much is tracked, what is running
                out, what has finished, and what it is all worth. The
                figures always cover the FULL stock, search or not;
                the search adds only its matching-count note. */}
            <div className="mb-3 flex flex-wrap gap-2 text-sm" data-testid="stock-summary-strip">
              <span className="rounded-xl border border-line bg-inset/50 px-3 py-1.5 text-ink2">
                Ingredients: <b className="tnum text-ink">{stock.length}</b>
              </span>
              <span className={`rounded-xl border px-3 py-1.5 ${counts.low ? "border-red-500/30 bg-red-500/10 text-red-200" : "border-line bg-inset/50 text-ink2"}`}>
                Low: <b className="tnum">{counts.low}</b>
              </span>
              <span className={`rounded-xl border px-3 py-1.5 ${counts.out ? "border-red-500/40 bg-red-500/15 font-semibold text-red-100" : "border-line bg-inset/50 text-ink2"}`}>
                Out of stock: <b className="tnum">{counts.out}</b>
              </span>
              <span className="rounded-xl border border-line bg-inset/50 px-3 py-1.5 text-ink2">
                Total stock value: <b className="tnum text-ink">{money(counts.value)}</b>
              </span>
              {searching && (
                <span className="rounded-xl border border-line bg-inset/50 px-3 py-1.5 text-ink2" role="status">
                  <b className="tnum text-ink">{matchCount}</b> matching &apos;{search.trim()}&apos;
                </span>
              )}
            </div>
            {sections.length === 0 ? (
              /* No sections surface for this tenant — the one flat
                 table, exactly as it has always been (the search
                 narrows its rows the same way). */
              searching && visibleStock.length === 0 ? (
                noStockMatch
              ) : (
                stockTable(visibleStock)
              )
            ) : searching && groupsToRender.length === 0 ? (
              noStockMatch
            ) : (
              /* One box per section (the summary strip above keeps
                 the tab's totals; the boxes' values sum to it).
                 While searching: only matching boxes, all of them
                 open, headers counting their matches — and the
                 collapse controls step aside so the saved collapse
                 state survives the search untouched. */
              <div className="space-y-4">
                {!searching && (
                  <CollapseAllRow
                    onCollapseAll={() => stockBoxes.setAll(stockGroups.map((g) => g.key), false)}
                    onExpandAll={() => stockBoxes.setAll(stockGroups.map((g) => g.key), true)}
                  />
                )}
                {groupsToRender.map((g) => (
                  <SectionBox
                    key={g.key}
                    name={g.name}
                    sectionId={g.sectionId}
                    dashed={g.sectionId === null}
                    open={searching ? true : stockBoxes.isOpen(g.key)}
                    onToggle={searching ? () => undefined : () => stockBoxes.toggle(g.key)}
                    meta={
                      searching ? (
                        <>
                          {g.rows.length} matching
                          {" · "}Stock value{" "}
                          <span className="tnum font-semibold text-ink">
                            {money(g.rows.reduce((sum, s) => sum + s.stock_value_paisa, 0))}
                          </span>
                        </>
                      ) : (
                        <>
                          {g.rows.length} {g.rows.length === 1 ? "ingredient" : "ingredients"}
                          {" · "}Stock value{" "}
                          <span className="tnum font-semibold text-ink">
                            {money(g.rows.reduce((sum, s) => sum + s.stock_value_paisa, 0))}
                          </span>
                        </>
                      )
                    }
                  >
                    {g.rows.length > 0 ? (
                      stockTable(g.rows)
                    ) : (
                      <p className="px-4 py-3 text-sm text-faint">
                        No ingredients in this section yet.
                      </p>
                    )}
                  </SectionBox>
                ))}
              </div>
            )}
          </>
        )}
      </Card>

      {/* Adjust opens as a DIALOG (portal Modal), never as a card
          appended after the whole stock board: the board is
          thousands of px tall, so the old inline card mounted far
          below the fold and the click looked dead (owner-reported
          Oct 22, 2026 — the click worked, the form was invisible). */}
      {adjustTarget && (
        <Modal>
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
            <div
              className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6"
              role="dialog"
              aria-modal="true"
              aria-label={`Adjust stock — ${adjustTarget.name}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold tracking-tight text-ink">
                    Adjust stock — {adjustTarget.name}
                  </h3>
                  <p className="mt-0.5 text-sm text-muted">
                    Current stock: <b className="text-ink">{formatStockQtyText(adjustTarget.stock_qty, adjustTarget.base_unit)}</b>.
                    The correction is written into the movement history with your
                    reason — past records are never erased or rewritten.
                  </p>
                </div>
                <DialogCloseButton onClose={() => setAdjustId(null)} />
              </div>
              <form onSubmit={adjust} className="mt-4 space-y-3">
                <Field label="Correction — plus adds stock, minus removes it">
                  <QtyUnitInput
                    ingredient={adjustUnitIngredient(adjustTarget.unit)}
                    value={adjQty}
                    mode={adjMode}
                    onChange={(v, m) => { setAdjQty(v); setAdjMode(m); }}
                    placeholder={adjMode === "entry" ? "e.g. -0.05 or 0.8" : "e.g. -50 or 200"}
                    required
                  />
                </Field>
                {adjQtyBase !== null && (
                  <p className="text-sm text-muted" data-testid="adjust-preview">
                    = <b className="text-ink">{adjQtyBase > 0 ? "+" : ""}{fmtQty(adjQtyBase, adjustTarget.unit)}</b>
                    {" "}· new stock will be{" "}
                    <b className="text-ink">{fmtQty(adjustTarget.stock_qty + adjQtyBase, adjustTarget.unit)}</b>
                  </p>
                )}
                <Field label="Reason (required)">
                  <input
                    className={inputCls}
                    value={adjReason}
                    onChange={(e) => setAdjReason(e.target.value)}
                    placeholder="e.g. physical count — shelf had less"
                    required
                  />
                </Field>
                <ReasonChips reasons={reasonChips} value={adjReason} onPick={setAdjReason} />
                {adjError && (
                  <p className="text-sm text-red-300" role="alert">{adjError}</p>
                )}
                <div className="flex gap-2 pt-1">
                  <button type="submit" disabled={adjBusy} className={btnCls}>
                    {adjBusy ? "Saving…" : "Save adjustment"}
                  </button>
                  <button type="button" onClick={() => setAdjustId(null)} className={btnGhostCls}>Cancel</button>
                </div>
              </form>
            </div>
          </div>
        </Modal>
      )}

      <Card title="Stock in — record a purchase">
        <form onSubmit={purchase} className="flex flex-wrap items-end gap-3">
          <Field label="Ingredient">
            <select className={inputCls} value={ingredientId} onChange={(e) => { setIngredientId(e.target.value); setQtyMode(null); }}>
              {ingredients.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Quantity">
            {stockInSw ? (
              <QtyUnitInput
                ingredient={stockInSw}
                value={qty}
                mode={stockInMode}
                onChange={(v, m) => { setQty(v); setQtyMode(m); }}
                placeholder="e.g. 5"
                hideLiveLine
                required
              />
            ) : (
              <input className={inputCls} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 5" required />
            )}
          </Field>
          <Field label="Note (supplier etc., optional)">
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Metro cash & carry" />
          </Field>
          <button type="submit" disabled={busy} className={btnCls}>
            {busy ? "Saving…" : "Add purchase"}
          </button>
          {selected && stockInQtyBase !== null && (
            <p className="basis-full text-xs text-faint">
              = {fmtQty(stockInQtyBase, selected.unit)} will be added to stock
            </p>
          )}
        </form>
        <p className="mt-2 text-xs text-faint">
          Stock value uses the ingredient&apos;s saved cost — you can update it
          any time in the Ingredients tab.
        </p>
      </Card>
    </div>
  );
}

/* ---------------- Ingredient edit dialog ---------------- */

/** Edit ingredient — the row's Edit action as a POPUP (owner order,
 *  Oct 22, 2026, from his live Ingredients screenshot: "jb edit pr
 *  click kru to popup ay iska b, waha sy update kr skyn jasy
 *  purchase ka apny popup bnaya"). Until this dialog, Edit filled
 *  the Add/Edit panel pinned at the TOP of the Ingredients tab:
 *  the click landed, but the form sat a screenful above the row he
 *  was looking at, so the update never read as belonging to that
 *  row. The popup carries exactly the fields that panel offered
 *  (name, rate, section, usual supplier, reorder level, category,
 *  buys-in pack, custom details) and the save is the SAME partial
 *  update through PUT /api/inventory/ingredients/[id] the panel,
 *  the inline ✎ rate editor and Update-rates mode all share —
 *  one save path, never a fork.
 *
 *  The rate goes through the shared RateUnitInput and is written
 *  via enteredRateToMilliPaisa — the exact milli-paisa path the ✎
 *  editor uses — prefilled on the human side (Rs 640 per kg shows
 *  "640" per kg, never 0.64 per g). The reorder level goes through
 *  QtyUnitInput and is stored in base units via enteredQtyToBase.
 *  The unit itself is READ-ONLY: stock history is kept in the base
 *  unit, so the unit an ingredient was created with is the unit
 *  it keeps — the panel's unit picker no longer applies to edits. */
function IngredientEditDialog({
  ingredient, sections, vendors, categories, onVendorAdded, onClose, onSaved,
}: {
  ingredient: IngredientRow;
  sections: SectionLite[];
  vendors: SupplierRow[];
  categories: string[];
  /** A supplier created from this dialog's own "+ New supplier…"
   *  joins the tab's shared vendor list (the parent owns it), so
   *  every surface here sees it — the same list the Add form's
   *  shortcut appends to. */
  onVendorAdded: (s: SupplierRow) => void;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  /* The switcher view of THIS ingredient (family human unit — kg
   * for anything weighed, L for anything measured) both unit
   * inputs convert against. Built once from the stored row: the
   * pack it carries is the pack the reorder figure on screen is
   * measured against, even if the pack fields below are edited in
   * the same save. */
  const switcher = useMemo(() => switcherIngredient(ingredient), [ingredient]);
  const [name, setName] = useState(ingredient.name);
  /* Optional Urdu name (079, gap G13) — shown to staff under the
   * English name on their surfaces; blank clears it. */
  const [nameUr, setNameUr] = useState(ingredient.name_ur ?? "");
  const [rateStr, setRateStr] = useState(() =>
    trimQty(milliPaisaToEnteredRate(ingredient.cost_rate_milli_paisa, "perEntry", switcher)),
  );
  const [rateMode, setRateMode] = useState<RateMode>("perEntry");
  const [reorderStr, setReorderStr] = useState(() =>
    ingredient.reorder_level > 0
      ? trimQty(baseQtyToEntered(ingredient.reorder_level, prefillQtyMode(ingredient.reorder_level, switcher), switcher))
      : "",
  );
  const [reorderMode, setReorderMode] = useState<QtyMode>(() =>
    ingredient.reorder_level > 0
      ? prefillQtyMode(ingredient.reorder_level, switcher)
      : defaultQtyMode(switcher),
  );
  const [sectionId, setSectionId] = useState(ingredient.section_id ?? "");
  const [supplierId, setSupplierId] = useState(ingredient.supplier_id ?? "");
  /* Inline supplier create in the Usual supplier dropdown — the
   * same "+ New supplier…" the Add form and the purchase forms
   * carry, through the same shared NewSupplierPanel (owner order,
   * Oct 23, 2026). The Edit popup predates that train's branch
   * point, so the treatment was applied here at promotion: same
   * panel, same endpoint, created supplier auto-selected, and
   * nothing else in the dialog is touched by it. */
  const [newSupOpen, setNewSupOpen] = useState(false);

  function handleDialogSupplierCreated(s: SupplierRow) {
    onVendorAdded(s);
    setSupplierId(s.id);
    setNewSupOpen(false);
  }
  const [category, setCategory] = useState(ingredient.category ?? "");
  const [purchaseLabel, setPurchaseLabel] = useState(ingredient.purchase_unit_label ?? "");
  const [purchaseQty, setPurchaseQty] = useState(
    ingredient.purchase_unit_qty === null ? "" : String(ingredient.purchase_unit_qty),
  );
  const [details, setDetails] = useState<CustomDetail[]>(ingredient.custom_details ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /* The rate on screen as milli-paisa, when it parses — the live
   * "= Rs X per g" line under the field, the same readback the
   * inline ✎ editor shows while typing. */
  const typedRate = Number(rateStr);
  const typedMilli =
    rateStr.trim() !== "" && Number.isFinite(typedRate) && typedRate >= 0
      ? enteredRateToMilliPaisa(typedRate, rateMode, switcher)
      : null;

  /* A saved section/supplier id can outlive the lists this dialog
   * was handed (e.g. the vendor was renamed off-list): keep the
   * current value selectable so opening the popup never silently
   * clears it. */
  const sectionMissing = sectionId !== "" && !sections.some((s) => s.id === sectionId);
  const supplierMissing = supplierId !== "" && !vendors.some((v) => v.id === supplierId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Name is required — give the ingredient a name.");
    if (typedMilli === null) return setError("Enter a valid rate — a number, 0 or more.");
    let reorderLevel = 0;
    if (reorderStr.trim() !== "") {
      const q = Number(reorderStr);
      if (!Number.isFinite(q) || q < 0) {
        return setError("Reorder level must be a number, 0 or more.");
      }
      reorderLevel = enteredQtyToBase(q, reorderMode, switcher);
    }
    // Buys-in pack (054): label + factor together, or neither —
    // the same rule (and words) the Add form has always enforced.
    const label = purchaseLabel.trim();
    let purchaseUnitLabel: string | null = null;
    let purchaseUnitQty: number | null = null;
    if (label) {
      const pq = Number(purchaseQty);
      if (purchaseQty.trim() === "" || !Number.isFinite(pq) || pq <= 0) {
        return setError(
          `How many ${ingredient.base_unit} in one ${label}? Enter that number next to the purchase unit.`,
        );
      }
      purchaseUnitLabel = label;
      purchaseUnitQty = pq;
    } else if (purchaseQty.trim() !== "") {
      return setError("Pick or type the purchase unit name first, or clear its quantity.");
    }
    if (details.some((d) => !d.label.trim())) {
      return setError("Every custom detail needs a name — or remove that row.");
    }
    setBusy(true);
    setError("");
    try {
      await apiPut(`/api/inventory/ingredients/${ingredient.id}`, {
        name: name.trim(),
        nameUr: nameUr.trim() === "" ? null : nameUr.trim(),
        costRateMilliPaisa: typedMilli,
        reorderLevel,
        category: category.trim() === "" ? null : category.trim(),
        purchaseUnitLabel,
        purchaseUnitQty,
        customDetails: details
          .filter((d) => d.label.trim())
          .map((d) => ({ label: d.label.trim(), value: d.value.trim() })),
        sectionId: sectionId === "" ? null : sectionId,
        supplierId: supplierId === "" ? null : supplierId,
      });
      /* A changed rate earns the established confirmation — the
       * one that says the recipes now use it; anything else the
       * plain updated line. */
      onSaved(
        typedMilli !== ingredient.cost_rate_milli_paisa
          ? rateUpdatedMessage(typedMilli, ingredient.base_unit)
          : `Ingredient updated: ${name.trim()}.`,
      );
    } catch (err) {
      // The dialog STAYS OPEN with the error inside it — the typed
      // work is never lost to a toast behind the modal.
      setError(err instanceof Error ? err.message : "Save failed — try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
        <div
          className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit ingredient — ${ingredient.name}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold tracking-tight text-ink">
                Edit — {ingredient.name}
              </h3>
              <p className="mt-0.5 text-sm text-muted">
                Update this ingredient here — recipes and stock value follow
                the rate automatically.
              </p>
            </div>
            <DialogCloseButton onClose={onClose} label="Close edit" />
          </div>

          <form onSubmit={save} className="mt-4 space-y-3">
            <Field label="Name">
              <input
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Chicken"
                autoFocus
              />
            </Field>

            <Field label="Urdu name (optional)">
              <input
                className={inputCls}
                value={nameUr}
                onChange={(e) => setNameUr(e.target.value)}
                placeholder="e.g. چکن"
              />
            </Field>

            <Field label="Rate — what you pay">
              <RateUnitInput
                ingredient={switcher}
                value={rateStr}
                mode={rateMode}
                onChange={(v, m) => { setRateStr(v); setRateMode(m); }}
                placeholder="e.g. 640"
                required
              />
            </Field>
            {typedMilli !== null && (
              <p className="-mt-1 text-xs text-faint">
                = {baseMilliRateLabel(typedMilli)} per {ingredient.base_unit}
              </p>
            )}

            {sections.length > 0 && (
              <Field label="Section — where this is used most">
                <select className={inputCls} value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                  <option value="">No section</option>
                  {sectionMissing && <option value={sectionId}>Current section</option>}
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
            )}

            <Field label="Usual supplier">
              <select
                className={inputCls}
                value={supplierId}
                onChange={(e) => {
                  if (e.target.value === "__new_supplier") {
                    setNewSupOpen(true);
                    return;
                  }
                  setSupplierId(e.target.value);
                }}
              >
                <option value="">None</option>
                {supplierMissing && <option value={supplierId}>Current usual supplier</option>}
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
                <option value="__new_supplier">+ New supplier…</option>
              </select>
            </Field>
            {newSupOpen && (
              <NewSupplierPanel
                layout="stacked"
                className="w-full"
                onCreated={handleDialogSupplierCreated}
                onCancel={() => setNewSupOpen(false)}
              />
            )}

            <Field label="Reorder level — low-stock alert below this">
              <QtyUnitInput
                ingredient={switcher}
                value={reorderStr}
                mode={reorderMode}
                onChange={(v, m) => { setReorderStr(v); setReorderMode(m); }}
                placeholder="0 = no alert"
              />
            </Field>

            <Field label="Unit">
              <p className="mt-1 text-sm text-ink2">
                {UNIT_LABELS[ingredient.unit] ?? ingredient.unit}
                <span className="text-muted"> — stock is counted in {ingredient.base_unit}</span>
              </p>
            </Field>
            <p className="-mt-1 text-xs text-faint">
              Unit can&apos;t be changed — stock is kept in this unit.
            </p>

            <Field label="Category">
              <OtherSelect
                value={category}
                onChange={setCategory}
                options={categories}
                otherPlaceholder="Type a new category"
              />
            </Field>

            <Field label="You buy it in (optional)">
              <OtherSelect
                value={purchaseLabel}
                onChange={setPurchaseLabel}
                options={CUSTOM_UNIT_PRESETS}
                otherPlaceholder="Type your own unit"
              />
            </Field>
            {purchaseLabel.trim() !== "" && (
              <Field label={`How many ${ingredient.base_unit} in one ${purchaseLabel.trim()}?`}>
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={purchaseQty}
                  onChange={(e) => setPurchaseQty(e.target.value)}
                  placeholder={ingredient.base_unit === "g" ? "e.g. 1000" : "e.g. 12"}
                />
              </Field>
            )}

            <div className="border-t border-line pt-3">
              <CustomDetailsEditor details={details} onChange={setDetails} />
            </div>

            {error && (
              <p className="text-sm text-red-300" role="alert">{error}</p>
            )}

            <div className="flex gap-2 pt-1">
              <button type="submit" disabled={busy} className={`${btnCls} min-h-11 flex-1`}>
                {busy ? "Saving…" : "Save changes"}
              </button>
              <button type="button" onClick={onClose} className={`${btnGhostCls} min-h-11`}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- Ingredients tab ---------------- */

function IngredientsTab({
  ingredients, stock, branchId, myRole, onDone, onError, isOwner,
}: {
  ingredients: IngredientRow[];
  /** The selected branch's stock levels, already loaded by the page —
   *  the section boxes total their stock value from these rows. */
  stock: StockLevelRow[];
  /** The page's selected branch — quick purchases land here, the
   *  same branch the stock figures on this screen describe. */
  branchId: string;
  /** The caller's own role (from /api/me — display only, the merge
   *  API is owner-gated server-side): Merge is an owner-only action
   *  (Train 42, gap G9), so its button renders for owners alone. */
  myRole: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  /** Owner-only extras (display only — the APIs gate themselves):
   *  the CSV import lives behind the owner's PIN in Settings. */
  isOwner: boolean;
}) {
  const [name, setName] = useState("");
  /* Optional Urdu name (079, gap G13) — maintained here and in the
   * Edit popup; staff-facing surfaces read it. */
  const [nameUr, setNameUr] = useState("");
  const [unit, setUnit] = useState<string>("pcs");
  /* Rate + reorder go through the SAME unit switchers the Edit
   * popup uses (the owner's unit-choice rule): the rate is typed
   * per kg / per L / per piece — or per g / ml on the toggle —
   * never forced into the unit the ingredient happens to be
   * created in (a grams ingredient's rate is NOT typed as
   * Rs-per-gram), and the reorder level is typed in kg or g by
   * choice, never as a raw base-unit number. The switcher view
   * follows the unit picked in the form — its family's human
   * unit — exactly the view the popup builds from a saved row. */
  const [rateStr, setRateStr] = useState("");
  const [rateMode, setRateMode] = useState<RateMode>("perEntry");
  const [reorderStr, setReorderStr] = useState("");
  const [reorderMode, setReorderMode] = useState<QtyMode>(() =>
    defaultQtyMode(switcherIngredient({ unit: "pcs" })),
  );
  const addSw = useMemo(() => switcherIngredient({ unit }), [unit]);
  /* The typed rate as milli-paisa when it parses — the live
   * "= Rs X per g" readback under the field, the same line the
   * Edit popup shows while typing. */
  const addRateNum = Number(rateStr);
  const addRateMilli =
    rateStr.trim() !== "" && Number.isFinite(addRateNum) && addRateNum >= 0
      ? enteredRateToMilliPaisa(addRateNum, rateMode, addSw)
      : null;
  // Customizable fields (054).
  const [category, setCategory] = useState("");
  const [purchaseLabel, setPurchaseLabel] = useState("");
  const [purchaseQty, setPurchaseQty] = useState("");
  const [details, setDetails] = useState<CustomDetail[]>([]);
  // Section + usual vendor (069, desi pack). The sections endpoint
  // only exists for desi tenants — elsewhere it 403s and the two
  // dropdowns simply never render.
  const [sectionId, setSectionId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [sections, setSections] = useState<SectionLite[]>([]);
  const [vendors, setVendors] = useState<SupplierRow[]>([]);
  /* vendorsKnown tracks that the suppliers list actually LOADED
   * (as opposed to "loaded, and it is empty"): the Usual vendor
   * field renders on it, so a tenant with zero suppliers still
   * gets the field — and its "+ New supplier…" shortcut — instead
   * of no way to tag a vendor without leaving for the Suppliers
   * tab. Where the read is refused, the field stays hidden,
   * exactly as before. */
  const [vendorsKnown, setVendorsKnown] = useState(false);
  /* Inline supplier create in the Usual vendor dropdown (owner
   * order, Oct 23, 2026 — the same "+ New supplier…" the purchase
   * forms carry, shared NewSupplierPanel). */
  const [newSupOpen, setNewSupOpen] = useState(false);
  useEffect(() => {
    apiGet<{ sections: SectionLite[] }>("/api/inventory/sections")
      .then((d) => setSections(d.sections))
      .catch(() => setSections([]));
    apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers")
      .then((d) => {
        setVendors(d.suppliers);
        setVendorsKnown(true);
      })
      .catch(() => setVendors([]));
  }, []);

  /** A supplier created from any of this tab's surfaces joins the
   *  ONE vendor list every surface here reads (the Add form, the
   *  Edit popup, Quick Purchase) — never a per-surface copy. */
  function addVendor(s: SupplierRow) {
    setVendors((prev) =>
      [...prev, s].sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  /** A supplier created from the Usual vendor dropdown joins the
   *  vendor list and becomes this ingredient's usual vendor.
   *  Everything already typed in the form stays typed, and the
   *  ingredient itself is only saved by the form's own Save. */
  function handleSupplierCreated(s: SupplierRow) {
    addVendor(s);
    setSupplierId(s.id);
    setNewSupOpen(false);
  }
  const [busy, setBusy] = useState(false);
  // The tenant's own categories, gathered from their ingredients —
  // a category typed once under "Other…" appears here from then on.
  const categories = useMemo(
    () =>
      Array.from(
        new Set(ingredients.map((i) => i.category).filter((c): c is string => !!c)),
      ).sort(),
    [ingredients],
  );
  // Inactive ingredients are hidden by default — they are out of every
  // picker already; this toggle is how you find one to reactivate it.
  const [showInactive, setShowInactive] = useState(false);
  const inactiveCount = ingredients.filter((i) => !i.is_active).length;
  const visibleIngredients = showInactive
    ? ingredients
    : ingredients.filter((i) => i.is_active);

  /* Search (Ease Pack — the owner, hunting one chicken among 111
   * ingredients: "mjy to mil e ni raha ingredients m chicken kaha
   * h"). A live name filter over the visible rows; both list views
   * render from searchedIngredients, so a search can never show a
   * different list in one view than the other. */
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const searchedIngredients = query
    ? visibleIngredients.filter((i) => i.name.toLowerCase().includes(query))
    : visibleIngredients;

  /* Bulk edit (Train 41, G7): tick rows, then apply ONE change to
   * all of them — set section / set category / set usual vendor /
   * deactivate — through the bulk endpoint, which re-validates
   * everything server-side and writes an audit row per ingredient.
   * The per-row Edit stays the fine tool; this is the tagging broom
   * (52 ingredients to tag "Pakistani" is one sweep, not 52 forms). */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [bulkSection, setBulkSection] = useState(""); // "" keep · "__none__" clear · id
  const [bulkCategory, setBulkCategory] = useState(""); // "" keep · text = set
  const [bulkClearCategory, setBulkClearCategory] = useState(false);
  const [bulkSupplier, setBulkSupplier] = useState(""); // "" keep · "__none__" clear · id
  const [bulkNewSupOpen, setBulkNewSupOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkArmDeactivate, setBulkArmDeactivate] = useState(false);
  // A selection never points at rows that are gone (a reload after
  // an apply in another tab, or a row deactivated per-row here).
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(ingredients.map((i) => i.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [ingredients]);
  function toggleSelected(id: string, on: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    setBulkArmDeactivate(false);
  }
  function toggleSelectRows(rows: IngredientRow[], on: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const r of rows) {
        if (on) next.add(r.id);
        else next.delete(r.id);
      }
      return next;
    });
    setBulkArmDeactivate(false);
  }
  function resetBulk() {
    setSelectedIds(new Set());
    setBulkSection("");
    setBulkCategory("");
    setBulkClearCategory(false);
    setBulkSupplier("");
    setBulkNewSupOpen(false);
    setBulkArmDeactivate(false);
  }
  const bulkChangeParts: string[] = [];
  if (bulkSection) {
    bulkChangeParts.push(
      `section → ${bulkSection === "__none__" ? "No section" : sections.find((s) => s.id === bulkSection)?.name ?? "…"}`,
    );
  }
  if (bulkClearCategory) bulkChangeParts.push("category → cleared");
  else if (bulkCategory) bulkChangeParts.push(`category → ${bulkCategory}`);
  if (bulkSupplier) {
    bulkChangeParts.push(
      `usual vendor → ${bulkSupplier === "__none__" ? "No usual vendor" : vendors.find((v) => v.id === bulkSupplier)?.name ?? "…"}`,
    );
  }
  const bulkSummary =
    `${selectedIds.size} ${selectedIds.size === 1 ? "ingredient" : "ingredients"} selected` +
    (bulkChangeParts.length ? ` · ${bulkChangeParts.join(" · ")}` : "");
  async function applyBulk() {
    const body: Record<string, unknown> = { ids: [...selectedIds] };
    if (bulkSection) body.sectionId = bulkSection === "__none__" ? null : bulkSection;
    if (bulkClearCategory) body.category = null;
    else if (bulkCategory) body.category = bulkCategory;
    if (bulkSupplier) body.supplierId = bulkSupplier === "__none__" ? null : bulkSupplier;
    setBulkBusy(true);
    try {
      const res = await apiPost<{ updated: number }>("/api/inventory/ingredients/bulk", body);
      resetBulk();
      await onDone(`${res.updated} ${res.updated === 1 ? "ingredient" : "ingredients"} updated.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  }
  async function applyBulkDeactivate() {
    setBulkBusy(true);
    try {
      const res = await apiPost<{ updated: number }>("/api/inventory/ingredients/bulk", {
        ids: [...selectedIds],
        deactivate: true,
      });
      resetBulk();
      await onDone(
        `${res.updated} ${res.updated === 1 ? "ingredient" : "ingredients"} deactivated (history kept).`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bulk deactivate failed");
    } finally {
      setBulkBusy(false);
    }
  }

  /* Quick purchase (Ease Pack): the ingredient whose "+ Purchase"
   * dialog is open, if any. */
  const [purchaseFor, setPurchaseFor] = useState<IngredientRow | null>(null);

  /* Edit popup (owner order, Oct 22, 2026): the ingredient whose
   * Edit dialog is open, if any — the row's update happens in the
   * popup, in place, never in the panel at the top of the tab. */
  const [editFor, setEditFor] = useState<IngredientRow | null>(null);

  /* Merge (Train 42, gap G9): the duplicate whose Merge dialog is
   * open, if any. Owner-only — the button itself only renders for
   * owners, and the API refuses everyone else regardless. */
  const [mergeFor, setMergeFor] = useState<IngredientRow | null>(null);

  /* Quick rate updates — a DAILY routine (chicken, mutton, sabzi rates
   * change every day), so the list itself carries an "Update rates"
   * mode: type the new rate per row, in human units (Rs per kg / L /
   * pc — or per g / ml on the row's toggle), and save that row — or
   * every changed row at once with "Save all changed rates". The
   * save is the ingredient endpoint's partial update — one field —
   * and because every recipe cost is derived from the stored rate,
   * all recipes recalculate on their own; nothing else needs
   * touching. */
  const [ratesMode, setRatesMode] = useState(false);
  /* List view (owner addition, Oct 21, 2026): "By section" boxes by
   * default, or one flat "All ingredients" list where every row also
   * carries its stock value and the list shows its total. Purely how
   * the same rows are grouped — rates mode and actions are shared. */
  const [listView, setListView] = useState<"sections" | "all">("sections");
  /* Accordion state (owner addition, Oct 21, 2026): the section
   * boxes fold from their headers, and so does this tab's Add form
   * panel — each remembered per device (SectionBox's useCollapseSet),
   * defaulting to open exactly as the page has always rendered.
   * (Editing lives in the row's popup since Oct 22, 2026 — the
   * panel below is Add-only now.) */
  const ingredientBoxes = useCollapseSet("ingredients");
  const formBox = useCollapseSet("ingredient-form");
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [rateBusyId, setRateBusyId] = useState<string | null>(null);
  const [rateSavedId, setRateSavedId] = useState<string | null>(null);

  /* Rate units (Ease Pack — owner, Oct 21, 2026: "chicken 1kg 490
   * ka h — 1kg ka kya rate h or kasy update kru"). A rate is typed
   * in HUMAN units — Rs per kg / per L / per pc — never per gram;
   * the row's own toggle offers the base unit too (per g / per ml)
   * for anyone holding a bill written that way, and switching the
   * toggle converts the number on screen without changing what it
   * means (490 per kg becomes 0.49 per g; both store 49,000 milli).
   * Storage underneath never changes: milli-paisa per base unit. */
  const [rateUnits, setRateUnits] = useState<Record<string, "human" | "base">>({});
  function rateChoiceOf(i: IngredientRow): "human" | "base" {
    return rateUnits[i.id] ?? "human";
  }
  /** The unit a rate is typed in for this ingredient, and how many
   *  BASE units one of them holds (the rate conversion factor). */
  function rateUnitOf(i: IngredientRow): { label: string; baseUnits: number } {
    if (rateChoiceOf(i) === "base") return { label: i.base_unit, baseUnits: 1 };
    return humanRateUnit(i.base_unit);
  }
  function toggleRateUnit(i: IngredientRow) {
    const cur = rateUnitOf(i);
    const next = rateChoiceOf(i) === "human" ? "base" : "human";
    const nextUnits = next === "human" ? humanRateUnit(i.base_unit).baseUnits : 1;
    const val = Number(draftRateOf(i));
    if (Number.isFinite(val)) {
      setRateDrafts((prev) => ({
        ...prev,
        [i.id]: String(Math.round(((val * nextUnits) / cur.baseUnits) * 1_000_000) / 1_000_000),
      }));
    }
    setRateUnits((prev) => ({ ...prev, [i.id]: next }));
  }

  /** The input's value for a row: the owner's typed draft, or — before
   *  typing / after a save — the EFFECTIVE stored rate in his unit, so
   *  what he sees is always exactly what the system is using. Since
   *  070 the stored rate is exact milli-paisa, so the readback is the
   *  TRUE rate: 495 typed is 495 shown (pre-070 it read back 500). */
  function draftRateOf(i: IngredientRow): string {
    const draft = rateDrafts[i.id];
    if (draft !== undefined) return draft;
    const { baseUnits } = rateUnitOf(i);
    return String(Math.round(baseMilliPaisaToRateRupees(i.cost_rate_milli_paisa, baseUnits) * 1000) / 1000);
  }

  async function saveRate(i: IngredientRow) {
    const { label, baseUnits } = rateUnitOf(i);
    const rs = Number(draftRateOf(i));
    if (!Number.isFinite(rs) || rs < 0) return onError(`Enter a valid rate for ${i.name}`);
    const costRateMilliPaisa = rateToBaseMilliPaisa(rs, baseUnits);
    if (costRateMilliPaisa === i.cost_rate_milli_paisa) {
      setRateSavedId(i.id); // already the current rate — nothing to write
      return;
    }
    setRateBusyId(i.id);
    try {
      await apiPut(`/api/inventory/ingredients/${i.id}`, { costRateMilliPaisa });
      // Drop the draft: after the reload below, the input re-derives
      // from the stored rate — the effective rate, never a stale typed
      // value (495/kg now stores exactly and reads back 495).
      setRateDrafts((prev) => {
        const next = { ...prev };
        delete next[i.id];
        return next;
      });
      setRateSavedId(i.id);
      await onDone(
        `Rate updated: ${i.name} — now ${money(Math.round((costRateMilliPaisa * baseUnits) / 1000))} per ${label}. Every recipe using it has been recalculated.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Rate save failed");
    } finally {
      setRateBusyId(null);
    }
  }

  /* Save all changed rates (G2): one action for the whole morning
   * market run — chicken, mutton, sabzi — instead of a Save per
   * row. Each row still goes through the SAME per-row partial
   * update saveRate uses; this only walks the dirty drafts. */
  const changedRateRows = searchedIngredients.filter((i) => {
    const d = rateDrafts[i.id];
    if (d === undefined) return false;
    const rs = Number(d);
    if (!Number.isFinite(rs) || rs < 0) return false;
    return rateToBaseMilliPaisa(rs, rateUnitOf(i).baseUnits) !== i.cost_rate_milli_paisa;
  });
  const [savingAllRates, setSavingAllRates] = useState(false);
  async function saveAllRates() {
    const rows = changedRateRows;
    if (rows.length === 0) return;
    setSavingAllRates(true);
    const failed: string[] = [];
    let saved = 0;
    for (const i of rows) {
      const costRateMilliPaisa = rateToBaseMilliPaisa(
        Number(rateDrafts[i.id]),
        rateUnitOf(i).baseUnits,
      );
      try {
        await apiPut(`/api/inventory/ingredients/${i.id}`, { costRateMilliPaisa });
        saved++;
        setRateDrafts((prev) => {
          const next = { ...prev };
          delete next[i.id];
          return next;
        });
      } catch {
        failed.push(i.name);
      }
    }
    setSavingAllRates(false);
    if (saved === 0) {
      onError(`Could not save the changed rates (${failed.join(", ")}) — try again`);
      return;
    }
    setRateSavedId(null);
    await onDone(
      `Rates updated for ${saved} ${saved === 1 ? "ingredient" : "ingredients"} — every recipe using them has been recalculated.` +
        (failed.length ? ` Could not save: ${failed.join(", ")} — those rows still show their typed values.` : ""),
    );
  }

  /* Inline rate editor (owner, Oct 21, 2026 ~19:07 PKT — his live
   * screenshot: he searched "chicken", found the rows, and STILL
   * could not tell where the rate changes: "asy kasy pta chly ga k
   * chicken ka rate kaha sy update hona"). The rate cell now shows a
   * visible ✎ button; clicking it opens the editor IN the row — no
   * mode to hunt for. The save makes the SAME partial update
   * saveRate / saveAllRates make (costRateMilliPaisa via
   * rateToBaseMilliPaisa, so storage, audit and propagation are
   * identical), and the confirmation SAYS the recipes now use the
   * new rate — the propagation half he could not see. Update-rates
   * mode above stays for the many-at-once morning run. */
  const [inlineRateId, setInlineRateId] = useState<string | null>(null);
  const [inlineRateValue, setInlineRateValue] = useState("");
  const [inlineRateChoice, setInlineRateChoice] = useState<"human" | "base">("human");
  const [inlineRateBusy, setInlineRateBusy] = useState(false);
  const [inlineRateError, setInlineRateError] = useState("");
  const [inlineRateSaved, setInlineRateSaved] = useState<{ id: string; message: string; milli: number } | null>(null);

  function inlineRateUnitOf(i: IngredientRow): { label: string; baseUnits: number } {
    if (inlineRateChoice === "base") return { label: i.base_unit, baseUnits: 1 };
    return humanRateUnit(i.base_unit);
  }
  function openInlineRate(i: IngredientRow) {
    const human = humanRateUnit(i.base_unit);
    // Prefill from the freshest rate we know: right after a save the
    // row prop can still be one list-refresh behind, while the saved
    // milli is exact — reopening in that window must not resurrect
    // the old rate as the editor's starting value.
    const currentMilli =
      inlineRateSaved?.id === i.id ? inlineRateSaved.milli : i.cost_rate_milli_paisa;
    setInlineRateId(i.id);
    setInlineRateChoice("human");
    setInlineRateValue(
      String(Math.round(baseMilliPaisaToRateRupees(currentMilli, human.baseUnits) * 1000) / 1000),
    );
    setInlineRateError("");
    setInlineRateSaved(null);
  }
  function toggleInlineRateUnit(i: IngredientRow) {
    const cur = inlineRateUnitOf(i);
    const next = inlineRateChoice === "human" ? "base" : "human";
    const nextUnits = next === "human" ? humanRateUnit(i.base_unit).baseUnits : 1;
    const val = Number(inlineRateValue);
    if (Number.isFinite(val)) {
      setInlineRateValue(String(convertRateInputValue(val, cur.baseUnits, nextUnits)));
    }
    setInlineRateChoice(next);
  }
  function cancelInlineRate() {
    setInlineRateId(null);
    setInlineRateError("");
  }
  async function saveInlineRate(i: IngredientRow) {
    const { baseUnits } = inlineRateUnitOf(i);
    const rs = Number(inlineRateValue);
    if (inlineRateValue.trim() === "" || !Number.isFinite(rs) || rs < 0) {
      setInlineRateError("Enter a valid rate — a number, 0 or more.");
      return;
    }
    const costRateMilliPaisa = rateToBaseMilliPaisa(rs, baseUnits);
    setInlineRateBusy(true);
    setInlineRateError("");
    try {
      if (costRateMilliPaisa !== i.cost_rate_milli_paisa) {
        await apiPut(`/api/inventory/ingredients/${i.id}`, { costRateMilliPaisa });
      }
      const message = rateUpdatedMessage(costRateMilliPaisa, i.base_unit);
      setInlineRateSaved({ id: i.id, message, milli: costRateMilliPaisa });
      setInlineRateId(null);
      // The write has landed — the save is complete from here. The
      // busy flag clears BEFORE the page refresh below: holding it
      // across the reload would leave a freshly reopened editor
      // showing "Saving…" for a save that already finished.
      setInlineRateBusy(false);
      await onDone(message);
    } catch (err) {
      // The editor STAYS OPEN with the error — never a silent failure.
      setInlineRateError(err instanceof Error ? err.message : "Rate save failed — try again.");
    } finally {
      setInlineRateBusy(false);
    }
  }

  function reset() {
    setName("");
    setNameUr("");
    setUnit("pcs");
    setRateStr("");
    setRateMode("perEntry");
    setReorderStr("");
    setReorderMode(defaultQtyMode(switcherIngredient({ unit: "pcs" })));
    setCategory("");
    setPurchaseLabel("");
    setPurchaseQty("");
    setDetails([]);
    setSectionId("");
    setSupplierId("");
    setNewSupOpen(false);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return onError("Name is required");
    if (addRateMilli === null) return onError("Enter a valid rate — a number, 0 or more.");
    // The typed rate → the exact milli-paisa rate per base unit,
    // through the shared seam the Edit popup saves through (070 —
    // the one conversion in the rate system, at milli precision:
    // Rs 495/kg lands on 49,500, not a rounded 50 paisa/g).
    const costRateMilliPaisa = addRateMilli;
    // The reorder level in BASE units, from whichever side of its
    // toggle it was typed on (2 on the kg side stores 2000).
    let reorderQty = 0;
    if (reorderStr.trim() !== "") {
      const q = Number(reorderStr);
      if (!Number.isFinite(q) || q < 0) {
        return onError("Reorder level must be a number, 0 or more.");
      }
      reorderQty = enteredQtyToBase(q, reorderMode, addSw);
    }
    // Customizable fields (054): category free text; purchase unit is
    // label + factor together or neither; detail rows need a name.
    const purchaseQtyNum = purchaseQty === "" ? null : Number(purchaseQty);
    if (purchaseLabel.trim() && (purchaseQtyNum === null || !Number.isFinite(purchaseQtyNum) || purchaseQtyNum <= 0)) {
      return onError(`How many ${baseOf(unit)} in one ${purchaseLabel.trim()}? Enter that number next to the purchase unit.`);
    }
    if (!purchaseLabel.trim() && purchaseQty !== "") {
      return onError("Pick or type the purchase unit name first, or clear its quantity.");
    }
    if (details.some((d) => !d.label.trim())) {
      return onError("Every custom detail needs a name — or remove that row.");
    }
    const customPayload = {
      category: category.trim() === "" ? null : category.trim(),
      purchaseUnitLabel: purchaseLabel.trim() === "" ? null : purchaseLabel.trim(),
      purchaseUnitQty: purchaseLabel.trim() === "" ? null : purchaseQtyNum,
      customDetails: details
        .filter((d) => d.label.trim())
        .map((d) => ({ label: d.label.trim(), value: d.value.trim() })),
      // (069) home section + usual vendor; "" in the form = no tag.
      sectionId: sectionId === "" ? null : sectionId,
      supplierId: supplierId === "" ? null : supplierId,
    };
    setBusy(true);
    try {
      await apiPost("/api/inventory/ingredients", {
        name, nameUr: nameUr.trim() === "" ? null : nameUr.trim(), unit,
        costRateMilliPaisa, reorderLevel: reorderQty, ...customPayload,
      });
      await onDone(`Ingredient added: ${name}.`);
      reset();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(i: IngredientRow) {
    if (
      !confirm(
        `Deactivate "${i.name}"? It disappears from pickers and new recipes, ` +
          `but its stock history stays — and you can reactivate it any time.`,
      )
    ) return;
    try {
      await apiDelete(`/api/inventory/ingredients/${i.id}`);
      await onDone(`${i.name} deactivated (history kept).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Deactivate failed");
    }
  }
  async function reactivate(i: IngredientRow) {
    try {
      await apiPut(`/api/inventory/ingredients/${i.id}`, { isActive: true });
      await onDone(`${i.name} reactivated.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Reactivate failed");
    }
  }

  /* Section boxes (owner order, Oct 21, 2026 — "ingredients ki list
   * sections wise box m nzr ay"): the flat list regrouped into one
   * box per section. A box's stock value sums the stock_value_paisa
   * of its visible ingredients — the server-computed figure (stock
   * qty × the exact milli rate) the Stock tab shows for the selected
   * branch; the levels are already loaded by the page and passed in.
   * An ingredient with no stock row (never stocked — the stock
   * endpoint only returns active ingredients) contributes 0. */
  const stockById = useMemo(() => {
    const m = new Map<string, StockLevelRow>();
    for (const s of stock) m.set(s.ingredient_id, s);
    return m;
  }, [stock]);
  const sectionGroups = useMemo(
    () =>
      groupIngredientsBySection(searchedIngredients, ingredients, sections, (i) =>
        stockById.get(i.id)?.stock_value_paisa ?? 0,
      ),
    [searchedIngredients, ingredients, sections, stockById],
  );

  /** One ingredient row — the presentation the flat list has always
   *  used (whole name, section/vendor sub-lines, the rate editor in
   *  Update-rates mode, Edit / Deactivate / Reactivate). The section
   *  boxes and the no-sections fallback render rows through this
   *  single path so they can never drift apart. */
  function ingredientRow(i: IngredientRow, withValue = false) {
    const level = stockById.get(i.id);
    return (
      <tr
        key={i.id}
        id={`ingredient-row-${i.id}`}
        className="border-t border-line transition-colors duration-150 hover:bg-raised/45"
      >
        <td className="px-3.5 py-3">
          <input
            type="checkbox"
            className="h-4 w-4 accent-emerald-500"
            checked={selectedIds.has(i.id)}
            onChange={(e) => toggleSelected(i.id, e.target.checked)}
            aria-label={`Select ${i.name} for a bulk change`}
          />
        </td>
        <td className="px-3.5 py-3 font-medium text-ink">
          {i.name}
          {(i.section_id || i.supplier_id) && (
            <span className="block text-xs font-normal text-faint">
              {i.section_id && <>Section: {sections.find((s) => s.id === i.section_id)?.name ?? "—"}</>}
              {i.section_id && i.supplier_id && " · "}
              {i.supplier_id && <>Vendor: {vendors.find((v) => v.id === i.supplier_id)?.name ?? "—"}</>}
            </span>
          )}
          {i.purchase_unit_label && (
            <span className="block text-xs font-normal text-faint">
              Buys in: {i.purchase_unit_label} ({fmtQty(Number(i.purchase_unit_qty ?? 0), i.unit)} each)
            </span>
          )}
          {(i.custom_details ?? []).slice(0, 2).map((d) => (
            <span key={d.label} className="block text-xs font-normal text-faint">
              {d.label}: {d.value}
            </span>
          ))}
          {(i.custom_details ?? []).length > 2 && (
            <span className="block text-xs font-normal text-faint">
              +{(i.custom_details ?? []).length - 2} more details — Edit to see
            </span>
          )}
        </td>
        <td className="px-3.5 py-3 text-ink2">{i.category ?? "—"}</td>
        <td className="px-3.5 py-3 text-ink2">{i.unit}</td>
        <td className="px-3.5 py-3 tnum text-ink2">
          {ratesMode ? (
            <span className="block">
              <span className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1.5">
                  <span className="text-xs font-normal text-faint">Rs</span>
                  <input
                    className={`${inputCls} w-24`}
                    inputMode="decimal"
                    value={draftRateOf(i)}
                    aria-label={`Rate for ${i.name}, Rs per ${rateUnitOf(i).label}`}
                    onChange={(e) => {
                      setRateDrafts({ ...rateDrafts, [i.id]: e.target.value });
                      if (rateSavedId === i.id) setRateSavedId(null);
                    }}
                  />
                </span>
                <span className="text-xs font-normal text-faint">per {rateUnitOf(i).label}</span>
                <button
                  type="button"
                  className={`${TOUCH} text-emerald-300 underline disabled:opacity-50`}
                  disabled={rateBusyId === i.id}
                  onClick={() => void saveRate(i)}
                >
                  {rateBusyId === i.id ? "Saving…" : "Save"}
                </button>
                {rateSavedId === i.id && (
                  <span className="text-xs font-semibold text-emerald-300">Saved ✓</span>
                )}
                {i.base_unit !== "pcs" && (
                  <UnitChoiceToggle
                    options={[
                      { value: "human" as const, label: `per ${humanRateUnit(i.base_unit).label}` },
                      { value: "base" as const, label: `per ${i.base_unit}` },
                    ]}
                    value={rateChoiceOf(i)}
                    onChange={(v) => {
                      if (v !== rateChoiceOf(i)) toggleRateUnit(i);
                    }}
                    label={`Rate unit for ${i.name}`}
                  />
                )}
              </span>
              <span className="mt-1 block text-xs font-normal text-faint">
                = {baseMilliRateLabel(rateToBaseMilliPaisa(Number(draftRateOf(i)) || 0, rateUnitOf(i).baseUnits))} per {i.base_unit}
              </span>
            </span>
          ) : inlineRateId === i.id ? (
            /* The inline rate editor — opens IN this row (the row
             * grows downward; nothing is a modal or a mode). Enter
             * saves, Esc cancels; a failure keeps the editor open
             * with the error under it. */
            <span className="block max-w-60">
              <span className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1.5">
                  <span className="text-xs font-normal text-faint">Rs</span>
                  <input
                    className={`${inputCls} w-24`}
                    inputMode="decimal"
                    autoFocus
                    value={inlineRateValue}
                    aria-label={`Rate for ${i.name}, Rs per ${inlineRateUnitOf(i).label}`}
                    onChange={(e) => setInlineRateValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void saveInlineRate(i);
                      }
                      if (e.key === "Escape") cancelInlineRate();
                    }}
                  />
                </span>
                <span className="text-xs font-normal text-faint">per {inlineRateUnitOf(i).label}</span>
                {i.base_unit !== "pcs" && (
                  <UnitChoiceToggle
                    options={[
                      { value: "human" as const, label: `per ${humanRateUnit(i.base_unit).label}` },
                      { value: "base" as const, label: `per ${i.base_unit}` },
                    ]}
                    value={inlineRateChoice}
                    onChange={(v) => {
                      if (v !== inlineRateChoice) toggleInlineRateUnit(i);
                    }}
                    label={`Rate unit for ${i.name}`}
                  />
                )}
              </span>
              <span className="mt-1 block text-xs font-normal text-faint">
                = {baseMilliRateLabel(rateToBaseMilliPaisa(Number(inlineRateValue) || 0, inlineRateUnitOf(i).baseUnits))} per {i.base_unit}
              </span>
              <span className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`${btnCls} min-h-10`}
                  disabled={inlineRateBusy}
                  onClick={() => void saveInlineRate(i)}
                >
                  {inlineRateBusy ? "Saving…" : "Save rate"}
                </button>
                <button
                  type="button"
                  className={`${btnGhostCls} min-h-10`}
                  disabled={inlineRateBusy}
                  onClick={cancelInlineRate}
                >
                  Cancel
                </button>
              </span>
              {inlineRateError && (
                <span className="mt-1.5 block text-xs font-semibold text-red-400" role="alert">
                  {inlineRateError}
                </span>
              )}
            </span>
          ) : (
            /* The rate in the units the owner thinks in (Ease Pack):
             * per kg / per L / per pc, derived exactly from the milli
             * rate — beside a VISIBLE ✎ button. The dotted underline
             * alone never told him this could change (his words,
             * Oct 21, 2026), so the affordance is a real button with
             * a real hit area; it opens the inline editor above,
             * in this row. */
            <span className="block">
              <button
                type="button"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-1.5 text-left transition hover:bg-raised/60 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
                title={`Edit rate for ${i.name}`}
                aria-label={`Edit rate for ${i.name}`}
                onClick={() => openInlineRate(i)}
              >
                <span className="underline decoration-dotted underline-offset-4">
                  {humanRateLabel(i.cost_rate_milli_paisa, i.base_unit)}
                </span>
                <span aria-hidden="true" className="text-sm text-emerald-300">✎</span>
              </button>
              {inlineRateSaved?.id === i.id && (
                <span className="mt-0.5 block max-w-60 text-xs font-semibold text-emerald-300" role="status">
                  {inlineRateSaved.message}
                </span>
              )}
            </span>
          )}
        </td>
        {/* Current stock (Ease Pack): the on-hand quantity from the
            same stock levels the Stock tab shows for this branch —
            the figure the owner came to this screen asking for. */}
        <td className="px-3.5 py-3 tnum text-ink2">
          {level ? <StockQty qty={level.stock_qty} baseUnit={i.base_unit} /> : "—"}
        </td>
        {withValue && (
          <td className="px-3.5 py-3 tnum text-ink2">
            {money(level?.stock_value_paisa ?? 0)}
          </td>
        )}
        <td className="px-3.5 py-3 tnum text-ink2"><StockQty qty={i.reorder_level} baseUnit={i.base_unit} /></td>
        <td className="px-3.5 py-3 text-ink2">{i.is_active ? "Active" : "Inactive"}</td>
        <td className="px-3.5 py-3 text-right">
          {i.is_active && (
            <button
              type="button"
              className={`${TOUCH} mr-2 font-medium text-emerald-300 underline whitespace-nowrap`}
              onClick={() => setPurchaseFor(i)}
            >
              + Purchase
            </button>
          )}
          <button type="button" className={`${TOUCH} mr-2 text-emerald-300 underline`} onClick={() => setEditFor(i)}>Edit</button>
          {i.is_active && myRole === "owner" && (
            <button type="button" className={`${TOUCH} mr-2 text-emerald-300 underline`} onClick={() => setMergeFor(i)}>Merge…</button>
          )}
          {i.is_active ? (
            <button type="button" className={`${TOUCH} text-red-400 underline`} onClick={() => void deactivate(i)}>Deactivate</button>
          ) : (
            <button type="button" className={`${TOUCH} text-emerald-300 underline`} onClick={() => void reactivate(i)}>Reactivate</button>
          )}
        </td>
      </tr>
    );
  }

  /** The ingredients table — one shared chrome (wrapper, header,
   *  body) for every section box and the flat lists. `withValue`
   *  (the "All ingredients" view) adds the Stock value column and
   *  the footer's list total. */
  function ingredientsTable(rows: IngredientRow[], emptyRow: React.ReactNode = null, withValue = false) {
    const totalValue = withValue
      ? rows.reduce((sum, r) => sum + (stockById.get(r.id)?.stock_value_paisa ?? 0), 0)
      : 0;
    return (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-inset/60">
            <tr>
              <th className="px-3.5 py-2.5 text-left">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-emerald-500"
                  checked={rows.length > 0 && rows.every((r) => selectedIds.has(r.id))}
                  ref={(el) => {
                    if (el) {
                      el.indeterminate =
                        rows.some((r) => selectedIds.has(r.id)) &&
                        !rows.every((r) => selectedIds.has(r.id));
                    }
                  }}
                  onChange={(e) => toggleSelectRows(rows, e.target.checked)}
                  aria-label="Select all ingredients in this list for a bulk change"
                />
              </th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Name</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Category</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Unit</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Cost</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Stock</th>
              {withValue && (
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Stock value</th>
              )}
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Reorder level</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Status</th>
              <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => ingredientRow(r, withValue))}
            {emptyRow}
          </tbody>
          {withValue && rows.length > 0 && (
            <tfoot>
              <tr className="border-t border-line bg-inset/40">
                <td colSpan={5} className="px-3.5 py-3 text-right font-semibold text-ink">
                  Total stock value
                </td>
                <td />
                <td className="px-3.5 py-3 tnum font-semibold text-ink">{money(totalValue)}</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    );
  }

  /** The quiet line inside a box with no visible rows: an empty
   *  section reads differently from one whose ingredients are all
   *  inactive and hidden by the toggle above. */
  function boxEmptyLine(g: IngredientSectionGroup<IngredientRow>): string {
    if (g.totalCount === 0) return "No ingredients in this section yet.";
    const n = `${g.totalCount} ${g.totalCount === 1 ? "ingredient" : "ingredients"}`;
    const verb = g.totalCount === 1 ? "is" : "are";
    return g.sectionId === null
      ? `All ${n} without a section ${verb} inactive right now — turn on “Show inactive” above to see them.`
      : `All ${n} in this section ${verb} inactive right now — turn on “Show inactive” above to see them.`;
  }

  return (
    <div className="space-y-4">
      {/* The two daily jobs, named where the owner lands (Ease
          Pack): rates move every day, and stock arrives at this
          list — both are done from here, not hunted for. */}
      <p className="text-sm text-muted">
        To change a rate, click the <strong className="font-semibold text-ink2">✎</strong> next
        to it — recipes follow automatically. Stock arrived? Use{" "}
        <strong className="font-semibold text-ink2">+ Purchase</strong> on the
        ingredient&apos;s row. Many rates at once? Use{" "}
        <strong className="font-semibold text-ink2">Update rates</strong>.
      </p>
      <CollapsibleCard
        title="Add ingredient"
        open={formBox.isOpen("panel")}
        onToggle={() => formBox.toggle("panel")}
      >
        <form onSubmit={save} className="flex flex-wrap items-end gap-3">
          <Field label="Name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chicken" required />
          </Field>
          <Field label="Urdu name (optional)">
            <input className={inputCls} value={nameUr} onChange={(e) => setNameUr(e.target.value)} placeholder="e.g. چکن" />
          </Field>
          <Field label="Unit — what you buy & count this in">
            <select
              className={inputCls}
              value={unit}
              onChange={(e) => {
                // A new unit family re-reads the rate + reorder
                // fields: clear them and reset their toggles to the
                // new family's defaults, so a figure typed for kg
                // is never silently re-read as pcs.
                setUnit(e.target.value);
                setRateStr("");
                setRateMode("perEntry");
                setReorderStr("");
                setReorderMode(defaultQtyMode(switcherIngredient({ unit: e.target.value })));
              }}
            >
              {UNITS.map((u) => (
                <option key={u} value={u}>{UNIT_LABELS[u]}</option>
              ))}
            </select>
          </Field>
          <Field label="Rate — what you pay">
            <RateUnitInput
              ingredient={addSw}
              value={rateStr}
              mode={rateMode}
              onChange={(v, m) => { setRateStr(v); setRateMode(m); }}
              placeholder="e.g. 640"
              required
            />
            {addRateMilli !== null && (
              <span className="mt-1 block text-xs font-normal text-faint">
                = {baseMilliRateLabel(addRateMilli)} per {baseOf(unit)}
              </span>
            )}
          </Field>
          <Field label="Reorder level — low-stock alert below this">
            <QtyUnitInput
              ingredient={addSw}
              value={reorderStr}
              mode={reorderMode}
              onChange={(v, m) => { setReorderStr(v); setReorderMode(m); }}
              placeholder="0 = no alert"
            />
          </Field>
          <Field label="Category">
            <OtherSelect
              value={category}
              onChange={setCategory}
              options={categories}
              otherPlaceholder="Type a new category"
            />
          </Field>
          {sections.length > 0 && (
            <Field label="Section — where this is used most">
              <select className={inputCls} value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                <option value="">No section</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </Field>
          )}
          {vendorsKnown && (
            <Field label="Usual vendor">
              <select
                className={inputCls}
                value={supplierId}
                onChange={(e) => {
                  if (e.target.value === "__new_supplier") {
                    setNewSupOpen(true);
                    return;
                  }
                  setSupplierId(e.target.value);
                }}
              >
                <option value="">No usual vendor</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
                <option value="__new_supplier">+ New supplier…</option>
              </select>
            </Field>
          )}
          {newSupOpen && (
            <NewSupplierPanel
              layout="grid"
              className="w-full"
              onCreated={handleSupplierCreated}
              onCancel={() => setNewSupOpen(false)}
            />
          )}
          <Field label="You buy it in (optional)">
            <OtherSelect
              value={purchaseLabel}
              onChange={setPurchaseLabel}
              options={CUSTOM_UNIT_PRESETS}
              otherPlaceholder="Type your own unit"
            />
          </Field>
          {purchaseLabel.trim() !== "" && (
            <Field label={`How many ${baseOf(unit)} in one ${purchaseLabel.trim()}?`}>
              <input
                className={inputCls}
                inputMode="decimal"
                value={purchaseQty}
                onChange={(e) => setPurchaseQty(e.target.value)}
                placeholder={baseOf(unit) === "g" ? "e.g. 400" : "e.g. 12"}
              />
            </Field>
          )}
          <button type="submit" disabled={busy} className={btnCls}>
            {busy ? "Saving…" : "Add ingredient"}
          </button>
        </form>
        <div className="mt-3 border-t border-line pt-3">
          <CustomDetailsEditor details={details} onChange={setDetails} />
        </div>
        <p className="mt-2 text-xs text-faint">
          The rate is what you pay, in the unit you pick on its field — e.g.
          chicken at Rs 2,400 per kg. Recipes and stock value are worked out
          from this automatically. Stock is always counted in {baseOf(unit)};
          a purchase unit only helps the purchase form do the conversion for you.
        </p>
      </CollapsibleCard>

      <Card title="Ingredients">
        {ingredients.length === 0 ? (
          <EmptyState icon="🥚" title="Your ingredient list is empty">
            Add your first ingredient with the form above — its name, the unit
            you buy it in, and what you pay for it. Once ingredients exist you
            can record purchases, build recipes, and every sale will start
            counting your food cost.
          </EmptyState>
        ) : (
        <>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            type="search"
            className={`${inputCls} min-h-11 w-full sm:w-72`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name — e.g. chicken"
            aria-label="Search ingredients by name"
          />
          <div className="inline-flex rounded-xl border border-line bg-inset/50 p-1" role="group" aria-label="Ingredients list view">
            <button
              type="button"
              onClick={() => setListView("sections")}
              aria-pressed={listView === "sections"}
              className={`min-h-10 ${TOUCH} rounded-lg px-3 py-1.5 text-sm ${listView === "sections" ? "bg-grad-primary font-semibold text-white shadow" : "font-medium text-ink2 hover:text-ink"}`}
            >
              By section
            </button>
            <button
              type="button"
              onClick={() => setListView("all")}
              aria-pressed={listView === "all"}
              className={`min-h-10 ${TOUCH} rounded-lg px-3 py-1.5 text-sm ${listView === "all" ? "bg-grad-primary font-semibold text-white shadow" : "font-medium text-ink2 hover:text-ink"}`}
            >
              All ingredients
            </button>
          </div>
          {query && (
            <span className="text-sm text-muted" role="status">
              {searchedIngredients.length} of {visibleIngredients.length}{" "}
              {visibleIngredients.length === 1 ? "ingredient" : "ingredients"}
            </span>
          )}
          {isOwner && (
            <a href="/settings/backup#module-import-ingredients" className={`${btnGhostCls} ml-auto`}>
              Import ingredients (CSV)
            </a>
          )}
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
            <input
              type="checkbox"
              className="h-4 w-4 accent-emerald-500"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Show inactive
            {inactiveCount > 0 && (
              <span className="text-xs text-faint">
                ({inactiveCount} deactivated — hidden from pickers, history kept)
              </span>
            )}
          </label>
          <span className="flex items-center gap-2">
            {ratesMode && (
              <span className="text-xs text-faint">
                Type today&apos;s rate for anything that changed — recipes update themselves.
              </span>
            )}
            {ratesMode && (
              <button
                type="button"
                className={btnCls}
                disabled={savingAllRates || changedRateRows.length === 0}
                onClick={() => void saveAllRates()}
              >
                {savingAllRates
                  ? "Saving…"
                  : `Save all changed rates${changedRateRows.length ? ` (${changedRateRows.length})` : ""}`}
              </button>
            )}
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => {
                setRatesMode(!ratesMode);
                setRateDrafts({});
                setRateSavedId(null);
              }}
            >
              {ratesMode ? "Done updating rates" : "Update rates"}
            </button>
          </span>
        </div>
        {selectedIds.size > 0 && (
          /* The bulk bar (Train 41, G7): pick the change, read the
           * plain summary line, apply once. Nothing is written until
           * Apply — and Deactivate asks a second time, in the bar. */
          <div className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-ink" role="status">{bulkSummary}</p>
              <button type="button" className="text-xs text-faint underline" onClick={resetBulk}>
                Clear selection
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap items-end gap-3">
              {sections.length > 0 && (
                <Field label="Set section">
                  <select
                    className={inputCls}
                    value={bulkSection}
                    onChange={(e) => setBulkSection(e.target.value)}
                  >
                    <option value="">Leave unchanged</option>
                    <option value="__none__">No section</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </Field>
              )}
              <div>
                <Field label="Set category">
                  {bulkClearCategory ? (
                    <span className="flex min-h-11 items-center text-sm text-ink2">
                      Will be cleared
                    </span>
                  ) : (
                    <OtherSelect
                      value={bulkCategory}
                      onChange={setBulkCategory}
                      options={categories}
                      otherPlaceholder="Type a new category"
                    />
                  )}
                </Field>
                <label className="mt-1 flex cursor-pointer items-center gap-1.5 text-xs text-ink2">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-emerald-500"
                    checked={bulkClearCategory}
                    onChange={(e) => {
                      setBulkClearCategory(e.target.checked);
                      if (e.target.checked) setBulkCategory("");
                    }}
                  />
                  Clear the category instead
                </label>
              </div>
              {vendorsKnown && (
                <Field label="Set usual vendor">
                  <select
                    className={inputCls}
                    value={bulkSupplier}
                    onChange={(e) => {
                      if (e.target.value === "__new_supplier") {
                        setBulkNewSupOpen(true);
                        return;
                      }
                      setBulkSupplier(e.target.value);
                    }}
                  >
                    <option value="">Leave unchanged</option>
                    <option value="__none__">No usual vendor</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>{v.name}</option>
                    ))}
                    <option value="__new_supplier">+ New supplier…</option>
                  </select>
                </Field>
              )}
            </div>
            {bulkNewSupOpen && (
              <div className="mt-3">
                <NewSupplierPanel
                  layout="grid"
                  className="w-full"
                  onCreated={(s) => {
                    addVendor(s);
                    setBulkSupplier(s.id);
                    setBulkNewSupOpen(false);
                  }}
                  onCancel={() => setBulkNewSupOpen(false)}
                />
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={btnCls}
                disabled={bulkBusy || bulkChangeParts.length === 0}
                onClick={() => void applyBulk()}
              >
                {bulkBusy
                  ? "Applying…"
                  : `Apply to ${selectedIds.size} ${selectedIds.size === 1 ? "ingredient" : "ingredients"}`}
              </button>
              {bulkChangeParts.length === 0 && !bulkArmDeactivate && (
                <span className="text-xs text-faint">
                  Pick a change above — the line at the top says exactly what will happen.
                </span>
              )}
              {bulkArmDeactivate ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-red-300">
                    Deactivate {selectedIds.size}{" "}
                    {selectedIds.size === 1 ? "ingredient" : "ingredients"}? They leave
                    every picker — history stays, and any of them can be reactivated.
                  </span>
                  <button
                    type="button"
                    className={btnCls}
                    disabled={bulkBusy}
                    onClick={() => void applyBulkDeactivate()}
                  >
                    {bulkBusy ? "Deactivating…" : "Yes, deactivate"}
                  </button>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={bulkBusy}
                    onClick={() => setBulkArmDeactivate(false)}
                  >
                    Keep them
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className={`${btnGhostCls} text-red-400`}
                  disabled={bulkBusy}
                  onClick={() => setBulkArmDeactivate(true)}
                >
                  Deactivate selected
                </button>
              )}
            </div>
          </div>
        )}
        {listView === "all" ? (
          /* All ingredients (owner addition, Oct 21, 2026): every
             ingredient in one flat list — the same rows, each with
             its stock value, and the list total in the footer. */
          ingredientsTable(
            searchedIngredients,
            searchedIngredients.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-3.5 py-3 text-muted">
                  {query ? (
                    <>No ingredients match “{search.trim()}” — clear the search to see everything.</>
                  ) : (
                    <>Every ingredient is inactive right now — turn on “Show
                    inactive” above to see and reactivate them.</>
                  )}
                </td>
              </tr>
            ) : null,
            true,
          )
        ) : sections.length === 0 ? (
          /* No sections surface for this tenant (the sections
             endpoint only exists in the desi pack) — the list stays
             exactly the flat table it has always been. */
          ingredientsTable(
            searchedIngredients,
            searchedIngredients.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-3.5 py-3 text-muted">
                  {query ? (
                    <>No ingredients match “{search.trim()}” — clear the search to see everything.</>
                  ) : (
                    <>Every ingredient is inactive right now — turn on “Show
                    inactive” above to see and reactivate them.</>
                  )}
                </td>
              </tr>
            ) : null,
          )
        ) : (
          /* One box per section, in the sections' own order, the
             unassigned ingredients in a dashed "No section" box last.
             Empty sections keep their box so the owner sees the whole
             structure; Update-rates mode works inside the boxes
             unchanged (the rows are the shared ingredientRow). The
             boxes are the shared SectionBox: the header band carries
             the section's colour tint + dot, and the header folds
             the box (accordion — remembered per device, open by
             default). */
          <div className="space-y-4">
            <CollapseAllRow
              onCollapseAll={() => ingredientBoxes.setAll(sectionGroups.map((g) => g.key), false)}
              onExpandAll={() => ingredientBoxes.setAll(sectionGroups.map((g) => g.key), true)}
            />
            {(query
              ? sectionGroups.filter((g) => g.rows.length > 0)
              : sectionGroups
            ).map((g) => (
              <SectionBox
                key={g.key}
                name={g.name}
                sectionId={g.sectionId}
                dashed={g.sectionId === null}
                open={query ? true : ingredientBoxes.isOpen(g.key)}
                onToggle={() => ingredientBoxes.toggle(g.key)}
                meta={
                  <>
                    {query ? (
                      <>
                        {g.rows.length} of {g.totalCount}{" "}
                        {g.totalCount === 1 ? "ingredient" : "ingredients"} match
                      </>
                    ) : (
                      <>
                        {g.rows.length} {g.rows.length === 1 ? "ingredient" : "ingredients"}
                      </>
                    )}
                    {" · "}Stock value{" "}
                    <span className="tnum font-semibold text-ink">{money(g.valuePaisa)}</span>
                  </>
                }
              >
                {g.rows.length > 0 ? (
                  ingredientsTable(g.rows)
                ) : (
                  <p className="px-4 py-3 text-sm text-faint">{boxEmptyLine(g)}</p>
                )}
              </SectionBox>
            ))}
            {query && searchedIngredients.length === 0 && (
              <p className="px-1 py-2 text-sm text-muted">
                No ingredients match “{search.trim()}” — clear the search to see everything.
              </p>
            )}
          </div>
        )}
        </>
        )}
      </Card>
      {purchaseFor && (
        <QuickPurchaseDialog
          ingredient={purchaseFor}
          branchId={branchId}
          suppliers={vendors}
          stockQty={stockById.get(purchaseFor.id)?.stock_qty ?? 0}
          onClose={() => setPurchaseFor(null)}
          onSaved={(msg) => {
            setPurchaseFor(null);
            void onDone(msg);
          }}
          onError={onError}
        />
      )}
      {editFor && (
        <IngredientEditDialog
          ingredient={editFor}
          sections={sections}
          vendors={vendors}
          categories={categories}
          onVendorAdded={addVendor}
          onClose={() => setEditFor(null)}
          onSaved={(msg) => {
            setEditFor(null);
            void onDone(msg);
          }}
        />
      )}
      {mergeFor && (
        <IngredientMergeDialog
          loser={mergeFor}
          candidates={ingredients}
          onClose={() => setMergeFor(null)}
          onDone={(msg) => {
            setMergeFor(null);
            void onDone(msg);
          }}
        />
      )}
    </div>
  );
}

/* Merge dialog (Train 42, gap G9) — owner-only. The owner picks
 * the ingredient that SURVIVES; the server preview says exactly
 * what will move (recipes, stock, open demands) before anything
 * happens, and one plain summary sentence says it in words. The
 * confirm IS the preview: nothing merges until the owner has seen
 * the numbers and presses the button. */
function IngredientMergeDialog({
  loser, candidates, onClose, onDone,
}: {
  /** The duplicate being folded away. */
  loser: IngredientRow;
  /** All ingredients — the keeper list filters to active rows in
   *  the same base-unit family (the server refuses anything
   *  else, so the picker never offers an impossible merge). */
  candidates: IngredientRow[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const familyOf = (u: string) => (u === "g" || u === "kg" ? "g" : u === "ml" || u === "l" ? "ml" : "pcs");
  const keepers = candidates.filter(
    (c) => c.is_active && c.id !== loser.id && familyOf(c.unit) === familyOf(loser.unit),
  );
  const [keeperId, setKeeperId] = useState("");
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /* Guards against a slow preview answer landing after the owner
   * already picked a different keeper. */
  const reqSeq = useRef(0);

  async function loadPreview(intoId: string) {
    const seq = ++reqSeq.current;
    setKeeperId(intoId);
    setPreview(null);
    setError(null);
    if (!intoId) return;
    setLoading(true);
    try {
      const data = await apiGet<{ preview: MergePreview }>(
        `/api/inventory/ingredients/${loser.id}/merge-preview?into=${intoId}`,
      );
      if (reqSeq.current === seq) setPreview(data.preview);
    } catch (err) {
      if (reqSeq.current === seq) {
        setError(err instanceof Error ? err.message : "Couldn't read what this merge would move — try again.");
      }
    } finally {
      if (reqSeq.current === seq) setLoading(false);
    }
  }

  async function confirm() {
    if (!keeperId || !preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost(`/api/inventory/ingredients/${loser.id}/merge`, { intoId: keeperId });
      onDone(`Merged ${loser.name} into ${preview.keeper.name} — recipes, demands and stock moved over.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Merge failed — nothing was changed. Try again.");
      setBusy(false);
    }
  }

  const stockTotal = preview?.stock_to_move.reduce((a, m) => a + m.qty, 0) ?? 0;
  const summaryLine = preview
    ? `Merging ${preview.loser.name} into ${preview.keeper.name}: ` +
      `${preview.recipe_lines} recipe line${preview.recipe_lines === 1 ? "" : "s"}, ` +
      `${formatStockQtyText(stockTotal, preview.loser.base_unit)} of stock and ` +
      `${preview.open_demands} open demand${preview.open_demands === 1 ? "" : "s"} move over. ` +
      `${preview.loser.name} is then deactivated.`
    : null;

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
        <div
          className="flex max-h-[90vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`Merge ingredient — ${loser.name}`}
        >
        <div>
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-lg font-semibold tracking-tight text-ink">
              Merge {loser.name} into another ingredient
            </h3>
            <DialogCloseButton onClose={onClose} label="Close merge" />
          </div>
          <p className="mt-1 text-sm text-muted">
            Use this when the same ingredient was added twice (for example a spelling
            difference). Everything pointing at <b className="text-ink">{loser.name}</b> —
            recipes, demands, purchase orders and its stock — moves to the ingredient
            you pick, and <b className="text-ink">{loser.name}</b> is deactivated. Past
            records stay as they were written.
          </p>
        </div>

        {keepers.length === 0 ? (
          <p className="text-sm text-muted">
            There is no other active ingredient counted in {familyOf(loser.unit)} to merge
            into. Add the ingredient it should join first, then merge.
          </p>
        ) : (
          <>
            <Field label="Merge into (this one stays)">
              <select
                className={inputCls}
                value={keeperId}
                onChange={(e) => void loadPreview(e.target.value)}
                disabled={busy}
                autoFocus
              >
                <option value="">Pick the ingredient that stays…</option>
                {keepers.map((k) => (
                  <option key={k.id} value={k.id}>{k.name}</option>
                ))}
              </select>
            </Field>

            {loading && <p className="text-sm text-muted">Reading what this merge would move…</p>}
            {preview && (
              <div className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel2 px-3.5 py-3 text-sm text-ink2">
                <span>
                  <b className="text-ink">{preview.recipe_lines}</b> recipe line
                  {preview.recipe_lines === 1 ? "" : "s"} across{" "}
                  <b className="text-ink">{preview.recipes_affected}</b> recipe
                  {preview.recipes_affected === 1 ? "" : "s"}
                  {preview.recipe_lines_combined > 0 &&
                    ` (${preview.recipe_lines_combined} fold into lines ${preview.keeper.name} already has — quantities add)`}
                </span>
                <span>
                  <b className="text-ink">{preview.demand_lines}</b> demand line
                  {preview.demand_lines === 1 ? "" : "s"} —{" "}
                  <b className="text-ink">{preview.open_demands}</b> still open
                </span>
                <span>
                  <b className="text-ink">{preview.po_lines}</b> purchase-order line
                  {preview.po_lines === 1 ? "" : "s"}
                </span>
                {preview.production_recipe_lines + preview.production_outputs > 0 && (
                  <span>
                    <b className="text-ink">
                      {preview.production_recipe_lines + preview.production_outputs}
                    </b>{" "}
                    production recipe reference
                    {preview.production_recipe_lines + preview.production_outputs === 1 ? "" : "s"}
                  </span>
                )}
                {preview.stock_to_move.length === 0 ? (
                  <span>No stock on hand to move.</span>
                ) : (
                  preview.stock_to_move.map((m) => (
                    <span key={m.branch_id}>
                      Stock at <b className="text-ink">{m.branch_name}</b>:{" "}
                      <b className="text-ink">{formatStockQtyText(m.qty, preview.loser.base_unit)}</b>{" "}
                      moves to {preview.keeper.name}
                    </span>
                  ))
                )}
              </div>
            )}
            {summaryLine && (
              <p className="text-sm font-medium text-ink">{summaryLine}</p>
            )}
          </>
        )}

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${btnCls} min-h-11 flex-1`}
            disabled={!preview || busy}
            onClick={() => void confirm()}
          >
            {busy ? "Merging…" : preview ? `Merge ${preview.loser.name} into ${preview.keeper.name}` : "Merge"}
          </button>
          <button type="button" className={`${btnGhostCls} min-h-11`} onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- Movements tab ---------------- */

function MovementsTab({
  ingredients, pickerIngredients, sections, branchId, reasonChips, refreshKey, onError,
}: {
  /** All ingredients (incl. inactive) — the history FILTER keeps them:
   *  a deactivated ingredient's record must stay searchable. */
  ingredients: IngredientRow[];
  /** Active only — the record-entry picker: nothing new may be
   *  recorded against a deactivated ingredient. */
  pickerIngredients: IngredientRow[];
  /** The tenant's kitchen sections; empty where the sections
   *  surface does not exist — then no chips and no section filter
   *  render, and the ledger is exactly as it has always been. */
  sections: SectionLite[];
  branchId: string;
  reasonChips: string[];
  refreshKey: string;
  onError: (msg: string) => void;
}) {
  const [rows, setRows] = useState<MovementRow[]>([]);
  const [total, setTotal] = useState(0);
  const [fIngredient, setFIngredient] = useState("");
  const [fKind, setFKind] = useState("");
  /* Section filter (owner order, Oct 21, 2026): the ledger stays
   * chronological — this only narrows WHICH rows show, client-side
   * over the loaded window, by the ingredient's home section.
   * "" = all, "__none" = movements of untagged ingredients. */
  const [fSection, setFSection] = useState("");
  const sectionOfIngredient = useMemo(
    () => new Map(ingredients.map((i) => [i.id, i.section_id])),
    [ingredients],
  );
  const sectionById = useMemo(
    () => new Map(sections.map((s) => [s.id, s])),
    [sections],
  );
  const sectionOfMovement = useCallback(
    (m: MovementRow): SectionLite | null => {
      const sid = sectionOfIngredient.get(m.ingredient_id) ?? null;
      return sid ? (sectionById.get(sid) ?? null) : null;
    },
    [sectionOfIngredient, sectionById],
  );
  const visibleRows = useMemo(() => {
    if (!fSection) return rows;
    return rows.filter((m) => {
      const sid = sectionOfIngredient.get(m.ingredient_id) ?? null;
      return fSection === "__none" ? sid === null || !sectionById.has(sid) : sid === fSection;
    });
  }, [rows, fSection, sectionOfIngredient, sectionById]);
  // Same trading-day default as the page's main period (see above):
  // the movements filter opens on the current trading day, so stock
  // deducted by today's sales is visible on open. (Merge-time: the
  // section-wise branch's todayPkt() here adopts the line's
  // tradingDayOf midnight rule, Train 35.)
  const today = tradingDayOf(new Date());
  const [fFrom, setFFrom] = useState(today);
  const [fTo, setFTo] = useState(today);

  // manual entry state
  const [kind, setKind] = useState<string>("adjustment");
  const [ingredientId, setIngredientId] = useState("");
  const [qty, setQty] = useState("");
  /* The qty toggle's side (unit-choice rule): null = not touched
   * yet — the field then shows the selected ingredient's default
   * (kg / L side); picking another ingredient resets to its
   * default the same way. */
  const [qtyMode, setQtyMode] = useState<QtyMode | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");

  const load = useCallback(async () => {
    if (!branchId) return;
    const qs = new URLSearchParams({ branchId, from: fFrom, to: fTo, limit: "200" });
    if (fIngredient) qs.set("ingredientId", fIngredient);
    if (fKind) qs.set("kind", fKind);
    try {
      const r = await apiGet<{ movements: MovementRow[]; total: number }>(`/api/inventory/movements?${qs}`);
      setRows(r.movements);
      setTotal(r.total ?? r.movements.length);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to load movements");
    }
  }, [branchId, fIngredient, fKind, fFrom, fTo, onError]);

  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => {
    if (!ingredientId && pickerIngredients[0]) setIngredientId(pickerIngredients[0].id);
  }, [pickerIngredients, ingredientId]);

  const selIng = pickerIngredients.find((i) => i.id === ingredientId);
  const selBase = baseOf(selIng?.unit ?? "pcs");
  const selSw = selIng ? switcherIngredient(selIng) : null;
  const effQtyMode: QtyMode = qtyMode ?? (selSw ? defaultQtyMode(selSw) : "base");
  /** The typed quantity in base units, from whichever side of the
   *  toggle it was typed on — what will actually be recorded. */
  const typedQtyBase = selSw ? enteredQtyToBase(Number(qty), effQtyMode, selSw) : NaN;

  async function record(e: React.FormEvent) {
    e.preventDefault();
    if (!ingredientId) return onError("Pick an ingredient");
    if (!Number.isFinite(typedQtyBase) || typedQtyBase === 0) return onError("Enter a quantity — it cannot be 0");
    if ((kind === "adjustment" || kind === "wastage") && !note.trim()) {
      return onError(`A reason is required for a ${kind}`);
    }
    // Wastage is entered as a positive amount and stored negative.
    const qtyDelta = kind === "wastage" ? -Math.abs(typedQtyBase) : typedQtyBase;
    setBusy(true);
    try {
      await apiPost("/api/inventory/movements", {
        branchId, ingredientId, kind, qtyDelta, note: note || undefined,
      });
      setQty("");
      setNote("");
      setSavedMsg("Movement recorded — see it in the history below and in Stock.");
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to record movement");
    } finally {
      setBusy(false);
    }
  }

  const kindBadge = (k: string) => {
    const colors: Record<string, string> = {
      purchase: "bg-sky-500/15 text-sky-300",
      adjustment: "bg-amber-500/15 text-amber-300",
      wastage: "bg-red-500/15 text-red-300",
      deduction: "bg-violet-500/15 text-violet-300",
      reversal: "bg-emerald-500/15 text-emerald-300",
      count_variance: "bg-line2 text-ink2",
      transfer_out: "bg-orange-500/15 text-orange-300",
      transfer_in: "bg-teal-500/15 text-teal-300",
      production_out: "bg-fuchsia-500/15 text-fuchsia-300",
      production_in: "bg-lime-500/15 text-lime-300",
    };
    return (
      <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${colors[k] ?? "bg-raised text-muted"}`}>
        {KIND_LABELS[k] ?? k}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      <Card title="Record adjustment / wastage (reason required)">
        {pickerIngredients.length === 0 ? (
          <p className="text-sm text-muted">
            Nothing to record yet — first add the ingredients your kitchen uses
            in the Ingredients tab, then come back here to record purchases,
            adjustments and wastage.
          </p>
        ) : (
        <form onSubmit={record} className="flex flex-wrap items-end gap-3">
          <Field label="Kind">
            <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
              {MANUAL_KINDS.map((k) => (
                <option key={k} value={k}>{KIND_LABELS[k]}</option>
              ))}
            </select>
          </Field>
          <Field label="Ingredient">
            <select className={inputCls} value={ingredientId} onChange={(e) => { setIngredientId(e.target.value); setQtyMode(null); }}>
              {pickerIngredients.map((i) => (
                <option key={i.id} value={i.id}>{i.name} ({i.base_unit})</option>
              ))}
            </select>
          </Field>
          <Field label={
            kind === "wastage"
              ? "Quantity lost"
              : kind === "purchase"
                ? "Quantity bought"
                : "Quantity change — plus adds stock, minus removes it"
          }>
            {selSw ? (
              <QtyUnitInput
                ingredient={selSw}
                value={qty}
                mode={effQtyMode}
                onChange={(v, m) => { setQty(v); setQtyMode(m); }}
                placeholder={kind === "adjustment" ? "e.g. -50 or 200" : "e.g. 50"}
                required
                hideLiveLine
              />
            ) : (
              <input className={inputCls} inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 50" required />
            )}
          </Field>
          <Field label="Reason / note">
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === "purchase" ? "optional" : "required — e.g. dropped tray"} />
          </Field>
          <button type="submit" disabled={busy} className={btnCls}>
            {busy ? "Saving…" : "Record"}
          </button>
          {kind !== "purchase" && (
            <ReasonChips reasons={reasonChips} value={note} onPick={setNote} />
          )}
          {selSw && Number.isFinite(typedQtyBase) && typedQtyBase !== 0 && factorOf(selSw.unit) > 1 && (
            <p className="basis-full text-xs text-faint">
              = {trimQty(kind === "wastage" ? -Math.abs(typedQtyBase) : typedQtyBase)} {selBase} will be recorded
            </p>
          )}
        </form>
        )}
        {savedMsg && <p className="mt-2 text-sm text-emerald-300">{savedMsg}</p>}
        <p className="mt-1 text-xs text-faint">
          Sales, refunds and stock-count differences are recorded automatically
          by the system — you&apos;ll see them in the history below.
        </p>
      </Card>

      <Card title="Movement history">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <Field label="Ingredient">
            <select className={inputCls} value={fIngredient} onChange={(e) => setFIngredient(e.target.value)}>
              <option value="">All</option>
              {ingredients.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Kind">
            <select className={inputCls} value={fKind} onChange={(e) => setFKind(e.target.value)}>
              <option value="">All</option>
              {ALL_KINDS.map((k) => (
                <option key={k} value={k}>{KIND_LABELS[k]}</option>
              ))}
            </select>
          </Field>
          {sections.length > 0 && (
            <Field label="Section">
              <select className={inputCls} value={fSection} onChange={(e) => setFSection(e.target.value)}>
                <option value="">All</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
                <option value="__none">No section</option>
              </select>
            </Field>
          )}
          <Field label="From">
            <input type="date" className={inputCls} value={fFrom} onChange={(e) => setFFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <input type="date" className={inputCls} value={fTo} onChange={(e) => setFTo(e.target.value)} />
          </Field>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-inset/60">
              <tr>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Time</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Kind</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Quantity</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Value</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Note</th>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">By</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((m) => (
                <tr key={m.id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                  <td className="px-3.5 py-3 whitespace-nowrap text-muted">
                    {new Date(m.created_at).toLocaleString("en-GB")}
                  </td>
                  <td className="px-3.5 py-3 font-medium text-ink">
                    {m.ingredient_name}
                    {(() => {
                      const sec = sectionOfMovement(m);
                      if (!sec) return null;
                      const color = sectionColorFor(sec);
                      return (
                        <span
                          className="ml-2 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 align-middle text-[11px] font-medium text-ink2"
                          style={{ backgroundColor: color.tint }}
                        >
                          <span
                            aria-hidden
                            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: color.accent }}
                          />
                          {sec.name}
                        </span>
                      );
                    })()}
                  </td>
                  <td className="px-3.5 py-3 text-ink2">{kindBadge(m.kind)}</td>
                  <td className="px-3.5 py-3 tnum text-ink2">{signed(m.qty_delta)} {baseOf(m.ingredient_unit)}</td>
                  <td className="px-3.5 py-3 tnum text-ink2">{money(m.value_paisa)}</td>
                  <td className="px-3.5 py-3 text-muted">
                    {m.order_number ? `Order #${m.order_number}` : ""}
                    {m.note ? ` ${m.note}` : ""}
                  </td>
                  <td className="px-3.5 py-3 whitespace-nowrap text-muted">{m.actor_name ?? "—"}</td>
                </tr>
              ))}
              {visibleRows.length === 0 && (
                <tr><td colSpan={7} className="px-3.5 py-3 text-muted">
                  {rows.length === 0
                    ? "No stock movements in this period yet — purchases, sales, wastage and count differences will appear here."
                    : "No movements for the selected section in this period — pick another section, or All, above."}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && (
          <p className="mt-2 text-xs text-faint">
            Showing {visibleRows.length} of {total} movements
            {fSection ? " (section filter applied to the loaded rows)" : ""}
            {rows.length < total ? " — the latest ones; narrow the filters above to dig deeper." : "."}
            {" "}This record is permanent: entries are never edited or deleted,
            corrections are added as new adjustment entries.
          </p>
        )}
      </Card>
    </div>
  );
}

/* ---------------- Recipes tab ---------------- */

/** Stored recipe → editor lines, with each LOADED ingredient line's
 *  toggle side made explicit (unit-choice rule, Oct 22, 2026): the
 *  lib mapping marks only the human side (qtyMode "entry"); a loaded
 *  line without the mark is showing base-unit figures, so its side
 *  IS "base". A blank line is new — it keeps no mark and the editor
 *  renders it on the default (kg / L) side. */
function loadedEditorLines(
  recipe: RecipeRow | undefined,
  fallbackIngredientId: string,
): EditorLine[] {
  return editorLinesFromRecipe(recipe, fallbackIngredientId).map((l) =>
    l.kind === "ingredient" && !l.qtyMode && l.qty !== ""
      ? { ...l, qtyMode: "base" as QtyMode }
      : l,
  );
}

/* Inline ingredient create (owner order, Oct 23, 2026 — "jaha jaha
 * is trha shortcut ki zrurt ho"): the recipe editor's picker offers
 * "+ New ingredient…" so a missing ingredient is created right here
 * instead of abandoning the half-built recipe for the Ingredients
 * tab. Minimal fields only — name, the unit it is bought & counted
 * in, its standing rate and (optionally) its home section; pack,
 * supplier and reorder level stay editable later in Ingredients.
 * Saves through the EXISTING POST /api/inventory/ingredients (the
 * recipe editor's users — owner/supervisor — are exactly that
 * endpoint's role gate), converting the typed rate through the one
 * exact milli-paisa path the Add form uses. */
function NewIngredientDialog({
  sections, onClose, onCreated,
}: {
  sections: SectionLite[];
  onClose: () => void;
  onCreated: (ing: IngredientRow) => void;
}) {
  const [name, setName] = useState("");
  const [unit, setUnit] = useState<string>("kg");
  const [rateRs, setRateRs] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rate = Number(rateRs);
  const rateValid = rateRs.trim() !== "" && Number.isFinite(rate) && rate >= 0;
  /* The system's own conversion line, same as everywhere else:
   * what you typed per entry unit, restated per base unit
   * (Rs 640 per kg = Rs 0.64 per g). Hidden when the unit IS the
   * base unit — the figure would just repeat the input. */
  const readback = rateValid && factorOf(unit) > 1
    ? `= Rs ${Number((rateToBaseMilliPaisa(rate, factorOf(unit)) / 100000).toFixed(3))} per ${baseOf(unit)}`
    : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Name is required");
    if (!rateValid) return setError("Enter a valid rate — what you pay for this ingredient");
    setBusy(true);
    setError(null);
    try {
      const d = await apiPost<{ ingredient: IngredientRow }>("/api/inventory/ingredients", {
        name: name.trim(),
        unit,
        costRateMilliPaisa: rateToBaseMilliPaisa(rate, factorOf(unit)),
        reorderLevel: 0,
        sectionId: sectionId === "" ? null : sectionId,
        supplierId: null,
      });
      onCreated(d.ingredient);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the ingredient");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4">
        <div
          className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-panel p-5 shadow-xl sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="New ingredient"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold tracking-tight text-ink">New ingredient</h3>
              <p className="mt-0.5 text-sm text-muted">
                Added to your ingredient list and picked on this recipe line.
                Pack, supplier and reorder level can be set later in Ingredients.
              </p>
            </div>
            <DialogCloseButton onClose={onClose} />
          </div>
          <form onSubmit={save} className="mt-4 space-y-3">
            <Field label="Name">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chicken" required autoFocus />
            </Field>
            <Field label="Unit — what you buy & count this in">
              <select className={inputCls} value={unit} onChange={(e) => setUnit(e.target.value)}>
                {UNITS.map((u) => (
                  <option key={u} value={u}>{UNIT_LABELS[u]}</option>
                ))}
              </select>
            </Field>
            <Field label={`Rate — Rs per ${unit}`}>
              <input className={inputCls} inputMode="decimal" value={rateRs} onChange={(e) => setRateRs(e.target.value)} placeholder="e.g. 640" required />
              {readback && <p className="mt-1 text-xs text-muted">{readback}</p>}
            </Field>
            {sections.length > 0 && (
              <Field label="Section — where this is used most (optional)">
                <select className={inputCls} value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                  <option value="">No section</option>
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </Field>
            )}
            {error && (
              <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                {error}
              </p>
            )}
            <div className="flex gap-2 pt-1">
              <button type="submit" className={`${btnCls} min-h-11`} disabled={busy}>
                {busy ? "Adding…" : "Add ingredient"}
              </button>
              <button type="button" className={`${btnGhostCls} min-h-11`} onClick={onClose} disabled={busy}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </Modal>
  );
}

function RecipesTab({
  ingredients, allIngredients, sections, stock, coverage, jumpItemId, onJumpHandled, onGoIngredients, onIngredientCreated, onDone, onError,
}: {
  /** Active ingredients — the editor's picker. */
  ingredients: IngredientRow[];
  /** The FULL ingredient list: a saved recipe's lines can name a
   *  since-deactivated ingredient, and its section must still be
   *  found when the saved list groups recipes by section. */
  allIngredients: IngredientRow[];
  /** The tenant's kitchen sections; empty where the sections
   *  surface does not exist — the saved list then renders flat,
   *  exactly as it always has. */
  sections: SectionLite[];
  /** The page's branch stock levels — the picker's on-hand hint. */
  stock: StockLevelRow[];
  coverage: RecipeCoverage | null;
  /** Coverage click-through (Ease Pack): a dish tapped in the Recipe
   *  Coverage card's unmapped list — load it into the editor below. */
  jumpItemId: string | null;
  onJumpHandled: () => void;
  onGoIngredients: () => void;
  /** Inline ingredient create (owner order, Oct 23, 2026): a new
   * ingredient made from the editor's picker is appended to the
   * page's list so every tab sees it without a reload. */
  onIngredientCreated: (ing: IngredientRow) => void;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [items, setItems] = useState<MenuItemLite[]>([]);
  const [recipes, setRecipes] = useState<RecipeRow[]>([]);
  const [itemId, setItemId] = useState("");
  const [variantId, setVariantId] = useState<string>("");
  // Editor lines (054): an inventory ingredient line, or an "Other"
  // line — a free-text component with its own unit and optional cost.
  // Other lines count into the recipe cost but never deduct stock.
  // The type + the stored↔editor mapping live in lib/recipe-editor.ts.
  const [lines, setLines] = useState<EditorLine[]>([]);
  const [recipeDetails, setRecipeDetails] = useState<CustomDetail[]>([]);
  const [busy, setBusy] = useState(false);
  const loadedFor = useRef("");
  const editorCardRef = useRef<HTMLDivElement>(null);
  /* Accordion state for the saved list's section groups —
   * remembered per device, open by default (see SectionBox). */
  const recipeBoxes = useCollapseSet("recipes");
  /* Saved-list search (owner order, Oct 21, 2026): filters the
   * list only — the editor above is never touched by it. */
  const [recipeSearch, setRecipeSearch] = useState("");
  /* Inline ingredient create (owner order, Oct 23, 2026): the
   * editor line whose picker asked for a new ingredient; the
   * dialog creates it and the line picks it up, editor untouched. */
  const [newIngLine, setNewIngLine] = useState<number | null>(null);

  /* Copy / scale (Train 42, gap G14): copy another dish's recipe
   * into THIS editor, optionally scaled (×0.5 for a Half portion).
   * The copy lands in the editor for review — Save is what writes,
   * so a copy can never silently overwrite anything. When the
   * editor already holds lines, the first Apply arms and the
   * second replaces (the armed pattern the train series uses for
   * destructive-leaning actions). */
  const [copySourceId, setCopySourceId] = useState("");
  const [copyFactor, setCopyFactor] = useState("1");
  const [copyArmed, setCopyArmed] = useState(false);
  const [copyNote, setCopyNote] = useState<string | null>(null);

  function applyCopy() {
    const source = recipes.find((r) => r.id === copySourceId);
    if (!source) {
      setCopyNote("Pick the recipe to copy from first.");
      return;
    }
    const factor = Number(copyFactor);
    if (!Number.isFinite(factor) || factor <= 0) {
      setCopyNote("Enter a scale above 0 — 1 copies exactly, 0.5 makes a half portion, 2 doubles.");
      return;
    }
    // "The editor already has lines" means lines worth losing: a
    // quantity typed or loaded (a saved recipe's lines all carry
    // one), or an Other line with a name. The resting blank line
    // the editor opens with carries NO quantity — and its
    // pre-picked ingredient does not make it content.
    const hasLines = lines.some(
      (l) => l.qty.trim() !== "" || (l.kind === "other" && l.name.trim() !== ""),
    );
    if (hasLines && !copyArmed) {
      setCopyArmed(true);
      setCopyNote(
        "This editor already has lines — press “Copy into editor” again to replace them with the copied recipe. Nothing is saved until you press Save recipe.",
      );
      return;
    }
    const { lines: copied, droppedZero } = copiedEditorLines(
      source,
      factor,
      ingredients[0]?.id ?? "",
    );
    setLines(copied);
    setCopyArmed(false);
    const sourceLabel = `${source.item_name}${source.variant_name ? ` — ${source.variant_name}` : ""}`;
    setCopyNote(
      `Copied ${copied.filter((l) => l.kind === "other" || l.ingredientId !== "").length} lines from ${sourceLabel} at ×${factor} — check them below, then press Save recipe.` +
        (droppedZero.length > 0
          ? ` Left out (scaled to less than the smallest storable quantity): ${droppedZero.join(", ")}.`
          : ""),
    );
  }

  const load = useCallback(async () => {
    const [it, rc] = await Promise.all([
      apiGet<{ items: MenuItemLite[] }>("/api/menu/items"),
      apiGet<{ recipes: RecipeRow[] }>("/api/inventory/recipes"),
    ]);
    setItems(it.items);
    setRecipes(rc.recipes);
  }, []);

  /** The ingredient line picker's options (Train 39): the shared
   *  searchable picker — section dot + name + the branch's on-hand
   *  figure, replacing the 111-name native select. */
  const pickerOptions = useMemo<IngredientPickerOption[]>(() => {
    const stockById = new Map(stock.map((s) => [s.ingredient_id, s.stock_qty]));
    return ingredients.map((i) => ({
      id: i.id,
      name: i.name,
      // Urdu name carried for SEARCH only (079, G13): the recipe
      // editor is an owner/manager surface, so it does not render
      // the Urdu sub-line the staff surfaces show.
      nameUr: i.name_ur,
      unit: i.unit,
      sectionId: i.section_id,
      sectionName: sections.find((s) => s.id === i.section_id)?.name ?? null,
      stockQty: stockById.get(i.id) ?? null,
    }));
  }, [ingredients, sections, stock]);

  useEffect(() => {
    load().catch((e) => onError(e instanceof Error ? e.message : "Failed to load recipes"));
  }, [load, onError, coverage]);

  // When the item/variant changes, prefill the editor from the saved recipe.
  useEffect(() => {
    const key = `${itemId}|${variantId}`;
    if (!itemId || loadedFor.current === key) return;
    loadedFor.current = key;
    const existing = findRecipeForScope(recipes, itemId, variantId);
    setLines(loadedEditorLines(existing, ingredients[0]?.id ?? ""));
    setRecipeDetails(editorDetailsFromRecipe(existing));
  }, [itemId, variantId, recipes, ingredients]);

  // Coverage click-through (Ease Pack): a dish name tapped in the
  // coverage card arrives as jumpItemId — load that dish into the
  // editor exactly the way editRecipe loads a saved one, and take
  // the owner up to the editor. Waits for the menu items to land
  // (the tab mounts fresh on the jump, its load is async).
  useEffect(() => {
    if (!jumpItemId) return;
    const item = items.find((i) => i.id === jumpItemId);
    if (!item) return;
    const existing = findRecipeForScope(recipes, jumpItemId, "");
    loadedFor.current = `${jumpItemId}|`;
    setItemId(jumpItemId);
    setVariantId("");
    setLines(loadedEditorLines(existing, ingredients[0]?.id ?? ""));
    setRecipeDetails(editorDetailsFromRecipe(existing));
    editorCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    onJumpHandled();
  }, [jumpItemId, items, recipes, ingredients, onJumpHandled]);

  const selectedItem = items.find((i) => i.id === itemId);

  /** The recipe already saved for the scope in the editor, if any —
   *  its presence is what makes the save an UPDATE (the recipes PUT
   *  upserts on item + scope) and labels the button accordingly. */
  const existingForScope = itemId
    ? findRecipeForScope(recipes, itemId, variantId)
    : undefined;

  /** Saved list → Edit: load that exact recipe — its item, its scope
   *  (base or the variant), every line and detail — into the editor
   *  and take the owner up to it. */
  function editRecipe(r: RecipeRow) {
    loadedFor.current = `${r.menu_item_id}|${r.variant_id ?? ""}`;
    setItemId(r.menu_item_id);
    setVariantId(r.variant_id ?? "");
    setLines(loadedEditorLines(r, ingredients[0]?.id ?? ""));
    setRecipeDetails(editorDetailsFromRecipe(r));
    editorCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** Live per-line cost in paisa (054): ingredient lines at the
   *  ingredient's CURRENT exact milli-paisa rate (070 — a rate
   *  changed in the Ingredients tab is already this figure, at full
   *  precision: costs are derived from the ingredients, never stored
   *  on the recipe), Other lines at their typed cost. The running
   *  total below is what the owner watches while building the
   *  recipe — it updates with every keystroke, before anything
   *  saves. */
  const costMilliByIngredientId = useMemo(
    () => new Map(ingredients.map((i) => [i.id, i.cost_rate_milli_paisa])),
    [ingredients],
  );
  /* The lines' unit-switcher views — the cost seam converts each
   * line's typed quantity to base units through these, so 0.1 kg
   * and 100 g cost identically (lib/recipe-editor.ts). */
  const switcherByIngredientId = useMemo(
    () => new Map(ingredients.map((i) => [i.id, switcherIngredient(i)])),
    [ingredients],
  );
  function lineCostPaisa(l: EditorLine): number {
    return editorLineCostPaisa(l, costMilliByIngredientId, switcherByIngredientId);
  }
  const liveCostPaisa = editorCostPaisa(lines, costMilliByIngredientId, switcherByIngredientId);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const parsed: unknown[] = [];
    for (const l of lines) {
      const qty = Number(l.qty);
      if (l.kind === "ingredient") {
        if (!l.ingredientId || l.qty === "") continue;
        if (!Number.isFinite(qty) || qty <= 0) return onError("Every line needs an amount above 0");
        /* Typed on whichever side of the line's toggle — stored
         * qty_per_unit is always base units, exactly as before. */
        const sw = switcherByIngredientId.get(l.ingredientId);
        const qtyPerUnit = sw && l.qtyMode ? enteredQtyToBase(qty, l.qtyMode, sw) : qty;
        parsed.push({ ingredientId: l.ingredientId, qtyPerUnit });
      } else {
        if (!l.name.trim() && l.qty === "" && !l.unit.trim()) continue;
        if (!l.name.trim()) return onError("Every Other item needs a name — or remove that line");
        if (!l.unit.trim()) return onError(`"${l.name.trim()}": pick or type a unit`);
        if (!Number.isFinite(qty) || qty <= 0) return onError(`"${l.name.trim()}": amount must be above 0`);
        const rs = l.costRupees === "" ? 0 : Number(l.costRupees);
        if (!Number.isFinite(rs) || rs < 0) return onError(`"${l.name.trim()}": cost must be 0 or more`);
        parsed.push({
          kind: "other",
          name: l.name.trim(),
          qtyPerUnit: qty,
          unit: l.unit.trim(),
          costPerUnitPaisa: Math.round(rs * 100),
        });
      }
    }
    if (parsed.length === 0) return onError("Add at least one recipe line");
    if (recipeDetails.some((d) => !d.label.trim())) {
      return onError("Every custom detail needs a name — or remove that row.");
    }
    setBusy(true);
    try {
      const updating = !!existingForScope;
      const message =
        `Recipe ${updating ? "updated" : "saved"} for ${selectedItem?.name ?? "item"}${variantId ? " (variant)" : ""}.`;
      await apiPut("/api/inventory/recipes", {
        itemId,
        variantId: variantId || null,
        lines: parsed,
        customDetails: recipeDetails
          .filter((d) => d.label.trim())
          .map((d) => ({ label: d.label.trim(), value: d.value.trim() })),
      });
      // A proper ending (the sibling editors do the same — the
      // ingredient form resets, the production editor resetEditor()s):
      // return the editor to its resting state instead of leaving it
      // loaded with the just-saved recipe. Without this reset the
      // prefill effect above re-loads the saved recipe from the
      // refreshed list (loadedFor was just cleared), so the form
      // looked stuck on the recipe until a full page refresh. The
      // refreshed Saved recipes list below shows the new figures in
      // place; the parent notice confirms — scroll to it so the
      // confirmation is actually seen (it renders at the page top,
      // far above this editor). A failed save never reaches here:
      // the catch leaves the editor exactly as it was.
      loadedFor.current = "";
      setItemId("");
      setVariantId("");
      setLines([]);
      setRecipeDetails([]);
      await load();
      await onDone(message);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      onError(err instanceof Error ? err.message : "Recipe save failed");
    } finally {
      setBusy(false);
    }
  }

  async function removeRecipe(r: RecipeRow) {
    // Is the recipe being deleted the one loaded in the editor?
    // Capture before the delete — after load() the scope lookup no
    // longer finds it.
    const wasInEditor = !!existingForScope && existingForScope.id === r.id;
    try {
      await apiDelete(`/api/inventory/recipes/${r.id}`);
      loadedFor.current = "";
      if (wasInEditor) {
        // Same proper ending as save(): return the editor to its
        // resting state. Without this reset the prefill effect
        // re-runs for the still-selected item (loadedFor was just
        // cleared) and, finding no recipe, refills the editor with
        // one blank line — the form looked stuck half-open on a
        // recipe that no longer exists.
        setItemId("");
        setVariantId("");
        setLines([]);
        setRecipeDetails([]);
      }
      await load();
      await onDone(`Recipe removed for ${r.item_name}${r.variant_name ? ` (${r.variant_name})` : ""} — the item now has no recipe.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  /* Saved recipes grouped by section (owner order, Oct 21, 2026):
   * a recipe's home is the DOMINANT section of its ingredient
   * lines (lib/recipe-sections.ts — plurality of stock lines,
   * ties toward the largest-quantity line; Other lines never
   * count). A recipe with no sectioned line groups under
   * "No section", last. Display only — recipes, lines and costs
   * are untouched. */
  const recipeGroups = useMemo(() => {
    if (sections.length === 0) return [];
    const homeOf = new Map(allIngredients.map((i) => [i.id, i.section_id]));
    return groupRowsBySection(recipes, sections, (r) =>
      dominantSectionId(r.lines, (ingredientId) => homeOf.get(ingredientId) ?? null),
    );
  }, [recipes, sections, allIngredients]);

  /* Search composition (owner order, Oct 21, 2026): while a term
   * is active the list shows only matches — computed from the
   * loaded recipes, no extra fetch. Groups with no match drop
   * out entirely (groupRowsBySection only emits groups holding
   * rows) and the boxes render EXPANDED regardless of the
   * persisted accordion state, so a match can never hide inside
   * a collapsed box; the persisted state itself is never written
   * while searching, so clearing the term restores the boxes
   * exactly as they were. */
  const searchingRecipes = recipeSearch.trim() !== "";
  const visibleRecipes = useMemo(
    () => (searchingRecipes ? recipes.filter((r) => recipeMatchesSearch(r, recipeSearch)) : recipes),
    [recipes, recipeSearch, searchingRecipes],
  );
  const visibleRecipeGroups = useMemo(() => {
    if (sections.length === 0) return [];
    const homeOf = new Map(allIngredients.map((i) => [i.id, i.section_id]));
    return groupRowsBySection(visibleRecipes, sections, (r) =>
      dominantSectionId(r.lines, (ingredientId) => homeOf.get(ingredientId) ?? null),
    );
  }, [visibleRecipes, sections, allIngredients]);
  const recipeGroupTotals = useMemo(
    () => new Map(recipeGroups.map((g) => [g.key, g.rows.length])),
    [recipeGroups],
  );

  /** One saved-recipe row — the flat list's own rendering; the
   *  section groups render through the same path. */
  function savedRecipeRow(r: RecipeRow) {
    return (
      <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
        <span>
          <strong className="text-ink">{r.item_name}</strong>
          {r.variant_name && <span className="text-muted"> — {r.variant_name} (override)</span>}
          <span className="ml-2 tnum text-ink2">
            Cost {money(r.total_cost_paisa ?? 0)} / serving
          </span>
          <span className="block text-muted">
            {r.lines
              .map((l) =>
                l.kind === "other"
                  ? `${l.custom_name} ${l.qty_per_unit} ${l.custom_unit} (Other)`
                  : `${l.ingredient_name} ${fmtQty(l.qty_per_unit, l.unit ?? "pcs")}`,
              )
              .join(" · ") || "no lines"}
          </span>
          {(r.custom_details ?? []).map((d) => (
            <span key={d.label} className="block text-xs text-faint">
              {d.label}: {d.value}
            </span>
          ))}
        </span>
        <span className="flex shrink-0 gap-3">
          <button type="button" className={`${TOUCH} text-emerald-300 underline`} onClick={() => editRecipe(r)}>
            Edit
          </button>
          <button type="button" className={`${TOUCH} text-red-400 underline`} onClick={() => void removeRecipe(r)}>
            Delete
          </button>
        </span>
      </li>
    );
  }

  return (
    <div className="space-y-4">
      <Card title="Recipe coverage — menu items ready to deduct stock automatically">
        {coverage ? (
          <div>
            <p className="tnum text-3xl font-bold text-ink">{coverage.coverage_percent}%</p>
            <p className="text-sm text-muted">
              {coverage.mapped_items} of {coverage.total_items} active items have a recipe
              {coverage.variant_recipes > 0 ? `, plus ${coverage.variant_recipes} variant override(s)` : ""}.
            </p>
            {coverage.unmapped_items.length > 0 ? (
              <p className="mt-2 text-sm text-red-300">
                Not mapped yet — these items sell WITHOUT deducting stock (their
                orders are flagged so you can see it):{" "}
                <strong>{coverage.unmapped_items.map((u) => u.name).join(", ")}</strong>
              </p>
            ) : (
              <p className="mt-2 text-sm text-emerald-300">Every active item is mapped. 🎉</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted">Loading…</p>
        )}
      </Card>

      <div ref={editorCardRef} className="scroll-mt-4">
      <Card title="Recipe editor — how much of each ingredient ONE serving uses">
        {ingredients.length === 0 ? (
          <EmptyState
            icon="📋"
            title="Recipes need ingredients first"
            action={
              <button type="button" className={btnCls} onClick={onGoIngredients}>
                Add ingredients →
              </button>
            }
          >
            A recipe is built from ingredients — chicken, buns, oil. Add them
            first, then come back and say what ONE serving of each dish uses.
          </EmptyState>
        ) : (
        <form onSubmit={save} className="space-y-3">
          <div className="flex flex-wrap gap-3">
            <Field label="Menu item">
              <select
                className={inputCls}
                value={itemId}
                onChange={(e) => { setItemId(e.target.value); setVariantId(""); }}
              >
                <option value="">— pick an item —</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Recipe for">
              <select className={inputCls} value={variantId} onChange={(e) => setVariantId(e.target.value)}>
                <option value="">Base recipe (all variants)</option>
                {(selectedItem?.variants ?? []).map((v) => (
                  <option key={v.id} value={v.id}>{v.name} — override</option>
                ))}
              </select>
            </Field>
          </div>
          {itemId && (
            <>
              {/* Copy / scale (Train 42, gap G14): start this dish
                * from another dish's recipe — the classic case is a
                * Half portion at ×0.5. The lines land in the editor
                * below for review; only Save writes them. */}
              <div className="rounded-xl border border-dashed border-line bg-panel2 px-3.5 py-3">
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Copy a recipe from">
                    <select
                      className={inputCls}
                      value={copySourceId}
                      onChange={(e) => { setCopySourceId(e.target.value); setCopyArmed(false); }}
                    >
                      <option value="">— pick a saved recipe —</option>
                      {recipes
                        .filter((r) => !(r.menu_item_id === itemId && (r.variant_id ?? "") === variantId))
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.item_name}{r.variant_name ? ` — ${r.variant_name}` : ""}
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Field label="Scale">
                    <input
                      className={`${inputCls} w-24`}
                      inputMode="decimal"
                      value={copyFactor}
                      onChange={(e) => { setCopyFactor(e.target.value); setCopyArmed(false); }}
                      placeholder="1"
                    />
                  </Field>
                  <button type="button" className={btnGhostCls} onClick={applyCopy}>
                    {copyArmed ? "Press again to replace the lines" : "Copy into editor"}
                  </button>
                </div>
                <p className="mt-1.5 text-xs text-faint">
                  Scale 1 copies the recipe exactly, 0.5 makes a half portion, 2 doubles it.
                  The copied lines appear below for checking — nothing is saved until you
                  press Save recipe.
                </p>
                {copyNote && <p className="mt-1.5 text-sm text-ink2">{copyNote}</p>}
              </div>
              <div className="space-y-2">
                {lines.map((l, idx) => {
                  if (l.kind === "other") {
                    return (
                      <div key={idx} className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-inset/40 px-3 py-2">
                        <span className="mb-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-xs font-semibold text-amber-300">
                          Other
                        </span>
                        <Field label="Item name (not in stock)">
                          <input
                            className={inputCls}
                            value={l.name}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, name: e.target.value };
                              setLines(next);
                            }}
                            placeholder="e.g. Gas / charcoal share"
                          />
                        </Field>
                        <Field label="Per serving">
                          <input
                            className={inputCls}
                            inputMode="decimal"
                            value={l.qty}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, qty: e.target.value };
                              setLines(next);
                            }}
                            placeholder="e.g. 1"
                          />
                        </Field>
                        <Field label="Unit">
                          <OtherSelect
                            value={l.unit}
                            onChange={(v) => {
                              const next = [...lines];
                              /* When the unit names a weighed / measured
                               * unit on both sides (g ↔ kg, ml ↔ L), the
                               * Unit pick IS the line's toggle: the amount
                               * and the per-unit cost convert together, so
                               * the line describes exactly what it
                               * described before — in the other unit. Any
                               * other unit word simply replaces the label,
                               * as it always has. */
                              const oldSw = otherLineSwitcher(l.unit);
                              const newSw = otherLineSwitcher(v);
                              let qty = l.qty;
                              let costRupees = l.costRupees;
                              if (oldSw && newSw && oldSw.unit === newSw.unit) {
                                const oldMode = otherLineQtyMode(l.unit) ?? "base";
                                const newMode = otherLineQtyMode(v) ?? "base";
                                const q = Number(l.qty);
                                if (Number.isFinite(q) && l.qty.trim() !== "") {
                                  qty = trimQty(baseQtyToEntered(enteredQtyToBase(q, oldMode, oldSw), newMode, newSw));
                                }
                                const rs = Number(l.costRupees);
                                if (Number.isFinite(rs) && l.costRupees.trim() !== "") {
                                  const perOld = oldMode === "entry" ? factorOf(oldSw.unit) : 1;
                                  const perNew = newMode === "entry" ? factorOf(newSw.unit) : 1;
                                  costRupees = trimQty((rs * perNew) / perOld);
                                }
                              }
                              next[idx] = { ...l, unit: v, qty, costRupees };
                              setLines(next);
                            }}
                            options={CUSTOM_UNIT_PRESETS}
                            otherPlaceholder="Type your own unit"
                          />
                        </Field>
                        <Field label="Cost — Rs per unit (optional)">
                          <input
                            className={inputCls}
                            inputMode="decimal"
                            value={l.costRupees}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, costRupees: e.target.value };
                              setLines(next);
                            }}
                            placeholder="0"
                          />
                        </Field>
                        <span className="mb-1 text-sm text-ink2">
                          <span className="tnum">= {money(lineCostPaisa(l))}</span>
                          {(() => {
                            const osw = otherLineSwitcher(l.unit);
                            const omode = otherLineQtyMode(l.unit);
                            const oq = Number(l.qty);
                            if (!osw || omode !== "entry" || !Number.isFinite(oq) || oq <= 0) return null;
                            return (
                              <span className="block text-xs text-faint">
                                = {trimQty(enteredQtyToBase(oq, "entry", osw))} {baseOf(osw.unit)}
                              </span>
                            );
                          })()}
                        </span>
                        <button
                          type="button"
                          className="mb-1 text-red-400 underline"
                          onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                        >
                          Remove
                        </button>
                      </div>
                    );
                  }
                  const ing = ingredients.find((i) => i.id === l.ingredientId);
                  const rsw = ing ? switcherIngredient(ing) : null;
                  /* A line with no explicit side is new (loaded lines
                   * are normalized by loadedEditorLines) — it opens
                   * on the default kg / L side like every fresh line. */
                  const rmode: QtyMode = l.qtyMode ?? (rsw ? defaultQtyMode(rsw) : "base");
                  const rBase = rsw ? enteredQtyToBase(Number(l.qty), rmode, rsw) : NaN;
                  const rEquiv = rsw && ing && factorOf(rsw.unit) > 1 && Number.isFinite(rBase) && rBase > 0
                    ? rmode === "entry"
                      ? `${trimQty(rBase)} ${baseOf(ing.unit)}`
                      : `${trimQty(baseQtyToEntered(rBase, "entry", rsw))} ${rsw.unit}`
                    : null;
                  return (
                    <div key={idx} className="flex flex-wrap items-end gap-2">
                      <Field label="Ingredient">
                        <IngredientPicker
                          options={pickerOptions}
                          value={l.ingredientId}
                          onCreateNew={() => setNewIngLine(idx)}
                          onChange={(id) => {
                            const next = [...lines];
                            const ni = ingredients.find((i) => i.id === id);
                            next[idx] = {
                              ...l,
                              ingredientId: id,
                              qtyMode: ni ? defaultQtyMode(switcherIngredient(ni)) : l.qtyMode,
                            };
                            setLines(next);
                          }}
                        />
                      </Field>
                      <Field label="Per serving">
                        {rsw ? (
                          <QtyUnitInput
                            ingredient={rsw}
                            value={l.qty}
                            mode={rmode}
                            onChange={(v, m) => {
                              const next = [...lines];
                              next[idx] = { ...l, qty: v, qtyMode: m };
                              setLines(next);
                            }}
                            placeholder="e.g. 150"
                          />
                        ) : (
                          <input
                            className={inputCls}
                            inputMode="decimal"
                            value={l.qty}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, qty: e.target.value };
                              setLines(next);
                            }}
                            placeholder="e.g. 150"
                          />
                        )}
                      </Field>
                      <span className="mb-1 text-sm text-ink2">
                        <span className="tnum">= {money(lineCostPaisa(l))}</span>
                        {rEquiv && <span className="block text-xs text-faint">= {rEquiv}</span>}
                      </span>
                      <button
                        type="button"
                        className="mb-1 text-red-400 underline"
                        onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                  );
                })}
              </div>
              <p className="text-base font-semibold text-ink">
                Recipe cost per serving: <span className="tnum">{money(liveCostPaisa)}</span>
                <span className="ml-2 text-xs font-normal text-faint">
                  updates as you type — Other items count into cost but never deduct stock
                </span>
              </p>
              <div className="border-t border-line pt-3">
                <CustomDetailsEditor details={recipeDetails} onChange={setRecipeDetails} />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines([...lines, { kind: "ingredient", ingredientId: ingredients[0]?.id ?? "", qty: "" }])}
                >
                  + Add line
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => setLines([...lines, { kind: "other", name: "", qty: "", unit: "", costRupees: "" }])}
                >
                  + Add Other item
                </button>
                <button type="submit" disabled={busy} className={btnCls}>
                  {busy ? "Saving…" : existingForScope ? "Update recipe" : "Save recipe"}
                </button>
              </div>
              <p className="text-xs text-faint">
                A size-specific recipe replaces the standard one for that size
                only. Deals use each item&apos;s own recipe. An “Other” item is
                anything a serving uses that is not tracked as stock — a
                bought-in component, packaging, a gas share.
              </p>
            </>
          )}
        </form>
        )}
      </Card>
      </div>

      <Card title="Saved recipes">
        {recipes.length === 0 ? (
          <EmptyState icon="👨‍🍳" title="No recipes yet">
            A recipe tells the system what ONE serving uses — e.g. one Zinger
            Burger uses 110 g chicken and 1 bun. Pick a menu item in the editor
            above, add its ingredients, and every sale will deduct stock
            automatically from then on.
          </EmptyState>
        ) : (
          <div className="space-y-3">
            {/* Saved-list search (owner order, Oct 21, 2026): the
                term matches the dish name or ANY line name — stock
                lines and Other lines both count. Client-side over
                the loaded list; the editor above is a separate
                control and is never filtered. */}
            <div>
              <label className="block text-sm font-medium text-ink2" htmlFor="saved-recipe-search">
                Search recipes
              </label>
              <div className="relative max-w-md">
                <input
                  id="saved-recipe-search"
                  type="text"
                  className={`${inputCls} pr-10`}
                  placeholder="Search recipes or ingredients…"
                  value={recipeSearch}
                  onChange={(e) => setRecipeSearch(e.target.value)}
                />
                {recipeSearch !== "" && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setRecipeSearch("")}
                    className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted transition hover:bg-panel2 hover:text-ink"
                  >
                    ✕
                  </button>
                )}
              </div>
              {searchingRecipes && (
                <p className="mt-1 text-sm text-muted" role="status">
                  {visibleRecipes.length} of {recipes.length}{" "}
                  {recipes.length === 1 ? "recipe" : "recipes"}
                </p>
              )}
            </div>
            {searchingRecipes && visibleRecipes.length === 0 ? (
              /* A failed search is not an empty book — never the
                 "No recipes yet" copy here. */
              <p className="py-4 text-sm text-muted">
                No recipes match &ldquo;{recipeSearch.trim()}&rdquo;.
              </p>
            ) : sections.length === 0 ? (
              /* No sections surface for this tenant — the flat
                 list, exactly as it has always been (the search
                 above still filters it). */
              <ul className="space-y-2 text-sm">
                {visibleRecipes.map(savedRecipeRow)}
              </ul>
            ) : (
              /* Grouped by each recipe's dominant section — one
                 collapsible box per section that actually has
                 recipes, the section-less under "No section",
                 last. While searching, only groups with matches
                 render, forced open, with "n of total" counts. */
              <div className="space-y-4">
                {!searchingRecipes && (
                  <CollapseAllRow
                    onCollapseAll={() => recipeBoxes.setAll(recipeGroups.map((g) => g.key), false)}
                    onExpandAll={() => recipeBoxes.setAll(recipeGroups.map((g) => g.key), true)}
                  />
                )}
                {visibleRecipeGroups.map((g) => {
                  const total = recipeGroupTotals.get(g.key) ?? g.rows.length;
                  return (
                    <SectionBox
                      key={g.key}
                      name={g.name}
                      sectionId={g.sectionId}
                      dashed={g.sectionId === null}
                      open={searchingRecipes ? true : recipeBoxes.isOpen(g.key)}
                      onToggle={() => recipeBoxes.toggle(g.key)}
                      meta={
                        searchingRecipes ? (
                          <>
                            {g.rows.length} of {total}{" "}
                            {total === 1 ? "recipe" : "recipes"}
                          </>
                        ) : (
                          <>
                            {g.rows.length} {g.rows.length === 1 ? "recipe" : "recipes"}
                          </>
                        )
                      }
                    >
                      <ul className="space-y-2 px-4 py-3 text-sm">
                        {g.rows.map(savedRecipeRow)}
                      </ul>
                    </SectionBox>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </Card>
      {newIngLine !== null && (
        <NewIngredientDialog
          sections={sections}
          onClose={() => setNewIngLine(null)}
          onCreated={(ing) => {
            onIngredientCreated(ing);
            setLines((prev) => {
              const next = [...prev];
              const l = next[newIngLine];
              if (l && l.kind === "ingredient") {
                next[newIngLine] = {
                  ...l,
                  ingredientId: ing.id,
                  qtyMode: defaultQtyMode(switcherIngredient(ing)),
                };
              }
              return next;
            });
            setNewIngLine(null);
            void onDone(`Ingredient added: ${ing.name} — it is picked on this line. Add its pack, supplier or reorder level any time in Ingredients.`);
          }}
        />
      )}
    </div>
  );
}

/* ---------------- Counts tab ---------------- */

function CountsTab({
  branchId, sections, variance, periodLabel, onDone, onError,
}: {
  branchId: string;
  sections: SectionLite[];
  variance: VarianceSummaryRow | null;
  periodLabel: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [counts, setCounts] = useState<StockCountListRow[]>([]);
  const [detail, setDetail] = useState<StockCountDetail | null>(null);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [countedModes, setCountedModes] = useState<Record<string, QtyMode>>({});
  const [note, setNote] = useState("");
  /* Train 43 (G12): scope for the NEXT count — "" = all sections. */
  const [scope, setScope] = useState("");
  const [showSheet, setShowSheet] = useState(false);
  const [sheetSystemQty, setSheetSystemQty] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadCounts = useCallback(async () => {
    if (!branchId) return;
    const r = await apiGet<{ counts: StockCountListRow[] }>(
      `/api/inventory/counts?branchId=${branchId}`,
    );
    setCounts(r.counts);
  }, [branchId]);

  useEffect(() => {
    loadCounts().catch((e) => onError(e instanceof Error ? e.message : "Failed to load counts"));
  }, [loadCounts, onError]);

  async function openCount() {
    setBusy(true);
    try {
      const r = await apiPost<{ count: StockCountListRow }>("/api/inventory/counts", {
        branchId, note: note || undefined, sectionId: scope || undefined,
      });
      setNote("");
      await loadCounts();
      await openDetail(r.count.id);
      await onDone("Stock count opened — enter the counted quantities.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not open count");
    } finally {
      setBusy(false);
    }
  }

  async function openDetail(id: string) {
    try {
      const d = await apiGet<StockCountDetail>(`/api/inventory/counts/${id}`);
      setDetail(d);
      setShowSheet(false);
      const init: Record<string, string> = {};
      const modes: Record<string, QtyMode> = {};
      for (const l of d.lines) {
        const sw = switcherIngredient({ unit: l.unit, base_unit: l.base_unit });
        /* Saved counted figures open on their cleaner side (unit-
         * choice rule); uncounted lines open on the kg / L side. */
        const mode = l.counted_qty !== null ? prefillQtyMode(l.counted_qty, sw) : defaultQtyMode(sw);
        modes[l.ingredient_id] = mode;
        if (l.counted_qty !== null) {
          init[l.ingredient_id] = trimQty(baseQtyToEntered(l.counted_qty, mode, sw));
        }
      }
      setCounted(init);
      setCountedModes(modes);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to open count");
    }
  }

  async function saveCounted() {
    if (!detail) return;
    setBusy(true);
    try {
      const lines = detail.lines.map((l) => {
        const raw = counted[l.ingredient_id];
        if (raw === undefined || raw === "") {
          return { ingredientId: l.ingredient_id, countedQty: null };
        }
        const sw = switcherIngredient({ unit: l.unit, base_unit: l.base_unit });
        return {
          ingredientId: l.ingredient_id,
          countedQty: enteredQtyToBase(Number(raw), countedModes[l.ingredient_id] ?? defaultQtyMode(sw), sw),
        };
      });
      if (lines.some((l) => l.countedQty !== null && (!Number.isFinite(l.countedQty) || l.countedQty < 0))) {
        return onError("Counted quantities must be 0 or more");
      }
      const d = await apiPut<StockCountDetail>(`/api/inventory/counts/${detail.count.id}`, {
        lines,
      });
      setDetail(d);
      await onDone("Counted quantities saved.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function closeCount() {
    if (!detail) return;
    setBusy(true);
    try {
      const d = await apiPost<StockCountDetail>(`/api/inventory/counts/${detail.count.id}/close`, {});
      setDetail(d);
      await loadCounts();
      await onDone(
        `Count closed. Total variance ${money(d.total_variance_value_paisa ?? 0)} — stock now matches the shelf.`,
      );
    } catch (e) {
      onError(e instanceof Error ? e.message : "Close failed");
    } finally {
      setBusy(false);
    }
  }

  const isOpen = detail?.count.status === "open";

  return (
    <div className="space-y-4">
      <Card title="Physical stock counts">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Note for a new count (optional)">
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Month-end count" />
          </Field>
          {sections.length > 0 && (
            <Field label="Count scope">
              <select className={inputCls} value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">All sections</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} only</option>
                ))}
              </select>
            </Field>
          )}
          <button type="button" disabled={busy || !branchId} onClick={() => void openCount()} className={btnCls}>
            Open new count
          </button>
        </div>
        <p className="mt-2 text-xs text-faint">
          One count at a time per branch and scope — two different sections
          can count at once. When you close a count, stock is
          corrected to match what you counted — nothing stays half-done.
        </p>
        {counts.length === 0 && (
          <p className="mt-2 text-sm text-muted">
            No stock counts yet — open your first count to check the shelf
            against the system, e.g. at month-end.
          </p>
        )}
        {counts.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm">
            {counts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-1.5">
                <span>
                  <strong className="text-ink">{new Date(c.created_at).toLocaleString("en-GB")}</strong>{" "}
                  <span className={c.status === "open" ? "text-amber-600" : "text-emerald-300"}>{c.status}</span>
                  <span className="text-muted">
                    {" "}· {c.section_name ?? "All sections"} · counted {c.counted_lines}/{c.total_lines}
                    {c.status === "closed" && ` · variance ${money(c.total_variance_value_paisa ?? 0)}`}
                    {c.note ? ` · ${c.note}` : ""}
                  </span>
                </span>
                <button type="button" className="text-emerald-300 underline" onClick={() => void openDetail(c.id)}>
                  {c.status === "open" ? "Continue" : "View variance"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {detail && (
        <Card title={isOpen ? "Count in progress — “Expected” is what the system thinks you have" : "Variance report for this count"}>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted">
              Scope: <strong className="text-ink">{detail.count.section_name ?? "All sections"}</strong>
            </span>
            <button type="button" className={btnGhostCls} onClick={() => setShowSheet((v) => !v)}>
              {showSheet ? "Hide count sheet" : "Print count sheet"}
            </button>
            {showSheet && (
              <label className="flex items-center gap-2 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={sheetSystemQty}
                  onChange={(e) => setSheetSystemQty(e.target.checked)}
                />
                Include system quantities (turn off for a blind count)
              </label>
            )}
          </div>
          {showSheet && (
            <div className="mb-3">
              <CountSheet
                branchName={detail.count.branch_name}
                sectionName={detail.count.section_name}
                openedAt={detail.count.created_at ?? null}
                lines={detail.lines.map((l) => ({
                  ingredient_name: l.ingredient_name,
                  unit: l.unit,
                  base_unit: l.base_unit,
                  expected_qty: l.expected_qty,
                }))}
                showSystemQty={sheetSystemQty}
                onClose={() => setShowSheet(false)}
              />
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Expected</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Counted</th>
                  {!isOpen && <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Variance</th>}
                  {!isOpen && <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Variance value</th>}
                </tr>
              </thead>
              <tbody>
                {detail.lines.map((l) => {
                  const lsw = switcherIngredient({ unit: l.unit, base_unit: l.base_unit });
                  const lmode = countedModes[l.ingredient_id] ?? defaultQtyMode(lsw);
                  const lraw = counted[l.ingredient_id] ?? "";
                  const lbase = enteredQtyToBase(Number(lraw), lmode, lsw);
                  const showBaseHint = isOpen && lraw.trim() !== "" && Number.isFinite(lbase) && lmode === "entry" && factorOf(lsw.unit) > 1;
                  return (
                  <tr key={l.ingredient_id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                    <td className="px-3.5 py-3 font-medium text-ink">{l.ingredient_name}</td>
                    <td className="px-3.5 py-3 tnum text-ink2">{l.expected_qty === null ? "—" : <StockQty qty={l.expected_qty} baseUnit={l.base_unit} />}</td>
                    <td className="px-3.5 py-3 text-ink2">
                      {isOpen ? (
                        <div className="w-52">
                          <QtyUnitInput
                            ingredient={lsw}
                            value={lraw}
                            mode={lmode}
                            onChange={(v, m) => {
                              setCounted({ ...counted, [l.ingredient_id]: v });
                              setCountedModes({ ...countedModes, [l.ingredient_id]: m });
                            }}
                            placeholder="Counted"
                hideLiveLine
                          />
                          {showBaseHint && (
                            <p className="mt-1 text-xs text-faint">= {trimQty(lbase)} {l.base_unit}</p>
                          )}
                        </div>
                      ) : (
                        l.counted_qty === null ? "not counted" : fmtQty(l.counted_qty, l.unit)
                      )}
                    </td>
                    {!isOpen && (
                      <td className="px-3.5 py-3 tnum text-ink2">
                        {l.variance_qty === null ? "—" : `${signed(l.variance_qty)} ${l.base_unit}`}
                      </td>
                    )}
                    {!isOpen && (
                      <td className="px-3.5 py-3 text-right text-ink2 tnum">
                        {l.variance_value_paisa === null ? "—" : money(l.variance_value_paisa)}
                      </td>
                    )}
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {isOpen ? (
            <div className="mt-3 flex gap-2">
              <button type="button" disabled={busy} onClick={() => void saveCounted()} className={btnGhostCls}>
                Save counted
              </button>
              <button type="button" disabled={busy} onClick={() => void closeCount()} className={btnCls}>
                Close count &amp; post variance
              </button>
            </div>
          ) : (
            <p className="mt-3 text-sm font-semibold text-ink">
              Total variance: {money(detail.total_variance_value_paisa ?? 0)}
            </p>
          )}
        </Card>
      )}

      <Card title={`Period variance summary (${periodLabel})`}>
        {variance && variance.ingredients.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Variance qty</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Counts</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Variance value</th>
                </tr>
              </thead>
              <tbody>
                {variance.ingredients.map((v) => (
                  <tr key={v.ingredient_id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                    <td className="px-3.5 py-3 font-medium text-ink">{v.name}</td>
                    <td className="px-3.5 py-3 tnum text-ink2">{signed(v.variance_qty)} {v.base_unit}</td>
                    <td className="px-3.5 py-3 tnum text-ink2">{v.counts}</td>
                    <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(v.variance_value_paisa)}</td>
                  </tr>
                ))}
                <tr className="border-t border-line font-semibold transition-colors duration-150 hover:bg-raised/45">
                  <td className="px-3.5 py-3" colSpan={3}>Total</td>
                  <td className="px-3.5 py-3 text-right text-ink2 tnum">{money(variance.total_variance_value_paisa)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-muted">No count variances in this period.</p>
        )}
      </Card>
    </div>
  );
}

/* ---------------- Suppliers tab (017) ---------------- */

function SuppliersTab({
  ingredients, stock, branches, branchId, onDone, onError,
}: {
  ingredients: IngredientRow[];
  stock: StockLevelRow[];
  branches: BranchRow[];
  branchId: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [orders, setOrders] = useState<PurchaseOrderRow[]>([]);
  const [tenantName, setTenantName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [builderFor, setBuilderFor] = useState<SupplierRow | null>(null);
  const [printPo, setPrintPo] = useState<PurchaseOrderRow | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [sup, po] = await Promise.all([
      apiGet<{ suppliers: SupplierRow[] }>(
        "/api/inventory/suppliers?includeInactive=true",
      ),
      apiGet<{ purchaseOrders: PurchaseOrderRow[] }>("/api/inventory/purchase-orders"),
    ]);
    setSuppliers(sup.suppliers);
    setOrders(po.purchaseOrders);
  }, []);

  useEffect(() => {
    load().catch((e) => onError(e instanceof Error ? e.message : "Failed to load suppliers"));
  }, [load, onError]);

  // The printed order carries the restaurant's own name — the same
  // /api/me read the till uses for its slips.
  useEffect(() => {
    apiGet<{ tenant?: { name?: string } | null }>("/api/me")
      .then((me) => setTenantName(me.tenant?.name ?? ""))
      .catch(() => undefined);
  }, []);

  const linkedCount = useCallback(
    (supplierId: string) =>
      ingredients.filter((i) => i.supplier_id === supplierId && i.is_active).length,
    [ingredients],
  );

  function scrollToId(id: string) {
    window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }

  function openBuilder(s: SupplierRow) {
    setPrintPo(null);
    setOpenId(s.id);
    setBuilderFor(s);
    scrollToId("supplier-order-builder");
  }

  async function handleSaved(po: PurchaseOrderRow) {
    setBuilderFor(null);
    setOrders((prev) => [po, ...prev.filter((o) => o.id !== po.id)]);
    setPrintPo(po);
    scrollToId("supplier-order-document");
    await onDone(
      "Order saved as a draft purchase order — print it for the supplier below. When the delivery arrives, receive it from the Purchase Orders tab.",
    );
  }

  function openPrint(po: PurchaseOrderRow) {
    setBuilderFor(null);
    setPrintPo(po);
    scrollToId("supplier-order-document");
    window.setTimeout(() => window.print(), 450);
  }

  async function markOrderedFromPrint() {
    if (!printPo) return;
    try {
      const r = await apiPost<{ purchaseOrder: PurchaseOrderRow }>(
        `/api/inventory/purchase-orders/${printPo.id}/order`,
        {},
      );
      setPrintPo(r.purchaseOrder);
      setOrders((prev) => prev.map((o) => (o.id === r.purchaseOrder.id ? r.purchaseOrder : o)));
      await onDone("Purchase order marked as ordered — you can now receive stock against it.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    }
  }

  function reset() {
    setEditingId(null);
    setName(""); setContactName(""); setPhone("");
    setEmail(""); setAddress(""); setNotes("");
  }
  function startEdit(s: SupplierRow) {
    setEditingId(s.id);
    setName(s.name);
    setContactName(s.contact_name ?? "");
    setPhone(s.phone ?? "");
    setEmail(s.email ?? "");
    setAddress(s.address ?? "");
    setNotes(s.notes ?? "");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return onError("Supplier name is required");
    setBusy(true);
    try {
      const payload = {
        name,
        contactName: contactName || null,
        phone: phone || null,
        email: email || null,
        address: address || null,
        notes: notes || null,
      };
      if (editingId) {
        await apiPut(`/api/inventory/suppliers/${editingId}`, payload);
        await onDone(`Supplier updated: ${name}.`);
      } else {
        await apiPost("/api/inventory/suppliers", payload);
        await onDone(`Supplier added: ${name}.`);
      }
      reset();
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function setActive(s: SupplierRow, active: boolean) {
    try {
      if (active) {
        await apiPut(`/api/inventory/suppliers/${s.id}`, { isActive: true });
      } else {
        await apiDelete(`/api/inventory/suppliers/${s.id}`);
      }
      await load();
      await onDone(active ? `${s.name} reactivated.` : `${s.name} deactivated (purchase history kept).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    }
  }

  return (
    <div className="space-y-4">
      <Card title={editingId ? "Edit supplier" : "Add supplier"}>
        <form onSubmit={save} className="flex flex-wrap items-end gap-3">
          <Field label="Supplier name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Metro Cash & Carry" required />
          </Field>
          <Field label="Contact person (optional)">
            <input className={inputCls} value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="e.g. Ahmed" />
          </Field>
          <Field label="Phone (optional)">
            <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="03xx-xxxxxxx" />
          </Field>
          <Field label="Email (optional)">
            <input className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
          </Field>
          <Field label="Address (optional)">
            <input className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          <Field label="Notes (optional)">
            <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Delivers Mon & Thu" />
          </Field>
          <button type="submit" disabled={busy} className={btnCls}>
            {busy ? "Saving…" : editingId ? "Save changes" : "Add supplier"}
          </button>
          {editingId && (
            <button type="button" onClick={reset} className={btnGhostCls}>Cancel</button>
          )}
        </form>
      </Card>

      <Card title="Suppliers">
        {suppliers.length === 0 ? (
          <EmptyState icon="🚚" title="No suppliers yet">
            Add the people and shops you buy stock from — a wholesaler, a
            chicken supplier, a bakery. Once a supplier exists you can raise
            a purchase order for them and receive stock against it.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Name</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Contact</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Phone</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Status</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint" />
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <Fragment key={s.id}>
                    <tr className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                      <td className="px-3.5 py-3 font-medium text-ink">{s.name}</td>
                      <td className="px-3.5 py-3 text-ink2">{s.contact_name ?? "—"}</td>
                      <td className="px-3.5 py-3 text-ink2">{s.phone ?? "—"}</td>
                      <td className="px-3.5 py-3 text-ink2">
                        {s.is_active ? (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs font-semibold text-emerald-300">Active</span>
                        ) : (
                          <span className="rounded bg-line2 px-1.5 py-0.5 text-xs font-semibold text-ink2">Inactive</span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-right">
                        <button
                          type="button"
                          className={`${TOUCH} mr-2 text-emerald-300 underline`}
                          aria-expanded={openId === s.id}
                          onClick={() => setOpenId(openId === s.id ? null : s.id)}
                        >
                          {openId === s.id ? "▾" : "▸"} Items ({linkedCount(s.id)})
                        </button>
                        <button type="button" className={`${TOUCH} mr-2 text-emerald-300 underline`} onClick={() => startEdit(s)}>Edit</button>
                        {s.is_active ? (
                          <button type="button" className={`${TOUCH} text-red-400 underline`} onClick={() => void setActive(s, false)}>Deactivate</button>
                        ) : (
                          <button type="button" className={`${TOUCH} text-emerald-300 underline`} onClick={() => void setActive(s, true)}>Reactivate</button>
                        )}
                      </td>
                    </tr>
                    {openId === s.id && (
                      <tr className="border-t border-line bg-inset/40">
                        <td colSpan={5} className="px-3.5 py-3">
                          <SupplierItemsPanel
                            supplier={s}
                            suppliers={suppliers}
                            ingredients={ingredients}
                            stock={stock}
                            branchName={branches.find((b) => b.id === branchId)?.name ?? "the selected branch"}
                            orders={orders.filter((o) => o.supplier_id === s.id)}
                            onDone={onDone}
                            onError={onError}
                            onNewOrder={() => openBuilder(s)}
                            onPrint={openPrint}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {builderFor && (
        <div id="supplier-order-builder">
          <SupplierOrderBuilder
            supplier={builderFor}
            ingredients={ingredients}
            branches={branches}
            defaultBranchId={branchId}
            onSaved={handleSaved}
            onError={onError}
            onClose={() => setBuilderFor(null)}
          />
        </div>
      )}

      {printPo && (
        <div id="supplier-order-document">
          <Card
            title={`Order document — ${printPo.supplier_name}`}
            action={
              <span className="flex flex-wrap gap-2">
                {printPo.status === "draft" && (
                  <button type="button" className={btnGhostCls} onClick={() => void markOrderedFromPrint()}>
                    Mark ordered
                  </button>
                )}
                <button type="button" className={btnCls} onClick={() => window.print()}>
                  Print
                </button>
                <button type="button" className={btnGhostCls} onClick={() => setPrintPo(null)}>
                  Close
                </button>
              </span>
            }
          >
            <style>{`@media print { body * { visibility: hidden !important; } #supplier-order-print, #supplier-order-print * { visibility: visible !important; } #supplier-order-print { position: absolute; inset: 0 auto auto 0; width: 100%; color: #000; box-shadow: none !important; } }`}</style>
            <SupplierOrderDocument
              tenantName={tenantName}
              supplier={suppliers.find((s) => s.id === printPo.supplier_id) ?? null}
              po={printPo}
              ingredients={ingredients}
            />
            <p className="mt-3 text-xs text-faint">
              This is the saved purchase order — the same record the Purchase
              Orders tab receives against. Print it, or save it as a PDF from
              the print dialog, and hand it to the supplier.
            </p>
          </Card>
        </div>
      )}
    </div>
  );
}

/** The counted-units view of an ingredient for the PO create form
 *  and the Supplier Order Builder. The conversions in
 *  lib/supplier-order key off the ingredient's unit word; fed the
 *  STORED unit, a grams-stored ingredient could only be counted
 *  per gram — the kg side of the toggle never existed for it (the
 *  unit-choice rule's family disease). Fed the family's HUMAN
 *  unit instead (the switcherIngredient view every other form
 *  uses), "entry" is per kg / per L for every weighed / measured
 *  ingredient and the lib's maths — shared with the printed
 *  document and pinned by its tests — is untouched. */
function countedViewOf(ing: IngredientRow): SupplierOrderIngredient {
  return { ...ing, unit: switcherIngredient(ing).unit };
}

/* ---------------- Supplier items + printable supplier order ----------------
 * A supplier's items are the ingredients whose usual vendor is that
 * supplier (ingredients.supplier_id, 069) — the SAME link the
 * ingredient form writes and the Demands purchase list groups by.
 * Linking here writes through that one field (PUT
 * /api/inventory/ingredients/[id]); there is no second link store.
 * An order built here is a saved purchase order (017) — created by
 * the same POST the Purchase Orders tab uses, received the same way;
 * the print below is its document, rendered with the Demands
 * purchase list's print approach (window.print + a print-only area). */

function SupplierItemsPanel({
  supplier, suppliers, ingredients, stock, branchName, orders, onDone, onError, onNewOrder, onPrint,
}: {
  supplier: SupplierRow;
  suppliers: SupplierRow[];
  ingredients: IngredientRow[];
  stock: StockLevelRow[];
  branchName: string;
  orders: PurchaseOrderRow[];
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  onNewOrder: () => void;
  onPrint: (po: PurchaseOrderRow) => void;
}) {
  const [pickerId, setPickerId] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const linked = useMemo(
    () =>
      ingredients
        .filter((i) => i.supplier_id === supplier.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [ingredients, supplier.id],
  );
  const stockById = useMemo(
    () => new Map(stock.map((s) => [s.ingredient_id, s])),
    [stock],
  );
  const candidates = useMemo(
    () =>
      ingredients
        .filter((i) => i.is_active && i.supplier_id !== supplier.id)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [ingredients, supplier.id],
  );
  const nameOfSupplier = (id: string | null) =>
    id ? (suppliers.find((s) => s.id === id)?.name ?? null) : null;

  async function setLink(ing: IngredientRow, supplierId: string | null) {
    setBusyId(ing.id);
    try {
      await apiPut(`/api/inventory/ingredients/${ing.id}`, { supplierId });
      if (supplierId) {
        const previous = ing.supplier_id ? nameOfSupplier(ing.supplier_id) : null;
        await onDone(
          previous
            ? `${ing.name} moved from ${previous} to ${supplier.name}.`
            : `${ing.name} is now an item of ${supplier.name}.`,
        );
      } else {
        await onDone(`${ing.name} is no longer linked to ${supplier.name}.`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">Items from {supplier.name}</p>
        {supplier.is_active && (
          <button type="button" className={`${btnCls} ${TOUCH}`} onClick={onNewOrder}>
            New order
          </button>
        )}
      </div>

      {linked.length === 0 ? (
        <p className="text-sm text-muted">
          No items linked yet. Link the items you buy from this supplier —
          they appear here with their stock and rate, and a new order for
          this supplier starts with them already listed.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] text-sm">
            <thead>
              <tr>
                <th className="px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Item</th>
                <th className="px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Unit</th>
                <th className="px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">In stock ({branchName})</th>
                <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Rate</th>
                <th className="px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint" />
              </tr>
            </thead>
            <tbody>
              {linked.map((i) => {
                const level = stockById.get(i.id);
                return (
                  <tr key={i.id} className="border-t border-line/70">
                    <td className="px-2 py-2 font-medium text-ink">
                      {i.name}
                      {!i.is_active && <span className="text-faint"> (inactive)</span>}
                      {i.purchase_unit_label && (
                        <span className="block text-xs font-normal text-faint">
                          Buys in: {i.purchase_unit_label} ({fmtQty(Number(i.purchase_unit_qty ?? 0), i.unit)} each)
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-ink2">{i.unit}</td>
                    <td className="px-2 py-2 tnum text-ink2">
                      {level ? <StockQty qty={level.stock_qty} baseUnit={i.base_unit} /> : "—"}
                    </td>
                    <td className="px-2 py-2 text-right tnum text-ink2">
                      {factorOf(i.unit) > 1 ? (
                        <>{money(Math.round((i.cost_rate_milli_paisa * factorOf(i.unit)) / 1000))} / {i.unit}</>
                      ) : (
                        <>{baseMilliRateLabel(i.cost_rate_milli_paisa)} / {i.unit}</>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <button
                        type="button"
                        className={`${TOUCH} text-red-400 underline disabled:opacity-50`}
                        disabled={busyId === i.id}
                        onClick={() => void setLink(i, null)}
                      >
                        Unlink
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {candidates.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Add an item to this supplier">
            <select
              className={inputCls}
              value={pickerId || candidates[0].id}
              onChange={(e) => setPickerId(e.target.value)}
            >
              {candidates.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                  {i.supplier_id ? ` — currently: ${nameOfSupplier(i.supplier_id) ?? "another supplier"}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <button
            type="button"
            className={`${btnGhostCls} ${TOUCH}`}
            disabled={busyId !== null}
            onClick={() => {
              const ing = candidates.find((c) => c.id === (pickerId || candidates[0].id));
              if (ing) void setLink(ing, supplier.id);
            }}
          >
            Link item
          </button>
        </div>
      ) : (
        ingredients.length === 0 && (
          <p className="text-xs text-faint">
            Add ingredients in the Ingredients tab first — then link the ones
            this supplier provides.
          </p>
        )
      )}

      <div>
        <p className="text-sm font-semibold text-ink">Orders for this supplier</p>
        {orders.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No orders yet for this supplier.</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="text-muted">{new Date(o.created_at).toLocaleDateString("en-GB")}</span>
                <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${PO_STATUS[o.status]?.cls ?? "bg-raised text-muted"}`}>
                  {PO_STATUS[o.status]?.label ?? o.status}
                </span>
                <span className="text-ink2">{o.lines_total} item{o.lines_total === 1 ? "" : "s"}</span>
                <span className="tnum text-ink2">{money(o.total_ordered_paisa)}</span>
                {o.status !== "cancelled" && (
                  <button type="button" className={`${TOUCH} text-emerald-300 underline`} onClick={() => onPrint(o)}>
                    Print
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SupplierOrderBuilder({
  supplier, ingredients, branches, defaultBranchId, onSaved, onError, onClose,
}: {
  supplier: SupplierRow;
  ingredients: IngredientRow[];
  branches: BranchRow[];
  defaultBranchId: string;
  onSaved: (po: PurchaseOrderRow) => Promise<void>;
  onError: (msg: string) => void;
  onClose: () => void;
}) {
  const [branchId, setBranchId] = useState(defaultBranchId || branches[0]?.id || "");
  const [expectedOn, setExpectedOn] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<SupplierOrderLineDraft[]>(() =>
    ingredients
      .filter((i) => i.supplier_id === supplier.id && i.is_active)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((i) => {
        const countIn: QtyMode = Number(i.purchase_unit_qty ?? 0) > 0 ? "pack" : "entry";
        return {
          ingredientId: i.id,
          qty: "",
          costRs: standingRatePrefill(countedViewOf(i), countIn),
          countIn,
        };
      }),
  );
  const [addId, setAddId] = useState("");
  const [busy, setBusy] = useState(false);

  const ingOf = (id: string) => ingredients.find((i) => i.id === id);
  const addable = ingredients.filter(
    (i) => i.is_active && !lines.some((l) => l.ingredientId === i.id),
  );

  const parsedByIndex = lines.map((d) => {
    const ing = ingOf(d.ingredientId);
    if (!ing || d.qty.trim() === "") return null;
    return parseSupplierOrderLine(countedViewOf(ing), d);
  });
  const previewTotal = supplierOrderTotalPaisa(
    parsedByIndex.filter((p): p is NonNullable<typeof p> => p !== null),
  );
  const filledCount = lines.filter((d) => d.qty.trim() !== "").length;

  function addLine() {
    const ing = ingOf(addId) ?? addable[0];
    if (!ing) return;
    const countIn: QtyMode = Number(ing.purchase_unit_qty ?? 0) > 0 ? "pack" : "entry";
    setLines([
      ...lines,
      { ingredientId: ing.id, qty: "", costRs: standingRatePrefill(countedViewOf(ing), countIn), countIn },
    ]);
    setAddId("");
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!branchId) return onError("Pick the branch that will receive this stock");
    const parsed: { ingredientId: string; qtyBase: number; unitCostPaisa: number }[] = [];
    for (const d of lines) {
      if (d.qty.trim() === "") continue; // a blank item is simply not ordered
      const ing = ingOf(d.ingredientId);
      if (!ing) return onError("An item on this order is no longer available — remove its line and try again");
      const p = parseSupplierOrderLine(countedViewOf(ing), d);
      if (!p) {
        return onError(
          `Check ${ing.name}: the quantity must be above 0 and the price must be filled in (Rs per ${d.countIn === "pack" && ing.purchase_unit_label ? ing.purchase_unit_label : d.countIn === "base" ? baseOf(ing.unit) : countedViewOf(ing).unit})`,
        );
      }
      parsed.push(p);
    }
    if (parsed.length === 0) {
      return onError("Enter a quantity for at least one item — items left blank are not ordered");
    }
    setBusy(true);
    try {
      const r = await apiPost<{ purchaseOrder: PurchaseOrderRow }>("/api/inventory/purchase-orders", {
        supplierId: supplier.id,
        branchId,
        expectedOn: expectedOn || undefined,
        notes: notes || undefined,
        lines: parsed,
      });
      await onSaved(r.purchaseOrder);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={`New order — ${supplier.name}`}>
      <form onSubmit={save} className="space-y-3">
        <div className="flex flex-wrap gap-3">
          <Field label="Receiving branch">
            <select className={inputCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Expected delivery (optional)">
            <input type="date" className={inputCls} value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} />
          </Field>
          <Field label="Notes (optional)">
            <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>

        {lines.length === 0 ? (
          <p className="text-sm text-muted">
            This supplier has no linked items yet. Add any ingredient with the
            picker below — linking it above first means it appears here
            automatically next time.
          </p>
        ) : (
          <div className="space-y-2">
            {lines.map((l, idx) => {
              const ing = ingOf(l.ingredientId);
              if (!ing) return null;
              const view = countedViewOf(ing);
              const packQty = ing.purchase_unit_qty ? Number(ing.purchase_unit_qty) : 0;
              const inPack = l.countIn === "pack" && packQty > 0;
              const countedLabel = inPack
                ? (ing.purchase_unit_label as string)
                : l.countIn === "base"
                  ? baseOf(ing.unit)
                  : view.unit;
              const qtyNum = Number(l.qty);
              const parsed = parsedByIndex[idx];
              return (
                <div key={l.ingredientId} className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[150px] flex-1 px-1 pb-1">
                    <p className="font-medium text-ink">{ing.name}</p>
                    {ing.supplier_id !== supplier.id && (
                      <p className="text-xs text-faint">Not a linked item of this supplier — added for this order only</p>
                    )}
                  </div>
                  {(packQty > 0 || factorOf(view.unit) > 1) && (
                    <Field label="Count in">
                      <select
                        className={inputCls}
                        value={l.countIn === "pack" ? "pack" : l.countIn === "base" ? "base" : "unit"}
                        onChange={(e) => {
                          const next = [...lines];
                          const toMode: QtyMode = e.target.value === "pack" ? "pack" : e.target.value === "base" ? "base" : "entry";
                          /* Switching the counted unit converts the
                           * typed quantity — the amount ordered never
                           * changes under the typist's fingers — and
                           * re-prices from the standing rate, as the
                           * pack toggle always did. */
                          const q = Number(next[idx].qty);
                          const converted = Number.isFinite(q) && next[idx].qty.trim() !== ""
                            ? trimQty((q * countedBaseUnits(view, l.countIn)) / countedBaseUnits(view, toMode))
                            : next[idx].qty;
                          next[idx] = {
                            ...next[idx],
                            countIn: toMode,
                            qty: converted,
                            costRs: standingRatePrefill(view, toMode),
                          };
                          setLines(next);
                        }}
                      >
                        <option value="unit">{view.unit}</option>
                        {packQty > 0 && (
                          <option value="pack">{ing.purchase_unit_label} (you buy in this)</option>
                        )}
                        {factorOf(view.unit) > 1 && (
                          <option value="base">{baseOf(ing.unit)}</option>
                        )}
                      </select>
                    </Field>
                  )}
                  <Field label={`Quantity (in ${countedLabel})`}>
                    <input
                      className={inputCls} inputMode="decimal" value={l.qty}
                      onChange={(e) => {
                        const next = [...lines];
                        next[idx] = { ...next[idx], qty: e.target.value };
                        setLines(next);
                      }}
                      placeholder="e.g. 10"
                    />
                  </Field>
                  <Field label={`Price — Rs per ${countedLabel}`}>
                    <input
                      className={inputCls} inputMode="decimal" value={l.costRs}
                      onChange={(e) => {
                        const next = [...lines];
                        next[idx] = { ...next[idx], costRs: e.target.value };
                        setLines(next);
                      }}
                      placeholder="e.g. 2400"
                    />
                  </Field>
                  <span className="mb-1 min-w-[86px] text-right text-sm tnum text-ink2">
                    {parsed ? money(supplierOrderLineAmountPaisa(parsed)) : "—"}
                  </span>
                  {parsed && l.countIn !== "entry" && (
                    <span className="mb-1 text-xs text-faint">
                      = {fmtQty(parsed.qtyBase, ing.unit)} in stock terms
                    </span>
                  )}
                  <button
                    type="button" className={`${TOUCH} text-red-400 underline`}
                    onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {addable.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Add another item">
              <select className={inputCls} value={addId || addable[0].id} onChange={(e) => setAddId(e.target.value)}>
                {addable.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}</option>
                ))}
              </select>
            </Field>
            <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={addLine}>
              + Add line
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className={`${btnCls} ${TOUCH}`}>
            {busy ? "Saving…" : "Save order"}
          </button>
          <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={onClose}>
            Cancel
          </button>
          <span className="text-sm text-ink2">
            {filledCount > 0 ? (
              <>Order total: <strong className="tnum text-ink">{money(previewTotal)}</strong> ({filledCount} item{filledCount === 1 ? "" : "s"})</>
            ) : (
              "Fill in the quantities you want to order — the total appears here."
            )}
          </span>
        </div>
        <p className="text-xs text-faint">
          Saving creates the order as a draft purchase order — no stock
          changes. Print it for the supplier from the document that appears,
          and when the delivery arrives, receive it in the Purchase Orders
          tab so the stock comes in.
        </p>
      </form>
    </Card>
  );
}

/** The printable purchase-order document: restaurant, supplier,
 *  lines and grand total on clean white paper — fit to hand to the
 *  supplier. Every figure derives from the SAVED PO (stored base
 *  quantities and per-base paisa), so the paper can never disagree
 *  with the record; quantities read back in whole purchase packs
 *  when the stored quantity is exactly whole packs. */
function SupplierOrderDocument({
  tenantName, supplier, po, ingredients,
}: {
  tenantName: string;
  supplier: SupplierRow | null;
  po: PurchaseOrderRow;
  ingredients: IngredientRow[];
}) {
  const ingOf = (id: string) => ingredients.find((i) => i.id === id);
  return (
    <div id="supplier-order-print" className="rounded-xl bg-white p-6 text-neutral-900 shadow">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-neutral-900 pb-3">
        <div>
          <p className="text-xl font-bold">{tenantName || "Restaurant"}</p>
          <p className="text-sm text-neutral-600">Purchase Order</p>
        </div>
        <div className="text-right text-sm text-neutral-700">
          <p>Date: {new Date(po.created_at).toLocaleDateString("en-GB")}</p>
          <p>Ref: {po.id.slice(0, 8).toUpperCase()}</p>
          {po.expected_on && <p>Expected delivery: {po.expected_on}</p>}
        </div>
      </div>

      <div className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Supplier</p>
          <p className="mt-1 font-semibold">{supplier?.name ?? po.supplier_name}</p>
          {supplier?.contact_name && <p>Contact: {supplier.contact_name}</p>}
          {supplier?.phone && <p>Phone: {supplier.phone}</p>}
          {supplier?.address && <p>{supplier.address}</p>}
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Deliver to</p>
          <p className="mt-1 font-semibold">{po.branch_name}</p>
          {tenantName && <p>{tenantName}</p>}
        </div>
      </div>

      <table className="mt-5 w-full text-sm">
        <thead>
          <tr className="border-b border-neutral-300 text-left">
            <th className="py-2 pr-2 font-semibold">#</th>
            <th className="py-2 pr-2 font-semibold">Item</th>
            <th className="py-2 pr-2 text-right font-semibold">Quantity</th>
            <th className="py-2 pr-2 text-right font-semibold">Rate</th>
            <th className="py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l, idx) => {
            const ing = ingOf(l.ingredient_id);
            const disp = ing ? countedDisplay(ing, l.qty_ordered, l.unit_cost_paisa) : null;
            const human = poLineDisplay(l.qty_ordered, l.unit, l.unit_cost_paisa);
            const qtyLabel =
              disp && disp.countedInPack && ing?.purchase_unit_label
                ? `${disp.qty} × ${ing.purchase_unit_label}`
                : human.qty;
            const rateLabel =
              disp && disp.countedInPack
                ? `${money(disp.pricePaisaPerCounted)} / ${ing?.purchase_unit_label ?? l.unit}`
                : `${money(human.ratePaisa)} / ${human.rateUnit}`;
            return (
              <tr key={l.id} className="border-b border-neutral-200">
                <td className="py-2 pr-2 text-neutral-500">{idx + 1}</td>
                <td className="py-2 pr-2 font-medium">{l.ingredient_name}</td>
                <td className="py-2 pr-2 text-right">{qtyLabel}</td>
                <td className="py-2 pr-2 text-right">{rateLabel}</td>
                <td className="py-2 text-right">{money(Math.round(l.qty_ordered * l.unit_cost_paisa))}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={4} className="py-2 pr-2 text-right font-semibold">Grand total</td>
            <td className="py-2 text-right font-bold">{money(po.total_ordered_paisa)}</td>
          </tr>
        </tfoot>
      </table>

      {po.notes && <p className="mt-4 text-sm">Notes: {po.notes}</p>}

      <div className="mt-10 flex flex-wrap justify-between gap-6 text-sm text-neutral-600">
        <p>Authorised signature: ____________________</p>
        <p>Received by: ____________________</p>
      </div>
    </div>
  );
}

/* ---------------- Purchase Orders tab (017) ---------------- */

const PO_STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-line2 text-ink2" },
  ordered: { label: "Ordered", cls: "bg-sky-500/15 text-sky-300" },
  partially_received: { label: "Partly received", cls: "bg-amber-500/15 text-amber-300" },
  received: { label: "Fully received", cls: "bg-emerald-500/15 text-emerald-300" },
  cancelled: { label: "Cancelled", cls: "bg-red-500/15 text-red-300" },
};

interface PoDraftLine {
  ingredientId: string;
  qty: string;      // counted in countIn: the display (entry) unit,
                    // the purchase pack (054), or the base unit
                    // itself (unit-choice rule, Oct 22, 2026)
  costRs: string;   // Rs per counted unit
  countIn: QtyMode;
}

function PurchaseOrdersTab({
  branches, ingredients, defaultBranchId, onDone, onError,
}: {
  branches: BranchRow[];
  ingredients: IngredientRow[];
  defaultBranchId: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [orders, setOrders] = useState<PurchaseOrderRow[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<GoodsReceiptRow[]>([]);
  const [receiveQty, setReceiveQty] = useState<Record<string, string>>({});
  const [receiveModes, setReceiveModes] = useState<Record<string, QtyMode>>({});
  const [receiveNote, setReceiveNote] = useState("");
  // create form
  const [supplierId, setSupplierId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [expectedOn, setExpectedOn] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<PoDraftLine[]>([]);
  const [busy, setBusy] = useState(false);
  /* Inline supplier create (owner order, Oct 23, 2026): the same
   * "+ New supplier…" shortcut Direct Purchase carries — a PO is
   * never blocked by a trip to the Suppliers tab, including the
   * very first supplier (the old empty state dead-ended here).
   * Rendered through the ONE shared NewSupplierPanel every other
   * supplier dropdown uses (this tab carried a local copy from
   * its branch base; rewired to the shared panel at promotion). */
  const [newSupOpen, setNewSupOpen] = useState(false);
  /* The no-suppliers-yet state shows the panel open; cancelling
   * there collapses it to a reopen button (never a dead end). */
  const [firstSupOpen, setFirstSupOpen] = useState(true);

  function handleSupplierCreated(s: SupplierRow) {
    setSuppliers((prev) =>
      [...prev, s].sort((a, b) => a.name.localeCompare(b.name)),
    );
    setSupplierId(s.id);
    setNewSupOpen(false);
    void onDone(`Supplier "${s.name}" added and selected.`);
  }

  const load = useCallback(async () => {
    const [po, sup] = await Promise.all([
      apiGet<{ purchaseOrders: PurchaseOrderRow[] }>("/api/inventory/purchase-orders"),
      apiGet<{ suppliers: SupplierRow[] }>("/api/inventory/suppliers"),
    ]);
    setOrders(po.purchaseOrders);
    setSuppliers(sup.suppliers);
  }, []);

  useEffect(() => {
    load().catch((e) => onError(e instanceof Error ? e.message : "Failed to load purchase orders"));
  }, [load, onError]);

  useEffect(() => {
    if (!branchId && defaultBranchId) setBranchId(defaultBranchId);
  }, [defaultBranchId, branchId]);
  useEffect(() => {
    if (!supplierId && suppliers[0]) setSupplierId(suppliers[0].id);
  }, [suppliers, supplierId]);
  useEffect(() => {
    if (lines.length === 0 && ingredients[0]) {
      setLines([{ ingredientId: ingredients[0].id, qty: "", costRs: "", countIn: "entry" }]);
    }
  }, [ingredients, lines.length]);

  const selected = orders.find((o) => o.id === selectedId) ?? null;

  async function openDetail(po: PurchaseOrderRow) {
    setSelectedId(po.id);
    try {
      const d = await apiGet<{ purchaseOrder: PurchaseOrderRow; receipts: GoodsReceiptRow[] }>(
        `/api/inventory/purchase-orders/${po.id}`,
      );
      setReceipts(d.receipts);
      const init: Record<string, string> = {};
      const modes: Record<string, QtyMode> = {};
      for (const l of d.purchaseOrder.lines) {
        if (l.qty_remaining > 0) {
          const ing = ingredients.find((i) => i.id === l.ingredient_id);
          if (!ing) continue;
          const sw = switcherIngredient(ing);
          /* Still-to-come opens on its cleaner side — 20 kg, not
           * 20000 g (unit-choice rule). */
          const mode = prefillQtyMode(l.qty_remaining, sw);
          modes[l.id] = mode;
          init[l.id] = trimQty(baseQtyToEntered(l.qty_remaining, mode, sw));
        }
      }
      setReceiveQty(init);
      setReceiveModes(modes);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Failed to open purchase order");
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!supplierId) return onError("Pick a supplier — or add a new one right from the dropdown");
    if (!branchId) return onError("Pick the branch that will receive this stock");
    const parsed: { ingredientId: string; qtyBase: number; unitCostPaisa: number }[] = [];
    for (const l of lines) {
      const ing = ingredients.find((i) => i.id === l.ingredientId);
      if (!ing) return onError("Pick an ingredient on every line");
      const q = Number(l.qty);
      const rs = Number(l.costRs);
      const perBase = countedBaseUnits(countedViewOf(ing), l.countIn);
      const countedLabel = l.countIn === "pack" && Number(ing.purchase_unit_qty ?? 0) > 0
        ? ing.purchase_unit_label
        : l.countIn === "base"
          ? baseOf(ing.unit)
          : countedViewOf(ing).unit;
      if (!Number.isFinite(q) || q <= 0) return onError(`Enter a quantity above 0 for ${ing.name}`);
      if (!Number.isFinite(rs) || rs < 0) {
        return onError(`Enter the price for ${ing.name} (Rs per ${countedLabel})`);
      }
      // Counted units in (display, pack or base — the typist's
      // choice), base units + paisa-per-base stored: the ledger
      // only ever sees base units.
      parsed.push({
        ingredientId: ing.id,
        qtyBase: Math.round(q * perBase * 1000) / 1000,
        unitCostPaisa: Math.round((rs * 100) / perBase),
      });
    }
    setBusy(true);
    try {
      await apiPost("/api/inventory/purchase-orders", {
        supplierId,
        branchId,
        expectedOn: expectedOn || undefined,
        notes: notes || undefined,
        lines: parsed,
      });
      setLines([]);
      setNotes("");
      setExpectedOn("");
      await load();
      await onDone("Purchase order created as a draft — mark it ordered when you place it with the supplier.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  async function markOrdered(po: PurchaseOrderRow) {
    try {
      await apiPost(`/api/inventory/purchase-orders/${po.id}/order`, {});
      await load();
      await onDone("Purchase order marked as ordered — you can now receive stock against it.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function cancel(po: PurchaseOrderRow) {
    try {
      await apiPost(`/api/inventory/purchase-orders/${po.id}/cancel`, {});
      await load();
      await onDone("Purchase order cancelled.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Cancel failed");
    }
  }

  async function receive(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const payload: { poLineId: string; qtyBase: number }[] = [];
    for (const l of selected.lines) {
      const raw = receiveQty[l.id];
      if (raw === undefined || raw === "") continue;
      const q = Number(raw);
      const ing = ingredients.find((i) => i.id === l.ingredient_id);
      if (!Number.isFinite(q) || q <= 0) {
        return onError(`Received quantity for ${l.ingredient_name} must be above 0 (or clear the box to skip it)`);
      }
      payload.push({
        poLineId: l.id,
        qtyBase: ing
          ? enteredQtyToBase(q, receiveModes[l.id] ?? defaultQtyMode(switcherIngredient(ing)), switcherIngredient(ing))
          : Math.round(q * 1000) / 1000,
      });
    }
    if (payload.length === 0) return onError("Enter at least one received quantity");
    setBusy(true);
    try {
      await apiPost(`/api/inventory/purchase-orders/${selected.id}/receive`, {
        lines: payload,
        note: receiveNote || undefined,
      });
      setReceiveNote("");
      await load();
      const fresh = await apiGet<{ purchaseOrder: PurchaseOrderRow; receipts: GoodsReceiptRow[] }>(
        `/api/inventory/purchase-orders/${selected.id}`,
      );
      setOrders((prev) => prev.map((o) => (o.id === selected.id ? fresh.purchaseOrder : o)));
      setReceipts(fresh.receipts);
      await onDone("Stock received — it is now in the branch's stock and in the movement history.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Receive failed");
    } finally {
      setBusy(false);
    }
  }

  const canReceive =
    selected && (selected.status === "ordered" || selected.status === "partially_received");

  return (
    <div className="space-y-4">
      <Card title="New purchase order">
        {suppliers.length === 0 ? (
          <div className="rounded-xl border border-line bg-inset/40 p-4">
            <p className="text-sm font-semibold text-ink">Add your first supplier</p>
            <p className="mt-1 text-sm text-muted">
              A purchase order is placed with a supplier — add the first one
              right here, no need to leave this screen.
            </p>
            {firstSupOpen ? (
              <div className="mt-3">
                <NewSupplierPanel
                  layout="grid"
                  onCreated={handleSupplierCreated}
                  onCancel={() => setFirstSupOpen(false)}
                />
              </div>
            ) : (
              <button
                type="button"
                className={`${btnCls} mt-3 min-h-11`}
                onClick={() => setFirstSupOpen(true)}
              >
                + New supplier…
              </button>
            )}
          </div>
        ) : ingredients.length === 0 ? (
          <EmptyState icon="🧾" title="Add ingredients first">
            A purchase order buys ingredients. Add what your kitchen uses in
            the Ingredients tab first.
          </EmptyState>
        ) : (
          <form onSubmit={create} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <Field label="Supplier">
                <select
                  className={inputCls}
                  value={supplierId}
                  onChange={(e) => {
                    if (e.target.value === "__new_supplier") {
                      setNewSupOpen(true);
                      return;
                    }
                    setSupplierId(e.target.value);
                  }}
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                  <option value="__new_supplier">+ New supplier…</option>
                </select>
              </Field>
              <Field label="Receiving branch">
                <select className={inputCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Expected delivery (optional)">
                <input type="date" className={inputCls} value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} />
              </Field>
              <Field label="Notes (optional)">
                <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
            {newSupOpen && (
              <NewSupplierPanel
                layout="grid"
                className="w-full"
                onCreated={handleSupplierCreated}
                onCancel={() => setNewSupOpen(false)}
              />
            )}
            <div className="space-y-2">
              {lines.map((l, idx) => {
                const ing = ingredients.find((i) => i.id === l.ingredientId);
                const view = ing ? countedViewOf(ing) : null;
                const packQty = ing?.purchase_unit_qty ? Number(ing.purchase_unit_qty) : 0;
                const inPack = l.countIn === "pack" && packQty > 0;
                const countedLabel = !ing || !view
                  ? "unit"
                  : inPack
                    ? (ing.purchase_unit_label as string)
                    : l.countIn === "base"
                      ? baseOf(ing.unit)
                      : view.unit;
                const qtyNum = Number(l.qty);
                return (
                  <div key={idx} className="flex flex-wrap items-end gap-2">
                    <Field label="Ingredient">
                      <select
                        className={inputCls}
                        value={l.ingredientId}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx] = { ...next[idx], ingredientId: e.target.value, countIn: "entry" };
                          setLines(next);
                        }}
                      >
                        {ingredients.map((i) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </select>
                    </Field>
                    {ing && view && (packQty > 0 || factorOf(view.unit) > 1) && (
                      <Field label="Count in">
                        <select
                          className={inputCls}
                          value={l.countIn === "pack" ? "pack" : l.countIn === "base" ? "base" : "unit"}
                          onChange={(e) => {
                            const next = [...lines];
                            const toMode: QtyMode = e.target.value === "pack" ? "pack" : e.target.value === "base" ? "base" : "entry";
                            /* Convert BOTH typed figures so the line's
                             * meaning survives the switch: the quantity
                             * via the counted units, the price by the
                             * same ratio — the order total never moves. */
                            const perOld = countedBaseUnits(view, l.countIn);
                            const perNew = countedBaseUnits(view, toMode);
                            const q = Number(next[idx].qty);
                            const rs = Number(next[idx].costRs);
                            next[idx] = {
                              ...next[idx],
                              countIn: toMode,
                              qty: Number.isFinite(q) && next[idx].qty.trim() !== "" ? trimQty((q * perOld) / perNew) : next[idx].qty,
                              costRs: Number.isFinite(rs) && next[idx].costRs.trim() !== "" ? trimQty((rs * perNew) / perOld) : next[idx].costRs,
                            };
                            setLines(next);
                          }}
                        >
                          <option value="unit">{view.unit}</option>
                          {packQty > 0 && (
                            <option value="pack">{ing.purchase_unit_label} (you buy in this)</option>
                          )}
                          {factorOf(view.unit) > 1 && (
                            <option value="base">{baseOf(ing.unit)}</option>
                          )}
                        </select>
                      </Field>
                    )}
                    <Field label={`Quantity (in ${countedLabel})`}>
                      <input
                        className={inputCls} inputMode="decimal" value={l.qty}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx] = { ...next[idx], qty: e.target.value };
                          setLines(next);
                        }}
                        placeholder="e.g. 10" required
                      />
                    </Field>
                    <Field label={`Price — Rs per ${countedLabel}`}>
                      <input
                        className={inputCls} inputMode="decimal" value={l.costRs}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx] = { ...next[idx], costRs: e.target.value };
                          setLines(next);
                        }}
                        placeholder="e.g. 2400" required
                      />
                    </Field>
                    {l.countIn !== "entry" && Number.isFinite(qtyNum) && qtyNum > 0 && ing && view && (
                      <span className="mb-1 text-xs text-faint">
                        = {fmtQty(qtyNum * countedBaseUnits(view, l.countIn), ing.unit)} in stock terms
                      </span>
                    )}
                    <button
                      type="button" className="text-red-400 underline"
                      onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button
                type="button" className={btnGhostCls}
                onClick={() => setLines([...lines, { ingredientId: ingredients[0]?.id ?? "", qty: "", costRs: "", countIn: "entry" }])}
              >
                + Add line
              </button>
              <button type="submit" disabled={busy} className={btnCls}>
                {busy ? "Saving…" : "Create draft order"}
              </button>
            </div>
            <p className="text-xs text-faint">
              A draft changes no stock. When the delivery arrives, open the
              order below and use Receive to bring the stock in.
            </p>
          </form>
        )}
      </Card>

      <Card title="Purchase orders">
        {orders.length === 0 ? (
          <EmptyState icon="📦" title="No purchase orders yet">
            Raise your first order with the form above: pick a supplier, the
            branch that will receive the stock, and what you are buying.
            Deliveries are then received against the order, so ordered vs
            received is always visible.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Placed</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Supplier</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Branch</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Status</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Received</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Order value</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint" />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                    <td className="px-3.5 py-3 whitespace-nowrap text-muted">{new Date(o.created_at).toLocaleDateString("en-GB")}</td>
                    <td className="px-3.5 py-3 font-medium text-ink">{o.supplier_name}</td>
                    <td className="px-3.5 py-3 text-ink2">{o.branch_name}</td>
                    <td className="px-3.5 py-3">
                      <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${PO_STATUS[o.status]?.cls ?? "bg-raised text-muted"}`}>
                        {PO_STATUS[o.status]?.label ?? o.status}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 tnum text-ink2">
                      {o.lines_fully_received} of {o.lines_total} lines fully received
                    </td>
                    <td className="px-3.5 py-3 text-right tnum text-ink2">{money(o.total_ordered_paisa)}</td>
                    <td className="px-3.5 py-3 text-right">
                      <button type="button" className="text-emerald-300 underline" onClick={() => void openDetail(o)}>
                        {selectedId === o.id ? "Opened below" : "Open"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selected && (
        <Card title={`Order detail — ${selected.supplier_name} → ${selected.branch_name}`}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${PO_STATUS[selected.status]?.cls ?? ""}`}>
              {PO_STATUS[selected.status]?.label ?? selected.status}
            </span>
            {selected.expected_on && (
              <span className="text-sm text-muted">Expected {selected.expected_on}</span>
            )}
            {selected.status === "draft" && (
              <button type="button" className={btnCls} onClick={() => void markOrdered(selected)}>
                Mark ordered
              </button>
            )}
            {(selected.status === "draft" || selected.status === "ordered") && (
              <button type="button" className={btnGhostCls} onClick={() => void cancel(selected)}>
                Cancel order
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ingredient</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Ordered</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Received so far</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Still to come</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Price</th>
                </tr>
              </thead>
              <tbody>
                {selected.lines.map((l) => {
                  const ing = ingredients.find((i) => i.id === l.ingredient_id);
                  const unit = ing?.unit ?? l.unit;
                  const ordered = poLineDisplay(l.qty_ordered, unit, l.unit_cost_paisa);
                  return (
                    <tr key={l.id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                      <td className="px-3.5 py-3 font-medium text-ink">{l.ingredient_name}</td>
                      <td className="px-3.5 py-3 tnum text-ink2">{ordered.qty}</td>
                      <td className="px-3.5 py-3 tnum text-ink2">{formatStockQtyText(l.qty_received, baseOf(unit))}</td>
                      <td className="px-3.5 py-3 tnum text-ink2">{formatStockQtyText(l.qty_remaining, baseOf(unit))}</td>
                      <td className="px-3.5 py-3 text-right tnum text-ink2">
                        {money(ordered.ratePaisa)} / {ordered.rateUnit}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {canReceive && (
            <form onSubmit={receive} className="mt-4 space-y-3">
              <p className="text-sm font-semibold text-ink">Receive a delivery (goods received)</p>
              <p className="text-xs text-faint">
                Quantities are pre-filled with what is still to come — change
                them to what actually arrived. Receiving more than ordered is
                refused, and nothing is saved until every line is right.
              </p>
              {selected.lines.filter((l) => l.qty_remaining > 0).map((l) => {
                const ing = ingredients.find((i) => i.id === l.ingredient_id);
                if (!ing) {
                  return (
                    <div key={l.id} className="flex flex-wrap items-end gap-2">
                      <Field label={`${l.ingredient_name} — still to come: ${formatStockQtyText(l.qty_remaining, baseOf(l.unit))}`}>
                        <input
                          className={inputCls} inputMode="decimal"
                          value={receiveQty[l.id] ?? ""}
                          onChange={(e) => setReceiveQty({ ...receiveQty, [l.id]: e.target.value })}
                          placeholder={`quantity in ${l.unit}`}
                        />
                      </Field>
                    </div>
                  );
                }
                const rsw = switcherIngredient(ing);
                const rmode = receiveModes[l.id] ?? defaultQtyMode(rsw);
                const rbase = enteredQtyToBase(Number(receiveQty[l.id] ?? ""), rmode, rsw);
                return (
                  <div key={l.id} className="flex flex-wrap items-end gap-2">
                    <Field label={`${l.ingredient_name} — still to come: ${formatStockQtyText(l.qty_remaining, baseOf(ing.unit))}`}>
                      <QtyUnitInput
                        ingredient={rsw}
                        value={receiveQty[l.id] ?? ""}
                        mode={rmode}
                        onChange={(v, m) => {
                          setReceiveQty({ ...receiveQty, [l.id]: v });
                          setReceiveModes({ ...receiveModes, [l.id]: m });
                        }}
                        placeholder="Quantity received"
                        hideLiveLine
                      />
                    </Field>
                    {rmode === "entry" && factorOf(rsw.unit) > 1 && Number.isFinite(rbase) && rbase > 0 && (
                      <span className="mb-1 text-xs text-faint">= {trimQty(rbase)} {baseOf(ing.unit)} received</span>
                    )}
                  </div>
                );
              })}
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Delivery note (optional)">
                  <input className={inputCls} value={receiveNote} onChange={(e) => setReceiveNote(e.target.value)} placeholder="e.g. Invoice #1234" />
                </Field>
                <button type="submit" disabled={busy} className={btnCls}>
                  {busy ? "Receiving…" : "Receive stock"}
                </button>
              </div>
            </form>
          )}

          {receipts.length > 0 && (
            <div className="mt-4">
              <p className="text-sm font-semibold text-ink">Deliveries received</p>
              <ul className="mt-2 space-y-1 text-sm">
                {receipts.map((r) => (
                  <li key={r.id} className="border-t border-line pt-1.5 text-muted">
                    <strong className="text-ink">{new Date(r.created_at).toLocaleString("en-GB")}</strong>
                    {" "}· {r.lines.map((l) => `${l.ingredient_name} ${fmtQty(l.qty_base, l.unit)}`).join(", ")}
                    {r.note ? ` · ${r.note}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

/* ---------------- Transfers tab (017) ---------------- */

function TransfersTab({
  branches, ingredients, defaultBranchId, onDone, onError,
}: {
  branches: BranchRow[];
  ingredients: IngredientRow[];
  defaultBranchId: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [transfers, setTransfers] = useState<BranchTransferRow[]>([]);
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<{ ingredientId: string; qty: string; mode: QtyMode }[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await apiGet<{ transfers: BranchTransferRow[] }>("/api/inventory/transfers");
    setTransfers(r.transfers);
  }, []);

  useEffect(() => {
    load().catch((e) => onError(e instanceof Error ? e.message : "Failed to load transfers"));
  }, [load, onError]);

  useEffect(() => {
    if (!fromId && defaultBranchId) setFromId(defaultBranchId);
  }, [defaultBranchId, fromId]);
  useEffect(() => {
    if (!toId && branches.length > 1) {
      const other = branches.find((b) => b.id !== (fromId || defaultBranchId));
      if (other) setToId(other.id);
    }
  }, [branches, toId, fromId, defaultBranchId]);
  useEffect(() => {
    if (lines.length === 0 && ingredients[0]) {
      setLines([{ ingredientId: ingredients[0].id, qty: "", mode: defaultQtyMode(switcherIngredient(ingredients[0])) }]);
    }
  }, [ingredients, lines.length]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!fromId || !toId) return onError("Pick both branches");
    if (fromId === toId) return onError("Source and destination branches must be different");
    const parsed: { ingredientId: string; qtyBase: number }[] = [];
    for (const l of lines) {
      const ing = ingredients.find((i) => i.id === l.ingredientId);
      if (!ing) return onError("Pick an ingredient on every line");
      const q = Number(l.qty);
      if (!Number.isFinite(q) || q <= 0) return onError(`Enter a quantity above 0 for ${ing.name}`);
      // Typed on whichever side of the toggle — stored in base
      // units like every other inventory form.
      parsed.push({ ingredientId: ing.id, qtyBase: enteredQtyToBase(q, l.mode, switcherIngredient(ing)) });
    }
    setBusy(true);
    try {
      await apiPost("/api/inventory/transfers", {
        fromBranchId: fromId,
        toBranchId: toId,
        lines: parsed,
        note: note || undefined,
      });
      setLines([]);
      setNote("");
      await load();
      await onDone("Transfer done — stock moved between the branches and both sides are in the movement history.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Transfer failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Move stock to another branch">
        {branches.length < 2 ? (
          <EmptyState icon="🔀" title="Transfers need two branches">
            A transfer moves stock from one branch to another. This
            restaurant has one branch right now — when a second branch is
            added, you will be able to move stock between them here and the
            system will check the sending branch actually has the stock.
          </EmptyState>
        ) : ingredients.length === 0 ? (
          <EmptyState icon="🔀" title="Add ingredients first">
            Transfers move ingredients. Add what your kitchen uses in the
            Ingredients tab first.
          </EmptyState>
        ) : (
          <form onSubmit={create} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <Field label="From branch">
                <select className={inputCls} value={fromId} onChange={(e) => setFromId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="To branch">
                <select className={inputCls} value={toId} onChange={(e) => setToId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Note (optional)">
                <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Weekend stock help" />
              </Field>
            </div>
            <div className="space-y-2">
              {lines.map((l, idx) => {
                const ing = ingredients.find((i) => i.id === l.ingredientId);
                const tsw = ing ? switcherIngredient(ing) : null;
                const tBase = tsw ? enteredQtyToBase(Number(l.qty), l.mode, tsw) : NaN;
                return (
                  <div key={idx} className="flex flex-wrap items-end gap-2">
                    <Field label="Ingredient">
                      <select
                        className={inputCls}
                        value={l.ingredientId}
                        onChange={(e) => {
                          const next = [...lines];
                          const ni = ingredients.find((i) => i.id === e.target.value);
                          next[idx] = {
                            ...next[idx],
                            ingredientId: e.target.value,
                            mode: ni ? defaultQtyMode(switcherIngredient(ni)) : "base",
                          };
                          setLines(next);
                        }}
                      >
                        {ingredients.map((i) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Quantity">
                      {tsw ? (
                        <QtyUnitInput
                          ingredient={tsw}
                          value={l.qty}
                          mode={l.mode}
                          onChange={(v, m) => {
                            const next = [...lines];
                            next[idx] = { ...next[idx], qty: v, mode: m };
                            setLines(next);
                          }}
                          placeholder="e.g. 5"
                          required
                        />
                      ) : (
                        <input
                          className={inputCls} inputMode="decimal" value={l.qty}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...next[idx], qty: e.target.value };
                            setLines(next);
                          }}
                          placeholder="e.g. 5" required
                        />
                      )}
                    </Field>
                    {tsw && l.mode === "entry" && factorOf(tsw.unit) > 1 && Number.isFinite(tBase) && tBase > 0 && (
                      <span className="mb-1 text-xs text-faint">= {trimQty(tBase)} {baseOf(tsw.unit)} moves</span>
                    )}
                    <button
                      type="button" className="text-red-400 underline"
                      onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button
                type="button" className={btnGhostCls}
                onClick={() => setLines([...lines, { ingredientId: ingredients[0]?.id ?? "", qty: "", mode: ingredients[0] ? defaultQtyMode(switcherIngredient(ingredients[0])) : "base" }])}
              >
                + Add line
              </button>
              <button type="submit" disabled={busy} className={btnCls}>
                {busy ? "Moving…" : "Transfer stock now"}
              </button>
            </div>
            <p className="text-xs text-faint">
              The transfer happens straight away. If the sending branch does
              not hold enough of something, the whole transfer is refused and
              the message tells you exactly what is short.
            </p>
          </form>
        )}
      </Card>

      <Card title="Transfer history">
        {transfers.length === 0 ? (
          <EmptyState icon="🚚" title="No transfers yet">
            When stock moves between branches it will be listed here — from
            where, to where, what moved, when, and who did it.
          </EmptyState>
        ) : (
          <ul className="space-y-2 text-sm">
            {transfers.map((t) => (
              <li key={t.id} className="border-t border-line pt-2 first:border-0 first:pt-0">
                <span>
                  <strong className="text-ink">{t.from_branch_name} → {t.to_branch_name}</strong>
                  <span className="block text-muted">
                    {t.lines.map((l) => `${l.ingredient_name} ${fmtQty(l.qty_base, l.unit)}`).join(" · ")}
                  </span>
                  <span className="block text-xs text-faint">
                    {new Date(t.created_at).toLocaleString("en-GB")} · by {t.created_by_name}
                    {t.note ? ` · ${t.note}` : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ---------------- Production tab (017) ---------------- */

function ProductionTab({
  branches, ingredients, allIngredients, defaultBranchId, onDone, onError,
}: {
  branches: BranchRow[];
  ingredients: IngredientRow[];
  allIngredients: IngredientRow[];
  defaultBranchId: string;
  onDone: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [recipes, setRecipes] = useState<ProductionRecipeRow[]>([]);
  const [runs, setRuns] = useState<ProductionRunRow[]>([]);
  // editor
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [outputId, setOutputId] = useState("");
  const [outputQty, setOutputQty] = useState("");
  /* The output quantity's toggle side (unit-choice rule): null =
   * untouched — the field shows the output ingredient's default
   * (kg / L side); startEdit sets it from the stored figure. */
  const [outputMode, setOutputMode] = useState<QtyMode | null>(null);
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<{ ingredientId: string; qty: string; mode: QtyMode }[]>([]);
  // run panel
  const [runRecipeId, setRunRecipeId] = useState("");
  const [runBranchId, setRunBranchId] = useState("");
  const [batches, setBatches] = useState("1");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [rc, rn] = await Promise.all([
      apiGet<{ productionRecipes: ProductionRecipeRow[] }>("/api/inventory/production-recipes"),
      apiGet<{ productionRuns: ProductionRunRow[] }>("/api/inventory/production-runs"),
    ]);
    setRecipes(rc.productionRecipes);
    setRuns(rn.productionRuns);
  }, []);

  useEffect(() => {
    load().catch((e) => onError(e instanceof Error ? e.message : "Failed to load production"));
  }, [load, onError]);

  useEffect(() => {
    if (!runBranchId && defaultBranchId) setRunBranchId(defaultBranchId);
  }, [defaultBranchId, runBranchId]);
  useEffect(() => {
    if (!outputId && ingredients[0]) setOutputId(ingredients[0].id);
  }, [ingredients, outputId]);
  useEffect(() => {
    if (lines.length === 0 && ingredients[0]) {
      setLines([{ ingredientId: ingredients[0].id, qty: "", mode: defaultQtyMode(switcherIngredient(ingredients[0])) }]);
    }
  }, [ingredients, lines.length]);

  const outputIng = ingredients.find((i) => i.id === outputId);
  const outputSw = outputIng ? switcherIngredient(outputIng) : null;
  const effOutputMode: QtyMode = outputMode ?? (outputSw ? defaultQtyMode(outputSw) : "base");
  const runRecipe = recipes.find((r) => r.id === runRecipeId && r.is_active);

  function resetEditor() {
    setEditingId(null);
    setName("");
    setOutputQty("");
    setOutputMode(null);
    setNotes("");
    setLines([]);
  }
  function startEdit(r: ProductionRecipeRow) {
    setEditingId(r.id);
    setName(r.name);
    setOutputId(r.output_ingredient_id);
    const out = allIngredients.find((i) => i.id === r.output_ingredient_id);
    /* Stored figures open on their cleaner side (unit-choice
     * rule): a 5 kg batch output reads "5" on the kg side, a
     * 250 g input stays "250" on the gram side. */
    if (out) {
      const osw = switcherIngredient(out);
      const omode = prefillQtyMode(r.output_qty_base, osw);
      setOutputMode(omode);
      setOutputQty(trimQty(baseQtyToEntered(r.output_qty_base, omode, osw)));
    } else {
      setOutputMode("base");
      setOutputQty(String(r.output_qty_base));
    }
    setNotes(r.notes ?? "");
    setLines(
      r.lines.map((l) => {
        const li = allIngredients.find((i) => i.id === l.ingredient_id);
        if (!li) return { ingredientId: l.ingredient_id, qty: String(l.qty_base), mode: "base" as QtyMode };
        const lsw = switcherIngredient(li);
        const lmode = prefillQtyMode(l.qty_base, lsw);
        return {
          ingredientId: l.ingredient_id,
          qty: trimQty(baseQtyToEntered(l.qty_base, lmode, lsw)),
          mode: lmode,
        };
      }),
    );
  }

  async function saveRecipe(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return onError("Give the production recipe a name");
    if (!outputIng) return onError("Pick what this recipe makes (the output ingredient)");
    const oq = Number(outputQty);
    if (!Number.isFinite(oq) || oq <= 0) return onError("Enter how much one batch makes");
    if (!outputSw) return onError("Pick what this recipe makes (the output ingredient)");
    const parsed: { ingredientId: string; qtyBase: number }[] = [];
    for (const l of lines) {
      const ing = ingredients.find((i) => i.id === l.ingredientId);
      if (!ing) return onError("Pick an ingredient on every input line");
      if (ing.id === outputIng.id) return onError("The output ingredient cannot also be an input");
      const q = Number(l.qty);
      if (!Number.isFinite(q) || q <= 0) return onError(`Enter how much ${ing.name} one batch uses`);
      // Typed on whichever side of the line's toggle — stored in
      // base units, exactly like menu recipe lines.
      parsed.push({ ingredientId: ing.id, qtyBase: enteredQtyToBase(q, l.mode, switcherIngredient(ing)) });
    }
    if (parsed.length === 0) return onError("Add at least one input line");
    const payload = {
      name,
      outputIngredientId: outputIng.id,
      outputQtyBase: enteredQtyToBase(oq, effOutputMode, outputSw),
      notes: notes || null,
      lines: parsed,
    };
    setBusy(true);
    try {
      if (editingId) {
        await apiPut("/api/inventory/production-recipes", { id: editingId, ...payload });
        await onDone(`Production recipe updated: ${name}.`);
      } else {
        await apiPost("/api/inventory/production-recipes", payload);
        await onDone(`Production recipe added: ${name}.`);
      }
      resetEditor();
      await load();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function setRecipeActive(r: ProductionRecipeRow, active: boolean) {
    try {
      if (active) {
        await apiPut("/api/inventory/production-recipes", {
          id: r.id,
          name: r.name,
          outputIngredientId: r.output_ingredient_id,
          outputQtyBase: r.output_qty_base,
          notes: r.notes,
          isActive: true,
          lines: r.lines.map((l) => ({ ingredientId: l.ingredient_id, qtyBase: l.qty_base })),
        });
      } else {
        await apiDelete(`/api/inventory/production-recipes/${r.id}`);
      }
      await load();
      await onDone(active ? `${r.name} reactivated.` : `${r.name} deactivated (run history kept).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!runRecipe) return onError("Pick a production recipe to run");
    if (!runBranchId) return onError("Pick the branch where you are making this");
    const b = Number(batches);
    if (!Number.isFinite(b) || b <= 0) return onError("Batches must be above 0");
    setBusy(true);
    try {
      const r = await apiPost<{ productionRun: ProductionRunRow }>(
        "/api/inventory/production-runs",
        { recipeId: runRecipe.id, branchId: runBranchId, batches: b },
      );
      await load();
      await onDone(
        `Made ${fmtQty(r.productionRun.output_qty_base, runRecipe.output_unit)} of ${runRecipe.output_ingredient_name} at ${money(r.productionRun.unit_cost_paisa)} per ${baseOf(runRecipe.output_unit)} — inputs deducted in this branch.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Production run failed");
    } finally {
      setBusy(false);
    }
  }

  const runBatchesNum = Number(batches);
  const runNeeds = runRecipe && Number.isFinite(runBatchesNum) && runBatchesNum > 0
    ? runRecipe.lines.map((l) => ({
        name: l.ingredient_name ?? "",
        unit: l.unit ?? "pcs",
        need: Math.round(l.qty_base * runBatchesNum * 1000) / 1000,
      }))
    : [];

  return (
    <div className="space-y-4">
      <Card title={editingId ? "Edit production recipe" : "New production recipe — make something from ingredients"}>
        {ingredients.length < 2 ? (
          <EmptyState icon="🍲" title="Production needs ingredients first">
            Production turns ingredients into another ingredient — for
            example flour, water and yeast become pizza dough. Add at least
            two ingredients in the Ingredients tab (what goes in, and what
            comes out), then define the recipe here.
          </EmptyState>
        ) : (
          <form onSubmit={saveRecipe} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <Field label="Recipe name">
                <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pizza dough" required />
              </Field>
              <Field label="Makes (output ingredient)">
                <select className={inputCls} value={outputId} onChange={(e) => { setOutputId(e.target.value); setOutputMode(null); }}>
                  {ingredients.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="How much one batch makes">
                {outputSw ? (
                  <QtyUnitInput
                    ingredient={outputSw}
                    value={outputQty}
                    mode={effOutputMode}
                    onChange={(v, m) => { setOutputQty(v); setOutputMode(m); }}
                    placeholder="e.g. 5"
                hideLiveLine
                    required
                  />
                ) : (
                  <input className={inputCls} inputMode="decimal" value={outputQty} onChange={(e) => setOutputQty(e.target.value)} placeholder="e.g. 5" required />
                )}
                {outputSw && effOutputMode === "entry" && factorOf(outputSw.unit) > 1 && Number(outputQty) > 0 && (
                  <span className="mt-1 block text-xs font-normal text-faint">
                    = {trimQty(enteredQtyToBase(Number(outputQty), effOutputMode, outputSw))} {baseOf(outputSw.unit)} per batch
                  </span>
                )}
              </Field>
              <Field label="Notes (optional)">
                <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
            <div className="space-y-2">
              {lines.map((l, idx) => {
                const ing = ingredients.find((i) => i.id === l.ingredientId);
                const psw = ing ? switcherIngredient(ing) : null;
                const pBase = psw ? enteredQtyToBase(Number(l.qty), l.mode, psw) : NaN;
                return (
                  <div key={idx} className="flex flex-wrap items-end gap-2">
                    <Field label="Uses (input ingredient)">
                      <select
                        className={inputCls}
                        value={l.ingredientId}
                        onChange={(e) => {
                          const next = [...lines];
                          const ni = ingredients.find((i) => i.id === e.target.value);
                          next[idx] = {
                            ...next[idx],
                            ingredientId: e.target.value,
                            mode: ni ? defaultQtyMode(switcherIngredient(ni)) : "base",
                          };
                          setLines(next);
                        }}
                      >
                        {ingredients.map((i) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Per batch">
                      {psw ? (
                        <QtyUnitInput
                          ingredient={psw}
                          value={l.qty}
                          mode={l.mode}
                          onChange={(v, m) => {
                            const next = [...lines];
                            next[idx] = { ...next[idx], qty: v, mode: m };
                            setLines(next);
                          }}
                          placeholder="e.g. 2"
                          required
                        />
                      ) : (
                        <input
                          className={inputCls} inputMode="decimal" value={l.qty}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...next[idx], qty: e.target.value };
                            setLines(next);
                          }}
                          placeholder="e.g. 2000" required
                        />
                      )}
                    </Field>
                    {psw && l.mode === "entry" && factorOf(psw.unit) > 1 && Number.isFinite(pBase) && pBase > 0 && (
                      <span className="mb-1 text-xs text-faint">= {trimQty(pBase)} {baseOf(psw.unit)} per batch</span>
                    )}
                    <button
                      type="button" className="text-red-400 underline"
                      onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button
                type="button" className={btnGhostCls}
                onClick={() => setLines([...lines, { ingredientId: ingredients[0]?.id ?? "", qty: "", mode: ingredients[0] ? defaultQtyMode(switcherIngredient(ingredients[0])) : "base" }])}
              >
                + Add input
              </button>
              <button type="submit" disabled={busy} className={btnCls}>
                {busy ? "Saving…" : editingId ? "Save changes" : "Add recipe"}
              </button>
              {editingId && (
                <button type="button" onClick={resetEditor} className={btnGhostCls}>Cancel</button>
              )}
            </div>
            <p className="text-xs text-faint">
              One batch uses the input amounts above and makes the output
              amount. The made stock is valued from what the inputs actually
              cost, automatically.
            </p>
          </form>
        )}
      </Card>

      <Card title="Production recipes">
        {recipes.length === 0 ? (
          <EmptyState icon="👨‍🍳" title="No production recipes yet">
            If your kitchen prepares anything in batches — dough, marinated
            chicken, a sauce — define it above: what one batch uses and what
            it makes. Then every run below deducts the inputs and adds the
            finished stock at its real cost.
          </EmptyState>
        ) : (
          <ul className="space-y-2 text-sm">
            {recipes.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
                <span>
                  <strong className="text-ink">{r.name}</strong>
                  {!r.is_active && <span className="ml-1 text-xs text-faint">(inactive)</span>}
                  <span className="block text-muted">
                    Makes {fmtQty(r.output_qty_base, r.output_unit)} of {r.output_ingredient_name} per batch
                    {" "}· uses {r.lines.map((l) => `${l.ingredient_name} ${fmtQty(l.qty_base, l.unit ?? "pcs")}`).join(", ") || "nothing yet"}
                  </span>
                </span>
                <span>
                  <button type="button" className="mr-2 text-emerald-300 underline" onClick={() => startEdit(r)}>Edit</button>
                  {r.is_active ? (
                    <button type="button" className="text-red-400 underline" onClick={() => void setRecipeActive(r, false)}>Deactivate</button>
                  ) : (
                    <button type="button" className="text-emerald-300 underline" onClick={() => void setRecipeActive(r, true)}>Reactivate</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Make a batch (run production)">
        {recipes.filter((r) => r.is_active).length === 0 ? (
          <p className="text-sm text-muted">
            Nothing to make yet — add a production recipe above first, then
            run it here whenever the kitchen makes a batch.
          </p>
        ) : (
          <form onSubmit={run} className="space-y-3">
            <div className="flex flex-wrap gap-3">
              <Field label="Recipe">
                <select className={inputCls} value={runRecipeId} onChange={(e) => setRunRecipeId(e.target.value)} required>
                  <option value="">— pick a recipe —</option>
                  {recipes.filter((r) => r.is_active).map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Branch">
                <select className={inputCls} value={runBranchId} onChange={(e) => setRunBranchId(e.target.value)}>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Batches">
                <input className={inputCls} inputMode="decimal" value={batches} onChange={(e) => setBatches(e.target.value)} required />
              </Field>
              <button type="submit" disabled={busy} className={btnCls}>
                {busy ? "Making…" : "Make it"}
              </button>
            </div>
            {runRecipe && (
              <p className="text-sm text-muted">
                {runNeeds.length > 0
                  ? <>This run will use: {runNeeds.map((n) => `${n.name} ${fmtQty(n.need, n.unit)}`).join(", ")}
                    {" "}— and make {fmtQty(Math.round(runRecipe.output_qty_base * (runBatchesNum || 0) * 1000) / 1000, runRecipe.output_unit)} of {runRecipe.output_ingredient_name}.
                    If any input is short in this branch, the run is refused and the message names what is missing.</>
                  : "This recipe has no input lines."}
              </p>
            )}
          </form>
        )}
      </Card>

      <Card title="Production history">
        {runs.length === 0 ? (
          <EmptyState icon="🏭" title="Nothing made yet">
            Every batch you make will be listed here with how much came out
            and what each unit cost to make.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">When</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Recipe</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Branch</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Made</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Cost per unit</th>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">By</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className="border-t border-line transition-colors duration-150 hover:bg-raised/45">
                    <td className="px-3.5 py-3 whitespace-nowrap text-muted">{new Date(r.created_at).toLocaleString("en-GB")}</td>
                    <td className="px-3.5 py-3 font-medium text-ink">{r.recipe_name} × {r.batches}</td>
                    <td className="px-3.5 py-3 text-ink2">{r.branch_name}</td>
                    <td className="px-3.5 py-3 tnum text-ink2">{fmtQty(r.output_qty_base, r.output_unit)} {r.output_ingredient_name}</td>
                    <td className="px-3.5 py-3 text-right tnum text-ink2">{money(r.unit_cost_paisa * factorOf(r.output_unit))} / {r.output_unit}</td>
                    <td className="px-3.5 py-3 text-ink2">{r.created_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
