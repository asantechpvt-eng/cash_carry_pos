"use client";

// Color Scheme card — Settings -> System Configuration
// (/retail/settings). Owner order, 8 Dec 2026: the owner builds
// the light + dark colour scheme himself — presets, a colour picker
// + hex input per field, a live preview of both modes, Save and
// Reset to default. Colours only; no fonts, no layout.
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
  COLOR_SCHEME_FIELDS,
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
  inputCls,
} from "../../components/ui";
import { SettingsCard } from "./SettingsCard";

const FIELD_LABELS: Record<ColorSchemeField, { label: string; hint: string }> =
  {
    primary: { label: "Primary", hint: "Main brand color" },
    buttonBg: { label: "Button background", hint: "Primary buttons" },
    buttonText: { label: "Button text", hint: "Text on primary buttons" },
    accent: { label: "Accent", hint: "Highlights and links" },
    success: { label: "Success", hint: "Paid badges and success" },
    background: { label: "Background", hint: "Page background" },
    surface: { label: "Surface", hint: "Cards and panels" },
    text: { label: "Text", hint: "Main text" },
  };

function isHex(value: string): value is `#${string}` {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/** One colour row: a swatch picker + a hex text field. */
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
    <label className="flex items-center gap-2 rounded-lg border border-line bg-inset px-2 py-1.5">
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value.toLowerCase())}
        className="h-8 w-9 shrink-0 cursor-pointer rounded border border-line bg-panel p-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">
          {label}
        </span>
        <span className="block truncate text-xs text-muted">{hint}</span>
      </span>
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
        className={`${inputCls} w-20 shrink-0 px-2 py-1 font-mono text-sm uppercase`}
      />
    </label>
  );
}

/** Live preview of one mode, painted with the draft scheme. */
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
      <div className="space-y-2.5 p-3">
        <div
          className="rounded-lg border p-3"
          style={{
            backgroundColor: "var(--color-panel)",
            borderColor: "var(--color-line)",
          }}
        >
          <div className="text-sm font-semibold">Sample card</div>
          <div className="text-xs opacity-70">
            Card text follows the scheme.
          </div>
          <div className="mt-1 text-xs font-medium" style={{ color: "var(--color-accent)" }}>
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
      setNotice("Color scheme saved. It is now used on every screen.");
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
      setNotice("Color scheme reset to the default Alkareem look.");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "The color scheme could not be reset.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard id="color-scheme" title="Color Scheme — Light & Dark" summary="Light and dark colors">
      {!loaded ? (
        <p className="text-sm text-muted">Loading color scheme…</p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Build your own colors for light mode and dark mode. The
            default is the current Alkareem green look — change nothing
            and everything stays as it is. A saved scheme applies to
            every screen, in both modes.
          </p>
          {error ? (
            <ErrorBox error={error} onDismiss={() => setError(null)} />
          ) : null}
          {notice ? (
            <p className="mt-3 flex items-start justify-between gap-2 text-sm text-emerald-300">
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

          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              Presets
            </div>
            <div className="flex flex-wrap gap-2">
              {COLOR_SCHEME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setDraft(preset.scheme);
                    setNotice(null);
                    setError(null);
                  }}
                  className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-medium ${
                    activePreset?.id === preset.id
                      ? "border-transparent bg-grad-primary shadow-sm"
                      : "border-line bg-inset text-ink hover:border-line2"
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full ring-1 ring-inset ring-black/20"
                    style={{ backgroundColor: preset.scheme.light.primary }}
                  />
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center gap-2">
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
              <span className="text-xs text-muted">
                Editing {mode} mode — the other mode is untouched.
              </span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {COLOR_SCHEME_FIELDS.map((field) => (
                <ColorField
                  key={`${mode}-${field}`}
                  label={FIELD_LABELS[field].label}
                  hint={FIELD_LABELS[field].hint}
                  value={draft[mode][field]}
                  onChange={(value) => setField(field, value)}
                />
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              Live preview
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <ModePreview title="Light mode" mode="light" draft={draft} />
              <ModePreview title="Dark mode" mode="dark" draft={draft} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={busy || !dirty}
              className={btnCls}
            >
              {busy ? "Saving…" : "Save color scheme"}
            </button>
            <button
              type="button"
              onClick={reset}
              disabled={busy || (!savedCustom && !dirty)}
              className={btnGhostCls}
            >
              Reset to default
            </button>
            {savedCustom ? (
              <span className="text-xs text-muted">
                A custom scheme is saved.
              </span>
            ) : (
              <span className="text-xs text-muted">
                Using the default Alkareem look.
              </span>
            )}
          </div>
        </div>
      )}
    </SettingsCard>
  );
}
