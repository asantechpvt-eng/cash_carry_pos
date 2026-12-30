"use client";

// Bill Search — "Searching and Printing" (Nov 2026, owner order).
//
// The old desktop POS's bill search screen rebuilt in the AsanTech
// look: search past bills by date range, transaction ID (bill
// reference or counter number) and item, step through the matches
// with Back / Next, see the bill's lines and totals, and reprint
// (always a DUPLICATE — the counter's reprint rule). Structure
// follows the screenshot; the styling is ours (dark/green
// premium), never the literal blue desktop theme.
//
// Data: the summary list comes from GET /api/retail/sales?summary=1
// (one round trip, tenant-scoped); the detail comes from
// GET /api/retail/sales/[id]. The detail API still computes
// profit_paisa server-side (owner/supervisor only — a cashier's
// read carries null, the C5 margin gate), but this screen no
// longer renders it: owner order Nov 29 ~05:36 ("prifiel in
// order na show klrvao") supersedes the Nov 27 request that put
// Profit in Bill here. The field stays in the type below only
// as the API contract.
//
// This is a VIEW over the counter: it never leaves /retail/counter,
// the open bill underneath stays untouched, and Print goes through
// the counter's own reprint handler (direct print first, browser
// dialog only when the silent send fails).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { filterRetailProductSearch } from "@/lib/retail-product-search";
import { DialogCloseButton } from "../../components/ui";
import { formatBillQty } from "@/lib/retail-bill";
import { slipUnitSuffix } from "@/lib/retail-barcodes";
import { todayInKarachi } from "@/lib/retail-sale";
import { billPaymentLines } from "@/lib/retail-whatsapp";
import { WhatsAppBillButton } from "../components/WhatsAppBillButton";
import {
  saleSlipRef,
  saleMethodDisplay,
  type RetailSaleSummaryRow,
} from "@/lib/retail-sales-page";
import type { ProductRow } from "./CounterApp";

/** One bill line as the detail read returns it (stored snapshot). */
interface BillDetailItem {
  id: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  discount_paisa: number;
  /** (194, owner Dec 6) The line's scheme / Default-Discount
   *  saving (stored scheme_discount_paisa) — the Disc column
   *  shows manual + scheme and Total is fully net, exactly like
   *  the printed slip. Absent on pre-194 payloads = 0. */
  scheme_discount_paisa?: number | string | null;
  line_total_paisa: number;
}

/** The detail read (GET /api/retail/sales/[id]) — the stored sale
 *  plus its items and the names the info bar shows. Paisa fields
 *  may arrive as strings from pg numerics; num() coerces. */
interface BillDetail {
  id: string;
  created_at: string;
  counter_no: number;
  status: string;
  payment_method: string;
  split_legs?: { method: string; amountPaisa: number }[] | null;
  payment_status: string | null;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  amount_received_paisa: number | null;
  given_paisa: number | null;
  change_paisa: number | null;
  customer_name: string | null;
  cashier_name: string | null;
  branch_name: string | null;
  /** (WhatsApp bill, owner Dec 8) tenant name for the message
   *  header, customer id for the optional save-number, and the
   *  customer's saved phone (direct wa.me link when present). */
  tenant_name: string | null;
  customer_id: string | null;
  customer_phone: string | null;
  /** Owner/supervisor only — null for a cashier (server gate).
   *  Kept as the API contract; NOT rendered here (owner Nov 29). */
  profit_paisa: number | null;
  /** (Dec 30, 2026) The bill's invoice numbers — the detail
   *  read (SELECT *) already carried them; the header shows
   *  the customer's slip number via saleSlipRef. */
  invoice_no?: number | string | null;
  printed_invoice_no?: number | string | null;
  items: BillDetailItem[];
}

interface BillSearchScreenProps {
  onClose: () => void;
  /** The counter's reprint handler — always a DUPLICATE copy. */
  onReprintSale: (saleId: string) => void;
  /** The counter's loaded catalog — the item picker's source. */
  products: ProductRow[];
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function karachiDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-PK", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function karachiTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-PK", {
    timeZone: "Asia/Karachi",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/* Candela-dense scale (owner Nov 29 ~05:21, live screenshot of
   this popup: "ye search waly poup m font size bht bra kr dia h
   in k andr font size km kro chota kro font size like candela
   look"): the popup previously rode the shared admin classes —
   inputCls/btnCls carry .field-inset/.btn-primary, which the
   retail shell inflates to 48px tall at 14px, and the title was
   text-2xl. Everything here is now local and small: 11px
   labels, 12px fields/rows, 28px field height (inline style,
   the Classic entry pattern — it beats any shell min-height),
   compact buttons. The shared ui.tsx classes stay untouched
   for every other screen. */
const labelCls = "text-[11px] font-semibold uppercase tracking-wide text-faint";
const fieldCls =
  "mt-0.5 w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";
const fieldStyle = { height: 28, minHeight: 28, paddingTop: 0, paddingBottom: 0 } as const;
const btnCompactCls =
  "rounded-[5px] bg-grad-primary px-3 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100";
const btnGhostCompactCls =
  "rounded-[5px] border border-line bg-panel px-3 py-1.5 text-xs font-semibold text-ink2 shadow-sm transition duration-200 hover:bg-raised hover:text-ink active:scale-[0.98] disabled:opacity-40";
const thCls =
  "px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint";
const thNumCls = `${thCls} text-right`;
const tdCls = "px-2 py-1 text-xs text-ink2";
const tdNumCls = `${tdCls} tnum text-right`;

export function BillSearchScreen({
  onClose,
  onReprintSale,
  products,
}: BillSearchScreenProps) {
  const today = todayInKarachi();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [txn, setTxn] = useState("");
  const [itemId, setItemId] = useState("");
  const [itemName, setItemName] = useState("");
  const [rows, setRows] = useState<RetailSaleSummaryRow[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [detail, setDetail] = useState<BillDetail | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printNote, setPrintNote] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const txnRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const loadDetail = useCallback(async (saleId: string) => {
    setDetailBusy(true);
    try {
      const res = await fetch(`/api/retail/sales/${saleId}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sale) {
        setDetail(null);
        setError(data.error ?? "That bill could not be loaded.");
        return;
      }
      setError(null);
      setDetail(data.sale as BillDetail);
    } catch {
      setDetail(null);
      setError("That bill could not be loaded. Check the connection.");
    } finally {
      setDetailBusy(false);
    }
  }, []);

  const runSearch = useCallback(async () => {
    if (fromDate && toDate && fromDate > toDate) {
      setError("From date must be on or before To date.");
      return;
    }
    setListBusy(true);
    setError(null);
    setPrintNote(null);
    try {
      const params = new URLSearchParams({ summary: "1", limit: "200" });
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      if (txn.trim()) params.set("txn", txn.trim());
      if (itemId.trim()) params.set("itemId", itemId.trim());
      if (itemName.trim()) params.set("itemName", itemName.trim());
      const res = await fetch(`/api/retail/sales?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRows([]);
        setSelectedIdx(-1);
        setDetail(null);
        setError(data.error ?? "The bill search failed.");
        return;
      }
      const found = (data.sales ?? []) as RetailSaleSummaryRow[];
      setRows(found);
      if (found.length > 0) {
        setSelectedIdx(0);
        void loadDetail(found[0].id);
      } else {
        setSelectedIdx(-1);
        setDetail(null);
      }
    } catch {
      setRows([]);
      setSelectedIdx(-1);
      setDetail(null);
      setError("The bill search failed. Check the connection.");
    } finally {
      setListBusy(false);
    }
  }, [fromDate, toDate, txn, itemId, itemName, loadDetail]);

  // Open on today's bills, transaction field focused — the
  // cashier can type an ID and hit Enter straight away.
  useEffect(() => {
    void runSearch();
    txnRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Candela-style bill selection (owner Nov 29 ~05:37: "bill
  // slect ho like in candela fuintionality"): Up/Down arrows move
  // the selection through the Bills list and the detail follows,
  // exactly like a desktop grid. Arrows are ignored while the
  // item picker is open and inside date fields / textareas /
  // selects (their own caret/segment behaviour wins); in the
  // plain text filters Up/Down only move the caret, so the grid
  // takes them — the cashier can search, then arrow straight to
  // the bill without touching the mouse. Enter is unchanged:
  // in a filter it runs the search; it never prints or mutates.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (pickerOpen || rows.length === 0) return;
      const t = e.target as HTMLElement | null;
      if (t) {
        const tag = t.tagName;
        if (tag === "TEXTAREA" || tag === "SELECT") return;
        if (tag === "INPUT" && (t as HTMLInputElement).type === "date") return;
      }
      e.preventDefault();
      const next =
        e.key === "ArrowDown"
          ? Math.min(selectedIdx + 1, rows.length - 1)
          : Math.max(selectedIdx - 1, 0);
      if (next !== selectedIdx) selectRow(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // selectRow is re-created per render; rows/selectedIdx are
    // the state it reads, so they are the real deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, selectedIdx, pickerOpen]);

  // Keep the selected bill visible while arrowing through a
  // long list (the list scrolls inside its own box).
  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  const selectRow = (idx: number) => {
    if (idx < 0 || idx >= rows.length) return;
    setSelectedIdx(idx);
    setPrintNote(null);
    void loadDetail(rows[idx].id);
  };

  const clearItemFilter = () => {
    setItemId("");
    setItemName("");
    setPickerOpen(false);
  };

  const itemMatches = useMemo(() => {
    const q = itemName.trim().toLowerCase();
    if (q.length < 2) return [];
    return filterRetailProductSearch(products, q).slice(0, 8);
  }, [itemName, products]);

  const cashPaid = detail
    ? num(detail.amount_received_paisa ?? detail.given_paisa ?? 0)
    : 0;
  const balance = detail
    ? detail.change_paisa !== null && detail.change_paisa !== undefined
      ? num(detail.change_paisa)
      : Math.max(cashPaid - num(detail.total_paisa), 0)
    : 0;
  const onEnterSearch = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void runSearch();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Searching and printing"
    >
      <div className="my-4 w-[min(1100px,96vw)] rounded-[5px] border border-line bg-panel p-4 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">
              Searching and Printing
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Find a past bill by date, transaction ID or item — view
              its lines and totals, step with Back / Next, and reprint
              it (always a DUPLICATE copy).
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close bill search" />
        </div>

        {/* Search panel */}
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
          <label className="block">
            <span className={labelCls}>From</span>
            <input
              className={fieldCls}
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              onKeyDown={onEnterSearch}
              style={fieldStyle}
              aria-label="From date"
            />
          </label>
          <label className="block">
            <span className={labelCls}>To</span>
            <input
              className={fieldCls}
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              onKeyDown={onEnterSearch}
              style={fieldStyle}
              aria-label="To date"
            />
          </label>
          <label className="block">
            <span className={labelCls}>Transaction ID</span>
            <input
              ref={txnRef}
              className={fieldCls}
              type="text"
              placeholder="Enter transaction ID"
              value={txn}
              onChange={(e) => setTxn(e.target.value)}
              onKeyDown={onEnterSearch}
              style={fieldStyle}
              aria-label="Transaction ID to search"
            />
          </label>
          <label className="block">
            <span className={labelCls}>Item ID</span>
            <input
              className={fieldCls}
              type="text"
              placeholder="SKU or barcode"
              value={itemId}
              onChange={(e) => setItemId(e.target.value)}
              onKeyDown={onEnterSearch}
              style={fieldStyle}
              aria-label="Item ID filter"
            />
          </label>
          <label className="relative block">
            <span className={labelCls}>Item Name</span>
            <input
              className={fieldCls}
              type="text"
              placeholder="Item name"
              value={itemName}
              onChange={(e) => {
                setItemName(e.target.value);
                setPickerOpen(true);
              }}
              onFocus={() => setPickerOpen(true)}
              onBlur={() => window.setTimeout(() => setPickerOpen(false), 150)}
              onKeyDown={onEnterSearch}
              style={fieldStyle}
              aria-label="Item name filter"
            />
            {pickerOpen && itemMatches.length > 0 && (
              <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-[5px] border border-line bg-panel shadow-xl">
                {itemMatches.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs text-ink2 transition hover:bg-raised hover:text-ink"
                      onClick={() => {
                        setItemName(p.name);
                        setItemId(p.sku);
                        setPickerOpen(false);
                      }}
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="tnum shrink-0 text-[11px] text-faint">
                        {p.sku}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </label>
          <div className="flex items-end gap-2">
            <button
              type="button"
              className={`${btnCompactCls} flex-1`}
              disabled={listBusy}
              onClick={() => void runSearch()}
            >
              {listBusy ? "Searching…" : "Search"}
            </button>
            <button
              type="button"
              className={btnGhostCompactCls}
              onClick={clearItemFilter}
              title="Clear the item filter"
            >
              Clear
            </button>
          </div>
        </div>

        {error && (
          <p className="mt-3 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-300/70 transition hover:bg-red-500/10 hover:text-red-300"
            >
              ×
            </button>
          </p>
        )}

        {/* Bill list + detail */}
        <div className="mt-3 grid gap-3 lg:grid-cols-[320px_1fr]">
          {/* Matching bills */}
          <div className="rounded-[5px] border border-line">
            <div className="border-b border-line px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">
              Bills{rows.length > 0 ? ` (${rows.length})` : ""}
            </div>
            <ul ref={listRef} className="max-h-[420px] overflow-y-auto">
              {rows.map((r, i) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition ${
                      i === selectedIdx
                        ? "bg-emerald-500/20 text-ink shadow-[inset_3px_0_0_0_rgb(16,185,129)]"
                        : "text-ink2 hover:bg-raised/60 hover:text-ink"
                    }`}
                    onClick={() => selectRow(i)}
                    aria-pressed={i === selectedIdx}
                  >
                    <span className="min-w-0">
                      <span className="tnum font-semibold">
                        {saleSlipRef(r)}
                      </span>{" "}
                      <span className="text-faint">
                        · Counter {r.counter_no ?? "—"} ·{" "}
                        {karachiTime(r.created_at)}
                      </span>
                      <span className="block truncate text-[11px] text-muted">
                        {r.customer_name ?? "Walk-in"} · {r.item_count}{" "}
                        item(s)
                        {r.status === "void" ? " · VOID" : ""}
                      </span>
                    </span>
                    <span className="tnum shrink-0 font-semibold">
                      {formatPaisa(r.total_paisa)}
                    </span>
                  </button>
                </li>
              ))}
              {rows.length === 0 && !listBusy && (
                <li className="px-3 py-3 text-xs text-muted">
                  No bills match this search.
                </li>
              )}
              {listBusy && (
                <li className="px-3 py-3 text-xs text-muted">Searching…</li>
              )}
            </ul>
          </div>

          {/* Selected bill */}
          <div className="min-w-0 rounded-[5px] border border-line">
            {detail === null ? (
              <p className="px-4 py-6 text-center text-xs text-muted">
                {detailBusy
                  ? "Loading bill…"
                  : "Select a bill to see its details."}
              </p>
            ) : (
              <>
                {/* Info bar */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-b border-line px-3 py-2 text-xs md:grid-cols-4">
                  <span>
                    <span className={labelCls}>Date</span>
                    <span className="block font-semibold text-ink">
                      {karachiDate(detail.created_at)}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>Time</span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {karachiTime(detail.created_at)}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>User</span>
                    <span className="block truncate font-semibold text-ink">
                      {detail.cashier_name ?? "—"}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>POS Name</span>
                    <span className="block truncate font-semibold text-ink">
                      {detail.branch_name
                        ? `${detail.branch_name} · Counter ${detail.counter_no}`
                        : `Counter ${detail.counter_no}`}
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 px-3 pt-1.5 text-xs text-muted">
                  <span className="tnum font-semibold text-ink">
                    Bill {saleSlipRef(detail)}
                  </span>
                  <span>· {detail.customer_name ?? "Walk-in"}</span>
                  <span>· {saleMethodDisplay(detail.payment_method, detail.split_legs, formatPaisa)}</span>
                  {detail.status === "void" && (
                    <span className="rounded-[5px] bg-red-500/15 px-1.5 py-0.5 text-[11px] font-bold text-red-300">
                      VOID
                    </span>
                  )}
                  {detail.payment_status === "unpaid" && (
                    <span className="rounded-[5px] bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-300">
                      UNPAID
                    </span>
                  )}
                  {detail.payment_status === "partial" && (
                    <span className="rounded-[5px] bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-300">
                      PARTIAL
                    </span>
                  )}
                </div>

                {/* Lines */}
                <div className="max-h-[300px] overflow-y-auto px-1 py-1">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-line">
                        <th className={thCls}>Sr#</th>
                        <th className={thCls}>Item Name</th>
                        <th className={thNumCls}>Price</th>
                        <th className={thNumCls}>Qty</th>
                        <th className={thNumCls}>Disc</th>
                        <th className={thNumCls}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.items.map((it, i) => (
                        <tr key={it.id} className="border-b border-line/50">
                          <td className={`${tdCls} tnum`}>{i + 1}</td>
                          <td className={tdCls}>
                            {it.product_name}
                            {slipUnitSuffix(it.product_name, it.unit_name) ? (
                              <span className="text-faint">
                                {slipUnitSuffix(it.product_name, it.unit_name)}
                              </span>
                            ) : null}
                          </td>
                          <td className={tdNumCls}>
                            {formatPaisa(num(it.unit_price_paisa))}
                          </td>
                          <td className={tdNumCls}>
                            {formatBillQty(num(it.qty))}
                          </td>
                          <td className={tdNumCls}>
                            {formatPaisa(
                              num(it.discount_paisa) +
                                num(it.scheme_discount_paisa),
                            )}
                          </td>
                          <td className={`${tdNumCls} font-semibold text-ink`}>
                            {formatPaisa(
                              num(it.line_total_paisa) -
                                num(it.scheme_discount_paisa),
                            )}
                          </td>
                        </tr>
                      ))}
                      {detail.items.length === 0 && (
                        <tr>
                          <td className={tdCls} colSpan={6}>
                            This bill has no lines.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Totals bar */}
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-line px-3 py-2 md:grid-cols-3 xl:grid-cols-6">
                  <span>
                    <span className={labelCls}>Gross Total</span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(num(detail.subtotal_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>Discount</span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(num(detail.discount_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>Net Total</span>
                    <span className="tnum block text-sm font-bold text-ink">
                      {formatPaisa(num(detail.total_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>Cash Paid</span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(cashPaid)}
                    </span>
                  </span>
                  <span>
                    <span className={labelCls}>Balance</span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(balance)}
                    </span>
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Action bar */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnGhostCompactCls}
            disabled={selectedIdx <= 0}
            onClick={() => selectRow(selectedIdx - 1)}
            title="Newer bill"
          >
            Back
          </button>
          <button
            type="button"
            className={btnGhostCompactCls}
            disabled={selectedIdx < 0 || selectedIdx >= rows.length - 1}
            onClick={() => selectRow(selectedIdx + 1)}
            title="Older bill"
          >
            Next
          </button>
          <span className="tnum text-xs text-muted">
            {rows.length > 0
              ? `Bill ${selectedIdx + 1} of ${rows.length}`
              : "No bills"}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            className={btnGhostCompactCls}
            disabled={detail === null || detailBusy}
            onClick={() => {
              if (detail) void loadDetail(detail.id);
            }}
            title="Reload this bill's details"
          >
            View
          </button>
          <button
            type="button"
            className={btnCompactCls}
            disabled={detail === null}
            onClick={() => {
              if (!detail) return;
              onReprintSale(detail.id);
              setPrintNote(
                `Reprint sent for bill ${saleSlipRef(detail)} — DUPLICATE copy.`,
              );
            }}
            title="Reprint this bill (always a DUPLICATE copy)"
          >
            Print
          </button>
          {/* (WhatsApp bill, owner Dec 8) One-click bill share —
              wa.me only, the cashier sends it himself. Hidden for
              void bills: no bill to send. */}
          {detail !== null && detail.status !== "void" && (
            <WhatsAppBillButton
              shopName={detail.tenant_name}
              billRef={saleSlipRef(detail)}
              dateLabel={`${karachiDate(detail.created_at)}, ${karachiTime(detail.created_at)}`}
              customerName={detail.customer_name}
              customerId={detail.customer_id}
              customerPhone={detail.customer_phone}
              lines={detail.items.map((it) => ({
                name: it.product_name,
                qty: num(it.qty),
                lineTotalPaisa:
                  num(it.line_total_paisa) - num(it.scheme_discount_paisa),
              }))}
              totalPaisa={num(detail.total_paisa)}
              paymentLines={billPaymentLines({
                paymentMethod: detail.payment_method,
                splitLegs: detail.split_legs,
                totalPaisa: num(detail.total_paisa),
                cashPaidPaisa: cashPaid,
                balancePaisa: balance,
              })}
              className={btnGhostCompactCls}
            />
          )}
          <button type="button" className={btnGhostCompactCls} onClick={onClose}>
            Close
          </button>
        </div>
        {printNote && (
          <p className="mt-2 text-xs text-emerald-300">{printNote}</p>
        )}
      </div>
    </div>
  );
}
