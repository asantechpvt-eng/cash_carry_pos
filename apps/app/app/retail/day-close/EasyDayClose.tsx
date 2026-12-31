"use client";

// Easy day close (owner Dec 3 ~18:40-18:42): "day close ko thora
// or easy bnao", "dayclose ka abe kuch clear smj ni aa raha k day
// close kasy krna", "D.Close ka button ap classic m b lga do
// popup m ay ... or my today ka b".
//
// One plain summary used in three places: the Shift Close page,
// the Classic/Cards "Shift Close" popup (with the 1-2-3 steps) and
// the "My Today" popup (view-only). Top→bottom, no mental
// arithmetic, zero lines hidden, ONE final line: "Cash you
// should have". The steps card says exactly how to close:
//   1) Count the cash in the drawer
//   2) Write the counted cash here
//   3) Press the Shift Close button
// and after closing shows "Shift closed ✓" with the difference in
// plain words (Short / Extra / matches).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readDeviceCounterNo, tillLabel } from "@/lib/retail-device-counter";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { CashFlowBadge, ModeBadge } from "@/lib/CashFlowBadge";
import { cashFlowOfAmount, entryModeBadge, isCashMethod, paymentModeLabel, type CashFlowDirection } from "@/lib/cash-flow-label";
import { cashDifference, cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import {
  denominationsTotalPaisa,
  PK_DENOMINATIONS_PAISA,
} from "@/lib/retail-cash-counts";
import { handleEnterToNextField } from "@/lib/enter-next-field";
// (Dec 8, 2026 — Asan voice) The day-close announcement event
// (AvatarCompanion speaks it; no notification row is created).
import { RETAIL_DAY_CLOSE_COMPLETED_EVENT } from "@/lib/voice-announcements";
import {
  Card,
  btnCls,
  btnGhostCls,
  DialogCloseButton,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
  useEscapeClose,
} from "../../components/ui";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { heldBillsShiftCloseMessage } from "@/lib/retail-held-receipts";

/**
 * Owner Dec 19, 2026: koi bhi bill pending mein para ho to
 * Shift Close nahi hogi — jab tak owner Settings mein ye block
 * band na kar de (252). The server enforces the setting (409
 * while ON); this reads the pending count and the setting up
 * front so the cashier sees why before counting cash.
 * `knownPending` is the counter's own strip count (server +
 * device-local holds) — the larger of the two wins, so a local
 * hold still waiting to sync blocks here too while the setting
 * is ON. A failed read never blocks on its own beyond the known
 * strip count: the server guard still answers plainly on submit.
 */
function useHeldBillsPending(knownPending?: number): {
  pending: number;
  blocking: boolean;
} {
  const [serverPending, setServerPending] = useState(0);
  // Default OFF (255, owner Dec 21) until the server answers:
  // held bills do not block the close unless the owner switched
  // the block ON in Settings. The server guard is authoritative.
  const [blockEnabled, setBlockEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    apiGet<{ holds: unknown[]; block_close_with_held_bills?: boolean }>(
      "/api/retail/counter/holds",
    )
      .then((d) => {
        if (!live) return;
        setServerPending(Array.isArray(d.holds) ? d.holds.length : 0);
        if (typeof d.block_close_with_held_bills === "boolean") {
          setBlockEnabled(d.block_close_with_held_bills);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const pending = Math.max(serverPending, knownPending ?? 0);
  return { pending, blocking: blockEnabled && pending > 0 };
}

function HeldBillsBlockBanner({
  pending,
  blocking,
  onOpenHeldBills,
}: {
  pending: number;
  blocking: boolean;
  onOpenHeldBills?: () => void;
}) {
  if (pending <= 0) return null;
  if (!blocking) {
    // Owner setting OFF (252): close is allowed, held bills stay
    // pending and safe — say so plainly, never silently.
    return (
      <div className="mb-3 rounded-xl border border-line bg-raised px-3 py-2">
        <p className="text-sm font-semibold text-ink">
          {pending === 1
            ? "1 held bill is still pending. It will stay pending after this close — open it in the next session with Alt+T."
            : `${pending} held bills are still pending. They will stay pending after this close — open them in the next session with Alt+T.`}
        </p>
        {onOpenHeldBills && (
          <button
            type="button"
            className={`${btnGhostCls} mt-2`}
            onClick={onOpenHeldBills}
          >
            Open held bills (Alt+T)
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="mb-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2">
      <p className="text-sm font-semibold text-red-500">
        {heldBillsShiftCloseMessage(pending)}
      </p>
      {onOpenHeldBills && (
        <button
          type="button"
          className={`${btnGhostCls} mt-2`}
          onClick={onOpenHeldBills}
        >
          Open held bills (Alt+T)
        </button>
      )}
    </div>
  );
}

export interface EasyBucket {
  bills: number;
  gross_sales_paisa?: number;
  net_sales_paisa?: number;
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
  /** (Dec 12) The branch the count row landed on — the close
   *  response carries it so the Day Close page can open the
   *  session gate on the right branch. */
  branch_id?: string | null;
  counted_cash_paisa: number;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  float_paisa: number;
  counted_by_name: string | null;
  /** (200, Cash Drawer Note) The denomination breakdown + note +
   *  time, so the saved drawer note is visible on reopen. */
  denominations_paisa?: Record<string, number> | null;
  note?: string | null;
  created_at?: string | null;
  deposit_paisa?: number;
  next_float_paisa?: number | null;
  opened_by_name?: string | null;
  opened_at?: string | null;
  closed_at?: string | null;
  /** (Owner Dec 31, 2026) Shift Auto Close tag. */
  auto_closed?: boolean;
}

export interface EasyBlock {
  expenses_paisa: number;
  expenses_count: number;
  money_received_paisa: number;
  money_received_count: number;
  receiving_paisa?: number;
  receiving_count?: number;
  receiving_by_type?: { type_name: string; total_paisa: number; count: number }[];
  money_entries?: {
    kind: string;
    title: string;
    party: string | null;
    paid_by?: string | null;
    note: string | null;
    method: string | null;
    mode_label?: string | null;
    h_office_name?: string | null;
    amount_paisa: number;
  }[];
  owner_cash_out_paisa?: number;
  purchase_returns_paisa?: number;
  purchase_returns_count?: number;
  supplier_payments_paisa?: number;
  supplier_payments_count?: number;
  /** (Dec 31, 2026) Branch view: the current sessions' own
   *  cash sale for the drawer chain (the day total stays in
   *  the sales sections). Absent in a counter view, whose
   *  bucket is the session already. */
  cash_sale_paisa?: number;
  manual_return_refunds_paisa?: number;
  float_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  cash_you_should_have_paisa: number;
  attribution?: {
    counters: { counter_no: number; branch_id?: string | null; branch_name?: string | null; drawer_paisa: number }[];
    unattributed: { label: string; drawer_paisa: number };
  };
  blind_close_enabled: boolean;
  counts: EasyCount[];
}

function Row({
  label,
  value,
  strong,
  red,
  sub,
  compact,
  cashFlow,
  modeBadge,
}: {
  label: string;
  value: string;
  strong?: boolean;
  red?: boolean;
  sub?: string;
  compact?: boolean;
  /** Cash+/Cash- badge (owner Dec 12, 2026): cash in/out only —
   * balances and non-cash lines pass nothing. */
  cashFlow?: CashFlowDirection | null;
  /** Payment-mode badge for NON-cash entries (owner Dec 23,
   * 2026): a Head Office / Bank Transfer / Card entry carries
   * its mode as a pill next to the amount, same as cash
   * entries carry Cash+/Cash-. */
  modeBadge?: { label: string; direction: CashFlowDirection } | null;
}) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${compact ? "py-[3px]" : "py-1.5"}`}>
      <span className={`${compact ? "text-[13px] leading-snug" : "text-sm"} ${strong ? "font-semibold text-ink" : "text-ink2"}`}>
        {label}
        {sub ? <span className="block text-xs font-normal text-muted">{sub}</span> : null}
      </span>
      <span
        className={`${compact ? "shrink-0 text-sm" : "text-base"} tabular-nums ${strong ? "font-bold" : "font-semibold"} ${red || value.trim().startsWith("-") || value.trim().startsWith("−") ? "text-red-500" : "text-ink"}`}
      >
        {value}
        <CashFlowBadge direction={cashFlow ?? null} />
        <ModeBadge badge={modeBadge ?? null} />
      </span>
    </div>
  );
}

function SectionTitle({ children, compact }: { children: string; compact?: boolean }) {
  return (
    <p className={`${compact ? "mt-2.5 pb-0.5 text-[11px]" : "mt-4 pb-1 text-xs"} border-b border-line font-extrabold uppercase tracking-wide text-ink first:mt-0`}>
      {children}
    </p>
  );
}

/** The plain today summary — view only. Zero lines hidden. When
 * blind close is on, the drawer lines (float / safe drops / Cash
 * you should have) stay hidden: the cashier must count without
 * seeing the expected figure (the blind property).
 * compact (owner Dec 10 ~11:51, "My today mn ak e screen pr sb
 * kuch nzr or agr scroll b krna pry to km sy km"): summary
 * cards row + two tight columns so the whole day fits one
 * 1366x768 screen with minimal scroll. Figures identical. */
export function EasySummary({
  bucket,
  easy,
  compact,
  hideCards,
  saleTitle = "Today's Sale",
}: {
  bucket: EasyBucket;
  easy: EasyBlock;
  compact?: boolean;
  /** Shift Close popup right column: sale as one line, no card row. */
  hideCards?: boolean;
  /** Past-day settle (pending day closes): the date's sale, not today's. */
  saleTitle?: string;
}) {
  const blind = easy.blind_close_enabled;
  const paidLines: Array<{ label: string; paisa: number; cashFlow?: CashFlowDirection }> = [
    { label: "Cash", paisa: bucket.cash_paisa, cashFlow: "in" as const },
    { label: "Card", paisa: bucket.card_paisa },
    { label: "Bank Transfer", paisa: bucket.bank_transfer_paisa },
    { label: "JazzCash", paisa: bucket.jazzcash_paisa },
    { label: "EasyPaisa", paisa: bucket.easypaisa_paisa },
    { label: "Cash on Delivery", paisa: bucket.cash_on_delivery_paisa },
    { label: "Credit given", paisa: bucket.credit_paisa },
    { label: "Split bills", paisa: bucket.split_paisa },
  ].filter((l) => l.paisa !== 0);
  const entries = easy.money_entries ?? [];

  const paidSection = paidLines.length > 0 && (
    <>
      <SectionTitle compact={compact}>How the sale was paid</SectionTitle>
      {paidLines.map((l) => (
        <Row key={l.label} label={l.label} value={formatPaisa(l.paisa)} cashFlow={l.cashFlow ?? null} compact={compact} />
      ))}
    </>
  );
  const returnsSection = bucket.returns_count > 0 && (
    <>
      <SectionTitle compact={compact}>Returns</SectionTitle>
      <Row
        label={`Items returned (${bucket.returns_count})`}
        value={formatPaisa(bucket.returns_paisa)}
        red
        compact={compact}
      />
    </>
  );
  const entriesSection = entries.length > 0 && (
    <>
      <SectionTitle compact={compact}>Cash in / out — every entry by name</SectionTitle>
      <div className={compact ? `${hideCards ? "max-h-[clamp(110px,22vh,200px)]" : "max-h-[clamp(150px,34vh,300px)]"} overflow-y-auto pr-1` : undefined}>
        {entries.map((e, i) => (
          <Row
            key={`${e.kind}-${i}`}
            label={`${e.kind === "expense" ? "Expense — " : e.kind === "receiving" ? "Receiving — " : e.kind === "customer_receipt" ? "Received — " : e.kind === "supplier_payment" ? "Paid — " : ""}${e.title}${e.kind === "expense" && e.h_office_name ? ` (Head Office — ${e.h_office_name})` : ""}${e.party ? (e.kind === "expense" ? ` to ${e.party}` : (e.kind === "owner_cash_out" || e.title === "Head Office") ? ` — ${e.party}` : e.kind === "supplier_payment" || e.kind === "customer_receipt" ? ` (ACC Account — ${e.party})` : e.kind === "purchase_return" || e.kind === "purchase_return_cancelled" ? ` — ${e.party}` : ` from ${e.party}`) : ""}${e.paid_by ? ` (ACC Account — ${e.paid_by})` : ""}${e.note ? ` (${e.note})` : ""}${(e.mode_label ?? paymentModeLabel(e.method)) ? ` · ${e.mode_label ?? paymentModeLabel(e.method)}` : ""}`}
            value={`${e.amount_paisa < 0 ? "− " : ""}${formatPaisa(Math.abs(e.amount_paisa))}`}
            red={e.amount_paisa < 0}
            cashFlow={isCashMethod(e.method) ? cashFlowOfAmount(e.amount_paisa) : null}
            modeBadge={entryModeBadge(e.method, e.mode_label, e.amount_paisa)}
            compact={compact}
          />
        ))}
      </div>
    </>
  );
  const voidsSection = bucket.voids_count > 0 && (
    <>
      <SectionTitle compact={compact}>Cancelled bills</SectionTitle>
      <Row
        label={`Void bills (${bucket.voids_count})`}
        value={formatPaisa(bucket.voids_paisa)}
        red
        compact={compact}
      />
    </>
  );
  const drawerSection = !blind && (
    <>
      <SectionTitle compact={compact}>Cash in drawer</SectionTitle>
      {easy.float_paisa > 0 && (
        <Row label="Opening float" value={formatPaisa(easy.float_paisa)} compact={compact} />
      )}
      <Row label="Cash sale" value={formatPaisa(easy.cash_sale_paisa ?? bucket.cash_paisa)} cashFlow="in" compact={compact} />
      {easy.money_received_paisa > 0 && (
        <Row
          label="Cash received from customers"
          value={formatPaisa(easy.money_received_paisa)}
          cashFlow="in"
          compact={compact}
        />
      )}
      {(easy.receiving_paisa ?? 0) > 0 && (
        <Row
          label="Add: Receiving (cash in at counter)"
          value={formatPaisa(easy.receiving_paisa ?? 0)}
          cashFlow="in"
          compact={compact}
        />
      )}
      {(easy.owner_cash_out_paisa ?? 0) > 0 && (
        <Row
          label="Less: Head Office" red
          value={`− ${formatPaisa(easy.owner_cash_out_paisa ?? 0)}`}
          cashFlow="out"
          compact={compact}
        />
      )}
      {easy.expenses_paisa > 0 && (
        <Row label="Less: Expenses (cash)" red value={`− ${formatPaisa(easy.expenses_paisa)}`} cashFlow="out" compact={compact} />
      )}
      {(easy.supplier_payments_paisa ?? 0) > 0 && (
        <Row
          label="Less: Supplier payments (cash)" red
          value={`− ${formatPaisa(easy.supplier_payments_paisa ?? 0)}`}
          cashFlow="out"
          compact={compact}
        />
      )}
      {(easy.manual_return_refunds_paisa ?? 0) > 0 && (
        <Row
          label="Less: Manual return refunds" red
          value={`− ${formatPaisa(easy.manual_return_refunds_paisa ?? 0)}`}
          cashFlow="out"
          compact={compact}
        />
      )}
      {easy.safe_drops_paisa > 0 && (
        <Row label="Less: Safe drops" red value={`− ${formatPaisa(easy.safe_drops_paisa)}`} cashFlow="out" compact={compact} />
      )}
      {easy.bank_deposits_paisa > 0 && (
        <Row
          label="Less: Bank deposit today" red
          value={`− ${formatPaisa(easy.bank_deposits_paisa)}`}
          sub="Already taken to the bank — out of the drawer"
          cashFlow="out"
          compact={compact}
        />
      )}
      <div className={`${compact ? "mt-1.5 px-3 py-2" : "mt-2 px-4 py-3"} flex items-baseline justify-between gap-4 rounded-xl ${easy.cash_you_should_have_paisa < 0 ? "bg-red-500/10" : "bg-emerald-500/10"}`}>
        <span className={`${compact ? "text-sm" : "text-base"} font-bold text-ink`}>Cash you should have</span>
        <span className={`${compact ? "text-xl" : "text-2xl"} font-bold tabular-nums ${easy.cash_you_should_have_paisa < 0 ? "text-red-500" : "text-emerald-600"}`}>
          {formatPaisa(easy.cash_you_should_have_paisa)}
        </span>
      </div>
      {easy.cash_you_should_have_paisa < 0 && (
        <p className={`${compact ? "mt-1 text-xs" : "mt-2 text-sm"} font-semibold text-red-500`}>
          Negative because cash refunds/returns today are more than cash sales — cash went out of the drawer.
        </p>
      )}
      {(easy.attribution?.counters.length ?? 0) > 1 &&
        easy.attribution?.counters.map((ct) => (
          <Row
            key={`${ct.branch_id ?? ""}-${ct.counter_no}`}
            label={`${ct.branch_name ? `${ct.branch_name} ` : ""}${tillLabel(ct.counter_no)} drawer`}
            value={formatPaisa(ct.drawer_paisa)}
            compact={compact}
          />
        ))}
      {(easy.attribution?.counters.length ?? 0) > 1 && easy.attribution ? (
        <Row
          label={easy.attribution.unattributed.label}
          value={formatPaisa(easy.attribution.unattributed.drawer_paisa)}
          sub="Charged to no counter"
          compact={compact}
        />
      ) : null}
    </>
  );

  if (compact) {
    const cards: Array<{ label: string; value: string; sub: string; red?: boolean; green?: boolean; cashFlow?: CashFlowDirection }> = [
      {
        label: "Net Sales",
        value: formatPaisa(bucket.net_sales_paisa ?? bucket.total_paisa),
        sub: `${bucket.bills} bill${bucket.bills === 1 ? "" : "s"} · Gross Sales ${formatPaisa(bucket.gross_sales_paisa ?? bucket.total_paisa)} · Returns ${formatPaisa(bucket.returns_paisa)}`,
      },
      { label: "Cash sale", value: formatPaisa(bucket.cash_paisa), sub: bucket.credit_paisa !== 0 ? `Credit given ${formatPaisa(bucket.credit_paisa)} — on customer credit` : "Cash in the drawer", cashFlow: "in" },
      {
        label: "Card + Bank",
        value: formatPaisa(bucket.card_paisa + bucket.bank_transfer_paisa),
        sub: `Card ${formatPaisa(bucket.card_paisa)} · Bank ${formatPaisa(bucket.bank_transfer_paisa)}`,
      },
      blind
        ? { label: "Credit given", value: formatPaisa(bucket.credit_paisa), sub: "On customer credit" }
        : {
            label: "Cash you should have",
            value: formatPaisa(easy.cash_you_should_have_paisa),
            sub: "Should be in the drawer",
            red: easy.cash_you_should_have_paisa < 0,
            green: easy.cash_you_should_have_paisa >= 0,
          },
    ];
    return (
      <div>
        {hideCards ? (
          <div>
            <SectionTitle compact>{saleTitle}</SectionTitle>
            <Row label="Net Sales" value={formatPaisa(bucket.net_sales_paisa ?? bucket.total_paisa)} strong compact />
            <Row label="Cash sale" value={formatPaisa(bucket.cash_paisa)} cashFlow="in" compact />
            {bucket.credit_paisa !== 0 && (
              <Row label="Credit given" value={formatPaisa(bucket.credit_paisa)} sub="On customer credit" compact />
            )}
            <Row label="Card + Bank" value={formatPaisa(bucket.card_paisa + bucket.bank_transfer_paisa)} compact />
          </div>
        ) : (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {cards.map((c) => (
            <div key={c.label} className="rounded-xl border border-line bg-panel2 px-3 py-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wide text-ink">{c.label}</p>
              <p className={`text-xl font-bold tabular-nums ${c.red || c.value.trim().startsWith("-") ? "text-red-500" : c.green ? "text-emerald-600" : "text-ink"}`}>
                {c.value}
                <CashFlowBadge direction={c.cashFlow ?? null} />
              </p>
              <p className="truncate text-[11px] text-muted">{c.sub}</p>
            </div>
          ))}
        </div>
        )}
        <div className="mt-1 grid gap-x-6 md:grid-cols-2">
          <div>
            {paidSection}
            {returnsSection}
            {voidsSection}
          </div>
          <div>
            {entriesSection}
            {drawerSection}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <SectionTitle>{saleTitle}</SectionTitle>
      <div className="flex items-baseline justify-between gap-4 py-2">
        <span className="text-sm text-ink2">
          Net Sales
          <span className="block text-xs text-muted">
            {bucket.bills} bill{bucket.bills === 1 ? "" : "s"}
            {bucket.discount_paisa > 0
              ? ` · Discount given ${formatPaisa(bucket.discount_paisa)}`
              : ""}
          </span>
        </span>
        <span className={`text-2xl font-bold tabular-nums ${bucket.total_paisa < 0 ? "text-red-500" : "text-ink"}`}>
          {formatPaisa(bucket.net_sales_paisa ?? bucket.total_paisa)}
        </span>
      </div>
      {paidSection}
      {returnsSection}
      {entriesSection}
      {voidsSection}
      {drawerSection}
    </div>
  );
}

function DifferenceLine({ countedPaisa, shouldHavePaisa, recorded }: { countedPaisa: number; shouldHavePaisa: number; recorded?: boolean }) {
  const diff = cashDifference(countedPaisa, shouldHavePaisa);
  if (diff.kind === "match") {
    return (
      <p className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-600">
        Cash matches ✓ — counted cash is exactly right.
      </p>
    );
  }
  if (diff.kind === "short") {
    return (
      <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-500">
        Cash is SHORT by {formatPaisa(diff.diffPaisa)} — counted cash is less than it should be.
        {recorded ? " Recorded as a Cash Shortage expense." : ""}
      </p>
    );
  }
  return (
    <p className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-600">
      Cash is EXTRA by {formatPaisa(diff.diffPaisa)} — counted cash is more than it should be.
      {recorded ? " Recorded as Cash Extra income." : ""}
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
  ownCounterNo,
  manageAll = false,
  heldBillsPending,
  onOpenHeldBills,
  targetCountId,
}: {
  date: string;
  /** Apni till identity — is se alag counter select ho to
   *  explicit management close (server manage flag). */
  ownCounterNo?: number | null;
  manageAll?: boolean;
  /** (Owner Dec 29, 2026) The exact session row this close
   *  must land on (the pending Settle popup names the day's
   *  still-open session row). The close routes already honour
   *  it as targetCountId — the save can never drift onto a
   *  different bucket's row. */
  targetCountId?: string | null;
  /** Branch id or "all" (page picker value). */
  branchId: string;
  /** Counter numbers with activity today (for the selector). */
  counters: number[];
  easy: EasyBlock;
  /** (Dec 12) The close that just landed — counter + the branch
   *  the session row actually closed on — so the caller can show
   *  the session-open gate on the right branch. */
  onClosed?: (closed: { counterNo: number; branchId: string | null }) => void;
  /** Counter strip count (server + local holds) when opened
   *  from the till — pending held bills block Shift Close. */
  heldBillsPending?: number;
  onOpenHeldBills?: () => void;
}) {
  const blind = easy.blind_close_enabled;
  const { pending: heldPending, blocking: heldBlocking } =
    useHeldBillsPending(heldBillsPending);
  const isPastDay =
    date !==
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
  const [counterNo, setCounterNo] = useState<number>(ownCounterNo ?? counters[0] ?? 1);
  const [countedRs, setCountedRs] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [closedNow, setClosedNow] = useState<EasyCount | null>(null);
  const [again, setAgain] = useState(false);
  // (Dec 12) The branch the close actually landed on (the server
  // resolves "All branches" to the open session's branch). A
  // re-close ("Count again") names that branch explicitly, so it
  // updates the same row instead of closing whichever session
  // is still open.
  const [closedBranchId, setClosedBranchId] = useState<string | null>(null);
  // (213) Close disposition: counted cash splits into bank deposit
  // + cash kept as tomorrow's opening float.
  const [depositRs, setDepositRs] = useState("");
  const [depositBankId, setDepositBankId] = useState("");
  const [banks, setBanks] = useState<
    { id: string; name: string; balance_paisa?: number; is_card_bank?: boolean }[]
  >([]);
  useEffect(() => {
    let live = true;
    apiGet<{ banks: { id: string; name: string; balance_paisa?: number; is_active?: boolean; is_card_bank?: boolean }[] }>(
      "/api/retail/banks",
    )
      .then((d) => {
        if (!live) return;
        // (218) Drawer deposits go to the bank account, never the
        // separate Card Bank.
        const active = (d.banks ?? []).filter(
          (b) => b.is_active !== false && !b.is_card_bank,
        );
        setBanks(active);
        if (active.length === 1) setDepositBankId(active[0].id);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (ownCounterNo != null && !counters.includes(ownCounterNo)) return;
    if (counters.length > 0 && !counters.includes(counterNo)) {
      setCounterNo(ownCounterNo ?? counters[0]);
    }
  }, [counters, counterNo, ownCounterNo]);

  const existingClose = useMemo(
    () =>
      // (Owner Dec 29, 2026) The recorded close must be THIS
      // bucket's close: matching by counter number alone let a
      // counted row from another branch bucket announce
      // "Session OFF" (with its Rs 0 figures) over the real,
      // still-open session. On a named branch only that
      // branch's row counts; "all" keeps the counter pick (the
      // server already hides a stray row while the real
      // session is open).
      easy.counts.find(
        (c) =>
          c.counter_no === counterNo &&
          (branchId === "all" || (c.branch_id ?? null) === branchId),
      ) ?? null,
    [easy.counts, counterNo, branchId],
  );
  const showClosed = (closedNow ?? existingClose) && !again;
  const countedPaisa = countedRs.trim() === "" ? null : rupeesToPaisa(countedRs);

  async function closeDay() {
    setErr(null);
    if (heldBlocking) {
      setErr(heldBillsShiftCloseMessage(heldPending));
      return;
    }
    if (countedPaisa === null || countedPaisa < 0) {
      setErr("First count the cash in the drawer, then write the amount here.");
      return;
    }
    setBusy(true);
    try {
      const depositPaisa =
        depositRs.trim() === "" ? 0 : (rupeesToPaisa(depositRs) ?? -1);
      if (depositPaisa < 0) {
        setErr("Write a valid bank deposit amount, or leave it empty.");
        setBusy(false);
        return;
      }
      if (depositPaisa > countedPaisa) {
        setErr("Bank deposit cannot be more than the counted cash.");
        setBusy(false);
        return;
      }
      const closeBranchId =
        branchId !== "all" ? branchId : closedBranchId;
      const body = {
        businessDate: date,
        counterNo,
        manageCounter: manageAll || (ownCounterNo != null && counterNo !== ownCounterNo),
        ...(closeBranchId ? { branchId: closeBranchId } : {}),
        ...(targetCountId ? { countId: targetCountId } : {}),
        countedCashPaisa: countedPaisa,
        depositPaisa,
        ...(depositPaisa > 0 && depositBankId ? { depositBankId } : {}),
      };
      const res = blind
        ? await apiPost<{ count: EasyCount }>("/api/retail/day-close/cash-counts", body)
        : await apiPost<{ count: EasyCount }>("/api/retail/day-close/close", body);
      setClosedNow(res.count);
      setAgain(false);
      setCountedRs("");
      setClosedBranchId(res.count.branch_id ?? null);
      // (Dec 8, 2026 — Asan voice) Speak the closed day on this
      // device (AvatarCompanion listens). Fire-and-forget — a
      // missing listener or a TTS failure can never touch the close.
      try {
        window.dispatchEvent(new Event(RETAIL_DAY_CLOSE_COMPLETED_EVENT));
      } catch {
        /* voice is best-effort */
      }
      onClosed?.({ counterNo, branchId: res.count.branch_id ?? null });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The day could not be closed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const closed = closedNow ?? existingClose;

  return (
    <Card title="Close the Shift">
      {showClosed && closed ? (
        <div>
          <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-base font-bold text-emerald-600">
            Shift closed ✓ · Session OFF — {tillLabel(closed.counter_no)}
            {closed.counted_by_name ? ` · closed by ${closed.counted_by_name}` : ""}
          </p>
          <div className="mt-2">
            <Row label="Cash counted" value={formatPaisa(closed.counted_cash_paisa)} strong compact />
            {closed.expected_cash_paisa !== null && (
              <Row label="Cash you should have" value={formatPaisa(closed.expected_cash_paisa)} compact />
            )}
            {(closed.deposit_paisa ?? 0) > 0 && (
              <Row label="Bank deposit" value={formatPaisa(closed.deposit_paisa ?? 0)} compact />
            )}
            {closed.next_float_paisa !== null && closed.next_float_paisa !== undefined && (
              <Row label="Tomorrow opening float" value={formatPaisa(closed.next_float_paisa)} compact />
            )}
          </div>
          {closed.expected_cash_paisa !== null && (
            <DifferenceLine
              countedPaisa={closed.counted_cash_paisa}
              shouldHavePaisa={closed.expected_cash_paisa}
              recorded
            />
          )}
          <button
            type="button"
            className={`${btnGhostCls} mt-3`}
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
          <HeldBillsBlockBanner pending={heldPending} blocking={heldBlocking} onOpenHeldBills={onOpenHeldBills} />
          <ol className="flex flex-col gap-3">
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
                        <option key={n} value={n}>{tillLabel(n)}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </li>
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">3</span>
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-sm text-muted">
                  <strong className="text-ink">Deposit to bank</strong> (Rs, optional)
                  <input
                    className={inputCls}
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    value={depositRs}
                    onChange={(e) => setDepositRs(e.target.value)}
                    aria-label="Bank deposit in rupees"
                  />
                </label>
                {(rupeesToPaisa(depositRs) ?? 0) > 0 && banks.length > 0 && (
                  <label className="text-sm text-muted">
                    Bank
                    <select
                      className={inputCls}
                      value={depositBankId}
                      onChange={(e) => setDepositBankId(e.target.value)}
                      aria-label="Deposit bank"
                    >
                      <option value="">Select bank</option>
                      {banks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                          {b.balance_paisa !== undefined
                            ? ` — ${formatPaisa(b.balance_paisa)}`
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {countedPaisa !== null && countedPaisa >= 0 && (
                  <p className="pb-2 text-sm text-muted">
                    {isPastDay ? "Kept in drawer (next day float):" : "Keep in drawer for tomorrow:"}{" "}
                    <strong className="text-ink">
                      {formatPaisa(
                        Math.max(countedPaisa - (rupeesToPaisa(depositRs) ?? 0), 0),
                      )}
                    </strong>
                  </p>
                )}
              </div>
            </li>
            <li className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">4</span>
              <div>
                <button
                  type="button"
                  className={btnCls}
                  disabled={busy || heldBlocking}
                  onClick={() => void closeDay()}
                >
                  {busy ? "Closing…" : "Shift Close"}
                </button>
                <p className="mt-1 text-sm text-muted">{isPastDay ? "Press this button — this shift will be settled, deposit will go to bank, kept cash becomes the next day's float." : "Press this button — session will close, deposit will go to bank, kept cash becomes tomorrow's float."}</p>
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


/**
 * Counter popup (Classic + Cards): "Shift Close" opens the easy
 * summary + 1-2-3 steps, completable inside the popup; "My
 * Today" opens the same summary view-only. The bill underneath
 * is untouched — the popup only reads (and, for Shift Close,
 * records the count).
 */
export function DayClosePopup({
  mode,
  counterNo,
  branchId,
  onClose,
  onShiftClosed,
  onSessionOpened,
  date: dateProp,
  manageCounter = false,
  heldBillsPending,
  onOpenHeldBills,
  countId,
}: {
  mode: "close" | "today";
  counterNo: number;
  /** (Owner Dec 29, 2026) The exact session row this popup's
   *  close must land on — the pending Settle popup passes the
   *  day's still-open session row id. */
  countId?: string | null;
  /** Management surface (pending settle / owner page): selected
   *  counter hi close ho, identity force na ho. Till popup me
   *  false — apni till identity jeet-ti hai. */
  manageCounter?: boolean;
  branchId: string;
  onClose: () => void;
  /** Today shift closed: counter shows the blocking opening-float
   *  gate immediately (owner Dec 10 ~21:57). Carries the counter
   *  + the branch the session row actually closed on, so the
   *  caller can show the gate on the right branch (owner Dec 12:
   *  after Day Close the session-open screen must appear). */
  onShiftClosed?: (closed: { counterNo: number; branchId: string | null }) => void;
  /** Next session opened from this same screen. */
  onSessionOpened?: () => void;
  /** Pending day settle (owner Dec 10): close a past date with
   *  the same flow. Defaults to today, exactly as before. */
  date?: string;
  heldBillsPending?: number;
  onOpenHeldBills?: () => void;
}) {
  const [data, setData] = useState<DayCloseFetch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closedSession, setClosedSession] = useState<{ counterNo: number; branchId: string | null } | null>(null);
  const today = currentShiftDate();
  const date = dateProp ?? today;
  const isPastDay = date !== today;
  const dateLabel = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

  // Esc closes the popup (owner Dec 6).
  useEscapeClose(true, onClose);

  const load = useCallback(async () => {
    try {
      // (Dec 15 audit) This counter's drawer: pass the counter so
      // My Today / Shift Close show THIS counter's sales (split
      // cash leg included), attributed entries, movements and
      // float — the same figure the stored close snapshots.
      // Branch-wide entries are never charged to every counter.
      const query = new URLSearchParams({
        date,
        counter: String(counterNo),
      });
      // Scope must match the session drawer exactly (Dec 15
      // retest: branch was not passed, so My Today charged
      // branch-level entries to this counter while the drawer
      // did not — three different "Cash you should have").
      if (branchId && branchId !== "all") query.set("branch", branchId);
      if (manageCounter) query.set("manage", "1");
      const res = await apiGet<DayCloseFetch>(`/api/retail/day-close?${query.toString()}`);
      setData(res);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load today's figures.");
    }
  }, [date, counterNo, branchId, manageCounter]);
  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch today's figures in place.
  useRetailRefresh(() => load());

  const counters = useMemo(() => {
    const fromData = (data?.counters ?? []).map((c) => c.counter_no);
    // Apni till hamesha list mein pehle (owner till 99 session
    // khulne se pehle data mein nahi hoti — warna popup Counter 1
    // par gir kar counter ki session close kar deta).
    return [counterNo, ...fromData.filter((n) => n !== counterNo)];
  }, [data, counterNo]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "close" ? "Shift Close" : "My Today"}
      onClick={onClose}
    >
      <div
        className="max-h-[94vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-line bg-panel p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`${mode === "today" ? "mb-2" : "mb-3"} flex items-center justify-between`}>
          <h2 className="text-lg font-bold text-ink">
            {mode === "close"
              ? isPastDay
                ? `Shift Close — ${dateLabel}`
                : "Shift Close"
              : "My Today"}
          </h2>
          <DialogCloseButton
            onClose={onClose}
            label={mode === "close" ? "Close Shift Close" : "Close my today"}
          />
        </div>
        {error && (
          <p className="rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-sm text-muted">Loading today&apos;s figures…</p>}
        {data && (mode === "today" ? (
          <EasySummary bucket={data.consolidated} easy={data.easy} compact />
        ) : (
          // Owner Dec 10 ~21:56: Shift Close popup wide one-screen
          // like My Today — left Close the Shift, right summary.
          <div className="grid items-start gap-4 lg:grid-cols-[360px_1fr] [&>div>section]:p-3 [&_.card-body]:mt-1">
            <div>
              <DayCloseSteps
                date={date}
                branchId={branchId || "all"}
                counters={counters}
                easy={data.easy}
                ownCounterNo={counterNo}
                manageAll={manageCounter}
                targetCountId={countId ?? null}
                heldBillsPending={heldBillsPending}
                onOpenHeldBills={onOpenHeldBills}
                onClosed={(closed) => {
                  void load();
                  if (!isPastDay) {
                    // Same screen (owner Dec 17): Session ON saaf,
                    // Session OFF clear, opening float + Open
                    // Session button yahin — popup band nahi hota.
                    setClosedSession(closed);
                    onShiftClosed?.(closed);
                  }
                }}
              />
              {closedSession && !isPastDay && (
                <div className="mt-2 [&>section]:p-3 [&_.card-body]:mt-1">
                  <p className="mb-1.5 rounded-xl border border-line bg-raised px-3 py-1.5 text-sm font-extrabold text-ink">
                    Session OFF — open the next session with opening float
                  </p>
                  <SessionCard
                    compact
                    date={date}
                    counterNo={closedSession.counterNo}
                    manageCounter={manageCounter || closedSession.counterNo !== counterNo}
                    branchId={closedSession.branchId ?? branchId ?? "all"}
                    onChanged={() => {
                      setClosedSession(null);
                      void load();
                      onSessionOpened?.();
                    }}
                  />
                </div>
              )}
            </div>
            <div>
              <Card title={isPastDay ? `${dateLabel} Summary` : "Today's Summary"}>
                <EasySummary bucket={data.consolidated} easy={data.easy} compact hideCards saleTitle={isPastDay ? `${dateLabel} Sale` : undefined} />
              </Card>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export interface DrawerNoteExpected {
  float_paisa: number;
  cash_sale_paisa: number;
  money_received_paisa: number;
  receiving_paisa?: number;
  owner_cash_out_paisa?: number;
  expenses_paisa: number;
  safe_drops_paisa: number;
  expected_cash_paisa: number;
}

export interface DrawerNoteCount {
  id: string;
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  float_paisa: number;
  counted_cash_paisa: number | null;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  counted_by_name: string | null;
  note: string | null;
  denominations_paisa: Record<string, number> | null;
  created_at: string;
}

interface DrawerNoteData {
  date: string;
  counter_no: number;
  branch_filter: string;
  blind_close_enabled: boolean;
  default_float_paisa: number;
  expected: DrawerNoteExpected | null;
  counts: DrawerNoteCount[];
}

function denomLabel(denomPaisa: number): string {
  const rs = denomPaisa / 100;
  return `Rs ${rs.toLocaleString("en-PK")}${denomPaisa >= 1000 ? " note" : " coin"}`;
}

function denomBreakdownText(denoms: Record<string, number> | null): string {
  if (!denoms || Object.keys(denoms).length === 0) return "Typed total";
  return PK_DENOMINATIONS_PAISA.filter((d) => (denoms[String(d)] ?? 0) > 0)
    .map((d) => `${denomLabel(d)} × ${denoms[String(d)]}`)
    .join(" · ");
}

function fmtCountTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-PK", { hour: "2-digit", minute: "2-digit" });
}

/**
 * Cash Drawer Note (owner Dec 8 ~05:17: "din ke end par kitna cash
 * hona chahiye vs kitna hai, farq ek nazar mein dikhe").
 *
 * One card on the Shift Close page, per counter: the expected cash
 * breakdown (opening float + cash sale + money received − expenses
 * − safe drops = Cash you should have — the same figures the easy
 * close snapshots, so the live difference can never disagree with
 * the stored variance), the drawer counted by notes/coins with the
 * total adding up live, and the difference at a glance — SHORT in
 * red, EXTRA in green, Balanced in green. Saving writes the same
 * retail_cash_counts row the 1-2-3 close writes (with the
 * denomination breakdown + counted-by + time), so the note is
 * visible again when the day is reopened.
 *
 * Blind close: the expected figure and the live difference stay
 * hidden until the counted amount is submitted (the blind
 * property) — the card then reveals them from the submit response.
 * This card replaces the old blind-only BlindCashCard on the page:
 * float-only recording, counted submit, reveal and the counts list
 * all live here now, for both modes.
 */
export function CashDrawerNote({
  date,
  branchId,
  counters,
  onSaved,
  ownCounterNo,
  manageAll = false,
}: {
  date: string;
  ownCounterNo?: number | null;
  manageAll?: boolean;
  /** Branch id or "all" (page picker value). */
  branchId: string;
  /** Counter numbers with activity today (for the selector). */
  counters: number[];
  onSaved?: () => void;
}) {
  const [counterNo, setCounterNo] = useState<number>(ownCounterNo ?? counters[0] ?? 1);
  const [data, setData] = useState<DrawerNoteData | null>(null);
  const [floatRs, setFloatRs] = useState("");
  const [denomCounts, setDenomCounts] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState<DrawerNoteCount | null>(null);
  const { pending: heldPending, blocking: heldBlocking } = useHeldBillsPending();
  const [again, setAgain] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ date, counter: String(counterNo) });
      if (branchId !== "all") query.set("branch", branchId);
      if (manageAll || (ownCounterNo != null && counterNo !== ownCounterNo)) query.set("manage", "1");
      const res = await apiGet<DrawerNoteData>(
        `/api/retail/day-close/drawer-note?${query.toString()}`,
      );
      setData(res);
      if (res.default_float_paisa > 0) {
        setFloatRs((prev) => (prev === "" ? String(res.default_float_paisa / 100) : prev));
      }
    } catch {
      setData(null);
    }
  }, [date, counterNo, branchId, manageAll, ownCounterNo]);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (ownCounterNo != null && !counters.includes(ownCounterNo)) return;
    if (counters.length > 0 && !counters.includes(counterNo)) {
      setCounterNo(ownCounterNo ?? counters[0]);
    }
  }, [counters, counterNo, ownCounterNo]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  const blind = data?.blind_close_enabled === true;
  const expected = data?.expected ?? null;

  const denomCountsPaisa = useMemo(() => {
    const out: Record<string, number> = {};
    for (const d of PK_DENOMINATIONS_PAISA) {
      const raw = denomCounts[d] ?? "";
      const n = raw.trim() === "" ? 0 : Number(raw);
      if (Number.isInteger(n) && n > 0) out[String(d)] = n;
    }
    return out;
  }, [denomCounts]);
  const hasTyped = useMemo(
    () => Object.values(denomCounts).some((v) => v.trim() !== ""),
    [denomCounts],
  );
  const countedTotalPaisa = useMemo(
    () => denominationsTotalPaisa(denomCountsPaisa),
    [denomCountsPaisa],
  );

  const floatPaisa = useMemo(() => {
    if (floatRs.trim() === "") return expected?.float_paisa ?? 0;
    return rupeesToPaisa(floatRs);
  }, [floatRs, expected]);

  // Live expected with the typed float (non-blind only): the
  // breakdown lines come from the server; only the float is
  // editable, and the close route uses the same rule (a typed
  // float over 0 replaces the recorded one).
  const liveExpectedPaisa = useMemo(() => {
    if (!expected || floatPaisa === null) return null;
    return cashYouShouldHavePaisa({
      floatPaisa,
      cashSalePaisa: expected.cash_sale_paisa,
      moneyReceivedPaisa: expected.money_received_paisa,
      receivingPaisa: expected.receiving_paisa ?? 0,
      ownerCashOutPaisa: expected.owner_cash_out_paisa ?? 0,
      expensesPaisa: expected.expenses_paisa,
      safeDropsPaisa: expected.safe_drops_paisa,
    });
  }, [expected, floatPaisa]);

  const savedForCounter = useMemo(
    () =>
      (data?.counts ?? [])
        .filter((c) => c.counter_no === counterNo)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
    [data, counterNo],
  );
  const latestCounted = useMemo(
    () => savedForCounter.find((c) => c.counted_cash_paisa !== null) ?? null,
    [savedForCounter],
  );
  const showSaved = (reveal ?? latestCounted) && !again;

  function resetForm() {
    setDenomCounts({});
    setNote("");
  }

  async function submit(counted: boolean) {
    setErr(null);
    if (floatPaisa === null || floatPaisa < 0) {
      setErr("Enter a valid opening float amount, or leave it empty.");
      return;
    }
    if (counted && heldBlocking) {
      setErr(heldBillsShiftCloseMessage(heldPending));
      return;
    }
    if (counted && !hasTyped) {
      setErr("Count the notes and coins in the drawer first, then save.");
      return;
    }
    setBusy(true);
    try {
      const body = {
        businessDate: date,
        counterNo,
        manageCounter: manageAll || (ownCounterNo != null && counterNo !== ownCounterNo),
        ...(branchId !== "all" ? { branchId } : {}),
        floatPaisa,
        ...(counted
          ? {
              countedCashPaisa: countedTotalPaisa,
              denominations: denomCountsPaisa,
            }
          : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      };
      const res = blind
        ? await apiPost<{ count: DrawerNoteCount }>("/api/retail/day-close/cash-counts", body)
        : await apiPost<{ count: DrawerNoteCount }>("/api/retail/day-close/close", body);
      setReveal(res.count);
      setAgain(false);
      resetForm();
      await load();
      onSaved?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The drawer note could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Cash Drawer Note">
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        Count the drawer by notes and coins — the total adds up as you type, and the
        difference against the cash that should be there shows at once. Short is red,
        extra is green.
      </p>
      <div className="mt-3 max-w-xl">
        <HeldBillsBlockBanner pending={heldPending} blocking={heldBlocking} />
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        {counters.length > 1 && (
          <label className="text-sm text-muted">
            Counter
            <select
              className={inputCls}
              value={counterNo}
              onChange={(e) => {
                setCounterNo(Number(e.target.value) || 1);
                setReveal(null);
                setAgain(false);
              }}
              aria-label="Counter number"
            >
              {counters.map((n) => (
                <option key={n} value={n}>{tillLabel(n)}</option>
              ))}
            </select>
          </label>
        )}
        {counters.length <= 1 && (
          <span className="text-sm text-muted">
            {tillLabel(counterNo)}
          </span>
        )}
        <label className="text-sm text-muted">
          Opening float (Rs, optional)
          <input
            className={inputCls}
            type="text"
            inputMode="decimal"
            placeholder="0"
            value={floatRs}
            onChange={(e) => setFloatRs(e.target.value)}
          />
        </label>
      </div>

      {!blind && expected && (
        <div className="mt-4 max-w-xl">
          <SectionTitle>Cash you should have</SectionTitle>
          {expected.float_paisa > 0 && (
            <Row label="Opening float" value={formatPaisa(expected.float_paisa)} />
          )}
          <Row label="Cash sale" value={formatPaisa(expected.cash_sale_paisa)} />
          {expected.money_received_paisa > 0 && (
            <Row label="Cash received from customers" value={formatPaisa(expected.money_received_paisa)} />
          )}
          {(expected.receiving_paisa ?? 0) > 0 && (
            <Row label="Add: Receiving (cash in at counter)" value={formatPaisa(expected.receiving_paisa ?? 0)} />
          )}
          {(expected.owner_cash_out_paisa ?? 0) > 0 && (
            <Row label="Less: Head Office" red value={`− ${formatPaisa(expected.owner_cash_out_paisa ?? 0)}`} />
          )}
          {expected.expenses_paisa > 0 && (
            <Row label="Less: Expenses" value={`− ${formatPaisa(expected.expenses_paisa)}`} />
          )}
          {expected.safe_drops_paisa > 0 && (
            <Row label="Less: Safe drops" red value={`− ${formatPaisa(expected.safe_drops_paisa)}`} />
          )}
          <div className={`mt-2 flex items-baseline justify-between gap-4 rounded-xl px-4 py-3 ${(liveExpectedPaisa ?? expected.expected_cash_paisa) < 0 ? "bg-red-500/10" : "bg-emerald-500/10"}`}>
            <span className="text-base font-bold text-ink">Cash you should have</span>
            <span className={`text-2xl font-bold tabular-nums ${(liveExpectedPaisa ?? expected.expected_cash_paisa) < 0 ? "text-red-500" : "text-emerald-600"}`}>
              {formatPaisa(liveExpectedPaisa ?? expected.expected_cash_paisa)}
            </span>
          </div>
        </div>
      )}

      {showSaved && (reveal ?? latestCounted) ? (
        <div className="mt-4">
          {(() => {
            const saved = reveal ?? latestCounted!;
            return (
              <>
                <p
                  className={`rounded-xl border px-4 py-3 text-base font-bold ${
                    saved.variance_paisa === 0
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
                      : (saved.variance_paisa ?? 0) < 0
                        ? "border-red-500/30 bg-red-500/10 text-red-500"
                        : "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
                  }`}
                >
                  Drawer note saved — {tillLabel(saved.counter_no)}
                  {saved.counted_by_name ? ` · counted by ${saved.counted_by_name}` : ""}
                  {saved.created_at ? ` · ${fmtCountTime(saved.created_at)}` : ""}
                </p>
                <div className="mt-3 max-w-xl">
                  <Row label="Cash counted" value={formatPaisa(saved.counted_cash_paisa ?? 0)} strong />
                  {saved.expected_cash_paisa !== null && (
                    <Row label="Cash you should have" value={formatPaisa(saved.expected_cash_paisa)} />
                  )}
                  {saved.denominations_paisa && (
                    <p className="py-1.5 text-xs text-muted">
                      {denomBreakdownText(saved.denominations_paisa)}
                    </p>
                  )}
                  {saved.note && (
                    <p className="py-1.5 text-xs text-muted">Note: {saved.note}</p>
                  )}
                </div>
                {saved.expected_cash_paisa !== null && (
                  <DifferenceLine
                    countedPaisa={saved.counted_cash_paisa ?? 0}
                    shouldHavePaisa={saved.expected_cash_paisa}
                    recorded
                  />
                )}
                <button
                  type="button"
                  className={`${btnGhostCls} mt-3`}
                  onClick={() => {
                    setAgain(true);
                    setReveal(null);
                  }}
                >
                  Count again
                </button>
              </>
            );
          })()}
        </div>
      ) : (
        <div
          className="mt-4"
          onKeyDown={(e) =>
            handleEnterToNextField(e, () => {
              if (!busy) void submit(true);
            })
          }
        >
          <p className="text-xs font-bold uppercase tracking-wide text-muted">
            Count the drawer
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            {PK_DENOMINATIONS_PAISA.map((d) => {
              const countRaw = denomCounts[d] ?? "";
              const n = countRaw.trim() === "" ? 0 : Number(countRaw);
              const lineTotal = Number.isInteger(n) && n > 0 ? d * n : 0;
              return (
                <label key={d} className="w-[calc(50%-0.375rem)] text-sm text-muted sm:w-40">
                  {denomLabel(d)}
                  <span className="mt-1 flex items-center gap-2">
                    <input
                      className={`${inputCls} w-20 text-right tabular-nums`}
                      type="number"
                      min={0}
                      step={1}
                      placeholder="0"
                      value={countRaw}
                      aria-label={`Count of ${denomLabel(d)}`}
                      onChange={(e) =>
                        setDenomCounts((prev) => ({ ...prev, [d]: e.target.value }))
                      }
                    />
                    <span className="min-w-0 flex-1 truncate text-right text-sm tabular-nums text-ink">
                      {lineTotal > 0 ? formatPaisa(lineTotal) : "—"}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="mt-3 flex max-w-xl items-baseline justify-between gap-4 rounded-xl bg-panel px-4 py-3">
            <span className="text-base font-bold text-ink">Counted cash</span>
            <span className="text-2xl font-bold tabular-nums text-ink">
              {formatPaisa(countedTotalPaisa)}
            </span>
          </div>
          {!blind && liveExpectedPaisa !== null && hasTyped && (
            <div className="max-w-xl">
              <DifferenceLine countedPaisa={countedTotalPaisa} shouldHavePaisa={liveExpectedPaisa} />
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Note (optional)
              <input
                className={inputCls}
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Anything to note about this count"
              />
            </label>
            {blind && (
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={() => void submit(false)}
              >
                Record Float Only
              </button>
            )}
            <button
              type="button"
              className={btnCls}
              disabled={busy || heldBlocking}
              onClick={() => void submit(true)}
            >
              {busy ? "Saving…" : blind ? "Submit Counted Cash" : "Save Drawer Note"}
            </button>
          </div>
        </div>
      )}

      {err && (
        <p className="mt-3 max-w-xl rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
          {err}
        </p>
      )}

      {savedForCounter.length > 0 && (
        <div className={`${tableWrapCls} mt-5`}>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">
            Drawer notes today — {tillLabel(counterNo)}
          </p>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Time</th>
                <th className={thNumCls}>Float</th>
                <th className={thNumCls}>Counted</th>
                <th className={thNumCls}>Should have</th>
                <th className={thNumCls}>Difference</th>
                <th className={thCls}>Counted by</th>
              </tr>
            </thead>
            <tbody>
              {savedForCounter.map((row) => (
                <tr key={row.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{fmtCountTime(row.created_at)}</td>
                  <td className={tdNumCls}>{formatPaisa(row.float_paisa)}</td>
                  <td className={tdNumCls}>
                    {row.counted_cash_paisa === null ? "—" : formatPaisa(row.counted_cash_paisa)}
                  </td>
                  <td className={tdNumCls}>
                    {row.expected_cash_paisa === null ? "—" : formatPaisa(row.expected_cash_paisa)}
                  </td>
                  <td className={tdNumCls}>
                    {row.variance_paisa === null ? (
                      "—"
                    ) : row.variance_paisa === 0 ? (
                      <span className="font-semibold text-emerald-600">Balanced</span>
                    ) : row.variance_paisa < 0 ? (
                      <span className="font-semibold text-red-500">
                        Short {formatPaisa(-row.variance_paisa)}
                      </span>
                    ) : (
                      <span className="font-semibold text-emerald-600">
                        Extra {formatPaisa(row.variance_paisa)}
                      </span>
                    )}
                  </td>
                  <td className={tdCls}>{row.counted_by_name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {savedForCounter
            .filter((r) => r.denominations_paisa)
            .slice(0, 1)
            .map((r) => (
              <p key={r.id} className="mt-2 text-xs text-muted">
                Latest breakdown: {denomBreakdownText(r.denominations_paisa)}
                {r.note ? ` · Note: ${r.note}` : ""}
              </p>
            ))}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Previous shift closing first (owner Dec 25, 2026): a shift whose
// Shift Close was forgotten stays open — NO auto-close, the system
// never fills in the counted cash. When the next shift is started,
// this closing step comes FIRST: the cashier sees the old day's
// figures, counts the cash, writes the counted amount himself and
// saves the closing through the normal Shift Close route. Only
// then does the new session open (its float carried from that
// closing). Oldest pending shift first, one at a time.
// ---------------------------------------------------------------------------

export interface PendingPreviousCloseInfo {
  count_id: string;
  business_date: string;
  branch_id: string | null;
  float_paisa: number;
  expected_paisa: number;
}

function shiftDateLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function PreviousShiftCloseStep({
  pending,
  pendingCount,
  counterNo,
  branchId,
  blind,
  manageCounter = false,
  canClearStuck = false,
  currentSessionOpen = false,
  onClosed,
}: {
  pending: PendingPreviousCloseInfo;
  /** How many previous shifts are still open, this one included. */
  pendingCount: number;
  counterNo: number;
  /** Page picker value ("all" or a branch id). The pending
   *  shift's own branch wins when the server reported one. */
  branchId: string;
  blind: boolean;
  manageCounter?: boolean;
  /** (Owner Dec 27, 2026) The owner-only one-click escape shows
   *  only for the owner; the server enforces the same rule. */
  canClearStuck?: boolean;
  /** (Owner Dec 30, 2026) Today's session is already open
   *  beside the old one (parallel rows): the step is offered
   *  anyway — closing the old shift here never touches
   *  today's session — and the heading says so instead of
   *  claiming a new shift is waiting to open. */
  currentSessionOpen?: boolean;
  onClosed: (closed: { countedPaisa: number; nextFloatPaisa: number | null }) => void;
}) {
  const [countedRs, setCountedRs] = useState("");
  const [depositRs, setDepositRs] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [clearArmed, setClearArmed] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const countedPaisa = countedRs.trim() === "" ? null : rupeesToPaisa(countedRs);

  async function clearStuckShift() {
    setErr(null);
    setClearBusy(true);
    try {
      const res = await apiPost<{
        count: EasyCount;
        cleared_count_ids: string[];
      }>("/api/retail/day-close/session", {
        action: "clear_stuck",
        countId: pending.count_id,
      });
      try {
        window.dispatchEvent(new Event(RETAIL_DAY_CLOSE_COMPLETED_EVENT));
      } catch {
        /* voice is best-effort */
      }
      onClosed({
        countedPaisa: res.count.counted_cash_paisa,
        nextFloatPaisa: res.count.next_float_paisa ?? null,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "This shift could not be cleared. Try again.");
      setClearArmed(false);
    } finally {
      setClearBusy(false);
    }
  }

  async function closePreviousShift() {
    setErr(null);
    if (countedPaisa === null || countedPaisa < 0) {
      setErr("First count the cash in the drawer, then write the amount here.");
      return;
    }
    const depositPaisa = depositRs.trim() === "" ? 0 : (rupeesToPaisa(depositRs) ?? -1);
    if (depositPaisa < 0) {
      setErr("Write a valid bank deposit amount, or leave it empty.");
      return;
    }
    if (depositPaisa > countedPaisa) {
      setErr("Bank deposit cannot be more than the counted cash.");
      return;
    }
    setBusy(true);
    try {
      const body = {
        businessDate: pending.business_date,
        counterNo,
        manageCounter,
        // (Owner Dec 27, 2026) Close THIS row — the one on screen.
        countId: pending.count_id,
        ...(pending.branch_id
          ? { branchId: pending.branch_id }
          : branchId !== "all"
            ? { branchId }
            : {}),
        countedCashPaisa: countedPaisa,
        depositPaisa,
      };
      const res = blind
        ? await apiPost<{ count: EasyCount }>("/api/retail/day-close/cash-counts", body)
        : await apiPost<{ count: EasyCount }>("/api/retail/day-close/close", body);
      try {
        window.dispatchEvent(new Event(RETAIL_DAY_CLOSE_COMPLETED_EVENT));
      } catch {
        /* voice is best-effort */
      }
      onClosed({
        countedPaisa: res.count.counted_cash_paisa,
        nextFloatPaisa: res.count.next_float_paisa ?? null,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The previous shift could not be closed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-base font-bold text-ink">
        A previous shift is still open — {tillLabel(counterNo)}&apos;s shift of{" "}
        {shiftDateLabel(pending.business_date)} was never closed.{" "}
        {currentSessionOpen
          ? "Close it here whenever you are ready — today's session stays open and is not affected."
          : "It does not stop today's work: the new session below can open now, and this shift can be closed here at any time. Its cash stays in its own account."}
        {pendingCount > 1
          ? ` ${pendingCount} previous shifts are waiting — oldest first.`
          : ""}
      </p>
      <div className="mt-3">
        <Row label="Opening float" value={formatPaisa(pending.float_paisa)} compact />
        <Row label="Cash you should have" value={formatPaisa(pending.expected_paisa)} strong compact />
      </div>
      <ol className="mt-3 flex flex-col gap-3">
        <li className="flex gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">1</span>
          <p className="pt-0.5 text-base text-ink">
            <strong>Count the cash</strong> in the drawer for that shift.
          </p>
        </li>
        <li className="flex gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">2</span>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              <strong className="text-ink">Write the counted cash here</strong> (Rs)
              <input
                className={inputCls}
                type="text"
                inputMode="decimal"
                placeholder="Count the drawer"
                value={countedRs}
                autoFocus
                onChange={(e) => setCountedRs(e.target.value)}
                aria-label="Counted cash for the previous shift in rupees"
              />
            </label>
            <label className="text-sm text-muted">
              Bank deposit (Rs, if any)
              <input
                className={inputCls}
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={depositRs}
                onChange={(e) => setDepositRs(e.target.value)}
                aria-label="Bank deposit from the counted cash in rupees"
              />
            </label>
          </div>
        </li>
        <li className="flex gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">3</span>
          <div className="pt-0.5">
            <button
              type="button"
              className={btnCls}
              disabled={busy}
              onClick={() => void closePreviousShift()}
            >
              {busy ? "Closing…" : "Shift Close — save this closing"}
            </button>
            {countedPaisa !== null && countedPaisa >= 0 && (
              <DifferenceLine
                countedPaisa={countedPaisa}
                shouldHavePaisa={pending.expected_paisa}
              />
            )}
          </div>
        </li>
      </ol>
      {canClearStuck && (
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-sm text-muted">
            <strong className="text-ink">Owner — is this old shift stuck?</strong>{" "}
            Clear it in one click at the cash it should have (
            {formatPaisa(Math.max(pending.expected_paisa, 0))}). The day is
            settled as it is, with no difference, and the clear is written in
            the audit log. No counting is needed.
          </p>
          {clearArmed ? (
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className={btnCls}
                disabled={clearBusy}
                onClick={() => void clearStuckShift()}
              >
                {clearBusy ? "Clearing…" : "Yes, clear this shift"}
              </button>
              <button
                type="button"
                className={btnCls}
                disabled={clearBusy}
                onClick={() => setClearArmed(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={`${btnCls} mt-2`}
              disabled={busy}
              onClick={() => setClearArmed(true)}
            >
              Clear this stuck shift (owner)
            </button>
          )}
        </div>
      )}
      {err && (
        <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
          {err}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Session open/close (213, owner Dec 9: "session open close wala b
// scene bnao float mn opening kr k phr session on ho hr day ka").
// Opening float first, then the session is ON for the day; Day
// Close closes it. One session per counter per day.
// ---------------------------------------------------------------------------

export interface CashSessionState {
  state: "not_open" | "open" | "closed";
  float_paisa: number;
  counted_cash_paisa: number | null;
  deposit_paisa: number;
  next_float_paisa: number | null;
  opened_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  suggested_float_paisa: number | null;
  /** (235) The float this session MUST open with, or null when the
   *  float is free (setting OFF or no previous close). */
  opening_float_locked_paisa?: number | null;
  opening_float_from_last_close?: boolean;
  /** (Owner Dec 31, 2026) This session was closed by Shift
   *  Auto Close — the card tags it "Auto closed". */
  auto_closed?: boolean;
}

export function SessionCard({
  date,
  counterNo,
  branchId,
  onChanged,
  manageCounter = false,
  compact = false,
  onAlreadyOpen,
}: {
  /** Explicit business date (Day Close past-day settle, Dashboard).
   *  Omit for "today": the server then resolves the SHIFT date
   *  itself (tenant shift settings), so the card and the counter
   *  gate can never disagree between midnight and shift end —
   *  the calendar-date card opened next-day sessions while the
   *  gate stayed shut (drive-proven Dec 19, 2026). */
  date?: string;
  counterNo: number;
  branchId: string;
  onChanged?: () => void;
  /** Card load par session pehle se ON mile to parent popup
   *  band kare (owner Dec 19: Session ON popup gaib nahi
   *  Counter2 — gate purani not_open verdict par atka tha,
   *  card ON dikha raha tha, band karne wala koi nahi tha). */
  onAlreadyOpen?: (floatPaisa: number) => void;
  manageCounter?: boolean;
  /** Same-screen after Shift Close: Open Session button must be
   *  visible at 1366x768 without popup scroll. */
  compact?: boolean;
}) {
  const [session, setSession] = useState<CashSessionState | null>(null);
  // Server counter is the truth (owner Dec 19, 2026): the card
  // title + open body use the counter_no the session API
  // resolved, never a stale device/prop number.
  const [serverCounterNo, setServerCounterNo] = useState<number | null>(null);
  const shownCounterNo = serverCounterNo ?? counterNo;
  const [suggested, setSuggested] = useState(0);
  const [locked, setLocked] = useState<number | null>(null);
  const [floatRs, setFloatRs] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // (Owner Dec 31, 2026 — easy-method order, superseding the
  // Dec 25 close-first rule) Previous shifts still open are
  // offered for closing in PreviousShiftCloseStep, but they no
  // longer hide or block the open form below: the new session
  // opens right away and each shift keeps its own hisaab.
  const [pendingCloses, setPendingCloses] = useState<PendingPreviousCloseInfo[]>([]);
  const [blindClose, setBlindClose] = useState(false);
  const [canClearStuck, setCanClearStuck] = useState(false);
  // (Owner Dec 31, 2026) This system's counter number vs the
  // signed-in till: a different counter seat's login never
  // opens a session on this machine (hisaab mix guard).
  const [deviceMismatch, setDeviceMismatch] = useState<string | null>(null);
  const [justClosed, setJustClosed] = useState<{
    countedPaisa: number;
    nextFloatPaisa: number | null;
  } | null>(null);
  const onAlreadyOpenRef = useRef(onAlreadyOpen);
  onAlreadyOpenRef.current = onAlreadyOpen;

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ counter: String(counterNo), device: String(readDeviceCounterNo()) });
      if (date) query.set("date", date);
      if (branchId !== "all") query.set("branch", branchId);
      if (manageCounter) query.set("manage", "1");
      const res = await apiGet<{
        session: CashSessionState;
        counter_no?: number;
        suggested_float_paisa: number;
        opening_float_locked_paisa?: number | null;
        pending_previous_close?: PendingPreviousCloseInfo[];
        blind_close_enabled?: boolean;
        can_clear_stuck?: boolean;
        device_counter_mismatch?: string | null;
      }>(`/api/retail/day-close/session?${query.toString()}`);
      setDeviceMismatch(res.device_counter_mismatch ?? null);
      if (typeof res.counter_no === "number") setServerCounterNo(res.counter_no);
      setPendingCloses(res.pending_previous_close ?? []);
      setBlindClose(res.blind_close_enabled === true);
      setCanClearStuck(res.can_clear_stuck === true);
      setSession(res.session);
      if (res.session.state === "open") onAlreadyOpenRef.current?.(res.session.float_paisa);
      setSuggested(res.suggested_float_paisa ?? 0);
      // (235) The server is the truth: when it locks the float,
      // the field shows the kept amount and cannot be changed.
      setLocked(res.opening_float_locked_paisa ?? null);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Session could not be loaded.");
    }
  }, [date, counterNo, branchId, manageCounter]);
  useEffect(() => {
    void load();
  }, [load]);

  async function openSession(floatPaisa: number) {
    setBusy(true);
    setErr(null);
    try {
      await apiPost("/api/retail/day-close/session", {
        action: "open",
        ...(date ? { businessDate: date } : {}),
        counterNo: shownCounterNo,
        deviceCounterNo: readDeviceCounterNo(),
        manageCounter,
        ...(branchId !== "all" ? { branchId } : {}),
        floatPaisa,
      });
      setFloatRs("");
      await load();
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Session could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  async function reopenSession(floatPaisa?: number) {
    setBusy(true);
    setErr(null);
    try {
      await apiPost("/api/retail/day-close/session", {
        action: "reopen",
        ...(date ? { businessDate: date } : {}),
        counterNo: shownCounterNo,
        deviceCounterNo: readDeviceCounterNo(),
        manageCounter,
        ...(branchId !== "all" ? { branchId } : {}),
        ...(floatPaisa !== undefined ? { floatPaisa } : {}),
      });
      setFloatRs("");
      await load();
      onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Session could not be re-opened.");
    } finally {
      setBusy(false);
    }
  }

  if (!session) {
    return (
      <Card title="Session">
        <p className="text-sm text-muted">{err ?? "Loading session…"}</p>
      </Card>
    );
  }
  return (
    <Card title={`Session — ${tillLabel(shownCounterNo)}`}>
      {deviceMismatch && (
        <p className="mb-3 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-base font-bold text-red-600">
          {deviceMismatch}
        </p>
      )}
      {session.state === "open" && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-base font-bold text-emerald-600">
          Session ON ✓ · Opening float {formatPaisa(session.float_paisa)}
          {session.opened_by_name ? ` · opened by ${session.opened_by_name}` : ""}
        </p>
      )}
      {pendingCloses.length > 0 && (
        <PreviousShiftCloseStep
          pending={pendingCloses[0]}
          pendingCount={pendingCloses.length}
          counterNo={shownCounterNo}
          branchId={branchId}
          blind={blindClose}
          manageCounter={manageCounter}
          canClearStuck={canClearStuck}
          currentSessionOpen={session.state === "open"}
          onClosed={(closedInfo) => {
            setJustClosed(closedInfo);
            void load();
            onChanged?.();
          }}
        />
      )}
      {justClosed && session.state !== "open" && (
        <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-base font-bold text-emerald-600">
          Previous shift closed ✓ · Counted {formatPaisa(justClosed.countedPaisa)}
          {justClosed.nextFloatPaisa !== null
            ? ` · Opening float for the new shift: ${formatPaisa(justClosed.nextFloatPaisa)}`
            : ""}
        </p>
      )}
      {session.state === "closed" && (
        <div>
          {!compact && (
          <p className="rounded-xl border border-line bg-raised px-4 py-3 text-base font-bold text-ink">
            Session closed{session.auto_closed ? " · Auto closed" : ""} · Counted{" "}
            {session.counted_cash_paisa !== null
              ? formatPaisa(session.counted_cash_paisa)
              : "—"}
            {session.deposit_paisa > 0
              ? ` · Bank deposit ${formatPaisa(session.deposit_paisa)}`
              : ""}
            {session.next_float_paisa !== null
              ? ` · Tomorrow float ${formatPaisa(session.next_float_paisa)}`
              : ""}
          </p>
          )}
          <p className={compact ? "text-sm font-bold text-ink" : "mt-3 text-base text-ink"}>
            <strong>Open the next session</strong>{compact ? " — opening float" : " — write the opening float (cash already in the drawer), then punching starts."}
          </p>
          <div
            className={`${compact ? "mt-1.5" : "mt-3"} flex flex-wrap items-end gap-2`}
            onKeyDown={(e) =>
              handleEnterToNextField(e, () => {
                // (235) Locked: Enter opens with the kept amount.
                if (locked !== null) return void reopenSession(locked);
                const paisa = rupeesToPaisa(floatRs);
                if (paisa !== null && paisa >= 0) void reopenSession(paisa);
              })
            }
          >
            <label className="text-sm text-muted">
              Opening float (Rs)
              <input
                className={inputCls}
                type="text"
                inputMode="decimal"
                placeholder={locked !== null ? String(locked / 100) : session.next_float_paisa ? String(session.next_float_paisa / 100) : "0"}
                value={locked !== null ? String(locked / 100) : floatRs}
                autoFocus
                disabled={locked !== null}
                onChange={(e) => setFloatRs(e.target.value)}
                aria-label="Opening float in rupees"
              />
            </label>
            <button
              type="button"
              className={btnCls}
              disabled={busy}
              onClick={() => {
                // (235) Locked: the kept amount is the only float.
                if (locked !== null) return void reopenSession(locked);
                const paisa =
                  floatRs.trim() === ""
                    ? (session.next_float_paisa ?? 0)
                    : rupeesToPaisa(floatRs);
                if (paisa === null || paisa < 0) {
                  setErr("Write the opening float amount first.");
                  return;
                }
                void reopenSession(paisa);
              }}
            >
              {busy ? "Opening…" : "Open Session"}
            </button>
            {locked === null && (
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={() => void reopenSession(0)}
              >
                Open with Rs 0
              </button>
            )}
          </div>
          {locked !== null ? (
            <p className="mt-2 text-sm text-muted">
              Opening float is {formatPaisa(locked)} — the cash kept from the last close.
            </p>
          ) : session.next_float_paisa !== null && session.next_float_paisa > 0 ? (
            <p className="mt-2 text-sm text-muted">
              Float kept from the shift close: {formatPaisa(session.next_float_paisa)} — press
              Open Session to use it, or write a different amount.
            </p>
          ) : null}
        </div>
      )}
      {session.state === "not_open" && (
        <div>
          <p className="text-base text-ink">
            <strong>Open today&apos;s session</strong> — write the opening float
            (cash already in the drawer), then punching starts.
          </p>
          <div
            className="mt-3 flex flex-wrap items-end gap-3"
            onKeyDown={(e) =>
              handleEnterToNextField(e, () => {
                // (235) Locked: Enter opens with the kept amount.
                if (locked !== null) return void openSession(locked);
                const paisa = rupeesToPaisa(floatRs);
                if (paisa !== null && paisa >= 0) void openSession(paisa);
              })
            }
          >
            <label className="text-sm text-muted">
              Opening float (Rs)
              <input
                className={inputCls}
                type="text"
                inputMode="decimal"
                placeholder={locked !== null ? String(locked / 100) : suggested > 0 ? String(suggested / 100) : "0"}
                value={locked !== null ? String(locked / 100) : floatRs}
                autoFocus
                disabled={locked !== null}
                onChange={(e) => setFloatRs(e.target.value)}
                aria-label="Opening float in rupees"
              />
            </label>
            <button
              type="button"
              className={btnCls}
              disabled={busy}
              onClick={() => {
                // (235) Locked: the kept amount is the only float.
                if (locked !== null) return void openSession(locked);
                const paisa =
                  floatRs.trim() === "" ? suggested : rupeesToPaisa(floatRs);
                if (paisa === null || paisa < 0) {
                  setErr("Write the opening float amount first.");
                  return;
                }
                void openSession(paisa);
              }}
            >
              {busy ? "Opening…" : "Open Session"}
            </button>
            {locked === null && (
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={() => void openSession(0)}
              >
                Open with Rs 0
              </button>
            )}
          </div>
          {locked !== null ? (
            <p className="mt-2 text-sm text-muted">
              Opening float is {formatPaisa(locked)} — the cash kept from the last close.
            </p>
          ) : suggested > 0 ? (
            <p className="mt-2 text-sm text-muted">
              Float carried from last close: {formatPaisa(suggested)} — press
              Open Session to use it, or write a different amount.
            </p>
          ) : null}
        </div>
      )}
      {err && (
        <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-500">
          {err}
        </p>
      )}
    </Card>
  );
}
