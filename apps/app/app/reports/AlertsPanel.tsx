"use client";

// Smart Alerts tab (AI Phase 1) — the Alerts Center. Detection is
// deterministic rules over the canonical figures (lib/ai/alerts): this
// panel only renders what /api/ai/alerts returns — rule chip, the
// exact figures, and the template explanation. The optional
// "Samjhayen" button asks the model to phrase that one alert in plain
// words; with the model down it simply shows the template text. The
// alert limits form follows the Theft Radar thresholds pattern
// (owner-only save, values stored on tenant_settings).
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost, apiPut } from "@/lib/client";
import { Card, EmptyNote, btnCls, inputCls } from "../components/ui";

interface SmartAlertRow {
  id: string;
  rule: string;
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string;
  figures: { label: string; value: string }[];
  href: string;
}
interface AlertsResponse {
  alerts: SmartAlertRow[];
  pin_required: boolean;
  role: string;
}
interface Thresholds {
  kds_stale_minutes: number;
  long_session_hours: number;
}

const RULE_LABELS: Record<string, string> = {
  low_stock: "Low stock",
  theft_radar: "Theft Radar",
  kds_waiting: "Kitchen waiting",
  long_session: "Long session",
  rider_cod: "Rider COD",
  subscription: "Subscription",
};

const SEVERITY_CLS: Record<string, string> = {
  critical: "border-red-500/30 bg-red-500/[0.07] text-red-300",
  warning: "border-amber-500/30 bg-amber-500/[0.08] text-amber-300",
  info: "border-sky-500/30 bg-sky-500/[0.08] text-sky-300",
};

export default function AlertsPanel() {
  const [data, setData] = useState<AlertsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [explaining, setExplaining] = useState<string | null>(null);
  const [form, setForm] = useState({ kds: "10", hours: "12" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<AlertsResponse>("/api/ai/alerts");
      setData(res);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    try {
      const t = await apiGet<{ thresholds: Thresholds }>("/api/ai/alert-thresholds");
      setForm({
        kds: String(t.thresholds.kds_stale_minutes),
        hours: String(t.thresholds.long_session_hours),
      });
    } catch {
      // thresholds form stays at defaults; saving will surface errors
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function explain(id: string) {
    setExplaining(id);
    try {
      const res = await apiPost<{ explanation: string }>("/api/ai/explain", { id });
      setExplanations((m) => ({ ...m, [id]: res.explanation }));
    } catch {
      setExplanations((m) => ({
        ...m,
        [id]: "Samjhaya nahi ja saka — upar wala detail hi asal wajah hai.",
      }));
    } finally {
      setExplaining(null);
    }
  }

  async function saveThresholds() {
    setSaving(true);
    setNotice(null);
    try {
      await apiPut("/api/ai/alert-thresholds", {
        kdsStaleMinutes: Number(form.kds),
        longSessionHours: Number(form.hours),
      });
      setNotice("Alert limits saved — alerts neeche nayi limits par hain.");
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Limits save nahi ho sakay.");
    } finally {
      setSaving(false);
    }
  }

  if (failed) {
    return (
      <Card title="Smart Alerts">
        <EmptyNote>
          Alerts load nahi ho sakay. Agar is restaurant ke liye AI feature
          band hai to platform se on karwana hoga.
        </EmptyNote>
      </Card>
    );
  }
  if (data === null) {
    return (
      <Card title="Smart Alerts">
        <EmptyNote>Alerts check ho rahe hain…</EmptyNote>
      </Card>
    );
  }

  const isOwner = data.role === "owner";

  return (
    <div className="space-y-4">
      {data.pin_required && (
        <p className="rounded-xl border border-line bg-panel px-3.5 py-2.5 text-sm text-muted">
          Theft Radar wale staff alerts dekhne ke liye PIN verify lazmi
          hai — baqi alerts neeche maujood hain.
        </p>
      )}

      {data.alerts.length === 0 ? (
        <Card title="Smart Alerts">
          <EmptyNote>
            ✓ Sab theek hai — abhi koi alert nahi. Low stock, kitchen ki
            dair, lambi sessions, staff flags aur rider COD — kuch bhi
            limit se bahar nahi hai.
          </EmptyNote>
        </Card>
      ) : (
        data.alerts.map((a) => (
          <section
            key={a.id}
            className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${SEVERITY_CLS[a.severity]}`}
              >
                {a.severity}
              </span>
              <span className="rounded-full border border-line px-2.5 py-0.5 text-[11px] font-medium text-muted">
                {RULE_LABELS[a.rule] ?? a.rule}
              </span>
              <h3 className="min-w-0 flex-1 text-[15px] font-semibold text-ink">
                {a.title}
              </h3>
              <Link
                href={a.href}
                className="shrink-0 text-[13px] font-medium text-emerald-300 hover:text-emerald-200"
              >
                Check karein →
              </Link>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {a.figures.map((f, i) => (
                <span
                  key={i}
                  className="tnum rounded-lg bg-inset/70 px-2.5 py-1 text-xs text-ink2"
                >
                  <span className="text-faint">{f.label}:</span> {f.value}
                </span>
              ))}
            </div>
            <p className="mt-3 text-sm leading-relaxed text-muted">{a.detail}</p>
            {explanations[a.id] ? (
              <p className="mt-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2.5 text-sm text-ink2">
                {explanations[a.id]}
              </p>
            ) : (
              <button
                type="button"
                onClick={() => explain(a.id)}
                disabled={explaining === a.id}
                className="mt-3 text-[13px] font-medium text-emerald-300 transition hover:text-emerald-200 disabled:opacity-50"
              >
                {explaining === a.id ? "Samjhaya ja raha hai…" : "✦ Asan alfaz mein samjhayen"}
              </button>
            )}
          </section>
        ))
      )}

      <Card title="Alert limits">
        <p className="text-[13px] leading-relaxed text-muted">
          Kitchen ticket kitni dair baad &ldquo;late&rdquo; samjha jaye aur
          till session kitne ghantay khuli rahe to alert aye — ye do limits
          yahan se badli jati hain. Staff flags ki limits{" "}
          <span className="text-ink2">Theft Radar</span> tab mein hain aur
          stock ki limits har ingredient ke reorder level se ati hain
          (Inventory).
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">
              Kitchen wait limit (minutes)
            </span>
            <input
              type="number"
              min={1}
              max={240}
              value={form.kds}
              onChange={(e) => setForm((f) => ({ ...f, kds: e.target.value }))}
              disabled={!isOwner}
              className={`${inputCls} w-36`}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">
              Session open limit (hours)
            </span>
            <input
              type="number"
              min={1}
              max={168}
              value={form.hours}
              onChange={(e) => setForm((f) => ({ ...f, hours: e.target.value }))}
              disabled={!isOwner}
              className={`${inputCls} w-36`}
            />
          </label>
          {isOwner && (
            <button
              type="button"
              onClick={saveThresholds}
              disabled={saving}
              className={`${btnCls} disabled:opacity-50`}
            >
              {saving ? "Saving…" : "Save limits"}
            </button>
          )}
        </div>
        {!isOwner && (
          <p className="mt-3 text-xs text-faint">
            Limits sirf owner badal sakta hai.
          </p>
        )}
        {notice && <p className="mt-3 text-[13px] text-emerald-300">{notice}</p>}
      </Card>
    </div>
  );
}
