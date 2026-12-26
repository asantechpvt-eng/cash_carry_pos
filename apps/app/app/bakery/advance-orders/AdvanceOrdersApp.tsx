"use client";

// Bakery advance / cake orders (150, Phase B/D5) — list + create +
// collect advance + deliver / cancel. The receipt shows advance
// paid + balance due, and the screen states the no-reservation rule:
// an advance order does NOT reserve stock — stock is checked on the
// delivery day, and delivery fails if there is not enough stock.
// Online-only (like bookings: no offline advance).
//
// Delivery creates one normal retail sale for the full total; the
// advance nets against it in the customer ledger, so the balance
// due is the sale total minus the advance. A customer with no
// credit limit cannot be delivered to until a limit is set (the
// 039 rule — a PIN cannot invent a credit line); the detail panel
// shows the balance due so staff can see what limit is needed.
// Cancel keeps the advance as customer credit (no auto-refund).

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { BakeryPopup } from "@/lib/bakery-popup";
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
  tdNumCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface AdvanceItem {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  unitPricePaisa: number;
  lineTotalPaisa: number;
}

interface AdvancePayment {
  id: string;
  amountPaisa: number;
  method: string;
  receivedBy: string | null;
  receivedAt: string;
}

interface AdvanceOrder {
  id: string;
  orderNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  deliveryDate: string;
  status: string;
  advancePaisa: number;
  totalPaisa: number;
  balanceDuePaisa: number;
  notes: string | null;
  cakeSize: string | null;
  cakeFlavour: string | null;
  messageOnCake: string | null;
  deliveredSaleId: string | null;
  deliveredTotalPaisa: number | null;
  createdAt: string;
  items: AdvanceItem[];
  payments: AdvancePayment[];
}

interface CustomerOption {
  id: string;
  name: string;
  phone: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
}

interface ProductOption {
  id: string;
  name: string;
  retail_price_paisa: number;
  is_sellable: boolean;
  is_active: boolean;
}

const rs = (paisa: number) => `Rs ${(paisa / 100).toLocaleString("en-PK")}`;

function statusTone(status: string): "neutral" | "green" | "amber" | "red" | "blue" {
  if (status === "delivered") return "green";
  if (status === "partial") return "amber";
  if (status === "cancelled") return "red";
  if (status === "open") return "blue";
  return "neutral";
}

function defaultDeliveryDate(): string {
  const d = new Date(Date.now() + 2 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export default function AdvanceOrdersApp() {
  const [orders, setOrders] = useState<AdvanceOrder[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [popupError, setPopupError] = useState<string | null>(null);
  // Every action on this page finishes in one of these popups — no
  // inline forms, no navigation away from the list.
  const [popup, setPopup] = useState<
    "create" | "detail" | "collect" | "deliver" | "cancel" | null
  >(null);

  // Create form
  const [customerId, setCustomerId] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(defaultDeliveryDate());
  const [formItems, setFormItems] = useState<{ productId: string; qty: string }[]>([
    { productId: "", qty: "1" },
  ]);
  const [notes, setNotes] = useState("");
  const [cakeSize, setCakeSize] = useState("");
  const [cakeFlavour, setCakeFlavour] = useState("");
  const [messageOnCake, setMessageOnCake] = useState("");
  const [creating, setCreating] = useState(false);

  // Collect / deliver forms (detail panel)
  const [collectAmount, setCollectAmount] = useState("");
  const [collectMethod, setCollectMethod] = useState("cash");
  const [balanceMethod, setBalanceMethod] = useState("cash");
  const [approvalPin, setApprovalPin] = useState("");
  const [acting, setActing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter === "all" ? "" : `?status=${statusFilter}`;
      const data = await apiGet<{ orders: AdvanceOrder[] }>(
        `/api/bakery/advance-orders${qs}`,
      );
      setOrders(data.orders ?? []);
      const [cust, prod] = await Promise.all([
        apiGet<{ customers: CustomerOption[] }>("/api/retail/credit"),
        apiGet<{ products: ProductOption[] }>("/api/retail/products"),
      ]);
      setCustomers(cust.customers ?? []);
      setProducts((prod.products ?? []).filter((p) => p.is_sellable && p.is_active));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load advance orders");
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = orders.find((o) => o.id === selectedId) ?? null;
  const q = search.trim().toLowerCase();
  const visibleOrders = q
    ? orders.filter((o) =>
        [
          o.orderNo,
          o.customerName,
          o.customerPhone,
          ...o.items.map((i) => i.productName),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : orders;

  const formTotal = formItems.reduce((sum, it) => {
    const p = products.find((x) => x.id === it.productId);
    const qty = Number(it.qty);
    if (!p || !Number.isFinite(qty) || qty <= 0) return sum;
    return sum + Math.round(qty * p.retail_price_paisa);
  }, 0);

  async function createOrder() {
    setPopupError(null);
    setNotice(null);
    const items = formItems
      .filter((it) => it.productId !== "")
      .map((it) => ({ productId: it.productId, qty: Number(it.qty) }));
    if (!customerId) {
      setPopupError("Pick a customer — an advance order needs a customer with a name and mobile number");
      return;
    }
    if (items.length === 0) {
      setPopupError("Add at least one item to the order");
      return;
    }
    setCreating(true);
    try {
      const data = await apiPost<{ order: AdvanceOrder }>("/api/bakery/advance-orders", {
        customerId,
        deliveryDate,
        items,
        notes: notes.trim() || null,
        cakeSize: cakeSize.trim() || null,
        cakeFlavour: cakeFlavour.trim() || null,
        messageOnCake: messageOnCake.trim() || null,
      });
      setNotice(`${data.order.orderNo} created — total ${rs(data.order.totalPaisa)}. No stock is reserved; stock is checked on the delivery day.`);
      setCustomerId("");
      setDeliveryDate(defaultDeliveryDate());
      setFormItems([{ productId: "", qty: "1" }]);
      setNotes("");
      setCakeSize("");
      setCakeFlavour("");
      setMessageOnCake("");
      setPopup(null);
      await load();
      setSelectedId(data.order.id);
    } catch (err) {
      setPopupError(err instanceof Error ? err.message : "Could not create the order");
    } finally {
      setCreating(false);
    }
  }

  async function collect(order: AdvanceOrder) {
    setPopupError(null);
    setNotice(null);
    const amount = Number(collectAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPopupError("Enter an advance amount greater than zero");
      return;
    }
    setActing(true);
    try {
      const data = await apiPost<{ order: AdvanceOrder }>(
        `/api/bakery/advance-orders/${order.id}/advance`,
        { amount, method: collectMethod },
      );
      setNotice(
        `Advance of Rs ${amount.toLocaleString("en-PK")} recorded on ${data.order.orderNo} — advance paid ${rs(data.order.advancePaisa)}, balance due ${rs(data.order.balanceDuePaisa)}.`,
      );
      setCollectAmount("");
      setPopup(null);
      await load();
    } catch (err) {
      setPopupError(err instanceof Error ? err.message : "Could not record the advance");
    } finally {
      setActing(false);
    }
  }

  async function deliver(order: AdvanceOrder) {
    setPopupError(null);
    setNotice(null);
    setActing(true);
    try {
      const data = await apiPost<{
        order: AdvanceOrder;
        balance_due_paisa: number;
        balance_paid_paisa: number;
      }>(`/api/bakery/advance-orders/${order.id}/deliver`, {
        balanceMethod,
        approvalPin: approvalPin.trim() || null,
      });
      setNotice(
        `${data.order.orderNo} delivered — one sale created, advance applied once, balance due ${rs(data.balance_due_paisa)}${data.balance_paid_paisa > 0 ? ` (paid ${rs(data.balance_paid_paisa)})` : " (left on credit)"}.`,
      );
      setApprovalPin("");
      setPopup(null);
      await load();
    } catch (err) {
      setPopupError(err instanceof Error ? err.message : "Could not deliver the order");
    } finally {
      setActing(false);
    }
  }

  async function cancel(order: AdvanceOrder) {
    setPopupError(null);
    setNotice(null);
    setActing(true);
    try {
      await apiPost(`/api/bakery/advance-orders/${order.id}/cancel`, {});
      setNotice(`${order.orderNo} cancelled — the advance of ${rs(order.advancePaisa)} stays as customer credit.`);
      setPopup(null);
      setSelectedId(null);
      await load();
    } catch (err) {
      setPopupError(err instanceof Error ? err.message : "Could not cancel the order");
    } finally {
      setActing(false);
    }
  }

  const openOrders = orders.filter((o) => o.status === "open" || o.status === "partial");
  const balanceDueTotal = openOrders.reduce((sum, o) => sum + o.balanceDuePaisa, 0);
  const todayStr = new Date().toISOString().slice(0, 10);
  const dueToday = openOrders.filter((o) => o.deliveryDate === todayStr).length;

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Advance Orders"
        subtitle="Simple steps: take the order, collect advance payment, then deliver and collect the balance."
        back="sidebar"
        actions={
          <button
            type="button"
            className={btnCls}
            onClick={() => {
              setPopupError(null);
              setPopup("create");
            }}
          >
            + New order
          </button>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        {[
          { label: "Open orders", value: String(openOrders.length) },
          { label: "Due today", value: String(dueToday) },
          { label: "Balance due", value: rs(balanceDueTotal) },
        ].map((s) => (
          <div
            key={s.label}
            className="rounded-xl border border-line bg-panel px-3 py-2"
          >
            <span className="text-xs text-muted">{s.label}: </span>
            <span className="text-sm font-bold">{s.value}</span>
          </div>
        ))}
      </div>
      <div className="retail-scroll">
      {error ? <ErrorBox error={error} /> : null}
      {notice ? (
        <div className="mb-4 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 ring-1 ring-inset ring-emerald-500/30">
          {notice}
        </div>
      ) : null}
      <div className="mb-4">
        <Card title="How advance orders work">
          <p className="text-sm text-slate-600">
            Advance orders do <strong>not reserve stock</strong> — stock is
            checked on the delivery day, and delivery fails if there is not
            enough stock. The advance is recorded once as a ledger receipt;
            cancelling keeps it as customer credit (no auto-refund).
          </p>
        </Card>
      </div>

      <div className="mb-3 flex items-center gap-2">
        <label className="text-sm font-medium" htmlFor="status-filter">Status</label>
        <select
          id="status-filter"
          className={selectCls}
          style={{ maxWidth: 200 }}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">All</option>
          <option value="open">Open</option>
          <option value="partial">Partial</option>
          <option value="delivered">Delivered</option>
          <option value="cancelled">Cancelled</option>
        </select>
        {orders.length > 0 ? (
          <input
            className={inputCls}
            type="search"
            placeholder="Search by order, customer or cake…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search advance orders"
            style={{ maxWidth: 360 }}
          />
        ) : null}
      </div>

      {loading ? (
        <EmptyNote>Loading advance orders…</EmptyNote>
      ) : orders.length === 0 ? (
        <EmptyNote>No advance orders yet. Use “+ New order” to take the first one.</EmptyNote>
      ) : visibleOrders.length === 0 ? (
        <EmptyNote>No advance order matches this search.</EmptyNote>
      ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Order</th>
                <th className={thCls}>Customer</th>
                <th className={thCls}>Delivery</th>
                <th className={thCls}>Total</th>
                <th className={thCls}>Advance</th>
                <th className={thCls}>Balance due</th>
                <th className={thCls}>Status</th>
                <th className={thCls} />
              </tr>
            </thead>
            <tbody>
              {visibleOrders.map((o) => (
                <tr key={o.id} className={trCls}>
                  <td className={tdCls}>{o.orderNo}</td>
                  <td className={tdCls}>
                    {o.customerName}
                    <span className="block text-xs text-slate-500">{o.customerPhone}</span>
                  </td>
                  <td className={tdCls}>{o.deliveryDate}</td>
                  <td className={tdNumCls}>{rs(o.totalPaisa)}</td>
                  <td className={tdNumCls}>{rs(o.advancePaisa)}</td>
                  <td className={tdNumCls}>{rs(o.balanceDuePaisa)}</td>
                  <td className={tdCls}>
                    <Pill tone={statusTone(o.status)}>{o.status}</Pill>
                  </td>
                  <td className={tdCls}>
                    <button
                      className={btnGhostCls}
                      onClick={() => {
                        setSelectedId(o.id);
                        setPopupError(null);
                        setPopup("detail");
                      }}
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </div>

      {popup === "create" ? (
        <BakeryPopup
          title="New advance order"
          subtitle="Pick the customer, the delivery day and the items. Prices are saved from the list at order time."
          onClose={() => setPopup(null)}
          onSubmit={() => void createOrder()}
          submitLabel="Create order"
          busy={creating}
          error={popupError}
          size="lg"
        >
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Customer (name + mobile required)">
              <select
                className={selectCls}
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
              >
                <option value="">Select a customer…</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} — {c.phone}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Delivery date">
              <input
                type="date"
                className={inputCls}
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                required
              />
            </Field>
            <div className="md:col-span-2">
              <span className="mb-1 block text-sm font-medium">Items (price snapshotted at order time)</span>
              {formItems.map((it, idx) => (
                <div key={idx} className="mb-2 flex gap-2">
                  <select
                    className={selectCls}
                    value={it.productId}
                    onChange={(e) => {
                      const next = [...formItems];
                      next[idx] = { ...next[idx], productId: e.target.value };
                      setFormItems(next);
                    }}
                  >
                    <option value="">Select a product…</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {rs(p.retail_price_paisa)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    className={inputCls}
                    style={{ maxWidth: 120 }}
                    value={it.qty}
                    onChange={(e) => {
                      const next = [...formItems];
                      next[idx] = { ...next[idx], qty: e.target.value };
                      setFormItems(next);
                    }}
                    aria-label="Quantity"
                  />
                  <button
                    type="button"
                    className={btnGhostCls}
                    onClick={() => setFormItems(formItems.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                type="button"
                className={btnGhostCls}
                onClick={() => setFormItems([...formItems, { productId: "", qty: "1" }])}
              >
                + Add item
              </button>
              <p className="mt-2 text-sm text-slate-600">
                Order total (preview): <strong>{rs(formTotal)}</strong> — the
                server snapshots the catalog prices when the order is created.
              </p>
            </div>
            <Field label="Cake size (optional)">
              <input className={inputCls} value={cakeSize} onChange={(e) => setCakeSize(e.target.value)} placeholder="e.g. 2 kg" />
            </Field>
            <Field label="Cake flavour (optional)">
              <input className={inputCls} value={cakeFlavour} onChange={(e) => setCakeFlavour(e.target.value)} placeholder="e.g. Chocolate" />
            </Field>
            <div className="md:col-span-2">
              <Field label="Message on cake (optional)">
                <input className={inputCls} value={messageOnCake} onChange={(e) => setMessageOnCake(e.target.value)} placeholder="e.g. Happy Birthday Ayesha" />
              </Field>
            </div>
            <div className="md:col-span-2">
              <Field label="Notes (optional)">
                <input className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "detail" && selected ? (
        <BakeryPopup
          title={`${selected.orderNo} — ${selected.customerName}`}
          subtitle={`Delivery ${selected.deliveryDate}${selected.cakeSize ? ` · ${selected.cakeSize}` : ""}${selected.cakeFlavour ? ` · ${selected.cakeFlavour}` : ""}${selected.messageOnCake ? ` · “${selected.messageOnCake}”` : ""}`}
          onClose={() => setPopup(null)}
          error={popupError}
          size="lg"
        >
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Item</th>
                  <th className={thCls}>Qty</th>
                  <th className={thCls}>Price</th>
                  <th className={thCls}>Line total</th>
                </tr>
              </thead>
              <tbody>
                {selected.items.map((it) => (
                  <tr key={it.id} className={trCls}>
                    <td className={tdCls}>{it.productName}</td>
                    <td className={tdNumCls}>{it.qty}</td>
                    <td className={tdNumCls}>{rs(it.unitPricePaisa)}</td>
                    <td className={tdNumCls}>{rs(it.lineTotalPaisa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 grid gap-1 text-sm md:grid-cols-3">
            <p>Total: <strong>{rs(selected.totalPaisa)}</strong></p>
            <p>Advance paid: <strong>{rs(selected.advancePaisa)}</strong></p>
            <p>Balance due: <strong>{rs(selected.balanceDuePaisa)}</strong></p>
          </div>
          {selected.deliveredTotalPaisa !== null ? (
            <p className="mt-1 text-sm text-slate-600">
              Delivery sale total: {rs(selected.deliveredTotalPaisa)}
              {selected.deliveredTotalPaisa !== selected.totalPaisa
                ? " (differs from the order total — a price changed after the order)"
                : ""}
            </p>
          ) : null}
          {selected.payments.length > 0 ? (
            <div className="mt-3">
              <h3 className="mb-1 text-sm font-semibold">Advance payments (each posted once to the customer ledger)</h3>
              <ul className="list-disc pl-5 text-sm">
                {selected.payments.map((p) => (
                  <li key={p.id}>
                    {rs(p.amountPaisa)} · {p.method} · {new Date(p.receivedAt).toLocaleString()}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-3 text-xs text-slate-500">
            Advance orders do not reserve stock — stock is checked on the delivery day.
          </p>
          {(selected.status === "open" || selected.status === "partial") ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("collect");
                }}
              >
                Collect advance
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("deliver");
                }}
              >
                Deliver order
              </button>
              <button
                type="button"
                className={btnDangerCls}
                onClick={() => {
                  setPopupError(null);
                  setPopup("cancel");
                }}
              >
                Cancel order
              </button>
            </div>
          ) : null}
        </BakeryPopup>
      ) : null}

      {popup === "collect" && selected ? (
        <BakeryPopup
          title={`Collect advance — ${selected.orderNo}`}
          subtitle={`Balance due now: ${rs(selected.balanceDuePaisa)}. The advance is posted once to the customer ledger.`}
          onClose={() => setPopup("detail")}
          onSubmit={() => void collect(selected)}
          submitLabel="Collect"
          busy={acting}
          error={popupError}
        >
          <div className="flex gap-2">
            <input
              type="number"
              min="0"
              step="0.01"
              className={inputCls}
              placeholder="Amount (Rs)"
              value={collectAmount}
              onChange={(e) => setCollectAmount(e.target.value)}
              aria-label="Advance amount in rupees"
            />
            <select
              className={selectCls}
              value={collectMethod}
              onChange={(e) => setCollectMethod(e.target.value)}
              aria-label="Payment method"
            >
              <option value="cash">Cash</option>
              <option value="card">Card</option>
              <option value="bank">Bank</option>
            </select>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "deliver" && selected ? (
        <BakeryPopup
          title={`Deliver — ${selected.orderNo}`}
          subtitle="Delivering creates one normal sale for the full total; the advance is applied once against it."
          onClose={() => setPopup("detail")}
          onSubmit={() => void deliver(selected)}
          submitLabel="Deliver"
          busy={acting}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Balance settlement">
              <select
                className={selectCls}
                value={balanceMethod}
                onChange={(e) => setBalanceMethod(e.target.value)}
              >
                <option value="cash">Balance paid in cash</option>
                <option value="card">Balance paid by card</option>
                <option value="credit">Balance stays on credit</option>
              </select>
            </Field>
            <Field label="Supervisor PIN (only if over the credit limit)">
              <input
                type="password"
                className={inputCls}
                value={approvalPin}
                onChange={(e) => setApprovalPin(e.target.value)}
              />
            </Field>
            <p className="text-xs text-slate-500">
              Delivery needs a credit limit of at least the balance due on this customer — set it in the Credit Ledger first if delivery is refused.
            </p>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "cancel" && selected ? (
        <BakeryPopup
          title={`Cancel — ${selected.orderNo}`}
          subtitle={`${selected.orderNo} will be cancelled and the advance of ${rs(selected.advancePaisa)} will stay as customer credit (no refund).`}
          onClose={() => setPopup("detail")}
          onSubmit={() => void cancel(selected)}
          submitLabel="Cancel this order"
          busy={acting}
          error={popupError}
        >
          <p className="text-sm text-slate-600">
            This cannot be undone. The customer keeps the advance as credit
            for a future order.
          </p>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
