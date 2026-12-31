"use client";

// First-run setup wizard (Home, owner-only).
//
// Rendered by the Home page only when the setup rule holds (owner +
// empty menu + not dismissed — lib/onboarding.shouldShowWizard), and
// it re-checks /api/onboarding/state on mount so a stale render (menu
// filled in another tab, setup skipped elsewhere) hides itself. It is
// a guide, never a gate: every screen stays reachable while it exists,
// "Skip setup" is always one click away, and finishing or skipping
// persists setup_dismissed (schema 021) so it never nags again.
//
// Steps: 1) Welcome — confirm the business basics AsanTech set up.
// 2) Menu — start from a template, start empty, or import a CSV.
// 3) Tables — one floor + N tables through the existing branch APIs
// (skippable). 4) Done — the short next-steps checklist.

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import TemplatePicker from "./TemplatePicker";
import { btnCls, btnGhostCls, inputCls, selectCls } from "./ui";

interface Branch {
  id: string;
  name: string;
  code: string | null;
}
interface SetupStateResponse {
  role: string | null;
  menuItemCount: number;
  setupDismissed: boolean;
  tenantName: string;
  branches: Branch[];
  showWizard: boolean;
}
interface FloorRow {
  id: string;
  name: string;
  is_active: boolean;
}
interface TableRow {
  id: string;
  name: string;
}

const STEP_LABELS = ["Welcome", "Your menu", "Tables", "Done"];

export default function OnboardingWizard({
  tenantName,
  branches,
}: {
  tenantName: string;
  branches: Branch[];
}) {
  const [hidden, setHidden] = useState(false);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuApplied, setMenuApplied] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  // Tables step state.
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [floorName, setFloorName] = useState("Main Hall");
  const [tableCount, setTableCount] = useState(8);
  const [seats, setSeats] = useState(4);
  const [tablesDone, setTablesDone] = useState<string | null>(null);

  const recheck = useCallback(async () => {
    try {
      const s = await apiGet<SetupStateResponse>("/api/onboarding/state");
      if (!s.showWizard && !menuApplied) setHidden(true);
    } catch {
      // A failed re-check must never trap the owner on Home — the
      // server render already applied the rule; just stay visible.
    }
  }, [menuApplied]);
  useEffect(() => {
    void recheck();
  }, [recheck]);

  async function dismiss() {
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/onboarding/dismiss", {});
      setHidden(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that");
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/onboarding/dismiss", {});
      setFinished(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that");
    } finally {
      setBusy(false);
    }
  }

  async function createTables() {
    if (!branchId) {
      setError("Add a branch first — AsanTech can set one up for you.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const name = floorName.trim() || "Main Hall";
      const floorsRes = await apiGet<{ floors: FloorRow[] }>(
        `/api/branches/${branchId}/floors`,
      );
      let floor = floorsRes.floors.find(
        (f) => f.is_active && f.name.toLowerCase() === name.toLowerCase(),
      );
      if (!floor) {
        const created = await apiPost<{ floor: FloorRow }>(
          `/api/branches/${branchId}/floors`,
          { name },
        );
        floor = created.floor;
      }
      const tablesRes = await apiGet<{ tables: TableRow[] }>(
        `/api/branches/${branchId}/tables`,
      );
      const existing = new Set(
        tablesRes.tables.map((t) => t.name.toLowerCase()),
      );
      let createdCount = 0;
      for (let i = 1; i <= tableCount; i++) {
        const tName = `T${i}`;
        if (existing.has(tName.toLowerCase())) continue;
        await apiPost(`/api/branches/${branchId}/tables`, {
          name: tName,
          seats,
          floorId: floor.id,
        });
        createdCount++;
      }
      setTablesDone(
        createdCount > 0
          ? `Floor "${name}" is ready with ${createdCount} new table${createdCount === 1 ? "" : "s"} (T1–T${tableCount}). You can rename or add more in Settings → Tables.`
          : `Floor "${name}" and tables T1–T${tableCount} were already there — nothing to add.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the tables");
    } finally {
      setBusy(false);
    }
  }

  if (hidden) return null;

  if (finished) {
    return (
      <section className="panel-sheen rounded-3xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/[0.08] via-panel/95 to-panel p-6 shadow-xl sm:p-7">
        <h2 className="text-xl font-bold tracking-tight text-ink">
          You&rsquo;re set up 🎉
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
          Setup is complete and this guide won&rsquo;t appear again. Open
          the till when you&rsquo;re ready for your first sale — and if
          anything looks wrong, tell AsanTech and we&rsquo;ll fix it for
          you.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link href="/till" className={btnCls}>
            Open the till
          </Link>
          <Link href="/menu" className={btnGhostCls}>
            Review your menu
          </Link>
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => setHidden(true)}
          >
            Close
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel-sheen relative overflow-hidden rounded-3xl border border-line bg-gradient-to-b from-raised/50 via-panel/95 to-panel p-6 shadow-xl sm:p-7">
      <div className="pointer-events-none absolute -right-20 -top-20 h-56 w-56 rounded-full bg-emerald-500/10 blur-3xl" />
      <div className="relative flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
            <span className="h-1.5 w-6 rounded-full bg-gradient-to-r from-emerald-400 to-teal-400" />
            First-run setup
          </p>
          <h2 className="mt-2 text-[24px] font-bold leading-tight tracking-tight text-ink">
            {step === 0 && `Welcome to ${tenantName}`}
            {step === 1 && "Start your menu"}
            {step === 2 && "Set up your tables"}
            {step === 3 && "Almost there"}
          </h2>
        </div>
        <button
          type="button"
          className="text-sm font-medium text-muted underline-offset-2 transition hover:text-ink hover:underline disabled:opacity-50"
          disabled={busy}
          onClick={() => void dismiss()}
        >
          Skip setup
        </button>
      </div>

      {/* step indicator */}
      <ol className="relative mt-5 flex flex-wrap gap-2">
        {STEP_LABELS.map((label, i) => (
          <li
            key={label}
            className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${
              i === step
                ? "bg-emerald-500/15 text-emerald-300 ring-emerald-400/25"
                : i < step
                  ? "bg-raised text-ink2 ring-white/10"
                  : "bg-raised/50 text-faint ring-white/5"
            }`}
          >
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      <div className="relative mt-5">
        {step === 0 && (
          <div>
            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              AsanTech has created your restaurant account. Let&rsquo;s
              confirm the basics, give you a starting menu and set up
              your tables — it takes about a minute, and you can change
              everything later.
            </p>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
              <div className="rounded-xl bg-inset/50 px-4 py-3 ring-1 ring-inset ring-white/5">
                <dt className="text-xs font-semibold uppercase tracking-wider text-faint">
                  Restaurant
                </dt>
                <dd className="mt-1 font-medium text-ink">{tenantName}</dd>
              </div>
              <div className="rounded-xl bg-inset/50 px-4 py-3 ring-1 ring-inset ring-white/5">
                <dt className="text-xs font-semibold uppercase tracking-wider text-faint">
                  Branches
                </dt>
                <dd className="mt-1 font-medium text-ink">
                  {branches.length === 0
                    ? "None yet"
                    : branches.map((b) => b.name).join(", ")}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-sm text-muted">
              If anything above looks wrong, tell AsanTech and we&rsquo;ll
              correct it — these basics come from your account setup.
            </p>
            <div className="mt-5">
              <button
                type="button"
                className={btnCls}
                onClick={() => setStep(1)}
              >
                Looks right — continue
              </button>
            </div>
          </div>
        )}

        {step === 1 && (
          <div>
            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              Pick a ready-made menu to start selling straight away —
              every name and price can be changed afterwards. Or start
              empty and build your own.
            </p>
            <div className="mt-4">
              <TemplatePicker
                onApplied={(name) => setMenuApplied(name)}
              />
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {menuApplied ? (
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => setStep(2)}
                >
                  Continue to tables
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className={btnGhostCls}
                    onClick={() => setStep(2)}
                  >
                    Start empty — I&rsquo;ll add items myself
                  </button>
                  <Link href="/menu/import" className={btnGhostCls}>
                    Import a CSV instead
                  </Link>
                </>
              )}
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              Create a floor with tables for dine-in orders. You can skip
              this if you only do takeaway — tables can be added any
              time in Settings.
            </p>
            {tablesDone ? (
              <p className="mt-4 rounded-xl bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
                {tablesDone}
              </p>
            ) : (
              <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {branches.length > 1 && (
                  <label className="block">
                    <span className="mb-1.5 block text-sm font-medium text-ink2">
                      Branch
                    </span>
                    <select
                      className={selectCls}
                      value={branchId}
                      onChange={(e) => setBranchId(e.target.value)}
                    >
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-ink2">
                    Floor name
                  </span>
                  <input
                    className={inputCls}
                    value={floorName}
                    onChange={(e) => setFloorName(e.target.value)}
                    placeholder="Main Hall"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-ink2">
                    How many tables?
                  </span>
                  <input
                    className={inputCls}
                    type="number"
                    min={1}
                    max={40}
                    value={tableCount}
                    onChange={(e) =>
                      setTableCount(
                        Math.max(1, Math.min(40, Number(e.target.value) || 1)),
                      )
                    }
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium text-ink2">
                    Seats per table
                  </span>
                  <input
                    className={inputCls}
                    type="number"
                    min={1}
                    max={20}
                    value={seats}
                    onChange={(e) =>
                      setSeats(Math.max(1, Math.min(20, Number(e.target.value) || 1)))
                    }
                  />
                </label>
              </div>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              {!tablesDone && (
                <button
                  type="button"
                  className={btnCls}
                  disabled={busy}
                  onClick={() => void createTables()}
                >
                  {busy ? "Creating…" : "Create floor & tables"}
                </button>
              )}
              <button
                type="button"
                className={tablesDone ? btnCls : btnGhostCls}
                onClick={() => setStep(3)}
              >
                {tablesDone ? "Continue" : "Skip tables"}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div>
            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              Your restaurant is ready to use. Three small things worth
              doing next:
            </p>
            <ul className="mt-4 space-y-3">
              <li className="flex gap-3 rounded-xl bg-inset/50 px-4 py-3 ring-1 ring-inset ring-white/5">
                <span className="text-lg leading-none">🧾</span>
                <span className="text-sm leading-relaxed text-ink2">
                  <strong>Open the till and start a session</strong> — add
                  a cash float and you can take your first order.{" "}
                  <Link href="/till" className="font-medium text-emerald-400 hover:underline">
                    Open the till →
                  </Link>
                </span>
              </li>
              <li className="flex gap-3 rounded-xl bg-inset/50 px-4 py-3 ring-1 ring-inset ring-white/5">
                <span className="text-lg leading-none">👥</span>
                <span className="text-sm leading-relaxed text-ink2">
                  <strong>Staff accounts</strong> — cashiers, waiters and
                  kitchen staff get their own logins. Ask
                  AsanTech and we&rsquo;ll create them for you.
                </span>
              </li>
              <li className="flex gap-3 rounded-xl bg-inset/50 px-4 py-3 ring-1 ring-inset ring-white/5">
                <span className="text-lg leading-none">🔑</span>
                <span className="text-sm leading-relaxed text-ink2">
                  <strong>Your password</strong> — your sign-in password
                  protects reports, settings and other owner-only areas.{" "}
                  <Link href="/account" className="font-medium text-emerald-400 hover:underline">
                    Go to your account →
                  </Link>
                </span>
              </li>
            </ul>
            <div className="mt-5">
              <button
                type="button"
                className={btnCls}
                disabled={busy}
                onClick={() => void finish()}
              >
                {busy ? "Finishing…" : "Finish setup"}
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
