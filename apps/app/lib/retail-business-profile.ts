// Retail Business Profile — pure validation for the Business
// Settings fields Xona has and the retail suite was missing
// (Xona full-parity, Nov 2026). No DB, no server imports, so
// lib/retail-business-profile.test.ts can cover it directly.
//
// Fields (all stored on columns that already exist — NO migration):
//   * Business Name → tenants.name (the shop profile name; the
//     receipt's shopName and the shell header read it). The slug
//     is NEVER touched here.
//   * Address / Phone → the tenant's first active branch
//     (branches.address / branches.phone). A single-branch shop's
//     branch address IS the shop address; a multi-branch shop
//     edits its first branch here and the rest in the branch
//     record.
// Deliberately NOT stored: a default Sales Person name. The
// checkout already captures Sales Person per sale (145), and a
// stored default would need a new tenant_settings column — a
// migration for a nice-to-have, deferred (see the build notes).

export interface RetailBusinessProfile {
  business_name: string;
  branch_id: string | null;
  branch_name: string | null;
  address: string | null;
  phone: string | null;
}

export interface BusinessProfilePatch {
  businessName?: string | null;
  address?: string | null;
  phone?: string | null;
}

export const MAX_BUSINESS_NAME_LEN = 120;
export const MAX_BUSINESS_ADDRESS_LEN = 500;
export const MAX_BUSINESS_PHONE_LEN = 40;

/**
 * Validate a PATCH body. Returns the clean patch (absent keys =
 * keep the stored value; an empty string clears address/phone,
 * but NEVER the business name), or a plain-English error the
 * route turns into a 400 — never a raw code (owner rule).
 */
export function parseBusinessProfilePatch(
  body: unknown,
): { patch: BusinessProfilePatch } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Send the business name, address or phone to save." };
  }
  const b = body as Record<string, unknown>;
  const patch: BusinessProfilePatch = {};
  let present = false;
  for (const [key, max, label] of [
    ["businessName", MAX_BUSINESS_NAME_LEN, "Business name"],
    ["address", MAX_BUSINESS_ADDRESS_LEN, "Address"],
    ["phone", MAX_BUSINESS_PHONE_LEN, "Phone"],
  ] as const) {
    const raw = b[key];
    if (raw === undefined) continue;
    present = true;
    if (raw !== null && typeof raw !== "string") {
      return { error: `${label} must be a text value.` };
    }
    const value = typeof raw === "string" ? raw.trim() : null;
    if (value !== null && value.length > max) {
      return { error: `${label} must be ${max} characters or less.` };
    }
    if (key === "businessName") {
      if (value === null || value === "") {
        return { error: "Business name is required — it prints on every receipt." };
      }
      patch.businessName = value;
    } else if (key === "address") {
      patch.address = value === "" ? null : value;
    } else {
      patch.phone = value === "" ? null : value;
    }
  }
  if (!present) {
    return { error: "Nothing to save — send a business name, address or phone." };
  }
  return { patch };
}
