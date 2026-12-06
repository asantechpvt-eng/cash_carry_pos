"use client";

// Starter-template picker — shared by the first-run wizard (Home) and
// the Menu → Items empty state. Shows the four repo templates
// (lib/menu-templates) as cards; picking one asks for an explicit
// confirm ("this creates N items") before the single write happens
// (POST /api/onboarding/apply-template, which itself refuses with 409
// when the menu is no longer empty).

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import {
  MENU_TEMPLATE_SUMMARIES,
  type MenuTemplateSummary,
} from "@/lib/menu-templates";
import { Pill, btnCls, btnGhostCls } from "./ui";

interface ApplySummary {
  categories: number;
  items: number;
  variants: number;
  addonGroups: number;
  addons: number;
}

function summaryLine(s: MenuTemplateSummary): string {
  const bits = [`${s.itemCount} items`, `${s.categoryCount} categories`];
  if (s.variantCount > 0) bits.push(`${s.variantCount} size options`);
  if (s.addonGroupName) bits.push(`"${s.addonGroupName}" extras`);
  return bits.join(" · ");
}

function createdLine(s: ApplySummary): string {
  const bits = [`${s.items} items`, `${s.categories} categories`];
  if (s.variants > 0) bits.push(`${s.variants} size options`);
  if (s.addons > 0) bits.push(`${s.addons} extras`);
  return bits.join(", ");
}

export default function TemplatePicker({
  onApplied,
}: {
  onApplied?: (templateName: string, summary: ApplySummary) => void;
}) {
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedName, setAppliedName] = useState<string | null>(null);

  async function apply(t: MenuTemplateSummary) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ summary: ApplySummary }>(
        "/api/onboarding/apply-template",
        { templateKey: t.key },
      );
      setConfirmKey(null);
      setAppliedName(t.name);
      onApplied?.(t.name, res.summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not apply the template");
    } finally {
      setBusy(false);
    }
  }

  if (appliedName) {
    return (
      <p className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
        <strong>{appliedName}</strong> is on your menu. You can rename,
        reprice or delete any of it from the Menu screens — it is yours now.
      </p>
    );
  }

  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        {MENU_TEMPLATE_SUMMARIES.map((t) => (
          <div
            key={t.key}
            className="rounded-2xl border border-line bg-inset/40 p-4 ring-1 ring-inset ring-white/5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold tracking-tight text-ink">
                {t.name}
              </h3>
              <Pill tone="green">{t.itemCount} items</Pill>
            </div>
            <p className="mt-1 text-sm leading-relaxed text-muted">{t.blurb}</p>
            <p className="mt-2 text-xs font-medium text-faint">{summaryLine(t)}</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {t.sampleItems.map((name) => (
                <span
                  key={name}
                  className="rounded-full bg-raised px-2 py-0.5 text-xs text-muted ring-1 ring-inset ring-white/10"
                >
                  {name}
                </span>
              ))}
              <span className="px-1 py-0.5 text-xs text-faint">
                + {t.itemCount - t.sampleItems.length} more
              </span>
            </div>
            {confirmKey === t.key ? (
              <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-500/[0.07] px-3.5 py-3">
                <p className="text-sm leading-relaxed text-ink2">
                  This creates <strong>{t.itemCount} items</strong> in{" "}
                  <strong>{t.categoryCount} categories</strong>
                  {t.addonGroupName ? (
                    <>
                      , plus the <strong>{t.addonGroupName}</strong> extras
                      group
                    </>
                  ) : null}
                  . Nothing is final — you can edit or delete everything
                  afterwards.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={btnCls}
                    disabled={busy}
                    onClick={() => void apply(t)}
                  >
                    {busy ? "Adding…" : `Yes, add the ${t.name} menu`}
                  </button>
                  <button
                    type="button"
                    className={btnGhostCls}
                    disabled={busy}
                    onClick={() => setConfirmKey(null)}
                  >
                    Not this one
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={`${btnGhostCls} mt-4`}
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setConfirmKey(t.key);
                }}
              >
                Use this template
              </button>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The Menu → Items empty-state action ("Start from a template"):
 * renders the picker for owner/supervisor while the menu is empty and
 * nothing otherwise. Self-gating via /api/onboarding/state — the API
 * keeps the real write gate regardless of what renders here.
 */
export function TemplateStarter({ onApplied }: { onApplied?: () => void }) {
  const [visible, setVisible] = useState(false);

  const check = useCallback(async () => {
    try {
      const s = await apiGet<{
        role: string | null;
        menuItemCount: number;
      }>("/api/onboarding/state");
      setVisible(
        (s.role === "owner" || s.role === "supervisor") &&
          s.menuItemCount === 0,
      );
    } catch {
      setVisible(false);
    }
  }, []);
  useEffect(() => {
    void check();
  }, [check]);

  if (!visible) return null;
  return (
    <div className="mb-5">
      <h3 className="text-sm font-semibold tracking-tight text-ink">
        Start from a template
      </h3>
      <p className="mb-3 mt-1 text-sm text-muted">
        Your menu is empty. Pick a ready-made menu and adjust it later —
        or add items one by one above.
      </p>
      <TemplatePicker
        onApplied={() => {
          setVisible(false);
          onApplied?.();
        }}
      />
    </div>
  );
}
