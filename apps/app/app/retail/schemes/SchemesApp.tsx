"use client";

// Retail Schemes (061, Wave 2 b4) — /retail/schemes.
// Tenant promotions: buy X get Y free, bundles, percent off and flat
// off, each with an optional active window. The counter applies the
// best single scheme per bill line (schemes never stack on a line),
// and the sale is re-evaluated on the server at completion.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  FilterPicker,
  useRetailProductSearch,
  type PickerOption,
} from "../components/PremiumFilterBar";
import type { RetailScheme, SchemeType } from "@/lib/retail-schemes";
import type { RetailCoupon } from "@/lib/retail-coupons";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";


const TYPE_LABELS: Record<SchemeType, string> = {
  buy_x_get_y: "Buy X, Get Y Free",
  bundle: "Bundle",
  percent_off: "Percent Off",
  flat_off: "Flat Amount Off",
};

function describe(scheme: RetailScheme): string {
  const c = scheme.config;
  switch (scheme.type) {
    case "buy_x_get_y":
      return `Buy ${c.buyQty ?? "?"} get ${c.getQty ?? "?"} free${c.productId ? "" : " (any product)"}`;
    case "percent_off":
      return `${c.percent ?? 0}% off ${c.category ? `category ${c.category}` : c.productId ? "selected product" : "whole bill"}`;
    case "flat_off":
      return `${formatPaisa(c.amountPaisa ?? 0)} off per line ${c.category ? `(category ${c.category})` : c.productId ? "(selected product)" : "(whole bill)"}`;
    case "bundle": {
      const parts = (c.lines ?? []).map((l) => `${l.qty} item(s)`).join(" + ");
      const disc = c.discountPaisa !== undefined ? formatPaisa(c.discountPaisa) : `${c.discountPercent ?? 0}%`;
      return `${parts} together → ${disc} off per set`;
    }
  }
}

export default function SchemesApp() {
  const [schemes, setSchemes] = useState<RetailScheme[]>([]);
  const [schemesTotal, setSchemesTotal] = useState(0);
  const [categories, setCategories] = useState<string[]>([]);
  const productSearch = useRetailProductSearch();
  const [productPick, setProductPick] = useState<PickerOption | null>(null);
  const [bundlePick, setBundlePick] = useState<PickerOption | null>(null);
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [schemesOffDismissed, setSchemesOffDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  // Create form
  const [name, setName] = useState("");
  const [type, setType] = useState<SchemeType>("percent_off");
  const [productId, setProductId] = useState("");
  const [category, setCategory] = useState("");
  const [buyQty, setBuyQty] = useState("2");
  const [getQty, setGetQty] = useState("1");
  const [percent, setPercent] = useState("10");
  const [amountRs, setAmountRs] = useState("");
  const [bundleProductId, setBundleProductId] = useState("");
  const [bundleQty, setBundleQty] = useState("1");
  const [bundleLines, setBundleLines] = useState<{ productId: string; qty: number }[]>([]);
  const [bundleDiscountRs, setBundleDiscountRs] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");

  // (speed round 2, owner Dec 8 "Hr ak ak tab foran khulni chaye")
  // Server-searched first page (100) + total — the screen used to
  // download all ~27k schemes and the whole catalog, then render
  // every row. Categories ride the products totals; product picks
  // search the server (FilterPicker + useRetailProductSearch).
  const [query, setQuery] = useState("");
  const load = useCallback(async (q = "") => {
    try {
      const data = await apiGet<{ schemes: RetailScheme[]; total?: number; settings: { retail_schemes_enabled: boolean } }>(
        `/api/retail/schemes?limit=100&q=${encodeURIComponent(q)}`,
      );
      setSchemes(data.schemes ?? []);
      setSchemesTotal(data.total ?? (data.schemes ?? []).length);
      setEnabled(data.settings?.retail_schemes_enabled !== false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load schemes");
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(query), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, query]);
  useEffect(() => {
    apiGet<{ categories: string[] }>("/api/retail/products?limit=1")
      .then((d) => setCategories(d.categories ?? []))
      .catch(() => setCategories([]));
  }, []);


  // Header refresh button: re-fetch schemes in place.
  useRetailRefresh(() => load(query));

  const productName = (id: string) => pickedNames[id] ?? id;
  const visibleSchemes = schemes;

  function buildConfig(): Record<string, unknown> | { error: string } {
    if (type === "buy_x_get_y") {
      if (!productId) return { error: "Select the product for Buy X Get Y." };
      return { productId, buyQty: Number(buyQty), getQty: Number(getQty) };
    }
    if (type === "percent_off") {
      const cfg: Record<string, unknown> = { percent: Number(percent) };
      if (productId) cfg.productId = productId;
      else if (category) cfg.category = category;
      return cfg;
    }
    if (type === "flat_off") {
      const paisa = rupeesToPaisa(amountRs);
      if (paisa === null || paisa <= 0) return { error: "Enter the flat amount in rupees." };
      const cfg: Record<string, unknown> = { amountPaisa: paisa };
      if (productId) cfg.productId = productId;
      else if (category) cfg.category = category;
      return cfg;
    }
    if (bundleLines.length === 0) return { error: "Add at least one product line to the bundle." };
    const paisa = rupeesToPaisa(bundleDiscountRs);
    if (paisa === null || paisa <= 0) return { error: "Enter the bundle discount in rupees." };
    return { lines: bundleLines, discountPaisa: paisa };
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const config = buildConfig();
    if ("error" in config) {
      setError(config.error as string);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/retail/schemes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          type,
          config,
          startsAt: startsAt ? new Date(startsAt).toISOString() : null,
          endsAt: endsAt ? new Date(endsAt).toISOString() : null,
          isActive: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "The scheme could not be created.");
      setName("");
      setBundleLines([]);
      setNotice("Scheme created. It applies at the counter while it is active and inside its window.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scheme could not be created.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(scheme: RetailScheme) {
    setError(null);
    try {
      const res = await fetch(`/api/retail/schemes/${scheme.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_active: !scheme.is_active }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "The scheme could not be updated.");
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scheme could not be updated.");
    }
  }

  async function remove(scheme: RetailScheme) {
    if (!confirm(`Delete the scheme "${scheme.name}"? Past sales keep their recorded scheme savings.`)) return;
    setError(null);
    try {
      const res = await fetch(`/api/retail/schemes/${scheme.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("The scheme could not be deleted.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The scheme could not be deleted.");
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Promotion"
        subtitle="Promotions applied automatically at the counter. The best single scheme applies per bill line — schemes do not stack on the same line. Buy X Get Y free units are added to the bill at no charge."
        back={{ href: "/retail/prices", label: "Product Price" }}
        tone="light"
      />
      <div className="retail-scroll space-y-4">
      {!enabled && !schemesOffDismissed && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">Schemes are switched off in System Configuration — these schemes will not apply at the counter until schemes are enabled there.</span>
          <button type="button" onClick={() => setSchemesOffDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />

      <Card title="Current schemes">
        {schemesTotal === 0 && !query ? (
          <EmptyNote>No schemes yet. Create the first one below.</EmptyNote>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <label className="text-sm text-muted">
                Search
                <input
                  type="text"
                  className={inputCls}
                  value={query}
                  placeholder="Search by name, type or rule"
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search schemes"
                />
              </label>
              <span className="text-xs text-muted">
                {visibleSchemes.length} of {schemesTotal} schemes shown
              </span>
            </div>
            {visibleSchemes.length === 0 ? (
              <EmptyNote>No schemes match this search.</EmptyNote>
            ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Type</th>
                  <th className={thCls}>Rule</th>
                  <th className={thCls}>Active Window</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleSchemes.map((s) => (
                  <tr key={s.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}><span className="font-medium text-ink">{s.name}</span></td>
                    <td className={tdCls}>{TYPE_LABELS[s.type]}</td>
                    <td className={tdCls}>{describe(s)}</td>
                    <td className={tdCls}>
                      {s.starts_at ? new Date(s.starts_at).toLocaleString("en-PK") : "No start"}
                      {" → "}
                      {s.ends_at ? new Date(s.ends_at).toLocaleString("en-PK") : "No end"}
                    </td>
                    <td className={tdCls}>
                      <Pill tone={s.is_active ? "green" : "amber"}>{s.is_active ? "Active" : "Off"}</Pill>
                    </td>
                    <td className={tdCls}>
                      <span className="flex gap-2">
                        <button type="button" className={btnGhostCls} onClick={() => void toggleActive(s)}>
                          {s.is_active ? "Switch off" : "Switch on"}
                        </button>
                        <button type="button" className={btnGhostCls} onClick={() => void remove(s)}>Delete</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            )}
          </>
        )}
      </Card>

      <Card title="Create a scheme">
        <form onKeyDown={handleEnterToNextField} onSubmit={onCreate} className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Scheme name">
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="e.g. Weekend Grocery Offer" required />
            </Field>
            <Field label="Scheme type">
              <select value={type} onChange={(e) => setType(e.target.value as SchemeType)} className={inputCls}>
                {(Object.keys(TYPE_LABELS) as SchemeType[]).map((t) => (
                  <option key={t} value={t}>{TYPE_LABELS[t]}</option>
                ))}
              </select>
            </Field>
          </div>

          {type !== "bundle" && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Product (optional for percent / flat off)" hint="For Buy X Get Y a product is required. Percent / flat off may target a product, a category, or the whole bill.">
                <FilterPicker
                  label="Product"
                  placeholder="Search product (empty = whole bill / category)"
                  options={null}
                  searchOptions={productSearch}
                  value={productPick}
                  onPick={(o) => {
                    setProductPick(o);
                    setProductId(o.id);
                    setPickedNames((cur) => ({ ...cur, [o.id]: o.label }));
                  }}
                  onClear={() => {
                    setProductPick(null);
                    setProductId("");
                  }}
                />
              </Field>
              {(type === "percent_off" || type === "flat_off") && (
                <Field label="Category (used only when no product is selected)">
                  <select value={category} onChange={(e) => setCategory(e.target.value)} className={inputCls}>
                    <option value="">— Whole bill —</option>
                    {categories.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
          )}

          {type === "buy_x_get_y" && (
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Buy quantity (X)">
                <input inputMode="decimal" value={buyQty} onChange={(e) => setBuyQty(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Free quantity (Y)">
                <input inputMode="decimal" value={getQty} onChange={(e) => setGetQty(e.target.value)} className={inputCls} />
              </Field>
            </div>
          )}
          {type === "percent_off" && (
            <Field label="Percent off (%)">
              <input inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} className={inputCls} />
            </Field>
          )}
          {type === "flat_off" && (
            <Field label="Flat amount off per line (Rs)">
              <input inputMode="decimal" value={amountRs} onChange={(e) => setAmountRs(e.target.value)} className={inputCls} placeholder="e.g. 50" />
            </Field>
          )}
          {type === "bundle" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Bundle product">
                  <FilterPicker
                    label="Bundle product"
                    placeholder="Search product"
                    options={null}
                    searchOptions={productSearch}
                    value={bundlePick}
                    onPick={(o) => {
                      setBundlePick(o);
                      setBundleProductId(o.id);
                      setPickedNames((cur) => ({ ...cur, [o.id]: o.label }));
                    }}
                    onClear={() => {
                      setBundlePick(null);
                      setBundleProductId("");
                    }}
                  />
                </Field>
                <Field label="Quantity in the set">
                  <input inputMode="decimal" value={bundleQty} onChange={(e) => setBundleQty(e.target.value)} className={inputCls} />
                </Field>
                <button
                  type="button"
                  className={btnGhostCls}
                  onClick={() => {
                    if (!bundleProductId || !(Number(bundleQty) > 0)) return;
                    setBundleLines((cur) => [...cur, { productId: bundleProductId, qty: Number(bundleQty) }]);
                  }}
                >
                  Add to bundle
                </button>
              </div>
              {bundleLines.length > 0 && (
                <ul className="text-sm text-ink2">
                  {bundleLines.map((l, i) => (
                    <li key={i} className="flex items-center gap-3 py-1">
                      <span>{productName(l.productId)} × {l.qty}</span>
                      <button type="button" className="text-xs text-red-300" onClick={() => setBundleLines((cur) => cur.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Field label="Bundle discount per set (Rs)">
                <input inputMode="decimal" value={bundleDiscountRs} onChange={(e) => setBundleDiscountRs(e.target.value)} className={inputCls} placeholder="e.g. 150" />
              </Field>
            </div>
          )}

          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Starts at (optional)" hint="Leave empty to start immediately.">
              <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Ends at (optional)" hint="Leave empty for no end date.">
              <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={inputCls} />
            </Field>
          </div>

          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Creating…" : "Create scheme"}
          </button>
        </form>
      </Card>

      <CouponsCard />
      </div>
    </div>
  );
}

/** Gift Coupons (190, Candela completion T7 — Candela J24):
 *  codes the cashier types at the counter for a percent or
 *  flat discount, with an optional minimum bill, active
 *  window and total usage cap. Coupons work whether or not
 *  schemes are switched on. */
function CouponsCard() {
  const [coupons, setCoupons] = useState<RetailCoupon[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [code, setCode] = useState("");
  const [type, setType] = useState<"percent" | "flat">("percent");
  const [percent, setPercent] = useState("10");
  const [amountRs, setAmountRs] = useState("");
  const [minBillRs, setMinBillRs] = useState("");
  const [usageCap, setUsageCap] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ coupons: RetailCoupon[] }>("/api/retail/coupons");
      setCoupons(data.coupons ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load coupons");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch coupons in place.
  useRetailRefresh(() => load());

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        code: code.trim(),
        type,
        min_bill_paisa: minBillRs.trim() === "" ? 0 : (rupeesToPaisa(minBillRs) ?? -1),
        starts_at: startsAt ? new Date(startsAt).toISOString() : null,
        ends_at: endsAt ? new Date(endsAt).toISOString() : null,
        usage_cap: usageCap.trim() === "" ? null : Number(usageCap),
        is_active: true,
      };
      if (type === "percent") body.percent = Number(percent);
      else body.amount_paisa = rupeesToPaisa(amountRs) ?? -1;
      const res = await fetch("/api/retail/coupons", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "The coupon could not be created.");
      setNotice(`Coupon "${code.trim().toUpperCase()}" created.`);
      setCode("");
      setAmountRs("");
      setMinBillRs("");
      setUsageCap("");
      setStartsAt("");
      setEndsAt("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The coupon could not be created.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(coupon: RetailCoupon) {
    setError(null);
    try {
      const res = await fetch(`/api/retail/coupons/${coupon.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_active: !coupon.is_active }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "The coupon could not be updated.");
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The coupon could not be updated.");
    }
  }

  async function remove(coupon: RetailCoupon) {
    if (!confirm(`Delete the coupon "${coupon.code}"? Past sales keep their recorded coupon discount.`)) return;
    setError(null);
    try {
      const res = await fetch(`/api/retail/coupons/${coupon.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("The coupon could not be deleted.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The coupon could not be deleted.");
    }
  }

  const describeCoupon = (c: RetailCoupon) =>
    c.type === "percent"
      ? `${c.percent ?? 0}% off`
      : `${formatPaisa(c.amount_paisa ?? 0)} off`;

  return (
    <Card title="Gift Coupons">
      {notice && (
        <p className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {coupons.length === 0 ? (
        <EmptyNote>No coupons yet. Create the first one below — the cashier types the code at the counter.</EmptyNote>
      ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Code</th>
                <th className={thCls}>Discount</th>
                <th className={thCls}>Minimum Bill</th>
                <th className={thCls}>Active Window</th>
                <th className={thCls}>Used</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {coupons.map((c) => (
                <tr key={c.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}><span className="font-mono font-medium text-ink">{c.code}</span></td>
                  <td className={tdCls}>{describeCoupon(c)}</td>
                  <td className={tdCls}>{c.min_bill_paisa > 0 ? formatPaisa(c.min_bill_paisa) : "—"}</td>
                  <td className={tdCls}>
                    {c.starts_at ? new Date(c.starts_at).toLocaleString("en-PK") : "No start"}
                    {" → "}
                    {c.ends_at ? new Date(c.ends_at).toLocaleString("en-PK") : "No end"}
                  </td>
                  <td className={tdCls}>
                    {c.used_count}
                    {c.usage_cap !== null ? ` of ${c.usage_cap}` : ""}
                  </td>
                  <td className={tdCls}>
                    <Pill tone={c.is_active ? "green" : "amber"}>{c.is_active ? "Active" : "Off"}</Pill>
                  </td>
                  <td className={tdCls}>
                    <span className="flex gap-2">
                      <button type="button" className={btnGhostCls} onClick={() => void toggleActive(c)}>
                        {c.is_active ? "Switch off" : "Switch on"}
                      </button>
                      <button type="button" className={btnGhostCls} onClick={() => void remove(c)}>Delete</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form onKeyDown={handleEnterToNextField} onSubmit={onCreate} className="mt-6 space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Coupon code" hint="What the customer gives the cashier, e.g. WELCOME10.">
            <input value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} placeholder="e.g. WELCOME10" required />
          </Field>
          <Field label="Discount type">
            <select value={type} onChange={(e) => setType(e.target.value as "percent" | "flat")} className={inputCls} aria-label="Coupon discount type">
              <option value="percent">Percent off</option>
              <option value="flat">Flat amount off</option>
            </select>
          </Field>
          {type === "percent" ? (
            <Field label="Percent off">
              <input inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} className={inputCls} placeholder="e.g. 10" required />
            </Field>
          ) : (
            <Field label="Amount off (Rs)">
              <input inputMode="decimal" value={amountRs} onChange={(e) => setAmountRs(e.target.value)} className={inputCls} placeholder="e.g. 500" required />
            </Field>
          )}
          <Field label="Minimum bill (Rs, optional)" hint="The bill (after other discounts) must reach this amount for the coupon to apply.">
            <input inputMode="decimal" value={minBillRs} onChange={(e) => setMinBillRs(e.target.value)} className={inputCls} placeholder="e.g. 5000" />
          </Field>
          <Field label="Total uses allowed (optional)" hint="Leave empty for unlimited uses.">
            <input inputMode="numeric" value={usageCap} onChange={(e) => setUsageCap(e.target.value)} className={inputCls} placeholder="e.g. 100" />
          </Field>
          <Field label="Starts at (optional)" hint="Leave empty to start immediately.">
            <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Ends at (optional)" hint="Leave empty for no end date.">
            <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={inputCls} />
          </Field>
        </div>
        <button type="submit" className={btnCls} disabled={busy}>
          {busy ? "Creating…" : "Create coupon"}
        </button>
      </form>
    </Card>
  );
}
