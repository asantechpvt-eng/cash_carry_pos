// ============================================================================
// Bakery popup shell + shortcuts — departments-as-sections (169, Nov 2026)
// ============================================================================
// Spec §8: EVERYTHING in the sections build is editable from the page
// itself through a popup, and every popup works the same way — one
// shared shell, one shortcut map, no page inventing its own dialog:
//
//   Alt+N  new (demand / recipe / section, by page)   Alt+D  demand
//   Alt+I  issue stock                                Alt+A  adjust
//   Alt+R  recipe                                     Alt+E  edit
//   /      focus the list search                      Ctrl+Enter  save
//   Esc    close
//
// The shell follows the CheckoutModal pattern (fixed overlay, z-50,
// role=dialog, Esc closes). Ctrl+Enter submits the form inside the
// popup; Alt+ shortcuts are bound by the page through
// useBakeryListShortcuts and never fire while the user is typing in
// an input or textarea (except / when nothing is focused).
// ============================================================================

"use client";

import { useEffect, useRef, type ReactNode } from "react";

export interface BakeryPopupProps {
  title: string;
  subtitle?: string;
  /** Width: "md" is the default (620px); "lg" is 950px for wide forms. */
  size?: "md" | "lg";
  onClose: () => void;
  /** Submit handler for Ctrl+Enter. When given, the popup renders a
   *  Save button; when omitted, the popup is read-only and has no
   *  Save button. */
  onSubmit?: () => void;
  submitLabel?: string;
  submitDisabled?: boolean;
  busy?: boolean;
  error?: string | null;
  children: ReactNode;
}

export function BakeryPopup(props: BakeryPopupProps) {
  const submitRef = useRef(props.onSubmit);
  submitRef.current = props.onSubmit;
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  // Esc closes, Ctrl+Enter saves — while the popup is open. The
  // submit ref is kept current so the handler never goes stale.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submitRef.current?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const width =
    props.size === "lg" ? "w-[min(950px,94vw)]" : "w-[min(620px,94vw)]";
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={props.title}
    >
      <div className={`my-6 rounded-2xl border border-line bg-panel p-6 shadow-2xl ${width}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-ink">{props.title}</h2>
            {props.subtitle && (
              <p className="mt-0.5 text-sm text-muted">{props.subtitle}</p>
            )}
          </div>
          <button
            type="button"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-xl leading-none text-muted transition hover:bg-raised hover:text-ink"
            onClick={props.onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {props.error && (
          <p className="mt-4 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200">
            {props.error}
          </p>
        )}

        <div className="mt-4">{props.children}</div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <ShortcutHint submit={Boolean(props.onSubmit)} />
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-xl border border-line bg-panel px-4 py-2 text-sm font-semibold text-ink hover:bg-raised"
              onClick={props.onClose}
            >
              Cancel
            </button>
            {props.onSubmit && (
              <button
                type="button"
                className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                onClick={props.onSubmit}
                disabled={props.submitDisabled || props.busy}
              >
                {props.busy ? "Saving…" : (props.submitLabel ?? "Save")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The hint line under every popup: the same shortcuts, everywhere. */
export function ShortcutHint(props: { submit: boolean }) {
  return (
    <p className="text-xs text-muted">
      {props.submit ? "Ctrl+Enter Save · " : ""}Esc Close
    </p>
  );
}

/** The hint line above a list page: which Alt+ shortcuts this page
 * offers, plus / for search. Pages pass only the shortcuts they have. */
export function ListShortcutHint(props: {
  items: Array<{ key: string; label: string }>;
}) {
  if (props.items.length === 0) return null;
  return (
    <p className="text-xs text-muted">
      {props.items.map((item) => `${item.key} ${item.label}`).join(" · ")}
      {" · "}/ Search
    </p>
  );
}

export interface BakeryListShortcutHandlers {
  onNew?: () => void;
  onDemand?: () => void;
  onIssue?: () => void;
  onAdjust?: () => void;
  onRecipe?: () => void;
  onEdit?: () => void;
  /** The list search input: / focuses it. */
  searchRef?: React.RefObject<HTMLInputElement | null>;
}

/**
 * Bind the page-level Alt+ shortcuts + / search. Never fires while
 * the user is typing in an input, textarea or select (a popup's own
 * Esc / Ctrl+Enter still work — the shell owns those). Alt+ keys
 * never type into a field, so they are safe even from the search box.
 */
export function useBakeryListShortcuts(handlers: BakeryListShortcutHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const key = e.key.toLowerCase();
        const h = handlersRef.current;
        if (key === "n" && h.onNew) {
          e.preventDefault();
          h.onNew();
        } else if (key === "d" && h.onDemand) {
          e.preventDefault();
          h.onDemand();
        } else if (key === "i" && h.onIssue) {
          e.preventDefault();
          h.onIssue();
        } else if (key === "a" && h.onAdjust) {
          e.preventDefault();
          h.onAdjust();
        } else if (key === "r" && h.onRecipe) {
          e.preventDefault();
          h.onRecipe();
        } else if (key === "e" && h.onEdit) {
          e.preventDefault();
          h.onEdit();
        }
        return;
      }
      if (e.key === "/" && !typing) {
        e.preventDefault();
        handlersRef.current.searchRef?.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
