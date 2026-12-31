// Recent Bills (owner order Nov 29 ~05:34: "recent bill ka
// popup b bnana h jaha hmary recent orders hon gy jasy kkr m
// bnay hn") — today's bills, latest first, as a centred popup
// over the counter (the URL stays on /retail/counter and the
// open bill underneath is untouched). KKR's recent-orders
// pattern, Candela-consistent small dense look (the Nov 29
// popup sweep). Data: the existing summary read
// (GET /api/retail/sales?summary=1, today, latest 50) — no new
// API, no migration. Row actions reuse the counter's existing
// surfaces: View loads the stored detail
// (GET /api/retail/sales/[id]), Print is the DUPLICATE reprint
// path, Return opens the line-level return form, Void opens
// the Return panel's void form (reason + supervisor password).
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { DialogCloseButton } from "../../components/ui";
import { formatBillQty } from "@/lib/retail-bill";
import { slipUnitSuffix } from "@/lib/retail-barcodes";
import { todayInKarachi } from "@/lib/retail-sale";
import { billPaymentLines } from "@/lib/retail-whatsapp";
import { WhatsAppBillButton } from "../components/WhatsAppBillButton";
import { OriginTag } from "../components/OriginTag";
import {
  saleBillRef,
  saleMethodDisplay,
  salePaidPending,
  type RetailSaleSummaryRow,
} from "@/lib/retail-sales-page";

/** One bill line as the detail read returns it (stored snapshot). */
interface RecentBillItem {
  id: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  line_total_paisa: number;
  /** (194, owner Dec 6) The line's manual discount (stored
   *  discount_paisa) and its scheme / Default-Discount saving
   *  (stored scheme_discount_paisa) — the detail shows their sum
   *  as the line's DISC and the fully-net line total, exactly
   *  like the printed slip. Absent on pre-194 payloads = 0. */
  discount_paisa?: number | string | null;
  scheme_discount_paisa?: number | string | null;
}

/** The detail read (GET /api/retail/sales/[id]) — only the fields
 *  this popup renders. Paisa fields may arrive as strings from
 *  pg numerics; num() coerces. */
interface RecentBillDetail {
  id: string;
  created_at: string;
  counter_no: number;
  status: string;
  payment_method: string;
  split_legs?: { method: string; amountPaisa: number }[] | null;
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  amount_received_paisa: number | null;
  given_paisa: number | null;
  change_paisa: number | null;
  customer_name: string | null;
  /** (WhatsApp bill, owner Dec 8) tenant name for the message
   *  header, customer id for the optional save-number, and the
   *  customer's saved phone (direct wa.me link when present). */
  tenant_name: string | null;
  customer_id: string | null;
  customer_phone: string | null;
  /** (Owner Dec 24, 2026) Bill origin — "live" | "offline"
   *  (invoice_series, SELECT * read carries it). */
  invoice_series?: string | null;
  items: RecentBillItem[];
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function karachiTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-PK", {
    timeZone: "Asia/Karachi",
    hour: "numeric",
    minute: "2-digit",
  });
}

function karachiDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-PK", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

/** Plain status for a recent-bill row, from the stored fields
 *  (the same paid/pending split the sales page uses). */
function recentStatus(row: RetailSaleSummaryRow): {
  label: string;
  cls: string;
} {
  if (row.status === "void") {
    return { label: "Void", cls: "bg-red-500/15 text-red-300" };
  }
  const returned = num(row.returned_paisa);
  if (returned > 0 && returned >= num(row.total_paisa)) {
    return { label: "Returned", cls: "bg-sky-500/15 text-sky-300" };
  }
  if (returned > 0) {
    return { label: "Part Returned", cls: "bg-sky-500/15 text-sky-300" };
  }
  const { pending_paisa } = salePaidPending(row);
  if (pending_paisa > 0) {
    return { label: "Unpaid", cls: "bg-amber-500/15 text-amber-300" };
  }
  return { label: "Paid", cls: "bg-emerald-500/15 text-emerald-300" };
}

const fieldCls =
  "w-full rounded-[5px] border border-line bg-inset px-2 text-xs text-ink placeholder:text-faint outline-none transition hover:border-line2 field-focus focus:ring-2";
const fieldStyle = {
  height: 28,
  minHeight: 28,
  paddingTop: 0,
  paddingBottom: 0,
} as const;
const rowBtn =
  "rounded-[5px] border border-line bg-panel px-1.5 py-0.5 text-xs font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 min-h-7";

export function RecentBillsScreen(props: {
  /** Per-user ticks (Dec 21): Return / Add to bill / Return
   *  without a bill hide without the returns tick, Void hides
   *  without void_bill. Absent = allowed (older callers);
   *  CounterApp/Classic always pass the fail-closed verdict. */
  canReturn?: boolean;
  canVoid?: boolean;
  onClose: () => void;
  /** The counter's reprint handler — always a DUPLICATE copy. */
  onReprintSale: (saleId: string) => void;
  /** (Dec 12, 2026) A4 Sales Invoice (Nimbus-style): open the
   *  bill's A4 preview modal. Optional — absent hides the button. */
  onA4Sale?: (saleId: string) => void;
  /** Opens the line-level return form for this bill. */
  onReturnSale: (sale: RetailSaleSummaryRow) => void;
  /** (189, Candela completion T6) Opens the same form in mixed
   *  mode: the picked lines join the open bill as return lines
   *  instead of a standalone return. Optional — absent hides
   *  the button. */
  onAddReturnToBill?: (sale: RetailSaleSummaryRow) => void;
  /** (192) Opens the manual (bill-less) return form — the
   *  "Return without a bill" button. Optional — absent hides
   *  the button. */
  onOpenManualReturn?: () => void;
  /** Opens the Return panel's void form for this bill. */
  onVoidSale: (sale: RetailSaleSummaryRow) => void;
}) {
  const { onClose } = props;
  const [rows, setRows] = useState<RetailSaleSummaryRow[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(-1);
  const [detail, setDetail] = useState<RecentBillDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const listRef = useRef<HTMLUListElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);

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
      setDetail(data.sale as RecentBillDetail);
    } catch {
      setDetail(null);
      setError("That bill could not be loaded. Check the connection.");
    } finally {
      setDetailBusy(false);
    }
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const today = todayInKarachi();
      const res = await fetch(
        `/api/retail/sales?summary=1&from=${today}&to=${today}&limit=50`,
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRows([]);
        setSelectedIdx(-1);
        setDetail(null);
        setError(data.error ?? "Today's bills could not be loaded.");
        return;
      }
      // Latest first, guaranteed here whatever order the API
      // returns (the popup's whole point is the newest bill on
      // top, like KKR's recent orders).
      const found = ((data.sales ?? []) as RetailSaleSummaryRow[]).sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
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
      setError("Today's bills could not be loaded. Check the connection.");
    } finally {
      setBusy(false);
    }
  }, [loadDetail]);

  useEffect(() => {
    void load();
    filterRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => {
      const hay = `${saleBillRef(r.id)} ${r.customer_name ?? "walk-in"} ${r.counter_no ?? ""} ${formatPaisa(r.total_paisa)} ${num(r.total_paisa) / 100}`.toLowerCase();
      return hay.includes(q);
    });
  }, [rows, filter]);

  const selectRow = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= filtered.length) return;
      setSelectedIdx(idx);
      void loadDetail(filtered[idx].id);
    },
    [filtered, loadDetail],
  );

  // Same Candela-grid arrows as Bill Search: Up/Down move the
  // selection, the detail follows. Ignored in date fields /
  // textareas / selects (none here except the filter text box,
  // where Up/Down only move the caret).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (filtered.length === 0) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      e.preventDefault();
      const next =
        e.key === "ArrowDown"
          ? Math.min(selectedIdx + 1, filtered.length - 1)
          : Math.max(selectedIdx - 1, 0);
      if (next !== selectedIdx) selectRow(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, selectedIdx, selectRow]);

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  const selected = selectedIdx >= 0 ? filtered[selectedIdx] : undefined;
  const cashPaid = detail
    ? num(detail.amount_received_paisa ?? detail.given_paisa ?? 0)
    : 0;
  const balance = detail
    ? detail.change_paisa !== null && detail.change_paisa !== undefined
      ? num(detail.change_paisa)
      : Math.max(cashPaid - num(detail.total_paisa), 0)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Recent bills"
      onClick={onClose}
    >
      <div
        className="max-h-[85vh] w-[min(860px,94vw)] overflow-y-auto rounded-[5px] border border-line bg-panel p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">Recent Bills</h2>
            <p className="mt-0.5 text-xs text-muted">
              Today&apos;s bills, newest first — view, reprint, return or
              void without leaving the counter.
            </p>
          </div>
          <DialogCloseButton onClose={onClose} label="Close recent bills" />
        </div>

        <div className="mt-3 flex items-center gap-2">
          <input
            ref={filterRef}
            className={fieldCls}
            style={fieldStyle}
            type="text"
            placeholder="Filter by bill #, customer or amount"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelectedIdx(0);
            }}
            aria-label="Filter recent bills"
          />
          <button
            type="button"
            className={`${rowBtn} shrink-0 px-3`}
            disabled={busy}
            onClick={() => void load()}
          >
            {busy ? "Loading…" : "Refresh"}
          </button>
          {props.canReturn !== false && props.onOpenManualReturn && (
            <button
              type="button"
              className={`${rowBtn} shrink-0 px-3`}
              onClick={props.onOpenManualReturn}
              title="Return items without an original bill — add them by search or scan (reason required)"
            >
              Return without a bill
            </button>
          )}
        </div>

        {error && (
          <p
            className="mt-2 flex items-start justify-between gap-2 rounded-[5px] border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200"
            role="alert"
          >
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

        <div className="mt-3 grid gap-3 lg:grid-cols-[340px_1fr]">
          {/* Today's bills, newest first */}
          <div className="rounded-[5px] border border-line">
            <div className="border-b border-line px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">
              Bills{filtered.length > 0 ? ` (${filtered.length})` : ""}
            </div>
            <ul ref={listRef} className="max-h-[420px] overflow-y-auto">
              {filtered.map((r, i) => {
                const st = recentStatus(r);
                return (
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
                          {saleBillRef(r.id)}
                        </span>
                        <OriginTag origin={r.invoice_series} />{" "}
                        <span className="text-faint">
                          · {karachiTime(r.created_at)} · Counter{" "}
                          {r.counter_no ?? "—"}
                        </span>
                        <span className="block truncate text-[11px] text-muted">
                          {r.customer_name ?? "Walk-in"} · {r.item_count}{" "}
                          item(s) · {saleMethodDisplay(r.payment_method, r.split_legs, formatPaisa)}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-0.5">
                        <span className="tnum font-semibold">
                          {formatPaisa(r.total_paisa)}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-px text-[11px] font-bold ${st.cls}`}
                        >
                          {st.label}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {filtered.length === 0 && !busy && (
                <li className="px-3 py-3 text-xs text-muted">
                  {rows.length === 0
                    ? "No bills yet today."
                    : "No bills match that filter."}
                </li>
              )}
              {busy && (
                <li className="px-3 py-3 text-xs text-muted">
                  Loading today&apos;s bills…
                </li>
              )}
            </ul>
          </div>

          {/* Selected bill detail */}
          <div className="rounded-[5px] border border-line p-3">
            {!detail && !detailBusy && (
              <p className="py-6 text-center text-xs text-muted">
                Select a bill to see its lines.
              </p>
            )}
            {detailBusy && (
              <p className="py-6 text-center text-xs text-muted">
                Loading bill…
              </p>
            )}
            {detail && (
              <>
                <p className="text-xs text-ink2">
                  <span className="font-semibold text-ink">
                    Bill {saleBillRef(detail.id)}
                  </span>
                  <OriginTag origin={detail.invoice_series} />{" "}
                  · {karachiTime(detail.created_at)} · Counter{" "}
                  {detail.counter_no} · {detail.customer_name ?? "Walk-in"} ·{" "}
                  {saleMethodDisplay(detail.payment_method, detail.split_legs, formatPaisa)}
                  {detail.status === "void" ? " · VOID" : ""}
                </p>
                <ul className="mt-2 divide-y divide-line">
                  {detail.items.map((it) => {
                    // (194, owner Dec 6) The stored line_total is net
                    // of the manual discount only — the line's DISC
                    // is manual + scheme and the figure on the right
                    // is the fully-net total, exactly like the slip
                    // (a Rs 450 line with a Rs 10 Default Discount
                    // reads Disc Rs 10 → Rs 440, never a bare 450).
                    const schemeDisc = num(it.scheme_discount_paisa);
                    const lineDisc = num(it.discount_paisa) + schemeDisc;
                    const netTotal = num(it.line_total_paisa) - schemeDisc;
                    return (
                      <li
                        key={it.id}
                        className="flex items-baseline justify-between gap-2 py-1 text-xs"
                      >
                        <span className="min-w-0 break-words font-semibold text-ink">
                          {it.product_name}
                          {slipUnitSuffix(it.product_name, it.unit_name)}
                        </span>
                        <span className="shrink-0 text-muted">
                          {formatBillQty(num(it.qty))} ×{" "}
                          {formatPaisa(num(it.unit_price_paisa))}
                          {lineDisc > 0
                            ? ` · Disc ${formatPaisa(lineDisc)}`
                            : ""}
                        </span>
                        <span className="tnum shrink-0 font-bold text-ink">
                          {formatPaisa(netTotal)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-line pt-2 sm:grid-cols-4">
                  <span>
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-faint">
                      Gross Total
                    </span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(num(detail.subtotal_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-faint">
                      Discount
                    </span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(num(detail.discount_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-faint">
                      Net Total
                    </span>
                    <span className="tnum block text-sm font-bold text-ink">
                      {formatPaisa(num(detail.total_paisa))}
                    </span>
                  </span>
                  <span>
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-faint">
                      Cash Paid / Balance
                    </span>
                    <span className="tnum block text-xs font-semibold text-ink">
                      {formatPaisa(cashPaid)} / {formatPaisa(balance)}
                    </span>
                  </span>
                </div>
                {selected && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className={rowBtn}
                      onClick={() => props.onReprintSale(selected.id)}
                    >
                      Print
                    </button>
                    {props.onA4Sale && (
                      <button
                        type="button"
                        className={rowBtn}
                        onClick={() => props.onA4Sale!(selected.id)}
                        title="Preview this bill as an A4 Sales Invoice"
                      >
                        A4 Invoice
                      </button>
                    )}
                    {selected.status !== "void" && (
                      <>
                        {props.canReturn !== false && (
                        <button
                          type="button"
                          className={rowBtn}
                          onClick={() => props.onReturnSale(selected)}
                          title="Return some lines of this bill (reason required)"
                        >
                          Return
                        </button>
                        )}
                        {props.canReturn !== false && props.onAddReturnToBill && (
                          <button
                            type="button"
                            className={rowBtn}
                            onClick={() => props.onAddReturnToBill?.(selected)}
                            title="Add return lines from this bill to the open bill — their value comes off the total"
                          >
                            Add to bill
                          </button>
                        )}
                        {props.canVoid !== false && (
                        <button
                          type="button"
                          className={rowBtn}
                          onClick={() => props.onVoidSale(selected)}
                          title="Void this bill (reason + supervisor password)"
                        >
                          Void
                        </button>
                        )}
                        {/* (WhatsApp bill, owner Dec 8) One-click
                            bill share — wa.me only, the cashier
                            sends it himself. Hidden for void
                            bills: no bill to send. */}
                        <WhatsAppBillButton
                          shopName={detail.tenant_name}
                          billRef={saleBillRef(detail.id)}
                          dateLabel={`${karachiDate(detail.created_at)}, ${karachiTime(detail.created_at)}`}
                          customerName={detail.customer_name}
                          customerId={detail.customer_id}
                          customerPhone={detail.customer_phone}
                          lines={detail.items.map((it) => {
                            const netTotal =
                              num(it.line_total_paisa) -
                              num(it.scheme_discount_paisa);
                            return {
                              name: it.product_name,
                              qty: num(it.qty),
                              lineTotalPaisa: netTotal,
                            };
                          })}
                          totalPaisa={num(detail.total_paisa)}
                          paymentLines={billPaymentLines({
                            paymentMethod: detail.payment_method,
                            splitLegs: detail.split_legs,
                            totalPaisa: num(detail.total_paisa),
                            cashPaidPaisa: cashPaid,
                            balancePaisa: balance,
                          })}
                          className={rowBtn}
                        />
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
