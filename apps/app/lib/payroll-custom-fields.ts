// Owner-defined custom employee fields (owner order Dec 8, 2026):
// the owner adds his own fields to the employee form — a label plus a
// type (text / number / date / select with options). Definitions live
// in employee_custom_fields (migration 201); values in
// employee_custom_field_values, one row per employee per field.
// Everything here is pure validation so the routes stay thin and the
// rules are unit-tested without a database.

export const CUSTOM_FIELD_TYPES = ["text", "number", "date", "select"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export interface CustomFieldDef {
  id: string;
  label: string;
  field_type: CustomFieldType;
  options: string[];
  sort_order: number;
}

export interface CustomFieldValue {
  field_id: string;
  label: string;
  value: string;
}

export const CUSTOM_VALUE_MAX_LENGTH = 500;
export const CUSTOM_LABEL_MAX_LENGTH = 60;
export const CUSTOM_OPTIONS_MAX_COUNT = 20;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Parse POST /api/payroll/custom-fields — { label, fieldType, options? }. */
export function parseCustomFieldCreate(
  body: unknown,
): { label: string; fieldType: CustomFieldType; options: string[] } | { error: string } {
  if (!isPlainRecord(body)) return { error: "Invalid JSON body" };
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label || label.length > CUSTOM_LABEL_MAX_LENGTH) {
    return { error: "Field name is required (up to 60 characters)" };
  }
  const fieldType = body.fieldType;
  if (typeof fieldType !== "string" || !(CUSTOM_FIELD_TYPES as readonly string[]).includes(fieldType)) {
    return { error: "Field type must be text, number, date or select" };
  }
  const type = fieldType as CustomFieldType;
  let options: string[] = [];
  if (type === "select") {
    if (!Array.isArray(body.options)) {
      return { error: "A dropdown field needs at least one option" };
    }
    const seen = new Set<string>();
    for (const o of body.options as unknown[]) {
      if (typeof o !== "string") return { error: "Options must be text" };
      const t = o.trim();
      if (!t || t.length > CUSTOM_LABEL_MAX_LENGTH) {
        return { error: "Each option must be 1–60 characters" };
      }
      seen.add(t);
    }
    options = [...seen];
    if (options.length === 0) return { error: "A dropdown field needs at least one option" };
    if (options.length > CUSTOM_OPTIONS_MAX_COUNT) {
      return { error: `At most ${CUSTOM_OPTIONS_MAX_COUNT} options per field` };
    }
  }
  return { label, fieldType: type, options };
}

/** Validate + normalize one custom-field value against its definition.
 *  Returns the stored string, or { error } when the value is invalid.
 *  An empty value means "clear this field" and is always allowed. */
export function validateCustomFieldValue(
  field: Pick<CustomFieldDef, "label" | "field_type" | "options">,
  raw: unknown,
): string | { error: string } {
  if (raw === null || raw === undefined) return "";
  if (typeof raw !== "string") return { error: `"${field.label}" must be text` };
  const value = raw.trim();
  if (value === "") return "";
  if (value.length > CUSTOM_VALUE_MAX_LENGTH) {
    return { error: `"${field.label}" must be at most ${CUSTOM_VALUE_MAX_LENGTH} characters` };
  }
  if (field.field_type === "number" && !/^-?\d+(\.\d+)?$/.test(value)) {
    return { error: `"${field.label}" must be a number` };
  }
  if (field.field_type === "date" && !DATE_RE.test(value)) {
    return { error: `"${field.label}" must be a date (YYYY-MM-DD)` };
  }
  if (field.field_type === "select" && !field.options.includes(value)) {
    return { error: `"${field.label}" must be one of: ${field.options.join(", ")}` };
  }
  return value;
}

/** Parse the customValues object of the employees PUT body —
 *  { [fieldId]: value } — against the tenant's active definitions.
 *  Unknown field ids are refused (never silently stored). */
export function parseCustomValues(
  body: unknown,
  fields: CustomFieldDef[],
): Record<string, string> | { error: string } {
  if (body === null || body === undefined) return {};
  if (!isPlainRecord(body)) return { error: "customValues must be an object of field id to value" };
  const byId = new Map(fields.map((f) => [f.id, f]));
  const out: Record<string, string> = {};
  for (const [fieldId, raw] of Object.entries(body)) {
    const field = byId.get(fieldId);
    if (!field) return { error: "Unknown custom field" };
    const validated = validateCustomFieldValue(field, raw);
    if (typeof validated !== "string") return validated;
    out[fieldId] = validated;
  }
  return out;
}
