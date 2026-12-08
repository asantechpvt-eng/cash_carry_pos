"use client";

// Branch Prices screen (Phase 4, migration 168) — /retail/branch-prices.
// One branch's price overrides, on top of the central catalog: the
// central price is the fallback and is never touched here; an empty
// override box means "use the central price", and clearing an
// override restores it. Each row has a retail and a wholesale
// override — a branch may set one side only. Nothing is written
// before Save. The page is owner-only (page.tsx + API); the
// overrides only take effect while Branch Pricing is switched on in
// System Configuration — the banner says so plainly when it is off.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { api, apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
} from "@/lib/retail-schemes";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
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
import { useBranchLock } from "../components/useBranchLock";
import {
  ProductPager,
  usePagedProducts,
} from "../components/usePagedProducts";

interface BranchRow {
  id: string;
  name: string;
}

interface UnitRow {
  id: string;
  unit_name: string;
  factor_to_base: number;
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
}

interface ProductRow {
  id: string;
  name: string;
  category: string | null;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  not_for_discount?: boolean;
  /** (owner Dec 6) The standing Default Discount — noted under
   *  the central retail price (this screen edits BASE prices and
   *  overrides; the discount applies on top at sale time). */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  units: UnitRow[];
}

interface OverrideRow {
  productId: string;
  unitId: string | null;
  retailPricePaisa: number | null;
  wholesalePricePaisa: number | null;
}

interface PriceRow {
  key: string;
  productId: string;
  productName: string;
  unitId: string | null;
  unitName: string;
  centralRetail: number;
  centralWholesale: number;
  /** (owner Dec 6) The Default-Discount saving on the central
   *  retail price (0 = none) — shown as a note, never folded
   *  into the editable base figures. */
  defaultDiscountSaving: number;
}

function paisaToRupees(value: number | null): string {
  if (value === null) return "";
  return paisaToRupeesInput(value);
}

export default function BranchPricesApp() {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchId(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [loaded, setLoaded] = useState(false);
  const [pricingEnabled, setPricingEnabled] = useState<boolean | null>(null);
  // Override inputs, keyed "productId:unitId-or-base", in rupees.
  const [retailInputs, setRetailInputs] = useState<Record<string, string>>({});
  const [wholesaleInputs, setWholesaleInputs] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pricingOffDismissed, setPricingOffDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  // (speed round 3) Server page (100 products) + server search —
  // the whole catalog no longer downloads to open this screen.
  // Typed overrides live in the input maps below, keyed by
  // product:unit, so paging/searching never loses an edit.
  const paged = usePagedProducts<ProductRow>(undefined, setError);
  const products = paged.rows;
  const search = paged.search;
  const setSearch = paged.setSearch;

  const loadAll = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([
        apiGet<{ branches: BranchRow[] }>("/api/branches"),
        apiGet<{ settings: { retail_branch_pricing_enabled: boolean } }>(
          "/api/retail/settings/phase4",
        ),
      ]);
      setBranches(b.branches ?? []);
      setPricingEnabled(s.settings?.retail_branch_pricing_enabled === true);
      if (!branchId && (b.branches ?? []).length > 0) {
        setBranchId(b.branches[0].id);
      }
      setLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
      setLoaded(true);
    }
  }, [branchId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Header refresh button: re-fetch branch prices in place.
  useRetailRefresh(() => loadAll());

  const loadOverrides = useCallback(async (id: string) => {
    setError(null);
    setNotice(null);
    setDirty(false);
    try {
      const d = await apiGet<{ overrides: OverrideRow[] }>(
        `/api/retail/branch-prices?branchId=${id}`,
      );
      const retail: Record<string, string> = {};
      const wholesale: Record<string, string> = {};
      for (const o of d.overrides ?? []) {
        const key = `${o.productId}:${o.unitId ?? "base"}`;
        retail[key] = paisaToRupees(o.retailPricePaisa);
        wholesale[key] = paisaToRupees(o.wholesalePricePaisa);
      }
      setRetailInputs(retail);
      setWholesaleInputs(wholesale);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
    }
  }, []);

  useEffect(() => {
    if (branchId) void loadOverrides(branchId);
  }, [branchId, loadOverrides]);

  const rows = useMemo<PriceRow[]>(() => {
    const out: PriceRow[] = [];
    for (const p of products) {
      const dd =
        p.not_for_discount === true
          ? null
          : defaultDiscountValueFromPayload(p.default_discount);
      out.push({
        key: `${p.id}:base`,
        productId: p.id,
        productName: p.name,
        unitId: null,
        unitName: "Base unit",
        centralRetail: p.retail_price_paisa,
        centralWholesale: p.wholesale_price_paisa,
        defaultDiscountSaving: defaultDiscountUnitSavingPaisa(
          p.retail_price_paisa,
          dd,
        ),
      });
      for (const u of p.units ?? []) {
        const centralRetail = u.retail_price_paisa ?? p.retail_price_paisa;
        out.push({
          key: `${p.id}:${u.id}`,
          productId: p.id,
          productName: p.name,
          unitId: u.id,
          unitName: u.unit_name,
          centralRetail,
          centralWholesale: u.wholesale_price_paisa ?? p.wholesale_price_paisa,
          defaultDiscountSaving: defaultDiscountUnitSavingPaisa(
            centralRetail,
            dd,
          ),
        });
      }
    }
    return out;
  }, [products]);
  const shownRows = rows;

  function setInput(
    key: string,
    value: string,
    side: "retail" | "wholesale",
  ) {
    if (side === "retail") setRetailInputs((prev) => ({ ...prev, [key]: value }));
    else setWholesaleInputs((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    setNotice(null);
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!branchId) return;
    setError(null);
    setNotice(null);
    const overrides: { productId: string; unitId: string | null; retailPricePaisa: number | null; wholesalePricePaisa: number | null }[] = [];
    const nameOf = (key: string) => {
      const row = rows.find((r) => r.key === key);
      return row ? `"${row.productName}" (${row.unitName})` : "A branch price";
    };
    const keys = new Set([...Object.keys(retailInputs), ...Object.keys(wholesaleInputs)]);
    for (const key of keys) {
      const retailRaw = (retailInputs[key] ?? "").trim();
      const wholesaleRaw = (wholesaleInputs[key] ?? "").trim();
      if (retailRaw === "" && wholesaleRaw === "") continue;
      const retailPricePaisa = retailRaw === "" ? null : rupeesToPaisa(retailRaw);
      const wholesalePricePaisa = wholesaleRaw === "" ? null : rupeesToPaisa(wholesaleRaw);
      if ((retailRaw !== "" && retailPricePaisa === null) || (wholesaleRaw !== "" && wholesalePricePaisa === null)) {
        setError(`${nameOf(key)}: enter a valid price in rupees (up to 2 decimals), or leave it empty to use the central price`);
        return;
      }
      if (retailPricePaisa !== null && retailPricePaisa < 0) {
        setError(`${nameOf(key)}: the retail price cannot be negative`);
        return;
      }
      if (wholesalePricePaisa !== null && wholesalePricePaisa < 0) {
        setError(`${nameOf(key)}: the wholesale price cannot be negative`);
        return;
      }
      const sep = key.lastIndexOf(":");
      overrides.push({
        productId: key.slice(0, sep),
        unitId: key.slice(sep + 1) === "base" ? null : key.slice(sep + 1),
        retailPricePaisa,
        wholesalePricePaisa,
      });
    }
    setBusy(true);
    try {
      await api("/api/retail/branch-prices", {
        method: "PUT",
        body: JSON.stringify({ branchId, overrides }),
      });
      setDirty(false);
      setNotice(
        overrides.length === 0
          ? "All overrides cleared — this branch now uses the central price for everything."
          : `${overrides.length} price override${overrides.length === 1 ? "" : "s"} saved for this branch.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  const branchName = branches.find((b) => b.id === branchId)?.name ?? "";

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Branch Prices"
        subtitle="A branch's own prices, on top of the central catalog. Empty means 'use the central price' — the central price is never changed here. Overrides only take effect while Branch Pricing is switched on in System Configuration."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {pricingEnabled === false && !pricingOffDismissed && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">
            Branch Pricing is switched off — prices saved here are stored but not used. Switch it on in{" "}
            <Link href="/retail/settings" className="font-semibold underline">
              System Configuration
            </Link>{" "}
            to make this branch sell at its own prices.
          </span>
          <button type="button" onClick={() => setPricingOffDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      <Card title={branchLock.canSwitch ? "Choose a branch" : "Your branch"}>
        <div className="grid gap-3 sm:grid-cols-2">
          {branchLock.canSwitch ? (
          <Field label="Branch">
            <select
              className={selectCls}
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
          ) : (
          <Field label="Branch">
            <p className="flex h-10 items-center text-sm font-semibold text-ink">
              {branchName || branchLock.boundBranchName || "Your branch"}
            </p>
          </Field>
          )}
          <Field label="Find a product">
            <input
              className={inputCls}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by product name…"
            />
          </Field>
        </div>
      </Card>

      <Card title={branchId ? `Prices at ${branchName}` : "Prices"}>
        {!loaded || !paged.loaded ? (
          <p className="text-sm text-muted">Loading products…</p>
        ) : rows.length === 0 ? (
          <EmptyNote>No products found. Add products first, then set branch prices here.</EmptyNote>
        ) : (
          <form onKeyDown={handleEnterToNextField} onSubmit={onSave}>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Product</th>
                    <th className={thCls}>Unit</th>
                    <th className={thNumCls}>Central retail</th>
                    <th className={thNumCls}>Branch retail (Rs)</th>
                    <th className={thNumCls}>Central wholesale</th>
                    <th className={thNumCls}>Branch wholesale (Rs)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shownRows.map((row) => (
                    <tr key={row.key} className={trCls}>
                      <td className={`${tdCls} font-medium`}>{row.productName}</td>
                      <td className={tdCls}>{row.unitName}</td>
                      <td className={tdNumCls}>
                        {formatPaisa(row.centralRetail)}
                        {row.defaultDiscountSaving > 0 && (
                          <span className="block text-[11px] font-semibold text-emerald-400">
                            −{formatPaisa(row.defaultDiscountSaving)} default
                            discount →{" "}
                            {formatPaisa(
                              row.centralRetail - row.defaultDiscountSaving,
                            )}
                          </span>
                        )}
                      </td>
                      <td className={tdNumCls}>
                        <input
                          className={inputCls}
                          style={{ marginTop: 0, width: 120, textAlign: "right" }}
                          inputMode="decimal"
                          value={retailInputs[row.key] ?? ""}
                          onChange={(e) => setInput(row.key, e.target.value, "retail")}
                          placeholder={formatPaisa(row.centralRetail)}
                          aria-label={`Branch retail price for ${row.productName} (${row.unitName})`}
                        />
                      </td>
                      <td className={tdNumCls}>{formatPaisa(row.centralWholesale)}</td>
                      <td className={tdNumCls}>
                        <input
                          className={inputCls}
                          style={{ marginTop: 0, width: 120, textAlign: "right" }}
                          inputMode="decimal"
                          value={wholesaleInputs[row.key] ?? ""}
                          onChange={(e) => setInput(row.key, e.target.value, "wholesale")}
                          placeholder={formatPaisa(row.centralWholesale)}
                          aria-label={`Branch wholesale price for ${row.productName} (${row.unitName})`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className={btnCls} disabled={busy || !dirty}>
                Save branch prices
              </button>
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={async () => {
                  if (!branchId) return;
                  if (!confirm(`Clear every price override at ${branchName}? The branch will use the central price for everything.`)) return;
                  setBusy(true);
                  try {
                    await api("/api/retail/branch-prices", {
                      method: "PUT",
                      body: JSON.stringify({ branchId, overrides: [] }),
                    });
                    setRetailInputs({});
                    setWholesaleInputs({});
                    setDirty(false);
                    setNotice("All overrides cleared — this branch now uses the central price for everything.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Clear failed");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Clear all overrides
              </button>
              {dirty && <span className="text-sm text-muted">Unsaved changes.</span>}
            </div>
          </form>
        )}
      </Card>
      </div>
    </div>
  );
}
