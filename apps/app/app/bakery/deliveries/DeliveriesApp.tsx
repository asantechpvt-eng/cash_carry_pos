"use client";

// Delivery sheet + rider assignment (164, Bakery P1) — who delivers
// which cake/order, to which address, how much cash to bring back.
// A delivery goes: scheduled → assign a rider → out for delivery →
// delivered (the delivery sale runs first, so the money is posted
// exactly once) or failed (with a reason — the order stays open so
// it can be re-delivered).

import { useCallback, useEffect, useState } from "react";
import { api, apiGet, apiPost, errorText } from "@/lib/client";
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
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface DeliveryRow {
  id: string;
  advanceOrderId: string;
  orderNo: string;
  customerName: string;
  deliveryDate: string;
  orderStatus: string;
  deliveryMode: string;
  riderId: string | null;
  riderName: string | null;
  riderPhone: string | null;
  address: string | null;
  status: string;
  cashToCollectPaisa: number;
  cashCollectedPaisa: number;
  totalPaisa: number;
  advancePaisa: number;
  notes: string | null;
  deliveredAt: string | null;
}

interface RiderRow {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
}

function rs(paisa: number): string {
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

const statusTone: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = {
  scheduled: "neutral",
  out_for_delivery: "blue",
  delivered: "green",
  failed: "red",
};

const statusLabel: Record<string, string> = {
  scheduled: "Scheduled",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  failed: "Failed",
};

export default function DeliveriesApp() {
  const [date, setDate] = useState(today());
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [riders, setRiders] = useState<RiderRow[]>([]);
  const [deliveryEnabled, setDeliveryEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [popupError, setPopupError] = useState<string | null>(null);
  // Every action on this page finishes in one of these popups — no
  // inline forms in the table, no navigation away from the sheet.
  const [popup, setPopup] = useState<"assign" | "out" | "failed" | "addRider" | null>(null);
  const [activeRow, setActiveRow] = useState<DeliveryRow | null>(null);
  const [assignRiderId, setAssignRiderId] = useState("");
  const [failReason, setFailReason] = useState("");
  const [deliverForm, setDeliverForm] = useState<{
    id: string;
    balanceMethod: "cash" | "card" | "credit";
    cashCollected: string;
    notes: string;
  } | null>(null);
  const [riderForm, setRiderForm] = useState({ name: "", phone: "" });

  const load = useCallback(async () => {
    setError(null);
    try {
      const [sheet, riderData] = await Promise.all([
        apiGet<{ date: string; deliveryEnabled: boolean; deliveries: DeliveryRow[] }>(
          `/api/bakery/deliveries?date=${date}`,
        ),
        apiGet<{ riders: RiderRow[] }>("/api/bakery/riders"),
      ]);
      setDeliveries(sheet.deliveries);
      setDeliveryEnabled(sheet.deliveryEnabled);
      setRiders(riderData.riders);
    } catch (e) {
      setError(errorText(e, "Could not load the delivery sheet"));
    } finally {
      setLoaded(true);
    }
  }, [date]);

  useEffect(() => {
    load();
  }, [load]);

  async function assign() {
    if (!activeRow) return;
    if (!assignRiderId) {
      setPopupError("Pick a rider first.");
      return;
    }
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost(`/api/bakery/deliveries/${activeRow.id}/assign`, { riderId: assignRiderId });
      setNotice("Rider assigned.");
      setPopup(null);
      setActiveRow(null);
      await load();
    } catch (e) {
      setPopupError(errorText(e, "Could not assign the rider"));
    } finally {
      setBusy(false);
    }
  }

  async function markOut() {
    if (!activeRow) return;
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost(`/api/bakery/deliveries/${activeRow.id}/out`, {});
      setNotice("Out for delivery.");
      setPopup(null);
      setActiveRow(null);
      await load();
    } catch (e) {
      setPopupError(errorText(e, "Could not mark the delivery out"));
    } finally {
      setBusy(false);
    }
  }

  async function markDelivered() {
    if (!deliverForm) return;
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost(`/api/bakery/deliveries/${deliverForm.id}/delivered`, {
        balanceMethod: deliverForm.balanceMethod,
        cashCollectedPaisa:
          deliverForm.cashCollected === ""
            ? null
            : Math.round(Number(deliverForm.cashCollected) * 100),
        notes: deliverForm.notes || null,
      });
      setNotice("Delivered — the delivery sale and the cash collected are recorded.");
      setDeliverForm(null);
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not mark the delivery delivered"));
    } finally {
      setBusy(false);
    }
  }

  async function markFailed() {
    if (!activeRow) return;
    const notes = failReason.trim();
    if (!notes) {
      setPopupError("Say why the delivery failed — the reason is the record.");
      return;
    }
    setPopupError(null);
    setNotice(null);
    setBusy(true);
    try {
      await apiPost(`/api/bakery/deliveries/${activeRow.id}/failed`, { notes });
      setNotice("Marked as failed — the order stays open and can be re-delivered.");
      setPopup(null);
      setActiveRow(null);
      setFailReason("");
      await load();
    } catch (e) {
      setPopupError(errorText(e, "Could not mark the delivery failed"));
    } finally {
      setBusy(false);
    }
  }

  async function addRider() {
    setPopupError(null);
    setBusy(true);
    try {
      await apiPost("/api/bakery/riders", {
        name: riderForm.name,
        phone: riderForm.phone || null,
      });
      setRiderForm({ name: "", phone: "" });
      setNotice("Rider added.");
      setPopup(null);
      await load();
    } catch (e2) {
      setPopupError(errorText(e2, "Could not add the rider"));
    } finally {
      setBusy(false);
    }
  }

  const countBy = (status: string) => deliveries.filter((d) => d.status === status).length;
  const cashToCollectTotal = deliveries
    .filter((d) => d.status === "scheduled" || d.status === "out_for_delivery")
    .reduce((sum, d) => sum + d.cashToCollectPaisa, 0);

  async function setRiderActive(id: string, isActive: boolean) {
    setError(null);
    try {
      await api(`/api/bakery/riders/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive }),
      });
      await load();
    } catch (e) {
      setError(errorText(e, "Could not change the rider"));
    }
  }

  const q = search.trim().toLowerCase();
  const visible = deliveries.filter(
    (d) =>
      q === "" ||
      d.orderNo.toLowerCase().includes(q) ||
      d.customerName.toLowerCase().includes(q) ||
      (d.address ?? "").toLowerCase().includes(q) ||
      (d.riderName ?? "").toLowerCase().includes(q),
  );
  const activeRiders = riders.filter((r) => r.isActive);

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Deliveries"
        subtitle="Simple steps: assign a rider, send the order out, then mark it delivered with the cash the rider brought back."
        back="sidebar"
        actions={
          <button
            type="button"
            className={btnCls}
            disabled={!deliveryEnabled}
            onClick={() => {
              setPopupError(null);
              setPopup("addRider");
            }}
          >
            + Add rider
          </button>
        }
      />
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Delivery day">
          <input
            type="date"
            className={inputCls}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Field>
        <Field label="Find an order, customer or rider">
          <input
            type="search"
            className={inputCls}
            placeholder="Search deliveries…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        {[
          { label: "Scheduled", value: String(countBy("scheduled")) },
          { label: "Out", value: String(countBy("out_for_delivery")) },
          { label: "Delivered", value: String(countBy("delivered")) },
          { label: "Cash to collect", value: rs(cashToCollectTotal) },
        ].map((st) => (
          <div key={st.label} className="rounded-xl border border-line bg-panel px-3 py-2">
            <span className="text-xs text-muted">{st.label}: </span>
            <span className="text-sm font-bold">{st.value}</span>
          </div>
        ))}
      </div>
      <div className="retail-scroll">
      <ErrorBox error={error} />
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700">
          {notice}
        </div>
      )}
      {!loaded ? (
        <EmptyNote>Loading…</EmptyNote>
      ) : !deliveryEnabled ? (
        <Card title="Delivery is switched off">
          <p className="text-sm text-ink2">
            Delivery is switched off. Switch it on in Bakery Settings to see
            the delivery sheet here.
          </p>
        </Card>
      ) : (
        <>
          <Card title="Delivery sheet">
            {visible.length === 0 ? (
              <EmptyNote>
                No deliveries for {date}. Delivery-mode advance orders due on
                or before this day show up here.
              </EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Order</th>
                      <th className={thCls}>Customer / address</th>
                      <th className={thNumCls}>Cash to collect</th>
                      <th className={thCls}>Rider</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((d) => (
                      <tr key={d.id} className={trCls}>
                        <td className={tdCls}>
                          <div className="font-medium">{d.orderNo}</div>
                          <div className="text-xs text-ink2">
                            {d.deliveryDate} · total {rs(d.totalPaisa)} · advance{" "}
                            {rs(d.advancePaisa)}
                          </div>
                        </td>
                        <td className={tdCls}>
                          <div>{d.customerName}</div>
                          <div className="text-xs text-ink2">{d.address ?? "No address"}</div>
                        </td>
                        <td className={tdNumCls}>
                          {d.status === "delivered" ? (
                            <span>
                              {rs(d.cashCollectedPaisa)} collected
                            </span>
                          ) : (
                            rs(d.cashToCollectPaisa)
                          )}
                        </td>
                        <td className={tdCls}>
                          {d.riderName ? (
                            <div>
                              {d.riderName}
                              {d.riderPhone && (
                                <div className="text-xs text-ink2">{d.riderPhone}</div>
                              )}
                            </div>
                          ) : d.status === "scheduled" ? (
                            <button
                              type="button"
                              className={btnGhostCls}
                              disabled={busy}
                              onClick={() => {
                                setActiveRow(d);
                                setAssignRiderId("");
                                setPopupError(null);
                                setPopup("assign");
                              }}
                            >
                              Assign rider
                            </button>
                          ) : (
                            <span className="text-ink2">—</span>
                          )}
                        </td>
                        <td className={tdCls}>
                          <Pill tone={statusTone[d.status] ?? "neutral"}>
                            {statusLabel[d.status] ?? d.status}
                          </Pill>
                          {d.notes && (
                            <div className="mt-1 text-xs text-ink2">{d.notes}</div>
                          )}
                        </td>
                        <td className={tdCls}>
                          <span className="flex flex-wrap gap-2">
                            {d.status === "scheduled" && d.riderId && (
                              <button
                                type="button"
                                className={btnCls}
                                disabled={busy}
                                onClick={() => {
                                  setActiveRow(d);
                                  setPopupError(null);
                                  setPopup("out");
                                }}
                              >
                                Out for delivery
                              </button>
                            )}
                            {d.status === "out_for_delivery" && (
                              <button
                                type="button"
                                className={btnCls}
                                disabled={busy}
                                onClick={() => {
                                  setPopupError(null);
                                  setDeliverForm({
                                    id: d.id,
                                    balanceMethod: "cash",
                                    cashCollected: String(d.cashToCollectPaisa / 100),
                                    notes: "",
                                  });
                                }}
                              >
                                Mark delivered
                              </button>
                            )}
                            {(d.status === "scheduled" || d.status === "out_for_delivery") && (
                              <button
                                type="button"
                                className={btnDangerCls}
                                disabled={busy}
                                onClick={() => {
                                  setActiveRow(d);
                                  setFailReason("");
                                  setPopupError(null);
                                  setPopup("failed");
                                }}
                              >
                                Failed
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Riders">
            {riders.length === 0 ? (
              <EmptyNote>No riders yet — add the first one with “+ Add rider”.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Name</th>
                      <th className={thCls}>Phone</th>
                      <th className={thCls}>Status</th>
                      <th className={thCls}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {riders.map((r) => (
                      <tr key={r.id} className={trCls}>
                        <td className={tdCls}>{r.name}</td>
                        <td className={tdCls}>{r.phone ?? "—"}</td>
                        <td className={tdCls}>
                          <Pill tone={r.isActive ? "green" : "neutral"}>
                            {r.isActive ? "Active" : "Off"}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                          <button
                            type="button"
                            className={btnGhostCls}
                            onClick={() => setRiderActive(r.id, !r.isActive)}
                          >
                            {r.isActive ? "Switch off" : "Switch on"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
      </div>

      {popup === "assign" && activeRow ? (
        <BakeryPopup
          title={`Assign a rider — ${activeRow.orderNo}`}
          subtitle={`${activeRow.customerName} · ${activeRow.address ?? "No address"} · cash to collect ${rs(activeRow.cashToCollectPaisa)}.`}
          onClose={() => setPopup(null)}
          onSubmit={() => void assign()}
          submitLabel="Assign rider"
          busy={busy}
          error={popupError}
        >
          <Field label="Rider">
            <select
              className={selectCls}
              value={assignRiderId}
              onChange={(e) => setAssignRiderId(e.target.value)}
              aria-label={`Rider for ${activeRow.orderNo}`}
            >
              <option value="">Pick a rider…</option>
              {activeRiders.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
        </BakeryPopup>
      ) : null}

      {popup === "out" && activeRow ? (
        <BakeryPopup
          title={`Out for delivery — ${activeRow.orderNo}`}
          subtitle={`${activeRow.riderName ?? "Rider"} takes this order to ${activeRow.customerName} and brings back ${rs(activeRow.cashToCollectPaisa)}.`}
          onClose={() => setPopup(null)}
          onSubmit={() => void markOut()}
          submitLabel="Mark out for delivery"
          busy={busy}
          error={popupError}
        >
          <p className="text-sm text-ink2">
            The order leaves the bakery now. Mark it delivered when the
            rider comes back with the cash.
          </p>
        </BakeryPopup>
      ) : null}

      {deliverForm ? (
        <BakeryPopup
          title="Mark delivered"
          subtitle="The delivery sale runs first for the balance due, then this delivery is marked delivered — the money is posted once, never twice."
          onClose={() => setDeliverForm(null)}
          onSubmit={() => void markDelivered()}
          submitLabel="Delivered"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="How was the balance paid?">
              <select
                className={selectCls}
                value={deliverForm.balanceMethod}
                onChange={(e) =>
                  setDeliverForm((f) =>
                    f ? { ...f, balanceMethod: e.target.value as "cash" | "card" | "credit" } : f,
                  )
                }
              >
                <option value="cash">Cash (rider brought it back)</option>
                <option value="card">Card</option>
                <option value="credit">On credit (stays outstanding)</option>
              </select>
            </Field>
            <Field label="Cash the rider brought back (Rs)">
              <input
                type="number"
                min={0}
                step="0.01"
                className={inputCls}
                value={deliverForm.cashCollected}
                onChange={(e) =>
                  setDeliverForm((f) => (f ? { ...f, cashCollected: e.target.value } : f))
                }
              />
            </Field>
            <Field label="Note (optional)">
              <input
                className={inputCls}
                value={deliverForm.notes}
                onChange={(e) =>
                  setDeliverForm((f) => (f ? { ...f, notes: e.target.value } : f))
                }
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}

      {popup === "failed" && activeRow ? (
        <BakeryPopup
          title={`Delivery failed — ${activeRow.orderNo}`}
          subtitle="The order stays open and can be re-delivered. The reason is the record."
          onClose={() => setPopup(null)}
          onSubmit={() => void markFailed()}
          submitLabel="Mark as failed"
          busy={busy}
          error={popupError}
        >
          <Field label="Why did it fail?">
            <input
              className={inputCls}
              placeholder="e.g. Customer not home"
              value={failReason}
              onChange={(e) => setFailReason(e.target.value)}
              aria-label={`Failure reason for ${activeRow.orderNo}`}
            />
          </Field>
        </BakeryPopup>
      ) : null}

      {popup === "addRider" ? (
        <BakeryPopup
          title="Add a rider"
          subtitle="Riders deliver orders and bring the cash back."
          onClose={() => setPopup(null)}
          onSubmit={() => void addRider()}
          submitLabel="Add rider"
          busy={busy}
          error={popupError}
        >
          <div className="grid gap-3">
            <Field label="Rider name">
              <input
                className={inputCls}
                placeholder="e.g. Ahmed"
                value={riderForm.name}
                onChange={(e) => setRiderForm((f) => ({ ...f, name: e.target.value }))}
                required
              />
            </Field>
            <Field label="Phone (optional)">
              <input
                className={inputCls}
                placeholder="03xx xxxxxxx"
                value={riderForm.phone}
                onChange={(e) => setRiderForm((f) => ({ ...f, phone: e.target.value }))}
              />
            </Field>
          </div>
        </BakeryPopup>
      ) : null}
    </div>
  );
}
