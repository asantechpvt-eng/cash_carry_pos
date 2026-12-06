"use client";

// Stock Reasons manager (Train 40, G10) — the tenant's quick-pick
// reasons for wastage and stock adjustments, stored as
// tenant_settings.stock_reason_chips (075) via /api/inventory/reasons.
//
// The list is labels only: in the Inventory forms the labels appear as
// one-tap chips above the reason box, and a tap fills the box with
// exactly that text — free text ("Other") always stays possible, so
// this list never blocks a reason the tenant has not thought of yet.
// Every change saves the whole list at once (the API replaces it
// atomically and audits the change).
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPut } from "@/lib/client";
import {
  DEFAULT_STOCK_REASONS,
  MAX_STOCK_REASON_LENGTH,
  MAX_STOCK_REASONS,
} from "@/lib/stock-reasons";
import { Card, Field, btnCls, btnGhostCls, inputCls } from "../../components/ui";

export default function StockReasonsManager() {
  const [reasons, setReasons] = useState<string[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedMsg, setSavedMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await apiGet<{ reasons: string[] }>("/api/inventory/reasons");
      setReasons(r.reasons);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load reasons");
      setReasons([]);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function save(next: string[], msg: string) {
    setBusy(true);
    setError("");
    setSavedMsg("");
    try {
      const r = await apiPut<{ reasons: string[] }>("/api/inventory/reasons", { reasons: next });
      setReasons(r.reasons);
      setSavedMsg(msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save reasons");
    } finally {
      setBusy(false);
    }
  }

  function add() {
    const label = draft.trim().replace(/\s+/g, " ");
    if (!label || reasons === null) return;
    if (label.length > MAX_STOCK_REASON_LENGTH) {
      return setError(`A reason can be at most ${MAX_STOCK_REASON_LENGTH} characters`);
    }
    if (reasons.some((r) => r.toLowerCase() === label.toLowerCase())) {
      return setError("That reason is already in the list");
    }
    if (reasons.length >= MAX_STOCK_REASONS) {
      return setError(`At most ${MAX_STOCK_REASONS} reasons`);
    }
    setDraft("");
    void save([...reasons, label], `Reason added: ${label}`);
  }

  function remove(label: string) {
    if (reasons === null) return;
    if (reasons.length <= 1) {
      return setError("Keep at least one reason — or reset to the defaults");
    }
    void save(
      reasons.filter((r) => r !== label),
      `Reason removed: ${label}`,
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Stock Reasons</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The quick reasons your team taps when recording wastage or a stock
          adjustment in Inventory. One tap fills the reason box with exactly
          that text — typing a different reason always stays possible, so
          this list keeps reports tidy without ever blocking anyone.
        </p>
      </div>

      <Card title="Quick reasons for wastage & adjustments">
        {reasons === null ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {reasons.map((r) => (
                <span
                  key={r}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-inset/60 py-1.5 pl-3 pr-1.5 text-sm text-ink"
                >
                  {r}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(r)}
                    aria-label={`Remove reason ${r}`}
                    className="flex h-6 w-6 items-center justify-center rounded-full text-muted transition-colors hover:bg-red-500/15 hover:text-red-300"
                  >
                    ✕
                  </button>
                </span>
              ))}
              {reasons.length === 0 && (
                <p className="text-sm text-muted">No reasons yet — add your first one below.</p>
              )}
            </div>

            <form
              className="mt-4 flex flex-wrap items-end gap-3"
              onSubmit={(e) => { e.preventDefault(); add(); }}
            >
              <Field label="New reason">
                <input
                  className={inputCls}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="e.g. Leaked / punctured pack"
                  maxLength={MAX_STOCK_REASON_LENGTH}
                />
              </Field>
              <button type="submit" disabled={busy || !draft.trim()} className={btnCls}>
                {busy ? "Saving…" : "Add reason"}
              </button>
              <button
                type="button"
                disabled={busy}
                className={btnGhostCls}
                onClick={() => void save([...DEFAULT_STOCK_REASONS], "Reasons reset to the defaults")}
              >
                Reset to defaults
              </button>
            </form>
            {savedMsg && <p className="mt-2 text-sm text-emerald-300">{savedMsg}</p>}
            {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
            <p className="mt-2 text-xs text-faint">
              Changes apply to the Inventory forms right away. Reasons already
              recorded on past movements never change — history stays as written.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}
