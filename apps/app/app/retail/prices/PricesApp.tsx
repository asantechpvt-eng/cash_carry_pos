"use client";

// Central Price Control screen (Retail POS C3) — /retail/prices.
// (owner Jan 2, 2027, page made easy + fast) One click does the
// work: the top form's Update button applies the chosen prices to
// every selected product at once, and each product row also edits
// its own retail / wholesale / Default Discount inline — Enter
// walks the row's fields (Retail → Wholesale → Default Discount)
// and Enter on the last field, or the row's Save button, writes
// that product straight away. There is no review step: the rows
// themselves show the new values.
//
// Three ways to work out the prices, chosen in the form:
//   Set price      — type the new retail and/or wholesale price.
//   Cost + margin % — price = each product's own cost + margin.
//   Raise / lower % — move the current prices by a signed percent.
// Calculated prices can be rounded to the nearest Rs 5 or Rs 10.
// A row priced under its cost is marked in red — a warning only,
// never a block.
//
// The catalog is one per tenant, shared by every branch: the copy
// on this screen states plainly that prices apply to all branches
// immediately — there is no per-branch price to promise instead.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  ProductPager,
  fetchAllMatchingProducts,
  usePagedProducts,
} from "../components/usePagedProducts";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa, paisaToRupeesInput, rupeesToPaisa } from "@/lib/money";
import {
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
} from "@/lib/retail-schemes";
import {
  buildBulkUpdates,
  buildRowUpdate,
  chunkUpdates,
  discountFieldState,
  formatDefaultDiscount,
  isBelowCost,
  parseChangeField,
  parseDiscountField,
  parseMarginField,
  plannedRetailPaisa,
  type BulkPlan,
  type PriceMethod,
  type RoundingStep,
} from "@/lib/retail-prices-ui";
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
  selectCls,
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

const METHODS: { id: PriceMethod; label: string }[] = [
  { id: "fixed", label: "Set price" },
  { id: "margin", label: "Cost + margin %" },
  { id: "percent", label: "Raise / lower by %" },
];

export default function PricesApp() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // (owner Jan 2, 2027) "Price not set (Rs 0)" quick filter — the
  // list loads with price_not_set=1 pinned on every fetch, so the
  // filter covers the whole catalog, not just the visible page.
  const [priceNotSet, setPriceNotSet] = useState(false);
  const filterParams = useMemo(
    () => (priceNotSet ? { price_not_set: "1" } : undefined),
    [priceNotSet],
  );
  // (speed round 3) Server page (100 rows) + server search — the
  // whole 46,817-row catalog no longer downloads to open this
  // screen. The selection keeps the full row per product id, so
  // paging/searching never loses a ticked product.
  const paged = usePagedProducts<ProductRow>(filterParams, setError);
  const products = paged.rows;
  const loaded = paged.loaded;
  const search = paged.search;
  const setSearch = paged.setSearch;
  const [selected, setSelected] = useState<ReadonlyMap<string, ProductRow>>(new Map());
  const [selectingAll, setSelectingAll] = useState(false);
  const [method, setMethod] = useState<PriceMethod>("fixed");
  const [retailPrice, setRetailPrice] = useState("");
  const [wholesalePrice, setWholesalePrice] = useState("");
  const [retailMargin, setRetailMargin] = useState("");
  const [wholesaleMargin, setWholesaleMargin] = useState("");
  const [changePercent, setChangePercent] = useState("");
  const [changeRetail, setChangeRetail] = useState(true);
  const [changeWholesale, setChangeWholesale] = useState(true);
  const [rounding, setRounding] = useState<RoundingStep>(0);
  const [discountType, setDiscountType] = useState<"flat" | "percent">("flat");
  const [discountValue, setDiscountValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<BulkResult[] | null>(null);

  // Header refresh button: re-fetch the current page in place.
  useRetailRefresh(() => paged.reload());

  const visible = products;

  // The selection stores the row as it was when ticked; a product
  // still on screen resolves to its freshest row, so an inline
  // edit is never undone by a bulk update worked out from the
  // stale copy.
  const chosen = useMemo(() => {
    const fresh = new Map(products.map((p) => [p.id, p]));
    return [...selected.values()].map((p) => fresh.get(p.id) ?? p);
  }, [selected, products]);
  const single = chosen.length === 1 ? chosen[0] : null;

  // ---- The plan the Update click would apply -------------------
  const discountParsed = parseDiscountField(discountType, discountValue);
  const discountError = "error" in discountParsed ? discountParsed.error : null;
  const discount = "error" in discountParsed ? null : discountParsed.value;
  const discountClear = "error" in discountParsed ? false : discountParsed.clear;

  const retailPaisa = retailPrice.trim() === "" ? null : rupeesToPaisa(retailPrice.trim());
  const wholesalePaisa =
    wholesalePrice.trim() === "" ? null : rupeesToPaisa(wholesalePrice.trim());
  const retailMarginParsed = parseMarginField(retailMargin);
  const wholesaleMarginParsed = parseMarginField(wholesaleMargin);
  const changeParsed = parseChangeField(changePercent);

  let formError: string | null = null;
  if (method === "fixed") {
    if (
      (retailPrice.trim() !== "" && retailPaisa === null) ||
      (wholesalePrice.trim() !== "" && wholesalePaisa === null)
    ) {
      formError = "Prices must be valid amounts with at most 2 decimal places.";
    } else if (
      retailPaisa === null &&
      wholesalePaisa === null &&
      discount === null &&
      !discountClear
    ) {
      formError =
        "Enter a new retail price, a new wholesale price, a new default discount, or any combination.";
    }
  } else if (method === "margin") {
    if ("error" in retailMarginParsed) formError = retailMarginParsed.error;
    else if ("error" in wholesaleMarginParsed) formError = wholesaleMarginParsed.error;
    else if (
      retailMarginParsed.value === null &&
      wholesaleMarginParsed.value === null &&
      discount === null &&
      !discountClear
    ) {
      formError =
        "Enter a retail margin, a wholesale margin, a new default discount, or any combination.";
    }
  } else {
    if ("error" in changeParsed) formError = changeParsed.error;
    else if (changeParsed.value !== null && !changeRetail && !changeWholesale) {
      formError = "Tick Retail, Wholesale, or both for the percent change.";
    } else if (changeParsed.value === null && discount === null && !discountClear) {
      formError = "Enter a percent change, a new default discount, or both.";
    }
  }
  if (formError === null && discountError !== null) formError = discountError;

  const plan: BulkPlan = {
    method,
    retailPricePaisa: retailPaisa,
    wholesalePricePaisa: wholesalePaisa,
    retailMarginPercent:
      "error" in retailMarginParsed ? null : retailMarginParsed.value,
    wholesaleMarginPercent:
      "error" in wholesaleMarginParsed ? null : wholesaleMarginParsed.value,
    changePercent: "error" in changeParsed ? null : changeParsed.value,
    changeRetail,
    changeWholesale,
    rounding,
    discount: discountClear ? "clear" : discount,
  };

  const belowCostCount =
    formError === null
      ? chosen.filter((p) => isBelowCost(plannedRetailPaisa(p, plan), p.cost_paisa))
          .length
      : 0;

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
          : (await fetchAllMatchingProducts<ProductRow>(search, filterParams)).map(
              (p) => p.id,
            ),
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
          : await fetchAllMatchingProducts<ProductRow>(search, filterParams);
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

  // One click: the plan applies to every selected product at once
  // (in API-sized chunks), and the reloaded rows show the new
  // values. The form keeps its values for the next batch; the
  // selection clears — applied is done.
  async function onUpdate() {
    const updates = buildBulkUpdates(chosen, plan);
    if (updates.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const all: BulkResult[] = [];
      let succeeded = 0;
      let failed = 0;
      let note = "";
      for (const chunk of chunkUpdates(updates)) {
        const res = await apiPost<BulkResponse>("/api/retail/prices/bulk", {
          updates: chunk,
        });
        all.push(...res.results);
        succeeded += res.succeeded;
        failed += res.failed;
        note = res.note;
      }
      setResults(all);
      setNotice(
        `${succeeded} product update${succeeded === 1 ? "" : "s"} applied. ${note}.` +
          (failed > 0
            ? ` ${failed} update${failed === 1 ? "" : "s"} failed — see below.`
            : ""),
      );
      setSelected(new Map());
      paged.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk price update failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Product Price"
        subtitle="Central price control for the whole catalog. Prices apply to all branches immediately — every branch sells from this one catalog."
        back="sidebar"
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

      <Card title="Update Prices">
        <div className="flex flex-wrap gap-2" role="group" aria-label="How to work out the prices">
          {METHODS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={method === m.id}
              className={method === m.id ? btnCls : btnGhostCls}
              onClick={() => setMethod(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div
          className="mt-5 grid gap-5 sm:grid-cols-2"
          onKeyDown={(e) => handleEnterToNextField(e, () => {})}
        >
          {method === "fixed" && (
            <>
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
            </>
          )}
          {method === "margin" && (
            <>
              <Field label="Retail margin %" hint="Retail price = each product's own cost + this margin. Leave blank to keep the retail price.">
                <input
                  inputMode="decimal"
                  value={retailMargin}
                  onChange={(e) => setRetailMargin(e.target.value)}
                  className={inputCls}
                  placeholder="e.g. 20"
                />
              </Field>
              <Field label="Wholesale margin %" hint="Wholesale price = each product's own cost + this margin. Leave blank to keep the wholesale price.">
                <input
                  inputMode="decimal"
                  value={wholesaleMargin}
                  onChange={(e) => setWholesaleMargin(e.target.value)}
                  className={inputCls}
                  placeholder="e.g. 10"
                />
              </Field>
            </>
          )}
          {method === "percent" && (
            <>
              <Field label="Price change %" hint="Moves the current prices by this percent — use a minus for a reduction, e.g. −10 takes 10% off.">
                <input
                  inputMode="decimal"
                  value={changePercent}
                  onChange={(e) => setChangePercent(e.target.value)}
                  className={inputCls}
                  placeholder="e.g. 5 or −10"
                />
              </Field>
              <div className="block text-sm font-medium text-ink2">
                Apply the change to
                <span className="flex flex-wrap gap-4 pt-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-normal text-ink2">
                    <input
                      type="checkbox"
                      checked={changeRetail}
                      onChange={(e) => setChangeRetail(e.target.checked)}
                    />
                    Retail
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-normal text-ink2">
                    <input
                      type="checkbox"
                      checked={changeWholesale}
                      onChange={(e) => setChangeWholesale(e.target.checked)}
                    />
                    Wholesale
                  </label>
                </span>
                <span className="mt-1 block text-xs font-normal text-faint">
                  Tick the prices the percent change moves.
                </span>
              </div>
            </>
          )}
          {method !== "fixed" && (
            <Field label="Round calculated prices" hint="Rounds the prices the margin / percent methods work out. Typed prices are never rounded.">
              <select
                className={selectCls}
                value={String(rounding)}
                onChange={(e) => setRounding(Number(e.target.value) as RoundingStep)}
                aria-label="Round calculated prices"
              >
                <option value="0">No rounding</option>
                <option value="5">Nearest Rs 5</option>
                <option value="10">Nearest Rs 10</option>
              </select>
            </Field>
          )}
          <Field label="New default discount" hint="Applied to every selected product. Leave blank to keep each product's current default discount, or enter 0 to remove the discount.">
            <span className="flex gap-2">
              <span className="w-[62px] shrink-0">
                <select
                  className={selectCls}
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as "flat" | "percent")}
                  aria-label="Default Discount type"
                >
                  <option value="flat">Rs</option>
                  <option value="percent">%</option>
                </select>
              </span>
              <input
                inputMode="decimal"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                className={inputCls}
                placeholder={discountType === "percent" ? "e.g. 10" : "e.g. 5.00"}
                aria-label="Default Discount"
              />
            </span>
          </Field>
        </div>

        {single && (
          <p className="mt-4 rounded-xl border border-line bg-white/[0.03] px-3.5 py-2.5 text-sm text-muted">
            <span className="font-medium text-ink2">{single.name}</span> — current
            retail <span className="font-medium text-ink2">{formatPaisa(single.retail_price_paisa)}</span>
            {" · "}wholesale{" "}
            <span className="font-medium text-ink2">{formatPaisa(single.wholesale_price_paisa)}</span>
            {" · "}default discount{" "}
            <span className="font-medium text-ink2">
              {formatDefaultDiscount(defaultDiscountValueFromPayload(single.default_discount))}
            </span>
          </p>
        )}
        {formError && selected.size > 0 && (
          <p className="mt-3 text-sm text-amber-300">{formError}</p>
        )}
        {selected.size > 0 && formError === null && belowCostCount > 0 && (
          <p className="mt-3 text-sm text-red-300">
            Warning: {belowCostCount} of {selected.size} selected product
            {selected.size === 1 ? "" : "s"} will be priced below cost — those rows
            are marked in red in the list. This is a warning only; the update still
            applies.
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btnCls}
            disabled={selected.size === 0 || formError !== null || busy}
            onClick={() => void onUpdate()}
          >
            {busy ? "Updating…" : "Update prices"}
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
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="min-w-56 flex-1">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={inputCls}
              placeholder="Search by name, SKU or category"
              aria-label="Search products"
            />
          </div>
          <label
            className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${
              priceNotSet
                ? "border-amber-400/50 bg-amber-400/10 font-medium text-amber-200"
                : "border-line text-muted"
            }`}
          >
            <input
              type="checkbox"
              checked={priceNotSet}
              onChange={(e) => setPriceNotSet(e.target.checked)}
            />
            Price not set (Rs 0)
          </label>
        </div>
        {!loaded ? (
          <p className="text-sm text-muted">Loading products…</p>
        ) : paged.total === 0 && !search.trim() && !priceNotSet ? (
          <EmptyNote>
            No products yet. Add products in the{" "}
            <Link href="/retail/products" className="underline underline-offset-2">
              catalog
            </Link>{" "}
            first.
          </EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>
            {priceNotSet && !search.trim()
              ? "Every product has a price set."
              : `No products match “${search}”.`}
          </EmptyNote>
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
                  <th className={thCls}>Default Discount</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Save</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((p) => (
                  <ProductRowEditor
                    key={p.id}
                    p={p}
                    checked={selected.has(p.id)}
                    onToggle={(on) => toggle(p, on)}
                    onSaved={() => paged.reload()}
                  />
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
      </div>
    </div>
  );
}

/** One product row with its prices editable in place. Enter walks
 *  the row's fields — Retail → Wholesale → Default Discount — and
 *  only Enter on the Default Discount field (or the row's Save
 *  button) writes THIS product at once through the bulk endpoint;
 *  no other product is touched. (Jan 2, 2027, owner: Enter must
 *  move to the next field, save only at the end — Enter on Retail
 *  was saving the half-typed row.) The discount field opens with
 *  the standing discount; blanking it keeps that discount, and
 *  typing 0 removes it. A retail price under the cost marks
 *  the row in red — a warning only. */
function ProductRowEditor({
  p,
  checked,
  onToggle,
  onSaved,
}: {
  p: ProductRow;
  checked: boolean;
  onToggle: (on: boolean) => void;
  onSaved: () => void;
}) {
  const opening = discountFieldState(p.default_discount);
  const [retailRaw, setRetailRaw] = useState(paisaToRupeesInput(p.retail_price_paisa));
  const [wholesaleRaw, setWholesaleRaw] = useState(
    paisaToRupeesInput(p.wholesale_price_paisa),
  );
  const [discountType, setDiscountType] = useState<"flat" | "percent">(opening.type);
  const [discountRaw, setDiscountRaw] = useState(opening.raw);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  // Enter-flow targets: Retail Enter lands on Wholesale, Wholesale
  // Enter lands on the Default Discount amount.
  const wholesaleRef = useRef<HTMLInputElement>(null);
  const discountRef = useRef<HTMLInputElement>(null);

  // Fresh server values (after any save / reload) re-open the
  // editor with what is actually stored.
  const sig = `${p.retail_price_paisa}|${p.wholesale_price_paisa}|${JSON.stringify(p.default_discount ?? null)}`;
  const [seenSig, setSeenSig] = useState(sig);
  useEffect(() => {
    if (sig === seenSig) return;
    setSeenSig(sig);
    setRetailRaw(paisaToRupeesInput(p.retail_price_paisa));
    setWholesaleRaw(paisaToRupeesInput(p.wholesale_price_paisa));
    const next = discountFieldState(p.default_discount);
    setDiscountType(next.type);
    setDiscountRaw(next.raw);
    setRowError(null);
  }, [sig, seenSig, p]);

  const typedRetail = rupeesToPaisa(retailRaw.trim());
  const belowCost = isBelowCost(
    typedRetail ?? p.retail_price_paisa,
    p.cost_paisa,
  );
  const dirty =
    retailRaw !== paisaToRupeesInput(p.retail_price_paisa) ||
    wholesaleRaw !== paisaToRupeesInput(p.wholesale_price_paisa) ||
    discountType !== opening.type ||
    discountRaw !== opening.raw;

  async function save() {
    if (saving) return;
    const built = buildRowUpdate(p, {
      retailRaw,
      wholesaleRaw,
      discountType,
      discountRaw,
    });
    if ("error" in built) {
      setRowError(built.error);
      return;
    }
    setSaving(true);
    setRowError(null);
    try {
      const res = await apiPost<BulkResponse>("/api/retail/prices/bulk", {
        updates: [built.update],
      });
      const mine = res.results[0];
      if (!mine || !mine.success) {
        setRowError(mine?.error ?? "This product's update failed");
        return;
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      onSaved();
    } catch (e) {
      setRowError(e instanceof Error ? e.message : "This product's update failed");
    } finally {
      setSaving(false);
    }
  }

  const cellInputCls = `${inputCls} w-24 px-2 py-1 text-right`;
  return (
    <tr className={`${trCls} ${belowCost ? "bg-red-500/[0.05]" : ""}`}>
      <td className={tdCls}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onToggle(e.target.checked)}
          aria-label={`Select ${p.name}`}
        />
      </td>
      <td className={`${tdCls} font-medium`}>{p.name}</td>
      <td className={tdCls}>{p.sku}</td>
      <td className={tdCls}>{p.category ?? "—"}</td>
      <td className={tdNumCls}>{formatPaisa(p.cost_paisa)}</td>
      <td className={tdNumCls}>
        <input
          inputMode="decimal"
          value={retailRaw}
          onChange={(e) => setRetailRaw(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter walks to the next field — never saves here.
              e.preventDefault();
              wholesaleRef.current?.focus();
              wholesaleRef.current?.select();
            }
          }}
          className={`${cellInputCls} ${belowCost ? "border-red-400/60" : ""}`}
          aria-label={`Retail price for ${p.name}`}
        />
        {belowCost && (
          <span className="mt-1 block text-[11px] font-semibold text-red-300">
            Below cost
          </span>
        )}
        {(() => {
          const savingNow = defaultDiscountSaving(p, p.retail_price_paisa);
          return savingNow > 0 ? (
            <span className="block text-[11px] font-semibold text-emerald-400">
              −{formatPaisa(savingNow)} default discount →{" "}
              {formatPaisa(p.retail_price_paisa - savingNow)}
            </span>
          ) : null;
        })()}
      </td>
      <td className={tdNumCls}>
        <input
          ref={wholesaleRef}
          inputMode="decimal"
          value={wholesaleRaw}
          onChange={(e) => setWholesaleRaw(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Enter walks to the next field — never saves here.
              e.preventDefault();
              discountRef.current?.focus();
              discountRef.current?.select();
            }
          }}
          className={`${cellInputCls}`}
          aria-label={`Wholesale price for ${p.name}`}
        />
      </td>
      <td className={tdCls}>
        <span className="flex gap-1.5">
          <select
            className={`${selectCls} w-[62px] px-1.5 py-1`}
            value={discountType}
            onChange={(e) => setDiscountType(e.target.value as "flat" | "percent")}
            aria-label={`Default Discount type for ${p.name}`}
          >
            <option value="flat">Rs</option>
            <option value="percent">%</option>
          </select>
          <input
            ref={discountRef}
            inputMode="decimal"
            value={discountRaw}
            onChange={(e) => setDiscountRaw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // The last field: Enter saves the row.
                e.preventDefault();
                void save();
              }
            }}
            className={`${inputCls} w-20 px-2 py-1 text-right`}
            placeholder={discountType === "percent" ? "e.g. 10" : "e.g. 5.00"}
            aria-label={`Default Discount for ${p.name}`}
          />
        </span>
      </td>
      <td className={tdCls}>
        {p.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="red">Inactive</Pill>}
      </td>
      <td className={tdCls}>
        <button
          type="button"
          className={btnGhostCls}
          disabled={saving || !dirty}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {saved && (
          <span className="mt-1 block text-[11px] font-semibold text-emerald-400">
            Saved ✓
          </span>
        )}
        {rowError && (
          <span className="mt-1 block max-w-44 text-[11px] font-medium text-red-300">
            {rowError}
          </span>
        )}
      </td>
    </tr>
  );
}
