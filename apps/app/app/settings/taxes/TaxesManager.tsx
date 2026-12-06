"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiDelete, apiGet, apiPost, apiPut, type TaxProfileRow } from "@/lib/client";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../../components/ui";

export default function TaxesManager() {
  const [profiles, setProfiles] = useState<TaxProfileRow[]>([]);
  const [name, setName] = useState("");
  const [rate, setRate] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [pricesIncludeTax, setPricesIncludeTax] = useState(false);
  const [editing, setEditing] = useState<TaxProfileRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ taxProfiles: TaxProfileRow[] }>("/api/settings/tax-profiles");
      setProfiles(data.taxProfiles);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function reset() { setName(""); setRate(""); setIsDefault(false); setPricesIncludeTax(false); setEditing(null); }

  function startEdit(p: TaxProfileRow) {
    setEditing(p);
    setName(p.name);
    setRate(p.rate_percent);
    setIsDefault(p.is_default);
    setPricesIncludeTax(p.prices_include_tax === true);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = { name, ratePercent: parseFloat(rate), isDefault, pricesIncludeTax };
      if (editing) await apiPut(`/api/settings/tax-profiles/${editing.id}`, payload);
      else await apiPost("/api/settings/tax-profiles", payload);
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(p: TaxProfileRow) {
    if (!confirm(`Delete tax profile "${p.name}"? Items using it fall back to the default.`)) return;
    setError(null);
    try {
      await apiDelete(`/api/settings/tax-profiles/${p.id}`);
      if (editing?.id === p.id) reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  return (
    <div className="space-y-6">
      <Card title={editing ? `Edit tax profile — ${editing.name}` : "Add tax profile"}>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name">
              <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="GST 18%" />
            </Field>
            <Field label="Rate (%)">
              <input required value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls} placeholder="18" inputMode="decimal" />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            Default profile (items without their own profile use this)
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={pricesIncludeTax} onChange={(e) => setPricesIncludeTax(e.target.checked)} className="mt-0.5" />
            <span>
              Prices include tax
              <span className="block text-xs text-muted">
                Prices are what the customer pays — the tax is taken out of the
                price, not added on top. E.g. an item at Rs 380 with 18% GST bills
                Rs 380 total (Rs 322.03 + Rs 57.97 tax included).
              </span>
            </span>
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={btnCls}>{editing ? "Save" : "Add profile"}</button>
            {editing && <button type="button" className={btnGhostCls} onClick={reset}>Cancel</button>}
          </div>
          <ErrorBox error={error} />
        </form>
      </Card>

      <Card title="Tax profiles">
        {profiles.length === 0 ? (
          <EmptyNote>No tax profiles yet.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {profiles.map((p) => (
              <li key={p.id} className="flex items-center justify-between py-2">
                <span>
                  {p.name}
                  <span className="ml-2 text-sm text-muted">{p.rate_percent}%</span>
                  {p.prices_include_tax && <span className="ml-2 rounded bg-sky-700 px-2 py-0.5 text-xs text-white">prices include tax</span>}
                  {p.is_default && <span className="ml-2 rounded bg-emerald-600 px-2 py-0.5 text-xs text-white">default</span>}
                  {!p.is_active && <span className="ml-2 text-xs text-faint">(inactive)</span>}
                </span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => startEdit(p)}>Edit</button>
                  <button type="button" className={btnDangerCls} onClick={() => void onDelete(p)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
