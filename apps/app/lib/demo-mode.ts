// Demo Cash & Carry mode (owner Dec 21, 2026: "demo cash and carry
// ka bnana h demo name sy without branding" — a marketing demo
// account with a demo name and NO client/platform branding).
//
// One flag drives everything demo-specific on this branch:
//   NEXT_PUBLIC_DEMO_MODE=1  (build-time; readable in the browser
//                             bundle AND on the server)
//   DEMO_MODE=1              (server-only alias, same meaning)
// The demo stack sets BOTH. With neither set, every helper below is
// a pass-through and the app behaves exactly as the live build.
//
// Branding rule: in demo mode the only visible shop name is
// "Demo Cash & Carry" and platform branding (AsanTech / AsanAI /
// asanaipos.com / Alkareem) is replaced by neutral demo wording on
// the retail surfaces (login, sidebar, slip, reports, exports).
// Safeguard rule: server routes that could lock the next visitor
// out or destroy the demo (password/PIN change, user delete,
// Data Reset, backup restore, sync, branch change) refuse with
// 403 DEMO_MODE — see demoBlocked().

export const DEMO_SHOP_NAME = "Demo Cash & Carry";
export const DEMO_TAGLINE = "Demo Store • Sample Data";
export const DEMO_POWERED_BY = "Demo store — sample data only";
/** Neutral demo accent (blue) — never the AK red/gold. */
export const DEMO_BRAND_COLOR = "#2563eb";
export const DEMO_TENANT_SLUG = "demo-retail";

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

export const DEMO_BLOCKED_MESSAGE =
  "This is a demo store. This setting is locked in the demo so the next visitor gets the same demo. The demo resets every night.";

/** Server safeguard: true when the action must be refused.
 *  Routes answer 403 { error: DEMO_BLOCKED_MESSAGE, code:
 *  "DEMO_MODE" } — see demoBlockedResponse in lib/demo-guard.ts
 *  (kept separate so this module stays client-safe). */
export function demoBlocked(): boolean {
  return isDemoMode();
}
