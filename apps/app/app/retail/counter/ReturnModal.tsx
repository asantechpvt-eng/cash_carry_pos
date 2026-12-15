// Line-level return form (Candela C5, 173) — return individual
// lines from a completed bill, each with a quantity, under ONE
// reason (required, recorded on the return + the sale). The form
// never computes the refund itself: the server pro-rates the
// line's net total, its share of the bill discount and its tax
// share, restores the stock from the original batches and splits
// the refund between cash and credit reversal. (owner Dec 6) The
// estimate shown here runs the SAME computeSaleReturn maths on
// the original sale's stored figures when the counter passes
// them, so it equals the refund the server will post; without
// them it falls back to the lines' net share.
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  computeSaleReturn,
  type ReturnSaleInput,
} from "@/lib/retail-sale-returns";
import { DialogCloseButton, useEscapeClose } from "../../components/ui";

export interface ReturnModalLine {
  saleItemId: string;
  name: string;
  unitName: string | null;
  /** Quantity sold on the bill. */
  qty: number;
  /** Quantity still returnable (sold − already returned). */
  remainingQty: number;
  /** The line's NET total (gross − per-line discount), paisa. */
  lineTotalPaisa: number;
}

export function ReturnModal(props: {
  billRef: string;
  totalPaisa: number;
  lines: ReturnModalLine[];
  onClose: () => void;
  /** Returns an error string on failure, null on success. */
  onSubmit: (
    reason: string,
    lines: { saleItemId: string; qty: number }[],
  ) => Promise<string | null>;
  /** (189, Candela completion T6) "mixed" adds the picked lines
   *  to the OPEN bill as return lines (Candela L1) instead of
   *  recording a standalone return — same form, same reason
   *  rule; only the wording changes. Absent = the standalone
   *  return, exactly as before. */
  mode?: "return" | "mixed";
  /** (owner Dec 6) The original sale's stored figures — when the
   *  counter passes them, the estimate is the server's own
   *  computeSaleReturn total (bill-discount + loyalty + tax
   *  shares included), not a pro-rata guess. */
  saleContext?: ReturnSaleInput | null;
}) {
  const mixed = props.mode === "mixed";
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const picked = useMemo(
    () =>
      props.lines
        .map((l) => ({
          saleItemId: l.saleItemId,
          // Quantities are decimal — a loose product sells by kg,
          // so 0.5 kg back is a real return (the API + server
          // math take any positive number).
          qty: Number(qtys[l.saleItemId] ?? "0"),
          line: l,
        }))
        .filter((p) => Number.isFinite(p.qty) && p.qty > 0),
    [props.lines, qtys],
  );
  const overLimit = useMemo(
    () => picked.some((p) => p.qty > p.line.remainingQty),
    [picked],
  );
  const estimatePaisa = useMemo(() => {
    // (owner Dec 6) Exact estimate: the server's own refund maths
    // on the stored sale figures (per-line manual + scheme
    // savings off their own lines, bill pool + loyalty shares,
    // tax share) — what the customer actually paid for the
    // picked quantity. Falls back to the net-share pro-rata when
    // the figures are absent or a quantity is over the line.
    if (props.saleContext && picked.length > 0 && !overLimit) {
      try {
        return computeSaleReturn(
          props.saleContext,
          picked.map((p) => ({ saleItemId: p.saleItemId, qty: p.qty })),
        ).totalPaisa;
      } catch {
        // fall through to the pro-rata estimate
      }
    }
    return picked.reduce(
      (a, p) =>
        a +
        Math.round(
          (p.line.lineTotalPaisa * p.qty) / Math.max(1, p.line.qty),
        ),
      0,
    );
  }, [picked, overLimit, props.saleContext]);
  const canSubmit =
    reason.trim() !== "" && picked.length > 0 && !overLimit && !busy;

  // Esc closes the popup (owner Dec 6) — never mid-submit.
  useEscapeClose(true, () => {
    if (!busy) props.onClose();
  });

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const err = await props.onSubmit(
      reason.trim(),
      picked.map((p) => ({ saleItemId: p.saleItemId, qty: p.qty })),
    );
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={
        mixed
          ? `Add return lines from bill ${props.billRef} to this bill`
          : `Return items from bill ${props.billRef}`
      }
      onClick={props.onClose}
    >
      <div
        className="max-h-[90vh] w-[min(860px,94vw)] overflow-y-auto rounded-2xl border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) =>
          handleEnterToNextField(e, () => {
            if (canSubmit) void submit();
          })
        }
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-ink">
            {mixed
              ? `Return items to this bill — Bill ${props.billRef}`
              : `Return items — Bill ${props.billRef}`}
          </h2>
          <DialogCloseButton onClose={props.onClose} label="Close return form" />
        </div>
        <p className="mt-1 text-xs text-muted">
          {mixed ? (
            <>
              Bill total {formatPaisa(props.totalPaisa)} — enter how
              many of each line to take back. The lines join this bill
              as negative return lines: their value comes off what
              the customer pays (any excess is refunded in cash), and
              the stock goes back to the shelf when the bill
              completes.
            </>
          ) : (
            <>
              Bill total {formatPaisa(props.totalPaisa)} — enter how
              many of each line to take back. The stock goes back to
              the shelf and the refund prints on a return slip.
            </>
          )}
        </p>
        <ul className="mt-3 space-y-2">
          {props.lines.map((l) => {
            const raw = qtys[l.saleItemId] ?? "";
            const n = Number(raw);
            const tooMany = raw !== "" && Number.isFinite(n) && n > l.remainingQty;
            return (
              <li
                key={l.saleItemId}
                className="flex items-center justify-between gap-2 rounded-xl border border-line bg-inset/40 px-2 py-1.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-ink">
                    {l.name}
                  </span>
                  <span className="block text-xs text-muted">
                    {l.unitName ?? ""} · sold {l.qty} · returnable{" "}
                    {l.remainingQty} · {formatPaisa(l.lineTotalPaisa)}
                  </span>
                </span>
                <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
                  Return
                  <input
                    className={`tnum h-8 w-[64px] rounded-lg border bg-panel px-2 text-center text-xs font-semibold text-ink outline-none ${
                      tooMany ? "border-red-500" : "border-line"
                    }`}
                    type="number"
                    min={0}
                    max={l.remainingQty}
                    step="any"
                    value={raw}
                    onChange={(e) =>
                      setQtys((prev) => ({
                        ...prev,
                        [l.saleItemId]: e.target.value,
                      }))
                    }
                    aria-label={`Quantity of ${l.name} to return (up to ${l.remainingQty})`}
                  />
                </label>
              </li>
            );
          })}
        </ul>
        {props.lines.every((l) => l.remainingQty <= 0) && (
          <p className="mt-3 rounded-xl border border-line bg-inset/60 px-2 py-1.5 text-xs text-muted">
            Everything on this bill has already been returned.
          </p>
        )}
        <label className="mt-3 block text-xs font-semibold text-ink">
          Reason
          <input
            className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
            type="text"
            placeholder="Why are these items being returned?"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-label="Reason for the return"
          />
        </label>
        {picked.length > 0 && (
          <p className="mt-2 text-xs text-muted">
            Estimated refund {formatPaisa(estimatePaisa)} — the receipt
            shows the exact refund (bill discount and tax shares
            included).
          </p>
        )}
        {overLimit && (
          <p className="mt-2 text-xs font-semibold text-red-300" role="alert">
            A quantity is more than the returnable amount on that line.
          </p>
        )}
        {error && (
          <p className="mt-2 flex items-start justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200" role="alert">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
            >
              ×
            </button>
          </p>
        )}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="rounded-xl bg-grad-primary px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {busy
              ? mixed
                ? "Adding…"
                : "Returning…"
              : mixed
                ? "Add to bill"
                : "Return items"}
          </button>
          <button
            type="button"
            className="rounded-xl border border-line px-3 py-1.5 text-xs font-semibold text-ink"
            onClick={props.onClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) return form — owner order Dec 2, 2026:
// "Return m ham khud b koi item add kr k return kr skyn bill k
// bgr b". The cashier searches/scans items, sets qty + rate per
// line (the rate defaults to the product's current retail price
// for the chosen unit — the same catalog resolution the server
// uses, so the default never trips the price-edit gates), under
// ONE required reason. The server restores the stock into the
// newest batch and settles khata-first when a customer is
// attached, else cash. The estimate here is exact: the server
// computes the same round(qty x rate) per line.
// ----------------------------------------------------------------------------

export interface ManualReturnProductUnit {
  id: string;
  unit_name: string;
  factor_to_base: number;
  barcode: string | null;
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
}

export interface ManualReturnProduct {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  altBarcodes?: string[];
  base_unit: string;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  allow_price_change?: boolean;
  floating_price?: boolean;
  /** (owner Dec 6) The product's standing Default Discount (the
   *  counter catalog carries it) — the caller's defaultRateFor
   *  nets it off, so a discounted item starts at the price the
   *  customer actually paid. */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** (owner Dec 15) Last sale rate per unit id ("" = base). */
  last_sale_rates?: Record<string, number>;
  units: ManualReturnProductUnit[];
}

export interface ManualReturnSubmitLine {
  productId: string;
  unitId: string | null;
  qty: number;
  ratePaisa: number;
}

interface ManualLine {
  product: ManualReturnProduct;
  unitId: string | null;
  qtyRaw: string;
  rateRaw: string;
}

/** Paisa -> a plain rupee string for the rate input ("150",
 *  "145.5", "50.25"). */
function paisaToRupeeInput(paisa: number): string {
  return (paisa / 100).toFixed(2).replace(/\.?0+$/, "");
}

export function ManualReturnModal(props: {
  products: ManualReturnProduct[];
  /** The catalog retail price for a product+unit (the server's
   *  default — resolveUnitPricePaisa "retail"). */
  defaultRateFor: (
    product: ManualReturnProduct,
    unit: ManualReturnProductUnit | null,
  ) => number;
  /** The signed-in user's price-edit right (T4). The server
   *  enforces the same gates; this only mirrors them so a
   *  refused rate is never typed in the first place. */
  canEditPrice: boolean;
  /** The attached customer (khata settlement wording). */
  customerName: string | null;
  onClose: () => void;
  /** Returns an error string on failure, null on success. */
  onSubmit: (
    reason: string,
    lines: ManualReturnSubmitLine[],
  ) => Promise<string | null>;
  /** (speed-46810) Server-side search — same pattern as the
   *  Product List popup: the counter no longer holds the whole
   *  catalog, so the modal fetches matches for its query. When
   *  absent it filters its products prop, exactly as before. */
  fetchRemoteProducts?: (query: string) => Promise<ManualReturnProduct[]>;
}) {
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<ManualLine[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // (speed-46810) Remote results for the current query (null =
  // filtering the products prop, as before). Debounced; a stale
  // response is dropped.
  const [remoteResults, setRemoteResults] = useState<ManualReturnProduct[] | null>(null);
  const remoteSeqRef = useRef(0);
  useEffect(() => {
    if (!props.fetchRemoteProducts) return;
    const q = query.trim();
    if (q.length < 2) {
      setRemoteResults(null);
      return;
    }
    const seq = ++remoteSeqRef.current;
    const t = setTimeout(() => {
      void props.fetchRemoteProducts!(q).then((list) => {
        if (seq === remoteSeqRef.current) setRemoteResults(list);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [query, props.fetchRemoteProducts]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return (remoteResults ?? props.products)
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode ?? "").toLowerCase().includes(q) ||
          (p.altBarcodes ?? []).some((b) => b.toLowerCase().includes(q)) ||
          p.units.some((u) => (u.barcode ?? "").toLowerCase().includes(q)),
      )
      .slice(0, 12);
  }, [remoteResults, props.products, query]);

  const rateEditable = (p: ManualReturnProduct): boolean =>
    p.floating_price === true ||
    (props.canEditPrice && p.allow_price_change !== false);

  const addProduct = (product: ManualReturnProduct, unitId: string | null) => {
    setLines((prev) => {
      const idx = prev.findIndex(
        (l) => l.product.id === product.id && l.unitId === unitId,
      );
      if (idx >= 0) {
        // Same item + unit again: bump the quantity, never a
        // second row (the server refuses duplicate lines).
        const next = [...prev];
        const qty = Number(next[idx].qtyRaw);
        next[idx] = {
          ...next[idx],
          qtyRaw: String(Number.isFinite(qty) ? qty + 1 : 1),
        };
        return next;
      }
      const unit = product.units.find((u) => u.id === unitId) ?? null;
      return [
        ...prev,
        {
          product,
          unitId,
          qtyRaw: "1",
          rateRaw: paisaToRupeeInput(props.defaultRateFor(product, unit)),
        },
      ];
    });
    setQuery("");
  };

  const parsed = useMemo(
    () =>
      lines.map((l) => {
        const qty = Number(l.qtyRaw);
        const ratePaisa = Math.round(Number(l.rateRaw) * 100);
        const valid =
          Number.isFinite(qty) &&
          qty > 0 &&
          Number.isFinite(ratePaisa) &&
          ratePaisa >= 0;
        return {
          line: l,
          qty,
          ratePaisa,
          valid,
          amountPaisa: valid ? Math.round(qty * ratePaisa) : 0,
        };
      }),
    [lines],
  );
  const totalPaisa = parsed.reduce((a, p) => a + p.amountPaisa, 0);
  const canSubmit =
    reason.trim() !== "" &&
    parsed.length > 0 &&
    parsed.every((p) => p.valid) &&
    totalPaisa > 0 &&
    !busy;

  // Esc closes the popup (owner Dec 6) — never mid-submit.
  useEscapeClose(true, () => {
    if (!busy) props.onClose();
  });

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const err = await props.onSubmit(
      reason.trim(),
      parsed.map((p) => ({
        productId: p.line.product.id,
        unitId: p.line.unitId,
        qty: p.qty,
        ratePaisa: p.ratePaisa,
      })),
    );
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Return items without a bill"
      onClick={props.onClose}
    >
      <div
        className="max-h-[90vh] w-[min(860px,94vw)] overflow-y-auto rounded-2xl border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) =>
          handleEnterToNextField(e, () => {
            if (canSubmit) void submit();
          })
        }
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-ink">
            Return items — no bill
          </h2>
          <DialogCloseButton
            onClose={props.onClose}
            label="Close manual return form"
          />
        </div>
        <p className="mt-1 text-xs text-muted">
          Add the items being taken back — no original bill needed.
          The rate starts at the item&apos;s current price.{" "}
          {props.customerName
            ? `The refund goes to ${props.customerName}'s credit account first (up to what they owe); the rest is cash back.`
            : "The refund is paid back in cash."}{" "}
          The stock goes back to the shelf and the refund prints on
          a return slip.
        </p>
        <input
          className="mt-3 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
          type="text"
          autoFocus
          placeholder="Search or scan an item (name, code or barcode)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            // A scanned barcode matches exactly — add it at once.
            const q = query.trim().toLowerCase();
            const exact = props.products.find(
              (p) =>
                (p.barcode ?? "").toLowerCase() === q ||
                (p.altBarcodes ?? []).some((b) => b.toLowerCase() === q),
            );
            if (exact) {
              addProduct(exact, null);
              return;
            }
            const unitHit = props.products
              .map((p) => ({
                p,
                u: p.units.find((u) => (u.barcode ?? "").toLowerCase() === q),
              }))
              .find((x) => x.u);
            if (unitHit?.u) addProduct(unitHit.p, unitHit.u.id);
            else if (results.length === 1) addProduct(results[0], null);
          }}
          aria-label="Search items to return"
        />
        {query.trim().length >= 2 && results.length === 0 && (
          <p className="mt-2 text-xs text-muted">No items match that search.</p>
        )}
        {results.length > 0 && (
          <ul className="mt-2 max-h-[180px] space-y-1.5 overflow-y-auto">
            {results.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-line bg-inset/40 px-2 py-1.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-ink">
                    {p.name}
                  </span>
                  <span className="block text-xs text-muted">
                    {p.sku} · {formatPaisa(props.defaultRateFor(p, null))} /{" "}
                    {p.base_unit}
                  </span>
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded-lg border border-line px-2 py-1 text-xs font-semibold text-ink"
                  onClick={() => addProduct(p, null)}
                >
                  Add
                </button>
              </li>
            ))}
          </ul>
        )}
        {lines.length > 0 && (
          <ul className="mt-3 space-y-2">
            {parsed.map((p, i) => {
              const editable = rateEditable(p.line.product);
              return (
                <li
                  key={`${p.line.product.id}::${p.line.unitId ?? ""}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-inset/40 px-2 py-1.5"
                >
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate text-xs font-semibold text-ink">
                      {p.line.product.name}
                    </span>
                    <span className="block text-xs text-muted">
                      {p.line.product.units.find((u) => u.id === p.line.unitId)?.barcode ?? p.line.product.sku}
                      {editable
                        ? ""
                        : " · rate locked (price change not allowed)"}
                    </span>
                  </span>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Unit
                    <select
                      className="h-8 rounded-lg border border-line bg-panel px-1.5 text-xs font-semibold text-ink outline-none"
                      value={p.line.unitId ?? ""}
                      onChange={(e) => {
                        const unitId = e.target.value || null;
                        const unit =
                          p.line.product.units.find((u) => u.id === unitId) ??
                          null;
                        setLines((prev) =>
                          prev.map((l, j) =>
                            j === i
                              ? {
                                  ...l,
                                  unitId,
                                  rateRaw: paisaToRupeeInput(
                                    props.defaultRateFor(l.product, unit),
                                  ),
                                }
                              : l,
                          ),
                        );
                      }}
                      aria-label={`Unit for ${p.line.product.name}`}
                    >
                      <option value="">{p.line.product.base_unit}</option>
                      {p.line.product.units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.unit_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Qty
                    <input
                      className="tnum h-8 w-[64px] rounded-lg border border-line bg-panel px-2 text-center text-xs font-semibold text-ink outline-none"
                      type="number"
                      min={0}
                      step="any"
                      value={p.line.qtyRaw}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, j) =>
                            j === i ? { ...l, qtyRaw: e.target.value } : l,
                          ),
                        )
                      }
                      aria-label={`Quantity of ${p.line.product.name} to return`}
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    Rate Rs
                    <input
                      className="tnum h-8 w-[84px] rounded-lg border border-line bg-panel px-2 text-center text-xs font-semibold text-ink outline-none disabled:opacity-50"
                      type="number"
                      min={0}
                      step="any"
                      disabled={!editable}
                      value={p.line.rateRaw}
                      onChange={(e) =>
                        setLines((prev) =>
                          prev.map((l, j) =>
                            j === i ? { ...l, rateRaw: e.target.value } : l,
                          ),
                        )
                      }
                      aria-label={`Refund rate for ${p.line.product.name}`}
                    />
                  </label>
                  <span className="tnum w-[92px] text-right text-xs font-bold text-ink">
                    {formatPaisa(p.amountPaisa)}
                  </span>
                  <button
                    type="button"
                    className="rounded-lg px-1.5 py-1 text-xs font-semibold text-muted hover:bg-raised hover:text-ink"
                    onClick={() =>
                      setLines((prev) => prev.filter((_, j) => j !== i))
                    }
                    aria-label={`Remove ${p.line.product.name} from this return`}
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <label className="mt-3 block text-xs font-semibold text-ink">
          Reason
          <input
            className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
            type="text"
            placeholder="Why are these items being returned?"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-label="Reason for the return"
          />
        </label>
        {parsed.length > 0 && (
          <p className="mt-2 text-xs text-muted">
            Refund {formatPaisa(totalPaisa)}
            {props.customerName
              ? " — credit account first, the rest cash (the slip shows the split)."
              : " — paid back in cash."}
          </p>
        )}
        {error && (
          <p className="mt-2 flex items-start justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200" role="alert">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
            >
              ×
            </button>
          </p>
        )}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="rounded-xl bg-grad-primary px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40"
            disabled={!canSubmit}
            onClick={() => void submit()}
          >
            {busy ? "Returning…" : "Return items"}
          </button>
          <button
            type="button"
            className="rounded-xl border border-line px-3 py-1.5 text-xs font-semibold text-ink"
            onClick={props.onClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
