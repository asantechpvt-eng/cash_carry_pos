"use client";

// The customer feedback form (schema 030) — ONE component behind
// both public collection surfaces: the storefront's order
// confirmation card (source "storefront", tied to the placed order)
// and the shareable /feedback/<slug> page (source "link", optional
// invoice reference). Emoji-free by design: ratings are star rows in
// the suite's own visual language, the overall scale carries the
// words (Worst … Loved it) next to the stars.
//
// Submits to POST /api/feedback/[slug]; the endpoint is the only
// writer and the response carries nothing back but { ok: true }.
import { useState } from "react";

export const OVERALL_LABELS: Record<number, string> = {
  5: "Loved it",
  4: "Good",
  3: "Average",
  2: "Bad",
  1: "Worst",
};

function StarRow({
  value,
  onChange,
  size = 34,
  label,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  size?: number;
  label: string;
}) {
  return (
    <div className="flex items-center gap-1" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => {
        const active = value !== null && n <= value;
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${label}: ${n} of 5`}
            // Tapping the current value again clears the row (the
            // category ratings are optional; overall never renders
            // here in a clearable position by accident — the parent
            // requires it before submit).
            onClick={() => onChange(value === n ? null : n)}
            className="rounded-md p-0.5 transition hover:scale-110 active:scale-95"
          >
            <svg
              width={size}
              height={size}
              viewBox="0 0 24 24"
              className={active ? "text-amber-400" : "text-faint"}
              fill={active ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinejoin="round"
            >
              <path d="M12 3.8l2.47 5.01 5.53.8-4 3.9.94 5.53L12 16.44l-4.94 2.6L8 13.51 4 9.61l5.53-.8L12 3.8z" />
            </svg>
          </button>
        );
      })}
    </div>
  );
}

const CATEGORIES = [
  { key: "food", label: "Food quality" },
  { key: "service", label: "Service" },
  { key: "staff", label: "Staff behaviour" },
  { key: "ambiance", label: "Ambiance" },
] as const;

type CategoryKey = (typeof CATEGORIES)[number]["key"];

export default function FeedbackForm({
  slug,
  source,
  orderNumber,
  showInvoiceField = false,
  initialName = "",
  initialPhone = "",
}: {
  slug: string;
  source: "storefront" | "link";
  orderNumber?: number;
  showInvoiceField?: boolean;
  initialName?: string;
  initialPhone?: string;
}) {
  const [overall, setOverall] = useState<number | null>(null);
  const [cats, setCats] = useState<Record<CategoryKey, number | null>>({
    food: null,
    service: null,
    staff: null,
    ambiance: null,
  });
  const [recommend, setRecommend] = useState<boolean | null>(null);
  const [remarks, setRemarks] = useState("");
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [invoiceRef, setInvoiceRef] = useState("");
  const [website, setWebsite] = useState(""); // honeypot — humans never fill this
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit() {
    setError(null);
    if (!overall) {
      setError("Please tap a star rating for your visit first.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/feedback/${slug}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          source,
          orderNumber: source === "storefront" ? orderNumber : undefined,
          invoiceRef: showInvoiceField ? invoiceRef.trim() || undefined : undefined,
          overall,
          food: cats.food ?? undefined,
          service: cats.service ?? undefined,
          staff: cats.staff ?? undefined,
          ambiance: cats.ambiance ?? undefined,
          recommend: recommend ?? undefined,
          remarks: remarks.trim() || undefined,
          name: name.trim() || undefined,
          phone: phone.trim() || undefined,
          website,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Couldn't send (${res.status})`);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send your feedback");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.07] px-5 py-6 text-center">
        <p className="text-lg font-semibold text-ink">Thank you! 🙏</p>
        <p className="mt-1 text-sm text-muted">
          Your feedback helps the restaurant serve you better.
        </p>
      </div>
    );
  }

  const inputCls =
    "w-full rounded-lg border border-line bg-inset px-3 py-2 text-sm text-ink placeholder:text-faint outline-none transition field-focus focus:ring-2";

  return (
    <div className="text-left">
      <div className="flex flex-col items-center gap-1.5">
        <StarRow label="Overall" value={overall} onChange={setOverall} />
        <p className="h-5 text-sm font-medium text-muted">
          {overall ? OVERALL_LABELS[overall] : "Tap to rate your visit"}
        </p>
      </div>

      <div className="mt-4 space-y-2.5">
        {CATEGORIES.map((c) => (
          <div key={c.key} className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink2">{c.label}</span>
            <StarRow
              label={c.label}
              size={24}
              value={cats[c.key]}
              onChange={(v) => setCats((prev) => ({ ...prev, [c.key]: v }))}
            />
          </div>
        ))}
      </div>

      <div className="mt-5 flex items-center justify-between gap-3">
        <span className="text-sm text-ink2">Would you recommend us?</span>
        <div className="flex gap-2">
          {(
            [
              { v: true, t: "Yes" },
              { v: false, t: "No" },
            ] as const
          ).map((o) => (
            <button
              key={o.t}
              type="button"
              onClick={() => setRecommend(recommend === o.v ? null : o.v)}
              className={`rounded-lg px-4 py-1.5 text-sm font-medium ring-1 ring-inset transition active:scale-95 ${
                recommend === o.v
                  ? "bg-emerald-500 text-white ring-emerald-500"
                  : "bg-panel text-ink2 ring-line hover:ring-line2"
              }`}
            >
              {o.t}
            </button>
          ))}
        </div>
      </div>

      <textarea
        value={remarks}
        onChange={(e) => setRemarks(e.target.value)}
        maxLength={1000}
        rows={3}
        placeholder="Anything you'd like to tell us? (optional)"
        className={`${inputCls} mt-5 resize-none`}
      />

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          placeholder="Your name (optional)"
          className={inputCls}
        />
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          maxLength={40}
          placeholder="Phone (optional)"
          inputMode="tel"
          className={inputCls}
        />
      </div>

      {showInvoiceField && (
        <input
          value={invoiceRef}
          onChange={(e) => setInvoiceRef(e.target.value)}
          maxLength={60}
          placeholder="Invoice / order number (optional)"
          className={`${inputCls} mt-3`}
        />
      )}

      {/* Honeypot — off-screen, never seen or filled by a human. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>

      {error && (
        <p className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300">
          {error}
        </p>
      )}

      <button
        onClick={() => void submit()}
        disabled={busy}
        className="mt-4 w-full rounded-xl bg-emerald-500 px-4 py-3 text-base font-bold text-white shadow-sm transition hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-50"
      >
        {busy ? "Sending…" : "Send feedback"}
      </button>
    </div>
  );
}
