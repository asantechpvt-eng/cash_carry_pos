"use client";

// Easy day close (owner Dec 3 ~18:40-18:42): "day close ko thora
// or easy bnao", "dayclose ka abe kuch clear smj ni aa raha k day
// close kasy krna", "D.Close ka button ap classic m b lga do
// popup m ay ... or my today ka b".
//
// One plain summary used in three places: the Day Close page,
// the Classic/Cards "Day Close" popup (with the 1-2-3 steps) and
// the "My Today" popup (view-only). Top→bottom, no mental
// arithmetic, zero lines hidden, ONE final line: "Cash you
// should have". The steps card says exactly how to close:
//   1) Count the cash in the drawer
//   2) Write the counted cash here
//   3) Press the Day Close button
// and after closing shows "Day closed ✓" with the difference in
// plain words (Short / Extra / matches).

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { cashDifference } from "@/lib/retail-day-close-easy";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  Card,
  btnCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  useEscapeClose,
} from "../../components/ui";

export interface EasyBucket {
  bills: number;
  gross_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  cash_paisa: number;
  card_paisa: number;
  credit_paisa: number;
  split_paisa: number;
  jazzcash_paisa: number;
  easypaisa_paisa: number;
  bank_transfer_paisa: number;
  cash_on_delivery_paisa: number;
  voids_count: number;
  voids_paisa: number;
  returns_count: number;
  returns_paisa: number;
}

export interface EasyCount {
  counter_no: number;
  counted_cash_paisa: number;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  float_paisa: number;
  counted_by_name: string | null;
}

export interface EasyBlock {
  expenses_paisa: number;
  expenses_count: number;
  money_received_paisa: number;
  money_received_count: number;
  float_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  cash_you_should_have_paisa: number;
  blind_close_enabled: boolean;
  counts: EasyCount[];
}

function Row({
  label,
  value,
  strong,
  red,
  sub,
}: {
  label: string;
  value: string;
  strong?: boolean;
  red?: boolean;
  sub?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className={`text-sm ${strong ? "font-semibold text-ink" : "text-ink2"}`}>
        {label}
        {sub ? <span className="block text-xs font-normal text-muted">{sub}</span> : null}
      </span>
      <span
        className={`text-base tabular-nums ${strong ? "font-bold text-ink" : "font-semibold text-ink"} ${red ? "text-red-500" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <p className="mt-4 border-b border-line pb-1 text-xs font-bold uppercase tracking-wide text-muted first:mt-0">
      {children}
    </p>
  );
}

/** The plain today summary — view only. Zero lines hidden. When
 * blind close is on, the drawer lines (float / safe drops / Cash
 * you should have) stay hidden: the cashier must count without
 * seeing the expected figure (the blind property). */
export function EasySummary({
  bucket,
  easy,
}: {
  bucket: EasyBucket;
  easy: EasyBlock;
}) {
  const blind = easy.blind_close_enabled;
  const paidLines: Array<{ label: string; paisa: number }> = [
    { label: "Cash", paisa: bucket.cash_paisa },
    { label: "Card", paisa: bucket.card_paisa },
    { label: "Bank Transfer", paisa: bucket.bank_transfer_paisa },
    { label: "JazzCash", paisa: bucket.jazzcash_paisa },
    { label: "EasyPaisa", paisa: bucket.easypaisa_paisa },
    { label: "Cash on Delivery", paisa: bucket.cash_on_delivery_paisa },
    { label: "Credit given", paisa: bucket.credit_paisa },
    { label: "Split bills", paisa: bucket.split_paisa },
  ].filter((l) => l.paisa !== 0);

  return (
    <div>
      <SectionTitle>Today&apos;s Sale</SectionTitle>
      <div className="flex items-baseline justify-between gap-4 py-2">
        <span className="text-sm text-ink2">
          Total sale
          <span className="block text-xs text-muted">
            {bucket.bills} bill{bucket.bills === 1 ? "" : "s"}
            {bucket.discount_paisa > 0
              ? ` · Discount given ${formatPaisa(bucket.discount_paisa)}`
              : ""}
          </span>
        </span>
        <span className="text-2xl font-bold tabular-nums text-ink">
          {formatPaisa(bucket.total_paisa)}
        </span>
      </div>

      {paidLines.length > 0 && (
        <>
          <SectionTitle>How the sale was paid</SectionTitle>
          {paidLines.map((l) => (
            <Row key={l.label} label={l.label} value={formatPaisa(l.paisa)} />
          ))}
        </>
      )}

      {bucket.returns_count > 0 && (
        <>
          <SectionTitle>Returns</SectionTitle>
          <Row
            label={`Items returned (${bucket.returns_count})`}
            value={formatPaisa(bucket.returns_paisa)}
            red
          />
        </>
      )}

      {easy.money_received_paisa > 0 && (
        <>
          <SectionTitle>Money received</SectionTitle>
          <Row
            label="Customer payments received"
            value={formatPaisa(easy.money_received_paisa)}
          />
        </>
      )}

      {easy.expenses_paisa > 0 && (
        <>
          <SectionTitle>Expenses</SectionTitle>
          <Row label="Expenses today" value={formatPaisa(easy.expenses_paisa)} />
        </>
      )}

      {bucket.voids_count > 0 && (
        <>
          <SectionTitle>Cancelled bills</SectionTitle>
          <Row
            label={`Void bills (${bucket.voids_count})`}
            value={formatPaisa(bucket.voids_paisa)}
            red
          />
        </>
      )}

      {!blind && (
        <>
          <SectionTitle>Cash in drawer</SectionTitle>
          {easy.float_paisa > 0 && (
            <Row label="Opening float" value={formatPaisa(easy.float_paisa)} />
          )}
          <Row label="Cash sale" value={formatPaisa(bucket.cash_paisa)} />
          {easy.money_received_paisa > 0 && (
            <Row
              label="Money received from customers"
              value={formatPaisa(easy.money_received_paisa)}
            />
          )}
          {easy.expenses_paisa > 0 && (
            <Row label="Less: Expenses" value={`− ${formatPaisa(easy.expenses_paisa)}`} />
          )}
          {easy.safe_drops_paisa > 0 && (
            <Row label="Less: Safe drops" value={`− ${formatPaisa(easy.safe_drops_paisa)}`} />
          )}
          {easy.bank_deposits_paisa > 0 && (
            <Row
              label="Bank deposit today"
              value={formatPaisa(easy.bank_deposits_paisa)}
              sub="Already taken to the bank — not counted in the drawer"
            />
          )}
          <div className="mt-2 flex items-baseline justify-between gap-4 rounded-xl bg-emerald-500/10 px-4 py-3">
            <span className="text-base font-bold text-ink">Cash you should have</span>
            <span className="text-2xl font-bold tabular-nums text-emerald-600">
              {formatPaisa(easy.cash_you_should_have_paisa)}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function DifferenceLine({ countedPaisa, shouldHavePaisa }: { countedPaisa: number; shouldHavePaisa: number }) {
  const diff = cashDifference(countedPaisa, shouldHavePaisa);
  if (diff.kind === "match") {
    return (
      <p className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-base font-semibold text-emerald-600">
        Cash matches ✓ — counted cash is exactly right.
      </p>
    );
  }
  if (diff.kind === "short") {
    return (
      <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-base font-semibold text-red-500">
        Cash is SHORT by {formatPaisa(diff.diffPaisa)} — counted cash is less than it should be.
      </p>
    );
  }
  return (
    <p className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-base font-semibold text-amber-600">
      Cash is EXTRA by {formatPaisa(diff.diffPaisa)} — counted cash is more than it should be.
    </p>
  );
}

/**
 * The 1-2-3 close card. Non-blind shops close through
 * POST /api/retail/day-close/close (expected = "Cash you should
 * have"); blind shops keep the existing blind submit
 * (cash-counts POST) — same record, same reveal, unchanged.
 */
export function DayCloseSteps({
  date,
  branchId,
  counters,
  easy,
  onClosed,
}: {
  date: string;
  /** Branch id or "all" (page picker value). */
  branchId: string;
  /** Counter numbers with activity today (for the selector). */
  counters: number[];
  easy: EasyBlock;
  onClosed?: () => void;
}) {
  const blind = easy.blind_close_enabled;
  const [counterNo, setCounterNo] = useState<number>(counters[0] ?? 1);
  const [countedRs, setCountedRs] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [closedNow, setClosedNow] = useState<EasyCount | null>(null);
  const [again, setAgain] = useState(false);

  useEffect(() => {
    if (counters.length > 0 && !counters.includes(counterNo)) {
      setCounterNo(counters[0]);
    }
  }, [counters, counterNo]);

  const existingClose = useMemo(
    () => easy.counts.find((c) => c.counter_no === counterNo) ?? null,
    [easy.counts, counterNo],
  );
  const showClosed = (closedNow ?? existingClose) && !again;
  const countedPaisa = countedRs.trim() === "" ? null : rupeesToPaisa(countedRs);

  async function closeDay() {
    setErr(null);
    if (countedPaisa === null || countedPaisa < 0) {
      setErr("First count the cash in the drawer, then write the amount here.");
      return;
    }
    setBusy(true);
    try {
      const body = {
        businessDate: date,
        counterNo,
        ...(branchId !== "all" ? { branchId } : {}),
        countedCashPaisa: countedPaisa,
      };
      const res = blind
        ? await apiPost<{ count: EasyCount }>("/api/retail/day-close/cash-counts", body)
        : await apiPost<{ count: EasyCount }>("/api/retail/day-close/close", body);
      setClosedNow(res.count);
      setAgain(false);
      setCountedRs("");
      onClosed?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The day could not be closed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const closed = closedNow ?? existingClose;

  return (
    <Card title="Close the Day">
      {showClosed && closed ? (
        <div>
          <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-lg font-bold text-emerald-600">
            Day closed ✓ — Counter {closed.counter_no}
            {closed.counted_by_name ? ` · closed by ${closed.counted_by_name}` : ""}
          </p>
          <div className="mt-3">
            <Row label="Cash counted" value={formatPaisa(closed.counted_cash_paisa)} strong />
            {closed.expected_cash_paisa !== null && (
              <Row label="Cash you should have" value={formatPaisa(closed.expected_cash_paisa)} />
            )}
          </div>
          {closed.expected_cash_paisa !== null && (
            <DifferenceLine
              countedPaisa={closed.counted_cash_paisa}
              shouldHavePaisa={closed.expected_cash_paisa}
            />
          )}
          <button
            type="button"
            className={`${btnGhostCls} mt-4`}
            onClick={() => {
              setAgain(true);
              setClosedNow(null);
            }}
          >
            Count again
          </button>
        </div>
      ) : (
        <div>
          <ol className="flex flex-col gap-4">
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">1</span>
              <p className="pt-0.5 text-base text-ink">
                <strong>Count the cash</strong> in the drawer.
              </p>
            </li>
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">2</span>
              <div
                className="flex flex-wrap items-end gap-3"
                onKeyDown={(e) => handleEnterToNextField(e, () => {})}
              >
                <label className="text-sm text-muted">
                  <strong className="text-ink">Write the counted cash here</strong> (Rs)
                  <input
                    className={inputCls}
                    type="text"
                    inputMode="decimal"
                    placeholder="Count the drawer"
                    value={countedRs}
                    onChange={(e) => setCountedRs(e.target.value)}
                    aria-label="Counted cash in rupees"
                  />
                </label>
                {counters.length > 1 && (
                  <label className="text-sm text-muted">
                    Counter
                    <select
                      className={inputCls}
                      value={counterNo}
                      onChange={(e) => setCounterNo(Number(e.target.value) || 1)}
                      aria-label="Counter number"
                    >
                      {counters.map((n) => (
                        <option key={n} value={n}>Counter {n}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </li>
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">3</span>
              <div>
                <button
                  type="button"
                  className={btnCls}
                  disabled={busy}
                  onClick={() => void closeDay()}
                >
                  {busy ? "Closing…" : "Day Close"}
                </button>
                <p className="mt-1 text-sm text-muted">Press this button — the day will close.</p>
              </div>
            </li>
          </ol>
          {!blind && countedPaisa !== null && countedPaisa >= 0 && (
            <DifferenceLine
              countedPaisa={countedPaisa}
              shouldHavePaisa={easy.cash_you_should_have_paisa}
            />
          )}
          {err && (
            <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
              {err}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

interface DayCloseFetch {
  date: string;
  consolidated: EasyBucket;
  easy: EasyBlock;
  counters: Array<{ counter_no: number }>;
}

function todayInTenantTz(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Counter popup (Classic + Cards): "Day Close" opens the easy
 * summary + 1-2-3 steps, completable inside the popup; "My
 * Today" opens the same summary view-only. The bill underneath
 * is untouched — the popup only reads (and, for Day Close,
 * records the count).
 */
export function DayClosePopup({
  mode,
  counterNo,
  branchId,
  onClose,
}: {
  mode: "close" | "today";
  counterNo: number;
  branchId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<DayCloseFetch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const date = todayInTenantTz();

  // Esc closes the popup (owner Dec 6).
  useEscapeClose(true, onClose);

  const load = useCallback(async () => {
    try {
      // Day-level figures, exactly like the Day Close page's
      // "All" view — NOT branch-scoped. A branch-scoped fetch
      // excludes manual (bill-less) return refunds (they carry
      // no branch), so the popup's "Cash you should have" would
      // differ from the page's and from the stored close. One
      // figure everywhere is the whole point of this screen;
      // the page remains the branch-accurate path.
      const query = new URLSearchParams({ date });
      const res = await apiGet<DayCloseFetch>(`/api/retail/day-close?${query.toString()}`);
      setData(res);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load today's figures.");
    }
  }, [date]);
  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch today's figures in place.
  useRetailRefresh(() => load());

  const counters = useMemo(() => {
    const fromData = (data?.counters ?? []).map((c) => c.counter_no);
    return fromData.length > 0 ? fromData : [counterNo];
  }, [data, counterNo]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "close" ? "Day Close" : "My Today"}
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">
            {mode === "close" ? "Day Close" : "My Today"}
          </h2>
          <DialogCloseButton
            onClose={onClose}
            label={mode === "close" ? "Close day close" : "Close my today"}
          />
        </div>
        {error && (
          <p className="rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-sm text-muted">Loading today&apos;s figures…</p>}
        {data && (
          <div className="flex flex-col gap-4">
            {mode === "close" && (
              <DayCloseSteps
                date={date}
                branchId="all"
                counters={counters}
                easy={data.easy}
                onClosed={() => void load()}
              />
            )}
            <Card title="Today's Summary">
              <EasySummary bucket={data.consolidated} easy={data.easy} />
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
