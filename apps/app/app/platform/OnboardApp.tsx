"use client";

// Platform Onboard page — one form provisions a restaurant end to
// end: the tenant, its Main Branch, the owner login, and the default
// settings in a single transaction. The form, fields and behaviour
// are the ones the single long /platform page carried, moved into
// the sidebar dashboard unchanged (AdminShell provides the chrome).

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { rupeesToPaisa } from "@/lib/money";
import {
  Card, ErrorBox, Field, PageHeader, btnCls, inputCls, selectCls,
} from "../components/ui";
import { pfetch, type PlatformTenant } from "./platform-shared";

const emptyForm = {
  name: "", slug: "", planName: "", monthlyFee: "", businessType: "restaurant",
  ownerName: "", ownerEmail: "", ownerPassword: "", ownerPin: "",
  // (154) Bakery-only: karkhana on/off (default ON) + default
  // shelf-life days for fresh items (default 7). Stored in
  // tenant_settings at provisioning; used by the karkhana module
  // (D4). Hidden for every other business type.
  bakeryKarkhanaEnabled: true,
  bakeryShelfLifeDefaultDays: "7",
};

export default function OnboardApp() {
  // /platform/onboard?type=retail (the "Onboard retail" nav entry)
  // preselects the Retail business type,
  // /platform/onboard?type=desi_restaurant preselects Desi
  // Restaurant, and ?type=bakery / ?type=department_store preselect
  // the new families (154); anything else starts on Restaurant.
  // The admin can still change the select afterwards.
  const searchParams = useSearchParams();
  const typeParam = searchParams?.get("type");
  const initialType =
    typeParam === "retail"
      ? "retail"
      : typeParam === "desi_restaurant"
        ? "desi_restaurant"
        : typeParam === "bakery"
          ? "bakery"
          : typeParam === "department_store"
            ? "department_store"
            : "restaurant";
  const blankForm = () => ({ ...emptyForm, businessType: initialType });
  const [form, setForm] = useState(blankForm);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setError(null); setNotice(null); setCreatedId(null);
    try {
      const fee = form.monthlyFee ? rupeesToPaisa(form.monthlyFee) : 0;
      if (fee === null || fee < 0) { setError("Monthly fee must be a valid amount"); return; }
      const d = await pfetch<{ tenant: PlatformTenant | null }>("/api/platform/tenants", {
        method: "POST",
        body: JSON.stringify({
          name: form.name,
          slug: form.slug,
          planName: form.planName || null,
          monthlyFeePaisa: fee,
          businessType: form.businessType,
          ownerName: form.ownerName,
          ownerEmail: form.ownerEmail,
          ownerPassword: form.ownerPassword,
          ...(form.ownerPin ? { ownerPin: form.ownerPin } : {}),
          // (154) Bakery-only fields; the API ignores them for
          // every other business type.
          ...(form.businessType === "bakery"
            ? {
                bakeryKarkhanaEnabled: form.bakeryKarkhanaEnabled,
                bakeryShelfLifeDefaultDays: Number(form.bakeryShelfLifeDefaultDays) || 7,
              }
            : {}),
        }),
      });
      setNotice(
        `Tenant "${d.tenant?.name ?? form.name}" created — the owner can sign in at the normal login with ${form.ownerEmail}. Storefront: /store/${form.slug.toLowerCase()}`,
      );
      setCreatedId(d.tenant?.tenant_id ?? null);
      setForm(blankForm());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Create failed");
    } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader
        title={
          initialType === "retail"
            ? "Onboard retail"
            : initialType === "desi_restaurant"
              ? "Onboard Desi Restaurant"
              : initialType === "bakery"
                ? "Onboard bakery"
                : initialType === "department_store"
                  ? "Onboard department store"
                  : "Onboard restaurant"
        }
        subtitle="Creates the tenant, its Main Branch, the owner login, default settings and a (disabled) storefront — in one transaction."
      />
      <div className="max-w-3xl space-y-6">
        <ErrorBox error={error} />
        {notice && (
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm">
            <p>{notice}</p>
            <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
              {createdId && (
                <Link href={`/platform/tenants/${createdId}`} className="font-medium underline decoration-emerald-400/50 underline-offset-4 hover:text-emerald-200">
                  Open the new tenant →
                </Link>
              )}
              <Link href="/platform/tenants" className="font-medium underline decoration-emerald-400/50 underline-offset-4 hover:text-emerald-200">
                View all tenants →
              </Link>
            </p>
          </div>
        )}

        <Card title="New business">
          <form onSubmit={create} className="grid gap-3 sm:grid-cols-2">
            <Field label="Business name">
              <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </Field>
            <Field label="Business Type" hint="Decides which suite the tenant gets: a retail tenant never sees the restaurant modules, a Desi Restaurant gets the restaurant core plus the desi pack, a bakery gets the retail suite plus karkhana, and a department store gets the retail suite plus departments and branches — and the other families' features start switched off.">
              <select className={selectCls} value={form.businessType} onChange={(e) => setForm({ ...form, businessType: e.target.value })}>
                <option value="restaurant">Restaurant</option>
                <option value="retail">Retail</option>
                <option value="desi_restaurant">Desi Restaurant</option>
                <option value="bakery">Bakery</option>
                <option value="department_store">Department Store</option>
              </select>
            </Field>
            {form.businessType === "bakery" && (
              <>
                <Field label="Karkhana (production)" hint="On: the bakery makes its own items in its karkhana (recipes, production, wastage). Off: it only buys and sells finished goods.">
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={form.bakeryKarkhanaEnabled}
                      onChange={(e) => setForm({ ...form, bakeryKarkhanaEnabled: e.target.checked })}
                    />
                    This bakery has a karkhana
                  </label>
                </Field>
                <Field label="Default shelf life (days)" hint="Fresh items expire this many days after they are made, unless a product sets its own shelf life. 1–365 days.">
                  <input
                    className={inputCls}
                    inputMode="numeric"
                    value={form.bakeryShelfLifeDefaultDays}
                    onChange={(e) => setForm({ ...form, bakeryShelfLifeDefaultDays: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                    placeholder="7"
                  />
                </Field>
              </>
            )}
            <Field label="Slug" hint="The storefront URL: /store/<slug>. Lowercase, hyphens ok. Cannot be changed later.">
              <input className={inputCls} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase() })} placeholder="e.g. karachi-darbar" required />
            </Field>
            <Field label="Plan name">
              <input className={inputCls} value={form.planName} onChange={(e) => setForm({ ...form, planName: e.target.value })} placeholder="e.g. Standard" />
            </Field>
            <Field label="Monthly fee (Rs)">
              <input className={inputCls} value={form.monthlyFee} onChange={(e) => setForm({ ...form, monthlyFee: e.target.value })} inputMode="decimal" placeholder="0" />
            </Field>
            <Field label="Owner name">
              <input className={inputCls} value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} required />
            </Field>
            <Field label="Owner email (their login)">
              <input type="email" className={inputCls} value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} required />
            </Field>
            <Field label="Owner password" hint="At least 4 characters. Hand it to the owner securely — it is never shown again.">
              <input type="text" className={inputCls} value={form.ownerPassword} onChange={(e) => setForm({ ...form, ownerPassword: e.target.value })} required minLength={4} />
            </Field>
            <Field label="Owner PIN (optional)" hint="4–6 digits. With a PIN the owner can unlock Reports / Accounting / Payroll from day one; without one they set it themselves at first sign-in.">
              <input type="text" inputMode="numeric" className={inputCls} value={form.ownerPin} onChange={(e) => setForm({ ...form, ownerPin: e.target.value.replace(/\D/g, "").slice(0, 6) })} placeholder="e.g. 1234" minLength={4} maxLength={6} />
            </Field>
            <div className="flex items-end">
              <button className={btnCls} disabled={busy}>Create tenant</button>
            </div>
          </form>
          <p className="mt-2 text-xs text-muted">
            The owner enables the storefront from their own Settings when ready.
          </p>
        </Card>
      </div>
    </>
  );
}
