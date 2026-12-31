"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AsanLogo, IconLock } from "../components/icons";
import {
  clearBootIdentity,
  deviceStorage as bootStorage,
  loadBootIdentity,
} from "@/lib/boot-identity";
import {
  getTenantBranding,
  getTenantBrandingByHostname,
  type TenantBranding,
} from "@/lib/tenant-branding";
import { brandThemeVars } from "@/lib/brand-theme";
import {
  attemptServerPinUpgrade,
  capturePinVerifier,
  clearLocalUnlock,
  deviceStorage as pinStorage,
  dropPendingPin,
  getLocalUnlock,
  hasPendingPin,
  rememberPendingPin,
  sessionDeviceStorage as sessionPinStorage,
  setLocalUnlock,
  verifyPinLocally,
} from "@/lib/local-pin";
import { cacheCurrentDocument } from "@/lib/page-cache";
import {
  deviceSessionStorage,
  hasLocalTillStake,
} from "@/lib/local-session";

// /pin — the session unlock step. Two modes:
//   verify — the account HAS a PIN: enter it to unlock (the original
//            flow; success re-issues the cookie with pin=true).
//   set    — the account has NO PIN yet (e.g. a platform-onboarded
//            owner): create one here, proven by the account password.
//            Before this existed, "No PIN is set for this user" was a
//            dead end — gated areas stayed locked forever (audit F2).
//
// Offline unlock (18 Oct 2026): the server check stays the only
// authority. Additionally, a successful ONLINE unlock captures a
// device-local verifier (lib/local-pin — salted PBKDF2 digest, this
// device only). When the network is DOWN the pad verifies against
// that record instead and marks the device locally unlocked:
// queue-only use (the app boots from its caches, sales queue in the
// outbox), and the entered PIN — kept only in the browser session
// (lib/local-pin) — is silently re-verified with the server when
// the connection returns. A live
// server verdict is never overridden by the local record: the local
// path runs ONLY when the request never reached the server.
export default function PinPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"verify" | "set">("verify");
  // Forgot-PIN reset (owner Dec 31, 2026): the pad itself offers
  // the way out — prove the account with its password and set a
  // new PIN right here (the /api/auth/pin/set route already
  // accepts the password as proof when a PIN exists). Before
  // this, a forgotten PIN on a signed-in session was a total
  // lockout: no reset on the pad, no sign-out, and single-login
  // blocked a fresh sign-in from anywhere else.
  const [forgot, setForgot] = useState(false);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [meIds, setMeIds] = useState<{ userId: string; tenantId: string } | null>(
    null,
  );
  // The device-local unlocked state (offline): the notice panel
  // replaces the pad. Set by a successful local verify, or found on
  // mount when a previous offline unlock is still in force.
  const [localUnlocked, setLocalUnlocked] = useState(false);
  // Premium branded PIN screen (owner order, 6 Dec 2026: "pin wala
  // option b udr e hona chahye premium login page m") — the same
  // split-screen branding as the login page (lib/tenant-branding).
  // Resolution order: tenant subdomain → /api/me tenant slug →
  // this device's boot-identity slug. No match → null → the PIN
  // screen renders exactly as before.
  const [hostBranding, setHostBranding] = useState<TenantBranding | null>(
    null,
  );
  const [meSlug, setMeSlug] = useState<string | null>(null);
  const [bootSlug, setBootSlug] = useState<string | null>(null);
  useEffect(() => {
    setHostBranding(getTenantBrandingByHostname(window.location.hostname));
    setBootSlug(loadBootIdentity(bootStorage)?.tenant?.slug ?? null);
  }, []);
  const branding =
    hostBranding ??
    getTenantBranding(meSlug) ??
    getTenantBranding(bootSlug);
  // Branded chrome: shop title + favicon + the tenant's accent on
  // the primary surfaces (same treatment as the login page — the
  // layout metadata title is re-applied after hydration, so the
  // tab title is re-asserted whenever <head> changes).
  useEffect(() => {
    if (!branding) return;
    const apply = () => {
      if (document.title !== branding.displayName) {
        document.title = branding.displayName;
      }
    };
    apply();
    const obs = new MutationObserver(apply);
    obs.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => obs.disconnect();
  }, [branding]);
  useEffect(() => {
    if (!branding) return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.type = "image/png";
    link.href = branding.iconSrc;
    const mode =
      document.documentElement.dataset.theme === "light" ? "light" : "dark";
    const vars = brandThemeVars(branding.color, mode);
    if (vars) {
      const root = document.documentElement;
      for (const [name, value] of Object.entries(vars)) {
        root.style.setProperty(name, value);
      }
    }
  }, [branding]);

  // Capture the device-local verifier for a PIN the server has JUST
  // proven. Best-effort: a failure here only means this device cannot
  // unlock offline later — never block the real unlock on it.
  const captureVerifier = async (
    ids: { userId: string; tenantId: string } | null,
    usedPin: string,
  ) => {
    try {
      let who = ids;
      if (!who) {
        const r = await fetch("/api/me");
        if (r.ok) {
          const d = await r.json();
          if (d?.user?.id && d?.tenant?.id) {
            who = { userId: d.user.id, tenantId: d.tenant.id };
          }
        }
      }
      if (who) await capturePinVerifier(pinStorage, who, usedPin);
    } catch {
      /* best effort — see above */
    }
  };

  useEffect(() => {
    // Seed the SW pages cache with the PIN pad's own document (see
    // lib/page-cache.ts) so an offline reopen can serve it.
    void cacheCurrentDocument();
    let cancelled = false;
    fetch("/api/me", { signal: AbortSignal.timeout(4000) })
      .then((r) => {
        if (r.status === 401) {
          // The session is gone. If this device still holds local
          // work (open till session, unsynced sales, the PIN
          // verifier), the local unlock state is PRESERVED — it is
          // the device's offline way back in, and the login page
          // explains the rest (see lib/local-session.ts). With no
          // local stake, the unlock state belonged to the dead
          // session and goes with it.
          if (!hasLocalTillStake(deviceSessionStorage)) {
            clearLocalUnlock(pinStorage);
            clearBootIdentity(bootStorage);
          }
          router.push("/login");
          return null;
        }
        return r.ok ? r.json() : null;
      })
      .then(async (d) => {
        if (cancelled || !d) return;
        if (d.user?.id && d.tenant?.id) {
          setMeIds({ userId: d.user.id, tenantId: d.tenant.id });
        }
        if (typeof d.tenant?.slug === "string") setMeSlug(d.tenant.slug);
        if (d.pinSet === false) setMode("set");
        if (d.pinVerified) {
          clearLocalUnlock(pinStorage);
          return;
        }
        // Online, session present, PIN still unverified. A PIN held
        // from an offline unlock earlier in this page session gets
        // its silent server confirmation now.
        if (hasPendingPin(sessionPinStorage)) {
          const res = await attemptServerPinUpgrade(pinStorage, sessionPinStorage);
          if (res === "upgraded" && !cancelled) {
            router.push("/");
            router.refresh();
            return;
          }
        }
        if (getLocalUnlock(pinStorage)) {
          setNotice(
            "You're back online — enter your PIN once to confirm this session with the server.",
          );
        }
      })
      .catch(() => {
        // Offline: a device-local unlock already in force stands.
        if (!cancelled && getLocalUnlock(pinStorage)) setLocalUnlocked(true);
      });
    // Back online while sitting on the pad after an offline unlock:
    // confirm with the server silently and walk straight in.
    const onOnline = () => {
      void (async () => {
        const res = await attemptServerPinUpgrade(pinStorage, sessionPinStorage);
        if (res === "upgraded" && !cancelled) {
          router.push("/");
          router.refresh();
        }
      })();
    };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
  }, [router]);

  async function onVerify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Race: the account turned out to have no PIN — offer the
        // set flow instead of the old dead-end error.
        if (
          typeof data.error === "string" &&
          data.error.includes("No PIN is set")
        ) {
          setMode("set");
          setNotice("No PIN is set for your account yet — create one below.");
          setError(null);
          return;
        }
        setError(data.error ?? "PIN verification failed");
        return;
      }
      // Server-confirmed unlock: clear any local state, capture this
      // device's offline verifier for the PIN just proven, proceed.
      clearLocalUnlock(pinStorage);
      dropPendingPin(sessionPinStorage);
      await captureVerifier(meIds, pin);
      router.push("/");
      router.refresh();
    } catch {
      // The request never reached the server (offline). Verify
      // against this device's local record instead — captured at the
      // last successful online unlock. The unlock is device-local
      // and queue-only; the server confirms it on reconnect via the
      // in-memory hand-off (lib/local-pin).
      const match = await verifyPinLocally(pinStorage, pin).catch(() => null);
      if (match) {
        setLocalUnlock(pinStorage, match.userId);
        rememberPendingPin(sessionPinStorage, pin);
        setNotice(null);
        setError(null);
        setLocalUnlocked(true);
      } else {
        setError(
          "Could not reach the server, and this device has no offline unlock record for this PIN. One online unlock is needed before this device can unlock offline — or the PIN is incorrect.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  // Sign out from the pad itself (owner Dec 31, 2026): releases
  // the account's single active login on the server, so the
  // owner can sign in with his password here or on another
  // device — the "already logged in on another device" message
  // can never lock him out while this device holds the session.
  async function onSignOut() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* the cookie may already be gone — the way out stands */
    }
    try {
      clearLocalUnlock(pinStorage);
      dropPendingPin(sessionPinStorage);
    } catch {
      /* best effort */
    }
    window.location.assign("/login");
  }

  async function onSet(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (pin !== confirmPin) {
        setError("The two PINs do not match");
        return;
      }
      const res = await fetch("/api/auth/pin/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Could not set your PIN");
        return;
      }
      // A freshly set PIN is server-proven by definition (password +
      // set in one step): capture the device verifier for it too.
      clearLocalUnlock(pinStorage);
      dropPendingPin(sessionPinStorage);
      await captureVerifier(meIds, pin);
      router.push("/");
      router.refresh();
    } catch {
      setError(
        "Could not reach the server. Setting a PIN needs the server (your password proves the account) — try again when the internet is back.",
      );
    } finally {
      setBusy(false);
    }
  }

  const pinInputCls =
    "mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-3 text-center text-2xl tracking-[0.5em] text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";
  const textInputCls =
    "mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";

  // Device-local unlock (offline): the honest end-state of an
  // offline PIN verify. A hard navigation is used on purpose — it is
  // the route the service worker's offline fallback serves.
  const localUnlockedCard = (
    <>
      <div className="panel-sheen rounded-3xl border border-line bg-gradient-to-b from-raised/50 via-panel/95 to-panel p-7 text-center shadow-2xl backdrop-blur-xl">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/20 to-teal-500/10 text-emerald-300 shadow-inner ring-1 ring-inset ring-emerald-400/25">
          <IconLock className="h-6 w-6" />
        </span>
        <h1
          className={
            branding
              ? "alk-serif mt-4 text-[26px] font-bold leading-tight tracking-tight text-[#0b6e35]"
              : "mt-4 text-xl font-bold tracking-tight text-ink"
          }
        >
          Unlocked on this device
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          You&rsquo;re offline, so this unlock is confirmed on this
          device only. The POS keeps working — sales queue here and
          sync automatically when the internet returns, and the
          server confirms your PIN then.
        </p>
        <button
          type="button"
          onClick={() => window.location.assign("/")}
          className={
            branding
              ? "alk-login-btn mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15"
              : "mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99]"
          }
        >
          Open the POS
        </button>
        <button
          type="button"
          onClick={() => {
            clearLocalUnlock(pinStorage);
            dropPendingPin(sessionPinStorage);
            setLocalUnlocked(false);
          }}
          className="mt-3 w-full rounded-xl border border-line bg-raised/60 py-2.5 text-sm font-medium text-muted transition hover:text-ink"
        >
          Lock this device
        </button>
        <button
          type="button"
          onClick={() => void onSignOut()}
          className="mt-3 w-full text-sm font-medium text-muted transition hover:text-ink hover:underline"
        >
          Sign out of this account
        </button>
      </div>
      <p className="mt-5 text-center text-xs text-faint">
        {branding
          ? "Powered by asanaipos.com"
          : "The server stays in charge — this device only bridges the outage."}
      </p>
    </>
  );

  // The PIN card (form + credit line) is shared by both layouts
  // below: the branded premium split screen and the original
  // centred card. Behaviour is identical in both — autofocus,
  // Enter unlocks, PIN, same errors. Only the chrome
  // changes when `branding` resolves; an unbranded tenant's card
  // is the old one.
  const pinForm = (
    <>
      <form
        onSubmit={mode === "verify" ? onVerify : onSet}
        className="panel-sheen rounded-3xl border border-line bg-gradient-to-b from-raised/50 via-panel/95 to-panel p-7 text-center shadow-2xl backdrop-blur-xl"
      >
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/20 to-teal-500/10 text-emerald-300 shadow-inner ring-1 ring-inset ring-emerald-400/25">
          <IconLock className="h-6 w-6" />
        </span>
        <h1
          className={
            branding
              ? "alk-serif mt-4 text-[28px] font-bold leading-tight tracking-tight text-[#0b6e35]"
              : "mt-4 text-xl font-bold tracking-tight text-ink"
          }
        >
          {mode === "verify" ? "Enter your PIN" : "Set your PIN"}
        </h1>
          <p className="mt-1 text-sm text-muted">
            {mode === "verify"
              ? "Your till PIN unlocks this session."
              : forgot
                ? "Forgot your old PIN? Prove this account is yours with your password and choose a new PIN — you will be unlocked right away."
                : "Your account has no PIN yet. Choose a PIN (1–6 digits) — it unlocks this session and the owner areas (Reports, Accounting, Payroll)."}
          </p>
          {notice && (
            <p className="mt-4 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
              {notice}
            </p>
          )}
          <label className="mt-6 block text-left text-sm font-medium text-ink2">
            {mode === "verify" ? "PIN" : "New PIN"}
            <input
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              minLength={1}
              maxLength={6}
              pattern="\d{1,6}"
              autoFocus
              value={pin}
              onChange={(e) =>
                setPin(e.target.value.replace(/\D/g, "").slice(0, 6))
              }
              className={pinInputCls}
            />
          </label>
          {mode === "set" && (
            <>
              <label className="mt-4 block text-left text-sm font-medium text-ink2">
                Confirm PIN
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  minLength={1}
                  maxLength={6}
                  pattern="\d{1,6}"
                  value={confirmPin}
                  onChange={(e) =>
                    setConfirmPin(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  className={pinInputCls}
                />
              </label>
              <label className="mt-4 block text-left text-sm font-medium text-ink2">
                Account password
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={textInputCls}
                />
              </label>
              <p className="mt-2 text-left text-xs text-faint">
                Your password proves this account is yours before the PIN
                is created.
              </p>
            </>
          )}
          {error && (
            <p className="mt-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={
              busy ||
              pin.length < 1 ||
              (mode === "set" && (confirmPin.length < 1 || !password))
            }
            className={
              branding
                ? "alk-login-btn mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 disabled:opacity-50"
                : "mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99] disabled:opacity-50"
            }
          >
            {busy
              ? mode === "verify"
                ? "Checking…"
                : "Saving…"
              : mode === "verify"
                ? "Unlock"
                : forgot
                  ? "Reset PIN & unlock"
                  : "Set PIN & unlock"}
          </button>
          {mode === "verify" && (
            <button
              type="button"
              onClick={() => {
                setForgot(true);
                setMode("set");
                setPin("");
                setConfirmPin("");
                setError(null);
                setNotice(
                  "Prove this account is yours with your password, then choose your new PIN.",
                );
              }}
              className="mt-4 w-full text-sm font-medium text-emerald-300 transition hover:underline"
            >
              Forgot your PIN? Reset it with your password
            </button>
          )}
          {mode === "set" && forgot && (
            <button
              type="button"
              onClick={() => {
                setForgot(false);
                setMode("verify");
                setPin("");
                setConfirmPin("");
                setPassword("");
                setError(null);
                setNotice(null);
              }}
              className="mt-4 w-full text-sm font-medium text-muted transition hover:text-ink hover:underline"
            >
              Back to PIN entry
            </button>
          )}
          <button
            type="button"
            onClick={() => void onSignOut()}
            disabled={busy}
            className="mt-2 w-full text-sm font-medium text-muted transition hover:text-ink hover:underline disabled:opacity-50"
          >
            Sign out of this account
          </button>
      </form>
      <p className="mt-5 text-center text-xs text-faint">
        {branding
          ? "Powered by asanaipos.com"
          : "The PIN keeps the till yours — money actions stay attributable."}
      </p>
    </>
  );

  const pinColumn = localUnlocked ? localUnlockedCard : pinForm;

  // Premium branded PIN screen (owner order, 6 Dec 2026): the same
  // split screen as the premium login — deep-green branding panel
  // beside the floating PIN card. Stacks on narrow screens.
  // Entrance + ambient motion lives in globals.css (.alk-*) and
  // honours prefers-reduced-motion; the pad is usable from the
  // first frame (autofocus, Enter unlocks — no animation gates).
  if (branding) {
    const [firstWord, ...restWords] = branding.displayName.split(" ");
    return (
      <main className="relative flex min-h-screen flex-col overflow-hidden lg:flex-row">
        {/* React hoists this <title> to <head> — the tab carries
            the shop name (see AppShell for why). */}
        <title>{branding.displayName}</title>
        <section className="alk-login-panel alk-anim-panel relative flex flex-col items-center justify-center overflow-hidden px-6 py-10 text-center lg:min-h-screen lg:w-[46%] lg:py-0">
          <div className="alk-login-pattern absolute inset-0" aria-hidden="true" />
          <div
            className="alk-login-glow -left-24 top-1/4 h-72 w-72 bg-emerald-300/25"
            aria-hidden="true"
          />
          <div
            className="alk-login-glow -right-16 bottom-1/4 h-64 w-64 bg-yellow-200/20"
            style={{ animationDelay: "-8s" }}
            aria-hidden="true"
          />
          <div className="relative flex flex-col items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={branding.logoSrc}
              alt={branding.displayName}
              width={512}
              height={512}
              className="alk-anim-1 h-20 w-20 rounded-[20px] object-cover shadow-2xl ring-2 ring-[#d4af37]/70 lg:h-28 lg:w-28 lg:rounded-[26px]"
            />
            <h1 className="alk-serif alk-anim-2 mt-5 text-[32px] leading-[1.15] text-white lg:mt-7 lg:text-5xl">
              <span className="block">{firstWord}</span>
              <span className="block">{restWords.join(" ")}</span>
            </h1>
            <p className="alk-anim-3 mt-3 text-[13px] font-semibold tracking-[0.16em] text-[#f3d27a] lg:text-sm">
              {branding.tagline}
            </p>
            <div
              className="alk-anim-4 mt-8 hidden items-center gap-3 lg:flex"
              aria-hidden="true"
            >
              <span className="h-px w-16 bg-gradient-to-r from-transparent to-[#d4af37]" />
              <span className="h-1.5 w-1.5 rotate-45 bg-[#d4af37]" />
              <span className="h-px w-16 bg-gradient-to-l from-transparent to-[#d4af37]" />
            </div>
          </div>
          <div
            className="alk-login-divider absolute right-0 top-0 hidden h-full w-[2px] lg:block"
            aria-hidden="true"
          />
        </section>
        <section className="relative flex flex-1 items-center justify-center bg-app px-4 py-10 lg:py-0">
          <div
            className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-emerald-500/10 blur-3xl"
            aria-hidden="true"
          />
          <div className="alk-anim-card relative w-full max-w-sm">
            {pinColumn}
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden p-4">
      <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-emerald-500/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-48 -right-32 h-[28rem] w-[28rem] rounded-full bg-emerald-700/10 blur-3xl" />
      <div className="rise relative w-full max-w-sm">
        <div className="mb-6 flex justify-center [filter:drop-shadow(0_12px_30px_rgb(16_185_129/0.30))]">
          <AsanLogo />
        </div>
        {pinColumn}
      </div>
    </main>
  );
}
