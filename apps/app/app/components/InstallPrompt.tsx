"use client";

// PWA install for the TENANT app — mounted by AppShell only on its
// non-bare branch, so by construction it can never appear on
// /platform…, the public storefront (/store…) or the auth screens.
//
// Three jobs, all shell-scoped:
//   1. Point the browser at /manifest.webmanifest (+ theme-color).
//      The tags are injected here rather than in the root layout so
//      the platform console and storefront stay out of the install
//      story entirely.
//   2. Register the service worker (public/sw.js) — production
//      builds only. It cache-firsts immutable static assets and
//      serves tenant-app navigations network-first with a last-good
//      document fallback, so the app BOOTS offline; /api is never
//      intercepted and the till's offline outbox does not depend on
//      the worker for data.
//   3. The dismissible install banner. Chromium fires
//      `beforeinstallprompt` only for an installable app; we defer it
//      and offer our own banner — a slim in-flow strip AppShell
//      renders directly under the top bar, in the brand gradient.
//      Being in flow it covers NOTHING: it takes layout space while
//      shown and scrolls away with the page, so it can never sit on
//      top of the sidebar's user chip, a modal, or the till's sticky
//      bars (an earlier floating bottom-left card did exactly that,
//      which is why this is a banner now). iOS Safari has no install
//      event — there the banner carries the manual Share → Add to
//      Home Screen instructions instead. Dismissing (✕, or turning
//      down the native prompt) is remembered for 30 days in
//      localStorage; an installed app never sees the banner.
import { useEffect, useRef, useState } from "react";
import { BrandMark } from "./icons";
import { demoShopName, isDemoMode } from "@/lib/demo-mode";
import {
  cacheCurrentDocument,
  pruneOtherPagesCaches,
} from "@/lib/page-cache";

const DISMISS_KEY = "asantech:pwa-install-dismissed-at";
const DISMISS_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function dismissedRecently(): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const at = Number(raw);
    return Number.isFinite(at) && Date.now() - at < DISMISS_MS;
  } catch {
    return false;
  }
}

function rememberDismissal() {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* private mode etc. — the banner just hides for this mount */
  }
}

function alreadyInstalled(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  // iOS Safari's legacy flag for home-screen launches.
  return (window.navigator as unknown as { standalone?: boolean }).standalone === true;
}

function isIosSafari(): boolean {
  const ua = window.navigator.userAgent;
  const ios =
    /iphone|ipad|ipod/i.test(ua) ||
    (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1);
  if (!ios) return false;
  // Only real Safari gets the Share-sheet instructions; other iOS
  // browsers can't install and phrase it differently — stay hidden.
  return /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua);
}

export default function InstallPrompt({ flush = false }: { flush?: boolean }) {
  // `flush` = the host route is full-bleed (the till): the banner's
  // inner row then spans the whole content width instead of the
  // centred 1600px column every other screen uses — same convention
  // as AppShell's own header / warning rows.
  const [mode, setMode] = useState<"hidden" | "native" | "ios">("hidden");
  const deferredRef = useRef<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    // 1 — manifest + theme colour, tenant shell only.
    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement("link");
      link.rel = "manifest";
      link.href = isDemoMode() ? "/manifest-demo.webmanifest" : "/manifest.webmanifest";
      document.head.appendChild(link);
    }
    if (!document.querySelector('meta[name="theme-color"]')) {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = isDemoMode() ? "#7c4a21" : "#059669";
      document.head.appendChild(meta);
    }
    const apple = document.querySelector('link[rel="apple-touch-icon"]');
    if (!apple) {
      const link = document.createElement("link");
      link.rel = "apple-touch-icon";
      link.href = isDemoMode() ? "/branding/demo-logo.svg" : "/icons/apple-touch-icon.png";
      document.head.appendChild(link);
    }

    // 2 — service worker (production only; dev keeps the plain
    // network behaviour so a stale worker can never haunt a dev till).
    // Registered under a BUILD-VERSIONED URL (/sw.js?v=<build id>,
    // baked in at build time — next.config.ts): the worker names
    // its pages cache after that id and retires older builds'
    // caches on activate, so an offline reload can only replay the
    // current deploy's shell, never a previous one's.
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      const buildId = (process.env.NEXT_PUBLIC_BUILD_ID ?? "").replace(
        /[^A-Za-z0-9._-]/g,
        "",
      );
      const swUrl = buildId ? `/sw.js?v=${buildId}` : "/sw.js";
      // Was THIS page itself served under a worker's control? On a
      // device's first-ever load it was not — registration happens
      // mid-load, so the entry chunks were fetched BEFORE the
      // worker could cache them, and an offline reload in that
      // state replays a document whose scripts were never stored
      // (a shell that can never boot). One guarded reload right
      // after the first registration closes that gap: the reload
      // is worker-controlled, so every asset it pulls lands in the
      // static cache. Once per tab session, never a loop.
      //
      // The reload must wait until the page is ACTUALLY controlled
      // (controllerchange): register() resolves while the worker
      // is still installing, and a reload issued that early can
      // itself be uncontrolled — the guard is then spent and the
      // chunk gap survives (seen as a ChunkLoadError on the
      // offline resume of a fresh-profile till, Oct 2026: the
      // session-death leg passed on used profiles, whose later
      // controlled loads had quietly filled the cache, and failed
      // on fresh ones). The worker claims promptly (skipWaiting +
      // clients.claim in public/sw.js), so the wait is short.
      const hadController = !!navigator.serviceWorker.controller;
      const bootstrapOnce = () => {
        if (hadController || !navigator.serviceWorker.controller) return;
        try {
          if (!sessionStorage.getItem("asantech.sw-bootstrapped")) {
            sessionStorage.setItem("asantech.sw-bootstrapped", "1");
            window.location.reload();
          }
        } catch {
          /* sessionStorage unavailable — skip the bootstrap */
        }
      };
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        bootstrapOnce,
      );
      void navigator.serviceWorker
        .register(swUrl)
        .then((reg) => {
          // Control may already have arrived before the listener
          // above was attached in this effect — try once directly.
          bootstrapOnce();
          // A till tab can stay open for days without a full
          // navigation, which is the only moment the browser would
          // otherwise check for a new worker. Poll while online so
          // the next deploy is picked up during the same shift.
          // The new worker activates promptly (skipWaiting), but
          // nothing here reloads the page — a running till is never
          // interrupted mid-service; the fresh shell applies on the
          // next load and the running app re-seeds its pages cache
          // under the new build's name as it works.
          const check = () => {
            if (navigator.onLine) void reg.update().catch(() => {});
          };
          window.setInterval(check, 15 * 60 * 1000);
          document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") check();
          });
        })
        .catch(() => {
          /* installability is an enhancement — never surface SW errors */
        });

      // Converge the pages cache when a new worker takes control.
      // The update transition races itself: the OLD worker records
      // the very navigation that discovered the new build (into the
      // OLD build's pages cache), and an app seed started before
      // activation can land after the new worker's activate purge —
      // leaving the new build's pages cache empty and an old
      // build's resurrected. An offline reopen inside that window
      // would meet the "never loaded online" notice on a device
      // that loaded the new build seconds earlier. The moment the
      // controller actually changes, re-seed the current document
      // under the now-current build and prune every other build's
      // pages cache (lib/page-cache.ts), so the cache set matches
      // the running build within the same visit — no extra
      // navigation needed. Fires once per genuine controller
      // change (a long-lived till tab can live through several).
      let lastController =
        navigator.serviceWorker.controller?.scriptURL ?? "";
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        const now = navigator.serviceWorker.controller?.scriptURL ?? "";
        if (!now || now === lastController) return;
        lastController = now;
        void cacheCurrentDocument()
          .then(() => pruneOtherPagesCaches())
          .catch(() => {
            /* convergence is best-effort — never surface it */
          });
      });
    }

    // 3 — the banner.
    if (alreadyInstalled() || dismissedRecently()) return;

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      deferredRef.current = e as BeforeInstallPromptEvent;
      setMode("native");
    };
    const onInstalled = () => setMode("hidden");
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    if (isIosSafari()) setMode((m) => (m === "hidden" ? "ios" : m));
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (mode === "hidden") return null;

  const dismiss = () => {
    rememberDismissal();
    setMode("hidden");
  };

  const install = async () => {
    const deferred = deferredRef.current;
    if (!deferred) {
      setMode("hidden");
      return;
    }
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === "dismissed") rememberDismissal();
    } catch {
      /* prompt already consumed etc. — just close the banner */
    }
    deferredRef.current = null;
    setMode("hidden");
  };

  return (
    <div
      role="complementary"
      aria-label={`Install ${demoShopName("AsanTech POS")}`}
      className="bg-grad-primary text-white shadow-md brand-sel-shadow"
    >
      <div
        className={
          flush
            ? "flex w-full items-center gap-3 px-4 py-1.5 lg:px-5"
            : "mx-auto flex w-full max-w-[1600px] items-center gap-3 px-4 py-1.5 sm:px-6 lg:px-8"
        }
      >
        <span className="shrink-0 rounded-[10px] bg-white p-[3px] shadow-md shadow-emerald-900/20">
          <BrandMark className="h-7 w-7" />
        </span>
        {mode === "ios" ? (
          <p className="min-w-0 flex-1 text-[13px] font-medium leading-snug sm:text-sm">
            Tap <span className="font-semibold">Share</span> →{" "}
            <span className="font-semibold">Add to Home Screen</span> to install
            {demoShopName("AsanTech POS")}
          </p>
        ) : (
          <p className="min-w-0 flex-1 text-[13px] font-medium leading-snug sm:text-sm">
            <span className="font-semibold">Install {demoShopName("AsanTech POS")}</span>{" "}
            <span className="text-white/85">
              — faster access and offline POS.
            </span>
          </p>
        )}
        {mode === "native" && (
          <button
            type="button"
            onClick={() => void install()}
            className="min-h-10 shrink-0 rounded-lg bg-white px-3.5 py-1.5 text-[13px] font-semibold text-emerald-700 shadow-sm transition duration-200 hover:bg-emerald-50 active:scale-[0.97] max-[1100px]:min-h-11 max-[1100px]:px-4"
          >
            Install app
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss install prompt"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white/75 transition hover:bg-white/15 hover:text-white max-[1100px]:h-11 max-[1100px]:w-11"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
