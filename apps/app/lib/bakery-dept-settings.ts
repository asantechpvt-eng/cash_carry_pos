// Bakery / department-store settings, part 2 — pure helpers (151,
// Phase B/D5). tenant_settings is a FIXED-COLUMN table, so the D5
// settings are real columns (migration 161 — the two bakery columns
// already landed in D1's 144 and are NOT re-added here):
//   bakery_auto_transfer_on_complete boolean NOT NULL DEFAULT false
//   dept_scheme_scope  text NOT NULL DEFAULT 'chain' CHECK (chain|branch)
//   dept_loyalty_scope text NOT NULL DEFAULT 'chain' CHECK (chain|branch)
// Defaults preserve behaviour for tenants that never open the
// settings: explicit transfer stays the default (NO auto-transfer
// behaviour is wired in D5 — the flag is a setting only), and
// schemes/loyalty apply chain-wide. Department-scoped schemes are
// NOT in scope (Phase 5 only if the owner asks).
// Client-safe (no server imports).

export type DeptScope = "chain" | "branch";

export function isDeptScope(value: unknown): value is DeptScope {
  return value === "chain" || value === "branch";
}

export interface BakeryDeptSettings {
  bakery_auto_transfer_on_complete: boolean;
  dept_scheme_scope: DeptScope;
  dept_loyalty_scope: DeptScope;
}

export interface BakeryDeptSettingsRow {
  bakery_auto_transfer_on_complete?: boolean | null;
  dept_scheme_scope?: string | null;
  dept_loyalty_scope?: string | null;
}

export function resolveBakeryDeptSettings(
  row: BakeryDeptSettingsRow | null | undefined,
): BakeryDeptSettings {
  return {
    bakery_auto_transfer_on_complete:
      row?.bakery_auto_transfer_on_complete === true,
    dept_scheme_scope: isDeptScope(row?.dept_scheme_scope)
      ? (row?.dept_scheme_scope as DeptScope)
      : "chain",
    dept_loyalty_scope: isDeptScope(row?.dept_loyalty_scope)
      ? (row?.dept_loyalty_scope as DeptScope)
      : "chain",
  };
}

export interface BakeryDeptSettingsPatch {
  bakery_auto_transfer_on_complete?: boolean;
  dept_scheme_scope?: DeptScope;
  dept_loyalty_scope?: DeptScope;
}

function pick(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseBakeryDeptSettingsPatch(
  body: Record<string, unknown>,
): { patch: BakeryDeptSettingsPatch } | { error: string } {
  const patch: BakeryDeptSettingsPatch = {};
  const auto = pick(
    body,
    "bakery_auto_transfer_on_complete",
    "bakeryAutoTransferOnComplete",
  );
  if (auto.present) {
    if (typeof auto.value !== "boolean") {
      return { error: "bakery_auto_transfer_on_complete must be a boolean" };
    }
    patch.bakery_auto_transfer_on_complete = auto.value;
  }
  for (const [snake, camel, key] of [
    ["dept_scheme_scope", "deptSchemeScope", "dept_scheme_scope"],
    ["dept_loyalty_scope", "deptLoyaltyScope", "dept_loyalty_scope"],
  ] as const) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (!isDeptScope(value)) {
      return { error: `${snake} must be "chain" or "branch"` };
    }
    (patch as Record<string, unknown>)[key] = value;
  }
  return { patch };
}

export function bakeryDeptSettingsPatchIsEmpty(
  patch: BakeryDeptSettingsPatch,
): boolean {
  return Object.keys(patch).length === 0;
}
