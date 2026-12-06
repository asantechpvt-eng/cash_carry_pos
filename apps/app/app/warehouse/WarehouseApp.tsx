"use client";

// Warehouse (Train 36A) — the restaurant's store room on one
// screen. Header cards (stock value, items in stock, low stock,
// today's in/out), the stock list with section tags, a direct
// purchase form (supplier + arrived lines + bill number), a
// wastage form (reason required), physical stock counts with the
// large-variance flag shown BEFORE saving, a suppliers view
// (period totals + receipt history) and the period stock report
// (Opening + Purchases − Usage − Wastage ± Adjustments = Closing,
// tied to Train 31's stock in & out by construction).
//
// Everything reads and writes through /api/warehouse/*, which
// wraps the existing inventory machinery — this screen computes
// no stock truth of its own. Roles: owner / supervisor /
// purchaser (the APIs enforce the same list; anyone else gets a
// plain "not your screen" note here instead of dead forms).
//
// The purchaser works this screen from a phone, so the mobile
// rules of the role design pass apply: cards stack, tappables
// ≥44px in the touch band, tight padding on phones, no horizontal
// overflow at 390px. Desktop keeps the standard panel layout.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost, apiPut } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { countVariance, WAREHOUSE_ROLES } from "@/lib/warehouse";
import { formatStockQtyText } from "@/lib/stock-format";
import StockQty from "../components/StockQty";
import CountSheet from "../components/CountSheet";
import { NewSupplierPanel } from "../components/NewSupplierPanel";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  StatCard,
  btnCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../components/ui";
import {
  IconAlert,
  IconBanknote,
  IconInventory,
  IconReports,
} from "../components/icons";
import { QtyUnitInput, RateUnitInput } from "../components/UnitInputs";
import {
  baseQtyToEntered,
  defaultQtyMode,
  enteredQtyToBase,
  enteredRateToMilliPaisa,
  milliPaisaToEnteredRate,
  prefillQtyMode,
  qtyModesFor,
  rateModesFor,
  switcherIngredient,
  trimQty,
  type QtyMode,
  type RateMode,
} from "@/lib/unit-entry";
import { milliPaisaToBasePaisa } from "@/lib/inventory-custom";

function unitFactor(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}
function baseUnitOf(unit: string): string {
  if (unit === "kg" || unit === "g") return "g";
  if (unit === "l" || unit === "ml") return "ml";
  return "pcs";
}
function fmtQty(qty: number, unit: string): string {
  const f = unitFactor(unit);
  const v = f === 1 ? qty : qty / f;
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  return `${s} ${f === 1 ? baseUnitOf(unit) : unit}`;
}
function todayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
}
function monthStartPkt(): string {
  return `${todayPkt().slice(0, 8)}01`;
}
function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-PK", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
const TOUCH =
  "max-[1100px]:inline-flex max-[1100px]:min-h-11 max-[1100px]:items-center max-[1100px]:justify-center";
const TIGHT_CARD =
  "max-[640px]:[&_section]:p-4 max-[640px]:[&_section>div+div]:mt-3";

interface BranchRow { id: string; name: string }
interface IngredientRef {
  id: string; name: string; unit: string;
  base_unit: string | null;
  purchase_unit_label: string | null; purchase_unit_qty: number | null;
  cost_per_unit_paisa: number; cost_rate_milli_paisa: number;
  section_id: string | null; supplier_id: string | null;
}
interface SupplierRef { id: string; name: string }
interface Overview {
  branch_id: string;
  total_value_paisa: number;
  items_in_stock: number;
  ingredients_total: number;
  low_stock_count: number;
  today: { in_value_paisa: number; out_value_paisa: number; net_value_paisa: number };
  sections: { pending_demands: number } | null;
}
interface StockRow {
  ingredient_id: string; name: string; unit: string; base_unit: string;
  cost_per_unit_paisa: number; stock_qty: number; stock_value_paisa: number;
  reorder_level: number; low_stock: boolean;
  section_id: string | null; section_name: string | null; supplier_id: string | null;
}
interface StockData {
  sections_enabled: boolean;
  sections: { id: string; name: string }[];
  stock: StockRow[];
}
interface CountRow {
  id: string; branch_id: string; status: string; note: string | null;
  created_at: string; total_variance_value_paisa: number;
  counted_lines: number; total_lines: number;
  /* Train 43 (G12): section scope; null = all sections. */
  section_id: string | null; section_name: string | null;
}
interface CountLine {
  id: string; ingredient_id: string; ingredient_name: string; unit: string;
  counted_qty: number | null; expected_qty: number | null;
  variance_qty: number | null; variance_value_paisa: number | null;
}
interface CountDetail { count: CountRow & { branch_id: string }; lines: CountLine[]; total_variance_value_paisa: number }
interface SupplierRow {
  id: string; name: string; is_active: boolean;
  total_purchased_paisa: number; receipts_count: number; last_purchase_at: string | null;
}
interface ReceiptRow {
  id: string; supplier_id: string; supplier_name: string; branch_name: string;
  bill_no: string | null; note: string | null; created_at: string;
  created_by_name: string | null; total_paisa: number;
  lines: { ingredient_name: string; unit: string; qty_base: number; unit_cost_paisa: number }[];
}
interface ReportData {
  from: string; to: string | null; branch_id: string | null;
  opening_value_paisa: number; closing_value_paisa: number;
  lines: {
    purchases_paisa: number; returns_paisa: number; transfers_in_paisa: number;
    production_in_paisa: number; usage_paisa: number; wastage_paisa: number;
    transfers_out_paisa: number; production_out_paisa: number;
    adjustments_net_paisa: number; other_in_paisa: number; other_out_paisa: number;
    total_in_paisa: number; total_out_paisa: number; net_paisa: number;
  };
}

type Tab = "stock" | "purchase" | "wastage" | "count" | "suppliers" | "report";
const TABS: { id: Tab; label: string }[] = [
  { id: "stock", label: "Stock" },
  { id: "purchase", label: "Direct Purchase" },
  { id: "wastage", label: "Wastage" },
  { id: "count", label: "Stock Count" },
  { id: "suppliers", label: "Suppliers" },
  { id: "report", label: "Report" },
];

/** One Direct Purchase line as the form holds it: the typed strings
 *  plus the side of each unit toggle they were typed on (the
 *  unit-choice rule — qty [g | kg], rate [Rs per kg | Rs per g],
 *  both opening on the kg side). */
interface PurchaseLine {
  ingredient_id: string;
  qty: string; qtyMode: QtyMode;
  rateRs: string; rateMode: RateMode;
}

export default function WarehouseApp() {
  const [role, setRole] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [ingredients, setIngredients] = useState<IngredientRef[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRef[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [tab, setTab] = useState<Tab>("stock");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  // Stock tab.
  const [stockData, setStockData] = useState<StockData | null>(null);
  const [sectionFilter, setSectionFilter] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [search, setSearch] = useState("");

  // Purchase tab.
  const [pSupplier, setPSupplier] = useState("");
  const [pBillNo, setPBillNo] = useState("");
  const [pNote, setPNote] = useState("");
  const [pLines, setPLines] = useState<PurchaseLine[]>([]);

  // Wastage tab.
  const [wIngredient, setWIngredient] = useState("");
  const [wQty, setWQty] = useState("");
  const [wReason, setWReason] = useState("");
  const [wQtyMode, setWQtyMode] = useState<QtyMode>("base");
  /* Inline supplier create (owner order, Oct 22, 2026): the
   * "+ New supplier…" option in the purchase form's supplier
   * dropdown opens the shared NewSupplierPanel — name + phone
   * only; the typed purchase form is never touched by it. */
  const [newSupOpen, setNewSupOpen] = useState(false);

  // Count tab.
  const [counts, setCounts] = useState<CountRow[]>([]);
  const [countDetail, setCountDetail] = useState<CountDetail | null>(null);
  const [countInputs, setCountInputs] = useState<Record<string, string>>({});
  const [countModes, setCountModes] = useState<Record<string, QtyMode>>({});
  /* Train 43 (G12): sections (from references) feed the count-scope
   * picker; "" = an all-sections count. */
  const [sections, setSections] = useState<{ id: string; name: string }[]>([]);
  const [countScope, setCountScope] = useState("");
  const [showSheet, setShowSheet] = useState(false);
  const [sheetSystemQty, setSheetSystemQty] = useState(true);

  // Suppliers tab.
  const [supFrom, setSupFrom] = useState(monthStartPkt());
  const [supTo, setSupTo] = useState(todayPkt());
  const [supplierRows, setSupplierRows] = useState<SupplierRow[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [supFilter, setSupFilter] = useState("");

  // Report tab.
  const [repFrom, setRepFrom] = useState(todayPkt());
  const [repTo, setRepTo] = useState(todayPkt());
  const [repAllBranches, setRepAllBranches] = useState(false);
  const [report, setReport] = useState<ReportData | null>(null);

  const ingredientById = useMemo(
    () => new Map(ingredients.map((i) => [i.id, i])),
    [ingredients],
  );

  const loadOverview = useCallback(async (branch: string) => {
    const d = await apiGet<Overview>(`/api/warehouse/overview?branchId=${branch}`);
    setOverview(d);
  }, []);

  const loadStock = useCallback(async (branch: string) => {
    const d = await apiGet<StockData>(`/api/warehouse/stock?branchId=${branch}`);
    setStockData(d);
  }, []);

  const loadCounts = useCallback(async (branch: string) => {
    const d = await apiGet<{ counts: CountRow[] }>(`/api/warehouse/counts?branchId=${branch}`);
    setCounts(d.counts);
  }, []);

  const refresh = useCallback(async (branch: string) => {
    await Promise.all([loadOverview(branch), loadStock(branch), loadCounts(branch)]);
  }, [loadOverview, loadStock, loadCounts]);

  useEffect(() => {
    void (async () => {
      try {
        const me = await apiGet<{ role?: string | null }>("/api/me");
        const myRole = me.role ?? null;
        setRole(myRole);
        if (!myRole || !(WAREHOUSE_ROLES as readonly string[]).includes(myRole)) {
          setDenied(true);
          return;
        }
        const [b, refs] = await Promise.all([
          apiGet<{ branches: BranchRow[] }>("/api/branches"),
          apiGet<{
            ingredients: IngredientRef[];
            suppliers: SupplierRef[];
            sections?: { id: string; name: string }[];
          }>("/api/warehouse/references"),
        ]);
        const active = b.branches;
        setBranches(active);
        setIngredients(refs.ingredients);
        setSuppliers(refs.suppliers);
        setSections(refs.sections ?? []);
        const first = active[0]?.id ?? "";
        setBranchId(first);
        if (first) await refresh(first);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load the warehouse");
      }
    })();
  }, [refresh]);

  const onBranchChange = async (next: string) => {
    setBranchId(next);
    setCountDetail(null);
    setCountInputs({});
    try {
      await refresh(next);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load this branch");
    }
  };

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
  };

  /* ------------------------- stock tab ------------------------- */
  const visibleStock = useMemo(() => {
    const rows = stockData?.stock ?? [];
    const text = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (sectionFilter === "none" && r.section_id !== null) return false;
      if (sectionFilter && sectionFilter !== "none" && r.section_id !== sectionFilter) return false;
      if (lowOnly && !r.low_stock) return false;
      if (text && !r.name.toLowerCase().includes(text)) return false;
      return true;
    });
  }, [stockData, sectionFilter, lowOnly, search]);

  /* ------------------------- purchase ------------------------- */
  /** One Direct Purchase line in storage terms: the quantity in
   *  base units and the rate as integer paisa per base unit — the
   *  exact pair the purchases API stores — converted from whichever
   *  side of the two toggles the purchaser typed on (lib/unit-entry
   *  exact maths; 5 kg at Rs 650 per kg and 5000 g at Rs 0.65 per g
   *  land on the same pair). Null while the line is not a valid
   *  pair yet. */
  const purchaseLineBase = (l: PurchaseLine) => {
    const ing = ingredientById.get(l.ingredient_id);
    if (!ing) return null;
    const sw = switcherIngredient(ing);
    const qty = Number(l.qty);
    const rs = Number(l.rateRs);
    if (!Number.isFinite(qty) || !Number.isFinite(rs)) return null;
    return {
      ing,
      sw,
      qtyBase: enteredQtyToBase(qty, l.qtyMode, sw),
      unitCostPaisa: milliPaisaToBasePaisa(enteredRateToMilliPaisa(rs, l.rateMode, sw)),
    };
  };
  const addPurchaseLine = (ingredientId = "") => {
    const ing = ingredientById.get(ingredientId);
    const sw = ing ? switcherIngredient(ing) : null;
    setPLines((prev) => [
      ...prev,
      {
        ingredient_id: ingredientId,
        qty: "",
        qtyMode: sw ? defaultQtyMode(sw) : "base",
        // The standing rate pre-filled per HUMAN unit — Rs 640 per
        // kg, never the per-gram figure (owner simplicity rule).
        rateRs: ing && sw ? trimQty(milliPaisaToEnteredRate(ing.cost_rate_milli_paisa, "perEntry", sw)) : "",
        rateMode: "perEntry" as RateMode,
      },
    ]);
  };
  const purchaseTotalPaisa = useMemo(() => {
    let total = 0;
    for (const l of pLines) {
      const base = purchaseLineBase(l);
      if (!base) continue;
      if (!(Number(l.qty) > 0) || !(Number(l.rateRs) >= 0)) continue;
      total += Math.round(base.qtyBase * base.unitCostPaisa);
    }
    return total;
  }, [pLines, ingredientById]);

  const submitPurchase = async () => {
    if (!pSupplier) return setError("Pick the supplier first");
    if (pLines.length === 0) return setError("Add at least one item line");
    const lines: { ingredientId: string; qtyBase: number; unitCostPaisa: number }[] = [];
    for (let i = 0; i < pLines.length; i++) {
      const l = pLines[i];
      const ing = ingredientById.get(l.ingredient_id);
      if (!ing) return setError(`Line ${i + 1}: pick an ingredient`);
      const qty = Number(l.qty);
      if (!Number.isFinite(qty) || qty <= 0) return setError(`Line ${i + 1}: quantity must be above 0`);
      const rs = Number(l.rateRs);
      if (!Number.isFinite(rs) || rs < 0) return setError(`Line ${i + 1}: rate must be 0 or more`);
      const base = purchaseLineBase(l);
      if (!base) return setError(`Line ${i + 1}: quantity and rate must be numbers`);
      lines.push({
        ingredientId: ing.id,
        qtyBase: base.qtyBase,
        unitCostPaisa: base.unitCostPaisa,
      });
    }
    setBusy(true);
    try {
      const d = await apiPost<{ purchaseOrder: { total_received_paisa: number } }>(
        "/api/warehouse/purchases",
        {
          supplierId: pSupplier,
          branchId,
          billNo: pBillNo.trim() || undefined,
          note: pNote.trim() || undefined,
          lines,
        },
      );
      flash(`Purchase saved — stock updated (${formatPaisa(d.purchaseOrder.total_received_paisa)}).`);
      setPLines([]);
      setPBillNo("");
      setPNote("");
      await refresh(branchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the purchase");
    } finally {
      setBusy(false);
    }
  };

  /** Inline supplier create (shared NewSupplierPanel — the panel
   *  POSTs name + phone to the existing suppliers API; create is
   *  open to the purchaser too, supplierCreateGate). The new
   *  supplier is appended to the dropdown and selected. The
   *  purchase lines, bill number and note are separate state and
   *  are never touched here — what was typed stays typed. */
  const handleSupplierCreated = (s: SupplierRef) => {
    setSuppliers((prev) =>
      [...prev, { id: s.id, name: s.name }].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    );
    setPSupplier(s.id);
    setNewSupOpen(false);
    flash(`Supplier "${s.name}" added and selected.`);
  };

  /* ------------------------- wastage ------------------------- */
  const submitWastage = async () => {
    const ing = ingredientById.get(wIngredient);
    if (!ing) return setError("Pick the item first");
    const qty = Number(wQty);
    if (!Number.isFinite(qty) || qty <= 0) return setError("Quantity must be above 0");
    if (!wReason.trim()) return setError("A reason is required for wastage");
    const qtyBase = enteredQtyToBase(qty, wQtyMode, switcherIngredient(ing));
    setBusy(true);
    try {
      await apiPost("/api/warehouse/wastage", {
        branchId,
        ingredientId: ing.id,
        qtyBase,
        reason: wReason.trim(),
      });
      flash(`Wastage recorded — ${ing.name}, ${fmtQty(qtyBase, ing.unit)}.`);
      setWQty("");
      setWReason("");
      await refresh(branchId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to record wastage");
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------- counts ------------------------- */
  const openCount = async () => {
    setBusy(true);
    try {
      const d = await apiPost<{ count: CountRow }>("/api/warehouse/counts", {
        branchId,
        sectionId: countScope || undefined,
      });
      flash("Stock count started — enter the counted quantities.");
      await loadCounts(branchId);
      await openCountDetail(d.count.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start the count");
    } finally {
      setBusy(false);
    }
  };
  const openCountDetail = async (id: string) => {
    try {
      const d = await apiGet<CountDetail>(`/api/warehouse/counts/${id}`);
      setCountDetail(d);
      setShowSheet(false);
      const inputs: Record<string, string> = {};
      const modes: Record<string, QtyMode> = {};
      for (const l of d.lines) {
        const ing = ingredientById.get(l.ingredient_id);
        if (!ing) continue;
        const sw = switcherIngredient(ing);
        /* A saved counted figure opens on its cleaner side (1.2 kg,
         * not 1200 g); an uncounted line opens on the kg side like
         * every fresh stock entry. */
        const mode = l.counted_qty !== null ? prefillQtyMode(l.counted_qty, sw) : defaultQtyMode(sw);
        modes[l.ingredient_id] = mode;
        if (l.counted_qty !== null) {
          inputs[l.ingredient_id] = trimQty(baseQtyToEntered(l.counted_qty, mode, sw));
        }
      }
      setCountInputs(inputs);
      setCountModes(modes);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to open the count");
    }
  };
  const saveCount = async () => {
    if (!countDetail) return;
    const lines = countDetail.lines.map((l) => {
      const raw = countInputs[l.ingredient_id];
      if (raw === undefined || raw.trim() === "") {
        return { ingredientId: l.ingredient_id, countedQty: null };
      }
      const ing = ingredientById.get(l.ingredient_id);
      const v = Number(raw);
      if (!ing || !Number.isFinite(v)) {
        return { ingredientId: l.ingredient_id, countedQty: null };
      }
      const sw = switcherIngredient(ing);
      return {
        ingredientId: l.ingredient_id,
        countedQty: enteredQtyToBase(v, countModes[l.ingredient_id] ?? defaultQtyMode(sw), sw),
      };
    });
    setBusy(true);
    try {
      const d = await apiPut<CountDetail>(`/api/warehouse/counts/${countDetail.count.id}`, { lines });
      setCountDetail(d);
      flash("Counted quantities saved. Review the flagged lines, then close the count to post the differences.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the count");
    } finally {
      setBusy(false);
    }
  };
  const closeCount = async () => {
    if (!countDetail) return;
    setBusy(true);
    try {
      const d = await apiPost<CountDetail>(`/api/warehouse/counts/${countDetail.count.id}/close`, {});
      setCountDetail(d);
      flash("Count closed — the differences are posted to stock.");
      await Promise.all([loadCounts(branchId), loadOverview(branchId), loadStock(branchId)]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to close the count");
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------- suppliers ------------------------- */
  const loadSuppliers = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (supFrom) qs.set("from", supFrom);
      if (supTo) qs.set("to", supTo);
      if (supFilter) qs.set("supplierId", supFilter);
      const d = await apiGet<{ suppliers: SupplierRow[]; receipts: ReceiptRow[] }>(
        `/api/warehouse/suppliers?${qs.toString()}`,
      );
      setSupplierRows(d.suppliers);
      setReceipts(d.receipts);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load suppliers");
    }
  }, [supFrom, supTo, supFilter]);

  useEffect(() => {
    if (tab === "suppliers" && role && !denied) void loadSuppliers();
  }, [tab, role, denied, loadSuppliers]);

  /* ------------------------- report ------------------------- */
  const loadReport = async () => {
    try {
      const qs = new URLSearchParams();
      if (repFrom) qs.set("from", repFrom);
      if (repTo) qs.set("to", repTo);
      if (!repAllBranches && branchId) qs.set("branchId", branchId);
      const d = await apiGet<{ report: ReportData }>(`/api/warehouse/report?${qs.toString()}`);
      setReport(d.report);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the report");
    }
  };
  useEffect(() => {
    if (tab === "report" && role && !denied) void loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, role, denied, repAllBranches, branchId]);

  if (denied) {
    return (
      <div className="space-y-4">
        <PageHeader title="Warehouse" subtitle="The restaurant's store room — stock, purchases, wastage, counts, suppliers and reports." />
        <EmptyNote>
          This screen is for the owner, supervisor and purchaser. Your role ({role ?? "—"}) does not include warehouse access.
        </EmptyNote>
      </div>
    );
  }

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "";
  const wIng = ingredientById.get(wIngredient);
  const wStockRow = stockData?.stock.find((r) => r.ingredient_id === wIngredient);

  return (
    <div className={`space-y-4 sm:space-y-5 ${TIGHT_CARD}`}>
      <PageHeader
        title="Warehouse"
        subtitle="The store room: stock, direct purchases, wastage, counts, suppliers and the period report — every figure from the same ledger the Inventory page reads."
        actions={
          branches.length > 1 ? (
            <label className="text-sm font-medium text-ink2">
              Branch
              <select
                className={`${selectCls} ${TOUCH} ml-2 w-auto`}
                value={branchId}
                onChange={(e) => void onBranchChange(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </label>
          ) : undefined
        }
      />

      <ErrorBox error={error} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">
          {notice}
        </p>
      )}

      {overview && (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-5">
          <StatCard
            label="Total stock value"
            value={formatPaisa(overview.total_value_paisa)}
            sub={branchName || "This branch"}
            icon={<IconInventory className="h-5 w-5" />}
          />
          <StatCard
            label="Items in stock"
            value={String(overview.items_in_stock)}
            sub={`of ${overview.ingredients_total} ingredients`}
            icon={<IconInventory className="h-5 w-5" />}
          />
          <StatCard
            label="Low stock"
            value={String(overview.low_stock_count)}
            sub={overview.low_stock_count > 0 ? "At or below reorder level" : "Nothing is low"}
            icon={<IconAlert className="h-5 w-5" />}
            tone="text-amber-300 bg-amber-500/12"
            alert={overview.low_stock_count > 0}
          />
          <StatCard
            label="Stock in — today"
            value={formatPaisa(overview.today.in_value_paisa)}
            sub="Purchases and returns in"
            icon={<IconBanknote className="h-5 w-5" />}
          />
          <StatCard
            label="Stock out — today"
            value={formatPaisa(overview.today.out_value_paisa)}
            sub="Sales use, wastage and out"
            icon={<IconReports className="h-5 w-5" />}
          />
        </div>
      )}

      {overview?.sections && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-panel px-4 py-3 shadow-sm">
          <Pill tone={overview.sections.pending_demands > 0 ? "amber" : "neutral"}>
            {overview.sections.pending_demands} section demand{overview.sections.pending_demands === 1 ? "" : "s"} waiting
          </Pill>
          <p className="text-sm text-muted">
            Sections raise demands; approving and receiving them happens in the Demands book.
          </p>
          <Link href="/demands" className={`${btnGhostCls} ${TOUCH} ml-auto`}>
            Open Demands →
          </Link>
        </div>
      )}

      <div className="flex gap-1.5 overflow-x-auto pb-1" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-11 shrink-0 rounded-lg px-3.5 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
              tab === t.id
                ? "bg-grad-primary text-white shadow-sm"
                : "bg-inset text-muted hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "stock" && (
        <Card title={`Stock — ${branchName || "branch"}`}>
          <div className="mb-3 flex flex-wrap items-end gap-2">
            {stockData?.sections_enabled && (
              <label className="text-sm font-medium text-ink2">
                Section
                <select
                  className={`${selectCls} ${TOUCH} w-auto min-w-40`}
                  value={sectionFilter}
                  onChange={(e) => setSectionFilter(e.target.value)}
                >
                  <option value="">All sections</option>
                  {stockData.sections.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                  <option value="none">No section</option>
                </select>
              </label>
            )}
            <label className="text-sm font-medium text-ink2">
              Search
              <input
                className={`${inputCls} w-44`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Ingredient name"
              />
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-ink2">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={lowOnly}
                onChange={(e) => setLowOnly(e.target.checked)}
              />
              Low stock only
            </label>
          </div>
          {visibleStock.length === 0 ? (
            <EmptyNote>No stock rows match these filters.</EmptyNote>
          ) : (
            <div className="divide-y divide-line">
              {visibleStock.map((r) => (
                <div key={r.ingredient_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                  <div className="min-w-0 flex-1 basis-44">
                    <p className="break-words text-sm font-semibold text-ink">{r.name}</p>
                    <p className="text-xs text-faint">
                      {r.section_name ?? "No section"}
                      {r.low_stock && <span className="ml-2 font-semibold text-amber-300">Low stock</span>}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="tnum text-sm font-semibold text-ink"><StockQty qty={r.stock_qty} baseUnit={r.base_unit} /></p>
                    <p className="text-xs text-faint">in stock</p>
                  </div>
                  <div className="text-right">
                    <p className="tnum text-sm text-ink2">{formatPaisa(r.cost_per_unit_paisa)} / {baseUnitOf(r.unit)}</p>
                    <p className="text-xs text-faint">rate</p>
                  </div>
                  <div className="w-24 text-right">
                    <p className="tnum text-sm font-semibold text-ink">{formatPaisa(r.stock_value_paisa)}</p>
                    <p className="text-xs text-faint">value</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === "purchase" && (
        <Card title="Direct purchase — goods that just arrived">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Supplier">
              <select
                className={`${selectCls} ${TOUCH}`}
                value={pSupplier}
                onChange={(e) => {
                  if (e.target.value === "__new_supplier") {
                    setNewSupOpen(true);
                    return;
                  }
                  setPSupplier(e.target.value);
                }}
              >
                <option value="">Pick a supplier…</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
                <option value="__new_supplier">+ New supplier…</option>
              </select>
            </Field>
            <Field label="Bill number (optional)">
              <input className={inputCls} value={pBillNo} onChange={(e) => setPBillNo(e.target.value)} placeholder="Supplier bill no." />
            </Field>
            <Field label="Note (optional)">
              <input className={inputCls} value={pNote} onChange={(e) => setPNote(e.target.value)} placeholder="Any note" />
            </Field>
          </div>
          {newSupOpen && (
            <NewSupplierPanel
              layout="grid"
              className="mt-3"
              buttonCls={TOUCH}
              onCreated={handleSupplierCreated}
              onCancel={() => setNewSupOpen(false)}
            />
          )}
          <div className="mt-4 space-y-2">
            {pLines.map((l, i) => {
              const ing = ingredientById.get(l.ingredient_id);
              const sw = ing ? switcherIngredient(ing) : null;
              const base = purchaseLineBase(l);
              const showPlain = !!ing && !!sw && !!base && Number(l.qty) > 0 && Number(l.rateRs) >= 0;
              const qtyLabel = sw ? qtyModesFor(sw).find((m) => m.mode === l.qtyMode)?.label ?? "" : "";
              const rateLabel = sw ? rateModesFor(sw).find((m) => m.mode === l.rateMode)?.label ?? "" : "";
              return (
                <div key={i} className="rounded-xl border border-line bg-inset/40 p-2.5">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-44 flex-1 text-sm font-medium text-ink2">
                      Item
                      <select
                        className={`${selectCls} ${TOUCH}`}
                        value={l.ingredient_id}
                        onChange={(e) => {
                          const id = e.target.value;
                          const next = ingredientById.get(id);
                          const nsw = next ? switcherIngredient(next) : null;
                          setPLines((prev) => prev.map((p, j) => j === i ? {
                            ...p,
                            ingredient_id: id,
                            qtyMode: nsw ? defaultQtyMode(nsw) : "base",
                            rateMode: "perEntry" as RateMode,
                            rateRs: p.rateRs || (next && nsw ? trimQty(milliPaisaToEnteredRate(next.cost_rate_milli_paisa, "perEntry", nsw)) : ""),
                          } : p));
                        }}
                      >
                        <option value="">Pick an item…</option>
                        {ingredients.map((x) => (
                          <option key={x.id} value={x.id}>{x.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="w-48 text-sm font-medium text-ink2">
                      Qty
                      {ing && sw ? (
                        <QtyUnitInput
                          ingredient={sw}
                          value={l.qty}
                          mode={l.qtyMode}
                          onChange={(v, m) => setPLines((prev) => prev.map((p, j) => j === i ? { ...p, qty: v, qtyMode: m } : p))}
                          placeholder="0"
                hideLiveLine
                        />
                      ) : (
                        <input
                          className={inputCls}
                          inputMode="decimal"
                          value={l.qty}
                          onChange={(e) => setPLines((prev) => prev.map((p, j) => j === i ? { ...p, qty: e.target.value } : p))}
                          placeholder="0"
                        />
                      )}
                    </label>
                    <label className="w-56 text-sm font-medium text-ink2">
                      Rate
                      {ing && sw ? (
                        <RateUnitInput
                          ingredient={sw}
                          value={l.rateRs}
                          mode={l.rateMode}
                          onChange={(v, m) => setPLines((prev) => prev.map((p, j) => j === i ? { ...p, rateRs: v, rateMode: m } : p))}
                          placeholder="0"
                        />
                      ) : (
                        <input
                          className={inputCls}
                          inputMode="decimal"
                          value={l.rateRs}
                          onChange={(e) => setPLines((prev) => prev.map((p, j) => j === i ? { ...p, rateRs: e.target.value } : p))}
                          placeholder="0"
                        />
                      )}
                    </label>
                    <button
                      type="button"
                      className={`${btnGhostCls} ${TOUCH} mb-0.5`}
                      onClick={() => setPLines((prev) => prev.filter((_, j) => j !== i))}
                    >
                      Remove
                    </button>
                  </div>
                  {/* The bill-matching plain line (owner simplicity
                      rule): what was typed, in the bill's own terms,
                      plus what lands in stock — no mental maths. */}
                  {showPlain && base && ing && (
                    <p className="tnum mt-2 text-sm text-ink2">
                      = {trimQty(Number(l.qty))} {qtyLabel} · Rs {trimQty(Number(l.rateRs))} {rateLabel} ·{" "}
                      <span className="font-semibold text-ink">Total {formatPaisa(Math.round(base.qtyBase * base.unitCostPaisa))}</span>
                      {unitFactor(sw?.unit ?? "pcs") > 1 && (
                        <> · = {trimQty(base.qtyBase)} {baseUnitOf(ing.unit)} in stock</>
                      )}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={() => addPurchaseLine()}>
              + Add item
            </button>
            <p className="tnum ml-auto text-sm text-muted">
              Total: <span className="font-bold text-ink">{formatPaisa(purchaseTotalPaisa)}</span>
            </p>
            <button type="button" className={`${btnCls} ${TOUCH}`} disabled={busy} onClick={() => void submitPurchase()}>
              Save purchase — stock in
            </button>
          </div>
          <p className="mt-2 text-xs text-faint">
            The rate is the price on the supplier&rsquo;s bill for this delivery. Saving it does not change the ingredient&rsquo;s standing rate.
          </p>
        </Card>
      )}

      {tab === "wastage" && (
        <Card title="Wastage — spoiled or damaged stock">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Item">
              <select
                className={`${selectCls} ${TOUCH}`}
                value={wIngredient}
                onChange={(e) => {
                  setWIngredient(e.target.value);
                  const next = ingredientById.get(e.target.value);
                  setWQtyMode(next ? defaultQtyMode(switcherIngredient(next)) : "base");
                }}
              >
                <option value="">Pick an item…</option>
                {ingredients.map((x) => (
                  <option key={x.id} value={x.id}>{x.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Quantity" hint={wStockRow ? `In stock now: ${formatStockQtyText(wStockRow.stock_qty, wStockRow.base_unit)}` : undefined}>
              {wIng ? (
                <QtyUnitInput
                  ingredient={switcherIngredient(wIng)}
                  value={wQty}
                  mode={wQtyMode}
                  onChange={(v, m) => { setWQty(v); setWQtyMode(m); }}
                  placeholder="0"
                hideLiveLine
                />
              ) : (
                <input className={inputCls} inputMode="decimal" value={wQty} onChange={(e) => setWQty(e.target.value)} placeholder="0" />
              )}
            </Field>
            <Field label="Reason (required)">
              <input className={inputCls} value={wReason} onChange={(e) => setWReason(e.target.value)} placeholder="e.g. Spoiled in storage" />
            </Field>
          </div>
          {wIng && Number(wQty) > 0 && unitFactor(switcherIngredient(wIng).unit) > 1 && (
            <p className="tnum mt-2 text-xs text-faint">
              = {trimQty(enteredQtyToBase(Number(wQty), wQtyMode, switcherIngredient(wIng)))} {baseUnitOf(wIng.unit)} will be taken out of stock
            </p>
          )}
          <div className="mt-3">
            <button type="button" className={`${btnCls} ${TOUCH}`} disabled={busy} onClick={() => void submitWastage()}>
              Record wastage
            </button>
          </div>
        </Card>
      )}

      {tab === "count" && (
        <div className="space-y-4">
          <Card
            title={`Stock counts — ${branchName || "branch"}`}
            action={
              <button type="button" className={`${btnCls} ${TOUCH}`} disabled={busy} onClick={() => void openCount()}>
                Start a count
              </button>
            }
          >
            {sections.length > 0 && (
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <Field label="Count scope">
                  <select className={inputCls} value={countScope} onChange={(e) => setCountScope(e.target.value)}>
                    <option value="">All sections</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>{s.name} only</option>
                    ))}
                  </select>
                </Field>
                <p className="pb-2 text-xs text-faint">
                  A section count lists only that section&apos;s items — print its
                  sheet and count on paper in the store.
                </p>
              </div>
            )}
            {counts.length === 0 ? (
              <EmptyNote>No counts yet for this branch.</EmptyNote>
            ) : (
              <div className="divide-y divide-line">
                {counts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void openCountDetail(c.id)}
                    className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left transition hover:bg-raised/40"
                  >
                    <Pill tone={c.status === "open" ? "amber" : "green"}>
                      {c.status === "open" ? "Open" : "Closed"}
                    </Pill>
                    <span className="text-sm font-medium text-ink">{fmtDateTime(c.created_at)}</span>
                    <span className="text-xs text-faint">{c.section_name ?? "All sections"}</span>
                    <span className="text-xs text-faint">{c.counted_lines} of {c.total_lines} counted</span>
                    {c.status === "closed" && (
                      <span className="tnum ml-auto text-sm text-ink2">
                        Variance {formatPaisa(c.total_variance_value_paisa)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </Card>

          {countDetail && (
            <Card
              title={countDetail.count.status === "open" ? "Count in progress" : "Count result"}
              action={
                countDetail.count.status === "open" ? (
                  <div className="flex gap-2">
                    <button type="button" className={`${btnGhostCls} ${TOUCH}`} disabled={busy} onClick={() => void saveCount()}>
                      Save counts
                    </button>
                    <button type="button" className={`${btnCls} ${TOUCH}`} disabled={busy} onClick={() => void closeCount()}>
                      Close count — post differences
                    </button>
                  </div>
                ) : undefined
              }
            >
              <div className="divide-y divide-line">
                {countDetail.lines.map((l) => {
                  const ing = ingredientById.get(l.ingredient_id);
                  const rate = ing?.cost_per_unit_paisa ?? 0;
                  const open = countDetail.count.status === "open";
                  const raw = countInputs[l.ingredient_id];
                  const csw = ing ? switcherIngredient(ing) : null;
                  const cmode = csw ? countModes[l.ingredient_id] ?? defaultQtyMode(csw) : "base";
                  const countedBase = raw !== undefined && raw.trim() !== "" && Number.isFinite(Number(raw)) && csw
                    ? enteredQtyToBase(Number(raw), cmode, csw)
                    : null;
                  const live = open && countedBase !== null && l.expected_qty !== null
                    ? countVariance(l.expected_qty, countedBase, rate)
                    : null;
                  const closedVar = !open && l.variance_qty !== null
                    ? { qty: l.variance_qty, value: l.variance_value_paisa ?? 0 }
                    : null;
                  return (
                    <div key={l.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 ${live?.flagged ? "rounded-lg bg-amber-500/[0.07] px-2" : ""}`}>
                      <div className="min-w-0 flex-1 basis-40">
                        <p className="truncate text-sm font-semibold text-ink">{l.ingredient_name}</p>
                        <p className="text-xs text-faint">
                          Expected {l.expected_qty !== null ? <StockQty qty={l.expected_qty} baseUnit={baseUnitOf(l.unit)} /> : "—"}
                        </p>
                      </div>
                      {live?.flagged && <Pill tone="amber">Large variance — check</Pill>}
                      {open ? (
                        csw ? (
                          <div className="w-56">
                            <QtyUnitInput
                              ingredient={csw}
                              value={raw ?? ""}
                              mode={cmode}
                              onChange={(v, m) => {
                                setCountInputs((prev) => ({ ...prev, [l.ingredient_id]: v }));
                                setCountModes((prev) => ({ ...prev, [l.ingredient_id]: m }));
                              }}
                              placeholder="Counted"
                            />
                          </div>
                        ) : (
                          <label className="flex items-center gap-2 text-sm text-ink2">
                            <input
                              className="w-24 rounded-xl border border-line bg-inset px-3 py-2.5 text-base text-ink outline-none field-focus focus:ring-2"
                              inputMode="decimal"
                              value={raw ?? ""}
                              onChange={(e) => setCountInputs((prev) => ({ ...prev, [l.ingredient_id]: e.target.value }))}
                              placeholder={`Counted (${l.unit})`}
                              aria-label={`Counted quantity for ${l.ingredient_name}`}
                            />
                            <span className="text-xs text-faint">{l.unit}</span>
                          </label>
                        )
                      ) : (
                        <p className="tnum text-sm text-ink2">
                          Counted {l.counted_qty !== null ? fmtQty(l.counted_qty, l.unit) : "—"}
                        </p>
                      )}
                      {(live || closedVar) && (
                        <p className="tnum w-36 text-right text-sm font-semibold text-ink">
                          {live
                            ? `${live.variance_qty > 0 ? "+" : ""}${fmtQty(live.variance_qty, l.unit)} · ${formatPaisa(live.variance_value_paisa)}`
                            : `${(closedVar as { qty: number }).qty > 0 ? "+" : ""}${fmtQty((closedVar as { qty: number }).qty, l.unit)} · ${formatPaisa((closedVar as { value: number }).value)}`}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
              {countDetail.count.status === "closed" && (
                <p className="tnum mt-3 text-sm font-semibold text-ink">
                  Total variance: {formatPaisa(countDetail.total_variance_value_paisa)}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3">
                <span className="text-sm text-muted">
                  Scope: <strong className="text-ink">{countDetail.count.section_name ?? "All sections"}</strong>
                </span>
                <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={() => setShowSheet((v) => !v)}>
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
                <div className="mt-3">
                  <CountSheet
                    branchName={branchName}
                    sectionName={countDetail.count.section_name}
                    openedAt={countDetail.count.created_at}
                    lines={countDetail.lines.map((l) => ({
                      ingredient_name: l.ingredient_name,
                      unit: l.unit,
                      base_unit: baseUnitOf(l.unit),
                      expected_qty: l.expected_qty,
                    }))}
                    showSystemQty={sheetSystemQty}
                    onClose={() => setShowSheet(false)}
                  />
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {tab === "suppliers" && (
        <div className="space-y-4">
          <Card title="Suppliers — purchases in the period">
            <div className="mb-3 flex flex-wrap items-end gap-2">
              <Field label="From">
                <input type="date" className={inputCls} value={supFrom} onChange={(e) => setSupFrom(e.target.value)} />
              </Field>
              <Field label="To">
                <input type="date" className={inputCls} value={supTo} onChange={(e) => setSupTo(e.target.value)} />
              </Field>
              <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={() => { setSupFilter(""); }}>
                All suppliers
              </button>
            </div>
            {supplierRows.length === 0 ? (
              <EmptyNote>No suppliers yet — add them from Inventory → Suppliers.</EmptyNote>
            ) : (
              <div className="divide-y divide-line">
                {supplierRows.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSupFilter(s.id === supFilter ? "" : s.id)}
                    className={`flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left transition hover:bg-raised/40 ${supFilter === s.id ? "rounded-lg bg-raised/50 px-2" : ""}`}
                  >
                    <span className="min-w-0 flex-1 basis-40 truncate text-sm font-semibold text-ink">
                      {s.name}
                      {!s.is_active && <span className="ml-2 text-xs font-normal text-faint">(inactive)</span>}
                    </span>
                    <span className="text-xs text-faint">
                      {s.receipts_count} deliver{s.receipts_count === 1 ? "y" : "ies"} · last: {s.last_purchase_at ? fmtDate(s.last_purchase_at) : "never"}
                    </span>
                    <span className="tnum w-28 text-right text-sm font-bold text-ink">{formatPaisa(s.total_purchased_paisa)}</span>
                  </button>
                ))}
              </div>
            )}
          </Card>
          <Card title="Purchase history">
            {receipts.length === 0 ? (
              <EmptyNote>No deliveries in this period.</EmptyNote>
            ) : (
              <div className="divide-y divide-line">
                {receipts.map((r) => (
                  <div key={r.id} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="text-sm font-semibold text-ink">{r.supplier_name}</p>
                      {r.bill_no && <Pill tone="neutral">Bill {r.bill_no}</Pill>}
                      <span className="text-xs text-faint">
                        {fmtDateTime(r.created_at)} · {r.branch_name}{r.created_by_name ? ` · received by ${r.created_by_name}` : ""}
                      </span>
                      <span className="tnum ml-auto text-sm font-bold text-ink">{formatPaisa(r.total_paisa)}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      {r.lines.map((l) => `${l.ingredient_name} ${fmtQty(l.qty_base, l.unit)}`).join(" · ")}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === "report" && (
        <Card title="Warehouse report — stock value in and out">
          <div className="mb-3 flex flex-wrap items-end gap-2">
            <Field label="From">
              <input type="date" className={inputCls} value={repFrom} onChange={(e) => setRepFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input type="date" className={inputCls} value={repTo} onChange={(e) => setRepTo(e.target.value)} />
            </Field>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-ink2">
              <input type="checkbox" className="h-4 w-4" checked={repAllBranches} onChange={(e) => setRepAllBranches(e.target.checked)} />
              All branches
            </label>
            <button type="button" className={`${btnGhostCls} ${TOUCH}`} onClick={() => void loadReport()}>
              Refresh
            </button>
          </div>
          {report && (
            <div className="divide-y divide-line text-sm">
              <ReportRow label="Opening stock value" value={report.opening_value_paisa} bold />
              <ReportRow label="+ Purchases" value={report.lines.purchases_paisa} />
              {report.lines.returns_paisa !== 0 && <ReportRow label="+ Returns (refunds back in)" value={report.lines.returns_paisa} />}
              {report.lines.transfers_in_paisa !== 0 && <ReportRow label="+ Transfers in" value={report.lines.transfers_in_paisa} />}
              {report.lines.production_in_paisa !== 0 && <ReportRow label="+ Production output" value={report.lines.production_in_paisa} />}
              {report.lines.other_in_paisa !== 0 && <ReportRow label="+ Other in" value={report.lines.other_in_paisa} />}
              <ReportRow label="− Usage (sales)" value={-report.lines.usage_paisa} />
              <ReportRow label="− Wastage" value={-report.lines.wastage_paisa} />
              {report.lines.transfers_out_paisa !== 0 && <ReportRow label="− Transfers out" value={-report.lines.transfers_out_paisa} />}
              {report.lines.production_out_paisa !== 0 && <ReportRow label="− Production use" value={-report.lines.production_out_paisa} />}
              {report.lines.other_out_paisa !== 0 && <ReportRow label="− Other out" value={-report.lines.other_out_paisa} />}
              <ReportRow
                label="± Adjustments & counts"
                value={report.lines.adjustments_net_paisa}
              />
              <ReportRow label="Closing stock value" value={report.closing_value_paisa} bold />
            </div>
          )}
          <p className="mt-2 text-xs text-faint">
            Opening is the ledger&rsquo;s value before {report?.from ?? "the period"}; every line above is the same
            movement the Stock in &amp; out card on the Inventory page reports for this period.
          </p>
        </Card>
      )}
    </div>
  );
}

function ReportRow({ label, value, bold = false }: { label: string; value: number; bold?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className={bold ? "font-bold text-ink" : "text-ink2"}>{label}</span>
      <span className={`tnum ${bold ? "font-bold text-ink" : "text-ink2"}`}>{formatPaisa(value)}</span>
    </div>
  );
}
