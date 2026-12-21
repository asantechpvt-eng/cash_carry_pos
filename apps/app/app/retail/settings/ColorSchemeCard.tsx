"use client";

// Color Scheme card — Settings -> System Configuration
// (/retail/settings). Owner order, 8 Dec 2026: the owner builds
// the light + dark colour scheme himself — presets, a colour picker
// + hex input per field, a live preview of both modes, Save and
// Reset to default. Colours only; no fonts, no layout.
//
// Owner order, 24 Dec 2026: the page must look professional and be
// easy — ready-theme cards with no overlapping badges, and every
// colour field carrying a clear label that says what the colour is
// used for, grouped by job (brand, buttons, screens, status).
//
// Storage: GET/PATCH /api/retail/settings/color-scheme (owner
// only; tenant_settings.color_scheme, schema 200). The card edits
// a full resolved scheme (defaults filled by the GET); Save stores
// it, Reset stores null (the current Alkareem look). After either,
// the card fires COLOR_SCHEME_CHANGED_EVENT so AppShell re-applies
// the scheme immediately without a reload.

import { useEffect, useState, type CSSProperties } from "react";
import { apiGet, apiPatch } from "@/lib/client";
import {
  COLOR_SCHEME_CHANGED_EVENT,
  COLOR_SCHEME_PRESETS,
  DEFAULT_COLOR_SCHEME,
  resolveColorSchemeDefaults,
  resolveColorSchemeVars,
  type ColorSchemeField,
  type ColorSchemeMode,
  type FullColorScheme,
} from "@/lib/color-scheme";
import {
  btnCls,
  btnGhostCls,
  ErrorBox,
} from "../../components/ui";
import { SettingsCard } from "./SettingsCard";
import { isDemoMode } from "@/lib/demo-mode";

/** Every colour, grouped by the job it does, each with a plain
 *  label and a "used for" line so nothing is a mystery hex. */
const FIELD_GROUPS: {
  title: string;
  fields: { field: ColorSchemeField; label: string; hint: string }[];
}[] = [
  {
    title: "Brand colours",
    fields: [
      {
        field: "primary",
        label: "Main brand colour",
        hint: "Sidebar, headings and the selected menu item",
      },
      {
        field: "accent",
        label: "Accent colour",
        hint: "Links, icons and small highlights",
      },
    ],
  },
  {
    title: "Buttons",
    fields: [
      {
        field: "buttonBg",
        label: "Button colour",
        hint: "Main buttons such as Save and Add",
      },
      {
        field: "buttonText",
        label: "Button text colour",
        hint: "The words written on the main buttons",
      },
    ],
  },
  {
    title: "Screens",
    fields: [
      {
        field: "background",
        label: "Page background",
        hint: "The empty area behind every screen",
      },
      {
        field: "surface",
        label: "Card colour",
        hint: "Boxes, cards, tables and popups",
      },
      {
        field: "text",
        label: "Text colour",
        hint: "The main writing on every screen",
      },
    ],
  },
  {
    title: "Status",
    fields: [
      {
        field: "success",
        label: "Cash+ / success colour",
        hint: "Cash+ amounts, Paid badges and success messages",
      },
    ],
  },
];

function isHex(value: string): value is `#${string}` {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/** One labelled colour editor: the label and its job on top, the
 *  swatch picker and the hex box under it. Nothing unlabelled. */
function ColorField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div className="min-w-0 rounded-xl border border-line bg-inset px-3 py-2.5">
      <div className="text-sm font-semibold text-ink">{label}</div>
      <div className="mt-0.5 text-xs leading-snug text-muted">{hint}</div>
      <div className="mt-2 flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={value}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
          className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-line bg-panel p-0.5"
        />
        <input
          type="text"
          aria-label={`${label} hex value`}
          value={text}
          spellCheck={false}
          onChange={(e) => {
            const next = e.target.value.trim();
            setText(next);
            if (isHex(next)) onChange(next.toLowerCase());
          }}
          className="w-24 shrink-0 rounded-xl border border-line bg-panel px-2 py-1.5 font-mono text-sm uppercase text-ink outline-none transition duration-200 placeholder:text-faint hover:border-line2 focus:ring-2"
        />
        <span
          aria-hidden="true"
          className="h-6 min-w-0 flex-1 rounded-md border border-line"
          style={{ backgroundColor: value }}
        />
      </div>
    </div>
  );
}

/** Live preview of one mode, painted with the draft scheme: a mini
 *  screen with a sidebar strip, a card, a button and money lines. */
function ModePreview({
  title,
  mode,
  draft,
}: {
  title: string;
  mode: ColorSchemeMode;
  draft: FullColorScheme;
}) {
  const vars = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: draft,
    mode,
  });
  const style = {
    ...(vars ?? {}),
    backgroundColor: "var(--color-app)",
    color: "var(--color-ink)",
  } as CSSProperties;
  return (
    <div
      className="overflow-hidden rounded-xl border border-line"
      style={style}
    >
      <div className="border-b border-line px-3 py-1.5 text-xs font-semibold uppercase tracking-wide opacity-70">
        {title}
      </div>
      <div className="flex">
        <div
          aria-hidden="true"
          className="flex w-10 shrink-0 flex-col items-center gap-1.5 py-3"
          style={{ backgroundColor: draft[mode].primary }}
        >
          <span className="h-2 w-6 rounded-full bg-white/85" />
          <span className="h-2 w-6 rounded-full bg-white/40" />
          <span className="h-2 w-6 rounded-full bg-white/40" />
          <span className="h-2 w-6 rounded-full bg-white/40" />
        </div>
        <div className="min-w-0 flex-1 space-y-2.5 p-3">
          <div
            className="rounded-lg border p-3"
            style={{
              backgroundColor: "var(--color-panel)",
              borderColor: "var(--color-line)",
            }}
          >
            <div className="text-sm font-semibold">Sample bill</div>
            <div className="text-xs opacity-70">
              Card text follows the scheme.
            </div>
            <div
              className="mt-1.5 text-xs font-semibold"
              style={{ color: "var(--color-success-text)" }}
            >
              Cash+ Rs 1,000
            </div>
            <div className="text-xs font-semibold text-red-500">
              Cash- Rs 200
            </div>
            <div
              className="mt-1 text-xs font-medium"
              style={{ color: "var(--color-accent)" }}
            >
              Accent text and links
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="bg-grad-primary rounded-lg px-3 py-1.5 text-sm font-semibold shadow-sm">
              Save
            </span>
            <span
              className="rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset"
              style={{
                backgroundColor:
                  "color-mix(in oklab, var(--color-success) 12%, transparent)",
                color: "var(--color-success-text)",
              }}
            >
              Paid
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ColorSchemeCard() {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ColorSchemeMode>("light");
  const [saved, setSaved] = useState<FullColorScheme>(DEFAULT_COLOR_SCHEME);
  const [savedCustom, setSavedCustom] = useState(false);
  const [draft, setDraft] = useState<FullColorScheme>(DEFAULT_COLOR_SCHEME);

  useEffect(() => {
    (async () => {
      try {
        const data = await apiGet<{
          scheme: FullColorScheme;
          saved: boolean;
        }>("/api/retail/settings/color-scheme");
        const scheme = resolveColorSchemeDefaults(data.scheme);
        setSaved(scheme);
        setDraft(scheme);
        setSavedCustom(data.saved);
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "The color scheme could not be loaded.",
        );
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const activePreset = COLOR_SCHEME_PRESETS.find(
    (p) => JSON.stringify(p.scheme) === JSON.stringify(draft),
  );

  function setField(field: ColorSchemeField, value: string) {
    setDraft((prev) => ({
      ...prev,
      [mode]: { ...prev[mode], [field]: value },
    }));
    setNotice(null);
    setError(null);
  }

  function copyMode(from: ColorSchemeMode) {
    const to: ColorSchemeMode = from === "light" ? "dark" : "light";
    setDraft((prev) => ({ ...prev, [to]: { ...prev[from] } }));
    setNotice(
      `The ${from} mode colours were copied to ${to} mode. Press Save theme to keep them.`,
    );
    setError(null);
  }

  function applyScheme(next: FullColorScheme | null) {
    window.dispatchEvent(
      new CustomEvent(COLOR_SCHEME_CHANGED_EVENT, { detail: next }),
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiPatch<{
        scheme: FullColorScheme;
        saved: boolean;
      }>("/api/retail/settings/color-scheme", { colorScheme: draft });
      const scheme = resolveColorSchemeDefaults(data.scheme);
      setSaved(scheme);
      setDraft(scheme);
      setSavedCustom(data.saved);
      applyScheme(scheme);
      setNotice("Theme saved. It is now used on every screen.");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The color scheme could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiPatch<{
        scheme: FullColorScheme;
        saved: boolean;
      }>("/api/retail/settings/color-scheme", { colorScheme: null });
      const scheme = resolveColorSchemeDefaults(data.scheme);
      setSaved(scheme);
      setDraft(scheme);
      setSavedCustom(data.saved);
      applyScheme(null);
      setNotice(isDemoMode() ? "Theme reset to the default theme." : "Theme reset to the default Alkareem Soft theme.");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The color scheme could not be reset.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="color-scheme" title="Themes" summary="Choose a soft theme (owner only)">
      {!loaded ? (
        <p className="text-sm text-muted">Loading color scheme…</p>
      ) : (
        <div className="space-y-6">
          <p className="max-w-3xl text-sm leading-relaxed text-muted">
            Three easy steps: pick a ready theme or set your own
            colours below, check the live preview, then press{" "}
            <span className="font-semibold text-ink">Save theme</span>.
            Only the owner can change the theme. It applies to every
            screen — sidebar, till, dashboard, reports and login.
          </p>
          {error ? (
            <ErrorBox error={error} onDismiss={() => setError(null)} />
          ) : null}
          {notice ? (
            <p className="flex items-start justify-between gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-300">
              <span className="min-w-0 flex-1">{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
                title="Dismiss"
                className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100"
              >
                ×
              </button>
            </p>
          ) : null}

          <section>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-bold text-ink">
                1. Ready themes
              </h3>
              <span className="text-xs text-muted">
                {COLOR_SCHEME_PRESETS.length} themes — click one to try it
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 [&>*]:min-w-0">
              {COLOR_SCHEME_PRESETS.map((preset) => {
                const selected = activePreset?.id === preset.id;
                const light = preset.scheme.light;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setDraft(preset.scheme);
                      setNotice(null);
                      setError(null);
                    }}
                    className={`overflow-hidden rounded-xl border bg-panel text-left shadow-sm transition ${
                      selected
                        ? "border-transparent ring-2 ring-[var(--brand-solid)]"
                        : "border-line hover:border-line2 hover:shadow"
                    }`}
                  >
                    <span
                      className="block p-2"
                      style={{ backgroundColor: light.background }}
                    >
                      <span
                        className="block rounded-lg border px-2 py-1.5"
                        style={{
                          backgroundColor: light.surface,
                          borderColor: light.accent,
                        }}
                      >
                        <span
                          className="block truncate text-[11px] font-bold"
                          style={{ color: light.text }}
                        >
                          Sample bill
                        </span>
                        <span
                          className="block text-[10px] font-semibold"
                          style={{ color: light.success }}
                        >
                          Cash+ Rs 1,000
                        </span>
                        <span
                          className="mt-1.5 inline-block rounded-md px-2 py-0.5 text-[10px] font-bold"
                          style={{
                            backgroundColor: light.buttonBg,
                            color: light.buttonText,
                          }}
                        >
                          Button
                        </span>
                      </span>
                    </span>
                    <span className="flex items-center justify-between gap-1.5 border-t border-line px-2.5 py-2">
                      <span className="min-w-0 truncate text-xs font-semibold text-ink">
                        {preset.label}
                      </span>
                      {selected ? (
                        <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                          Selected
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className="flex shrink-0 items-center gap-1"
                        >
                          <span
                            className="h-3 w-3 rounded-full border border-line"
                            style={{ backgroundColor: light.primary }}
                          />
                          <span
                            className="h-3 w-3 rounded-full border border-line"
                            style={{ backgroundColor: light.accent }}
                          />
                          <span
                            className="h-3 w-3 rounded-full border border-line"
                            style={{ backgroundColor: light.success }}
                          />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-ink">
                2. Your own colours
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="flex rounded-lg border border-line bg-inset p-0.5"
                  role="tablist"
                  aria-label="Color mode"
                >
                  {(["light", "dark"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="tab"
                      aria-selected={mode === m}
                      onClick={() => setMode(m)}
                      className={`rounded-md px-3 py-1 text-sm font-medium capitalize ${
                        mode === m
                          ? "bg-grad-primary shadow-sm"
                          : "text-ink2 hover:text-ink"
                      }`}
                    >
                      {m} mode
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => copyMode(mode)}
                  className={btnGhostCls}
                >
                  Copy {mode} colours to {mode === "light" ? "dark" : "light"}
                </button>
              </div>
            </div>
            <p className="mb-3 text-xs text-muted">
              Editing the {mode} mode colours — the other mode stays
              as it is. Every colour can be picked from the colour box
              or typed as a hex value.
            </p>
            <div className="space-y-4">
              {FIELD_GROUPS.map((group) => (
                <div key={group.title}>
                  <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                    {group.title}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 [&>*]:min-w-0">
                    {group.fields.map(({ field, label, hint }) => (
                      <ColorField
                        key={`${mode}-${field}`}
                        label={label}
                        hint={hint}
                        value={draft[mode][field]}
                        onChange={(value) => setField(field, value)}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-bold text-ink">
              3. Live preview
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
              <ModePreview title="Light mode" mode="light" draft={draft} />
              <ModePreview title="Dark mode" mode="dark" draft={draft} />
            </div>
          </section>

          <div className="sticky bottom-2 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel px-3 py-2.5 shadow-lg">
            <span className="min-w-0 flex-1 text-xs text-muted">
              {dirty
                ? "You have unsaved changes — press Save theme to use them on every screen."
                : activePreset
                  ? `Current theme: ${activePreset.label}.`
                  : savedCustom
                    ? "Your own theme is saved."
                    : "Using the default Alkareem Soft theme."}
            </span>
            <button
              type="button"
              onClick={reset}
              disabled={busy || (!savedCustom && !dirty)}
              className={btnGhostCls}
            >
              Reset to default
            </button>
            <button
              type="button"
              onClick={save}
              disabled={busy || !dirty}
              className={btnCls}
            >
              {busy ? "Saving…" : "Save theme"}
            </button>
          </div>
        </div>
      )}
    </SettingsCard>
  );
}
