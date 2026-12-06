"use client";

// Display Customize — which blocks of the Home operations dashboard
// this tenant shows (tenant_settings.home_widgets, schema 029).
// Toggles save automatically (the general-settings PUT is owner +
// PIN gated at the API; other cards saving through the same endpoint
// never touch this value — an absent key keeps the stored map).
// Storage/UX language follows the till panel pack (lib/home-widgets
// mirrors lib/till-panel: lenient normalize on read, strict validate
// on save) and the Kitchen card's full-body save through
// /api/settings/general.

import { useEffect, useRef, useState } from "react";
import {
  apiGet,
  apiPut,
  type TenantSettingsRow,
} from "@/lib/client";
import {
  HOME_WIDGET_GROUPS,
  HOME_WIDGET_HINTS,
  HOME_WIDGET_LABELS,
  defaultHomeWidgets,
  normalizeHomeWidgets,
  type HomeWidgetId,
  type HomeWidgetMap,
} from "@/lib/home-widgets";
import {
  isRetailFamilyBusinessType,
  type BusinessType,
} from "@/lib/business-type";
import { Card, EmptyNote, ErrorBox, btnGhostCls } from "../../components/ui";

// Retail-family tenants: the Home figure blocks (orders, tickets,
// kitchen attention, hourly chart…) are restaurant-order surfaces
// that never render on a retail Home — the retail figures live on
// /retail/dashboard. The one block a retail Home does render is the
// quick-actions row, so it is the one toggle a retail tenant sees,
// with retail wording.
const RETAIL_WIDGET_HINTS: Partial<Record<HomeWidgetId, string>> = {
  quick_actions: "New sale, Add product and View reports shortcuts.",
  retail_graphs:
    "Animated sales graphs: today and this month, the sales trend, payment mix and top products.",
};

type SaveState = "idle" | "saving" | "saved";

function WidgetSwitch({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled: boolean;
  label: string;
  onToggle: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onToggle(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition duration-200 disabled:opacity-50 ${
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
    </button>
  );
}

export default function DisplayManager() {
  const [settings, setSettings] = useState<TenantSettingsRow | null>(null);
  const [widgets, setWidgets] = useState<HomeWidgetMap>(() => defaultHomeWidgets());
  const [isOwner, setIsOwner] = useState<boolean | null>(null);
  const [businessType, setBusinessType] = useState<BusinessType | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [g, me] = await Promise.all([
          apiGet<{ settings: TenantSettingsRow }>("/api/settings/general"),
          apiGet<{ role: string | null; businessType?: string }>(
            "/api/me",
          ).catch(() => ({ role: null, businessType: undefined })),
        ]);
        setSettings(g.settings);
        setWidgets(normalizeHomeWidgets(g.settings.home_widgets));
        setIsOwner(me.role ? me.role.toLowerCase() === "owner" : null);
        setBusinessType(
          me.businessType ? (me.businessType as BusinessType) : null,
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load display settings");
      }
    })();
    return () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    };
  }, []);

  // Full-body save through the general endpoint (the Kitchen card's
  // pattern): every core field is re-sent from the loaded row, the
  // fee keys stay ABSENT so the stored fees are kept, and homeWidgets
  // carries the new map — or null for "reset to defaults".
  async function save(next: HomeWidgetMap | null) {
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
          homeWidgets: next,
        },
      );
      setSettings(res.settings);
      setWidgets(normalizeHomeWidgets(res.settings.home_widgets));
      setSaveState("saved");
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveState("idle"), 2500);
    } catch (e) {
      setSaveState("idle");
      setError(e instanceof Error ? e.message : "Failed to save");
      // Re-sync from the server so the switches never lie.
      try {
        const g = await apiGet<{ settings: TenantSettingsRow }>("/api/settings/general");
        setSettings(g.settings);
        setWidgets(normalizeHomeWidgets(g.settings.home_widgets));
      } catch {
        /* keep the error already shown */
      }
    }
  }

  function toggle(id: HomeWidgetId, on: boolean) {
    if (!settings || saveState === "saving") return;
    const next = { ...widgets, [id]: on };
    setWidgets(next); // optimistic; save() re-syncs on failure
    void save(next);
  }

  function resetDefaults() {
    if (!settings || saveState === "saving") return;
    setWidgets(defaultHomeWidgets());
    void save(null);
  }

  const readOnly = isOwner === false;
  const retailFamily = isRetailFamilyBusinessType(businessType);
  // Retail Home renders the sales-graphs section and the
  // quick-actions block (see the note at the top of this file) —
  // the other toggles would control restaurant blocks that never
  // appear, so they are not offered.
  const groups = retailFamily
    ? HOME_WIDGET_GROUPS.map((g) => ({
        ...g,
        ids: g.ids.filter((id) => id === "quick_actions" || id === "retail_graphs"),
      })).filter((g) => g.ids.length > 0)
    : HOME_WIDGET_GROUPS;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Display</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
          Choose which cards and sections appear on this{" "}
          {retailFamily ? "shop" : "restaurant"}&rsquo;s Home dashboard.
          Changes save automatically and apply to everyone here — each role
          still only sees what its role allows.
        </p>
      </div>
      <ErrorBox error={error} />
      <Card
        title="Home dashboard blocks"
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
        {settings === null ? (
          <EmptyNote>Loading display settings…</EmptyNote>
        ) : (
          <>
            {readOnly && (
              <p className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-200">
                Only the owner can change these — you can look, but the
                switches are locked.
              </p>
            )}
            {groups.map((group) => (
              <div key={group.title} className="mb-5 last:mb-0">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-faint">
                  {group.title}
                </h3>
                <ul className="mt-1 divide-y divide-line">
                  {group.ids.map((id) => (
                    <li
                      key={id}
                      className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 transition-colors duration-150 hover:bg-raised/40"
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink">
                          {HOME_WIDGET_LABELS[id]}
                        </span>
                        <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                          {retailFamily
                            ? (RETAIL_WIDGET_HINTS[id] ?? HOME_WIDGET_HINTS[id])
                            : HOME_WIDGET_HINTS[id]}
                        </span>
                      </span>
                      <WidgetSwitch
                        on={widgets[id]}
                        disabled={readOnly || saveState === "saving"}
                        label={HOME_WIDGET_LABELS[id]}
                        onToggle={(next) => toggle(id, next)}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
              <button
                className={btnGhostCls}
                disabled={readOnly || saveState === "saving"}
                onClick={resetDefaults}
              >
                Reset to defaults
              </button>
              <span className="text-[13px] text-faint">
                Defaults = every block on.
              </span>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
