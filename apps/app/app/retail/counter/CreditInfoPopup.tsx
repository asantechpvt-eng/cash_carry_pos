"use client";

// Credit-info popup (190, Candela completion T7 — Candela
// J21): the attached customer's credit picture — limit,
// outstanding, ageing buckets and the last payments — from the
// existing ledger endpoint (GET /api/retail/credit/[id]).
// Read-only; payments are recorded where they always were.

import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { DialogCloseButton, useEscapeClose } from "../../components/ui";

interface CreditCustomer {
  id: string;
  name: string;
  phone: string;
  credit_limit_paisa: number;
  outstanding_paisa: number;
  usage_percent: number | null;
  over_limit: boolean;
  aging: { days0to30: number; days31to60: number; over60: number };
  last_purchase_at: string | null;
  last_payment_at: string | null;
}

interface CreditEntry {
  id: string;
  kind: string;
  amount_paisa: number;
  note: string | null;
  created_at: string;
  balance_after_paisa: number;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-PK", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Karachi",
  });
}

export default function CreditInfoPopup({
  customerId,
  onClose,
}: {
  customerId: string;
  onClose: () => void;
}) {
  const [customer, setCustomer] = useState<CreditCustomer | null>(null);
  const [payments, setPayments] = useState<CreditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/retail/credit/${customerId}`);
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error ?? "The credit details could not be loaded.");
          return;
        }
        setCustomer(body.customer as CreditCustomer);
        const entries = (body.entries ?? []) as CreditEntry[];
        setPayments(entries.filter((e) => e.kind === "payment").slice(0, 5));
      } catch {
        if (!cancelled) setError("The credit details could not be loaded.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  // Esc closes the popup (owner Dec 6) — global, not focus-bound.
  useEscapeClose(true, onClose);

  const available =
    customer && customer.credit_limit_paisa > 0
      ? customer.credit_limit_paisa - customer.outstanding_paisa
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Credit details"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-[min(480px,96vw)] flex-col rounded-[5px] border border-line bg-panel p-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-bold text-ink">
            Credit Details{customer ? ` — ${customer.name}` : ""}
          </h3>
          <DialogCloseButton onClose={onClose} label="Close credit details" />
        </div>

        {error ? (
          <p className="py-6 text-center text-xs font-semibold text-red-300">{error}</p>
        ) : !customer ? (
          <p className="py-6 text-center text-xs text-muted">Loading credit details…</p>
        ) : (
          <div className="min-h-0 overflow-y-auto text-xs">
            <dl className="space-y-1.5">
              <div className="flex justify-between">
                <dt className="text-faint">Credit limit</dt>
                <dd className="tnum font-semibold text-ink">
                  {customer.credit_limit_paisa > 0
                    ? formatPaisa(customer.credit_limit_paisa)
                    : "No limit set"}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-faint">Outstanding</dt>
                <dd
                  className={`tnum font-semibold ${customer.over_limit ? "text-red-300" : "text-ink"}`}
                >
                  {formatPaisa(customer.outstanding_paisa)}
                  {customer.usage_percent !== null && (
                    <span className="ml-1 text-[11px] text-faint">
                      ({customer.usage_percent}% used)
                    </span>
                  )}
                </dd>
              </div>
              {available !== null && (
                <div className="flex justify-between">
                  <dt className="text-faint">Available</dt>
                  <dd className="tnum font-semibold text-ink">
                    {formatPaisa(available)}
                  </dd>
                </div>
              )}
            </dl>

            <h4 className="mb-1 mt-3 font-bold text-ink">Ageing</h4>
            <dl className="space-y-1.5">
              <div className="flex justify-between">
                <dt className="text-faint">0–30 days</dt>
                <dd className="tnum text-ink">{formatPaisa(customer.aging.days0to30)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-faint">31–60 days</dt>
                <dd className="tnum text-ink">{formatPaisa(customer.aging.days31to60)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-faint">Over 60 days</dt>
                <dd className="tnum text-ink">{formatPaisa(customer.aging.over60)}</dd>
              </div>
            </dl>

            <h4 className="mb-1 mt-3 font-bold text-ink">Last payments</h4>
            {payments.length === 0 ? (
              <p className="text-muted">No payments recorded yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {payments.map((p) => (
                  <li key={p.id} className="flex justify-between gap-2">
                    <span className="text-faint">{fmtDate(p.created_at)}</span>
                    <span className="tnum font-semibold text-emerald-300">
                      {formatPaisa(-p.amount_paisa)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-faint">
              Last purchase {fmtDate(customer.last_purchase_at)} · Last payment{" "}
              {fmtDate(customer.last_payment_at)}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
