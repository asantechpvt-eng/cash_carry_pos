"use client";

// Shared building blocks for the admin screens — premium dark design
// system (layered-elevation panels with a top sheen, emerald→teal
// gradient primary actions, readable contrast). Every screen that
// builds on these inherits the design-program upgrades centrally.
import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { IconInbox } from "./icons";
import {
  backOpensSidebar,
  toggleRetailSidebar,
} from "@/lib/retail-shell-nav";

export const inputCls =
  "mt-1 w-full rounded-xl border border-line bg-inset px-3 py-2.5 text-base text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";
export const selectCls =
  "mt-1 w-full rounded-xl border border-line bg-inset px-3 py-2.5 text-base text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";
export const btnCls =
  "btn-primary rounded-xl bg-grad-primary px-4 py-2.5 font-medium text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.98] disabled:opacity-50 disabled:active:scale-100";
export const btnGhostCls =
  "rounded-xl border border-line bg-panel px-3 py-2 text-sm font-medium text-ink2 shadow-sm transition duration-200 brand-ghost-hover hover:bg-raised hover:text-ink active:scale-[0.98] min-h-10";
export const btnDangerCls =
  "rounded-xl border border-red-500/30 bg-red-500/[0.04] px-3 py-2 text-sm font-medium text-red-300 transition duration-200 hover:bg-red-500/10 active:scale-[0.98] min-h-10";

/* Dialog close (✕) — ONE prominent button for every modal header
   (owner order, Oct 19, 2026: "is card ka cross ka design b
   prominent kro"). The language is the chip the owner approved on
   the item dialog: a filled, bordered circle with real contrast in
   BOTH themes, a 40px tap target, and clear hover/focus/active
   states — never a bare faint glyph. Dialogs that render in a
   screen's own palette (e.g. the Desi till's light slate popovers)
   mirror these exact metrics in their local colours. */
export function DialogCloseButton({
  onClose,
  label = "Close",
}: {
  onClose: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label={label}
      title={label}
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line2 bg-raised text-base leading-none text-ink shadow-sm transition hover:bg-line2/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 active:scale-95 max-[1100px]:h-11 max-[1100px]:w-11"
    >
      ✕
    </button>
  );
}

/* Escape closes the topmost popup (owner Dec 6, 2026: "Esc sy
   bnd ni ho raha popup ye" — the Return popup ignored Esc).
   ONE shared stack: every open popup registers its close here,
   and a single Esc press closes exactly ONE layer — the last
   popup opened — never every stacked popup at once. Capture
   phase + stopPropagation: while a popup is open, Esc belongs
   to the popup, so the screen behind (e.g. the counter's
   clear-entry Esc in the search/QTY/price fields) never sees
   it. When no popup is open nothing is registered and Esc
   keeps its existing meaning everywhere. */
const escapeCloseStack: Array<() => void> = [];
let escapeCloseListening = false;
function onEscapeCloseKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  const top = escapeCloseStack[escapeCloseStack.length - 1];
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  top();
}
export function useEscapeClose(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const entry = () => closeRef.current();
    escapeCloseStack.push(entry);
    if (!escapeCloseListening) {
      escapeCloseListening = true;
      window.addEventListener("keydown", onEscapeCloseKey, true);
    }
    return () => {
      const i = escapeCloseStack.indexOf(entry);
      if (i >= 0) escapeCloseStack.splice(i, 1);
    };
  }, [open]);
}

/* Table tokens — premium data tables: micro-caps header labels on an
   inset band, roomier cells, gentle row hover. Screens adopt these
   (or mirror them in their local consts) so every table reads alike. */
export const tableWrapCls =
  "overflow-x-auto rounded-xl border border-line shadow-sm";
export const theadCls = "bg-inset/60";
export const thCls =
  "px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint";
export const thNumCls =
  "px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint";
export const tdCls = "px-3.5 py-3 text-ink2";
export const tdNumCls = "px-3.5 py-3 text-right text-ink2 tnum";
export const trCls = "transition-colors duration-150 hover:bg-raised/45";

export function Card({
  title,
  children,
  action,
}: {
  /** Plain text on most screens; a node where a heading carries a
   *  mark of its own (e.g. a section's colour dot — SectionName). */
  title: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="panel-sheen rounded-2xl border border-line bg-panel p-6 shadow-lg transition-colors duration-200 hover:border-line2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-ink">
          <span className="h-4 w-1 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
          {title}
        </h2>
        {action}
      </div>
      <div className="card-body mt-4">{children}</div>
    </section>
  );
}

/** Page header pattern — one header for every screen: bold title,
    muted subtitle, actions right. `back` renders the "← Home" link
    some screens carry above the title. */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  tone,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
  /**
   * Retail banner treatment (Xona full-parity, Nov 2026) — only
   * retail pages pass this; the default (no tone) renders exactly
   * as before, so restaurant/Desi headers are untouched.
   * "dark": counter-like pages — dark navy ~70px banner, white
   * circular back arrow (Xona /counter + /sales). "light": list /
   * report pages — elevated-panel ~98px banner, light-grey
   * rounded-square back arrow (Xona /stockManagement + /expenses).
   * The light banner is an elevated panel, not white, so the
   * AsanTech dark/green theme stays intact.
   */
  tone?: "dark" | "light";
}) {
  if (tone) {
    const dark = tone === "dark";
    return (
      <div
        className={`page-header page-header-banner mb-6 flex min-h-[70px] items-center rounded-2xl border px-5 py-4 ${
          dark ? "border-white/10 bg-[#1b2f4a]" : "border-line bg-raised/70"
        }`}
      >
        {back ? (
          backOpensSidebar(back.href) ? (
            // Retail back arrow (owner rule, 9 Nov 2026; toggle Nov 22):
            // toggles the sidebar IN PLACE — same page, no navigation.
            // Label is "Open sidebar", never a Dashboard link.
            // Owner order 8 Dec 2026: the control must be LABELED and
            // visible — icon-only was missed ("back jny ka option e
            // ni h"). Visible text names the parent ("← Stock");
            // aria-label keeps the function ("Open sidebar").
            <button
              type="button"
              onClick={toggleRetailSidebar}
              aria-label="Open sidebar"
              title="Open sidebar"
              className={`mr-4 inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition ${
                dark
                  ? "border-white/35 bg-white/10 text-white hover:bg-white/20"
                  : "border-line bg-inset text-muted hover:text-ink"
              }`}
            >
              <span aria-hidden="true">←</span>
              <span>{back.label}</span>
            </button>
          ) : (
            <Link
              href={back.href}
              aria-label={`Back to ${back.label}`}
              title={`Back to ${back.label}`}
              className={`mr-4 inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition ${
                dark
                  ? "border-white/35 bg-white/10 text-white hover:bg-white/20"
                  : "border-line bg-inset text-muted hover:text-ink"
              }`}
            >
              <span aria-hidden="true">←</span>
              <span>{back.label}</span>
            </Link>
          )
        ) : null}
        <div className="flex min-w-0 flex-1 flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1
              className={`text-[24px] font-bold leading-tight tracking-tight sm:text-[26px] ${
                dark ? "text-white" : "text-ink"
              }`}
            >
              {title}
            </h1>
            {subtitle && (
              <p
                className={`mt-1 max-w-2xl text-sm leading-relaxed ${
                  dark ? "text-white/70" : "text-muted"
                }`}
              >
                {subtitle}
              </p>
            )}
          </div>
          {actions && (
            <div className="flex flex-wrap items-center gap-2">{actions}</div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="page-header mb-6">
      {back ? (
        backOpensSidebar(back.href) ? (
          // Retail back arrow (owner rule, 9 Nov 2026; toggle Nov 22):
          // toggles the sidebar IN PLACE — same page, no navigation.
          // Owner order 8 Dec 2026: visible text names the parent
          // ("← Stock") like the banner headers; aria-label keeps
          // the function ("Open sidebar").
          <button
            type="button"
            onClick={toggleRetailSidebar}
            aria-label="Open sidebar"
            title="Open sidebar"
            className="mb-1.5 inline-flex min-h-11 items-center text-sm text-muted transition hover:text-ink"
          >
            ← {back.label}
          </button>
        ) : (
          <Link
            href={back.href}
            className="mb-1.5 inline-flex min-h-11 items-center text-sm text-muted transition hover:text-ink"
          >
            ← {back.label}
          </Link>
        )
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-ink">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted">
              {subtitle}
            </p>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>
    </div>
  );
}

/** Stat card pattern — icon chip, micro label, big tabular value,
    sub/delta line. Used on Home and module dashboards. */
export function StatCard({
  label,
  value,
  sub,
  icon,
  tone = "text-accent bg-accent/12",
  alert = false,
}: {
  label: string;
  value: string;
  sub: string;
  icon: ReactNode;
  tone?: string;
  alert?: boolean;
}) {
  // Wide-figure rule (re-audit v2 Pass 1 residual): at phone widths
  // the card's value box is ~131px, so an 8-digit total
  // ("Rs 7,627,019.40", 15 chars) overflows the 24px figure by ~18px.
  // Figures of 13 chars or fewer ("Rs 171,486.10") fit at 24px and
  // keep that size; only longer values step down to 20px below sm
  // (27px at sm+ is unchanged — the card is far wider there).
  const longFigure = value.length > 13;
  return (
    <div
      className={`stat-card am-card-in rounded-2xl border p-5 shadow-lg transition duration-200 hover:-translate-y-0.5 ${
        alert
          ? "border-amber-500/30 bg-gradient-to-b from-amber-500/[0.09] to-amber-500/[0.03]"
          : "border-line bg-panel"
      }`}
    >
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wider text-faint">
          {label}
        </p>
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-xl shadow-inner ring-1 ring-inset ring-white/10 ${tone}`}
        >
          {icon}
        </span>
      </div>
      <p className={`stat-value font-display tnum mt-3 font-bold leading-none tracking-tight text-ink ${longFigure ? "text-[20px] sm:text-[27px]" : "text-[24px] sm:text-[27px]"}`}>
        {value}
      </p>
      <p className="mt-1.5 text-[13px] text-muted">{sub}</p>
    </div>
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="ui-field block text-sm font-medium text-ink2">
      {label}
      {children}
      {hint && <span className="mt-1 block text-xs font-normal text-faint">{hint}</span>}
    </label>
  );
}

export function ErrorBox({
  error,
  onDismiss,
}: {
  error: string | null;
  /** (Dec 3, owner: every bar carries a cross) When given, a ×
   *  at the bar's right end dismisses this error instance. */
  onDismiss?: () => void;
}) {
  if (!error) return null;
  return (
    <p className="flex items-start justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300 shadow-sm">
      <span className="min-w-0 flex-1">{error}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          title="Dismiss"
          className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100"
        >
          ×
        </button>
      )}
    </p>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-dashed border-line2 bg-inset/30 px-4 py-9 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-panel shadow-inner ring-1 ring-inset ring-line">
        <IconInbox className="h-6 w-6 text-faint" />
      </span>
      <p className="text-sm text-muted">{children}</p>
    </div>
  );
}

/** Small status pill — one treatment for statuses everywhere. */
export function Pill({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "green" | "amber" | "red" | "blue" | "violet";
  children: ReactNode;
}) {
  const tones: Record<string, string> = {
    neutral: "bg-inset text-ink2 ring-line",
    // Green (schema 200, Color Scheme builder): the success colours
    // read --color-success / --color-success-text, whose defaults
    // are EXACTLY the emerald literals below, so with no scheme
    // saved every green pill renders pixel-identically to before;
    // a saved scheme restates them per mode from AppShell.
    green:
      "bg-[color-mix(in_oklab,var(--color-success)_12%,transparent)] text-[var(--color-success-text)] ring-[color-mix(in_oklab,var(--color-success)_20%,transparent)]",
    amber: "bg-amber-500/12 text-amber-300 ring-amber-400/20",
    red: "bg-red-500/12 text-red-300 ring-red-400/20",
    blue: "bg-sky-500/12 text-sky-300 ring-sky-400/20",
    violet: "bg-violet-500/12 text-violet-300 ring-violet-400/20",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${tones[tone]}`}
    >
      {children}
    </span>
  );
}
