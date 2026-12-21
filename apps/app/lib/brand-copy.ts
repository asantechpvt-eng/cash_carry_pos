// Product brand copy by tenant business type (RETAIL ONLY rename,
// owner order 9 Nov 2026: "dono badlo" — shop name AND product
// branding both become "Asan POS Billing + Inventory Management
// Software").
//
// Retail tenants show the new brand; restaurant and desi_restaurant
// tenants keep exactly what they show today ("AsanTech POS" +
// "Restaurant Suite" / "Desi Restaurant").
//
// Same neutral-unknown rule as lib/login-copy.ts: callers only
// ever see the RAW businessType (boot identity / /api/me). The
// retail family (retail / bakery / department_store — the
// retail-engine tenants, 154) gets the retail brand, an EXPLICIT
// restaurant / desi_restaurant keeps the restaurant brand, and
// anything else (unknown, null, bogus — a counter whose /api/me
// has not answered yet, or whose boot cache predates the field)
// gets NEUTRAL branding. The old fail-toward-restaurant default
// put "Restaurant Suite" on the Cash & Carry counter sign-in /
// sidebar whenever the business type was momentarily unknown
// (owner Dec 18, 2026) — a fresh or slow device must never show
// the wrong suite's name. (Bakery/department-store joined the family after this
// module shipped; they run the retail engine, so they carry the
// retail brand — owner Dec 5, 2026: no restaurant mention in the
// Cash & Carry POS.)
//
// The full name is long for a sidebar lockup, so it is split across
// the lockup's two lines — title "Asan POS Billing", subtitle
// "Inventory Management Software" — and the full string is kept in
// `fullName` for title/alt attributes and the login-page line.
import { isRetailFamilyBusinessType } from "./business-type.ts";
import { DEMO_SHOP_NAME, isDemoMode } from "./demo-mode.ts";

export interface BrandCopy {
  /** First lockup line (bold). */
  title: string;
  /** Second lockup line. */
  subtitle: string;
  /** Full product name (title attribute / login page line). */
  fullName: string;
}

export const RETAIL_BRAND_FULL_NAME =
  "Asan POS Billing + Inventory Management Software";

export const BRAND_COPY_RESTAURANT: BrandCopy = {
  title: "AsanTech POS",
  subtitle: "Restaurant Suite",
  fullName: "AsanTech POS",
};

/** Neutral branding for a device with no business-type signal yet
 *  — names neither suite (same rule as LOGIN_COPY_NEUTRAL). */
export const BRAND_COPY_NEUTRAL: BrandCopy = {
  title: "Asan POS",
  subtitle: "Point of Sale",
  fullName: "Asan POS",
};

export const BRAND_COPY_RETAIL: BrandCopy = {
  title: "Asan POS Billing",
  subtitle: "Inventory Management Software",
  fullName: RETAIL_BRAND_FULL_NAME,
};

/** Brand copy for a business type. Accepts the RAW value (unknown)
 *  exactly as the boot identity / /api/me stores it. */
export function getBrandCopy(businessType: unknown): BrandCopy {
  // Demo Cash & Carry (owner Dec 21, 2026): no platform branding —
  // the lockup is the demo shop name only (lib/demo-mode.ts).
  if (isDemoMode()) {
    return {
      title: DEMO_SHOP_NAME,
      subtitle: "Demo Store",
      fullName: DEMO_SHOP_NAME,
    };
  }
  if (isRetailFamilyBusinessType(businessType)) return BRAND_COPY_RETAIL;
  if (businessType === "restaurant" || businessType === "desi_restaurant") {
    return BRAND_COPY_RESTAURANT;
  }
  return BRAND_COPY_NEUTRAL;
}
