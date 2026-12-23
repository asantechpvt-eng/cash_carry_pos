"use client";

// Card Payments (owner Dec 23, 2026 ~23:55): card money on its
// own page, the way bank money is visible on the bank side —
// "card mn kitni payment hai" with the list, the totals and a
// date filter. Card and Bank Transfer are separate channels
// everywhere in this software; this page shows ONLY the card
// channel, through the shop's Card Bank, and its figures come
// from the same legs as the bank balances / Owner Day Close, so
// they always tie.
import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import {
  ErrorBox,
  PageHeader,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface Entry {
  id: string;
  date: string;
  kind: string;
  description: string;
  party_name: string | null;
  amount_paisa: number;
  balance_paisa: number;
}
interface Totals {
  received_paisa: number;
  paid_paisa: number;
  net_paisa: number;
  entries: number;
  by_kind: { kind: string; label: string; amount_paisa: number }[];
}
interface CardData {
  from: string;
  to: string;
  entries: Entry[];
  totals: Totals;
  opening_balance_paisa: number;
  card_balance_paisa: number;
  card_bank_name: string | null;
}

function todayKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const RANGES = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "week", label: "This Week" },
  { id: "month", label: "This Month" },
  { id: "all", label: "All Time" },
  { id: "custom", label: "Custom" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

function rangeBounds(range: RangeId): { from: string; to: string } {
  const today = todayKarachi();
  const d = new Date(`${today}T00:00:00Z`);
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  if (range === "yesterday") {
    d.setUTCDate(d.getUTCDate() - 1);
    return { from: iso(d), to: iso(d) };
  }
  if (range === "week") {
    const day = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - day);
    return { from: iso(d), to: today };
  }
  if (range === "month") return { from: `${today.slice(0, 8)}01`, to: today };
  if (range === "all") return { from: "2000-01-01", to: today };
  return { from: today, to: today };
}

function minusRs(paisa: number): string {
  return `−${formatPaisa(Math.abs(paisa))}`;
}

export default function CardPaymentsApp() {
  const [range, setRange] = useState<RangeId>("month");
  const [customFrom, setCustomFrom] = useState(todayKarachi());
  const [customTo, setCustomTo] = useState(todayKarachi());
  const [data, setData] = useState<CardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const branch = readStoredRetailBranch();
  const branchQs = branch ? `&branch=${encodeURIComponent(branch)}` : "";

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const bounds =
        range === "custom"
          ? { from: customFrom, to: customTo }
          : rangeBounds(range);
      const d = await apiGet<CardData>(
        `/api/retail/card-payments?from=${bounds.from}&to=${bounds.to}${branchQs}`,
      );
      setData(d);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load card payments.",
      );
    } finally {
      setLoading(false);
    }
  }, [range, customFrom, customTo, branchQs]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals;
  // Newest first for reading; the running balance was attached
  // oldest-first by the API, so each row keeps its own balance.
  const rows = data ? [...data.entries].reverse() : [];

  const cards = [
    {
      label: "Card Received",
      value: totals ? `+${formatPaisa(totals.received_paisa)}` : "—",
      sub: "In this period",
      accent: "border-t-emerald-500",
      valueCls: "text-emerald-600",
    },
    {
      label: "Card Paid Out",
      value: totals ? minusRs(-totals.paid_paisa) : "—",
      sub: "In this period",
      accent: "border-t-red-500",
      valueCls: "text-red-500",
    },
    {
      label: "Net Card",
      value: totals
        ? totals.net_paisa < 0
          ? minusRs(totals.net_paisa)
          : `+${formatPaisa(totals.net_paisa)}`
        : "—",
      sub: "Received − paid out",
      accent: "border-t-blue-500",
      valueCls: totals && totals.net_paisa < 0 ? "text-red-500" : "text-emerald-600",
    },
    {
      label: "Card Balance",
      value: data ? formatPaisa(data.card_balance_paisa) : "—",
      sub: data?.card_bank_name
        ? `All time · ${data.card_bank_name}`
        : "All time · Card Bank",
      accent: "border-t-violet-500",
      valueCls: "text-ink",
    },
  ];

  return (
    <div className="retail-neat retail-fit w-full space-y-4">
      <PageHeader
        title="Card Payments"
        subtitle="All card money in one place — received by card, paid by card, and the Card Bank balance. Bank Transfer money is separate and never mixed in here."
        back="sidebar"
        tone="light"
        actions={
          <button
            type="button"
            className={`${btnGhostCls} inline-flex min-h-12 items-center gap-1.5`}
            onClick={() => void load()}
            disabled={loading}
          >
            ↻ {loading ? "Refreshing…" : "Refresh"}
          </button>
        }
      />

      <div className="retail-scroll space-y-4 px-0.5 pt-1">
        <ErrorBox error={error} onDismiss={() => setError(null)} />

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((c) => (
            <div
              key={c.label}
              className={`rounded-2xl border border-line border-t-4 ${c.accent} bg-panel px-4 py-3.5 shadow-lg`}
            >
              <p className="text-xs font-bold uppercase tracking-wider text-muted">
                {c.label}
              </p>
              <p
                className={`mt-1 text-2xl font-extrabold tabular-nums ${c.valueCls}`}
              >
                {c.value}
              </p>
              <p className="mt-0.5 text-xs text-muted">{c.sub}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              className={`min-h-[38px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm font-semibold transition active:scale-[0.97] ${
                range === r.id
                  ? "bg-grad-primary text-white shadow ring-1 ring-inset ring-white/15"
                  : "border border-line bg-inset text-muted hover:text-ink"
              }`}
            >
              {r.label}
            </button>
          ))}
          {range === "custom" && (
            <span className="flex items-center gap-2">
              <input
                type="date"
                className={inputCls}
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
              <span className="text-sm text-muted">to</span>
              <input
                type="date"
                className={inputCls}
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </span>
          )}
        </div>

        {totals && totals.by_kind.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {totals.by_kind.map((k) => (
              <span
                key={k.kind}
                className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1 text-xs font-semibold text-ink2"
              >
                {k.label}:
                <span
                  className={
                    k.amount_paisa < 0 ? "text-red-500" : "text-emerald-600"
                  }
                >
                  {k.amount_paisa < 0
                    ? minusRs(k.amount_paisa)
                    : `+${formatPaisa(k.amount_paisa)}`}
                </span>
              </span>
            ))}
          </div>
        )}

        <div className={tableWrapCls}>
          <table className="w-full min-w-[760px]">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Date</th>
                <th className={thCls}>Description</th>
                <th className={thCls}>Party</th>
                <th className={thNumCls}>Card In</th>
                <th className={thNumCls}>Card Out</th>
                <th className={thNumCls}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr className={trCls}>
                  <td className={tdCls} colSpan={6}>
                    Loading…
                  </td>
                </tr>
              )}
              {!loading && rows.length === 0 && (
                <tr className={trCls}>
                  <td className={tdCls} colSpan={6}>
                    No card payments in this period.
                  </td>
                </tr>
              )}
              {!loading &&
                rows.map((e) => (
                  <tr key={`${e.kind}-${e.id}`} className={trCls}>
                    <td className={tdCls}>{e.date}</td>
                    <td className={tdCls}>{e.description}</td>
                    <td className={tdCls}>{e.party_name ?? "—"}</td>
                    <td className={`${tdNumCls} font-bold text-emerald-600`}>
                      {e.amount_paisa > 0
                        ? `+${formatPaisa(e.amount_paisa)}`
                        : "—"}
                    </td>
                    <td className={`${tdNumCls} font-bold text-red-500`}>
                      {e.amount_paisa < 0 ? minusRs(e.amount_paisa) : "—"}
                    </td>
                    <td className={`${tdNumCls} font-bold`}>
                      {formatPaisa(e.balance_paisa)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted">
          Card balance ties with the Card Bank balance in bank balances and
          Owner Day Close. Card sale figures are the amounts settled by card
          (after any return offset on the bill).
        </p>
      </div>
    </div>
  );
}
