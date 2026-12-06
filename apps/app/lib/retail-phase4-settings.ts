// Retail Phase 4 settings — pure helpers (migration 168).
// Fixed tenant_settings columns:
//   retail_branch_pricing_enabled   boolean NOT NULL DEFAULT false (168)
//   retail_department_tills_enabled boolean NOT NULL DEFAULT false (168)
//   retail_roles_enabled            boolean NOT NULL DEFAULT false (168)
// Defaults preserve pre-Phase-4 behaviour exactly: central-only
// prices, departments as reporting groups, full access for everyone.
// Every one is opt-in — turning a switch on alone changes nothing
// else either (branch prices: no rows = no overrides; department
// tills: no counter assigned = no till bound; roles: no matrix rows
// = everyone allowed). Client-safe (no server imports).

export interface RetailPhase4Settings {
  retail_branch_pricing_enabled: boolean;
  retail_department_tills_enabled: boolean;
  retail_roles_enabled: boolean;
}

export interface RetailPhase4SettingsRow {
  retail_branch_pricing_enabled?: boolean | null;
  retail_department_tills_enabled?: boolean | null;
  retail_roles_enabled?: boolean | null;
}

export function resolveRetailPhase4Settings(
  row: RetailPhase4SettingsRow | null | undefined,
): RetailPhase4Settings {
  return {
    retail_branch_pricing_enabled:
      row?.retail_branch_pricing_enabled === true,
    retail_department_tills_enabled:
      row?.retail_department_tills_enabled === true,
    retail_roles_enabled: row?.retail_roles_enabled === true,
  };
}

export type RetailPhase4Patch = Partial<RetailPhase4Settings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailPhase4Patch(
  body: Record<string, unknown>,
): { patch: RetailPhase4Patch } | { error: string } {
  const patch: RetailPhase4Patch = {};
  const boolFields: [string, string, keyof RetailPhase4Settings][] = [
    ["retail_branch_pricing_enabled", "retailBranchPricingEnabled", "retail_branch_pricing_enabled"],
    ["retail_department_tills_enabled", "retailDepartmentTillsEnabled", "retail_department_tills_enabled"],
    ["retail_roles_enabled", "retailRolesEnabled", "retail_roles_enabled"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  return { patch };
}

export function retailPhase4PatchIsEmpty(patch: RetailPhase4Patch): boolean {
  return Object.keys(patch).length === 0;
}
