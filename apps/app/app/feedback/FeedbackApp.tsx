"use client";

// Feedback dashboard (schema 030): what customers said, in the
// suite's own patterns — PageHeader + StatCards, a distribution
// card, category averages, and the newest-first list under a search
// box. Every figure comes from GET /api/feedback's SQL aggregates
// over the same rows the list shows, so the cards can never
// disagree with the table. The share card carries the public link +
// a printable QR: collection happens out there, reading happens
// only here.
import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { PageHeader, StatCard } from "@/app/components/ui";
import { IconCheck, IconReports } from "@/app/components/icons";
import { OVERALL_LABELS } from "@/app/components/FeedbackForm";
import { apiGet } from "@/lib/client";
import { toCsvValue } from "@/lib/csv";
import type { FeedbackRow, FeedbackStats } from "@/lib/feedback";

type Period = "today" | "week" | "month" | "all";
const PERIODS: { key: Period; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "Last 7 days" },
  { key: "month", label: "This month" },
  { key: "all", label: "All time" },
];

interface Payload {
  tenant: { name: string; slug: string };
  stats: FeedbackStats;
  rows: FeedbackRow[];
}

function Stars({ value, size = 15 }: { value: number; size?: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <svg
          key={n}
          width={size}
          height={size}
          viewBox="0 0 24 24"
          className={n <= value ? "text-amber-400" : "text-faint"}
          fill={n <= value ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinejoin="round"
        >
          <path d="M12 3.8l2.47 5.01 5.53.8-4 3.9.94 5.53L12 16.44l-4.94 2.6L8 13.51 4 9.61l5.53-.8L12 3.8z" />
        </svg>
      ))}
    </span>
  );
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Karachi",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

const avgText = (v: number | null) => (v === null ? "—" : v.toFixed(1));

export default function FeedbackApp() {
  const [period, setPeriod] = useState<Period>("month");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ period });
      const q = query.trim();
      if (q) params.set("q", q);
      const payload = await apiGet<Payload>(`/api/feedback?${params}`);
      setData(payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load feedback");
    } finally {
      setLoading(false);
    }
  }, [period, query]);

  useEffect(() => {
    const t = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, query]);

  const publicLink = useMemo(() => {
    if (!data?.tenant.slug || typeof window === "undefined") return "";
    return `${window.location.origin}/feedback/${data.tenant.slug}`;
  }, [data?.tenant.slug]);

  useEffect(() => {
    if (!publicLink) return;
    let live = true;
    QRCode.toDataURL(publicLink, { width: 320, margin: 1 })
      .then((url) => {
        if (live) setQrUrl(url);
      })
      .catch(() => setQrUrl(null));
    return () => {
      live = false;
    };
  }, [publicLink]);

  function copyLink() {
    if (!publicLink) return;
    void navigator.clipboard?.writeText(publicLink).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  function printQr() {
    if (!qrUrl || !data) return;
    const w = window.open("", "_blank", "width=480,height=680");
    if (!w) return;
    const name = data.tenant.name.replace(/[<>&"]/g, "");
    w.document.write(
      `<html><head><title>Feedback QR</title></head>` +
        `<body style="font-family:sans-serif;text-align:center;padding:40px 24px">` +
        `<h1 style="font-size:22px;margin:0 0 6px">${name}</h1>` +
        `<p style="color:#555;margin:0 0 24px">How was your visit? Scan to rate us — it takes 20 seconds.</p>` +
        `<img src="${qrUrl}" style="width:300px;height:300px" />` +
        `<p style="color:#777;font-size:12px;margin-top:24px">${publicLink}</p>` +
        `</body></html>`,
    );
    w.document.close();
    w.focus();
    w.print();
  }

  function exportCsv() {
    if (!data) return;
    const header = [
      "Date", "Name", "Phone", "Invoice ref", "Order #", "Source",
      "Overall", "Food", "Service", "Staff", "Ambiance", "Recommend", "Remarks",
    ];
    const lines = data.rows.map((r) =>
      [
        fmtDate(r.created_at),
        r.name ?? "",
        r.phone ?? "",
        r.invoice_ref ?? "",
        r.order_number !== null ? String(r.order_number) : "",
        r.source,
        String(r.overall),
        r.food !== null ? String(r.food) : "",
        r.service !== null ? String(r.service) : "",
        r.staff !== null ? String(r.staff) : "",
        r.ambiance !== null ? String(r.ambiance) : "",
        r.recommend === null ? "" : r.recommend ? "Yes" : "No",
        r.remarks ?? "",
      ]
        .map(toCsvValue)
        .join(","),
    );
    const csv = "﻿" + [header.map(toCsvValue).join(","), ...lines].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `feedback-${period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const stats = data?.stats;
  const distTotal = stats ? stats.distribution.reduce((a, b) => a + b, 0) : 0;
  const categories = stats
    ? [
        { label: "Food quality", avg: stats.foodAvg, n: stats.foodCount },
        { label: "Service", avg: stats.serviceAvg, n: stats.serviceCount },
        { label: "Staff behaviour", avg: stats.staffAvg, n: stats.staffCount },
        { label: "Ambiance", avg: stats.ambianceAvg, n: stats.ambianceCount },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title="Feedback"
        subtitle="What customers said about their visit — collected from your online orders and your feedback link. Only you see this."
        back={{ href: "/", label: "Home" }}
        actions={
          <button
            onClick={exportCsv}
            disabled={!data || data.rows.length === 0}
            className="rounded-xl border border-line px-3.5 py-2 text-sm font-medium transition hover:bg-raised disabled:opacity-50"
          >
            ⭳ Export CSV
          </button>
        }
      />

      {error && (
        <p className="mb-4 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-medium text-red-300">
          {error}
        </p>
      )}

      {/* Share card — the collection side of the module. */}
      <section className="mb-6 flex flex-col gap-4 rounded-2xl border border-line bg-panel p-5 shadow-lg sm:flex-row sm:items-center">
        {qrUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={qrUrl}
            alt="QR code for your feedback page"
            className="h-28 w-28 shrink-0 rounded-xl bg-white p-1.5"
          />
        ) : (
          <div className="skeleton-shimmer h-28 w-28 shrink-0 rounded-xl" />
        )}
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-ink">Collect feedback</h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            Print this QR for the counter or share the link — customers rate
            their visit in seconds, no app or login needed. Online orders
            also get the feedback card right on their confirmation screen.
          </p>
          <p className="mt-2 truncate rounded-lg bg-inset px-3 py-2 text-sm text-ink2">
            {publicLink || "…"}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            onClick={copyLink}
            disabled={!publicLink}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-emerald-400 active:scale-95 disabled:opacity-50"
          >
            {copied ? (
              <>
                <IconCheck className="h-4 w-4" /> Copied
              </>
            ) : (
              "Copy link"
            )}
          </button>
          <button
            onClick={printQr}
            disabled={!qrUrl}
            className="rounded-xl border border-line px-3.5 py-2 text-sm font-medium transition hover:bg-raised disabled:opacity-50"
          >
            Print QR
          </button>
        </div>
      </section>

      {/* Period filter */}
      <div className="mb-5 flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium ring-1 ring-inset transition active:scale-95 ${
              period === p.key
                ? "bg-emerald-500 text-white ring-emerald-500"
                : "bg-panel text-ink2 ring-line hover:ring-line2"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-shimmer h-32 rounded-2xl" />
          ))}
        </div>
      ) : stats ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Overall average"
              value={stats.overallAvg === null ? "—" : `${stats.overallAvg.toFixed(1)} / 5`}
              sub={
                stats.total === 0
                  ? "No responses in this period yet"
                  : `Across ${stats.total} response${stats.total === 1 ? "" : "s"}`
              }
              icon={<IconReports className="h-5 w-5" />}
            />
            <StatCard
              label="Would recommend"
              value={stats.recommendPct === null ? "—" : `${stats.recommendPct}%`}
              sub={
                stats.recommendPct === null
                  ? "Nobody answered this yet"
                  : "Of customers who answered"
              }
              icon={<IconCheck className="h-5 w-5" />}
            />
            <StatCard
              label="Responses"
              value={String(stats.total)}
              sub={`In ${PERIODS.find((p) => p.key === period)?.label.toLowerCase()}`}
              icon={<IconReports className="h-5 w-5" />}
            />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {/* Distribution */}
            <section className="rounded-2xl border border-line bg-panel p-5 shadow-lg">
              <h3 className="text-sm font-semibold uppercase tracking-wider text-faint">
                Overall ratings
              </h3>
              <div className="mt-4 space-y-2.5">
                {[5, 4, 3, 2, 1].map((star) => {
                  const count = stats.distribution[5 - star];
                  const pct = distTotal > 0 ? (count / distTotal) * 100 : 0;
                  return (
                    <div key={star} className="flex items-center gap-3 text-sm">
                      <span className="w-20 shrink-0 font-medium text-ink2">
                        {OVERALL_LABELS[star]}
                      </span>
                      <Stars value={star} size={13} />
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-inset">
                        <div
                          className="h-full rounded-full bg-amber-400 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="tnum w-8 shrink-0 text-right font-semibold text-ink">
                        {count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Category averages */}
            <section className="rounded-2xl border border-line bg-panel p-5 shadow-lg">
              <h3 className="text-sm font-semibold uppercase tracking-wider text-faint">
                By category
              </h3>
              <div className="mt-4 space-y-3.5">
                {categories.map((c) => (
                  <div key={c.label} className="flex items-center justify-between gap-3">
                    <span className="text-sm font-medium text-ink2">{c.label}</span>
                    <span className="flex items-center gap-2.5">
                      {c.avg !== null && <Stars value={Math.round(c.avg)} size={13} />}
                      <span className="tnum text-sm font-semibold text-ink">
                        {avgText(c.avg)}
                        {c.avg !== null && <span className="font-normal text-faint"> / 5</span>}
                      </span>
                      <span className="w-14 text-right text-xs text-faint">
                        {c.n > 0 ? `${c.n} rated` : "no ratings"}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-faint">
                Category ratings are optional — averages cover only the
                customers who rated that category.
              </p>
            </section>
          </div>
        </>
      ) : null}

      {/* List */}
      <section className="mt-6 rounded-2xl border border-line bg-panel shadow-lg">
        <div className="flex flex-wrap items-center gap-3 border-b border-line p-4">
          <h3 className="font-semibold text-ink">Responses</h3>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, phone, invoice, remarks…"
            className="min-w-56 flex-1 rounded-lg border border-line bg-inset px-3 py-2 text-sm text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2"
          />
        </div>
        {data && data.rows.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-3xl">💬</p>
            <p className="mt-3 font-medium text-ink">
              {query
                ? "Nothing matches that search"
                : "No feedback yet — share your feedback link or print the QR above to start collecting"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted">
              {query
                ? "Try a different word, or clear the search."
                : "Every online order also shows a feedback card on its confirmation screen automatically."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wider text-faint">
                  <th className="px-4 py-3 font-semibold">Date</th>
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Invoice / Order</th>
                  <th className="px-4 py-3 font-semibold">Overall</th>
                  <th className="px-4 py-3 font-semibold">Remarks</th>
                  <th className="px-4 py-3 font-semibold">Via</th>
                </tr>
              </thead>
              <tbody>
                {(data?.rows ?? []).map((r) => (
                  <tr key={r.id} className="border-b border-line/60 align-top last:border-0">
                    <td className="whitespace-nowrap px-4 py-3 text-ink2">
                      {fmtDate(r.created_at)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-ink">{r.name ?? "—"}</span>
                      {r.phone && (
                        <span className="block text-xs text-faint">{r.phone}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-ink2">
                      {r.order_number !== null
                        ? `#${r.order_number}`
                        : (r.invoice_ref ?? "—")}
                    </td>
                    <td className="px-4 py-3">
                      <Stars value={r.overall} size={13} />
                      <span className="mt-0.5 block text-xs text-faint">
                        {OVERALL_LABELS[r.overall]}
                        {r.recommend !== null &&
                          ` · ${r.recommend ? "Recommends" : "Won't recommend"}`}
                      </span>
                    </td>
                    <td className="max-w-72 px-4 py-3 text-ink2">
                      {r.remarks ?? <span className="text-faint">—</span>}
                    </td>
                    <td className="px-4 py-3 text-ink2">
                      {r.source === "storefront" ? "Online order" : "Feedback link"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
