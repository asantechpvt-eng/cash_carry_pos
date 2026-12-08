"use client";

// Central Price Control screen (Retail POS C3) — /retail/prices.
// Select products, set a new retail and/or wholesale price, review
// the old → new preview table, then Confirm applies the update via
// POST /api/retail/prices/bulk. Nothing is written before Confirm.
//
// The catalog is one per tenant, shared by every branch: the copy on
// this screen states plainly that prices apply to all branches
// immediately — there is no per-branch price to promise instead.

import { useMemo, useState } from "react";
import Link from "next/link";
import { apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  ProductPager,
  fetchAllMatchingProducts,
  usePagedProducts,
} from "../components/usePagedProducts";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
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
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  cost_paisa: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  is_active: boolean;
  not_for_discount?: boolean;
  /** (owner Dec 6) The standing Default Discount — shown as a
   *  note under the retail price (this screen edits the BASE
   *  price, so the figure itself stays the base; the note makes
   *  the customer-paid net unambiguous). */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
}

/** (owner Dec 6) The Default-Discount saving on one unit at the
 *  given price (0 when none / Not For Discount). */
function defaultDiscountSaving(p: ProductRow, pricePaisa: number): number {
  return p.not_for_discount === true
    ? 0
    : defaultDiscountUnitSavingPaisa(
        pricePaisa,
        defaultDiscountValueFromPayload(p.default_discount),
      );
}
interface BulkResult {
  productId: string | null;
  success: boolean;
  error?: string;
  product?: { id: string; name: string; sku: string };
}
interface BulkResponse {
  results: BulkResult[];
  succeeded: number;
  failed: number;
  note: string;
}

export default function PricesApp() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // (speed round 3) Server page (100 rows) + server search — the
  // whole 46,817-row catalog no longer downloads to open this
  // screen. The selection keeps the full row per product id, so
  // paging/searching never loses a ticked product and the preview
  // still shows every chosen product.
  const paged = usePagedProducts<ProductRow>(undefined, setError);
  const products = paged.rows;
  const loaded = paged.loaded;
  const search = paged.search;
  const setSearch = paged.setSearch;
  const [selected, setSelected] = useState<ReadonlyMap<string, ProductRow>>(new Map());
  const [selectingAll, setSelectingAll] = useState(false);
  const [retailPrice, setRetailPrice] = useState("");
  const [wholesalePrice, setWholesalePrice] = useState("");
  const [step, setStep] = useState<"select" | "preview">("select");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<BulkResult[] | null>(null);

  // Header refresh button: re-fetch the current page in place.
  useRetailRefresh(() => paged.reload());

  const visible = products;
  const shownVisible = visible;

  const retailPaisa = retailPrice.trim() === "" ? null : rupeesToPaisa(retailPrice.trim());
  const wholesalePaisa =
    wholesalePrice.trim() === "" ? null : rupeesToPaisa(wholesalePrice.trim());
  const priceError =
    (retailPrice.trim() !== "" && retailPaisa === null) ||
    (wholesalePrice.trim() !== "" && wholesalePaisa === null)
      ? "Prices must be valid amounts with at most 2 decimal places."
      : retailPaisa === null && wholesalePaisa === null
        ? "Enter a new retail price, a new wholesale price, or both."
        : null;

  const chosen = useMemo(() => [...selected.values()], [selected]);

  function toggle(p: ProductRow, on: boolean) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (on) next.set(p.id, p);
      else next.delete(p.id);
      return next;
    });
    setResults(null);
  }

  // "Select all shown" still covers every product matching the
  // search (not just this page) — the matching rows are fetched
  // in 500-row pages on this explicit click only.
  async function toggleAllVisible(on: boolean) {
    setResults(null);
    if (!on) {
      const ids = new Set(
        paged.total <= visible.length
          ? visible.map((p) => p.id)
          : (await fetchAllMatchingProducts<ProductRow>(search)).map((p) => p.id),
      );
      setSelected((prev) => {
        const next = new Map(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      return;
    }
    setSelectingAll(true);
    try {
      const all =
        paged.total <= visible.length
          ? visible
          : await fetchAllMatchingProducts<ProductRow>(search);
      setSelected((prev) => {
        const next = new Map(prev);
        for (const p of all) next.set(p.id, p);
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to select products");
    } finally {
      setSelectingAll(false);
    }
  }

  async function onConfirm() {
    setBusy(true);
    setError(null);
    try {
      const updates = chosen.map((p) => {
        const u: Record<string, unknown> = { productId: p.id };
        if (retailPaisa !== null) u.retailPricePaisa = retailPaisa;
        if (wholesalePaisa !== null) u.wholesalePricePaisa = wholesalePaisa;
        return u;
      });
      const res = await apiPost<BulkResponse>("/api/retail/prices/bulk", { updates });
      setResults(res.results);
      setNotice(
        `${res.succeeded} price update${res.succeeded === 1 ? "" : "s"} applied. ${res.note}.` +
          (res.failed > 0 ? ` ${res.failed} update${res.failed === 1 ? "" : "s"} failed — see below.` : ""),
      );
      setStep("select");
      setSelected(new Map());
      setRetailPrice("");
      setWholesalePrice("");
      paged.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk price update failed");
    } finally {
      setBusy(false);
    }
  }

  const priceCell = (oldPaisa: number, newPaisa: number | null) =>
    newPaisa === null ? (
      <span className="text-faint">{formatPaisa(oldPaisa)} (unchanged)</span>
    ) : newPaisa === oldPaisa ? (
      formatPaisa(oldPaisa)
    ) : (
      <>
        <span className="text-faint line-through">{formatPaisa(oldPaisa)}</span>{" "}
        <span className="font-semibold text-ink">{formatPaisa(newPaisa)}</span>
      </>
    );

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Product Price"
        subtitle="Central price control for the whole catalog. Prices apply to all branches immediately — every branch sells from this one catalog."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
        actions={
          <Link href="/retail/schemes" className={btnGhostCls}>
            Schemes &amp; Promotions
          </Link>
        }
      />

      <div className="retail-scroll space-y-4">
      {notice && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 shadow-sm flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {results && results.some((r) => !r.success) && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/[0.07] px-3.5 py-2.5 text-sm text-red-200 flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {results
              .filter((r) => !r.success)
              .map((r, i) => (
                <p key={i}>{r.error ?? "An update failed"}</p>
              ))}
          </div>
          <button type="button" onClick={() => setResults(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </div>
      )}

      {step === "preview" ? (
        <Card title="Preview — Bulk Price Update">
          <div className="space-y-5">
            <p className="text-sm text-muted">
              Check the new prices before they go live.{" "}
              <span className="text-ink2">Nothing is saved yet.</span> On confirm, the
              new prices apply to all branches immediately.
            </p>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Product</th>
                    <th className={thCls}>SKU</th>
                    <th className={thNumCls}>Retail price</th>
                    <th className={thNumCls}>Wholesale price</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {chosen.slice(0, 300).map((p) => (
                    <tr key={p.id} className={trCls}>
                      <td className={`${tdCls} font-medium`}>{p.name}</td>
                      <td className={tdCls}>{p.sku}</td>
                      <td className={tdNumCls}>
                        {priceCell(p.retail_price_paisa, retailPaisa)}
                        {(() => {
                          // (owner Dec 6) The standing Default
                          // Discount still applies on top of the
                          // (new) base price — say so, with the
                          // customer-paid figure.
                          const effective = retailPaisa ?? p.retail_price_paisa;
                          const saving = defaultDiscountSaving(p, effective);
                          return saving > 0 ? (
                            <span className="block text-[11px] font-semibold text-emerald-400">
                              −{formatPaisa(saving)} default discount →{" "}
                              {formatPaisa(effective - saving)}
                            </span>
                          ) : null;
                        })()}
                      </td>
                      <td className={tdNumCls}>{priceCell(p.wholesale_price_paisa, wholesalePaisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {chosen.length > 300 && (
              <p className="text-center text-xs text-muted">
                Showing first 300 of {chosen.length} selected — Confirm applies to all {chosen.length}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnGhostCls} disabled={busy} onClick={() => setStep("select")}>
                ← Back to edit
              </button>
              <button type="button" className={btnCls} disabled={busy} onClick={() => void onConfirm()}>
                {busy ? "Applying…" : `Confirm — apply to ${chosen.length} product${chosen.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </Card>
      ) : (
        <>
          <Card title="New Prices">
            <div
              className="grid gap-5 sm:grid-cols-2"
              onKeyDown={(e) =>
                handleEnterToNextField(e, () => {
                  if (selected.size > 0 && priceError === null) setStep("preview");
                })
              }
            >
              <Field label="New retail price (Rs)" hint="Applied to every selected product. Leave blank to keep the current retail price.">
                <input
                  inputMode="decimal"
                  value={retailPrice}
                  onChange={(e) => setRetailPrice(e.target.value)}
                  className={inputCls}
                  placeholder="80.00"
                />
              </Field>
              <Field label="New wholesale price (Rs)" hint="Applied to every selected product. Leave blank to keep the current wholesale price.">
                <input
                  inputMode="decimal"
                  value={wholesalePrice}
                  onChange={(e) => setWholesalePrice(e.target.value)}
                  className={inputCls}
                  placeholder="72.00"
                />
              </Field>
            </div>
            {priceError && selected.size > 0 && (
              <p className="mt-3 text-sm text-amber-300">{priceError}</p>
            )}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={btnCls}
                disabled={selected.size === 0 || priceError !== null}
                onClick={() => setStep("preview")}
              >
                Preview updates →
              </button>
              <span className="text-sm text-muted">
                {selected.size} product{selected.size === 1 ? "" : "s"} selected
              </span>
            </div>
          </Card>

          <Card
            title="Select Products"
            action={
              <label className="flex items-center gap-2 text-sm text-muted">
                <input
                  type="checkbox"
                  checked={visible.length > 0 && visible.every((p) => selected.has(p.id))}
                  onChange={(e) => void toggleAllVisible(e.target.checked)}
                />
                Select all shown
              </label>
            }
          >
            <div className="mb-4">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={inputCls}
                placeholder="Search by name, SKU or category"
                aria-label="Search products"
              />
            </div>
            {!loaded ? (
              <p className="text-sm text-muted">Loading products…</p>
            ) : paged.total === 0 && !search.trim() ? (
              <EmptyNote>
                No products yet. Add products in the{" "}
                <Link href="/retail/products" className="underline underline-offset-2">
                  catalog
                </Link>{" "}
                first.
              </EmptyNote>
            ) : visible.length === 0 ? (
              <EmptyNote>No products match &ldquo;{search}&rdquo;.</EmptyNote>
            ) : (
              <div className={tableWrapCls}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Select</th>
                      <th className={thCls}>Product</th>
                      <th className={thCls}>SKU</th>
                      <th className={thCls}>Category</th>
                      <th className={thNumCls}>Cost</th>
                      <th className={thNumCls}>Retail</th>
                      <th className={thNumCls}>Wholesale</th>
                      <th className={thCls}>Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {shownVisible.map((p) => (
                      <tr key={p.id} className={trCls}>
                        <td className={tdCls}>
                          <input
                            type="checkbox"
                            checked={selected.has(p.id)}
                            onChange={(e) => toggle(p, e.target.checked)}
                            aria-label={`Select ${p.name}`}
                          />
                        </td>
                        <td className={`${tdCls} font-medium`}>{p.name}</td>
                        <td className={tdCls}>{p.sku}</td>
                        <td className={tdCls}>{p.category ?? "—"}</td>
                        <td className={tdNumCls}>{formatPaisa(p.cost_paisa)}</td>
                        <td className={tdNumCls}>
                          {formatPaisa(p.retail_price_paisa)}
                          {(() => {
                            const saving = defaultDiscountSaving(
                              p,
                              p.retail_price_paisa,
                            );
                            return saving > 0 ? (
                              <span className="block text-[11px] font-semibold text-emerald-400">
                                −{formatPaisa(saving)} default discount →{" "}
                                {formatPaisa(p.retail_price_paisa - saving)}
                              </span>
                            ) : null;
                          })()}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(p.wholesale_price_paisa)}</td>
                        <td className={tdCls}>
                          {p.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="red">Inactive</Pill>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ProductPager page={paged.page} total={paged.total} onPage={paged.setPage} />
            {selectingAll && (
              <p className="mt-3 text-center text-xs text-muted">Selecting matching products…</p>
            )}
          </Card>
        </>
      )}
      </div>
    </div>
  );
}
