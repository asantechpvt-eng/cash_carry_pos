// Demo Bakery mode (owner Dec 22, 2026: copy the retail demo
// same-to-same, add ALL bakery features, name only "Demo
// Bakery", English only, no branding — a marketing demo account
// with a demo name and NO client/platform branding).
//
// One flag drives everything demo-specific on this branch:
//   NEXT_PUBLIC_DEMO_MODE=1  (build-time; readable in the browser
//                             bundle AND on the server)
//   DEMO_MODE=1              (server-only alias, same meaning)
// The demo stack sets BOTH. With neither set, every helper below is
// a pass-through and the app behaves exactly as the live build.
//
// Branding rule: in demo mode the only visible shop name is
// "Demo Bakery" and platform branding (AsanTech / AsanAI /
// asanaipos.com / Alkareem / New Khan) is replaced by neutral
// demo wording on the retail + bakery surfaces (login, sidebar,
// slip, reports, exports).
// Access rule (owner Dec 21, 2026: "owner account bnana owner pas
// to full access hoti h"): demo1 is a proper OWNER with FULL
// access — every screen/feature exactly like a real owner (till,
// reports, finance, settings, users, Data Reset, sync/license,
// own password/PIN change). NOTHING tenant-side is blocked or
// hidden in demo mode; this flag drives branding + concurrent
// shared-login sessions only. The one protection is the nightly
// auto-reset (scripts/reset-demo-bakery.sh re-runs the seed:
// fresh sample data, demo1 credentials restored from env,
// prospect-created users/data removed). Platform-admin remains
// separate — demo users hold no platform session.

export const DEMO_SHOP_NAME = "Demo Bakery";
export const DEMO_TAGLINE = "Demo Bakery • Sample Data";
export const DEMO_POWERED_BY = "Demo bakery — sample data only";
/** Neutral demo accent (premium bakery cocoa) — never the AK
 *  red/gold and never any client bakery branding. */
export const DEMO_BRAND_COLOR = "#7c4a21";
export const DEMO_TENANT_SLUG = "demo-bakery";
/** The ONE demo login (owner Dec 21, 2026): plain username, owner
 *  role. Password/PIN are env-only at seed time — never in git. */
export const DEMO_OWNER_USERNAME = "demo1";

export function isDemoMode(): boolean {
  return (
    process.env.NEXT_PUBLIC_DEMO_MODE === "1" ||
    process.env.DEMO_MODE === "1"
  );
}

/** Shop/platform name to SHOW: the demo name in demo mode, the
 *  caller's real value otherwise. Use for every hardcoded brand
 *  fallback ("Alkareem Cash and Carry", "AsanTech Retail POS", …)
 *  and for tenant/business names on printed surfaces. */
export function demoShopName(real: string | null | undefined): string {
  if (isDemoMode()) return DEMO_SHOP_NAME;
  return real ?? "";
}

/** Fallback-aware variant: demo name in demo mode; otherwise the
 *  real value when present, else the fallback. */
export function demoShopNameOr(
  real: string | null | undefined,
  fallback: string,
): string {
  if (isDemoMode()) return DEMO_SHOP_NAME;
  const trimmed = typeof real === "string" ? real.trim() : "";
  return trimmed ? real! : fallback;
}

/** "Powered by …" footer line for slips/reports/login. */
export function demoPoweredBy(real: string): string {
  return isDemoMode() ? DEMO_POWERED_BY : real;
}

/** Shared-login exemption (owner Dec 21, 2026): every prospect
 *  signs in as the same demo1 account, so the live
 *  one-account-one-login rule (lib/active-session.ts) would refuse
 *  the second visitor for up to 30 minutes. In demo mode only,
 *  concurrent sessions of the demo account are allowed: login
 *  claims nothing, no token is kicked by another visitor, and one
 *  visitor's logout releases nothing for the others. Flag off =
 *  exact live single-login behaviour. */
export function demoConcurrentSessionsAllowed(): boolean {
  return isDemoMode();
}
