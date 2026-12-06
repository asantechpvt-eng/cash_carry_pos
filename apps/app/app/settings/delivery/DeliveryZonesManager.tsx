"use client";

// Delivery zones (schema 028): named areas, each with its own delivery
// fee. At the till, picking a zone fills the fee (the cashier can still
// change it, or type 0 to waive); orders keep the zone as their area
// label and the Delivery Board groups by it. Deactivation — never a
// hard delete — so old orders keep their zone name.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiDelete, apiGet, apiPost, apiPut, type DeliveryZoneRow } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput } from "@/lib/money";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnGhostCls, inputCls } from "../../components/ui";

export default function DeliveryZonesManager() {
  const [zones, setZones] = useState<DeliveryZoneRow[]>([]);
  const [name, setName] = useState("");
  const [fee, setFee] = useState("");
  const [editing, setEditing] = useState<DeliveryZoneRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ deliveryZones: DeliveryZoneRow[] }>("/api/settings/delivery-zones");
      setZones(data.deliveryZones);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function reset() {
    setName(""); setFee(""); setEditing(null);
  }

  function startEdit(z: DeliveryZoneRow) {
    setEditing(z);
    setName(z.name);
    setFee(paisaToRupeesInput(z.fee_paisa));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        name,
        fee,
        // Editing re-sends the zone's current state so a rename can
        // never silently reactivate a deactivated zone (or vice versa).
        isActive: editing ? editing.is_active : true,
      };
      if (editing) await apiPut(`/api/settings/delivery-zones/${editing.id}`, payload);
      else await apiPost("/api/settings/delivery-zones", payload);
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onToggleActive(z: DeliveryZoneRow) {
    setError(null);
    try {
      if (z.is_active) {
        await apiDelete(`/api/settings/delivery-zones/${z.id}`);
      } else {
        await apiPut(`/api/settings/delivery-zones/${z.id}`, {
          name: z.name,
          feePaisa: z.fee_paisa,
          isActive: true,
        });
      }
      if (editing?.id === z.id) reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Delivery Zones</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The areas your riders cover, with the fee for each. At the till, picking a
          zone fills the delivery fee automatically — the cashier can still adjust
          it or waive it. Orders placed on the online store keep the standard fee
          from Receipt &amp; Currency settings.
        </p>
      </div>

      <Card title={editing ? `Edit zone — ${editing.name}` : "Add delivery zone"}>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Zone name" hint="An area your riders know — it appears on the till and the Delivery Board.">
              <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="DHA Phase 1" />
            </Field>
            <Field label="Delivery fee (Rs)" hint="0 means this area is always free delivery.">
              <input required value={fee} onChange={(e) => setFee(e.target.value)} className={inputCls} placeholder="150.00" inputMode="decimal" />
            </Field>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={btnCls}>{editing ? "Save" : "Add zone"}</button>
            {editing && <button type="button" className={btnGhostCls} onClick={reset}>Cancel</button>}
          </div>
          <ErrorBox error={error} />
        </form>
      </Card>

      <Card title="Zones">
        {zones.length === 0 ? (
          <EmptyNote>
            No delivery zones yet. Add your first area above — until then the till
            charges the standard fee on every delivery.
          </EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {zones.map((z) => (
              <li key={z.id} className="flex items-center justify-between py-2">
                <span>
                  {z.name}
                  <span className="ml-2 text-sm text-muted">
                    {z.fee_paisa > 0 ? formatPaisa(z.fee_paisa) : "Free delivery"}
                  </span>
                  {!z.is_active && <span className="ml-2 text-xs text-faint">(inactive — not offered at the till)</span>}
                </span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => startEdit(z)}>Edit</button>
                  <button type="button" className={btnGhostCls} onClick={() => void onToggleActive(z)}>
                    {z.is_active ? "Deactivate" : "Reactivate"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
