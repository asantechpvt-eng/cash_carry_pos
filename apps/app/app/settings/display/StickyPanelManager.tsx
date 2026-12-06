"use client";

// Sticky Order Panel (Desi till, schema 082) — the owner's switch
// for the Desi till's sticky order panel (Settings → Display).
// Stored as tenant_settings.desi_sticky_panel through the
// general-settings PUT (the Display cards' full-body pattern: core
// fields re-sent from the loaded row, every other key ABSENT so the
// stored values are kept). DEFAULT ON: an absent key reads ON, and
// only an explicit OFF renders the pre-sticky panel.
//
// DESI-ONLY, twice over — like the Brand Colour card beside it:
// this card renders nothing at all unless /api/me says the tenant
// is a desi_restaurant, and the API itself refuses a
// desiStickyPanel write from any other business type. The switch
// saves automatically (the Display page's toggle pattern); the
// whole row is the tap target, a full 44px+ tall.

import { useEffect, useRef, useState } from "react";
import {
  apiGet,
  apiPut,
  type TenantSettingsRow,
} from "@/lib/client";
import { Card, EmptyNote, ErrorBox } from "../../components/ui";

type SaveState = "idle" | "saving" | "saved";

export default function StickyPanelManager() {
  // null = still resolving / not a desi tenant (render nothing).
  const [isDesi, setIsDesi] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<TenantSettingsRow | null>(null);
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [on, setOn] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const me = await apiGet<{ businessType?: string | null; role?: string | null }>(
          "/api/me",
        );
        if (me.businessType !== "desi_restaurant") {
          setIsDesi(false);
          return;
        }
        setIsDesi(true);
        setIsOwner(me.role ? me.role.toLowerCase() === "owner" : null);
        const g = await apiGet<{ settings: TenantSettingsRow }>("/api/settings/general");
        setSettings(g.settings);
        // Absent key = ON (the default) — never read it as OFF.
        setOn(g.settings.desi_sticky_panel !== false);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load panel settings");
        setIsDesi(true); // show the card with the error rather than vanish
      }
    })();
    return () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    };
  }, []);

  async function save(next: boolean) {
    if (!settings) return;
    setSaveState("saving");
    setError(null);
    try {
      const res = await apiPut<{ settings: TenantSettingsRow }>(
        "/api/settings/general",
        {
          currencyCode: settings.currency_code,
          currencySymbol: settings.currency_symbol,
          roundingRule: settings.rounding_rule,
          receiptHeader: settings.receipt_header,
          receiptFooter: settings.receipt_footer,
          receiptShowTaxBreakdown: settings.receipt_show_tax_breakdown,
          receiptShowQr: settings.receipt_show_qr,
          receiptPaperWidthMm: settings.receipt_paper_width_mm,
          receiptLanguage: settings.receipt_language,
          kdsStaleMinutes: settings.kds_stale_minutes ?? 10,
          desiStickyPanel: next,
        },
      );
      setSettings(res.settings);
      setOn(res.settings.desi_sticky_panel !== false);
      setSaveState("saved");
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveState("idle"), 2500);
    } catch (e) {
      setSaveState("idle");
      setError(e instanceof Error ? e.message : "Failed to save");
      // Re-sync from the server so the switch never lies.
      try {
        const g = await apiGet<{ settings: TenantSettingsRow }>("/api/settings/general");
        setSettings(g.settings);
        setOn(g.settings.desi_sticky_panel !== false);
      } catch {
        /* keep the error already shown */
      }
    }
  }

  function toggle(next: boolean) {
    if (!settings || saveState === "saving") return;
    setOn(next); // optimistic; save() re-syncs on failure
    void save(next);
  }

  if (isDesi !== true) return null;

  const readOnly = isOwner === false;

  return (
    <Card
      title="Desi Till — Order Panel"
      action={
        saveState === "saving" ? (
          <span className="rounded-full bg-raised px-3 py-1 text-xs font-semibold text-muted ring-1 ring-inset ring-line2">
            Saving…
          </span>
        ) : saveState === "saved" ? (
          <span className="rounded-full bg-emerald-500/12 px-3 py-1 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/25">
            ✓ Auto-saved
          </span>
        ) : undefined
      }
    >
      <ErrorBox error={error} />
      {settings === null ? (
        <EmptyNote>Loading panel settings…</EmptyNote>
      ) : (
        <>
          {readOnly && (
            <p className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-200">
              Only the owner can change this — you can look, but the
              switch is locked.
            </p>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label="Sticky order panel"
            disabled={readOnly || saveState === "saving"}
            onClick={() => toggle(!on)}
            className="-mx-2 flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 py-3 text-left transition-colors duration-150 hover:bg-raised/40 disabled:opacity-50"
          >
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                Sticky order panel
              </span>
              <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                Keeps the order panel fixed on screen; its contents scroll
                inside the panel.
              </span>
            </span>
            <span
              aria-hidden="true"
              className={`relative h-6 w-11 shrink-0 rounded-full transition duration-200 ${
                on
                  ? "bg-gradient-to-r from-emerald-500 to-teal-500 shadow-glow ring-1 ring-inset ring-white/20"
                  : "bg-raised shadow-[inset_0_0_0_1px_var(--color-line2)]"
              }`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all duration-150 ${
                  on ? "left-[22px]" : "left-0.5"
                }`}
              />
            </span>
          </button>
          <p className="mt-2 text-[13px] text-faint">
            On is the standard look. Turn it off and the till panel goes
            back to its earlier natural-height layout; the panel&rsquo;s
            contents and order never change either way.
          </p>
        </>
      )}
    </Card>
  );
}
