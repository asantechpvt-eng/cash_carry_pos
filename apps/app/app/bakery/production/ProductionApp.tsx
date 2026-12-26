"use client";

// Bakery production (149, Phase B/D4) — karkhana orders: draft →
// in_progress → completed | cancelled. Start snapshots the recipe
// lines and checks karkhana raw stock (short stock refuses with the
// ingredient named, unless a supervisor PIN approves the start).
// Complete deducts raw batches FEFO and creates the finished batch
// at the Karkhana with qty = actual yield, expiry = today +
// shelf life, cost = actual raw cost per unit. Finished goods move
// to the shop through the existing Transfers screen — production
// never moves stock to the shop by itself.

import { useCallback, useEffect, useRef, useState } from "react";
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

interface SectionRow {
  id: string;
  name: string;
}

interface RecipeRow {
  id: string;
  name: string;
  finishedProductName: string;
  yieldQty: number;
  yieldUnit: string;
  isActive: boolean;
}

interface SnapshotItem {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  qtyPerYield: number;
  unit: string;
  isOptional: boolean;
}

interface ConsumptionRow {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  batchId: string | null;
  batchNo: string | null;
  qty: number;
  costPaisa: number;
  isOptional: boolean;
}

interface OrderRow {
  id: string;
  orderNo: string;
  recipeId: string;
  recipeName: string;
  yieldQty: number;
  yieldUnit: string;
  finishedProductName: string;
  plannedQty: number;
  status: string;
  plannedDate: string | null;
  producedBy: string | null;
  producedByName: string | null;
  /** The department (section) this order is made in (169). Null =
   * no department — the order draws from the karkhana godown. */
  departmentId: string | null;
  departmentName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  actualYieldQty: number | null;
  wastageQty: number;
  wastageReason: string | null;
  createdAt: string;
  snapshotItems: SnapshotItem[];
  consumption: ConsumptionRow[];
  finishedBatch?: {
    id: string;
    batchNo: string;
    qty: number;
    costPaisa: number;
    expiryDate: string | null;
    locationId: string;
  } | null;
}

function rs(paisa: number | null | undefined): string {
  if (paisa === null || paisa === undefined) return "—";
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function statusTone(status: string): "green" | "blue" | "neutral" | "red" {
  if (status === "completed") return "green";
  if (status === "in_progress") return "blue";
  if (status === "cancelled") return "red";
  return "neutral";
}

export default function ProductionApp() {
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [recipes, setRecipes] = useState<RecipeRow[]>([]);
  const [selected, setSelected] = useState<OrderRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [sections, setSections] = useState<SectionRow[]>([]);
  /** "all" | a section id | "none" (orders with no department). */
  const [deptFilter, setDeptFilter] = useState("all");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    recipeId: "",
    plannedQty: "20",
    plannedDate: "",
    /** "" = take it from the recipe; "none" = no section; uuid = that section. */
    departmentId: "",
  });
  // Draft-only edit popup.
  const [editOrder, setEditOrder] = useState<OrderRow | null>(null);
  const [editForm, setEditForm] = useState({
    plannedQty: "",
    recipeId: "",
    departmentId: "",
  });
  const [popupError, setPopupError] = useState<string | null>(null);
  // Start / Complete / Cancel each open their own popup from the
  // order detail popup — nothing is an inline form on the page.
  const [startOrder, setStartOrder] = useState<OrderRow | null>(null);
  const [completeOrder, setCompleteOrder] = useState<OrderRow | null>(null);
  const [cancelOrder, setCancelOrder] = useState<OrderRow | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [startPin, setStartPin] = useState("");
  const [completeForm, setCompleteForm] = useState({
    actualYieldQty: "",
    wastageQty: "0",
    wastageReason: "",
    approvalPin: "",
  });

  const load = useCallback(async () => {
    try {
      const qs =
        deptFilter === "all"
          ? ""
          : deptFilter === "none"
            ? "?departmentId=none"
            : `?departmentId=${encodeURIComponent(deptFilter)}`;
      const data = await apiGet<{ orders: OrderRow[] }>(`/api/bakery/production${qs}`);
      setOrders(data.orders ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load production orders");
    } finally {
      setLoaded(true);
    }
    try {
      const r = await apiGet<{ recipes: RecipeRow[] }>("/api/bakery/recipes");
      setRecipes((r.recipes ?? []).filter((x) => x.isActive));
    } catch {
      setRecipes([]);
    }
    try {
      const s = await apiGet<{ sections: SectionRow[] }>("/api/bakery/sections");
      setSections(s.sections ?? []);
    } catch {
      setSections([]);
    }
  }, [deptFilter]);

  useEffect(() => {
    load();
  }, [load]);

  function openCreate() {
    setPopupError(null);
    setCreateForm({ recipeId: "", plannedQty: "20", plannedDate: "", departmentId: "" });
    setCreateOpen(true);
  }

  useBakeryListShortcuts({
    onNew: openCreate,
    onEdit: () => {
      if (selected && selected.status === "draft") openEdit(selected);
    },
    searchRef,
  });

  function openEdit(order: OrderRow) {
    setPopupError(null);
    setEditOrder(order);
    setEditForm({
      plannedQty: String(order.plannedQty),
      recipeId: order.recipeId,
      departmentId: order.departmentId ?? "none",
    });
  }

  async function saveEdit() {
    if (!editOrder) return;
    const planned = Number(editForm.plannedQty);
    if (!Number.isFinite(planned) || planned <= 0) {
      setPopupError("Planned quantity must be greater than zero");
      return;
    }
    setPopupError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = { plannedQty: planned };
      if (editForm.recipeId !== editOrder.recipeId) body.recipeId = editForm.recipeId;
      const nextDept = editForm.departmentId === "none" ? null : editForm.departmentId;
      if (nextDept !== editOrder.departmentId) body.departmentId = nextDept;
      const data = await api<{ order: OrderRow }>(`/api/bakery/production/${editOrder.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setOrders((os) => os.map((o) => (o.id === data.order.id ? { ...o, ...data.order } : o)));
      if (selected?.id === data.order.id) setSelected(data.order);
      setEditOrder(null);
      setNotice(`Production order ${data.order.orderNo} updated`);
    } catch (e) {
      setPopupError(e instanceof Error ? e.message : "Could not save the order");
    } finally {
      setBusy(false);
    }
  }

  async function refreshSelected(id: string) {
    const data = await apiGet<{ order: OrderRow }>(`/api/bakery/production/${id}`);
    setSelected(data.order);
    setOrders((os) => os.map((o) => (o.id === id ? { ...o, ...data.order } : o)));
  }

  async function createOrder() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        recipeId: createForm.recipeId,
        plannedQty: Number(createForm.plannedQty),
        plannedDate: createForm.plannedDate || undefined,
      };
      if (createForm.departmentId === "none") body.departmentId = null;
      else if (createForm.departmentId) body.departmentId = createForm.departmentId;
      const data = await apiPost<{ order: OrderRow }>("/api/bakery/production", body);
      setOrders((os) => [data.order, ...os]);
      setSelected(data.order);
      setNotice(`Production order ${data.order.orderNo} created as a draft`);
      setCreateForm({ recipeId: "", plannedQty: "20", plannedDate: "", departmentId: "" });
      setCreateOpen(false);
    } catch (e2) {
      setPopupError(e2 instanceof Error ? e2.message : "Failed to create order");
    } finally {
      setBusy(false);
    }
  }

  async function act(
    order: OrderRow,
    action: "start" | "complete" | "cancel",
    body?: Record<string, unknown>,
  ) {
    setError(null);
    setNotice(null);
    setActionError(null);
    setBusy(true);
    try {
      const data = await apiPost<{ order: OrderRow }>(
        `/api/bakery/production/${order.id}/${action}`,
        body ?? {},
      );
      setOrders((os) => os.map((o) => (o.id === order.id ? { ...o, ...data.order } : o)));
      setSelected(data.order);
      setNotice(
        action === "start"
          ? `Order ${data.order.orderNo} started — raw stock is still untouched until completion`
          : action === "complete"
            ? `Order ${data.order.orderNo} completed — finished batch at Production, move it to the shop from Transfers`
            : `Order ${data.order.orderNo} cancelled — nothing was deducted`,
      );
      setStartOrder(null);
      setCompleteOrder(null);
      setCancelOrder(null);
      setStartPin("");
      setCompleteForm({ actualYieldQty: "", wastageQty: "0", wastageReason: "", approvalPin: "" });
    } catch (e2) {
      setActionError(e2 instanceof Error ? e2.message : `Failed to ${action} order`);
    } finally {
      setBusy(false);
    }
  }

  function requiredFor(item: SnapshotItem, plannedQty: number, yieldQty: number): number {
    if (yieldQty <= 0) return 0;
    return Math.round(((item.qtyPerYield * plannedQty) / yieldQty) * 1000) / 1000;
  }

  const q = search.trim().toLowerCase();
  const visibleOrders = q
    ? orders.filter((o) =>
        [o.orderNo, o.recipeName, o.finishedProductName]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : orders;

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Production Orders"
        subtitle="Step 3: make an order from a recipe, Start it, then Complete it — raw material is deducted and finished stock becomes ready to sell."
        back="sidebar"
        actions={
          <button type="button" className={btnCls} onClick={openCreate}>
            + New production order
          </button>
        }
      />
      {loaded ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4" style={{ marginBottom: 16 }}>
          <Card title="Orders">
            <p className="text-3xl font-bold">{orders.length}</p>
            <p className="mt-1 text-sm text-muted">production orders shown</p>
          </Card>
          <Card title="Draft">
            <p className="text-3xl font-bold">{orders.filter((o) => o.status === "draft").length}</p>
            <p className="mt-1 text-sm text-muted">not started yet</p>
          </Card>
          <Card title="In progress">
            <p className="text-3xl font-bold">
              {orders.filter((o) => o.status === "in_progress").length}
            </p>
            <p className="mt-1 text-sm text-muted">being made now</p>
          </Card>
          <Card title="Completed">
            <p className="text-3xl font-bold">
              {orders.filter((o) => o.status === "completed").length}
            </p>
            <p className="mt-1 text-sm text-muted">finished and in stock</p>
          </Card>
        </div>
      ) : null}
      <div className="retail-scroll">
      {error ? <ErrorBox error={error} /> : null}
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading production orders…</EmptyNote>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <ListShortcutHint
              items={[
                { key: "Alt+N", label: "New order" },
                { key: "Alt+E", label: "Edit draft" },
              ]}
            />
          </div>

          {createOpen ? (
            <BakeryPopup
              title="New production order"
              subtitle="A draft to start with — the section comes from the recipe unless you pick another."
              onClose={() => setCreateOpen(false)}
              onSubmit={() => void createOrder()}
              submitLabel="Create draft"
              busy={busy}
              error={popupError}
              size="lg"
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
                        {r.name} — {r.finishedProductName} ({r.yieldQty} {r.yieldUnit} per recipe)
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Section">
                  <select
                    className={selectCls}
                    value={createForm.departmentId}
                    onChange={(e) => setCreateForm({ ...createForm, departmentId: e.target.value })}
                  >
                    <option value="">From the recipe</option>
                    <option value="none">No section</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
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

          {editOrder ? (
            <BakeryPopup
              title={`Edit order ${editOrder.orderNo} (draft)`}
              subtitle="Draft orders only — started orders keep their recipe and section."
              onClose={() => setEditOrder(null)}
              onSubmit={() => void saveEdit()}
              submitLabel="Save changes"
              busy={busy}
              error={popupError}
              size="lg"
            >
              <div style={{ display: "grid", gap: 12 }}>
                <Field label="Planned quantity">
                  <input
                    className={inputCls}
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={editForm.plannedQty}
                    onChange={(e) => setEditForm({ ...editForm, plannedQty: e.target.value })}
                    autoFocus
                  />
                </Field>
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
                <Field label="Section">
                  <select
                    className={selectCls}
                    value={editForm.departmentId}
                    onChange={(e) => setEditForm({ ...editForm, departmentId: e.target.value })}
                  >
                    <option value="none">No section</option>
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            </BakeryPopup>
          ) : null}

          <Card title="Production orders">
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
              <button
                type="button"
                className={deptFilter === "none" ? btnCls : btnGhostCls}
                onClick={() => setDeptFilter("none")}
              >
                No section
              </button>
            </div>
            {orders.length === 0 ? (
              <EmptyNote>No production orders yet.</EmptyNote>
            ) : visibleOrders.length === 0 ? (
              <EmptyNote>No order matches this search.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table>
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Order</th>
                      <th className={thCls}>Recipe</th>
                      <th className={thCls}>Section</th>
                      <th className={thCls}>Finished product</th>
                      <th className={thCls}>Planned</th>
                      <th className={thCls}>Actual</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Baker</th>
                      <th className={thCls}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleOrders.map((o) => (
                      <tr key={o.id} className={trCls}>
                        <td className={tdCls}>{o.orderNo}</td>
                        <td className={tdCls}>{o.recipeName}</td>
                        <td className={tdCls}>{o.departmentName ?? "No section"}</td>
                        <td className={tdCls}>{o.finishedProductName}</td>
                        <td className={tdCls}>{o.plannedQty}</td>
                        <td className={tdCls}>
                          {o.actualYieldQty ?? "—"}
                          {o.wastageQty > 0 ? ` · wastage ${o.wastageQty}` : ""}
                        </td>
                        <td className={tdCls}>
                          <Pill tone={statusTone(o.status)}>{o.status}</Pill>
                        </td>
                        <td className={tdCls}>{o.producedByName ?? "—"}</td>
                        <td className={tdCls}>
                          <div style={{ display: "flex", gap: 6 }}>
                            <button className={btnGhostCls} onClick={() => setSelected(o)}>
                              Open
                            </button>
                            {o.status === "draft" ? (
                              <button className={btnGhostCls} onClick={() => openEdit(o)}>
                                Edit
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {selected ? (
            <BakeryPopup
              title={`Order ${selected.orderNo} — ${selected.recipeName}`}
              subtitle="Everything for this order happens in popups on this page — Start, Complete and Cancel included."
              onClose={() => setSelected(null)}
              size="lg"
            >
              <p>
                {selected.finishedProductName} · planned {selected.plannedQty} · status{" "}
                <Pill tone={statusTone(selected.status)}>{selected.status}</Pill>
                {selected.finishedBatch ? (
                  <>
                    {" "}· finished batch {selected.finishedBatch.batchNo}:{" "}
                    {selected.finishedBatch.qty} pcs at {rs(selected.finishedBatch.costPaisa)} each
                    {selected.finishedBatch.expiryDate
                      ? `, expires ${selected.finishedBatch.expiryDate}`
                      : ", no auto-expiry"}
                  </>
                ) : null}
              </p>
              <h3 style={{ margin: "12px 0 8px" }}>Recipe snapshot (locked at start)</h3>
              {selected.snapshotItems.length === 0 ? (
                <EmptyNote>
                  Not started yet — the recipe lines are snapshotted when the order starts, so a
                  later recipe change never rewrites this order.
                </EmptyNote>
              ) : (
                <div className={tableWrapCls}>
                  <table>
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Ingredient</th>
                        <th className={thCls}>Per yield</th>
                        <th className={thCls}>Needed for {selected.plannedQty}</th>
                        <th className={thCls}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.snapshotItems.map((item) => (
                        <tr key={item.id} className={trCls}>
                          <td className={tdCls}>{item.ingredientName}</td>
                          <td className={tdCls}>
                            {item.qtyPerYield} {item.unit || "—"}
                          </td>
                          <td className={tdCls}>
                            {requiredFor(item, selected.plannedQty, selected.yieldQty)} {item.unit || ""}
                          </td>
                          <td className={tdCls}>{item.isOptional ? "Optional — costed, never deducted" : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {selected.consumption.length > 0 ? (
                <>
                  <h3 style={{ margin: "12px 0 8px" }}>What completion consumed (FEFO)</h3>
                  <div className={tableWrapCls}>
                    <table>
                      <thead className={theadCls}>
                        <tr>
                          <th className={thCls}>Ingredient</th>
                          <th className={thCls}>Batch</th>
                          <th className={thCls}>Qty</th>
                          <th className={thCls}>Cost / unit</th>
                          <th className={thCls}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.consumption.map((c) => (
                          <tr key={c.id} className={trCls}>
                            <td className={tdCls}>{c.ingredientName}</td>
                            <td className={tdCls}>{c.batchNo ?? "—"}</td>
                            <td className={tdCls}>{c.qty}</td>
                            <td className={tdCls}>{rs(c.costPaisa)}</td>
                            <td className={tdCls}>{c.isOptional ? "Optional — costed only" : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
                {selected.status === "draft" ? (
                  <>
                    <button
                      className={btnCls}
                      disabled={busy}
                      onClick={() => {
                        setActionError(null);
                        setStartPin("");
                        setStartOrder(selected);
                      }}
                    >
                      Start production
                    </button>
                    <button className={btnGhostCls} onClick={() => openEdit(selected)}>
                      Edit draft
                    </button>
                    <button
                      className={btnDangerCls}
                      disabled={busy}
                      onClick={() => {
                        setActionError(null);
                        setCancelOrder(selected);
                      }}
                    >
                      Cancel order
                    </button>
                  </>
                ) : null}
                {selected.status === "in_progress" ? (
                  <>
                    <button
                      className={btnCls}
                      disabled={busy}
                      onClick={() => {
                        setActionError(null);
                        setCompleteForm({
                          actualYieldQty: String(selected.plannedQty),
                          wastageQty: "0",
                          wastageReason: "",
                          approvalPin: "",
                        });
                        setCompleteOrder(selected);
                      }}
                    >
                      Complete production
                    </button>
                    <button
                      className={btnDangerCls}
                      disabled={busy}
                      onClick={() => {
                        setActionError(null);
                        setCancelOrder(selected);
                      }}
                    >
                      Cancel order
                    </button>
                  </>
                ) : null}
                {selected.status === "completed" || selected.status === "cancelled" ? (
                  <EmptyNote>
                    {selected.status === "completed"
                      ? "Completed orders are never edited — record a correction as a new adjustment with a reason."
                      : "Cancelled — nothing was deducted."}
                  </EmptyNote>
                ) : null}
                <button
                  className={btnGhostCls}
                  onClick={() => refreshSelected(selected.id)}
                >
                  Refresh
                </button>
              </div>
            </BakeryPopup>
          ) : null}

          {startOrder ? (
            <BakeryPopup
              title={`Start order ${startOrder.orderNo}?`}
              subtitle="Starting locks the recipe snapshot for this order. Raw stock is only deducted when the order is completed."
              onClose={() => setStartOrder(null)}
              onSubmit={() =>
                void act(startOrder, "start", startPin ? { approvalPin: startPin } : {})
              }
              submitLabel="Start production"
              busy={busy}
              error={actionError}
            >
              <Field label="Supervisor PIN (only if raw stock is short)">
                <input
                  className={inputCls}
                  type="password"
                  inputMode="numeric"
                  value={startPin}
                  onChange={(e) => setStartPin(e.target.value)}
                  placeholder="Approval PIN"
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
              onSubmit={() =>
                void act(completeOrder, "complete", {
                  actualYieldQty: Number(completeForm.actualYieldQty),
                  wastageQty: Number(completeForm.wastageQty || 0),
                  wastageReason: completeForm.wastageReason || undefined,
                  approvalPin: completeForm.approvalPin || undefined,
                })
              }
              submitLabel="Complete production"
              busy={busy}
              error={actionError}
            >
              <div style={{ display: "grid", gap: 12 }}>
                <Field label="Actual yield">
                  <input
                    className={inputCls}
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={completeForm.actualYieldQty}
                    onChange={(e) =>
                      setCompleteForm({ ...completeForm, actualYieldQty: e.target.value })
                    }
                    placeholder={String(completeOrder.plannedQty)}
                    autoFocus
                  />
                </Field>
                <Field label="Wastage qty">
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    step="0.001"
                    value={completeForm.wastageQty}
                    onChange={(e) =>
                      setCompleteForm({ ...completeForm, wastageQty: e.target.value })
                    }
                  />
                </Field>
                <Field label="Wastage reason">
                  <input
                    className={inputCls}
                    value={completeForm.wastageReason}
                    onChange={(e) =>
                      setCompleteForm({ ...completeForm, wastageReason: e.target.value })
                    }
                    placeholder="Required when wastage > 0"
                  />
                </Field>
                <Field label="Supervisor PIN (only if yield is over planned)">
                  <input
                    className={inputCls}
                    type="password"
                    inputMode="numeric"
                    value={completeForm.approvalPin}
                    onChange={(e) =>
                      setCompleteForm({ ...completeForm, approvalPin: e.target.value })
                    }
                    placeholder="Approval PIN"
                  />
                </Field>
              </div>
            </BakeryPopup>
          ) : null}

          {cancelOrder ? (
            <BakeryPopup
              title={`Cancel order ${cancelOrder.orderNo}?`}
              subtitle="Nothing was deducted for this order, and cancelling deducts nothing."
              onClose={() => setCancelOrder(null)}
              onSubmit={() => void act(cancelOrder, "cancel")}
              submitLabel="Cancel order"
              busy={busy}
              error={actionError}
            >
              <p style={{ margin: 0 }}>
                {cancelOrder.recipeName} — {cancelOrder.plannedQty}{" "}
                {cancelOrder.yieldUnit} of {cancelOrder.finishedProductName}.
              </p>
            </BakeryPopup>
          ) : null}
        </>
      )}
      </div>
    </div>
  );
}
