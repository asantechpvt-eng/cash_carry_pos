"use client";

// Settings home — popup grid (owner Dec 24, 2026: "setting page
// bht bkwas lg raha h ... ak screen ho jiski setting open krni
// us py click krny sy uska popup ajay").
//
// System Configuration is now ONE clean screen of setting
// tiles. Every section renders as a premium tile (name + one
// line of what it does) in the home grid; clicking a tile opens
// ONLY that setting in a popup dialog — everything else stays
// closed behind it. Closing the popup (Close button, backdrop
// click or Escape) returns to the same clean grid. A
// ?section=<id> deep link (sidebar Find) opens that one popup
// directly through this context.

import {
  createContext,
  useContext,
  useEffect,
  type ReactNode,
} from "react";

export const SettingsOpenContext = createContext<{
  openId: string | null;
  setOpenId: (id: string | null) => void;
}>({ openId: null, setOpenId: () => {} });

export function SettingsCard({
  id,
  title,
  summary,
  children,
}: {
  /** Section id — the ?section= value / wrapper anchor suffix. */
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  children: ReactNode;
}) {
  const { openId, setOpenId } = useContext(SettingsOpenContext);
  const open = openId === id;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenId(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, setOpenId]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpenId(id)}
        aria-haspopup="dialog"
        className="group flex h-full w-full items-start gap-3 rounded-2xl border border-line bg-panel p-4 text-left shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-line2 hover:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
      >
        <span
          aria-hidden
          className="card-heading-mark mt-1 h-9 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-extrabold tracking-tight text-ink">
            {title}
          </span>
          {summary ? (
            <span className="mt-0.5 block text-[13px] font-medium leading-snug text-muted">
              {summary}
            </span>
          ) : null}
        </span>
        <span
          aria-hidden
          className="mt-1 shrink-0 text-sm font-bold text-muted transition group-hover:translate-x-0.5 group-hover:text-ink"
        >
          →
        </span>
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[90] flex items-end justify-center p-0 sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={typeof title === "string" ? title : id}
        >
          <button
            type="button"
            aria-label="Close setting"
            onClick={() => setOpenId(null)}
            className="absolute inset-0 bg-black/55 backdrop-blur-[2px]"
          />
          <div className="panel-sheen relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl border border-line bg-panel shadow-2xl sm:rounded-3xl">
            <div className="flex items-center gap-3 border-b border-line px-5 py-4">
              <span
                aria-hidden
                className="card-heading-mark h-6 w-1 shrink-0 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]"
              />
              <h2 className="min-w-0 flex-1 truncate text-lg font-extrabold tracking-tight text-ink">
                {title}
              </h2>
              <button
                type="button"
                onClick={() => setOpenId(null)}
                className="shrink-0 rounded-full border border-line bg-inset px-3.5 py-1.5 text-sm font-bold text-ink2 transition hover:bg-panel2"
              >
                Close
              </button>
            </div>
            <div className="overflow-y-auto overflow-x-hidden px-5 py-5">
              <div className="min-w-0">{children}</div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
