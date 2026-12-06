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

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPost } from "@/lib/client";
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

  async function createOrder(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const items = formItems
      .filter((it) => it.productId !== "")
      .map((it) => ({ productId: it.productId, qty: Number(it.qty) }));
    if (!customerId) {
      setError("Pick a customer — an advance order needs a customer with a name and mobile number");
      return;
    }
    if (items.length === 0) {
      setError("Add at least one item to the order");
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
      await load();
      setSelectedId(data.order.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the order");
    } finally {
      setCreating(false);
    }
  }

  async function collect(order: AdvanceOrder) {
    setError(null);
    setNotice(null);
    const amount = Number(collectAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Enter an advance amount greater than zero");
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
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the advance");
    } finally {
      setActing(false);
    }
  }

  async function deliver(order: AdvanceOrder) {
    setError(null);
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
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not deliver the order");
    } finally {
      setActing(false);
    }
  }

  async function cancel(order: AdvanceOrder) {
    setError(null);
    setNotice(null);
    if (
      !window.confirm(
        `${order.orderNo} will be cancelled and the advance of ${rs(order.advancePaisa)} will stay as customer credit (no refund). Continue?`,
      )
    ) {
      return;
    }
    setActing(true);
    try {
      await apiPost(`/api/bakery/advance-orders/${order.id}/cancel`, {});
      setNotice(`${order.orderNo} cancelled — the advance of ${rs(order.advancePaisa)} stays as customer credit.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the order");
    } finally {
      setActing(false);
    }
  }

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Advance Orders"
        subtitle="Cake and advance orders — collect the advance once, deliver as one normal sale, balance due exact."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
      />
      <div className="retail-scroll">
      {error ? <ErrorBox error={error} /> : null}
      {notice ? (
        <div className="mb-4 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 ring-1 ring-inset ring-emerald-500/30">
          {notice}
        </div>
      ) : null}
      <div className="mb-4">
        <Card title="Advance orders">
          <p className="text-sm text-slate-600">
            Advance orders do <strong>not reserve stock</strong> — stock is
            checked on the delivery day, and delivery fails if there is not
            enough stock. The advance is recorded once as a ledger receipt;
            cancelling keeps it as customer credit (no auto-refund).
          </p>
        </Card>
      </div>

      <div className="mb-4">
        <Card title="New advance order">
        <form onSubmit={createOrder} className="grid gap-3 md:grid-cols-2">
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
          <div className="md:col-span-2">
            <button type="submit" className={btnCls} disabled={creating}>
              {creating ? "Creating…" : "Create advance order"}
            </button>
          </div>
        </form>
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
      </div>

      {loading ? (
        <EmptyNote>Loading advance orders…</EmptyNote>
      ) : orders.length === 0 ? (
        <EmptyNote>No advance orders yet.</EmptyNote>
      ) : (
        <div className="mb-4">
          <input
            className={inputCls}
            type="search"
            placeholder="Search by order, customer or cake…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search advance orders"
            style={{ maxWidth: 360 }}
          />
        </div>
      )}
      {!loading && orders.length > 0 && visibleOrders.length === 0 ? (
        <EmptyNote>No advance order matches this search.</EmptyNote>
      ) : !loading && orders.length > 0 ? (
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
                    <button className={btnGhostCls} onClick={() => setSelectedId(o.id)}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {selected ? (
        <div className="mt-6">
          <Card title={`${selected.orderNo} — ${selected.customerName}`}>
          <p className="mb-3 text-sm text-slate-600">
            Delivery {selected.deliveryDate}
            {selected.cakeSize ? ` · ${selected.cakeSize}` : ""}
            {selected.cakeFlavour ? ` · ${selected.cakeFlavour}` : ""}
            {selected.messageOnCake ? ` · “${selected.messageOnCake}”` : ""}
          </p>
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
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-semibold">Collect advance</h3>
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
                  <button className={btnCls} disabled={acting} onClick={() => void collect(selected)}>
                    Collect
                  </button>
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-semibold">Deliver (creates one normal sale)</h3>
                <div className="flex gap-2">
                  <select
                    className={selectCls}
                    value={balanceMethod}
                    onChange={(e) => setBalanceMethod(e.target.value)}
                    aria-label="Balance settlement"
                  >
                    <option value="cash">Balance paid in cash</option>
                    <option value="card">Balance paid by card</option>
                    <option value="credit">Balance stays on credit</option>
                  </select>
                  <input
                    type="password"
                    className={inputCls}
                    placeholder="Supervisor PIN (only if over the credit limit)"
                    value={approvalPin}
                    onChange={(e) => setApprovalPin(e.target.value)}
                  />
                  <button className={btnCls} disabled={acting} onClick={() => void deliver(selected)}>
                    Deliver
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Delivery needs a credit limit of at least the balance due on this customer — set it in the Credit Ledger first if delivery is refused.
                </p>
              </div>
              <div>
                <button className={btnDangerCls} disabled={acting} onClick={() => void cancel(selected)}>
                  Cancel order (advance stays as credit)
                </button>
              </div>
            </div>
          ) : null}
          <div className="mt-4">
            <button className={btnGhostCls} onClick={() => setSelectedId(null)}>
              Close
            </button>
          </div>
          </Card>
        </div>
      ) : null}
      </div>
    </div>
  );
}
