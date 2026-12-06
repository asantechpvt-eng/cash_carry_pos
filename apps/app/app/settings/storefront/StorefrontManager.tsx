"use client";

// Storefront settings (Phase 8, M12): the switches and texts of the
// public ordering page at /store/<slug>. When "accepting orders" is
// off, the public page says so AND the server refuses placement — the
// toggle is enforced in lib/storefront.ts, not just hidden in the UI.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  apiGet,
  apiPut,
  type BranchRow,
  type StorefrontSettingsRow,
} from "@/lib/client";
import { Card, ErrorBox, Field, btnCls, inputCls } from "../../components/ui";

interface MeRow {
  tenant: { slug: string; name: string };
}

export default function StorefrontManager() {
  const [slug, setSlug] = useState("");
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [form, setForm] = useState({
    enabled: false,
    acceptingOrders: true,
    headline: "",
    welcomeText: "",
    announcement: "",
    bannerColor: "#111827",
    minOrder: "0",
    branchId: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, b, me] = await Promise.all([
        apiGet<{ settings: StorefrontSettingsRow }>("/api/settings/storefront"),
        apiGet<{ branches: BranchRow[] }>("/api/branches"),
        apiGet<MeRow>("/api/me"),
      ]);
      const st = s.settings;
      setBranches(b.branches.filter((x) => x.is_active));
      setSlug(me.tenant?.slug ?? "");
      setForm({
        enabled: st.enabled,
        acceptingOrders: st.accepting_orders,
        headline: st.headline ?? "",
        welcomeText: st.welcome_text ?? "",
        announcement: st.announcement ?? "",
        bannerColor: st.banner_color || "#111827",
        minOrder: (st.min_order_paisa / 100).toFixed(2),
        branchId: st.branch_id ?? "",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await apiPut("/api/settings/storefront", {
        enabled: form.enabled,
        acceptingOrders: form.acceptingOrders,
        headline: form.headline || null,
        welcomeText: form.welcomeText || null,
        announcement: form.announcement || null,
        bannerColor: form.bannerColor,
        minOrder: form.minOrder,
        branchId: form.branchId || null,
      });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      {saved && (
        <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
          Storefront settings saved.
        </p>
      )}
      <Card title="Online Ordering (Storefront)">
        <form onSubmit={onSubmit} className="space-y-4">
          <label className="flex items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              className="h-4 w-4"
            />
            Storefront enabled — the public page is live
          </label>
          <label className="flex items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={form.acceptingOrders}
              onChange={(e) => setForm({ ...form, acceptingOrders: e.target.checked })}
              className="h-4 w-4"
            />
            Accepting orders right now
          </label>
          <p className="text-xs text-muted">
            Turning “accepting” off shows “not accepting orders right now” on the
            public page and blocks checkout on the server too.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Headline">
              <input
                className={inputCls}
                value={form.headline}
                onChange={(e) => setForm({ ...form, headline: e.target.value })}
                placeholder="e.g. Fresh from our kitchen"
              />
            </Field>
            <Field label="Banner colour">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.bannerColor}
                  onChange={(e) => setForm({ ...form, bannerColor: e.target.value })}
                  className="h-10 w-14 rounded border border-line"
                />
                <input
                  className={inputCls}
                  value={form.bannerColor}
                  onChange={(e) => setForm({ ...form, bannerColor: e.target.value })}
                />
              </div>
            </Field>
          </div>
          <Field label="Welcome text">
            <textarea
              className={inputCls}
              rows={3}
              value={form.welcomeText}
              onChange={(e) => setForm({ ...form, welcomeText: e.target.value })}
              placeholder="A line or two your customers see above the menu"
            />
          </Field>
          <Field label="Announcement (optional banner)">
            <input
              className={inputCls}
              value={form.announcement}
              onChange={(e) => setForm({ ...form, announcement: e.target.value })}
              placeholder="e.g. Free delivery this weekend"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Minimum order (Rs, items subtotal)">
              <input
                className={inputCls}
                inputMode="decimal"
                value={form.minOrder}
                onChange={(e) => setForm({ ...form, minOrder: e.target.value })}
              />
            </Field>
            <Field label="Orders go to branch">
              <select
                className={inputCls}
                value={form.branchId}
                onChange={(e) => setForm({ ...form, branchId: e.target.value })}
              >
                <option value="">First active branch (automatic)</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <p className="text-sm text-muted">
            Online orders land on the chosen branch&rsquo;s open till session and
            wait for acceptance on the Orders board — the kitchen only sees them
            after you accept. Public page:{" "}
            {slug ? (
              <a className="font-medium underline" href={`/store/${slug}`} target="_blank" rel="noreferrer">
                /store/{slug}
              </a>
            ) : (
              "—"
            )}
            <br />
            On tables, use{" "}
            <Link href="/settings/storefront/qr" className="font-medium underline">
              Table QR Cards
            </Link>{" "}
            — each printed card orders for its own table.
          </p>
          <button type="submit" className={btnCls} disabled={busy}>
            {busy ? "Saving…" : "Save storefront settings"}
          </button>
        </form>
      </Card>
    </div>
  );
}
