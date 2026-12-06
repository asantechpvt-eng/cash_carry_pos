"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiDelete, apiGet, apiPost, apiPut, type PaymentMethodRow } from "@/lib/client";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../../components/ui";

const TYPES = ["cash", "card", "wallet", "bank", "other"];

export default function PaymentsManager() {
  const [methods, setMethods] = useState<PaymentMethodRow[]>([]);
  const [name, setName] = useState("");
  const [type, setType] = useState("cash");
  const [isCredit, setIsCredit] = useState(false);
  const [editing, setEditing] = useState<PaymentMethodRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ paymentMethods: PaymentMethodRow[] }>("/api/settings/payment-methods");
      setMethods(data.paymentMethods);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function reset() { setName(""); setType("cash"); setIsCredit(false); setEditing(null); }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editing) await apiPut(`/api/settings/payment-methods/${editing.id}`, { name, type, isCredit });
      else await apiPost("/api/settings/payment-methods", { name, type, isCredit });
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(m: PaymentMethodRow) {
    if (!confirm(`Delete payment method "${m.name}"?`)) return;
    setError(null);
    try {
      await apiDelete(`/api/settings/payment-methods/${m.id}`);
      if (editing?.id === m.id) reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  return (
    <div className="space-y-6">
      <Card title={editing ? `Edit method — ${editing.name}` : "Add payment method"}>
        <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label="Name">
            <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="JazzCash" />
          </Field>
          <Field label="Type">
            <select value={type} onChange={(e) => setType(e.target.value)} className={inputCls}>
              {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm" title="Credit method: paying with it books the amount as a due on the customer's credit account — the till will refuse it without a customer">
            <input type="checkbox" checked={isCredit} onChange={(e) => setIsCredit(e.target.checked)} />
            Credit method
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={btnCls}>{editing ? "Save" : "Add"}</button>
            {editing && <button type="button" className={btnGhostCls} onClick={reset}>Cancel</button>}
          </div>
          <div className="sm:col-span-3"><ErrorBox error={error} /></div>
        </form>
      </Card>

      <Card title="Payment methods">
        {methods.length === 0 ? (
          <EmptyNote>No payment methods yet. Add Cash and Card to start.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {methods.map((m) => (
              <li key={m.id} className="flex items-center justify-between py-2">
                <span>
                  {m.name}
                  <span className="ml-2 text-sm text-muted">{m.type}</span>
                  {m.is_credit && <span className="ml-2 rounded-full bg-violet-500/15 px-2 py-0.5 text-xs font-medium text-violet-300">credit</span>}
                  {!m.is_active && <span className="ml-2 text-xs text-faint">(inactive)</span>}
                </span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => { setEditing(m); setName(m.name); setType(m.type); setIsCredit(m.is_credit); }}>Edit</button>
                  <button type="button" className={btnDangerCls} onClick={() => void onDelete(m)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
