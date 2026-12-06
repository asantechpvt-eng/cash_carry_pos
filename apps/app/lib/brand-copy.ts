// Product brand copy by tenant business type (RETAIL ONLY rename,
// owner order 9 Nov 2026: "dono badlo" — shop name AND product
// branding both become "Asan POS Billing + Inventory Management
// Software").
//
// Retail tenants show the new brand; restaurant and desi_restaurant
// tenants keep exactly what they show today ("AsanTech POS" +
// "Restaurant Suite" / "Desi Restaurant").
//
// Same fail-toward-restaurant rule as lib/login-copy.ts: callers
// only ever see the RAW businessType (boot identity / /api/me),
// and anything outside the retail family (retail / bakery /
// department_store — the retail-engine tenants, 154) coerces to
// restaurant, so a bogus value can never show retail branding by
// accident. (Bakery/department-store joined the family after this
// module shipped; they run the retail engine, so they carry the
// retail brand — owner Dec 5, 2026: no restaurant mention in the
// Cash & Carry POS.)
//
// The full name is long for a sidebar lockup, so it is split across
// the lockup's two lines — title "Asan POS Billing", subtitle
// "Inventory Management Software" — and the full string is kept in
// `fullName` for title/alt attributes and the login-page line.
import { isRetailFamilyBusinessType } from "./business-type.ts";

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

export const BRAND_COPY_RETAIL: BrandCopy = {
  title: "Asan POS Billing",
  subtitle: "Inventory Management Software",
  fullName: RETAIL_BRAND_FULL_NAME,
};

/** Brand copy for a business type. Accepts the RAW value (unknown)
 *  exactly as the boot identity / /api/me stores it. */
export function getBrandCopy(businessType: unknown): BrandCopy {
  return isRetailFamilyBusinessType(businessType)
    ? BRAND_COPY_RETAIL
    : BRAND_COPY_RESTAURANT;
}
