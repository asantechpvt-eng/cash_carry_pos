"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AsanLogo } from "../components/icons";
import { cacheCurrentDocument } from "@/lib/page-cache";
import {
  deviceSessionStorage,
  readLocalSession,
  type LocalSessionSnapshot,
} from "@/lib/local-session";
import { formatPaisa } from "@/lib/money";
import {
  deviceStorage,
  saveMeAsBootIdentity,
} from "@/lib/boot-identity";
import { getLoginCopy } from "@/lib/login-copy";
import {
  AUTO_SIGN_IN_SIGNED_OUT_KEY,
  autoSignInFailedKey,
  decideCounterAutoSignIn,
  type SessionProbe,
} from "@/lib/counter-auto-signin";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { RETAIL_BRAND_FULL_NAME } from "@/lib/brand-copy";
import {
  getTenantBranding,
  getTenantBrandingByHostname,
  isAlkareemSlug,
  type TenantBranding,
} from "@/lib/tenant-branding";
import { brandThemeVars } from "@/lib/brand-theme";
import {
  loadCachedColorScheme,
  resolveColorSchemeVars,
} from "@/lib/color-scheme";
import {
  applyTheme,
  resolveRetailTheme,
  retailThemeStorageKey,
  RETAIL_THEME_LAST_KEY,
} from "@/lib/theme";
import {
  capturePinVerifier,
  clearLocalUnlock,
  deviceStorage as pinStorage,
  dropPendingPin,
  sessionDeviceStorage as sessionPinStorage,
} from "@/lib/local-pin";

export default function LoginClient({
  initialBranding,
}: {
  /** Branding resolved on the SERVER from the request Host header
   *  (app/login/page.tsx) — the first painted frame is already the
   *  shop's own branded login, never the generic ASAN page. */
  initialBranding: TenantBranding | null;
}) {
  const router = useRouter();

  // Seed the SW pages cache with the login document (lib/page-
  // cache.ts): on a device whose only cached document this is, an
  // offline reopen at least lands on the branded sign-in screen
  // instead of a browser error page.
  useEffect(() => {
    void cacheCurrentDocument();
  }, []);

  // On-device session (lib/local-session.ts): a device that was
  // signed in and still holds its till (open session, unsynced
  // sales, PIN verifier) must never be stranded on this page while
  // offline — a FRESH sign-in needs the server, but THIS device
  // already has a session of its own. `sessionAlive` is the online
  // probe's verdict (null = unknown / not probed): when the server
  // itself says the session is over, the honest path is the form
  // below (the local work is preserved and resumes after sign-in);
  // offline, or with a live session, the way back in is offered.
  const [local, setLocal] = useState<LocalSessionSnapshot | null>(null);
  // Offline desktop POS: the server is THIS computer (localhost)
  // or the main computer on the shop network — navigator.onLine
  // only reports internet, so it must never block sign-in there.
  const isLocalHost = () => {
    const h = window.location.hostname.toLowerCase();
    return (
      h === "localhost" || h === "::1" || h.endsWith(".local") ||
      /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    );
  };
  const [offline, setOffline] = useState(false);
  const [sessionAlive, setSessionAlive] = useState<boolean | null>(null);
  useEffect(() => {
    const snap = readLocalSession(deviceSessionStorage);
    setLocal(snap);
    const syncOnline = () => setOffline(!navigator.onLine);
    syncOnline();
    window.addEventListener("online", syncOnline);
    window.addEventListener("offline", syncOnline);
    let cancelled = false;
    if (snap.identity && (navigator.onLine || isLocalHost())) {
      void (async () => {
        try {
          const r = await fetch("/api/me", {
            signal: AbortSignal.timeout(2500),
          });
          if (!cancelled) setSessionAlive(r.ok);
        } catch {
          /* inconclusive — the resume offer stands */
        }
      })();
    }
    return () => {
      cancelled = true;
      window.removeEventListener("online", syncOnline);
      window.removeEventListener("offline", syncOnline);
    };
  }, []);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Counter auto sign-in fires at most once per page load.
  const autoSignInAttemptedRef = useRef(false);
  // Premium branded login (6 Dec 2026): Remember me persists the
  // USERNAME on this device and keeps the account signed in for
  // 30 days (owner Dec 15, 2026). On the web the password is
  // never stored; in the offline desktop app it is kept in
  // Windows secure storage via the offlineSavedLogin bridge.
  // The eye
  // toggles password visibility; Forgot Password explains the
  // owner-reset path (there is no email reset in this POS).
  const [remember, setRemember] = useState(true);
  const [hasSavedLoginBridge, setHasSavedLoginBridge] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  // Owner recovery (owner Dec 28, 2026): only the offline
  // desktop build asks its own local server whether recovery is
  // available on this computer (zero-owner create, or verified
  // reset) and whether a login-name change notice is pending.
  // Live web never calls it — the route 404s there anyway.
  //
  // NEVER-LOCKOUT repair (owner Dec 31, 2026): the old probe ran
  // ONCE with a 3-second timeout and hid the link forever on any
  // failure — on a cold start the local server is still booting
  // (migrations/heal/sync), so the probe timed out and the owner
  // at the PIN pad found every door closed. Now the link ALWAYS
  // renders on the offline build; the probe only decides which
  // form opens. It retries with backoff, and clicking the link
  // re-probes and shows the real reason when recovery cannot
  // start — nothing fails silently any more.
  const isOfflineBuild = process.env.NEXT_PUBLIC_OFFLINE_POS === "1";
  const [recovery, setRecovery] = useState<{
    mode: "create" | "verify";
    loginNameNotice: string | null;
  } | null>(null);
  const [recoveryProbeError, setRecoveryProbeError] = useState<string | null>(
    null,
  );
  const [recoveryChecking, setRecoveryChecking] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const probeRecoveryRef = useRef<() => Promise<boolean>>(async () => false);
  useEffect(() => {
    if (!isOfflineBuild) return;
    let cancelled = false;
    const probe = async (): Promise<boolean> => {
      try {
        const r = await fetch("/api/offline-owner-recovery", {
          signal: AbortSignal.timeout(10000),
        });
        const data = (await r.json().catch(() => null)) as {
          mode?: unknown;
          loginNameNotice?: unknown;
          reason?: unknown;
        } | null;
        if (r.ok && data && (data.mode === "create" || data.mode === "verify")) {
          if (!cancelled) {
            setRecovery({
              mode: data.mode,
              loginNameNotice:
                typeof data.loginNameNotice === "string"
                  ? data.loginNameNotice
                  : null,
            });
            setRecoveryProbeError(null);
          }
          return true;
        }
        if (!cancelled) {
          setRecoveryProbeError(
            recoveryReasonMessage(
              typeof data?.reason === "string" ? data.reason : null,
            ),
          );
        }
        return false;
      } catch {
        if (!cancelled) {
          setRecoveryProbeError(
            "Could not reach this computer's POS server. It may still be starting — wait a few seconds and try again. If it keeps failing, close and reopen the app.",
          );
        }
        return false;
      }
    };
    probeRecoveryRef.current = probe;
    void (async () => {
      // Cold-start retries: the local server can take a while to
      // answer its first request after an update or a reboot.
      for (const delay of [0, 2000, 4000, 8000, 15000]) {
        if (cancelled) return;
        if (delay) {
          await new Promise((res) => setTimeout(res, delay));
          if (cancelled) return;
        }
        if (await probe()) return;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOfflineBuild]);
  async function openRecovery() {
    setRecoveryOpen(true);
    if (recovery) return;
    setRecoveryChecking(true);
    try {
      await probeRecoveryRef.current();
    } finally {
      setRecoveryChecking(false);
    }
  }
  // Premium one-flow PIN step (owner order, 6 Dec 2026: "yaha pr
  // pin likhny ka option ay login k bd") — for the branded tenant,
  // a PIN-required sign-in swaps THIS card to the PIN entry in
  // place (same panel, same card, same animation language) instead
  // of navigating away, so login → PIN reads as one premium
  // screen. The /pin page keeps the full flow (set-PIN, offline
  // local unlock) and carries the same branded design for direct
  // visits; this in-place step is the online verify only, and any
  // case it cannot finish (no PIN set, network down) falls back
  // to /pin. Unbranded tenants keep the old /pin redirect.
  const [pinStep, setPinStep] = useState(false);
  // Tenant slug learned from the sign-in's own /api/me — lets the
  // page switch to the branded layout for the in-place PIN step
  // even when neither the hostname nor a boot identity named the
  // tenant before sign-in (fresh device on a non-tenant host).
  const [meSlugState, setMeSlugState] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  // Forgot-PIN escape on the in-place pad (owner Dec 31, 2026):
  // reset the PIN right here by proving the account password
  // (/api/auth/pin/set accepts the password as proof), or sign
  // out — a forgotten PIN must never be a lockout.
  const [pinResetOpen, setPinResetOpen] = useState(false);
  const [pinResetPin, setPinResetPin] = useState("");
  const [pinResetPassword, setPinResetPassword] = useState("");
  const [pinMeIds, setPinMeIds] = useState<{
    userId: string;
    tenantId: string;
  } | null>(null);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("asantech.login.email");
      if (saved) setEmail(saved);
    } catch {
      /* storage unavailable — the form still works */
    }
    // Offline desktop app: username + password from Windows
    // secure storage, prefilled so the owner just presses Login
    // (or the account is already signed in and this page is not
    // shown at all).
    const bridge = (
      window as unknown as {
        offlineSavedLogin?: {
          get: () => Promise<{
            username: string;
            password: string;
            role?: string | null;
          } | null>;
        };
      }
    ).offlineSavedLogin;
    if (bridge) {
      setHasSavedLoginBridge(true);
      bridge
        .get()
        .then(async (saved) => {
          if (!saved?.username) return;
          setEmail(saved.username);
          setPassword(saved.password);
          setRemember(true);
          // Counter auto sign-in (owner Dec 19): the main
          // computer's IP changed, so this is a new origin and
          // the host-only session cookie did not travel — sign
          // this counter back in by itself, exactly once, under
          // every guard in lib/counter-auto-signin.ts (counter
          // role only, LAN origin only, session probe signed
          // out, no loop on wrong password / 409, deliberate
          // Logout respected). Any doubt: prefilled form, as
          // before. The normal login runs, so the single-login
          // claim and the PIN step are unchanged.
          let probe: SessionProbe = "unknown";
          try {
            const r = await fetch("/api/me", {
              signal: AbortSignal.timeout(2500),
            });
            probe = r.ok
              ? "signed-in"
              : r.status === 401
                ? "signed-out"
                : "unreachable";
          } catch {
            probe = "unreachable";
          }
          let failedBefore = false;
          let deliberateSignOut = false;
          try {
            failedBefore = Boolean(
              window.sessionStorage.getItem(
                autoSignInFailedKey(saved.username),
              ),
            );
            deliberateSignOut = Boolean(
              window.sessionStorage.getItem(AUTO_SIGN_IN_SIGNED_OUT_KEY),
            );
          } catch {
            /* storage unavailable — the attempt guard still holds */
          }
          const decision = decideCounterAutoSignIn({
            hasBridge: true,
            role: saved.role,
            hostname: window.location.hostname,
            savedUsername: saved.username,
            savedPassword: saved.password,
            sessionProbe: probe,
            alreadyAttempted: autoSignInAttemptedRef.current,
            failedBefore,
            deliberateSignOut,
          });
          if (!decision.ok) return;
          autoSignInAttemptedRef.current = true;
          const ok = await performLogin(saved.username, saved.password, true);
          if (!ok) {
            // Wrong saved password or 409 already-logged-in: the
            // plain message is on screen; never loop on reload.
            try {
              window.sessionStorage.setItem(
                autoSignInFailedKey(saved.username),
                "1",
              );
            } catch {
              /* best-effort */
            }
          }
        })
        .catch(() => {});
    }
    // performLogin is a hoisted function declaration below; this
    // effect runs once on mount by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Per-tenant branding (lib/tenant-branding.ts; owner order
  // 6 Dec 2026): pre-auth, the tenant subdomain names the tenant
  // (cashcarry.asanaipos.com → cashcarry); a returning device's
  // boot-identity slug is the fallback. No match → null → the
  // login renders exactly as before.
  //
  // The hostname branding now arrives from the SERVER (page.tsx
  // resolves it from the Host header and passes initialBranding),
  // so the server-rendered first frame is already branded. Before
  // this, the state started null and was only filled by the mount
  // effect below — the first paint (and the whole page until the
  // JS bundle loaded) was the generic ASAN login, which is exactly
  // what the owner photographed on cashcarry live (Dec 24, 2026:
  // "ye purana login page ku ata h ak dfa start m"). The effect is
  // kept as a same-value refresh only.
  const [hostBranding, setHostBranding] = useState<TenantBranding | null>(
    initialBranding,
  );
  useEffect(() => {
    setHostBranding(getTenantBrandingByHostname(window.location.hostname));
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await performLogin(email, password, remember);
  }

  // The one login path — manual form and counter auto sign-in
  // both run exactly this (single-login claim, PIN step, saved
  // login refresh). Returns true when sign-in succeeded.
  async function performLogin(
    loginEmail: string,
    loginPassword: string,
    loginRemember: boolean,
  ): Promise<boolean> {
    // A fresh sign-in is a server round-trip: say so plainly and
    // immediately when the device is offline, instead of letting
    // the fetch fail into a bare "could not reach the server".
    if (
      typeof navigator !== "undefined" &&
      !navigator.onLine &&
      !isLocalHost()
    ) {
      setError(
        "You're offline — sign-in needs an internet connection. Connect, then try again.",
      );
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: loginEmail,
          password: loginPassword,
          remember: loginRemember,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Login failed");
        return false;
      }
      // A proven login clears the auto sign-in guards: the saved
      // password is now the right one, and a deliberate sign-out
      // earlier in this app session no longer blocks recovery.
      try {
        window.sessionStorage.removeItem(autoSignInFailedKey(loginEmail));
        window.sessionStorage.removeItem(AUTO_SIGN_IN_SIGNED_OUT_KEY);
      } catch {
        /* best-effort */
      }
      // Remember me: keep the username on this device for the
      // next sign-in. Web never stores the password; the offline
      // desktop app stores it in Windows secure storage only.
      try {
        if (loginRemember) {
          window.localStorage.setItem("asantech.login.email", loginEmail);
        } else {
          window.localStorage.removeItem("asantech.login.email");
        }
      } catch {
        /* best-effort */
      }
      try {
        const bridge = (
          window as unknown as {
            offlineSavedLogin?: {
              save: (u: string, p: string) => Promise<boolean>;
              clear: () => Promise<boolean>;
            };
          }
        ).offlineSavedLogin;
        if (bridge) {
          if (loginRemember) await bridge.save(loginEmail, loginPassword);
          else await bridge.clear();
        }
      } catch {
        /* best-effort */
      }
      // Boot-identity (waiter-nav flash, Oct 25 2026): the shell
      // boots from the cached identity before /api/me answers, so
      // save THIS sign-in now — otherwise the next page renders
      // the previous user's nav for a beat (an owner boot cached
      // on the device flashed the full nav on a waiter refresh).
      // A failed read is harmless: the shell saves the identity
      // on its own /api/me right after the navigation.
      let meSlug: string | null = null;
      let meIds: { userId: string; tenantId: string } | null = null;
      try {
        const meRes = await fetch("/api/me", {
          signal: AbortSignal.timeout(4000),
        });
        if (meRes.ok) {
          const meData = await meRes.json().catch(() => null);
          if (meData) {
            saveMeAsBootIdentity(deviceStorage, meData);
            // Theme flash fix (owner Dec 26 2026): apply THIS user's
            // own retail light/dark choice NOW, before navigating —
            // the login screen may be showing the previous user's
            // mode (the device mirror), and the shell's own effect
            // would only correct it after its /api/me, one visible
            // flip later. Mirroring the resolved mode also gives the
            // pre-paint script (lib/theme.ts THEME_INIT_SCRIPT) the
            // right value on the next load even if the boot identity
            // is cleared in between.
            if (isRetailFamilyBusinessType(meData.businessType)) {
              try {
                const key = retailThemeStorageKey(
                  meData.tenant?.slug,
                  meData.user?.email,
                );
                const mode = resolveRetailTheme(
                  window.localStorage.getItem(key),
                );
                applyTheme(mode);
                window.localStorage.setItem(RETAIL_THEME_LAST_KEY, mode);
              } catch {
                /* storage blocked — the shell effect still applies it */
              }
            }
            if (typeof meData.tenant?.slug === "string") {
              meSlug = meData.tenant.slug;
            }
            if (meData.user?.id && meData.tenant?.id) {
              meIds = { userId: meData.user.id, tenantId: meData.tenant.id };
            }
          }
        }
      } catch {
        /* the shell's own /api/me still saves it */
      }
      // Branded tenant + PIN required: stay on this premium screen
      // and swap the card to the PIN entry (see pinStep above).
      const pinBranding = hostBranding ?? getTenantBranding(meSlug);
      if (meSlug) setMeSlugState(meSlug);
      if (data.pinRequired && pinBranding) {
        if (meIds) setPinMeIds(meIds);
        setPinStep(true);
        return true;
      }
      router.push(data.pinRequired ? "/pin" : "/");
      router.refresh();
      return true;
    } catch {
      setError(
        "Could not reach the server — check the internet connection and try again.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  // In-place PIN verify (branded one-flow step). Mirrors /pin's
  // online verify exactly: server verdict, then the device-local
  // verifier is captured for the PIN just proven (best-effort, so
  // this device can unlock offline later). "No PIN is set" and any
  // network failure fall back to the /pin page, which owns the
  // set-PIN flow and the offline local unlock.
  async function onPinSubmit(e: FormEvent) {
    e.preventDefault();
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await fetch("/api/auth/pin", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (
          typeof data.error === "string" &&
          data.error.includes("No PIN is set")
        ) {
          router.push("/pin");
          return;
        }
        setPinError(data.error ?? "PIN verification failed");
        return;
      }
      clearLocalUnlock(pinStorage);
      dropPendingPin(sessionPinStorage);
      try {
        let who = pinMeIds;
        if (!who) {
          const r = await fetch("/api/me");
          if (r.ok) {
            const d = await r.json();
            if (d?.user?.id && d?.tenant?.id) {
              who = { userId: d.user.id, tenantId: d.tenant.id };
            }
          }
        }
        if (who) await capturePinVerifier(pinStorage, who, pin);
      } catch {
        /* best effort — see above */
      }
      router.push("/");
      router.refresh();
    } catch {
      // The request never reached the server — the /pin page owns
      // the offline local unlock; hand over to it.
      router.push("/pin");
    } finally {
      setPinBusy(false);
    }
  }

  // Forgot-PIN reset on the in-place pad: the account password
  // proves ownership, the owner types his own new PIN, and the
  // route re-issues the session already PIN-verified.
  async function onPinReset(e: FormEvent) {
    e.preventDefault();
    setPinBusy(true);
    setPinError(null);
    try {
      const res = await fetch("/api/auth/pin/set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: pinResetPin, password: pinResetPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPinError(data.error ?? "Could not reset your PIN");
        return;
      }
      clearLocalUnlock(pinStorage);
      dropPendingPin(sessionPinStorage);
      try {
        let who = pinMeIds;
        if (!who) {
          const r = await fetch("/api/me");
          if (r.ok) {
            const d = await r.json();
            if (d?.user?.id && d?.tenant?.id) {
              who = { userId: d.user.id, tenantId: d.tenant.id };
            }
          }
        }
        if (who) await capturePinVerifier(pinStorage, who, pinResetPin);
      } catch {
        /* best effort — same as the verify path */
      }
      router.push("/");
      router.refresh();
    } catch {
      setPinError(
        "Could not reach the server. Resetting a PIN needs the server (your password proves the account) — try again when the connection is back.",
      );
    } finally {
      setPinBusy(false);
    }
  }

  // Sign out from the in-place pad: releases the account's
  // single active login, so the password sign-in works again
  // here or anywhere else.
  async function onPinSignOut() {
    if (pinBusy) return;
    setPinBusy(true);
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

  const identity = local?.identity ?? null;
  const branding =
    hostBranding ??
    getTenantBranding(meSlugState) ??
    getTenantBranding(identity?.tenant?.slug);
  // Branded login chrome: shop title + favicon + the tenant's
  // accent on the primary surfaces (same --brand-* variables the
  // shell applies after sign-in, from the registry's copy of the
  // colour — the DB brand_color takes over once signed in).
  // Re-assert the tab title whenever <head> changes: the layout
  // metadata <title> sits first in <head> and Next re-applies it
  // after hydration, so one-shot writes lose (see AppShell).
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
    // Owner Dec 21: Cash & Carry login opens in the mode the last
    // user on this device chose (light with black text by
    // default, dark only if they switched the header icon).
    if (isAlkareemSlug(branding.slug)) {
      let stored: string | null = null;
      try {
        stored = window.localStorage.getItem(RETAIL_THEME_LAST_KEY);
      } catch {
        /* storage blocked — light default applies */
      }
      applyTheme(resolveRetailTheme(stored));
    }
    const mode =
      document.documentElement.dataset.theme === "light" ? "light" : "dark";
    // Owner theme (Dec 21): login bhi wohi theme dikhaye jo owner
    // ne Settings mein select ki — device cache se, warna brand.
    const cachedScheme = loadCachedColorScheme(deviceStorage, branding.slug);
    const vars =
      resolveColorSchemeVars({
        businessType: "retail",
        colorScheme: cachedScheme,
        brandColor: branding.color,
        mode,
        tenantSlug: branding.slug,
      }) ?? brandThemeVars(branding.color, mode);
    if (vars) {
      const root = document.documentElement;
      for (const [name, value] of Object.entries(vars)) {
        root.style.setProperty(name, value);
      }
    }
  }, [branding]);
  // Business-type-aware login copy (Xona parity Phase 0): the page
  // is pre-auth, so the tenant is unknown until sign-in — the only
  // signal is this device's last-known boot identity (the
  // businessType /api/me returned at the last successful sign-in).
  // A device that never signed in (or a bogus value) sees the
  // neutral shop wording (audit fix, Dec 6, 2026 — the old
  // restaurant default showed restaurant wording on the Cash &
  // Carry login); a retail device sees store wording.
  const loginCopy = getLoginCopy(identity?.businessType);
  const stakeLines: string[] = [];
  if (local?.hasOpenTillSession) {
    stakeLines.push("A till session is open on this device.");
  }
  if ((local?.queuedCount ?? 0) > 0) {
    stakeLines.push(
      `${local!.queuedCount} sale${local!.queuedCount === 1 ? "" : "s"} · ${formatPaisa(local!.queuedTotalPaisa)} waiting to sync.`,
    );
  }
  if ((local?.failedCount ?? 0) > 0) {
    stakeLines.push(
      `${local!.failedCount} sale${local!.failedCount === 1 ? "" : "s"} need attention before they can sync.`,
    );
  }
  // Waiter stake (waiter-offline): queued waiter orders are the
  // same kind of local work as queued sales — the resume card
  // says so, so a waiter never thinks their orders were lost.
  if ((local?.queuedWaiterCount ?? 0) > 0) {
    stakeLines.push(
      `${local!.queuedWaiterCount} order${local!.queuedWaiterCount === 1 ? "" : "s"} · ${formatPaisa(local!.queuedWaiterTotalPaisa)} waiting to sync.`,
    );
  }
  if ((local?.failedWaiterCount ?? 0) > 0) {
    stakeLines.push(
      `${local!.failedWaiterCount} order${local!.failedWaiterCount === 1 ? "" : "s"} need attention before they can sync.`,
    );
  }
  // A waiter resumes to the waiter screen, not the till — the
  // till is role-gated for them, so a hard-coded /till resume
  // would bounce a waiter off their own queued work. A retail-
  // family device resumes to the retail counter — /till is the
  // restaurant till, which a Cash & Carry device must never open
  // (owner Dec 5, 2026: no restaurant mixing in the retail POS).
  const isWaiter = identity?.role === "waiter";
  const isRetail = isRetailFamilyBusinessType(identity?.businessType);
  const resumeHref = isWaiter ? "/waiter" : isRetail ? "/retail/counter" : "/till";
  const resumeLabel = isWaiter
    ? "Continue to your orders"
    : isRetail
      ? "Continue to your counter"
      : "Continue to your till";
  // Offer the way back in unless the server has positively told us
  // (online) that the session is over — then the form is the way,
  // and the card says the local work is safe either way.
  const offerResume = Boolean(identity) && (offline || sessionAlive !== false);
  const sessionEnded = Boolean(identity) && !offline && sessionAlive === false;

  // The in-place PIN card (branded one-flow step): same card
  // chrome as the login form, PIN entry in place of email/
  // password. Keyed remount replays the card entrance animation
  // so the swap reads as one continuous premium screen.
  const pinColumn = (
    <>
      <form
        onSubmit={pinResetOpen ? onPinReset : onPinSubmit}
        className="panel-sheen rounded-3xl border border-line bg-panel p-7 text-center shadow-2xl"
      >
        <h1 className="alk-serif text-center text-[28px] font-bold leading-tight tracking-tight text-[#0b6e35]">
          {pinResetOpen ? "Reset your PIN" : "Enter your PIN"}
        </h1>
        <p className="mt-1 text-center text-sm text-muted">
          {pinResetOpen
            ? "Prove this account is yours with your password, then choose your new PIN."
            : "Your till PIN unlocks this session."}
        </p>
        {pinResetOpen ? (
          <>
            <label className="mt-6 block text-left text-sm font-medium text-ink2">
              New PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                minLength={1}
                maxLength={6}
                pattern="\d{1,6}"
                autoFocus
                value={pinResetPin}
                onChange={(e) =>
                  setPinResetPin(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-3 text-center text-2xl tracking-[0.5em] text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
              />
            </label>
            <label className="mt-4 block text-left text-sm font-medium text-ink2">
              Account password
              <input
                type="password"
                autoComplete="current-password"
                required
                value={pinResetPassword}
                onChange={(e) => setPinResetPassword(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
              />
            </label>
          </>
        ) : (
          <label className="mt-6 block text-left text-sm font-medium text-ink2">
            PIN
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
              className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-3 text-center text-2xl tracking-[0.5em] text-ink field-inset outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
            />
          </label>
        )}
        {pinError && (
          <p className="mt-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
            {pinError}
          </p>
        )}
        <button
          type="submit"
          disabled={
            pinBusy ||
            (pinResetOpen
              ? pinResetPin.length < 1 || !pinResetPassword
              : pin.length < 1)
          }
          className="alk-login-btn mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 disabled:opacity-50"
        >
          {pinBusy
            ? pinResetOpen
              ? "Resetting…"
              : "Checking…"
            : pinResetOpen
              ? "Reset PIN & unlock"
              : "Unlock"}
        </button>
        <button
          type="button"
          onClick={() => {
            setPinResetOpen(!pinResetOpen);
            setPinError(null);
          }}
          className="mt-4 w-full text-sm font-medium text-[#0b6e35] transition hover:underline"
        >
          {pinResetOpen
            ? "Back to PIN entry"
            : "Forgot your PIN? Reset it with your password"}
        </button>
        <button
          type="button"
          onClick={() => void onPinSignOut()}
          disabled={pinBusy}
          className="mt-2 w-full text-sm font-medium text-muted transition hover:text-ink hover:underline disabled:opacity-50"
        >
          Sign out of this account
        </button>
      </form>
      <p className="mt-5 text-center text-xs text-faint">
        Powered by asanaipos.com
      </p>
    </>
  );

  // The sign-in column (resume card + offline notice + form +
  // credit) is shared by both layouts below: the branded premium
  // split screen and the original centred card. The form's
  // premium touches (serif Welcome Back, Remember me, password
  // eye, Login button) apply only when `branding` resolves — an
  // unbranded tenant's form is byte-for-byte the old one.
  const loginColumn = pinStep ? (
    pinColumn
  ) : (
    <>
      {identity && (offerResume || sessionEnded) && (
        <section className="panel-sheen mb-4 rounded-3xl border border-line bg-panel p-5 shadow-2xl">
          <h2 className="text-base font-bold tracking-tight text-ink">
            {sessionEnded
              ? "Your session ended — your till is safe"
              : "This device is already signed in"}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {identity.user?.full_name ?? "Signed-in user"}
            {identity.tenant?.name ? ` · ${identity.tenant.name}` : ""}
          </p>
          {stakeLines.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-muted">
              {stakeLines.map((line) => (
                <li key={line}>• {line}</li>
              ))}
            </ul>
          )}
          {offerResume ? (
            <>
              {/* A FULL navigation, never a soft one: the service
                  worker can only serve the cached till document to
                  a real navigation — a soft route change would go
                  to the network and die offline. */}
              <button
                type="button"
                onClick={() => window.location.assign(resumeHref)}
                className="mt-4 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99]"
              >
                {resumeLabel}
              </button>
              <p className="mt-2 text-center text-xs text-faint">
                {offline
                  ? isWaiter
                    ? "You're offline — your orders keep working from this device and sync when the internet returns."
                    : isRetail
                      ? "You're offline — the counter keeps working from this device and syncs when the internet returns."
                      : "You're offline — the till keeps working from this device and syncs when the internet returns."
                  : "Pick up right where this device left off."}
              </p>
            </>
          ) : (
            <p className="mt-3 text-sm text-muted">
              Sign in below to continue — everything on this device
              carries on, and queued sales sync right after.
            </p>
          )}
        </section>
      )}

      {!identity && offline && (
        <p className="mb-4 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200">
          You&rsquo;re offline — sign-in needs an internet connection.
          Connect, then sign in.
        </p>
      )}

      {recovery?.loginNameNotice && (
        <p className="mb-4 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3.5 py-2.5 text-sm text-sky-200">
          Your login name is now{" "}
          <strong className="font-semibold">{recovery.loginNameNotice}</strong>{" "}
          — sign in with that name and your usual password.
        </p>
      )}

      <form
        onSubmit={onSubmit}
        className="panel-sheen rounded-3xl border border-line bg-panel p-7 shadow-2xl"
      >
        {branding ? (
          <>
            <h1 className="alk-serif text-center text-[28px] font-bold leading-tight tracking-tight text-[#0b6e35]">
              Welcome Back
            </h1>
            <p className="mt-1 text-center text-sm text-muted">
              Sign in to your POS account
            </p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold tracking-tight text-ink">
              Welcome back
            </h1>
            <p className="mt-1 text-sm text-muted">{loginCopy.subtitle}</p>
          </>
        )}
        <label className="mt-6 block text-sm font-medium text-ink2">
          Username
          <input
            type="text"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
            autoComplete="username"
            autoFocus={!!branding}
            placeholder={loginCopy.emailPlaceholder}
          />
        </label>
        <label className="mt-4 block text-sm font-medium text-ink2">
          Password
          {branding ? (
            <span className="relative mt-1.5 block">
              <input
                type={showPassword ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-line bg-inset py-2.5 pl-3.5 pr-11 text-base text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
                autoComplete="current-password"
                placeholder="••••••••"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-faint transition hover:text-ink"
              >
                {showPassword ? (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9.9 4.24A9.5 9.5 0 0 1 12 4c7 0 10 8 10 8a13.16 13.16 0 0 1-1.67 2.68" /><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 8 10 8a9.74 9.74 0 0 0 5.39-1.61" /><path d="m2 2 20 20" /><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" /></svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" /><circle cx="12" cy="12" r="3" /></svg>
                )}
              </button>
            </span>
          ) : (
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2"
              autoComplete="current-password"
              placeholder="••••••••"
            />
          )}
        </label>
        {branding && (
          <div className="mt-4 flex items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 rounded accent-[#9c4a44]"
              />
              {hasSavedLoginBridge
                ? "Remember username and password"
                : "Remember me"}
            </label>
            <button
              type="button"
              onClick={() => setForgotOpen((v) => !v)}
              className="text-sm font-medium text-[#0b6e35] transition hover:underline"
            >
              Forgot Password?
            </button>
          </div>
        )}
        {branding && forgotOpen && (
          <p className="mt-3 rounded-xl border border-line bg-inset px-3.5 py-2.5 text-sm text-muted">
            Ask the shop owner to reset your password from the Users
            screen.
          </p>
        )}
        {error && (
          <p className="mt-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className={
            branding
              ? "alk-login-btn mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 disabled:opacity-50"
              : "mt-6 w-full rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99] disabled:opacity-50"
          }
        >
          {busy ? "Signing in…" : branding ? "Login" : "Sign in"}
        </button>
      </form>
      <p className="mt-5 text-center text-xs text-faint">
        {branding
          ? "Powered by asanaipos.com"
          : "Powered by AsanAI POS · AsanTech (Pvt) Ltd"}
      </p>
      {isOfflineBuild && (
        <p className="mt-3 text-center">
          <button
            type="button"
            onClick={() => void openRecovery()}
            className="text-sm font-medium text-[#0b6e35] transition hover:underline"
          >
            Locked out? Recover owner access
          </button>
        </p>
      )}
      {isOfflineBuild && recoveryOpen && (
        <OwnerRecoveryDialog
          mode={recovery?.mode ?? null}
          checking={recoveryChecking}
          probeError={recovery ? null : recoveryProbeError}
          onRetry={() => void openRecovery()}
          onClose={() => setRecoveryOpen(false)}
          onDone={(username) => {
            setRecoveryOpen(false);
            setEmail(username);
            setError(null);
          }}
        />
      )}
    </>
  );

  // Premium branded login (owner-approved design, 6 Dec 2026):
  // split screen — deep-green branding panel with the shop's own
  // logo, serif name and gold tagline beside the floating login
  // card. Stacks on narrow screens (panel on top, card below).
  // Entrance + ambient motion lives in globals.css (.alk-*) and
  // honours prefers-reduced-motion; the form is usable from the
  // first frame (autofocus, Enter submits — no animation gates).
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
            className="alk-login-glow -left-24 top-1/4 h-72 w-72 bg-[#bfa06f]/25"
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
            className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-[#9c4a44]/10 blur-3xl"
            aria-hidden="true"
          />
          <div
            key={pinStep ? "pin" : "login"}
            className="alk-anim-card relative w-full max-w-md"
          >
            {loginColumn}
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden p-4">
      {/* soft brand glows */}
      <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-emerald-500/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-48 -right-32 h-[28rem] w-[28rem] rounded-full bg-emerald-700/10 blur-3xl" />
      <div className="rise relative w-full max-w-sm">
        <div className="mb-6 flex justify-center [filter:drop-shadow(0_12px_30px_rgb(16_185_129/0.30))]">
          <AsanLogo />
        </div>

        {/* Retail product brand (lib/brand-copy.ts, owner rename
            9 Nov 2026): on a device whose last sign-in was a retail
            tenant, show the product name under the logo. Same
            boot-identity signal as the login copy above — a fresh
            device keeps the unchanged restaurant login. The
            "Powered by AsanAI POS" footer below is a platform
            credit and stays untouched. */}
        {isRetailFamilyBusinessType(identity?.businessType) && (
          <p className="mb-6 -mt-2 text-center text-sm font-semibold leading-snug text-ink">
            {RETAIL_BRAND_FULL_NAME}
          </p>
        )}

        {loginColumn}
      </div>
    </main>
  );
}

/** Why recovery could not start on this computer, in plain words
 *  (Dec 31, 2026: a locked-out owner must see the actual reason,
 *  never a silently missing link). The route sends a short reason
 *  code for its local gates; anything else (the plain 404 of the
 *  security gates) gets the generic main-computer message. */
export function recoveryReasonMessage(reason: string | null): string {
  switch (reason) {
    case "tenant":
      return "This computer's shop data is not ready for recovery (no single active shop was found). Close and reopen the app, then try again. If it stays, note this message: recovery reason “tenant”.";
    case "accounts":
      return "The accounts on this computer could not be read. Close and reopen the app, then try again. If it stays, note this message: recovery reason “accounts”.";
    default:
      return "Recovery is not available on this computer. It works only inside the offline app on the main computer — open the app there (not a browser on another computer) and try again.";
  }
}

/** Owner recovery popup (owner Dec 28, 2026) — one popup on the
 *  login screen, offline desktop build only. Create mode (no
 *  active owner on this computer) takes name + plain username +
 *  password + PIN, all typed by the owner. Verify mode first
 *  proves the owner — this PC's login-file password/PIN, or a
 *  live owner sign-in on the shop's sync server — then takes
 *  the owner's own NEW password/PIN. The server re-checks every
 *  gate; this form is only the door.
 *
 *  Dec 31, 2026: the popup also opens while the availability
 *  probe is still running (mode = null) and, when the probe
 *  failed, shows the real reason with a Try again button — the
 *  owner is never left staring at a missing link again. */
function OwnerRecoveryDialog({
  mode,
  checking,
  probeError,
  onRetry,
  onClose,
  onDone,
}: {
  mode: "create" | "verify" | null;
  checking: boolean;
  probeError: string | null;
  onRetry: () => void;
  onClose: () => void;
  onDone: (username: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [method, setMethod] = useState<"file" | "live">("file");
  const [filePassword, setFilePassword] = useState("");
  const [filePin, setFilePin] = useState("");
  const [liveUsername, setLiveUsername] = useState("");
  const [livePassword, setLivePassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPin, setNewPin] = useState("");

  const inputCls =
    "mt-1.5 w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-base text-ink field-inset placeholder:text-faint outline-none transition duration-200 hover:border-line2 field-focus focus:ring-2";
  const labelCls = "block text-left text-sm font-medium text-ink2";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || mode === null) return;
    setBusy(true);
    setError(null);
    try {
      const body =
        mode === "create"
          ? { action: "create", fullName, username, password, pin }
          : {
              action: "reset",
              method,
              filePassword,
              filePin,
              liveUsername,
              livePassword,
              newPassword,
              newPin,
            };
      const r = await fetch("/api/offline-owner-recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await r.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        username?: string;
      } | null;
      if (!r.ok || !data?.ok) {
        setError(data?.error ?? "Recovery is not available right now.");
        return;
      }
      setDone(
        mode === "create"
          ? "Your owner account is ready. Sign in with your new username and password."
          : "Your password and PIN are updated. Sign in with them now.",
      );
      if (data.username) {
        window.setTimeout(() => onDone(data.username ?? ""), 1200);
      }
    } catch {
      setError("Recovery is not available right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Recover owner access"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <form
        onSubmit={submit}
        className="panel-sheen max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl border border-line bg-panel p-7 shadow-2xl"
      >
        <h2 className="text-xl font-bold tracking-tight text-ink">
          Recover owner access
        </h2>
        <p className="mt-1 text-sm text-muted">
          {mode === "create"
            ? "No owner account is active on this computer. Create yours here — it works only on this main computer."
            : mode === "verify"
              ? "Prove this shop is yours, then set your own new password and PIN."
              : "Checking this computer…"}
        </p>

        {mode === null ? (
          <div className="mt-4 space-y-3.5">
            {checking ? (
              <p className="rounded-xl border border-line bg-inset px-3.5 py-2.5 text-sm text-muted">
                Checking whether recovery can start on this computer…
              </p>
            ) : (
              <p className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
                {probeError ??
                  "Recovery could not be checked on this computer. Try again."}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onRetry}
                disabled={checking}
                className="flex-1 rounded-xl bg-grad-primary py-2.5 text-sm font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99] disabled:opacity-50"
              >
                {checking ? "Checking…" : "Try again"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-xl border border-line bg-inset py-2.5 text-sm font-medium text-ink2"
              >
                Close
              </button>
            </div>
          </div>
        ) : done ? (
          <p className="mt-4 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-200">
            {done}
          </p>
        ) : mode === "create" ? (
          <div className="mt-4 space-y-3.5">
            <label className={labelCls}>
              Full name
              <input
                className={inputCls}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                autoComplete="name"
                required
              />
            </label>
            <label className={labelCls}>
              Username (no @, no spaces)
              <input
                className={inputCls}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                required
              />
            </label>
            <label className={labelCls}>
              Password (at least 4 characters)
              <input
                type="password"
                className={inputCls}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
            <label className={labelCls}>
              PIN (1–6 digits)
              <input
                inputMode="numeric"
                className={inputCls}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                autoComplete="off"
                required
              />
            </label>
          </div>
        ) : (
          <div className="mt-4 space-y-3.5">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMethod("file")}
                className={
                  method === "file"
                    ? "flex-1 rounded-xl bg-grad-primary py-2 text-sm font-semibold text-white"
                    : "flex-1 rounded-xl border border-line bg-inset py-2 text-sm font-medium text-ink2"
                }
              >
                Login file on this PC
              </button>
              <button
                type="button"
                onClick={() => setMethod("live")}
                className={
                  method === "live"
                    ? "flex-1 rounded-xl bg-grad-primary py-2 text-sm font-semibold text-white"
                    : "flex-1 rounded-xl border border-line bg-inset py-2 text-sm font-medium text-ink2"
                }
              >
                Live owner sign-in
              </button>
            </div>
            {method === "file" ? (
              <>
                <label className={labelCls}>
                  Password written in your login file
                  <input
                    type="password"
                    className={inputCls}
                    value={filePassword}
                    onChange={(e) => setFilePassword(e.target.value)}
                    autoComplete="off"
                    required
                  />
                </label>
                <label className={labelCls}>
                  PIN written in your login file
                  <input
                    inputMode="numeric"
                    className={inputCls}
                    value={filePin}
                    onChange={(e) => setFilePin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    autoComplete="off"
                    required
                  />
                </label>
              </>
            ) : (
              <>
                <label className={labelCls}>
                  Live owner username
                  <input
                    className={inputCls}
                    value={liveUsername}
                    onChange={(e) => setLiveUsername(e.target.value)}
                    autoComplete="username"
                    required
                  />
                </label>
                <label className={labelCls}>
                  Live owner password
                  <input
                    type="password"
                    className={inputCls}
                    value={livePassword}
                    onChange={(e) => setLivePassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </label>
              </>
            )}
            <label className={labelCls}>
              New password (at least 4 characters)
              <input
                type="password"
                className={inputCls}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
            <label className={labelCls}>
              New PIN (1–6 digits)
              <input
                inputMode="numeric"
                className={inputCls}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                autoComplete="off"
                required
              />
            </label>
          </div>
        )}

        {mode !== null && error && (
          <p className="mt-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-300">
            {error}
          </p>
        )}

        {mode !== null && (
        <div className="mt-6 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 rounded-xl border border-line bg-inset py-3 text-base font-medium text-ink2 transition hover:border-line2"
          >
            Cancel
          </button>
          {!done && (
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-xl bg-grad-primary py-3 text-base font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.99] disabled:opacity-50"
            >
              {busy
                ? "Working…"
                : mode === "create"
                  ? "Create owner account"
                  : "Set new password & PIN"}
            </button>
          )}
        </div>
        )}
      </form>
    </div>
  );
}
