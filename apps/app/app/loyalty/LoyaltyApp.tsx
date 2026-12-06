"use client";

// Loyalty & Coupons (Phase 10, M15) — the settings that drive the
// points engine, and the coupon book. Points: customers earn
// floor(total / Rs 100) × rate at payment and redeem at the till
// through the billing engine; coupons ride the same discount path
// with hard validity/usage limits, each refusal carrying its reason.

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, apiGet } from "@/lib/client";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  Card, EmptyNote, ErrorBox, Field, Pill, btnCls, btnDangerCls, btnGhostCls, inputCls,
} from "../components/ui";

interface Settings {
  enabled: boolean; earn_points_per_100rs: number;
  point_value_paisa: number; min_redeem_points: number;
}
interface Coupon {
  id: string; code: string; kind: "percent" | "fixed";
  value_percent: string | null; value_paisa: number | null;
  min_bill_paisa: number; valid_from: string | null; valid_to: string | null;
  usage_limit: number | null; per_customer_limit: number | null;
  is_active: boolean; redemptions: number; discount_given_paisa: number;
}
interface Liability {
  outstanding_points: number; value_paisa: number;
  customers_with_points: number; enabled: boolean;
}

const emptyCoupon = {
  code: "", kind: "percent", value: "", minBill: "",
  usageLimit: "", perCustomerLimit: "",
};

export default function LoyaltyApp() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [liability, setLiability] = useState<Liability | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState(emptyCoupon);
  const [busy, setBusy] = useState(false);
  // Point value is edited as a rupee string (like every other money field);
  // null = untouched, derive the display from the stored paisa value.
  const [pointValueRs, setPointValueRs] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, c, l] = await Promise.all([
        apiGet<{ settings: Settings }>("/api/loyalty/settings"),
        apiGet<{ coupons: Coupon[] }>("/api/loyalty/coupons"),
        apiGet<Liability>("/api/reports/loyalty-liability"),
      ]);
      setSettings(s.settings);
      setCoupons(c.coupons);
      setLiability(l);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load loyalty");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function saveSettings(ev: FormEvent) {
    ev.preventDefault();
    if (!settings) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const pointValuePaisa = pointValueRs === null
        ? settings.point_value_paisa
        : rupeesToPaisa(pointValueRs);
      if (pointValuePaisa === null) {
        setError("Enter the value of 1 point in rupees — e.g. 1");
        setBusy(false);
        return;
      }
      const d = await api<{ settings: Settings }>("/api/loyalty/settings", {
        method: "PUT",
        body: JSON.stringify({
          enabled: settings.enabled,
          earnPointsPer100rs: settings.earn_points_per_100rs,
          pointValuePaisa,
          minRedeemPoints: settings.min_redeem_points,
        }),
      });
      setSettings(d.settings);
      setPointValueRs(null);
      setNotice("Loyalty settings saved");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function createCoupon(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      const valuePaisa = form.kind === "fixed" ? rupeesToPaisa(form.value) : null;
      if (form.kind === "fixed" && (valuePaisa === null || valuePaisa <= 0)) {
        setError("Enter the coupon value in rupees");
        return;
      }
      await api("/api/loyalty/coupons", {
        method: "POST",
        body: JSON.stringify({
          code: form.code,
          kind: form.kind,
          valuePercent: form.kind === "percent" ? Number(form.value) : undefined,
          valuePaisa: valuePaisa ?? undefined,
          minBillPaisa: form.minBill ? rupeesToPaisa(form.minBill) : 0,
          usageLimit: form.usageLimit ? Number(form.usageLimit) : null,
          perCustomerLimit: form.perCustomerLimit ? Number(form.perCustomerLimit) : null,
        }),
      });
      setNotice(`Coupon ${form.code.toUpperCase()} created`);
      setForm(emptyCoupon);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Create failed");
    } finally { setBusy(false); }
  }

  async function deactivate(id: string, code: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/loyalty/coupons/${id}`, { method: "DELETE" });
      setNotice(`Coupon ${code} deactivated`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Deactivate failed");
    } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto w-full max-w-[1500px] p-6">
      <header className="flex flex-wrap items-center gap-3">
        <Link href="/" className="inline-flex min-h-10 items-center text-sm text-muted hover:text-ink">← Home</Link>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Loyalty & Coupons</h1>
        {liability && (
          <span className="tnum text-sm text-muted">
            Outstanding: <strong>{liability.outstanding_points} points</strong> ({formatPaisa(liability.value_paisa)}) across {liability.customers_with_points} customers
          </span>
        )}
      </header>
      <div className="mt-5 space-y-6">
        <ErrorBox error={error} />
        {notice && <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">{notice}</p>}

        {settings && (
          <Card title="Points settings">
            <form onSubmit={saveSettings} className="grid gap-5 sm:grid-cols-4">
              <Field label="Loyalty enabled">
                <select
                  className={inputCls}
                  value={settings.enabled ? "yes" : "no"}
                  onChange={(e) => setSettings({ ...settings, enabled: e.target.value === "yes" })}
                >
                  <option value="yes">Enabled</option>
                  <option value="no">Disabled</option>
                </select>
              </Field>
              <Field label="Points earned per Rs 100 spent" hint="Earn = floor(total ÷ Rs 100) × this rate, at payment">
                <input
                  className={inputCls} inputMode="numeric"
                  value={settings.earn_points_per_100rs}
                  onChange={(e) => setSettings({ ...settings, earn_points_per_100rs: Number(e.target.value) || 0 })}
                />
              </Field>
              <Field label="Value of 1 point (Rs)" hint="How much one point takes off the bill when a customer redeems points. Rs 1 is the usual choice.">
                <input
                  className={inputCls} inputMode="decimal"
                  value={pointValueRs ?? paisaToRupeesInput(settings.point_value_paisa)}
                  onChange={(e) => setPointValueRs(e.target.value)}
                />
              </Field>
              <Field label="Minimum points per redemption">
                <input
                  className={inputCls} inputMode="numeric"
                  value={settings.min_redeem_points}
                  onChange={(e) => setSettings({ ...settings, min_redeem_points: Number(e.target.value) || 1 })}
                />
              </Field>
              <div><button className={btnCls} disabled={busy}>Save settings</button></div>
            </form>
          </Card>
        )}

        <Card title="Create coupon">
          <form onSubmit={createCoupon} className="grid gap-5 sm:grid-cols-3">
            <Field label="Code">
              <input className={`${inputCls} uppercase`} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="WELCOME10" required />
            </Field>
            <Field label="Kind">
              <select className={inputCls} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="percent">Percent off</option>
                <option value="fixed">Fixed Rs off</option>
              </select>
            </Field>
            <Field label={form.kind === "percent" ? "Percent (e.g. 10)" : "Value (Rs)"}>
              <input className={inputCls} value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} inputMode="decimal" required />
            </Field>
            <Field label="Minimum bill (Rs, optional)">
              <input className={inputCls} value={form.minBill} onChange={(e) => setForm({ ...form, minBill: e.target.value })} inputMode="decimal" />
            </Field>
            <Field label="Total usage limit (optional)">
              <input className={inputCls} value={form.usageLimit} onChange={(e) => setForm({ ...form, usageLimit: e.target.value })} inputMode="numeric" />
            </Field>
            <Field label="Per-customer limit (optional)">
              <input className={inputCls} value={form.perCustomerLimit} onChange={(e) => setForm({ ...form, perCustomerLimit: e.target.value })} inputMode="numeric" />
            </Field>
            <div><button className={btnCls} disabled={busy}>Create coupon</button></div>
          </form>
          <p className="mt-2 text-xs text-muted">
            Validity windows and edits: use the API or edit below after creation — the till validates
            every gate (active, window, min bill, usage, per-customer) at ring-up and answers with the exact reason.
          </p>
        </Card>

        <Card title="Coupons">
          {coupons.length === 0 && <EmptyNote>No coupons yet — create one above and customers can use its code at the till for a discount.</EmptyNote>}
          <div className="divide-y divide-line">
            {coupons.map((c) => (
              <div key={c.id} className="-mx-3 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-3 transition-colors duration-150 hover:bg-raised/45">
                <div>
                  <p className="font-mono font-semibold">{c.code}
                    <span className="ml-2"><Pill tone={c.is_active ? "green" : "neutral"}>{c.is_active ? "active" : "inactive"}</Pill></span>
                  </p>
                  <p className="tnum text-sm text-muted">
                    {c.kind === "percent" ? `${Number(c.value_percent)}% off` : `${formatPaisa(c.value_paisa ?? 0)} off`}
                    {c.min_bill_paisa > 0 ? ` · min bill ${formatPaisa(c.min_bill_paisa)}` : ""}
                    {c.usage_limit ? ` · limit ${c.usage_limit}` : ""}
                    {c.per_customer_limit ? ` · ${c.per_customer_limit}/customer` : ""}
                    {c.valid_from ? ` · from ${new Date(c.valid_from).toLocaleDateString()}` : ""}
                    {c.valid_to ? ` · until ${new Date(c.valid_to).toLocaleDateString()}` : ""}
                    {" "}· {c.redemptions} used · {formatPaisa(c.discount_given_paisa)} given
                  </p>
                </div>
                {c.is_active && (
                  <button className={btnDangerCls} disabled={busy} onClick={() => void deactivate(c.id, c.code)}>
                    Deactivate
                  </button>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </main>
  );
}
