// Login-page copy by tenant business type (Xona parity Phase 0,
// RETAIL ONLY).
//
// The login page is pre-auth: no session exists yet, and the tenant
// is only resolved AFTER sign-in (email → authLookup → tenant_id,
// app/api/auth/login/route.ts). There is no host/subdomain → tenant
// mapping anywhere in this codebase, so the page cannot ask the
// server "which tenant is this?" before sign-in — and a pre-login
// lookup by email would be a user-enumeration oracle, so none is
// added here. The ONLY business-type signal available on this page
// is the device's last-known boot identity (lib/boot-identity.ts:
// the raw businessType from /api/me, saved at the last successful
// sign-in on this device) — which the login page already reads via
// readLocalSession. A device that has never signed in has no signal
// and keeps the current restaurant wording.
//
// Copy rule:
//   * retail family   → "Sign in to your store" / you@store.com
//     (retail / bakery / department_store — the retail-engine
//     tenants, 154; owner Dec 5, 2026: no restaurant mention in
//     the Cash & Carry POS)
//   * restaurant      → "Sign in to your restaurant" / you@restaurant.com
//   * desi_restaurant → restaurant wording (a desi tenant IS a
//                       restaurant at its core — unchanged behaviour)
//   * unknown / null  → NEUTRAL shop wording (audit fix, Dec 6,
//     2026): a device that has never signed in has no tenant
//     signal, and the old restaurant default showed restaurant
//     wording on the Cash & Carry login. Neutral wording names
//     neither suite, so a fresh device of either family sees a
//     plain sign-in; once a device has signed in, its boot
//     identity carries the real business type and the matching
//     wording above takes over.

import { isRetailFamilyBusinessType } from "./business-type.ts";

export interface LoginCopy {
  /** Subtitle under "Welcome back". */
  subtitle: string;
  /** Email input placeholder. */
  emailPlaceholder: string;
}

export const LOGIN_COPY_RESTAURANT: LoginCopy = {
  subtitle: "Sign in to your restaurant",
  emailPlaceholder: "you@restaurant.com",
};

export const LOGIN_COPY_RETAIL: LoginCopy = {
  subtitle: "Sign in to your store",
  emailPlaceholder: "you@store.com",
};

/** Neutral wording for a device with no business-type signal yet
 *  (never signed in, or a bogus stored value) — names neither
 *  suite (audit fix, Dec 6, 2026). */
export const LOGIN_COPY_NEUTRAL: LoginCopy = {
  subtitle: "Sign in to your shop",
  emailPlaceholder: "you@shop.com",
};

/** Login copy for a business type. Accepts the RAW value (unknown)
 *  exactly as the boot identity stores it: the retail family gets
 *  store wording, restaurant / desi_restaurant keep the restaurant
 *  wording, and anything else (unknown, null, bogus) gets the
 *  neutral shop wording — a fresh device can never show the wrong
 *  suite's name. */
export function getLoginCopy(businessType: unknown): LoginCopy {
  if (isRetailFamilyBusinessType(businessType)) return LOGIN_COPY_RETAIL;
  if (businessType === "restaurant" || businessType === "desi_restaurant") {
    return LOGIN_COPY_RESTAURANT;
  }
  return LOGIN_COPY_NEUTRAL;
}
