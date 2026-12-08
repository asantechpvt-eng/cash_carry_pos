// Phase 1 stock-truth settings (167) — pure helpers.
// tenant_settings is a FIXED-COLUMN table, so the Phase 1 settings
// are real columns (migration 167):
//   retail_po_approval_required boolean NOT NULL DEFAULT true
//   retail_reorder_enabled      boolean NOT NULL DEFAULT true
//   retail_reorder_lead_days    integer NOT NULL DEFAULT 7
//   retail_markdown_enabled     boolean NOT NULL DEFAULT false
//   retail_markdown_percent     integer NOT NULL DEFAULT 20
//   retail_markdown_hours_before_expiry integer NOT NULL DEFAULT 24
//   retail_expiry_warning_days  integer NOT NULL DEFAULT 30     (202,
//     expiry alerts: batches expiring within this many days toast +
//     land in the bell; 30 = the old EXPIRING_SOON_DAYS constant)
// Defaults preserve behaviour for tenants that never open the
// settings: POs need approval, suggestions are on, markdown is OFF
// (manual-only by default — the owner turns the rule on).
// Client-safe (no server imports).

export interface RetailPhase1Settings {
  retail_po_approval_required: boolean;
  retail_reorder_enabled: boolean;
  retail_reorder_lead_days: number;
  retail_markdown_enabled: boolean;
  retail_markdown_percent: number;
  retail_markdown_hours_before_expiry: number;
  retail_expiry_warning_days: number;
}

export interface RetailPhase1SettingsRow {
  retail_po_approval_required?: boolean | null;
  retail_reorder_enabled?: boolean | null;
  retail_reorder_lead_days?: string | number | null;
  retail_markdown_enabled?: boolean | null;
  retail_markdown_percent?: string | number | null;
  retail_markdown_hours_before_expiry?: string | number | null;
  retail_expiry_warning_days?: string | number | null;
}

export const PHASE1_DEFAULTS: RetailPhase1Settings = {
  retail_po_approval_required: true,
  retail_reorder_enabled: true,
  retail_reorder_lead_days: 7,
  retail_markdown_enabled: false,
  retail_markdown_percent: 20,
  retail_markdown_hours_before_expiry: 24,
  retail_expiry_warning_days: 30,
};

function intOr(
  value: string | number | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    return fallback;
  }
  return n;
}

export function resolveRetailPhase1Settings(
  row: RetailPhase1SettingsRow | null | undefined,
): RetailPhase1Settings {
  return {
    retail_po_approval_required: row?.retail_po_approval_required !== false,
    retail_reorder_enabled: row?.retail_reorder_enabled !== false,
    retail_reorder_lead_days: intOr(
      row?.retail_reorder_lead_days,
      PHASE1_DEFAULTS.retail_reorder_lead_days,
      0,
      365,
    ),
    retail_markdown_enabled: row?.retail_markdown_enabled === true,
    retail_markdown_percent: intOr(
      row?.retail_markdown_percent,
      PHASE1_DEFAULTS.retail_markdown_percent,
      0,
      100,
    ),
    retail_markdown_hours_before_expiry: intOr(
      row?.retail_markdown_hours_before_expiry,
      PHASE1_DEFAULTS.retail_markdown_hours_before_expiry,
      1,
      720,
    ),
    retail_expiry_warning_days: intOr(
      row?.retail_expiry_warning_days,
      PHASE1_DEFAULTS.retail_expiry_warning_days,
      1,
      90,
    ),
  };
}

export interface RetailPhase1Patch {
  retail_po_approval_required?: boolean;
  retail_reorder_enabled?: boolean;
  retail_reorder_lead_days?: number;
  retail_markdown_enabled?: boolean;
  retail_markdown_percent?: number;
  retail_markdown_hours_before_expiry?: number;
  retail_expiry_warning_days?: number;
}

function pick(
  body: Record<string, unknown>,
  ...keys: string[]
): { present: boolean; value: unknown } {
  for (const key of keys) {
    if (body[key] !== undefined) return { present: true, value: body[key] };
  }
  return { present: false, value: undefined };
}

function parseBool(
  value: unknown,
  field: string,
): { value: boolean } | { error: string } {
  if (typeof value !== "boolean") {
    return { error: `${field} must be true or false` };
  }
  return { value };
}

function parseInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): { value: number } | { error: string } {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    return { error: `${field} must be a whole number between ${min} and ${max}` };
  }
  return { value: n };
}

export function parseRetailPhase1Patch(
  body: Record<string, unknown>,
): { patch: RetailPhase1Patch } | { error: string } {
  const patch: RetailPhase1Patch = {};
  // Three spellings per field: snake_case, the prefix-dropped camel
  // (poApprovalRequired) and the retail-prefixed camel the Settings
  // UI actually sends (retailPoApprovalRequired, Dec 8 2026 — the
  // UI's whole stock-settings form 400d before the third alias
  // existed because none of its keys matched).
  for (const [snake, camel, retailCamel] of [
    ["retail_po_approval_required", "poApprovalRequired", "retailPoApprovalRequired"],
    ["retail_reorder_enabled", "reorderEnabled", "retailReorderEnabled"],
    ["retail_markdown_enabled", "markdownEnabled", "retailMarkdownEnabled"],
  ] as const) {
    const { present, value } = pick(body, snake, camel, retailCamel);
    if (!present) continue;
    const parsed = parseBool(value, snake);
    if ("error" in parsed) return parsed;
    (patch as Record<string, unknown>)[snake] = parsed.value;
  }
  for (const [snake, camel, retailCamel, min, max] of [
    ["retail_reorder_lead_days", "reorderLeadDays", "retailReorderLeadDays", 0, 365],
    ["retail_markdown_percent", "markdownPercent", "retailMarkdownPercent", 0, 100],
    ["retail_markdown_hours_before_expiry", "markdownHoursBeforeExpiry", "retailMarkdownHoursBeforeExpiry", 1, 720],
    ["retail_expiry_warning_days", "expiryWarningDays", "retailExpiryWarningDays", 1, 90],
  ] as const) {
    const { present, value } = pick(body, snake, camel, retailCamel);
    if (!present) continue;
    const parsed = parseInt(value, snake, min, max);
    if ("error" in parsed) return parsed;
    (patch as Record<string, unknown>)[snake] = parsed.value;
  }
  return { patch };
}

export function retailPhase1PatchIsEmpty(patch: RetailPhase1Patch): boolean {
  return Object.keys(patch).length === 0;
}
