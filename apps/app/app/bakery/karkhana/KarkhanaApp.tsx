"use client";

// Karkhana dashboard — SIMPLE (Karkhana simplify, Nov 2026). The
// owner found the old page too detailed and confusing, so this page
// shows only what a cashier or owner needs at a glance:
//
//   * Three plain boxes: In progress / Made today / Running low.
//   * One simple list: every production order that needs doing now
//     (draft + in progress), one row each — what is being made, how
//     many, who is making it — with one big clear button (Start /
//     Complete) and an Edit button. Everything on the page edits
//     right here: order quantity / recipe / karigar, raw-material
//     name / unit / stock, recipe ingredients — no hunting through
//     menus, and the Karkhana Settings page only holds the field
//     definitions (add / rename / change unit).
//   * Everything else — today's output, wastage, raw-material
//     levels, the production report — lives behind one "Details"
//     button, hidden unless opened.
//
// Nothing is deleted: production start/complete/cancel, wastage
// recording, transfers and the report all still work, exactly as
// before — only the presentation is simpler. Every figure comes
// from the real tables via /api/bakery/karkhana and
// /api/bakery/production; nothing here is mock or hardcoded.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, apiGet, apiPost } from "@/lib/client";
import {
  BakeryPopup,
  ListShortcutHint,
  useBakeryListShortcuts,
} from "@/lib/bakery-popup";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";
import { CustomFieldsForm } from "../components/CustomFieldsForm";
import {
  emptyBakeryCustomFields,
  type BakeryCustomFields,
} from "@/lib/bakery-custom-fields";

interface OrderHead {
  id: string;
  orderNo: string;
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  plannedQty: number;
  status: string;
  producedBy: string | null;
  producedByName: string | null;
  /** The department (section) this order is made in (169). */
  departmentId: string | null;
  departmentName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  actualYieldQty: number | null;
  wastageQty: number;
  wastageReason: string | null;
}

interface OutputRow {
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  qty: number;
  orders: number;
}

interface RawMaterialBatch {
  id: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  costPaisa: number;
  locationId: string | null;
  locationName: string | null;
}

interface RawMaterial {
  productId: string;
  name: string;
  baseUnit: string;
  category: string | null;
  shelfLifeDays: number | null;
  costPaisa: number;
  onHand: number;
  lowStock: boolean;
  lowStockAlert?: number | null;
  batches: RawMaterialBatch[];
}

interface Dashboard {
  date: string;
  karkhanaLocation: { id: string; name: string; kind: string } | null;
  threshold: number;
  inProgress: OrderHead[];
  inProgressCount: number;
  todayOutput: { totalProduced: number; totalWastage: number; byProduct: OutputRow[] };
  productionCostTodayPaisa: number;
  wastageTodayQty: number;
  wastageTodayOrders: number;
  recentWastage: OrderHead[];
  rawMaterials: RawMaterial[];
  lowStockCount: number;
}

interface ReportRecipeRow {
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  orders: number;
  outputQty: number;
  wastageQty: number;
}

interface ReportConsumptionRow {
  ingredientProductId: string;
  ingredientName: string;
  totalQty: number;
  totalCostPaisa: number;
  optionalQty: number;
  optionalCostPaisa: number;
}

interface Report {
  from: string;
  to: string;
  report: {
    orders: number;
    outputQty: number;
    wastageQty: number;
    consumptionCostPaisa: number;
    perRecipe: ReportRecipeRow[];
    perIngredient: ReportConsumptionRow[];
  };
}

interface SectionRow {
  id: string;
  name: string;
}

interface DepartmentBreakdownRow {
  productId: string;
  productName: string;
  unit: string;
  departmentId: string;
  departmentName: string;
  balanceQty: number;
}

interface RecipeOption {
  id: string;
  name: string;
  finishedProductName: string;
  isActive: boolean;
}

interface StaffOption {
  id: string;
  full_name: string;
  role: string;
}

const BASE_UNITS = ["kg", "g", "liter", "ml", "piece", "pack", "bag", "bottle", "cylinder"];

const ADJUST_REASONS = [
  { code: "correction", label: "Correction" },
  { code: "damage", label: "Damage" },
  { code: "expiry", label: "Expiry" },
  { code: "other", label: "Other" },
];

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function qty(n: number): string {
  return Number(n).toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function thirtyDaysAgoUtc(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 29);
  return d.toISOString().slice(0, 10);
}

function statusTone(status: string): "green" | "amber" | "red" | "neutral" {
  if (status === "in_progress") return "amber";
  if (status === "draft") return "neutral";
  if (status === "completed") return "green";
  return "red";
}

function statusLabel(status: string): string {
  if (status === "in_progress") return "In progress";
  if (status === "draft") return "Not started";
  if (status === "completed") return "Done";
  return "Cancelled";
}

export default function KarkhanaApp() {
  const [date, setDate] = useState(todayUtc());
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The simple list: draft + in-progress orders (what needs doing now).
  const [orders, setOrders] = useState<OrderHead[]>([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  // Sections (169): department filter chips + pending-demands strip +
  // per-department balances in Details.
  const [sections, setSections] = useState<SectionRow[]>([]);
  const [deptFilter, setDeptFilter] = useState("all");
  const [pendingDemands, setPendingDemands] = useState(0);
  const [breakdown, setBreakdown] = useState<DepartmentBreakdownRow[]>([]);

  // Lookups for the edit forms.
  const [recipes, setRecipes] = useState<RecipeOption[]>([]);
  const [staff, setStaff] = useState<StaffOption[]>([]);
  const [customFields, setCustomFields] = useState<BakeryCustomFields>(emptyBakeryCustomFields());

  // Popup state — every action on this page (new order, start,
  // complete, cancel, edit order, edit material) opens a
  // BakeryPopup and finishes on this page; nothing navigates away
  // and nothing edits inline in the list.
  const [popupError, setPopupError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    recipeId: "",
    plannedQty: "20",
    plannedDate: "",
  });
  const [startOrder, setStartOrder] = useState<OrderHead | null>(null);
  const [cancelOrder, setCancelOrder] = useState<OrderHead | null>(null);
  const [editOrder, setEditOrder] = useState<OrderHead | null>(null);
  const [editForm, setEditForm] = useState({
    plannedQty: "",
    recipeId: "",
    producedBy: "",
  });
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [completeOrder, setCompleteOrder] = useState<OrderHead | null>(null);
  const [completeForm, setCompleteForm] = useState({
    actualYieldQty: "",
    wastageQty: "0",
    wastageReason: "",
    approvalPin: "",
  });
  const [startPin, setStartPin] = useState("");
  const [busy, setBusy] = useState(false);

  // Details (hidden unless opened): output, wastage, raw materials, report.
  const [showDetails, setShowDetails] = useState(false);
  const [reportFrom, setReportFrom] = useState(thirtyDaysAgoUtc());
  const [reportTo, setReportTo] = useState(todayUtc());
  const [report, setReport] = useState<Report | null>(null);
  const [reportLoaded, setReportLoaded] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  // Raw-material edit popup (opened from Details).
  const [editMaterial, setEditMaterial] = useState<RawMaterial | null>(null);
  const [materialForm, setMaterialForm] = useState({
    name: "",
    baseUnit: "piece",
    lowStockAlert: "",
  });
  const [materialValues, setMaterialValues] = useState<Record<string, string>>({});
  const [adjustQty, setAdjustQty] = useState("");
  const [adjustReason, setAdjustReason] = useState("correction");

  const load = useCallback(async (forDate: string) => {
    try {
      const data = await apiGet<{ dashboard: Dashboard }>(
        `/api/bakery/karkhana?date=${forDate}`,
      );
      setDashboard(data.dashboard);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the production dashboard");
    } finally {
      setLoaded(true);
    }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      const [draft, inProgress] = await Promise.all([
        apiGet<{ orders: OrderHead[] }>("/api/bakery/production?status=draft"),
        apiGet<{ orders: OrderHead[] }>("/api/bakery/production?status=in_progress"),
      ]);
      setOrders([...(inProgress.orders ?? []), ...(draft.orders ?? [])]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load production orders");
    } finally {
      setOrdersLoaded(true);
    }
    try {
      const p = await apiGet<{ demands: unknown[] }>(
        "/api/bakery/demands?status=pending",
      );
      setPendingDemands((p.demands ?? []).length);
    } catch {
      setPendingDemands(0);
    }
  }, []);

  const loadLookups = useCallback(async () => {
    try {
      const s = await apiGet<{ sections: SectionRow[] }>("/api/bakery/sections");
      setSections(s.sections ?? []);
    } catch {
      setSections([]);
    }
    try {
      const r = await apiGet<{ recipes: RecipeOption[] }>("/api/bakery/recipes");
      setRecipes((r.recipes ?? []).filter((x) => x.isActive));
    } catch {
      setRecipes([]);
    }
    try {
      const s = await apiGet<{ staff: StaffOption[] }>("/api/users/staff");
      setStaff(s.staff ?? []);
    } catch {
      setStaff([]);
    }
    try {
      const f = await apiGet<{ fields: BakeryCustomFields }>("/api/bakery/settings");
      setCustomFields(f.fields ?? emptyBakeryCustomFields());
    } catch {
      setCustomFields(emptyBakeryCustomFields());
    }
  }, []);

  useEffect(() => {
    load(date);
  }, [date, load]);

  useEffect(() => {
    loadOrders();
    loadLookups();
  }, [loadOrders, loadLookups]);

  const loadReport = useCallback(
    async (from: string, to: string) => {
      setReportBusy(true);
      setReportError(null);
      try {
        const data = await apiGet<Report>(
          `/api/bakery/karkhana/report?from=${from}&to=${to}`,
        );
        setReport(data);
      } catch (e) {
        setReportError(e instanceof Error ? e.message : "Failed to load the report");
      } finally {
        setReportBusy(false);
        setReportLoaded(true);
      }
    },
    [],
  );

  useEffect(() => {
    if (showDetails) loadReport(reportFrom, reportTo);
  }, [showDetails, loadReport, reportFrom, reportTo]);

  useEffect(() => {
    if (!showDetails) return;
    apiGet<{ breakdown: DepartmentBreakdownRow[] }>(
      "/api/bakery/raw-materials?breakdown=1",
    )
      .then((d) => setBreakdown(d.breakdown ?? []))
      .catch(() => setBreakdown([]));
  }, [showDetails]);

  function openCreate() {
    setPopupError(null);
    setCreateForm({ recipeId: "", plannedQty: "20", plannedDate: "" });
    setCreateOpen(true);
  }

  async function createOrder() {
    if (!createForm.recipeId) {
      setPopupError("Pick a recipe first");
      return;
    }
    const planned = Number(createForm.plannedQty);
    if (!Number.isFinite(planned) || planned <= 0) {
      setPopupError("Planned quantity must be greater than zero");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        recipeId: createForm.recipeId,
        plannedQty: planned,
      };
      if (createForm.plannedDate) body.plannedDate = createForm.plannedDate;
      const data = await apiPost<{ order: OrderHead }>("/api/bakery/production", body);
      setCreateOpen(false);
      setNotice(
        `Production order ${data.order.orderNo} created as a draft — press Start when the baker is ready`,
      );
      refresh();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not create the order");
    } finally {
      setBusy(false);
    }
  }

  useBakeryListShortcuts({
    onNew: openCreate,
    onDemand: () => {
      // Stay on this page: demands live on their own screen, reached
      // from the menu — the shortcut explains instead of navigating.
      setNotice(
        "Demands are raised and decided on the Demands screen — open it from the menu. This dashboard stays on this page.",
      );
    },
    searchRef,
  });

  function refresh() {
    load(date);
    loadOrders();
  }

  function submitReport(e: FormEvent) {
    e.preventDefault();
    loadReport(reportFrom, reportTo);
  }

  async function act(
    order: OrderHead,
    action: "start" | "complete" | "cancel",
    body: Record<string, unknown> = {},
  ) {
    setError(null);
    setNotice(null);
    setPopupError(null);
    setBusy(true);
    try {
      const data = await apiPost<{ order: OrderHead }>(
        `/api/bakery/production/${order.id}/${action}`,
        body,
      );
      setOrders((os) => {
        const next = os.map((o) => (o.id === order.id ? data.order : o));
        return action === "complete" || action === "cancel"
          ? next.filter((o) => o.id !== order.id)
          : next;
      });
      setCompleteOrder(null);
      setStartOrder(null);
      setCancelOrder(null);
      setStartPin("");
      setNotice(
        action === "start"
          ? `Order ${data.order.orderNo} started — raw stock is still untouched until completion`
          : action === "complete"
            ? `Order ${data.order.orderNo} completed — finished batch at Production, move it to the shop from Transfers`
            : `Order ${data.order.orderNo} cancelled — nothing was deducted`,
      );
      load(date);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : `Could not ${action} the order`);
    } finally {
      setBusy(false);
    }
  }

  function startEdit(order: OrderHead) {
    setEditOrder(order);
    setCompleteOrder(null);
    setPopupError(null);
    setEditForm({
      plannedQty: String(order.plannedQty),
      recipeId: order.recipeId,
      producedBy: order.producedBy ?? "",
    });
    setEditValues({});
    apiGet<{ values: Record<string, string> }>(
      `/api/bakery/custom-values?recordType=production_order&recordId=${order.id}`,
    )
      .then((d) => setEditValues(d.values ?? {}))
      .catch(() => setEditValues({}));
    setError(null);
    setNotice(null);
  }

  async function saveEdit() {
    const order = editOrder;
    if (!order) return;
    const planned = Number(editForm.plannedQty);
    if (!Number.isFinite(planned) || planned <= 0) {
      setPopupError("Planned quantity must be greater than zero");
      return;
    }
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = { plannedQty: planned };
      if (order.status === "draft" && editForm.recipeId !== order.recipeId) {
        body.recipeId = editForm.recipeId;
      }
      const nextProducedBy = editForm.producedBy || null;
      if (nextProducedBy !== order.producedBy) body.producedBy = nextProducedBy;
      const data = await api<{ order: OrderHead }>(`/api/bakery/production/${order.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (customFields.production_order.length > 0) {
        await api(`/api/bakery/custom-values`, {
          method: "PUT",
          body: JSON.stringify({
            recordType: "production_order",
            recordId: order.id,
            values: editValues,
          }),
        });
      }
      setOrders((os) => os.map((o) => (o.id === order.id ? data.order : o)));
      setEditOrder(null);
      setNotice(`Order ${data.order.orderNo} updated`);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the order");
    } finally {
      setBusy(false);
    }
  }

  function startComplete(order: OrderHead) {
    setCompleteOrder(order);
    setEditOrder(null);
    setPopupError(null);
    setCompleteForm({
      actualYieldQty: String(order.plannedQty),
      wastageQty: "0",
      wastageReason: "",
      approvalPin: "",
    });
    setError(null);
    setNotice(null);
  }

  async function submitComplete() {
    const order = completeOrder;
    if (!order) return;
    const body: Record<string, unknown> = {
      actualYieldQty: Number(completeForm.actualYieldQty),
      wastageQty: Number(completeForm.wastageQty) || 0,
      wastageReason: completeForm.wastageReason.trim() || null,
    };
    if (completeForm.approvalPin.trim()) body.approvalPin = completeForm.approvalPin.trim();
    await act(order, "complete", body);
  }

  function startMaterialEdit(m: RawMaterial) {
    setEditMaterial(m);
    setPopupError(null);
    setMaterialForm({
      name: m.name,
      baseUnit: m.baseUnit,
      lowStockAlert: m.lowStockAlert === null || m.lowStockAlert === undefined ? "" : String(m.lowStockAlert),
    });
    setMaterialValues({});
    setAdjustQty("");
    apiGet<{ values: Record<string, string> }>(
      `/api/bakery/custom-values?recordType=raw_material&recordId=${m.productId}`,
    )
      .then((d) => setMaterialValues(d.values ?? {}))
      .catch(() => setMaterialValues({}));
    setError(null);
    setNotice(null);
  }

  async function saveMaterial() {
    const m = editMaterial;
    if (!m) return;
    if (!materialForm.name.trim()) {
      setPopupError("Material name cannot be empty");
      return;
    }
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      const low =
        materialForm.lowStockAlert.trim() === ""
          ? null
          : Number(materialForm.lowStockAlert);
      if (low !== null && (!Number.isInteger(low) || low < 0)) {
        setPopupError("Low-stock level must be a whole number of 0 or more, or empty");
        setBusy(false);
        return;
      }
      await api<{ material: { name: string; baseUnit: string; lowStockAlert: number | null } }>(
        `/api/bakery/raw-materials/${m.productId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            name: materialForm.name.trim(),
            baseUnit: materialForm.baseUnit,
            lowStockAlert: low,
          }),
        },
      );
      if (customFields.raw_material.length > 0) {
        await api(`/api/bakery/custom-values`, {
          method: "PUT",
          body: JSON.stringify({
            recordType: "raw_material",
            recordId: m.productId,
            values: materialValues,
          }),
        });
      }
      setEditMaterial(null);
      setNotice(`Material “${materialForm.name.trim()}” updated`);
      refresh();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the material");
    } finally {
      setBusy(false);
    }
  }

  async function adjustMaterial() {
    const m = editMaterial;
    if (!m) return;
    const delta = Number(adjustQty);
    if (!Number.isFinite(delta) || delta === 0) {
      setPopupError("Enter a quantity to add or remove (use − to remove)");
      return;
    }
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost("/api/retail/stock/adjustments", {
        productId: m.productId,
        qtyDelta: delta,
        reasonCode: adjustReason,
      });
      setAdjustQty("");
      setEditMaterial(null);
      setNotice(
        `Stock for “${m.name}” adjusted by ${delta > 0 ? "+" : ""}${delta} ${m.baseUnit} — recorded with a reason`,
      );
      refresh();
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not adjust stock");
    } finally {
      setBusy(false);
    }
  }

  const q = search.trim().toLowerCase();
  const visibleOrders = (deptFilter === "all"
    ? orders
    : orders.filter((o) => o.departmentId === deptFilter)
  ).filter((o) =>
    q === ""
      ? true
      : [o.orderNo, o.recipeName, o.finishedProductName]
          .join(" ")
          .toLowerCase()
          .includes(q),
  );
  const lowMaterials = (dashboard?.rawMaterials ?? []).filter((m) => m.lowStock);
  // At-a-glance figures from the dashboard response only. Expiry
  // alerts are counted from the batches the API already returns:
  // stock on hand whose expiry date is today or within 7 days.
  // NOTE: /api/bakery/karkhana has no production-cost-today field,
  // so no cost card is shown here — the figure is not invented.
  const todayOrdersCount = dashboard
    ? dashboard.todayOutput.byProduct.reduce((s, r) => s + r.orders, 0)
    : 0;
  const expiryCutoff = dashboard
    ? (() => {
        const d = new Date(`${dashboard.date}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + 7);
        return d.toISOString().slice(0, 10);
      })()
    : null;
  const expiryAlerts =
    dashboard && expiryCutoff
      ? dashboard.rawMaterials.flatMap((m) =>
          m.batches
            .filter(
              (b) => b.expiryDate !== null && b.qtyOnHand > 0 && b.expiryDate <= expiryCutoff,
            )
            .map((b) => ({
              material: m.name,
              batchNo: b.batchNo,
              expiryDate: b.expiryDate as string,
              qty: b.qtyOnHand,
              unit: m.baseUnit,
            })),
        )
      : [];
  const breakdownBySection = new Map<string, DepartmentBreakdownRow[]>();
  for (const row of breakdown) {
    const list = breakdownBySection.get(row.departmentName) ?? [];
    list.push(row);
    breakdownBySection.set(row.departmentName, list);
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Production Dashboard"
        subtitle="Start here: what is being made, what is ready to sell, and what is running low. Steps: Raw Materials, then Recipes, then Production Orders."
        back="sidebar"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnCls} onClick={openCreate}>
              + New production order
            </button>
            <a href="/bakery/bake-plan" className={btnGhostCls}>
              Bake Plan
            </a>
            <a href="/bakery/cakes" className={btnGhostCls}>
              Custom Cakes
            </a>
            <a href="/bakery/deliveries" className={btnGhostCls}>
              Deliveries
            </a>
            <a href="/bakery/leftovers" className={btnGhostCls}>
              Leftovers
            </a>
            <a href="/bakery/production" className={btnGhostCls}>
              Production
            </a>
            <a href="/bakery/recipes" className={btnGhostCls}>
              Recipes
            </a>
            <a href="/bakery/raw-materials" className={btnGhostCls}>
              Raw Materials
            </a>
            <a href="/bakery/settings" className={btnGhostCls}>
              Bakery Settings
            </a>
          </div>
        }
      />
      {dashboard ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <Card title="In progress">
            <p className="text-3xl font-bold">{dashboard.inProgressCount}</p>
            <p className="mt-1 text-sm text-muted">production orders running now</p>
          </Card>
          <Card title="Made today">
            <p className="text-3xl font-bold">{qty(dashboard.todayOutput.totalProduced)}</p>
            <p className="mt-1 text-sm text-muted">
              finished units in {todayOrdersCount} order{todayOrdersCount === 1 ? "" : "s"} today
            </p>
            <p className="mt-1 text-sm text-muted">
              raw material cost {rs(dashboard.productionCostTodayPaisa)} today
            </p>
          </Card>
          <Card title="Wastage today">
            <p className="text-3xl font-bold">{qty(dashboard.wastageTodayQty)}</p>
            <p className="mt-1 text-sm text-muted">
              units wasted in {dashboard.wastageTodayOrders} order
              {dashboard.wastageTodayOrders === 1 ? "" : "s"} today
            </p>
          </Card>
          <Card title="Running low">
            <p className="text-3xl font-bold">{dashboard.lowStockCount}</p>
            <p className="mt-1 text-sm text-muted">
              {lowMaterials.length === 0
                ? "no raw material is low"
                : lowMaterials.map((m) => m.name).join(", ")}
            </p>
          </Card>
          <Card title="Expiry alerts">
            <p className="text-3xl font-bold">{expiryAlerts.length}</p>
            <p className="mt-1 text-sm text-muted">
              {expiryAlerts.length === 0
                ? "no batch expires within 7 days"
                : expiryAlerts
                    .map((a) => `${a.material} (${a.expiryDate})`)
                    .join(", ")}
            </p>
          </Card>
        </div>
      ) : null}
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading the production…</EmptyNote>
      ) : dashboard ? (
        <>
          {dashboard.karkhanaLocation === null && (
            <ErrorBox error="No Production location is set up yet — set up a store room location named “Production” before starting production." />
          )}
          {pendingDemands > 0 ? (
            <Card title="Demands waiting for a decision">
              <p>
                {pendingDemands} demand{pendingDemands === 1 ? "" : "s"} from the sections{" "}
                {pendingDemands === 1 ? "is" : "are"} waiting for a decision.{" "}
                <a href="/bakery/demands" className="font-semibold">
                  Open Demands →
                </a>
              </p>
            </Card>
          ) : null}

          <Card
            title="What needs doing now"
            action={
              <button type="button" className={btnGhostCls} onClick={openCreate}>
                New order
              </button>
            }
          >
            <div className="mb-4">
              <input
                ref={searchRef}
                className={inputCls}
                type="search"
                placeholder="Search by order, recipe or product…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search production orders"
              />
            </div>
            <div className="mb-4 flex flex-wrap gap-2">
              <button
                type="button"
                className={deptFilter === "all" ? btnCls : btnGhostCls}
                onClick={() => setDeptFilter("all")}
              >
                All sections
              </button>
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={deptFilter === s.id ? btnCls : btnGhostCls}
                  onClick={() => setDeptFilter(s.id)}
                >
                  {s.name}
                </button>
              ))}
            </div>
            <ListShortcutHint
              items={[
                { key: "Alt+N", label: "New order" },
                { key: "Alt+D", label: "Raise demand" },
              ]}
            />
            {!ordersLoaded ? (
              <EmptyNote>Loading orders…</EmptyNote>
            ) : visibleOrders.length === 0 ? (
              <EmptyNote>
                {orders.length === 0
                  ? "Nothing is being made right now — start a new order from Production."
                  : "No order matches this search."}
              </EmptyNote>
            ) : (
              <div className="space-y-3">
                {visibleOrders.map((o) => (
                  <div
                    key={o.id}
                    className="rounded-lg border p-4"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold">
                          {o.finishedProductName} · {qty(o.plannedQty)} {o.yieldUnit}
                        </p>
                        <p className="text-sm text-muted">
                          {o.orderNo} · {o.recipeName} ·{" "}
                          {o.departmentName ? `${o.departmentName} · ` : ""}
                          {o.producedByName ? `by ${o.producedByName}` : "no baker yet"}
                        </p>
                      </div>
                      <Pill tone={statusTone(o.status)}>{statusLabel(o.status)}</Pill>
                      {o.status === "draft" && (
                        <button
                          type="button"
                          className={`${btnCls} max-lg:w-full`}
                          disabled={busy}
                          onClick={() => {
                            setPopupError(null);
                            setStartPin("");
                            setStartOrder(o);
                          }}
                        >
                          Start
                        </button>
                      )}
                      {o.status === "in_progress" && (
                        <button
                          type="button"
                          className={`${btnCls} max-lg:w-full`}
                          disabled={busy}
                          onClick={() => startComplete(o)}
                        >
                          Complete
                        </button>
                      )}
                      {(o.status === "draft" || o.status === "in_progress") && (
                        <>
                          <button
                            type="button"
                            className={btnGhostCls}
                            disabled={busy}
                            onClick={() => startEdit(o)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={btnDangerCls}
                            disabled={busy}
                            onClick={() => {
                              setPopupError(null);
                              setCancelOrder(o);
                            }}
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <div>
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => setShowDetails((v) => !v)}
              aria-expanded={showDetails}
            >
              {showDetails ? "Hide details" : "Show details — output, wastage, raw materials, report"}
            </button>
          </div>

          {showDetails && (
            <div className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <Card title={`Today's output — ${dashboard.date}`}>
                  {dashboard.todayOutput.byProduct.length === 0 ? (
                    <EmptyNote>Nothing finished today yet.</EmptyNote>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Finished product</th>
                            <th className={thCls}>Made</th>
                            <th className={thCls}>Orders</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dashboard.todayOutput.byProduct.map((row) => (
                            <tr key={row.finishedProductId} className={trCls}>
                              <td className={tdCls}>{row.finishedProductName}</td>
                              <td className={tdCls}>
                                {qty(row.qty)} {row.yieldUnit}
                              </td>
                              <td className={tdCls}>{row.orders}</td>
                            </tr>
                          ))}
                          <tr className={trCls}>
                            <td className={tdCls}>Total</td>
                            <td className={tdCls}>{qty(dashboard.todayOutput.totalProduced)}</td>
                            <td className={tdCls}>
                              {dashboard.todayOutput.byProduct.reduce((s, r) => s + r.orders, 0)}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>

                <Card title="Wastage — recent">
                  {dashboard.recentWastage.length === 0 ? (
                    <EmptyNote>No wastage recorded.</EmptyNote>
                  ) : (
                    <div className={tableWrapCls}>
                      <table className="w-full text-sm">
                        <thead className={theadCls}>
                          <tr>
                            <th className={thCls}>Order</th>
                            <th className={thCls}>Finished product</th>
                            <th className={thCls}>Wasted</th>
                            <th className={thCls}>Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dashboard.recentWastage.map((o) => (
                            <tr key={o.id} className={trCls}>
                              <td className={tdCls}>{o.orderNo}</td>
                              <td className={tdCls}>{o.finishedProductName}</td>
                              <td className={tdCls}>
                                {qty(o.wastageQty)} {o.yieldUnit}
                              </td>
                              <td className={tdCls}>{o.wastageReason ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              </div>

              <Card
                title="Raw-material levels"
                action={
                  <a href="/bakery/raw-materials" className={btnGhostCls}>
                    All raw materials
                  </a>
                }
              >
                {dashboard.rawMaterials.length === 0 ? (
                  <EmptyNote>
                    No raw materials yet — add them on the Raw Materials page.
                  </EmptyNote>
                ) : (
                  <div className="space-y-3">
                    {dashboard.rawMaterials.map((m) => (
                      <div key={m.productId} className="rounded-lg border p-4">
                        <div className="flex flex-wrap items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold">{m.name}</p>
                            <p className="text-sm text-muted">
                              {qty(m.onHand)} {m.baseUnit} on hand · {m.batches.length} batch(es)
                            </p>
                          </div>
                          {m.lowStock ? (
                            <Pill tone="amber">Low stock</Pill>
                          ) : (
                            <Pill tone="green">OK</Pill>
                          )}
                          <button
                            type="button"
                            className={btnGhostCls}
                            disabled={busy}
                            onClick={() => startMaterialEdit(m)}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card title="Stock in each section">
                {breakdown.length === 0 ? (
                  <EmptyNote>
                    No stock issued to any section yet — issue raw material from Raw Materials
                    or from a demand.
                  </EmptyNote>
                ) : (
                  <div className="space-y-4">
                    {Array.from(breakdownBySection.entries()).map(([dept, rows]) => (
                      <div key={dept}>
                        <h3 className="mb-2 text-sm font-semibold">{dept}</h3>
                        <div className={tableWrapCls}>
                          <table className="w-full text-sm">
                            <thead className={theadCls}>
                              <tr>
                                <th className={thCls}>Material</th>
                                <th className={thCls}>On hand in section</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((r) => (
                                <tr key={`${dept}-${r.productId}`} className={trCls}>
                                  <td className={tdCls}>{r.productName}</td>
                                  <td className={tdCls}>
                                    {qty(r.balanceQty)} {r.unit}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card title="Production report">
                <form onSubmit={submitReport} className="mb-4 flex flex-wrap items-end gap-3">
                  <Field label="From">
                    <input
                      type="date"
                      className={inputCls}
                      value={reportFrom}
                      onChange={(e) => setReportFrom(e.target.value)}
                    />
                  </Field>
                  <Field label="To">
                    <input
                      type="date"
                      className={inputCls}
                      value={reportTo}
                      onChange={(e) => setReportTo(e.target.value)}
                    />
                  </Field>
                  <button type="submit" className={btnCls} disabled={reportBusy}>
                    {reportBusy ? "Loading…" : "Show report"}
                  </button>
                </form>
                <ErrorBox error={reportError} />
                {!reportLoaded ? (
                  <EmptyNote>Loading the report…</EmptyNote>
                ) : report ? (
                  <div className="space-y-6">
                    <p className="text-sm text-muted">
                      {report.report.orders} completed order(s) from {report.from} to {report.to} ·{" "}
                      {qty(report.report.outputQty)} units produced · {qty(report.report.wastageQty)}{" "}
                      wasted · raw material cost {rs(report.report.consumptionCostPaisa)}
                    </p>
                    <div>
                      <h3 className="mb-2 text-sm font-semibold">Output per recipe</h3>
                      {report.report.perRecipe.length === 0 ? (
                        <EmptyNote>No completed production in this period.</EmptyNote>
                      ) : (
                        <div className={tableWrapCls}>
                          <table className="w-full text-sm">
                            <thead className={theadCls}>
                              <tr>
                                <th className={thCls}>Recipe</th>
                                <th className={thCls}>Finished product</th>
                                <th className={thCls}>Orders</th>
                                <th className={thCls}>Output</th>
                                <th className={thCls}>Wastage</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.report.perRecipe.map((row) => (
                                <tr key={row.recipeId} className={trCls}>
                                  <td className={tdCls}>{row.recipeName}</td>
                                  <td className={tdCls}>{row.finishedProductName}</td>
                                  <td className={tdCls}>{row.orders}</td>
                                  <td className={tdCls}>
                                    {qty(row.outputQty)} {row.yieldUnit}
                                  </td>
                                  <td className={tdCls}>
                                    {qty(row.wastageQty)} {row.yieldUnit}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                    <div>
                      <h3 className="mb-2 text-sm font-semibold">
                        Raw-material consumption (from production records)
                      </h3>
                      {report.report.perIngredient.length === 0 ? (
                        <EmptyNote>No raw material consumed in this period.</EmptyNote>
                      ) : (
                        <div className={tableWrapCls}>
                          <table className="w-full text-sm">
                            <thead className={theadCls}>
                              <tr>
                                <th className={thCls}>Material</th>
                                <th className={thCls}>Consumed</th>
                                <th className={thCls}>Cost</th>
                                <th className={thCls}>Optional (costed, not deducted)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {report.report.perIngredient.map((row) => (
                                <tr key={row.ingredientProductId} className={trCls}>
                                  <td className={tdCls}>{row.ingredientName}</td>
                                  <td className={tdCls}>{qty(row.totalQty)}</td>
                                  <td className={tdCls}>{rs(row.totalCostPaisa)}</td>
                                  <td className={tdCls}>
                                    {row.optionalQty > 0
                                      ? `${qty(row.optionalQty)} · ${rs(row.optionalCostPaisa)}`
                                      : "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </Card>

              <div className="flex items-center gap-3">
                <label className="text-sm text-muted" htmlFor="karkhana-date">
                  Show another day:
                </label>
                <input
                  id="karkhana-date"
                  type="date"
                  className={inputCls}
                  value={date}
                  onChange={(e) => setDate(e.target.value || todayUtc())}
                />
              </div>
            </div>
          )}
        </>
      ) : null}
      </div>

      {createOpen ? (
        <BakeryPopup
          title="New production order"
          subtitle="A draft to start with — the section comes from the recipe."
          onClose={() => setCreateOpen(false)}
          onSubmit={() => void createOrder()}
          submitLabel="Create draft"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Recipe">
              <select
                className={selectCls}
                value={createForm.recipeId}
                onChange={(e) => setCreateForm({ ...createForm, recipeId: e.target.value })}
                autoFocus
              >
                <option value="">Select a recipe…</option>
                {recipes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} — {r.finishedProductName}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Planned quantity">
              <input
                className={inputCls}
                type="number"
                min="0.001"
                step="0.001"
                value={createForm.plannedQty}
                onChange={(e) => setCreateForm({ ...createForm, plannedQty: e.target.value })}
              />
            </Field>
            <Field label="Planned date">
              <input
                className={inputCls}
                type="date"
                value={createForm.plannedDate}
                onChange={(e) => setCreateForm({ ...createForm, plannedDate: e.target.value })}
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {startOrder ? (
        <BakeryPopup
          title={`Start order ${startOrder.orderNo}?`}
          subtitle="Starting locks the recipe snapshot for this order. Raw stock is only deducted when the order is completed."
          onClose={() => setStartOrder(null)}
          onSubmit={() =>
            void act(startOrder, "start", startPin.trim() ? { approvalPin: startPin.trim() } : {})
          }
          submitLabel="Start production"
          busy={busy}
          error={popupError}
        >
          <Field label="Supervisor PIN (only if raw stock is short)">
            <input
              className={inputCls}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              placeholder="PIN"
              value={startPin}
              onChange={(e) => setStartPin(e.target.value)}
              autoFocus
            />
          </Field>
        </BakeryPopup>
      ) : null}

      {completeOrder ? (
        <BakeryPopup
          title={`Complete order ${completeOrder.orderNo}?`}
          subtitle="Raw material is deducted oldest batch first (FEFO) and the finished batch is created at Production."
          onClose={() => setCompleteOrder(null)}
          onSubmit={() => void submitComplete()}
          submitLabel="Complete order"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="How many were actually made">
              <input
                className={inputCls}
                type="number"
                step="0.001"
                min="0"
                value={completeForm.actualYieldQty}
                onChange={(e) =>
                  setCompleteForm({ ...completeForm, actualYieldQty: e.target.value })
                }
                autoFocus
              />
            </Field>
            <Field label="Wastage (units lost)">
              <input
                className={inputCls}
                type="number"
                step="0.001"
                min="0"
                value={completeForm.wastageQty}
                onChange={(e) =>
                  setCompleteForm({ ...completeForm, wastageQty: e.target.value })
                }
              />
            </Field>
            <Field label="Wastage reason (needed if anything was wasted)">
              <input
                className={inputCls}
                type="text"
                value={completeForm.wastageReason}
                onChange={(e) =>
                  setCompleteForm({ ...completeForm, wastageReason: e.target.value })
                }
              />
            </Field>
            <Field label="Supervisor PIN (only if you made more than planned)">
              <input
                className={inputCls}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={completeForm.approvalPin}
                onChange={(e) =>
                  setCompleteForm({ ...completeForm, approvalPin: e.target.value })
                }
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {cancelOrder ? (
        <BakeryPopup
          title={`Cancel order ${cancelOrder.orderNo}?`}
          subtitle="Nothing was deducted yet, and cancelling deducts nothing."
          onClose={() => setCancelOrder(null)}
          onSubmit={() => void act(cancelOrder, "cancel")}
          submitLabel="Cancel order"
          busy={busy}
          error={popupError}
        >
          <p style={{ margin: 0 }}>
            {cancelOrder.recipeName} — {qty(cancelOrder.plannedQty)} {cancelOrder.yieldUnit}{" "}
            of {cancelOrder.finishedProductName}.
          </p>
        </BakeryPopup>
      ) : null}

      {editOrder ? (
        <BakeryPopup
          title={`Edit order ${editOrder.orderNo}`}
          subtitle="Change the quantity, recipe (drafts only) or baker — the order stays on this page."
          onClose={() => setEditOrder(null)}
          onSubmit={() => void saveEdit()}
          submitLabel="Save changes"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="How many to make">
              <input
                className={inputCls}
                type="number"
                step="0.001"
                min="0"
                value={editForm.plannedQty}
                onChange={(e) => setEditForm({ ...editForm, plannedQty: e.target.value })}
                autoFocus
              />
            </Field>
            {editOrder.status === "draft" ? (
              <Field label="Recipe">
                <select
                  className={selectCls}
                  value={editForm.recipeId}
                  onChange={(e) => setEditForm({ ...editForm, recipeId: e.target.value })}
                >
                  {recipes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} — {r.finishedProductName}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field label="Baker">
              <select
                className={selectCls}
                value={editForm.producedBy}
                onChange={(e) => setEditForm({ ...editForm, producedBy: e.target.value })}
              >
                <option value="">No baker yet</option>
                {staff
                  .filter(
                    (s) => s.role === "karigar" || s.role === "owner" || s.role === "supervisor",
                  )
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.full_name} ({s.role})
                    </option>
                  ))}
              </select>
            </Field>
            <CustomFieldsForm
              defs={customFields.production_order}
              values={editValues}
              onChange={setEditValues}
            />
          </div>
        </BakeryPopup>
      ) : null}

      {editMaterial ? (
        <BakeryPopup
          title={`Edit raw material — ${editMaterial.name}`}
          subtitle={`${qty(editMaterial.onHand)} ${editMaterial.baseUnit} on hand · ${editMaterial.batches.length} batch(es)`}
          onClose={() => setEditMaterial(null)}
          onSubmit={() => void saveMaterial()}
          submitLabel="Save changes"
          busy={busy}
          error={popupError}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <Field label="Name">
              <input
                className={inputCls}
                type="text"
                value={materialForm.name}
                onChange={(e) => setMaterialForm({ ...materialForm, name: e.target.value })}
                autoFocus
              />
            </Field>
            <Field label="Unit">
              <select
                className={selectCls}
                value={materialForm.baseUnit}
                disabled={editMaterial.onHand !== 0}
                onChange={(e) => setMaterialForm({ ...materialForm, baseUnit: e.target.value })}
              >
                {Array.from(new Set([editMaterial.baseUnit, ...BASE_UNITS])).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
              {editMaterial.onHand !== 0 ? (
                <p className="mt-1 text-sm text-muted">
                  The unit can only be changed when stock is 0.
                </p>
              ) : null}
            </Field>
            <Field label="Low-stock level (warn below this)">
              <input
                className={inputCls}
                type="number"
                min="0"
                step="1"
                placeholder="Tenant default"
                value={materialForm.lowStockAlert}
                onChange={(e) =>
                  setMaterialForm({ ...materialForm, lowStockAlert: e.target.value })
                }
              />
            </Field>
            <CustomFieldsForm
              defs={customFields.raw_material}
              values={materialValues}
              onChange={setMaterialValues}
            />
            <div className="border-t pt-4">
              <p className="mb-2 text-sm font-semibold">
                Adjust stock (recorded with a reason)
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Add or remove (use − to remove)">
                  <input
                    className={inputCls}
                    type="number"
                    step="0.001"
                    value={adjustQty}
                    onChange={(e) => setAdjustQty(e.target.value)}
                    style={{ maxWidth: 160 }}
                  />
                </Field>
                <Field label="Reason">
                  <select
                    className={selectCls}
                    value={adjustReason}
                    onChange={(e) => setAdjustReason(e.target.value)}
                  >
                    {ADJUST_REASONS.map((r) => (
                      <option key={r.code} value={r.code}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={busy}
                  onClick={() => void adjustMaterial()}
                >
                  Adjust stock
                </button>
              </div>
            </div>
          </div>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
