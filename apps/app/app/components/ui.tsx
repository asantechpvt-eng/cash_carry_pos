"use client";

// Shared building blocks for the admin screens — premium dark design
// system (layered-elevation panels with a top sheen, emerald→teal
// gradient primary actions, readable contrast). Every screen that
// builds on these inherits the design-program upgrades centrally.
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { rememberBackReturn } from "@/lib/sidebar-scroll";
import { toggleRetailSidebar } from "@/lib/retail-shell-nav";
import {
  isPopupArrowKey,
  isPopupCloseButton,
  popupArrowStep,
} from "@/lib/popup-arrow-keys";
import { IconInbox } from "./icons";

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

/* Arrow keys control popup buttons, Enter selects (owner
   Dec 8, 2026 ~21:41, Holding popup View/Resume/Discard:
   "side arrow sy resume button pr ja k enter press kru to
   resume ho jay" + "isi trha baki popup mn b hona chahye").
   ONE global handler for every modal popup
   (role="dialog" + aria-modal="true"), mounted once in the
   root layout:
   - Left/Right/Up/Down move focus between the topmost
     popup's buttons (wrapping, × included), Enter/Space
     activate the focused button (native button behaviour —
     the handler only keeps the screen behind from also
     seeing the key).
   - A button-only popup (Holding, confirms, delete) opens
     with its first real action focused, so arrows work at
     once with no mouse. A popup with editable fields keeps
     its own autofocus — arrows inside an input/select stay
     cursor/select movement, never button jumps, and the
     cashier is never trapped (Tab/Esc untouched).
   - No popup open: the handler does nothing, so counter
     grid Up/Down line movement, search-dropdown arrows and
     native <select> arrows are exactly as before. */
function popupButtons(dialog: Element): HTMLElement[] {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href]',
    ),
  ).filter(
    (el) =>
      el.tabIndex >= 0 &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== "hidden",
  );
}

function topmostPopup(): Element | null {
  const dialogs = document.querySelectorAll(
    '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
  );
  for (let i = dialogs.length - 1; i >= 0; i--) {
    if (dialogs[i].getClientRects().length > 0) return dialogs[i];
  }
  return null;
}

function focusPopupButton(el: HTMLElement) {
  // focusVisible so the ring shows for keyboard navigation
  // even though focus moved from script (Chrome option; the
  // cast keeps older TS DOM libs happy, unknown options are
  // ignored by browsers that do not support it).
  el.focus({ focusVisible: true } as FocusOptions);
}

function defaultPopupButton(dialog: Element): HTMLElement | null {
  const buttons = popupButtons(dialog);
  return (
    buttons.find(
      (b) =>
        !isPopupCloseButton(b.getAttribute("aria-label"), b.textContent ?? ""),
    ) ??
    buttons[0] ??
    null
  );
}

function isEditableField(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["button", "submit", "reset", "checkbox", "radio"].includes(type);
  }
  return (el as HTMLElement).isContentEditable === true;
}

export function PopupArrowKeys() {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const dialog = topmostPopup();
      if (!dialog) return;
      const active = document.activeElement;
      const activeInDialog = !!active && dialog.contains(active);
      // Typing fields keep their arrows/Enter exactly as-is.
      if (activeInDialog && isEditableField(active)) return;

      if (isPopupArrowKey(e.key)) {
        const buttons = popupButtons(dialog);
        if (buttons.length === 0) return;
        const current = activeInDialog
          ? buttons.indexOf(active as HTMLElement)
          : -1;
        // Focus is on something else inside the popup (a row,
        // a link list): leave its own arrow handling alone.
        if (activeInDialog && current < 0 && active !== dialog) return;
        const next = popupArrowStep(current, buttons.length, e.key);
        if (next < 0) return;
        e.preventDefault();
        e.stopPropagation();
        focusPopupButton(buttons[next]);
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        if (activeInDialog && active?.tagName === "BUTTON") {
          // Native Enter/Space clicks the focused button; just
          // keep the counter behind the popup from also acting
          // on the key (Enter-to-add, Space shortcuts).
          e.stopPropagation();
          return;
        }
        if (!activeInDialog && e.key === "Enter") {
          // Focus never entered the popup: Enter focuses the
          // first action instead of punching through to the
          // screen behind — never a blind activation.
          const target = defaultPopupButton(dialog);
          if (!target) return;
          e.preventDefault();
          e.stopPropagation();
          focusPopupButton(target);
        }
      }
    }
    window.addEventListener("keydown", onKey, true);

    // Button-only popups open with the first real action
    // focused. Popups with editable fields keep their own
    // autofocus; if focus is already inside, never steal it.
    const seen = new WeakSet<Element>();
    function maybeFocus(dialog: Element) {
      if (seen.has(dialog)) return;
      seen.add(dialog);
      requestAnimationFrame(() => {
        if (!dialog.isConnected) return;
        const active = document.activeElement;
        if (active && dialog.contains(active)) return;
        const hasEditable = Array.from(
          dialog.querySelectorAll("input, textarea, select"),
        ).some(
          (el) => el.getClientRects().length > 0 && isEditableField(el),
        );
        if (hasEditable) return;
        const target = defaultPopupButton(dialog);
        if (target) focusPopupButton(target);
      });
    }
    document
      .querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')
      .forEach(maybeFocus);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          if (node.matches('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')) {
            maybeFocus(node);
          }
          node
            .querySelectorAll?.('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')
            .forEach(maybeFocus);
        });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      observer.disconnect();
    };
  }, []);
  return null;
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

/* Report table tokens (Dec 12, 2026 — owner: reports premium,
 *  Nimbus-style). The plain tokens above stay for every other
 *  screen; report tables use these: a dark green header band with
 *  white short column names (like the Nimbus invoice header), and
 *  a shaded totals row. White-on-emerald-800 reads in both themes. */
export const reportTheadCls = "bg-emerald-800";
export const reportThCls =
  "px-3.5 py-2.5 text-left text-[11px] font-bold uppercase tracking-[0.08em] text-white";
export const reportThNumCls =
  "px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-[0.08em] text-white";
export const reportTotalsRowCls =
  "border-t-2 border-emerald-700/40 bg-emerald-600/[0.08] font-bold text-ink";

export function Card({
  title,
  children,
  action,
  collapsible = false,
  defaultOpen = false,
  summary,
  open: controlledOpen,
  onOpenChange,
}: {
  /** Plain text on most screens; a node where a heading carries a
   *  mark of its own (e.g. a section's colour dot — SectionName). */
  title: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  /** Owner Dec 13, 2026: "or collapse b lgy hony chahye"; Dec 14:
   *  "bydeafualt collapse asy bnd ho sari reports m" — collapsible
   *  sections start CLOSED everywhere, summary/total stays on the
   *  header, click expands. Body stays mounted (hidden) so print
   *  still carries the full report. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  summary?: ReactNode;
  /** Controlled open state (owner Dec 14, 2026: Product
   *  Definition Add product starts collapsed, but Edit/Add
   *  must open it from code and scroll to it). When set, the
   *  parent owns the state; the header click reports through
   *  onOpenChange instead of toggling internal state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean | ((o: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    if (controlledOpen === undefined) setInternalOpen(value);
    onOpenChange?.(value);
  };
  const heading = (
    <>
      <span className="card-heading-mark h-4 w-1 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
      {title}
      {collapsible && (
        <span aria-hidden className="card-collapse-arrow text-sm text-muted">{open ? "▾" : "▸"}</span>
      )}
      {summary ? <span className="card-summary text-sm font-semibold text-muted">{summary}</span> : null}
    </>
  );
  return (
    <section className="panel-sheen rounded-2xl border border-line bg-panel p-6 shadow-lg transition-colors duration-200 hover:border-line2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {collapsible ? (
          <button
            type="button"
            className="report-card-toggle flex items-center gap-2.5 text-left text-base font-extrabold tracking-tight text-ink"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {heading}
          </button>
        ) : (
          <h2 className="flex items-center gap-2.5 text-base font-extrabold tracking-tight text-ink">
            {heading}
          </h2>
        )}
        {action}
      </div>
      <div className={`card-body mt-4 ${collapsible && !open ? "hidden print:block" : ""}`}>{children}</div>
    </section>
  );
}

function backArrowPalette(tone?: "dark" | "light"): string {
  return tone === "dark"
    ? "border-white/35 bg-white/10 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_8px_20px_rgba(0,0,0,0.18)] hover:border-white/55 hover:bg-white/20 focus-visible:ring-white/70"
    : "border-line bg-gradient-to-b from-raised to-panel text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_20px_rgba(0,0,0,0.10)] hover:border-emerald-500/55 hover:text-emerald-300 focus-visible:ring-emerald-500/60";
}

/* Owner order, 9 Dec 2026 ~15:25: "abe b bht confusion h back
 * krny ki ... sidebar kasy open krni yaha sy or previous page pr
 * kasy jna kuch smj ni lg rahi". One arrow doing two jobs (sidebar
 * on top-level pages, parent on inner pages) was the confusion.
 * Now TWO separate, labelled buttons on every page header:
 *   [☰ Menu]  — ALWAYS opens/closes the sidebar, never navigates.
 *   [← Back]  — ALWAYS goes to the previous/parent page, never
 *               opens the sidebar.
 * No button ever does two jobs again. */
const navBtnCls =
  "group inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full border px-4 text-sm font-bold transition duration-200 focus-visible:outline-none focus-visible:ring-2 active:scale-95";

function MenuIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="h-5 w-5">
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h16" />
    </svg>
  );
}

function BackArrowIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5 transition-transform duration-200 group-hover:-translate-x-px">
      <path d="M19 12H5" />
      <path d="m11 18-6-6 6-6" />
    </svg>
  );
}

/** Menu button — hamburger + "Menu". Always toggles the sidebar
 *  in place through AppShell; never changes the page. */
export function MenuButton({ tone, className = "" }: { tone?: "dark" | "light"; className?: string }) {
  return (
    <button type="button" onClick={toggleRetailSidebar} aria-label="Menu" title="Menu" data-menu-button="true" className={`${navBtnCls} ${backArrowPalette(tone)} ${className}`}>
      <MenuIcon />
      <span>Menu</span>
    </button>
  );
}

const LAST_PATH_KEY = "asan:nav:last-path";
const PREV_PATH_KEY = "asan:nav:prev-path";

/** Back button — arrow + "Back". Always returns to the previous
 *  page (inner pages: their parent href; top-level: browser back
 *  with scroll restore, dashboard fallback on a direct load).
 *  Never opens the sidebar. */
export function BackButton({
  href,
  label,
  onClick,
  tone,
  className = "",
}: {
  href?: string;
  label?: string;
  onClick?: () => void;
  tone?: "dark" | "light";
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  // Track SPA navigation so Back knows a real previous page exists
  // (a direct load / fresh login has none -> dashboard fallback,
  // never back to the login screen).
  useEffect(() => {
    try {
      const last = window.sessionStorage.getItem(LAST_PATH_KEY);
      if (last && last !== pathname) {
        window.sessionStorage.setItem(PREV_PATH_KEY, last);
      }
      window.sessionStorage.setItem(LAST_PATH_KEY, pathname);
    } catch {
      /* storage unavailable — fallback still works */
    }
  }, [pathname]);
  const cls = `${navBtnCls} ${backArrowPalette(tone)} hover:-translate-x-0.5 ${className}`;
  const title = label ? `Back to ${label}` : "Back";
  if (href) {
    return (
      <Link href={href} onClick={onClick} aria-label={title} title={title} data-back-button="true" className={cls}>
        <BackArrowIcon />
        <span>Back</span>
      </Link>
    );
  }
  const goBack = () => {
    if (onClick) {
      onClick();
      return;
    }
    let prev: string | null = null;
    try {
      prev = window.sessionStorage.getItem(PREV_PATH_KEY);
    } catch {
      prev = null;
    }
    if (prev && prev !== pathname) {
      router.back();
    } else if (pathname.startsWith("/retail") || pathname.startsWith("/bakery")) {
      router.push("/retail/dashboard");
    } else {
      router.push("/");
    }
  };
  return (
    <button type="button" onClick={goBack} aria-label={title} title={title} data-back-button="true" className={cls}>
      <BackArrowIcon />
      <span>Back</span>
    </button>
  );
}

/** The pair, side by side: [☰ Menu] [← Back]. Used by PageHeader
 *  and the shared surfaces (Payroll, Account, Settings, report
 *  detail) so every page reads the same. */
export function MenuBackButtons({
  backHref,
  backLabel,
  backOnClick,
  tone,
  className = "",
}: {
  backHref?: string;
  backLabel?: string;
  backOnClick?: () => void;
  tone?: "dark" | "light";
  className?: string;
}) {
  return (
    <div className={`flex shrink-0 flex-wrap items-center gap-2 ${className}`}>
      <MenuButton tone={tone} />
      <BackButton href={backHref} label={backLabel} onClick={backOnClick} tone={tone} />
    </div>
  );
}

/** Legacy name kept for existing imports — now renders the clear
 *  Menu + Back pair, never the confusing single arrow. */
export function SidebarBackButton({ tone, className = "" }: { tone?: "dark" | "light"; className?: string }) {
  return <MenuBackButtons tone={tone} className={className} />;
}

/** Legacy inner-page link — now the labelled Back button. */
export function InnerBackLink({ href, label, onClick, tone, className = "" }: { href: string; label: string; onClick?: () => void; tone?: "dark" | "light"; className?: string }) {
  return <BackButton href={href} label={label} onClick={onClick} tone={tone} className={className} />;
}

/** Page header — [☰ Menu] [← Back] + title on every retail-family
 *  screen. `back="sidebar"` (top-level) = Back returns to the
 *  previous page; `back={{href,label}}` (inner) = Back returns to
 *  the parent screen. Menu always toggles the sidebar. */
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
  back?: "sidebar" | { href: string; label: string; iconOnly?: boolean };
  tone?: "dark" | "light";
}) {
  const pathname = usePathname() ?? "/";
  const linkedBack = back && back !== "sidebar" ? back : null;
  const retailFamily =
    pathname.startsWith("/retail") ||
    pathname.startsWith("/bakery") ||
    pathname.startsWith("/payroll") ||
    pathname.startsWith("/staff") ||
    pathname.startsWith("/settings") ||
    pathname.startsWith("/account");
  const showPair = Boolean(back) || retailFamily;
  const onBackClick = () => {
    if (linkedBack) rememberBackReturn(pathname, linkedBack.href);
  };
  const dark = tone === "dark";
  // (Dec 10, owner design) Title and actions share ONE row (actions
  // right, never floating under the subtitle); the subtitle sits
  // tidy under the title. Before, a long subtitle pushed the action
  // buttons below it on the left at laptop widths.
  const titleBlock = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className={`text-[24px] font-bold leading-tight tracking-tight sm:text-[26px] ${dark ? "text-white" : "text-ink"}`}>{title}</h1>
        {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      {subtitle && (
        <p className={`mt-1 max-w-3xl text-sm leading-relaxed ${dark ? "text-white/70" : "text-muted"}`}>{subtitle}</p>
      )}
    </div>
  );
  if (tone) {
    return (
      <div className={`page-header page-header-banner mb-6 flex min-h-[70px] flex-wrap items-center gap-3 rounded-2xl border px-5 py-4 ${dark ? "border-white/10 bg-[#1b2f4a]" : "border-line bg-raised/70"}`}>
        {showPair && (
          <MenuBackButtons backHref={linkedBack?.href} backLabel={linkedBack?.label} backOnClick={linkedBack ? onBackClick : undefined} tone={tone} />
        )}
        {titleBlock}
      </div>
    );
  }
  return (
    <div className="page-header mb-6 flex flex-wrap items-start gap-3">
      {showPair ? (
        <MenuBackButtons backHref={linkedBack?.href} backLabel={linkedBack?.label} backOnClick={linkedBack ? onBackClick : undefined} className="mt-0.5" />
      ) : linkedBack ? (
        <Link href={linkedBack.href} onClick={onBackClick} aria-label={`Back to ${linkedBack.label}`} title={`Back to ${linkedBack.label}`} className="inline-flex min-h-11 items-center text-sm text-muted transition hover:text-ink">
          ← {linkedBack.label}
        </Link>
      ) : null}
      {titleBlock}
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
      <p className={`stat-value font-display tnum mt-3 font-bold leading-none tracking-tight ${value.trim().startsWith("-") ? "text-red-500" : "text-ink"} ${longFigure ? "text-[20px] sm:text-[27px]" : "text-[24px] sm:text-[27px]"}`}>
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
