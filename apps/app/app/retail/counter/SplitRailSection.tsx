// Split payment in the side rail (Dec 3, 2026 — owner: "split
// ka popup ni chahye split udr e side cart m set kr k pay kr
// skyn"). The cashier types an amount per tender right in the
// rail; the nonzero tenders are the legs; the legs must sum to
// the NET TOTAL (Remaining reads 0) and the rail's Pay button /
// End completes the bill — no popup anywhere. A Credit leg
// needs an attached customer + the bill's Allowed tick (the
// same gate as the Credit tender) and posts to the khata
// server-side. Shared by Classic and Cards (parity) — the
// parent (CounterApp) owns the amounts; this component only
// renders the fields and the live Remaining line.
//
// (Dec 3 ~21:34, owner: "split ko asy set kro scrolling na ay
// sitecart") The tender fields now sit in a compact
// two-column grid (label + amount on one line per tender,
// 28px fields) so the whole rail — NET TOTAL, split fields,
// Remaining line and the pinned Pay row — fits without
// scrolling at 1366×768 and 1280×720 with the split open.
// Bank pickers for banked tenders with an amount render as
// full-width rows under the grid. The error line carries a
// × dismiss (owner, same day: every bar gets a cross).
"use client";

import { useEffect, useRef } from "react";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  COUNTER_TENDER_LABELS,
  type CounterTender,
} from "@/lib/retail-counter-payments";
import { BankPicker, type BankOption } from "./BankPicker";
import { BANKED_TENDERS } from "@/lib/retail-counter-payments";

export interface SplitRailSectionProps {
  /** Tenders the shop offers (settings-gated), display order. */
  tenders: CounterTender[];
  /** Rupees text per tender ("" = no leg). */
  amounts: Partial<Record<CounterTender, string>>;
  onAmountChange: (tender: CounterTender, value: string) => void;
  /** Bank per banked tender, when picked. */
  banks: BankOption[];
  bankIds: Partial<Record<CounterTender, string | null>>;
  onBankChange: (tender: CounterTender, id: string | null) => void;
  onCreateBank: (
    name: string,
    accountNo: string,
  ) => Promise<BankOption | null>;
  /** The net payable the legs must settle. */
  totalPaisa: number;
  /** Sum of the typed legs so far. */
  legsTotalPaisa: number;
  /** A customer is attached (the Credit leg needs one). */
  hasCustomer: boolean;
  /** The bill's Allowed tick (the Credit leg needs it). */
  creditAllowed: boolean;
  /** Validation message, shown only when the cashier tried to
   *  pay (the parent decides) — null hides it. */
  error: string | null;
  /** Dismiss the validation message (× on the error line). */
  onDismissError?: () => void;
}

export function SplitRailSection(props: SplitRailSectionProps) {
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  // Opening the section lands the cursor on the first amount
  // field (Cash) so the split is typable without the mouse;
  // Tab then walks the tender fields in order.
  useEffect(() => {
    firstInputRef.current?.focus();
    firstInputRef.current?.select();
  }, []);

  // (Dec 6, owner: "first field m likha phr enter krny sy next
  // field m jna chahye tha but ni gya") Enter walks the tender
  // fields down the left column, then down the right column
  // (Cash -> COD -> Credit -> Bank Transfer -> Card), skipping
  // disabled fields; Enter on the last field stays put (End /
  // the Pay button completes the bill, as before). The bank
  // pickers below keep their own keyboard behaviour.
  const onSplitKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter") return;
    const target = e.target as HTMLElement;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.id.startsWith("split-amount-")) return;
    e.preventDefault();
    e.stopPropagation();
    const container = e.currentTarget;
    const ordered = props.tenders
      .map((tender, idx) => ({ tender, col: idx % 2, row: Math.floor(idx / 2) }))
      .sort((a, b) => a.col - b.col || a.row - b.row)
      .map(
        ({ tender }) =>
          container.querySelector<HTMLInputElement>(`#split-amount-${tender}`),
      )
      .filter((el): el is HTMLInputElement => el !== null && !el.disabled);
    const at = ordered.indexOf(target);
    const next = at >= 0 ? ordered[at + 1] : undefined;
    if (next) {
      next.focus();
      next.select();
    }
  };

  const remainingPaisa = props.totalPaisa - props.legsTotalPaisa;
  const settled = remainingPaisa === 0 && props.legsTotalPaisa > 0;

  // Banked tenders carrying an amount get their bank picker in
  // a full-width row under the grid (one row per such tender).
  const bankRows = props.tenders.filter((tender) => {
    if (!BANKED_TENDERS.includes(tender)) return false;
    const amountPaisa = rupeesToPaisa(props.amounts[tender] ?? "");
    return amountPaisa !== null && amountPaisa > 0;
  });

  return (
    <div
      className="mt-0.5 rounded-[5px] border border-line bg-inset/40 px-2 py-0.5"
      aria-label="Split payment amounts"
      onKeyDown={onSplitKeyDown}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-extrabold uppercase leading-none tracking-[0.12em] text-faint">
          Split Payment
        </span>
        <span
          className={`tnum whitespace-nowrap text-[11px] font-extrabold leading-none ${
            settled ? "text-emerald-300" : "text-red-300"
          }`}
          aria-live="polite"
        >
          {settled
            ? "Settled"
            : remainingPaisa > 0
              ? `Remaining ${formatPaisa(remainingPaisa)}`
              : `Extra ${formatPaisa(-remainingPaisa)}`}
        </span>
      </div>
      <div className="mt-0.5 grid grid-cols-2 gap-x-3 gap-y-0.5">
        {props.tenders.map((tender, idx) => {
          const isCredit = tender === "udhaar";
          const creditBlocked = isCredit && !props.hasCustomer;
          const creditTickOff = isCredit && props.hasCustomer && !props.creditAllowed;
          const disabled = creditBlocked || creditTickOff;
          const amountText = props.amounts[tender] ?? "";
          return (
            <div key={tender} className="flex min-w-0 items-center gap-1.5">
              <label
                className={`shrink-0 text-[11px] text-faint ${disabled ? "opacity-50" : ""}`}
                htmlFor={`split-amount-${tender}`}
              >
                {COUNTER_TENDER_LABELS[tender]}
              </label>
              <input
                id={`split-amount-${tender}`}
                ref={idx === 0 ? firstInputRef : undefined}
                className="tnum h-6 min-w-0 flex-1 rounded-lg border border-line bg-panel px-1.5 text-right text-sm font-semibold text-ink outline-none disabled:opacity-50"
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={amountText}
                disabled={disabled}
                onChange={(e) => props.onAmountChange(tender, e.target.value)}
                onFocus={(e) => e.target.select()}
                aria-label={`${COUNTER_TENDER_LABELS[tender]} amount in rupees`}
                title={
                  creditBlocked
                    ? "Attach a customer first — the Credit part goes on their credit account"
                    : creditTickOff
                      ? "Tick Allowed first to put part of this bill on credit"
                      : undefined
                }
              />
            </div>
          );
        })}
      </div>
      {bankRows.map((tender) => (
        <div
          key={`bank-${tender}`}
          className="mt-0.5 flex items-center justify-between gap-2"
        >
          <span className="shrink-0 text-[11px] text-faint">
            {COUNTER_TENDER_LABELS[tender]} bank
          </span>
          <BankPicker
            banks={props.banks}
            value={props.bankIds[tender] ?? null}
            onChange={(id) => props.onBankChange(tender, id)}
            onCreate={props.onCreateBank}
          />
        </div>
      ))}
      {props.error && (
        <p className="mt-0.5 flex items-start justify-between gap-2 text-xs font-semibold text-red-300">
          <span className="min-w-0 flex-1">{props.error}</span>
          {props.onDismissError && (
            <button
              type="button"
              onClick={props.onDismissError}
              aria-label="Dismiss split message"
              title="Dismiss"
              className="shrink-0 rounded-md px-1 text-sm leading-none text-red-300/70 transition hover:bg-red-500/10 hover:text-red-300"
            >
              ×
            </button>
          )}
        </p>
      )}
    </div>
  );
}
