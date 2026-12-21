// Branch switcher (Dec 8, 2026 — owner order: Branch 1 / Branch 2
// switch in the header, current branch ALWAYS visible and dynamic).
// Lives in the AppShell header on retail-family screens: a pill
// showing the current branch ("Branch 1", "Branch 2" or "All
// branches") and, for owner/supervisor with more than one branch,
// a dropdown to switch. Every other role (supervisor, cashier, all
// staff) sees a static pill with their own branch — no dropdown,
// no switching, not even by mistake (owner order Dec 8 ~14:46;
// the server enforces this too).
// Switching writes the shared selection (localStorage + ?branch= in
// the URL + a window event) so every branch-aware screen follows at
// once. Simple English labels only; no KKR / restaurant / bakery
// wording anywhere.
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  isBranchSwitchAllowed,
  readStoredRetailBranch,
  resolveRetailBranchSelection,
  writeRetailBranchSelection,
  type BranchListRow,
} from "@/lib/retail-branch-selection";

export default function BranchSwitcher({
  role,
  userBranchId,
  multiBranchEnabled,
  akScheme = false,
  permissions = null,
}: {
  role: string | null;
  userBranchId: string | null | undefined;
  multiBranchEnabled: boolean;
  /** Loaded permission ticks — branch change is owner-only by
   *  default; a ticked "Change branch" grants the dropdown. */
  permissions?: ReadonlySet<string> | null;
  /** Alkareem AK red/gold prominent pill (owner Dec 16). Other
   *  retail-family tenants keep the plain pill unchanged. */
  akScheme?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [branches, setBranches] = useState<BranchListRow[]>([]);
  const [selection, setSelection] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!multiBranchEnabled) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/branches", { credentials: "same-origin" });
        if (!res.ok) return;
        const data = (await res.json()) as { branches?: BranchListRow[] };
        if (cancelled) return;
        // Active branches only: the archived seed branch after a
        // live import must never be selectable (owner Dec 16 —
        // stale branch = "Branch not found", empty screens).
        setBranches(
          (data.branches ?? [])
            .filter((b) => (b as { is_active?: boolean }).is_active !== false)
            .map((b) => ({ id: b.id, name: b.name })),
        );
      } catch {
        // Branches stay hidden when the list cannot load — the
        // screens keep their own branch state; never a crash.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [multiBranchEnabled]);

  // Resolve the selection once the list lands, and follow the
  // shared selection when a page picker changes it.
  useEffect(() => {
    if (branches.length === 0) return;
    const urlBranch = searchParams.get("branch");
    const resolved = resolveRetailBranchSelection({
      branches,
      userBranchId,
      role,
      stored: urlBranch ?? readStoredRetailBranch(),
      permissions,
    });
    setSelection(resolved);
    // Stale stored selection (archived seed branch id after live
    // import) is corrected on the device at once, so every screen
    // reading the stored value re-fetches Branch 1 instead of
    // "Branch not found" (owner Dec 16).
    if (resolved && readStoredRetailBranch() !== resolved) {
      writeRetailBranchSelection(resolved);
    }
    // Branch lock: staff selection is forced to their own branch —
    // overwrite any stored cross-branch value on this device and
    // clean the URL, so every screen follows their branch only.
    if (!isBranchSwitchAllowed(role, permissions) && resolved) {
      if (urlBranch !== null && urlBranch !== resolved) {
        const params = new URLSearchParams(searchParams.toString());
        params.delete("branch");
        const qs = params.toString();
        router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
      }
    }
  }, [branches, userBranchId, role, permissions, searchParams, pathname, router]);

  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      // Staff never follow a switch event away from their branch.
      if (!isBranchSwitchAllowed(role, permissions)) return;
      if (typeof detail === "string" && detail !== "") setSelection(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, [role, permissions]);

  // Close the dropdown on an outside tap.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open ]);

  const pick = useCallback(
    (next: string) => {
      setSelection(next);
      setOpen(false);
      writeRetailBranchSelection(next);
      // Mirror into the URL so report sections that read
      // searchParams follow the switch, and the view is shareable.
      const params = new URLSearchParams(searchParams.toString());
      if (next === "all") params.delete("branch");
      else params.set("branch", next);
      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  if (!multiBranchEnabled || branches.length === 0 || selection === null) {
    return null;
  }
  const currentName =
    selection === "all"
      ? "All branches"
      : (branches.find((b) => b.id === selection)?.name ?? branches[0].name);
  // FINAL (owner Dec 16): header branch is DISPLAY only, one
  // place, prominent. Branch change sirf Settings se (owner by
  // default / Change branch tick) — till/header se nahi.
  const canSwitch = false;

  return (
    <div ref={boxRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => (canSwitch ? setOpen((v) => !v) : undefined)}
        aria-label={`Current branch: ${currentName}${canSwitch ? " — tap to switch branch" : ""}`}
        title={
          canSwitch
            ? `Current branch: ${currentName} — tap to switch`
            : `Current branch: ${currentName}`
        }
        className={
          akScheme
            ? "flex h-8 items-center gap-1.5 rounded-full bg-gradient-to-r from-[#5d3a36] via-[#8a4a44] to-[#9c554d] px-3 text-xs font-extrabold leading-none text-white shadow-md ring-1 ring-[#bfa06f]/80 transition hover:brightness-110"
            : "flex h-8 items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-bold leading-none text-emerald-600 shadow-sm transition hover:bg-emerald-500/20 dark:text-emerald-300"
        }
      >
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${akScheme ? "bg-[#d9b96a] ring-1 ring-white/40" : "bg-emerald-500"}`} />
        <span className="max-w-[110px] truncate">{currentName}</span>
        {canSwitch && (
          <span aria-hidden="true" className="text-[9px] leading-none">
            ▾
          </span>
        )}
      </button>
      {open && canSwitch && (
        <div
          role="menu"
          className="absolute right-0 top-[calc(100%+6px)] z-50 w-48 overflow-hidden rounded-xl border border-line bg-panel shadow-xl"
        >
          {branches.map((b) => (
            <button
              key={b.id}
              type="button"
              role="menuitem"
              onClick={() => pick(b.id)}
              className={`flex w-full items-center justify-between px-3 py-2.5 text-left text-[13px] transition hover:bg-raised ${
                selection === b.id ? "font-bold text-ink" : "text-muted"
              }`}
            >
              <span>{b.name}</span>
              {selection === b.id && (
                <span aria-hidden="true" className={akScheme ? "font-black text-[#9c554d]" : "text-emerald-500"}>✓</span>
              )}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("all")}
            className={`flex w-full items-center justify-between border-t border-line px-3 py-2.5 text-left text-[13px] transition hover:bg-raised ${
              selection === "all" ? "font-bold text-ink" : "text-muted"
            }`}
          >
            <span>All branches</span>
            {selection === "all" && (
              <span aria-hidden="true" className={akScheme ? "font-black text-[#9c554d]" : "text-emerald-500"}>✓</span>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
