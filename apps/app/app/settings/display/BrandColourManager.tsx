"use client";

// Brand Colour (Desi Till theme, schema 045) — the desi_restaurant
// owner's own accent for the Desi till, picked to match the
// restaurant's logo. Stored as tenant_settings.brand_color through
// the general-settings PUT (the Display card's full-body pattern:
// core fields re-sent from the loaded row, fee keys ABSENT so the
// stored fees are kept). NULL = the default Desi orange #F97316.
//
// DESI-ONLY, twice over: this card renders nothing at all unless
// /api/me says the tenant is a desi_restaurant (restaurant and
// retail owners never see it), and the API itself refuses a
// brandColor write from any other business type. Consumers: the
// Desi till (its --desi-* palette) AND the whole dashboard —
// AppShell publishes the colour as --brand-* variables
// (lib/brand-theme.ts) and every brand surface follows.

import { useEffect, useRef, useState } from "react";
import {
  apiGet,
  apiPut,
  type TenantSettingsRow,
} from "@/lib/client";
import {
  BRAND_COLOR_PRESETS,
  DEFAULT_BRAND_COLOR,
  brandPalette,
  normalizeBrandColor,
} from "@/lib/brand-color";
import { Card, EmptyNote, ErrorBox, btnCls, btnGhostCls } from "../../components/ui";

type SaveState = "idle" | "saving" | "saved";

/** A miniature of the Desi till in one mode, drawn from the draft
 *  palette — the owner sees the pick on a tab pill, an item price
 *  and the Pay Now bar before saving. */
function MiniPreview({ mode, color }: { mode: "light" | "dark"; color: string }) {
  const surface = mode === "light" ? "#ffffff" : "#14211a";
  const p = brandPalette(color, surface);
  const ink = mode === "light" ? "#1e2a4a" : "#eaf3ed";
  const line = mode === "light" ? "#e2e8f0" : "#274233";
  return (
    <div
      className="min-w-0 flex-1 overflow-hidden rounded-xl border"
      style={{ backgroundColor: surface, borderColor: line }}
    >
      <div
        className="h-1.5"
        style={{
          background: `linear-gradient(90deg, ${p.accent} 0%, ${p.light} 38%, ${
            mode === "light" ? "#334155" : "#35523d"
          } 78%, ${mode === "light" ? "#1e2a4a" : "#eaf3ed"} 100%)`,
        }}
      />
      <div className="space-y-2 p-3">
        <div className="flex items-center gap-1.5">
          <span
            className="rounded-full px-2.5 py-1 text-[11px] font-semibold"
            style={{ backgroundColor: p.accent, color: p.onAccent }}
          >
            All Items
          </span>
          <span className="rounded-full px-2.5 py-1 text-[11px] font-semibold" style={{ color: ink }}>
            Karahi
          </span>
        </div>
        <div
          className="flex items-center justify-between rounded-lg border px-2.5 py-2"
          style={{ borderColor: line }}
        >
          <span className="text-[11px] font-semibold" style={{ color: ink }}>
            Chicken Karahi <span style={{ color: p.text }}>★</span>
          </span>
          <span className="text-[12px] font-extrabold" style={{ color: p.text }}>
            Rs 950
          </span>
        </div>
        <div
          className="rounded-lg px-3 py-2 text-center text-[12px] font-bold"
          style={{ backgroundColor: p.accent, color: p.onAccent }}
        >
          Pay Now · Rs 1,026
        </div>
        <p className="text-center text-[10px] font-medium uppercase tracking-wider" style={{ color: mode === "light" ? "#94a3b8" : "#84a58d" }}>
          {mode === "light" ? "Light mode" : "Dark mode"}
        </p>
      </div>
    </div>
  );
}

export default function BrandColourManager() {
  // null = still resolving / not a desi tenant (render nothing).
  const [isDesi, setIsDesi] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<TenantSettingsRow | null>(null);
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<string>(DEFAULT_BRAND_COLOR.toLowerCase());
  const [customHex, setCustomHex] = useState("");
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
        setDraft(normalizeBrandColor(g.settings.brand_color));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load brand colour");
        setIsDesi(true); // show the card with the error rather than vanish
      }
    })();
    return () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    };
  }, []);

  const savedColor = settings ? normalizeBrandColor(settings.brand_color) : null;
  const isDefaultSaved = settings?.brand_color == null;
  const dirty = savedColor !== null && draft !== savedColor;
  const readOnly = isOwner === false;
  const customActive =
    !BRAND_COLOR_PRESETS.some((p) => p.hex.toLowerCase() === draft) &&
    draft !== DEFAULT_BRAND_COLOR.toLowerCase();

  async function save(next: string | null) {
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
          brandColor: next,
        },
      );
      setSettings(res.settings);
      setDraft(normalizeBrandColor(res.settings.brand_color));
      setSaveState("saved");
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveState("idle"), 2500);
    } catch (e) {
      setSaveState("idle");
      setError(e instanceof Error ? e.message : "Failed to save brand colour");
    }
  }

  function applyCustomHex() {
    const raw = customHex.trim();
    const withHash = raw.startsWith("#") ? raw : `#${raw}`;
    if (/^#[0-9a-fA-F]{6}$/.test(withHash)) {
      setDraft(withHash.toLowerCase());
      setError(null);
    } else {
      setError("Enter a 6-digit hex colour like #166534.");
    }
  }

  if (isDesi !== true) return null;

  return (
    <Card
      title="Brand Colour"
      action={
        saveState === "saving" ? (
          <span className="rounded-full bg-raised px-3 py-1 text-xs font-semibold text-muted ring-1 ring-inset ring-line2">
            Saving…
          </span>
        ) : saveState === "saved" ? (
          <span className="rounded-full bg-emerald-500/12 px-3 py-1 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/25">
            ✓ Saved
          </span>
        ) : undefined
      }
    >
      <ErrorBox error={error} />
      {settings === null ? (
        <EmptyNote>Loading brand colour…</EmptyNote>
      ) : (
        <>
          <p className="max-w-2xl text-sm leading-relaxed text-muted">
            Match the whole dashboard to your restaurant&rsquo;s logo. The
            colour you pick becomes the accent everywhere — the sidebar,
            buttons, tabs, the till and the Pay button — in both light and
            dark mode. Status colours keep their usual meanings: green
            still means paid and positive, amber a warning, red a problem.
          </p>
          {readOnly && (
            <p className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-200">
              Only the owner can change the brand colour — you can look, but
              saving is locked.
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-start gap-2.5">
            {BRAND_COLOR_PRESETS.map((preset) => {
              const hex = preset.hex.toLowerCase();
              const selected = draft === hex;
              return (
                <button
                  key={preset.hex}
                  type="button"
                  disabled={readOnly}
                  onClick={() => setDraft(hex)}
                  aria-pressed={selected}
                  title={preset.label}
                  className={`flex w-[76px] flex-col items-center gap-1.5 rounded-xl border p-2 transition ${
                    selected
                      ? "border-emerald-400/60 bg-raised"
                      : "border-line hover:border-line2"
                  } disabled:opacity-50`}
                >
                  <span
                    className="h-9 w-9 rounded-full ring-1 ring-inset ring-black/20"
                    style={{ backgroundColor: preset.hex }}
                  />
                  <span className="text-center text-[10px] font-medium leading-tight text-muted">
                    {preset.label}
                  </span>
                </button>
              );
            })}
            <div
              className={`flex w-[76px] flex-col items-center gap-1.5 rounded-xl border p-2 ${
                customActive ? "border-emerald-400/60 bg-raised" : "border-line"
              }`}
            >
              <label
                className="relative block h-9 w-9 cursor-pointer overflow-hidden rounded-full ring-1 ring-inset ring-black/20"
                style={{
                  background: customActive
                    ? draft
                    : "conic-gradient(#ef4444,#f59e0b,#84cc16,#06b6d4,#8b5cf6,#ef4444)",
                }}
                title="Pick a custom colour"
              >
                <input
                  type="color"
                  disabled={readOnly}
                  value={customActive ? draft : "#f97316"}
                  onChange={(e) => setDraft(e.target.value.toLowerCase())}
                  className="absolute inset-0 cursor-pointer opacity-0"
                  aria-label="Pick a custom brand colour"
                />
              </label>
              <span className="text-center text-[10px] font-medium leading-tight text-muted">
                Custom
              </span>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span
              className="h-8 w-8 rounded-lg ring-1 ring-inset ring-black/20"
              style={{ backgroundColor: draft }}
            />
            <input
              value={customHex}
              onChange={(e) => setCustomHex(e.target.value)}
              onBlur={applyCustomHex}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyCustomHex();
              }}
              placeholder={draft.toUpperCase()}
              disabled={readOnly}
              aria-label="Brand colour hex code"
              className="w-32 rounded-xl border border-line bg-inset px-3 py-2 font-mono text-sm uppercase text-ink outline-none transition placeholder:text-faint field-focus focus:ring-2 disabled:opacity-50"
            />
            <span className="text-sm text-muted">
              {isDefaultSaved && !dirty
                ? "Currently the default look — no custom colour saved."
                : dirty
                  ? "Unsaved change — Save applies it across the whole dashboard."
                  : "This is the colour your dashboard is using now."}
            </span>
          </div>

          <div className="mt-5 flex flex-col gap-3 sm:flex-row">
            <MiniPreview mode="light" color={draft} />
            <MiniPreview mode="dark" color={draft} />
          </div>

          <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
            <button
              className={btnCls}
              disabled={readOnly || saveState === "saving" || !dirty}
              onClick={() => void save(draft)}
            >
              Save brand colour
            </button>
            <button
              className={btnGhostCls}
              disabled={readOnly || saveState === "saving" || isDefaultSaved}
              onClick={() => void save(null)}
            >
              Reset to default
            </button>
          </div>
        </>
      )}
    </Card>
  );
}
