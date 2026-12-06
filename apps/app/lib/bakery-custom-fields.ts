// Karkhana custom fields (163, Karkhana simplify, Nov 2026) — the
// owner can add / rename / change-the-unit of extra fields on raw
// materials, recipes and production orders, without code. Definitions
// live in tenant_settings.bakery_custom_fields; values live in
// bakery_custom_values (one row per field per record). Everything
// here is pure except the fetch/save helpers at the bottom, which
// take a PoolClient like the rest of the bakery stores.

import type { PoolClient } from "pg";

export type BakeryCustomRecordType =
  | "raw_material"
  | "recipe"
  | "production_order"
  | "department"
  | "demand";

export const BAKERY_CUSTOM_RECORD_TYPES: {
  type: BakeryCustomRecordType;
  label: string;
}[] = [
  { type: "raw_material", label: "Raw material" },
  { type: "recipe", label: "Recipe" },
  { type: "production_order", label: "Production order" },
  // 169 — departments ARE the sections, and demands are raised per
  // department: both get the same owner-custom fields as the rest.
  { type: "department", label: "Department (section)" },
  { type: "demand", label: "Demand" },
];

export type BakeryCustomFieldType = "text" | "number";

export interface BakeryCustomFieldDef {
  key: string;
  label: string;
  type: BakeryCustomFieldType;
  unit?: string;
}

export type BakeryCustomFields = Record<BakeryCustomRecordType, BakeryCustomFieldDef[]>;

/** Field keys are lowercase snake_case so they survive JSON round-trips. */
export const BAKERY_CUSTOM_FIELD_KEY_RE = /^[a-z][a-z0-9_]{0,29}$/;

export const MAX_CUSTOM_FIELDS_PER_TYPE = 20;
export const MAX_CUSTOM_VALUE_LENGTH = 200;

export function emptyBakeryCustomFields(): BakeryCustomFields {
  return { raw_material: [], recipe: [], production_order: [], department: [], demand: [] };
}

function parseDef(raw: unknown): BakeryCustomFieldDef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.key !== "string" || !BAKERY_CUSTOM_FIELD_KEY_RE.test(d.key)) return null;
  if (typeof d.label !== "string") return null;
  const label = d.label.trim();
  if (label.length === 0 || label.length > 60) return null;
  if (d.type !== "text" && d.type !== "number") return null;
  const unit =
    typeof d.unit === "string" && d.unit.trim().length > 0
      ? d.unit.trim().slice(0, 20)
      : undefined;
  return unit ? { key: d.key, label, type: d.type, unit } : { key: d.key, label, type: d.type };
}

/** Parse stored definitions defensively: invalid entries are dropped, never fatal. */
export function parseBakeryCustomFields(value: unknown): BakeryCustomFields {
  const out = emptyBakeryCustomFields();
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const v = value as Record<string, unknown>;
  for (const { type } of BAKERY_CUSTOM_RECORD_TYPES) {
    const list = v[type];
    if (!Array.isArray(list)) continue;
    const seen = new Set<string>();
    for (const raw of list) {
      const def = parseDef(raw);
      if (!def || seen.has(def.key)) continue;
      seen.add(def.key);
      out[type].push(def);
      if (out[type].length >= MAX_CUSTOM_FIELDS_PER_TYPE) break;
    }
  }
  return out;
}

/** Validate one field definition from a client payload. */
export function validateBakeryCustomFieldDef(
  raw: unknown,
): { def: BakeryCustomFieldDef } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Each field needs a label and a type" };
  }
  const d = raw as Record<string, unknown>;
  const key = typeof d.key === "string" ? d.key.trim() : "";
  if (!BAKERY_CUSTOM_FIELD_KEY_RE.test(key)) {
    return {
      error:
        "Field key must start with a letter and use only lowercase letters, numbers and _ (max 30 characters)",
    };
  }
  const label = typeof d.label === "string" ? d.label.trim() : "";
  if (label.length === 0) return { error: "Each field needs a label" };
  if (label.length > 60) return { error: "Field label must be 60 characters or less" };
  if (d.type !== "text" && d.type !== "number") {
    return { error: "Field type must be text or number" };
  }
  const unit = typeof d.unit === "string" ? d.unit.trim() : "";
  if (unit.length > 20) return { error: "Unit must be 20 characters or less" };
  return {
    def: unit
      ? { key, label, type: d.type, unit }
      : { key, label, type: d.type },
  };
}

/** Validate a whole definitions payload (all three record types). */
export function parseBakeryCustomFieldsPayload(
  body: Record<string, unknown>,
): { fields: BakeryCustomFields } | { error: string } {
  const raw = body.fields ?? body.bakery_custom_fields;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "fields is required" };
  }
  const out = emptyBakeryCustomFields();
  const v = raw as Record<string, unknown>;
  for (const { type } of BAKERY_CUSTOM_RECORD_TYPES) {
    const list = v[type];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return { error: `fields.${type} must be a list` };
    if (list.length > MAX_CUSTOM_FIELDS_PER_TYPE) {
      return { error: `At most ${MAX_CUSTOM_FIELDS_PER_TYPE} fields per record type` };
    }
    const seen = new Set<string>();
    for (const item of list) {
      const checked = validateBakeryCustomFieldDef(item);
      if ("error" in checked) return checked;
      if (seen.has(checked.def.key)) {
        return { error: `Duplicate field key “${checked.def.key}”` };
      }
      seen.add(checked.def.key);
      out[type].push(checked.def);
    }
  }
  return { fields: out };
}

/** Normalize one stored value against its definition. Empty = "no value". */
export function normalizeBakeryCustomValue(
  def: BakeryCustomFieldDef,
  raw: unknown,
): { value: string } | { error: string } {
  const text = typeof raw === "string" ? raw.trim() : raw === null || raw === undefined ? "" : String(raw).trim();
  if (text.length === 0) return { value: "" };
  if (text.length > MAX_CUSTOM_VALUE_LENGTH) {
    return { error: `“${def.label}” must be ${MAX_CUSTOM_VALUE_LENGTH} characters or less` };
  }
  if (def.type === "number") {
    const n = Number(text);
    if (!Number.isFinite(n)) return { error: `“${def.label}” must be a number` };
    if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6) {
      return { error: `“${def.label}” allows up to 3 decimals` };
    }
    return { value: String(n) };
  }
  return { value: text };
}

export async function fetchBakeryCustomFields(
  client: PoolClient,
  tenantId: string,
): Promise<BakeryCustomFields> {
  const res = await client.query(
    "SELECT bakery_custom_fields FROM tenant_settings WHERE tenant_id = $1",
    [tenantId],
  );
  return parseBakeryCustomFields(res.rows[0]?.bakery_custom_fields ?? null);
}

export async function saveBakeryCustomFields(
  client: PoolClient,
  tenantId: string,
  fields: BakeryCustomFields,
): Promise<void> {
  await client.query(
    `INSERT INTO tenant_settings (tenant_id, bakery_custom_fields)
     VALUES ($1, $2::jsonb)
     ON CONFLICT (tenant_id) DO UPDATE SET bakery_custom_fields = EXCLUDED.bakery_custom_fields, updated_at = now()`,
    [tenantId, JSON.stringify(fields)],
  );
  // Values whose definition was removed are pruned so stale keys never resurface.
  for (const { type } of BAKERY_CUSTOM_RECORD_TYPES) {
    await client.query(
      `DELETE FROM bakery_custom_values
        WHERE tenant_id = $1 AND record_type = $2
          AND NOT (field_key = ANY($3::text[]))`,
      [tenantId, type, fields[type].map((d) => d.key)],
    );
  }
}

export async function fetchBakeryCustomValues(
  client: PoolClient,
  tenantId: string,
  recordType: BakeryCustomRecordType,
  recordId: string,
): Promise<Record<string, string>> {
  const res = await client.query(
    `SELECT field_key, value_text FROM bakery_custom_values
      WHERE tenant_id = $1 AND record_type = $2 AND record_id = $3`,
    [tenantId, recordType, recordId],
  );
  const out: Record<string, string> = {};
  for (const row of res.rows) {
    out[row.field_key as string] = (row.value_text as string) ?? "";
  }
  return out;
}

/**
 * Save the values for one record: every value is validated against the
 * current definitions (unknown keys and invalid values are rejected);
 * empty values delete the row. Values for removed definitions are
 * pruned whenever any save happens for the record.
 */
export async function saveBakeryCustomValues(
  client: PoolClient,
  tenantId: string,
  recordType: BakeryCustomRecordType,
  recordId: string,
  values: Record<string, unknown>,
  defs: BakeryCustomFieldDef[],
): Promise<{ error: string } | null> {
  const normalized: Record<string, string> = {};
  for (const def of defs) {
    const checked = normalizeBakeryCustomValue(def, values[def.key]);
    if ("error" in checked) return { error: checked.error };
    normalized[def.key] = checked.value;
  }
  const extra = Object.keys(values).filter((k) => !defs.some((d) => d.key === k));
  if (extra.length > 0) return { error: `Unknown field “${extra[0]}”` };
  for (const def of defs) {
    if (normalized[def.key] === "") {
      await client.query(
        `DELETE FROM bakery_custom_values
          WHERE tenant_id = $1 AND record_type = $2 AND record_id = $3 AND field_key = $4`,
        [tenantId, recordType, recordId, def.key],
      );
    } else {
      await client.query(
        `INSERT INTO bakery_custom_values (tenant_id, record_type, record_id, field_key, value_text)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, record_type, record_id, field_key)
         DO UPDATE SET value_text = EXCLUDED.value_text, updated_at = now()`,
        [tenantId, recordType, recordId, def.key, normalized[def.key]],
      );
    }
  }
  return null;
}
