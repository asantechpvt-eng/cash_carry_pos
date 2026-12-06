"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiDelete, apiGet, apiPost, apiPut, type ServiceChargeRow } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput } from "@/lib/money";
import { Card, EmptyNote, ErrorBox, Field, btnCls, btnDangerCls, btnGhostCls, inputCls } from "../../components/ui";

const APPLIES = ["all", "dine_in", "takeaway", "delivery", "service", "drive_thru"];

export default function ChargesManager() {
  const [charges, setCharges] = useState<ServiceChargeRow[]>([]);
  const [name, setName] = useState("");
  const [type, setType] = useState<"percent" | "fixed">("percent");
  const [valuePercent, setValuePercent] = useState("");
  const [value, setValue] = useState("");
  const [appliesTo, setAppliesTo] = useState("all");
  const [editing, setEditing] = useState<ServiceChargeRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Schema 068: the dine-in only rule for charges AND tax.
  const [dineInOnly, setDineInOnly] = useState(false);
  const [dineInOnlyBusy, setDineInOnlyBusy] = useState(false);
  const [dineInOnlySaved, setDineInOnlySaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const [data, general] = await Promise.all([
        apiGet<{ serviceCharges: ServiceChargeRow[] }>("/api/settings/service-charges"),
        apiGet<{ settings: { charges_dine_in_only?: boolean } }>("/api/settings/general"),
      ]);
      setCharges(data.serviceCharges);
      setDineInOnly(general.settings.charges_dine_in_only === true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Saved through PUT /api/settings/general with the same
  // full-payload pattern as the Kitchen card: fetch the current row,
  // send its core fields back untouched, change only this one key
  // (the route keeps every key a payload does not mention anyway).
  async function saveDineInOnly() {
    setDineInOnlyBusy(true);
    setDineInOnlySaved(false);
    setError(null);
    try {
      const current = await apiGet<{ settings: Record<string, unknown> }>("/api/settings/general");
      const s = current.settings;
      const res = await apiPut<{ settings: { charges_dine_in_only?: boolean } }>("/api/settings/general", {
        currencyCode: s.currency_code,
        currencySymbol: s.currency_symbol,
        roundingRule: s.rounding_rule,
        receiptHeader: s.receipt_header,
        receiptFooter: s.receipt_footer,
        receiptShowTaxBreakdown: s.receipt_show_tax_breakdown,
        receiptShowQr: s.receipt_show_qr,
        receiptPaperWidthMm: s.receipt_paper_width_mm,
        receiptLanguage: s.receipt_language,
        kdsStaleMinutes: s.kds_stale_minutes ?? 10,
        chargesDineInOnly: dineInOnly,
      });
      setDineInOnly(res.settings.charges_dine_in_only === true);
      setDineInOnlySaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setDineInOnlyBusy(false);
    }
  }

  function reset() {
    setName(""); setType("percent"); setValuePercent(""); setValue(""); setAppliesTo("all"); setEditing(null);
  }

  function startEdit(c: ServiceChargeRow) {
    setEditing(c);
    setName(c.name);
    setType(c.charge_type);
    setValuePercent(c.value_percent ?? "");
    setValue(c.value_paisa !== null ? paisaToRupeesInput(c.value_paisa) : "");
    setAppliesTo(c.applies_to);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = { name, chargeType: type, appliesTo };
      if (type === "percent") payload.valuePercent = parseFloat(valuePercent);
      else payload.value = value;
      if (editing) await apiPut(`/api/settings/service-charges/${editing.id}`, payload);
      else await apiPost("/api/settings/service-charges", payload);
      reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(c: ServiceChargeRow) {
    if (!confirm(`Delete service charge "${c.name}"?`)) return;
    setError(null);
    try {
      await apiDelete(`/api/settings/service-charges/${c.id}`);
      if (editing?.id === c.id) reset();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  const describe = (c: ServiceChargeRow) =>
    c.charge_type === "percent" ? `${c.value_percent}%` : formatPaisa(c.value_paisa ?? 0);

  return (
    <div className="space-y-6">
      <Card title={editing ? `Edit charge — ${editing.name}` : "Add service charge"}>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" hint="This exact name appears on the till and the receipt.">
              <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Service Charge" />
            </Field>
            <Field label="Applies to">
              <select value={appliesTo} onChange={(e) => setAppliesTo(e.target.value)} className={inputCls}>
                {APPLIES.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            </Field>
            <Field label="Type">
              <select value={type} onChange={(e) => setType(e.target.value as "percent" | "fixed")} className={inputCls}>
                <option value="percent">Percent of bill</option>
                <option value="fixed">Fixed amount</option>
              </select>
            </Field>
            {type === "percent" ? (
              <Field label="Percent (%)">
                <input required value={valuePercent} onChange={(e) => setValuePercent(e.target.value)} className={inputCls} placeholder="5" inputMode="decimal" />
              </Field>
            ) : (
              <Field label="Amount (Rs)">
                <input required value={value} onChange={(e) => setValue(e.target.value)} className={inputCls} placeholder="100.00" inputMode="decimal" />
              </Field>
            )}
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={btnCls}>{editing ? "Save" : "Add charge"}</button>
            {editing && <button type="button" className={btnGhostCls} onClick={reset}>Cancel</button>}
          </div>
          <ErrorBox error={error} />
        </form>
      </Card>

      <Card title="Dine-in only charges">
        <div className="space-y-4">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={dineInOnly}
              onChange={(e) => { setDineInOnly(e.target.checked); setDineInOnlySaved(false); }}
              className="mt-1 h-4 w-4 shrink-0"
            />
            <span>
              <span className="block font-medium">Apply service charges and tax to dine-in orders only</span>
              <span className="mt-1 block text-sm text-muted">
                When this is on, takeaway, delivery, service and drive-thru orders are priced with
                no service charge and no tax — whatever the charges above say, and whatever per-bill
                percent the till sets. Dine-in orders price exactly as they do now. Orders already
                rung keep their figures; the change applies to bills priced from now on.
              </span>
            </span>
          </label>
          <div className="flex items-center gap-3">
            <button type="button" disabled={dineInOnlyBusy} className={btnCls} onClick={() => void saveDineInOnly()}>
              Save
            </button>
            {dineInOnlySaved && <span className="text-sm text-muted">Saved.</span>}
          </div>
        </div>
      </Card>

      <Card title="Service charges">
        {charges.length === 0 ? (
          <EmptyNote>No service charges yet.</EmptyNote>
        ) : (
          <ul className="divide-y divide-line">
            {charges.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-2">
                <span>
                  {c.name}
                  <span className="ml-2 text-sm text-muted">{describe(c)} · {c.applies_to}</span>
                  {!c.is_active && <span className="ml-2 text-xs text-faint">(inactive)</span>}
                </span>
                <span className="flex gap-2">
                  <button type="button" className={btnGhostCls} onClick={() => startEdit(c)}>Edit</button>
                  <button type="button" className={btnDangerCls} onClick={() => void onDelete(c)}>Delete</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
