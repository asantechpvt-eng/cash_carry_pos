"use client";

// Section boxes + section identity marks (owner orders, Oct 21,
// 2026): every section-grouped surface — the Ingredients boxes
// (Train 34), the Stock tab's boxes, the saved-recipes groups —
// renders through this ONE box so they can never drift apart:
// a tint band header (the section's colour from
// lib/section-colors.ts, a colour dot, the name, the counts/value
// meta) that is ALSO the accordion control ("section open close
// ka feature jasy accordion hota"): click the header and the body
// folds away, the header — name, count, value — staying readable.
//
// Collapse behaviour:
//   * Each box toggles INDEPENDENTLY (multi-open; an inventory
//     page is scanned, not read linearly).
//   * Default is ALL OPEN — exactly how the boxes rendered before
//     the accordion existed.
//   * A device remembers its owner's choices: the closed set is
//     persisted per tenant + view + section in localStorage, so
//     his collapsed sections stay collapsed on his machine and no
//     other device is affected.
//   * Collapsing hides the box BODY (rows unmount). Anything the
//     user opened inside — an edit, a half-typed rate — is inside
//     a separate panel on these screens, never inside a box body;
//     if he folds a box mid-task anyway, that is his explicit act.

import { useEffect, useState, type ReactNode } from "react";
import { deviceStorage, loadBootIdentity } from "@/lib/boot-identity";
import { sectionColorFor, type SectionColorRef } from "@/lib/section-colors";

const STORAGE_PREFIX = "asantech.sectionboxes.v1";

/** The persistence scope's tenant half: the boot identity's slug
 *  (saved on this device at every confirmed sign-in). Falls back
 *  to a shared bucket before any sign-in has been cached. */
function tenantScope(): string {
  try {
    const id = loadBootIdentity(deviceStorage);
    return id?.tenant?.slug ?? id?.tenant?.id ?? "tenant";
  } catch {
    return "tenant";
  }
}

export interface CollapseSet {
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
  /** Open (true) or close (false) a whole set of box keys at once —
   *  the Collapse all / Expand all controls, and forms that must
   *  open when an edit starts. */
  setAll: (keys: readonly string[], open: boolean) => void;
}

/** The closed-box set for one view ("ingredients" | "stock" |
 *  "recipes" | "ingredient-form" | "usage" | "stock-in-out"),
 *  persisted per tenant + view. */
export function useCollapseSet(scope: string): CollapseSet {
  const storageKey = `${STORAGE_PREFIX}:${tenantScope()}:${scope}`;
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const keys = JSON.parse(raw) as unknown;
        if (Array.isArray(keys)) {
          setClosed(new Set(keys.filter((k): k is string => typeof k === "string")));
        }
      }
    } catch {
      /* private mode / corrupt value — default all-open stands */
    }
    setHydrated(true);
  }, [storageKey]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...closed]));
    } catch {
      /* quota/private mode — collapsing still works this session */
    }
  }, [closed, hydrated, storageKey]);

  return {
    isOpen: (key) => !closed.has(key),
    toggle: (key) =>
      setClosed((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    setAll: (keys, open) =>
      setClosed((prev) => {
        const next = new Set(prev);
        for (const k of keys) {
          if (open) next.delete(k);
          else next.add(k);
        }
        return next;
      }),
  };
}

/** "Collapse all / Expand all" — the small text controls above a
 *  stack of section boxes. */
export function CollapseAllRow({
  onCollapseAll,
  onExpandAll,
}: {
  onCollapseAll: () => void;
  onExpandAll: () => void;
}) {
  return (
    <div className="flex items-center justify-end gap-4 text-xs">
      <button
        type="button"
        onClick={onCollapseAll}
        className="inline-flex min-h-10 items-center px-2 font-medium text-ink2 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink"
      >
        Collapse all
      </button>
      <button
        type="button"
        onClick={onExpandAll}
        className="inline-flex min-h-10 items-center px-2 font-medium text-ink2 underline decoration-dotted underline-offset-2 transition-colors hover:text-ink"
      >
        Expand all
      </button>
    </div>
  );
}

/** The section's identifying dot — the same colour everywhere a
 *  section name is rendered as a heading or label. */
export function SectionDot({
  section,
  className = "h-2.5 w-2.5",
}: {
  section: SectionColorRef;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 rounded-full ${className}`}
      style={{ backgroundColor: sectionColorFor(section).accent }}
    />
  );
}

/** A section name with its colour dot in front — for headings and
 *  labels (demand cards, the section report, My Section). */
export function SectionName({
  section,
  dotClassName,
}: {
  section: SectionColorRef;
  dotClassName?: string;
}) {
  const name =
    typeof section === "string" ? section : (section?.name ?? "");
  return (
    <span className="inline-flex items-center gap-1.5">
      <SectionDot section={section} className={dotClassName} />
      {name}
    </span>
  );
}

/** One collapsible section box: tint-band header (dot + name +
 *  meta + chevron) over a body that folds with it. The header is
 *  a real button with a ≥44px target; the meta (counts / value)
 *  stays on the header so a collapsed box still tells its story. */
export function SectionBox({
  name,
  sectionId,
  meta,
  dashed = false,
  open,
  onToggle,
  children,
}: {
  name: string;
  /** The section id (colour lookup + identity); null = No section. */
  sectionId?: string | null;
  /** Right-side header content — counts / stock value. */
  meta?: ReactNode;
  /** The dashed "No section" treatment. */
  dashed?: boolean;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const color = sectionColorFor({ id: sectionId ?? null, name });
  return (
    <section
      className={`overflow-hidden ${
        dashed
          ? "rounded-xl border border-dashed border-line2"
          : "rounded-xl border border-line bg-raised/25 shadow-sm"
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`flex min-h-11 w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-3 text-left ${open ? "border-b border-line" : ""}`}
        style={{ backgroundColor: color.tint }}
      >
        <SectionDot section={{ id: sectionId ?? null, name }} className="h-3 w-3" />
        <span className="text-sm font-semibold tracking-tight text-ink">{name}</span>
        {meta !== undefined && (
          <span className="ml-auto text-sm text-muted">{meta}</span>
        )}
        <span
          aria-hidden
          className={`inline-block text-xs text-faint transition-transform duration-200 ${open ? "rotate-90" : ""} ${meta === undefined ? "ml-auto" : ""}`}
        >
          ▸
        </span>
      </button>
      {open && <div>{children}</div>}
    </section>
  );
}

/** A Card-chrome panel with a collapse chevron on its header —
 *  for form panels that must fold away (the Add ingredient form).
 *  Mirrors app/components/ui.tsx Card exactly when open. */
export function CollapsibleCard({
  title,
  open,
  onToggle,
  children,
}: {
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="panel-sheen rounded-2xl border border-line bg-panel p-6 shadow-lg transition-colors duration-200 hover:border-line2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-ink">
          <span className="h-4 w-1 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
          {title}
        </h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={open ? "Collapse panel" : "Expand panel"}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-raised/60 hover:text-ink"
        >
          <span
            aria-hidden
            className={`inline-block transition-transform duration-200 ${open ? "rotate-90" : ""}`}
          >
            ▸
          </span>
        </button>
      </div>
      {open && <div className="mt-4">{children}</div>}
    </section>
  );
}
