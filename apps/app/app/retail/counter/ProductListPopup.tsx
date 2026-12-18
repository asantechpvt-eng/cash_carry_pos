"use client";

// Product List popup (Dec 1, Candela completion T3) — Candela's
// stock-help lists (F1 product list / F4 stock list / F5
// inventory / F6 product+qty) in ONE on-demand popup, shared by
// Classic (Alt+L or the function-strip button) and Cards (the
// toolbar button). The catalog is fully client-loaded, so the
// list needs no API. This is a lookup opened on demand — the
// Classic bill grid still starts empty and fills only from
// scan / entry / a pick here; the popup never becomes a catalog
// pane on the counter itself.
//
// Pick behaviour is the caller's (Classic: the same tryAdd a
// name pick uses; Cards: pickProduct) — merge rules, the
// floating-price Enter-price popup and focus return all stay
// the counter's own. A floating-price pick closes this popup
// (the Enter-price popup takes the screen); otherwise the
// popup closes unless "Keep open" is ticked (Candela's Hold).
//
// "Record Missed Sale" (Candela O6) sits in the footer: the
// customer asked for something the shop could not sell — the
// name (prefilled from the search box), quantity and note are
// saved through the caller's POST and read back in Reports.

import { useEffect, useMemo, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatBillQty } from "@/lib/retail-bill";
import { retailUnitLabel } from "@/lib/retail-card";
import {
  filterProductList,
  largestPackUnit,
  productListCategories,
} from "@/lib/retail-product-list";
import {
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
} from "@/lib/retail-schemes";
import { resolveProductSalesTax } from "@/lib/retail-candela-c2-flags";
import {
  DialogCloseButton,
  inputCls,
  useEscapeClose,
} from "../../components/ui";
import type { ProductRow, UnitRow } from "./CounterApp";

export interface MissedSaleRecordInput {
  productName: string;
  qty: number;
  note: string | null;
  productId: string | null;
}

const MAX_ROWS = 300;

const fieldCls =
  "h-[30px] min-h-[30px] w-full rounded-lg border border-line bg-panel px-2 text-xs font-semibold text-ink outline-none";

export default function ProductListPopup(props: {
  products: ProductRow[];
  priceFor: (
    product: ProductRow,
    unit: UnitRow | null,
    qty: number,
  ) => { unitPricePaisa: number; isTierPrice?: boolean };
  /** Add the picked product at qty 1. True when a line landed
   *  (or was parked in the Enter-price popup). */
  onPick: (product: ProductRow) => boolean;
  onClose: () => void;
  /** Save a missed sale; true on success. */
  onRecordMissedSale: (input: MissedSaleRecordInput) => Promise<boolean>;
  /** (Dec 7, owner: Cost column in the Product List) Show the
   *  Cost Price column — owner/supervisor only, the same margin
   *  gate as the F6 cost figure (canViewMargin). A cashier's
   *  catalog carries cost_paisa: null anyway, so the column is
   *  hidden for them entirely, never just empty. */
  canViewCost?: boolean;
  /** (speed-46810) Server-side search: the counter no longer
   *  holds the whole catalog, so the popup fetches matches for
   *  its own query instead of filtering the current slice. When
   *  absent the popup filters its products prop, exactly as
   *  before. */
  fetchRemoteProducts?: (query: string) => Promise<ProductRow[]>;
  /** (owner Dec 15) Wholesale bill: prices show gross — the
   *  Default Discount never nets off a wholesale price. */
  wholesale?: boolean;
}) {
  const { products, priceFor, onPick, onClose, onRecordMissedSale, canViewCost = false, fetchRemoteProducts, wholesale = false } = props;
  // Esc closes the popup (owner Dec 6) — global, not focus-bound.
  useEscapeClose(true, onClose);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>("");
  const [keepOpen, setKeepOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [pickError, setPickError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);

  // (speed-46810) Remote results for the current query (null =
  // filtering the products prop, as before). Debounced; a stale
  // response is dropped.
  const [remoteResults, setRemoteResults] = useState<ProductRow[] | null>(null);
  const [remotePending, setRemotePending] = useState(false);
  const remoteSeqRef = useRef(0);
  // (speed Dec 18) The last query+fetcher actually fetched — a
  // re-render with the same pair never refetches.
  const remoteFetchedRef = useRef<{
    q: string;
    fn: NonNullable<typeof fetchRemoteProducts>;
  } | null>(null);
  useEffect(() => {
    if (!fetchRemoteProducts) return;
    const q = query.trim();
    if (!q || (!/^\d+$/.test(q) && q.length < 2)) {
      // (speed Dec 18) A 1-character name filters the products
      // prop locally; the server name search starts at 2
      // characters (a digits code is exact at any length).
      remoteSeqRef.current += 1;
      remoteFetchedRef.current = null;
      setRemotePending(false);
      setRemoteResults(null);
      return;
    }
    if (
      remoteFetchedRef.current?.q === q &&
      remoteFetchedRef.current?.fn === fetchRemoteProducts
    ) {
      return;
    }
    remoteFetchedRef.current = { q, fn: fetchRemoteProducts };
    const seq = ++remoteSeqRef.current;
    setRemotePending(true);
    // (Dec 14, owner: code search late) Digits-only code fires
    // near-at-once (exact lookup server-side; 35 ms coalesces a
    // scanner burst — speed Dec 18); name text debounces
    // 120 ms. Was a flat 250 ms for everything.
    const t = setTimeout(
      () => {
        void fetchRemoteProducts(q).then((list) => {
          if (seq === remoteSeqRef.current) {
            setRemoteResults(list);
            setRemotePending(false);
          }
        });
      },
      /^\d+$/.test(q) ? 35 : 120,
    );
    return () => clearTimeout(t);
  }, [query, fetchRemoteProducts]);

  const categories = useMemo(
    () => productListCategories(remoteResults ?? products),
    [remoteResults, products],
  );
  const matches = useMemo(
    () => filterProductList(remoteResults ?? products, query, category || null),
    [remoteResults, products, query, category],
  );
  const shown = matches.slice(0, MAX_ROWS);

  useEffect(() => {
    setHighlight(0);
    setPickError(null);
  }, [query, category]);

  useEffect(() => {
    rowRefs.current[highlight]?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  // Missed-sale mini form (footer): prefilled from the search
  // text — the usual case is "searched, not found / out of
  // stock, record the ask".
  const [missedOpen, setMissedOpen] = useState(false);
  const [missedName, setMissedName] = useState("");
  const [missedQty, setMissedQty] = useState("1");
  const [missedNote, setMissedNote] = useState("");
  const [missedBusy, setMissedBusy] = useState(false);
  const [missedMsg, setMissedMsg] = useState<string | null>(null);
  const openMissed = () => {
    setMissedName(query.trim());
    setMissedQty("1");
    setMissedNote("");
    setMissedMsg(null);
    setMissedOpen(true);
  };
  const saveMissed = async () => {
    const name = missedName.trim();
    if (!name) {
      setMissedMsg("Type the product name the customer asked for.");
      return;
    }
    const qty = Number(missedQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setMissedMsg("Quantity must be more than zero.");
      return;
    }
    // A name that exactly matches a catalog product records
    // against it (the out-of-stock case); anything else is an
    // unstocked ask, recorded by name only.
    const known = products.find(
      (p) => p.name.toLowerCase() === name.toLowerCase(),
    );
    setMissedBusy(true);
    const ok = await onRecordMissedSale({
      productName: name,
      qty,
      note: missedNote.trim() || null,
      productId: known?.id ?? null,
    });
    setMissedBusy(false);
    if (ok) {
      setMissedOpen(false);
      setMissedMsg("Missed sale recorded.");
      searchRef.current?.focus();
    } else {
      setMissedMsg("Could not record it — check the connection and try again.");
    }
  };

  const pick = (product: ProductRow) => {
    setPickError(null);
    if (!onPick(product)) {
      setPickError(
        `Could not add "${product.name}" — try again or scan the barcode.`,
      );
      return;
    }
    // A floating-price pick parks in the Enter-price popup —
    // that popup takes the screen, so this one closes even
    // with Keep open ticked (focus must not land behind it).
    if (product.floating_price === true || !keepOpen) onClose();
  };

  const onSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = shown[highlight];
      if (target) pick(target);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Product list"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[min(1060px,96vw)] flex-col rounded-[5px] border border-line bg-panel p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold text-ink">Product List</h3>
          <DialogCloseButton onClose={onClose} label="Close product list" />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={searchRef}
            className={`${inputCls} min-w-[180px] flex-1`}
            style={{ marginTop: 0, height: 30, minHeight: 30, fontSize: 12 }}
            type="text"
            autoFocus
            placeholder="Search name, code or barcode"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKeyDown}
            aria-label="Search products"
          />
          <select
            className={`${inputCls} w-[170px] shrink-0`}
            style={{ marginTop: 0, height: 30, minHeight: 30, fontSize: 12, padding: "0 8px" }}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="Filter by category"
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <label
            className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-muted"
            title="Keep this list open after adding an item (add several in a row)"
          >
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={(e) => setKeepOpen(e.target.checked)}
            />
            Keep open
          </label>
        </div>

        {pickError && (
          <p className="mt-2 text-xs font-semibold text-red-400">{pickError}</p>
        )}

        <div className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-[5px] border border-line">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-inset">
              <tr>
                {(
                  [
                    { label: "Code" },
                    { label: "Name" },
                    { label: "Unit" },
                    { label: "Rate", right: true },
                    ...(canViewCost ? [{ label: "Cost", right: true }] : []),
                    { label: "On Hand", right: true },
                    // (Dec 7, owner: Candela columns) Tax = the
                    // product's sales-tax spec (Candela's "Tax At
                    // Retail Price"); Pack Units = the largest
                    // pack's unit name (Candela's "Pack Units") —
                    // distinct from Unit (base unit) and Pack Qty
                    // (how many base units the pack holds).
                    { label: "Tax", right: true },
                    { label: "Pack Units" },
                    { label: "Pack Qty", right: true },
                    { label: "Pack Rate", right: true },
                  ] as { label: string; right?: boolean }[]
                ).map((h) => (
                  <th
                    key={h.label}
                    className={`whitespace-nowrap px-2 py-1.5 text-[10px] font-bold uppercase tracking-[0.02em] text-muted ${
                      h.right ? "text-right" : "text-left"
                    }`}
                  >
                    {h.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={canViewCost ? 10 : 9} className="px-2 py-4 text-muted">
                    {remotePending && query.trim()
                      ? "Searching…"
                      : "No items match that search."}
                  </td>
                </tr>
              ) : (
                shown.map((p, i) => {
                  const pack = largestPackUnit(p);
                  // (owner Dec 6) The list shows what the customer
                  // pays for one piece — net of the item's Default
                  // Discount, with the saving under the price.
                  const dd = wholesale
                    ? undefined
                    : defaultDiscountValueFromPayload(p.default_discount);
                  const netOf = (gross: number, factor = 1) =>
                    gross -
                    defaultDiscountUnitSavingPaisa(gross, dd, factor);
                  const baseGross = priceFor(p, null, 1).unitPricePaisa;
                  const baseSaving = defaultDiscountUnitSavingPaisa(
                    baseGross,
                    dd,
                  );
                  const packTitle =
                    p.units.length > 0
                      ? p.units
                          .map(
                            (u) =>
                              `${u.unit_name} ${formatPaisa(netOf(priceFor(p, u, 1).unitPricePaisa, Number(u.factor_to_base)))}`,
                          )
                          .join(" · ")
                      : undefined;
                  // (Dec 7, owner: Candela's "Tax At Retail
                  // Price") The product's sales-tax spec, in the
                  // Products detail's own words — never invented:
                  // percent -> its rate, value -> fixed amount
                  // per bill line, exempt -> no tax, inherit ->
                  // the shop GST rate.
                  const tax = resolveProductSalesTax(p);
                  const taxText =
                    tax.mode === "exempt"
                      ? "Exempt"
                      : tax.mode === "value"
                        ? formatPaisa(tax.fixedPaisaPerLine ?? 0)
                        : tax.ratePercent != null
                          ? `${tax.ratePercent}%`
                          : "Shop GST";
                  const taxTitle =
                    tax.mode === "exempt"
                      ? "Exempt — no tax"
                      : tax.mode === "value"
                        ? `${formatPaisa(tax.fixedPaisaPerLine ?? 0)} per bill line`
                        : tax.ratePercent != null
                          ? `${tax.ratePercent}% sales tax`
                          : "Shop GST rate";
                  return (
                    <tr
                      key={p.id}
                      ref={(el) => {
                        rowRefs.current[i] = el;
                      }}
                      className={`cursor-pointer border-t border-line ${
                        i === highlight
                          ? "bg-sky-500/[0.07]"
                          : "hover:bg-raised/60"
                      }`}
                      onClick={() => pick(p)}
                      onMouseEnter={() => setHighlight(i)}
                      aria-selected={i === highlight}
                    >
                      <td className="whitespace-nowrap px-2 py-1 font-mono text-[11px] text-muted">
                        {p.barcode ?? p.sku}
                      </td>
                      <td className="min-w-0 px-2 py-1 font-semibold text-ink">
                        {p.name}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-muted">
                        {retailUnitLabel(p.base_unit)}
                      </td>
                      <td className="tnum whitespace-nowrap px-2 py-1 text-right font-semibold text-ink">
                        {formatPaisa(baseGross - baseSaving)}
                        {baseSaving > 0 && (
                          <span className="block text-[10px] font-semibold text-emerald-400">
                            −{formatPaisa(baseSaving)}
                          </span>
                        )}
                      </td>
                      {/* (Dec 7, owner) Cost Price column — the
                          item's base-unit cost, the same source
                          as the F6 cost figure; owner/supervisor
                          only (canViewCost gate above). */}
                      {canViewCost && (
                        <td
                          className="tnum whitespace-nowrap px-2 py-1 text-right text-muted"
                          title="Cost price"
                        >
                          {p.cost_paisa != null
                            ? formatPaisa(p.cost_paisa)
                            : "—"}
                        </td>
                      )}
                      {/* On Hand (= Candela's Stock) comes
                          before Tax, in Candela's column order. */}
                      <td
                        className={`tnum whitespace-nowrap px-2 py-1 text-right font-semibold ${
                          p.stock_qty > 0 ? "text-ink" : "text-red-400"
                        }`}
                      >
                        {formatBillQty(p.stock_qty)}
                      </td>
                      <td
                        className="tnum whitespace-nowrap px-2 py-1 text-right text-muted"
                        title={taxTitle}
                      >
                        {taxText}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-muted">
                        {pack ? pack.unit_name : "—"}
                      </td>
                      <td
                        className="tnum whitespace-nowrap px-2 py-1 text-right text-muted"
                        title={packTitle}
                      >
                        {pack
                          ? `${formatBillQty(pack.factor_to_base)} ${retailUnitLabel(p.base_unit)}`
                          : "—"}
                      </td>
                      <td
                        className="tnum whitespace-nowrap px-2 py-1 text-right text-muted"
                        title={packTitle}
                      >
                        {pack
                          ? formatPaisa(netOf(priceFor(p, pack, 1).unitPricePaisa))
                          : "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-muted">
            {matches.length} item{matches.length === 1 ? "" : "s"}
            {matches.length > MAX_ROWS &&
              ` — showing first ${MAX_ROWS}, refine the search`}
            {" · "}Enter or click adds at qty 1
          </span>
          <span className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
              onClick={openMissed}
              title="Customer asked for an item we could not sell — record it for purchasing"
            >
              Record Missed Sale
            </button>
            <button
              type="button"
              className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
              onClick={onClose}
            >
              Close
            </button>
          </span>
        </div>

        {missedMsg && !missedOpen && (
          <p className="mt-2 text-xs font-semibold text-emerald-400">
            {missedMsg}
          </p>
        )}

        {missedOpen && (
          <div className="mt-2 rounded-[5px] border border-line bg-inset/40 p-2">
            <p className="text-[11px] font-bold text-ink">
              Record missed sale — what did the customer ask for?
            </p>
            <div
              className="mt-2 flex flex-wrap items-end gap-2"
              onKeyDown={(e) =>
                handleEnterToNextField(e, () => {
                  if (!missedBusy) void saveMissed();
                })
              }
            >
              <label className="min-w-[180px] flex-1 text-[11px] font-semibold text-muted">
                Product name
                <input
                  className={`${fieldCls} mt-1`}
                  type="text"
                  autoFocus
                  value={missedName}
                  onChange={(e) => setMissedName(e.target.value)}
                  aria-label="Missed sale product name"
                  placeholder="e.g. Imported chocolate"
                />
              </label>
              <label className="w-[80px] text-[11px] font-semibold text-muted">
                Qty
                <input
                  className={`${fieldCls} tnum mt-1 text-right`}
                  type="text"
                  inputMode="decimal"
                  value={missedQty}
                  onChange={(e) => setMissedQty(e.target.value)}
                  aria-label="Missed sale quantity"
                />
              </label>
              <label className="min-w-[160px] flex-1 text-[11px] font-semibold text-muted">
                Note (optional)
                <input
                  className={`${fieldCls} mt-1`}
                  type="text"
                  value={missedNote}
                  onChange={(e) => setMissedNote(e.target.value)}
                  aria-label="Missed sale note"
                  placeholder="e.g. will come tomorrow"
                />
              </label>
              <button
                type="button"
                className="rounded-[5px] bg-[#1b2f4a] px-3 py-1.5 text-xs font-bold text-white transition hover:bg-[#24405f] disabled:opacity-50"
                disabled={missedBusy}
                onClick={() => void saveMissed()}
              >
                Save
              </button>
              <button
                type="button"
                className="rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised"
                onClick={() => setMissedOpen(false)}
              >
                Cancel
              </button>
            </div>
            {missedMsg && (
              <p className="mt-2 text-xs font-semibold text-red-400">
                {missedMsg}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
