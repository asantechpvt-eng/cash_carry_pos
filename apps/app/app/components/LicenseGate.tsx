"use client";

// License gate (owner Dec 16, 2026) — offline desktop app only.
// The Electron bridge reports the license state (15-day trial /
// 1-month signed key, verified offline in the main process).
// Live web has no bridge, so this renders nothing there and the
// live POS is never locked by it.
//
// Expiry = renewal screen only: enter a new key, shop data is
// safe and never deleted, data/backup folder stays reachable.
// A small banner warns in the last 5 days so renewal is never a
// surprise mid-sale.

import { useCallback, useEffect, useState } from "react";

interface LicenseStatus {
  status: "trial" | "active" | "expired" | "clock";
  plan: "trial" | "month" | null;
  shop: string | null;
  expiresAt: number | null;
  daysLeft: number;
  locked: boolean;
  machineCode?: string;
}

interface LicenseBridge {
  licenseStatus?: () => Promise<LicenseStatus>;
  licenseActivate?: (key: string) => Promise<{ ok: boolean; error?: string; status?: LicenseStatus }>;
  licenseOpenDataFolder?: () => Promise<boolean>;
}

function bridge(): LicenseBridge | null {
  if (typeof window === "undefined") return null;
  const b = (window as unknown as { offlineApp?: LicenseBridge }).offlineApp;
  return b?.licenseStatus ? b : null;
}

/** (Owner Jan 1 2027) Settings → License "Renew license" button
 *  opens THIS SAME renewal popup: the Settings card dispatches
 *  this window event and the gate (mounted on every screen)
 *  opens the dialog — one renewal door, never a second copy of
 *  the key box. */
export const OPEN_LICENSE_RENEWAL_EVENT = "cc:open-license-renewal";

export default function LicenseGate() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renewOpen, setRenewOpen] = useState(false);

  const refresh = useCallback(async () => {
    const b = bridge();
    if (!b) return;
    try {
      setStatus(await b.licenseStatus!());
    } catch {
      /* bridge hiccup — never lock the shop on a read error */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  // Settings → License opens this same popup on demand (owner
  // Jan 1 2027) — even while the license is healthy and neither
  // the lock screen nor the last-5-days banner is showing.
  useEffect(() => {
    const open = () => setRenewOpen(true);
    window.addEventListener(OPEN_LICENSE_RENEWAL_EVENT, open);
    return () => window.removeEventListener(OPEN_LICENSE_RENEWAL_EVENT, open);
  }, []);

  if (!status) return null;
  const locked = status.locked;
  const warn = !locked && status.daysLeft <= 5;
  if (!locked && !warn && !renewOpen) return null;

  const activate = async () => {
    const b = bridge();
    if (!b?.licenseActivate || !key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await b.licenseActivate(key.trim());
      if (result.ok) {
        setKey("");
        setRenewOpen(false);
        if (result.status) setStatus(result.status);
        else await refresh();
      } else {
        setError(result.error || "This license key is not valid. Please check the key and try again.");
      }
    } catch {
      setError("Could not check the key. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const expiryText = status.expiresAt
    ? new Date(status.expiresAt).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })
    : null;

  if (!locked && !renewOpen) {
    return (
      <div className="fixed bottom-3 left-1/2 z-[95] flex -translate-x-1/2 items-center gap-3 rounded-full bg-[#5d3a36] py-2 pl-4 pr-2 text-[13px] font-bold text-[#f0e2c4] shadow-xl ring-1 ring-[#bfa06f]/70">
        <span>
          {status.plan === "trial" ? "Trial" : "License"}: {status.daysLeft} day{status.daysLeft === 1 ? "" : "s"} left
          {expiryText ? ` (ends ${expiryText})` : ""}
        </span>
        <button
          type="button"
          onClick={() => setRenewOpen(true)}
          className="rounded-full bg-[#d9b96a] px-3 py-1 text-[12px] font-black text-[#5d3a36] transition hover:brightness-110"
        >
          Enter renewal key
        </button>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="License renewal"
    >
      <div className="w-full max-w-md overflow-hidden rounded-3xl bg-[#faf8f5] text-[#2b2624] shadow-2xl ring-1 ring-[#bfa06f]/60">
        <div className="flex items-center gap-3 bg-gradient-to-r from-[#5d3a36] via-[#8a4a44] to-[#9c554d] px-5 py-4 text-white">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#d9b96a] text-lg font-black tracking-tight text-[#5d3a36] shadow">
            AK
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-black leading-tight">
              {locked
                ? status.status === "clock"
                  ? "Computer date needs fixing"
                  : status.plan === "trial"
                    ? "Trial finished"
                    : "License expired"
                : "Renew license"}
            </h2>
            <p className="truncate text-[13px] font-medium text-[#f0e2c4]">
              Alkareem Cash and Carry · AsanTech POS
            </p>
          </div>
          {!locked && (
            <button
              type="button"
              aria-label="Close renewal"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-xl font-bold text-white transition hover:bg-white/25"
              onClick={() => setRenewOpen(false)}
            >
              ×
            </button>
          )}
        </div>
        <div className="space-y-4 px-5 py-5">
          <p className="text-sm leading-relaxed text-[#5c4633]">
            {status.status === "clock"
              ? "This computer's date looks wrong. Please set the correct date and time, then reopen the POS. "
              : locked && expiryText
                ? `Your ${status.plan === "trial" ? "15-day trial" : "license"} ended on ${expiryText}. `
                : !locked && expiryText
                  ? `Your ${status.plan === "trial" ? "15-day trial" : "license"} is active until ${expiryText}. `
                  : ""}
            {locked
              ? "Enter a renewal license key to continue. "
              : "Enter a renewal license key to extend it. "}
            <strong>Your shop data is safe — nothing is deleted.</strong>
          </p>
          <label className="block">
            <span className="mb-1 block text-xs font-bold uppercase tracking-wide text-[#8a6d1f]">
              License key
            </span>
            <textarea
              value={key}
              onChange={(e) => setKey(e.target.value)}
              rows={3}
              autoFocus
              placeholder="AK1.…"
              className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3.5 py-3 font-mono text-[12px] font-semibold outline-none focus:border-[#9c554d] focus:ring-2 focus:ring-[#bfa06f]/40"
            />
          </label>
          {error && (
            <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-bold text-red-800 ring-1 ring-red-200">
              {error}
            </p>
          )}
          <button
            type="button"
            disabled={busy || !key.trim()}
            onClick={() => void activate()}
            className="w-full rounded-2xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-4 py-3.5 text-base font-black text-white shadow ring-1 ring-[#bfa06f]/70 transition hover:brightness-110 disabled:opacity-50"
          >
            {busy ? "Checking…" : "Activate"}
          </button>
          <button
            type="button"
            onClick={() => void bridge()?.licenseOpenDataFolder?.()}
            className="w-full rounded-xl border border-[#ddd3c4] bg-white px-3 py-2.5 text-sm font-extrabold text-[#5d3a36] transition hover:bg-[#f1eadf]"
          >
            Open data / backup folder
          </button>
          {status.machineCode && (
            <p className="text-center text-xs font-medium text-[#8a6d1f]">
              Machine code: <span className="font-mono font-bold">{status.machineCode}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
