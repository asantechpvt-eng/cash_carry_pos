// Checkout modal (Xona parity, Nov 2026) — the Sale Counter's
// dedicated completion screen. The counter owns every piece of
// state (this component is controlled); the modal only renders
// Xona's layout and its keyboard: F8 completes, ESC cancels.
//
// Xona's rules, reproduced here:
//   * Payment Method — Xona's 3 first (Cash, Bank Transfer, Cash on
//     Delivery), then Card / JazzCash / EasyPaisa when the owner
//     switched them on. Udhaar is NOT a method button: credit is
//     chosen through Payment Status (UNPAID) when a customer is
//     attached, which stores the same 'credit' method.
//   * Payment Status appears ONLY when a customer is attached — no
//     customer, no field, the sale is paid in full. PARTIAL PAID is
//     cash-only (0 < received < total, the remainder goes on credit).
//   * Amount Received starts at exactly the total. Exact SETS it to
//     the total; a denomination chip ADDS to it. Give Change is
//     max(0, received − total), shown as a light-green bar.
//   * Overall Discount is the SAME state the bill rail edits —
//     single source of truth, editable from either side.
//   * Show Profit shows the bill's estimated profit (payable total
//     minus the lines at their current product cost — the dashboard's
//     estimator, never a sale-time snapshot).
"use client";

import { useEffect, useRef, useState } from "react";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { DialogCloseButton } from "../../components/ui";
import {
  applyDenominationChip,
  applyExactChip,
  CHECKOUT_RECEIVED_CHIPS_RUPEES,
  computeGiveChangePaisa,
  computePartialRemainderPaisa,
  isValidCheckoutSaleDate,
  type CheckoutPaymentStatus,
} from "@/lib/retail-checkout";
import {
  CHECKOUT_METHOD_TENDERS,
  COUNTER_TENDER_LABELS,
  type CounterTender,
} from "@/lib/retail-counter-payments";
import { isWholesaleCustomerType } from "@/lib/retail-credit";
import type { BillDiscountMode } from "@/lib/retail-bill";
import {
  SalespersonPicker,
  type SalespersonOption,
} from "./SalespersonPicker";
import { BankPicker, type BankOption } from "./BankPicker";
import { handleEnterToNextField } from "@/lib/enter-next-field";

/** Tenders that land in a bank account — the checkout asks which
 *  bank (Candela C6, 175), so A-22/A-26/A-27 can break sales down
 *  by bank. Cash, COD, wallets and credit never touch a bank. */
export const BANKED_TENDERS: CounterTender[] = ["card", "bank_transfer"];

export interface CheckoutCustomer {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  credit_limit_paisa: number;
}

interface CheckoutModalProps {
  open: boolean;
  totalPaisa: number;
  /** (189, Candela completion T6) Mixed bill: the value of the
   *  returns riding this bill (already netted inside
   *  totalPaisa) and the cash handed back when they outweigh
   *  it. Shown as plain rows so the cashier sees why the
   *  payable is lower than the bill's lines. Absent/0 = plain
   *  bill, exactly as before. */
  returnsPaisa?: number;
  cashRefundPaisa?: number;
  /** Bill-rail discount state (single source of truth): the modal's
   *  Overall Discount edits the same input the rail shows. */
  discountInput: string;
  discountMode: BillDiscountMode;
  onDiscountInputChange: (value: string) => void;
  onDiscountModeChange: (mode: BillDiscountMode) => void;
  /** (Dec 3, % Age gate) The rail's "% Age Allowed" tick: false =
   *  the % mode is dead here too (button + input disabled) — the
   *  flat Rs discount stays usable. Absent/true = as before. */
  percentDiscountAllowed?: boolean;
  customer: CheckoutCustomer | null;
  customerQuery: string;
  customerResults: CheckoutCustomer[];
  /** (Nov 30) Settled-empty customer search — shows the
   *  "No customer found" line instead of an empty dropdown. */
  customerNoMatch?: boolean;
  onCustomerQueryChange: (value: string) => void;
  onSelectCustomer: (customer: CheckoutCustomer) => void;
  onClearCustomer: () => void;
  method: CounterTender;
  onMethodChange: (method: CounterTender) => void;
  enabledMethods: CounterTender[];
  /** (Dec 3, rail split) The split is set in the side rail — no
   *  split popup. This modal only reappears for a rail split
   *  when its Credit leg is over the customer's limit and the
   *  server asks for a supervisor PIN: the summary line of the
   *  rail's legs ("Cash Rs 1,000 · Credit Rs 500") is shown and
   *  the method/status/received sections hide. Null = the plain
   *  single-tender checkout, exactly as before. */
  splitPinSummary?: string | null;
  paymentStatus: CheckoutPaymentStatus;
  onPaymentStatusChange: (status: CheckoutPaymentStatus) => void;
  receivedRupees: string;
  onReceivedRupeesChange: (value: string) => void;
  saleDate: string;
  onSaleDateChange: (value: string) => void;
  /** Karachi today (YYYY-MM-DD): the sale date may never be later. */
  today: string;
  /** (190, Candela completion T7 — Candela O3) Whether THIS user
   *  may back-date a sale, resolved server-side. False pins the
   *  date picker to today (the sale transaction enforces it
   *  again). Absent = allowed (today's behaviour). */
  canBackdate?: boolean;
  /** (173, Candela C5) Salesperson master — the picker, synced
   *  with the header strip's picker (one CounterApp state). A
   *  bare name from an older bill still passes through as the
   *  salesperson snapshot when no master id is picked. */
  /** (175, Candela C6) Bank master — which bank a card or
   *  bank-transfer payment (or split leg) lands in. The picker is
   *  shown only for banked tenders, and only requires a pick when
   *  the tenant has at least one bank; with no banks the sale
   *  completes unassigned. */
  banks: BankOption[];
  onCreateBank: (
    name: string,
    accountNo: string,
  ) => Promise<BankOption | null>;
  paymentBankId: string | null;
  onPaymentBankIdChange: (id: string | null) => void;
  salespersonId: string | null;
  onSalespersonIdChange: (id: string | null) => void;
  salespersons: SalespersonOption[];
  onCreateSalesperson: (
    name: string,
    phone: string,
    code: string,
  ) => Promise<SalespersonOption | null>;
  salesperson: string;
  onSalespersonChange: (value: string) => void;
  note: string;
  onNoteChange: (value: string) => void;
  /** (173, Candela C5) Receipt adjustment: the rail's amount
   *  (already inside totalPaisa) + the reason typed here. The
   *  amount input lives here too, so the Cards / List counter
   *  (which has no rail) can set an adjustment as well. */
  adjustmentPaisa: number;
  adjustmentInput: string;
  onAdjustmentInputChange: (value: string) => void;
  adjustmentNote: string;
  onAdjustmentNoteChange: (value: string) => void;
  showProfit: boolean;
  onToggleProfit: () => void;
  /** Estimated profit in paisa, or null while the profit is hidden. */
  profitPaisa: number | null;
  /** (173, Candela C5) Margin gate — owner / supervisor only.
   *  A cashier never sees the Show Profit button (or the margin
   *  columns): the server never sends them the cost data. */
  canViewMargin: boolean;
  busy: boolean;
  canComplete: boolean;
  error: string | null;
  /** Dismiss the error bar (× on it — owner Dec 3). */
  onDismissError?: () => void;
  creditApprovalNeeded: boolean;
  creditPin: string;
  onCreditPinChange: (value: string) => void;
  onClose: () => void;
  onComplete: (approvalPin?: string) => void;
}

const STATUS_LABELS: Record<CheckoutPaymentStatus, string> = {
  paid: "PAID",
  unpaid: "UNPAID",
  partial: "PARTIAL PAID",
};

export function CheckoutModal(props: CheckoutModalProps) {
  const [pickingCustomer, setPickingCustomer] = useState(false);
  const completeRef = useRef(props.onComplete);
  completeRef.current = props.onComplete;
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  // F8 completes, ESC cancels — while the modal is open. F-keys
  // never type into an input, so this fires even from the Amount
  // Received field; the parent's F6/Ctrl+D handler stays silent
  // while the modal is open.
  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F8") {
        e.preventDefault();
        void completeRef.current();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.open]);

  if (!props.open) return null;

  const receivedPaisa = rupeesToPaisa(props.receivedRupees);
  const isCash = props.method === "cash";
  const isUnpaid = props.customer !== null && props.paymentStatus === "unpaid";
  const isPartial = props.customer !== null && props.paymentStatus === "partial";
  // (Dec 3, rail split) PIN-only mode: a rail split whose Credit
  // leg needs a supervisor PIN — only the summary + PIN show.
  const splitPinMode = Boolean(props.splitPinSummary);
  // The method row shows the Udhaar button too when the rail's
  // Udhaar chip opened this modal — otherwise the row would show
  // no selection at all. (Typed as CounterTender[] so the spread
  // does not widen to string[].)
  const methodButtons: CounterTender[] =
    props.method === "udhaar"
      ? [...CHECKOUT_METHOD_TENDERS, "udhaar"]
      : [...CHECKOUT_METHOD_TENDERS];
  const changePaisa =
    isCash && !isUnpaid
      ? computeGiveChangePaisa(receivedPaisa ?? 0, props.totalPaisa)
      : 0;
  const remainderPaisa = isPartial
    ? computePartialRemainderPaisa(props.totalPaisa, receivedPaisa ?? 0)
    : 0;
  const saleDateValid = isValidCheckoutSaleDate(props.saleDate, props.today);
  const receivedRupeesText = (paisa: number) => String(paisa / 100);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Checkout"
    >
      {/* Checkout fit (owner report, Nov 22 2026): the modal ran
          past 768px and the Complete button sat below the fold.
          The panel is now a capped flex column — header + footer
          pinned, ONLY the middle scrolls internally — so Complete
          is always visible at 1366×768 with no page scroll. The
          overlay itself never scrolls. */}
      {/* (Dec 6, owner: Enter in a form field moves to the next
          field, Candela-style) The shared form handler walks
          this modal's fields in order; Enter on the last field
          does nothing — F8 completes the sale, exactly as
          before. Field-level Enter handlers (picker creates)
          keep winning via preventDefault. */}
      <div
        className="flex max-h-[calc(100vh-2rem)] w-[min(950px,94vw)] flex-col overflow-hidden rounded-2xl border border-line bg-panel p-4 shadow-2xl"
        onKeyDown={(e) => handleEnterToNextField(e, () => {})}
      >
        {/* Header — pinned */}
        <div className="flex shrink-0 items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ink">
              {splitPinMode ? "Split Payment" : "Checkout"}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {splitPinMode
                ? "Set in the side rail — supervisor PIN needed for the Credit part"
                : "Complete this sale"}
            </p>
          </div>
          <DialogCloseButton onClose={props.onClose} label="Close checkout" />
        </div>

        {props.error && (
          <p className="mt-3 flex shrink-0 items-start justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-2 py-1.5 text-xs text-red-200">
            <span className="min-w-0 flex-1">{props.error}</span>
            {props.onDismissError && (
              <button
                type="button"
                onClick={props.onDismissError}
                aria-label="Dismiss message"
                title="Dismiss"
                className="shrink-0 rounded-md px-1 text-sm leading-none text-red-200/70 transition hover:bg-red-500/10 hover:text-red-200"
              >
                ×
              </button>
            )}
          </p>
        )}

        {/* Middle — the only scrolling part */}
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">

        {/* (Dec 3, rail split) PIN-only mode: the rail's legs as
            one summary line + the total; the PIN box below (the
            credit-approval section) is the only input. */}
        {splitPinMode && (
          <div className="mt-4 rounded-2xl bg-[#1b2f4a] px-3 py-2 text-white">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-white/70">
              Split Payment
            </p>
            <p className="tnum mt-1 text-sm font-bold leading-tight">
              {props.splitPinSummary}
            </p>
            <p className="tnum mt-0.5 text-xs font-semibold text-white/80">
              Total {formatPaisa(props.totalPaisa)}
            </p>
          </div>
        )}
        {!splitPinMode && (
        <>
        {/* Customer */}
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">
            Customer
          </p>
          {props.customer ? (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-line px-2 py-1.5">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-ink">
                  {props.customer.name}
                </p>
                <p className="text-xs text-muted">
                  {props.customer.phone} ·{" "}
                  {isWholesaleCustomerType(props.customer.customer_type)
                    ? "Wholesale"
                    : "Retail"}
                  {" · Credit limit "}
                  {formatPaisa(Number(props.customer.credit_limit_paisa) || 0)}
                </p>
              </div>
              <button
                type="button"
                className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-muted transition hover:bg-raised hover:text-ink"
                onClick={props.onClearCustomer}
              >
                Remove
              </button>
            </div>
          ) : pickingCustomer ? (
            <div className="relative mt-2">
              <input
                className="w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
                type="text"
                autoFocus
                placeholder="Search customers by name or phone"
                value={props.customerQuery}
                onChange={(e) => props.onCustomerQueryChange(e.target.value)}
                aria-label="Search customers by name or phone"
              />
              {props.customerNoMatch && (
                <p className="absolute inset-x-0 top-full z-20 mt-1 rounded-xl border border-line bg-panel px-2 py-1.5 text-xs text-muted shadow-xl">
                  No customer found
                </p>
              )}
              {props.customerResults.length > 0 && (
                <ul className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-line bg-panel shadow-xl">
                  {props.customerResults.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-raised"
                        onClick={() => {
                          props.onSelectCustomer(c);
                          setPickingCustomer(false);
                        }}
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-semibold text-ink">{c.name}</span>
                          <span className="block text-[11px] text-muted">{c.phone}</span>
                        </span>
                        {isWholesaleCustomerType(c.customer_type) && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                            Wholesale
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="mt-2 text-xs font-semibold text-muted underline-offset-2 hover:text-ink hover:underline"
                onClick={() => setPickingCustomer(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="mt-2 w-full rounded-xl border border-dashed border-line px-2 py-1.5 text-xs font-semibold text-muted transition hover:border-ink/40 hover:text-ink"
              onClick={() => setPickingCustomer(true)}
            >
              + Select Customer
            </button>
          )}
        </div>

        {/* Payment Method — Xona's 3 first, then ours. When the
            rail's Udhaar chip opened this modal the Udhaar button
            shows selected here, so the row never looks un-picked.
            (Dec 3) The split lives in the side rail now — this
            modal never picks split legs. */}
        <div className="mt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">
            Payment Method
          </p>
            <>
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Payment method">
                {methodButtons
                  .filter((t) => props.enabledMethods.includes(t))
                  .map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => props.onMethodChange(t)}
                      aria-pressed={props.method === t}
                      className={
                        props.method === t
                          ? "rounded-xl bg-[#1b2f4a] px-2 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/20 transition active:scale-[0.97]"
                          : "rounded-xl border border-line bg-inset px-2 py-1.5 text-xs font-semibold text-muted transition hover:text-ink active:scale-[0.97]"
                      }
                    >
                      {COUNTER_TENDER_LABELS[t]}
                    </button>
                  ))}
              </div>
              <p className="mt-1.5 text-xs text-faint">
                Bank Transfer and Cash on Delivery are Xona&apos;s methods; Card,
                JazzCash and EasyPaisa are this shop&apos;s own tenders.
              </p>
              {BANKED_TENDERS.includes(props.method) && !isUnpaid && (
                <label className="mt-3 block text-xs font-semibold text-ink">
                  Bank
                  <span className="mt-1 block">
                    <BankPicker
                      banks={props.banks}
                      value={props.paymentBankId}
                      onChange={props.onPaymentBankIdChange}
                      onCreate={props.onCreateBank}
                    />
                  </span>
                  {props.banks.length > 0 && !props.paymentBankId && (
                    <span className="mt-1 block text-xs font-semibold text-amber-300">
                      Pick the bank this payment goes to — the card-by-bank
                      and bank summary reports use it.
                    </span>
                  )}
                </label>
              )}
            </>
        </div>

        {/* Payment Status — ONLY when a customer is attached (Xona's
            rule). No customer, no field: the sale is paid in full.
            (The rail split never opens this modal except for a
            supervisor PIN — see splitPinSummary.) */}
        {props.customer && (
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-faint">
              Payment Status
            </p>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Payment status">
              {(Object.keys(STATUS_LABELS) as CheckoutPaymentStatus[]).map((s) => {
                const disabled = s === "partial" && !isCash;
                return (
                  <button
                    key={s}
                    type="button"
                    disabled={disabled}
                    title={
                      disabled
                        ? "Partial payment is only available for cash sales"
                        : undefined
                    }
                    onClick={() => props.onPaymentStatusChange(s)}
                    aria-pressed={props.paymentStatus === s}
                    className={
                      props.paymentStatus === s
                        ? "rounded-xl bg-[#1b2f4a] px-2 py-1.5 text-xs font-semibold text-white shadow ring-1 ring-inset ring-white/20 transition active:scale-[0.97]"
                        : "rounded-xl border border-line bg-inset px-2 py-1.5 text-xs font-semibold text-muted transition hover:text-ink active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
                    }
                  >
                    {STATUS_LABELS[s]}
                  </button>
                );
              })}
            </div>
            {isUnpaid && (
              <p className="mt-1.5 text-xs text-muted">
                The full {formatPaisa(props.totalPaisa)} goes on {props.customer.name}&apos;s
                credit.
              </p>
            )}
          </div>
        )}

        {/* Sale Date + Sales Person */}
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block text-xs text-muted">
            Sale Date
            <input
              className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none disabled:opacity-60"
              type="date"
              value={props.saleDate}
              max={props.today}
              min={props.canBackdate === false ? props.today : undefined}
              disabled={props.canBackdate === false}
              onChange={(e) => props.onSaleDateChange(e.target.value)}
            />
            {!saleDateValid && (
              <span className="mt-1 block text-xs font-semibold text-red-300">
                Enter a real date, not in the future.
              </span>
            )}
            {props.canBackdate === false && (
              <span className="mt-1 block text-xs text-muted">
                Back-dated sales need a supervisor.
              </span>
            )}
          </label>
          <label className="block text-xs text-muted">
            Sales Person
            <span className="mt-1 block">
              <SalespersonPicker
                salespersons={props.salespersons}
                value={props.salespersonId}
                onChange={props.onSalespersonIdChange}
                onCreate={props.onCreateSalesperson}
              />
            </span>
          </label>
        </div>

        {/* Total Amount */}
        <div className="mt-4 rounded-2xl bg-[#1b2f4a] px-3 py-2 text-white">
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-white/70">
            Total Amount
          </p>
          <p className="tnum mt-1 text-lg font-extrabold leading-tight tracking-tight">
            {formatPaisa(props.totalPaisa)}
          </p>
          {/* (189) Mixed bill: the returns already netted inside
              the total above, and the cash back when they
              outweigh the bill. */}
          {(props.returnsPaisa ?? 0) > 0 && (
            <p className="tnum mt-0.5 text-xs font-semibold text-white/80">
              Returns −{formatPaisa(props.returnsPaisa ?? 0)}
              {(props.cashRefundPaisa ?? 0) > 0
                ? ` · Cash refund ${formatPaisa(props.cashRefundPaisa ?? 0)}`
                : ""}
            </p>
          )}
        </div>

        {/* Overall Discount + Receipt Adjustment — one compact
            row (Nov 22 modal-fit): the rail's discount, same
            state, beside the signed adjustment input. Applied
            after tax; the total above already includes it. */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-ink">
              Overall Discount
              <span className="ml-2 inline-flex overflow-hidden rounded-lg border border-line align-middle">
                {(["rupees", "percent"] as BillDiscountMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => props.onDiscountModeChange(m)}
                    disabled={m === "percent" && props.percentDiscountAllowed === false}
                    aria-pressed={props.discountMode === m}
                    className={`px-2 py-0.5 text-[11px] font-bold disabled:opacity-40 ${
                      props.discountMode === m
                        ? "bg-[#1b2f4a] text-white"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {m === "rupees" ? "Rs" : "%"}
                  </button>
                ))}
              </span>
            </label>
            <input
              className="w-24 rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none disabled:opacity-50"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={props.discountInput}
              disabled={props.discountMode === "percent" && props.percentDiscountAllowed === false}
              onChange={(e) => props.onDiscountInputChange(e.target.value)}
              aria-label={props.discountMode === "percent" ? "Overall discount in percent" : "Overall discount in rupees"}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-ink">
              Receipt Adjustment (Rs)
              <span className="ml-2 text-xs font-normal text-muted">
                −50 or 25, after tax
              </span>
            </label>
            <input
              className="w-24 rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={props.adjustmentInput}
              onChange={(e) => props.onAdjustmentInputChange(e.target.value)}
              onKeyDown={(e) => {
                // (Dec 6, owner) Signed amount — "-" types the
                // minus character here ("-10" lowers the bill),
                // same mechanism as the Classic rail input.
                if (e.key === "-") e.stopPropagation();
              }}
              aria-label="Receipt adjustment in rupees (negative lowers the total)"
            />
          </div>
        </div>

        {/* Amount Received — cash (and partial) only; exact-charge
            methods charge the total, and UNPAID takes nothing. */}
        {isCash && !isUnpaid ? (
          <div className="mt-4">
            <label className="block text-xs font-semibold text-ink">
              Cash
              <input
                className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={props.receivedRupees}
                onChange={(e) => props.onReceivedRupeesChange(e.target.value)}
                aria-label="Amount received in rupees"
              />
            </label>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
              <button
                type="button"
                onClick={() => props.onReceivedRupeesChange(receivedRupeesText(applyExactChip(props.totalPaisa)))}
                className="rounded-lg border border-line bg-inset px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised active:scale-95"
              >
                Exact
              </button>
              {CHECKOUT_RECEIVED_CHIPS_RUPEES.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() =>
                    props.onReceivedRupeesChange(
                      receivedRupeesText(
                        applyDenominationChip(receivedPaisa ?? 0, chip * 100),
                      ),
                    )
                  }
                  className="rounded-lg border border-line bg-inset px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised active:scale-95"
                  title={`Add Rs ${chip} to the amount received`}
                >
                  {chip}
                </button>
              ))}
            </div>
            {/* Change — light-green bar. */}
            <div className="mt-3 flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
              <span className="text-xs font-semibold text-emerald-200">Change</span>
              <span className="tnum text-base font-extrabold text-emerald-300">
                {formatPaisa(changePaisa)}
              </span>
            </div>
            {isPartial && (
              <div className="mt-2 flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                <span className="text-xs font-semibold text-amber-200">Balance on credit</span>
                <span className="tnum text-xs font-extrabold text-amber-300">
                  {formatPaisa(remainderPaisa)}
                </span>
              </div>
            )}
          </div>
        ) : isUnpaid ? (
          <div className="mt-4">
            <p className="rounded-xl border border-line bg-inset/60 px-3 py-2 text-xs text-muted">
              No amount is received — the full {formatPaisa(props.totalPaisa)} goes on{" "}
              {props.customer?.name}&apos;s credit.
            </p>
            {/* (Owner Dec 10, 2026) Credit order + Cash Paid: type
                what the customer paid in cash now and the bill
                splits — that part is cash in the drawer, the
                rest stays on credit (status flips to PARTIAL
                PAID as soon as an amount below the total is
                typed). */}
            <label className="mt-3 block text-xs font-semibold text-ink">
              Cash Paid now (optional)
              <input
                className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={props.receivedRupees}
                onChange={(e) => props.onReceivedRupeesChange(e.target.value)}
                aria-label="Cash paid now in rupees"
              />
            </label>
            <p className="mt-1 text-xs text-muted">
              Type the cash received — it goes in the drawer and
              only the balance goes on credit.
            </p>
          </div>
        ) : (
          <p className="mt-4 rounded-xl border border-line bg-inset/60 px-3 py-2 text-xs text-muted">
            {COUNTER_TENDER_LABELS[props.method]} charges exactly{" "}
            {formatPaisa(props.totalPaisa)} — no amount to enter, no change.
          </p>
        )}

        {/* Note */}
        <label className="mt-4 block text-xs font-semibold text-ink">
          Note
          <textarea
            className="mt-1 block h-10 w-full resize-none rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
            placeholder="Add note on bill..."
            maxLength={500}
            value={props.note}
            onChange={(e) => props.onNoteChange(e.target.value)}
          />
        </label>

        {/* Adjustment note (173, Candela C5) — the reason for the
            receipt adjustment typed in the rail. Shown only when
            an adjustment is set; the amount itself lives in the
            rail and is already inside the total above. */}
        {props.adjustmentPaisa !== 0 && (
          <label className="mt-4 block text-xs font-semibold text-ink">
            Adjustment reason
            <input
              className="mt-1 w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
              type="text"
              placeholder="Why was the bill adjusted?"
              maxLength={200}
              value={props.adjustmentNote}
              onChange={(e) => props.onAdjustmentNoteChange(e.target.value)}
            />
          </label>
        )}

        {/* Show Profit (173, Candela C5) — owner / supervisor
            only. A cashier never sees the button: the server
            never sends them the cost data it is computed from. */}
        {props.canViewMargin && (
          <>
            <button
              type="button"
              onClick={props.onToggleProfit}
              className="mt-4 w-full rounded-xl border border-line bg-inset/60 px-2 py-1.5 text-xs font-semibold text-ink transition hover:bg-raised active:scale-[0.99]"
            >
              {props.showProfit ? "Hide Profit" : "Show Profit"}
            </button>
          </>
        )}
        {props.canViewMargin && props.showProfit && props.profitPaisa !== null && (
          <p className="mt-2 rounded-xl border border-line bg-inset/60 px-3 py-2 text-xs text-muted">
            Estimated profit on this bill:{" "}
            <span className={`tnum font-extrabold ${props.profitPaisa >= 0 ? "text-emerald-300" : "text-red-300"}`}>
              {formatPaisa(props.profitPaisa)}
            </span>{" "}
            <span className="text-xs text-faint">
              (total minus the lines at their current product cost — an estimate, like the dashboard)
            </span>
          </p>
        )}

        </>
        )}

        {/* Credit approval — the server's 409 opens this, like the
            rail's old PIN box: a supervisor PIN approves an
            over-limit credit (or partial) sale. */}
        {props.creditApprovalNeeded && props.customer && (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-2 py-1.5">
            <p className="text-xs text-amber-200">
              Credit approval required. Enter a supervisor PIN to complete this
              sale on credit.
            </p>
            <div className="mt-2 flex gap-2">
              <input
                className="w-full rounded-xl border border-line bg-inset px-2 py-1.5 text-xs text-ink outline-none"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                placeholder="Supervisor PIN"
                value={props.creditPin}
                onChange={(e) => props.onCreditPinChange(e.target.value)}
                aria-label="Supervisor PIN for credit approval"
              />
            </div>
          </div>
        )}

        </div>

        {/* Footer — pinned: Complete is always visible, no scroll
            needed to reach it. */}
        <div className="mt-3 flex shrink-0 gap-3 border-t border-line pt-3">
          <button
            type="button"
            onClick={props.onClose}
            className="flex-1 rounded-xl border border-line bg-panel px-3 py-2 text-xs font-semibold text-ink transition hover:bg-raised active:scale-[0.99]"
          >
            Cancel - ESC
          </button>
          <button
            type="button"
            disabled={!props.canComplete || props.busy || !saleDateValid}
            onClick={() =>
              void props.onComplete(
                props.creditApprovalNeeded ? props.creditPin || undefined : undefined,
              )
            }
            className="flex-[2] rounded-xl bg-[#1b2f4a] px-3 py-2 text-xs font-semibold text-white shadow transition hover:bg-[#24405f] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {splitPinMode ? "Complete Split Payment - F8" : "Complete Sale - F8"}
          </button>
        </div>
      </div>
    </div>
  );
}
