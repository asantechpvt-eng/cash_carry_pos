"use client";

// FBR settings (Phase 9, M13) — per branch. Guarantee #11 lives here:
// the branch cannot be switched ON without a POS ID and the business
// NTN (the server refuses, loudly); TEST and LIVE are unmistakable —
// test mode carries a banner on this screen, a TEST stamp on receipts
// and a simulated response in the audit trail, while live mode with
// no endpoint/token configured fails submissions in the open (the
// order shows fbr_status 'failed' on the board) instead of pretending.
// The API token is write-only: it is never read back to this screen.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiGet, apiPut, type BranchRow } from "@/lib/client";
import type { FbrSettingsView } from "@/lib/client-accounting";
import { Card, ErrorBox, Field, btnCls, inputCls } from "../../components/ui";

interface FbrGet {
  fbr: FbrSettingsView;
  ntn: string | null;
  strn: string | null;
}

export default function FbrManager() {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [branchId, setBranchId] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<"test" | "live">("test");
  const [posId, setPosId] = useState("");
  const [apiUrl, setApiUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const [clearToken, setClearToken] = useState(false);
  const [ntn, setNtn] = useState("");
  const [strn, setStrn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (bid: string) => {
    if (!bid) return;
    try {
      const data = await apiGet<FbrGet>(`/api/settings/fbr?branchId=${bid}`);
      setEnabled(data.fbr.enabled);
      setMode(data.fbr.mode);
      setPosId(data.fbr.pos_id ?? "");
      setApiUrl(data.fbr.api_url ?? "");
      setHasToken(data.fbr.has_token);
      setApiToken("");
      setClearToken(false);
      setNtn(data.ntn ?? "");
      setStrn(data.strn ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load FBR settings");
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const b = await apiGet<{ branches: BranchRow[] }>("/api/branches");
        const list = b.branches.filter((x) => x.is_active);
        setBranches(list);
        if (list.length > 0) {
          setBranchId(list[0].id);
          await load(list[0].id);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load branches");
      }
    })();
  }, [load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const data = await apiPut<FbrGet>("/api/settings/fbr", {
        branchId,
        enabled,
        mode,
        posId: posId || null,
        apiUrl: apiUrl || null,
        ...(clearToken ? { clearToken: true } : apiToken ? { apiToken } : {}),
        ntn: ntn || null,
        strn: strn || null,
      });
      setHasToken(data.fbr.has_token);
      setApiToken("");
      setClearToken(false);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">FBR Integration</h1>
        <p className="mt-1 text-sm text-muted">
          Every paid sale at an FBR-enabled branch gets a sequential FBR invoice number and a QR
          code on its receipt. Enabling requires the branch&apos;s FBR POS ID and the business NTN —
          there is no hollow &quot;enabled&quot; state.
        </p>
      </div>
      <ErrorBox error={error} />
      {enabled && mode === "test" && (
        <p className="rounded-lg bg-amber-500/15 px-4 py-3 text-sm font-bold text-amber-300">
          ⚠ TEST MODE — invoices are numbered and QR-coded for real, but submissions are simulated
          locally and stamped TEST. Nothing is sent to FBR in this mode.
        </p>
      )}
      {enabled && mode === "live" && (
        <p className="rounded-lg bg-red-500/15 px-4 py-3 text-sm font-bold text-red-300">
          🔴 LIVE MODE — invoices are submitted to the configured FBR endpoint. If the endpoint or
          token is missing, submissions fail loudly on the order (the sale still completes).
        </p>
      )}
      <Card title="Branch FBR configuration">
        <form onSubmit={submit} className="space-y-4">
          <Field label="Branch">
            <select
              className={inputCls}
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                void load(e.target.value);
              }}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            FBR enabled for this branch
          </label>
          <div className="flex gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="fbr-mode" checked={mode === "test"} onChange={() => setMode("test")} />
              Test mode (simulated)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="fbr-mode" checked={mode === "live"} onChange={() => setMode("live")} />
              Live mode (real submission)
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="FBR POS ID">
              <input className={inputCls} value={posId} onChange={(e) => setPosId(e.target.value)} placeholder="e.g. 123456" />
            </Field>
            <Field label="Business NTN">
              <input className={inputCls} value={ntn} onChange={(e) => setNtn(e.target.value)} placeholder="e.g. 1234567-8" />
            </Field>
            <Field label="STRN (optional)">
              <input className={inputCls} value={strn} onChange={(e) => setStrn(e.target.value)} />
            </Field>
            <Field label="FBR API endpoint (live mode, https)">
              <input className={inputCls} value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} placeholder="https://…" />
            </Field>
          </div>
          <Field label={hasToken ? "API token (stored — leave blank to keep, or tick clear)" : "API token"}>
            <input
              type="password"
              className={inputCls}
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder={hasToken ? "•••••••• (stored)" : "Token from FBR / integrator"}
              autoComplete="off"
            />
          </Field>
          {hasToken && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={clearToken} onChange={(e) => setClearToken(e.target.checked)} />
              Remove the stored token
            </label>
          )}
          <div className="flex items-center gap-3">
            <button className={btnCls} disabled={busy}>Save FBR settings</button>
            {saved && <span className="text-sm font-medium text-emerald-300">Saved ✓</span>}
          </div>
        </form>
      </Card>
    </div>
  );
}
