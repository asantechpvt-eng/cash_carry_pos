"use client";

// CustomFieldsForm — renders the owner's extra fields for one record
// (163, Karkhana simplify, Nov 2026). Definitions come from
// /api/bakery/settings; values are plain key → text. Renders nothing
// when the record type has no fields defined.
import { Field, inputCls } from "../../components/ui";
import type { BakeryCustomFieldDef } from "@/lib/bakery-custom-fields";

export function CustomFieldsForm({
  defs,
  values,
  onChange,
}: {
  defs: BakeryCustomFieldDef[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  if (defs.length === 0) return null;
  return (
    <div className="space-y-3">
      {defs.map((def) => (
        <Field
          key={def.key}
          label={def.unit ? `${def.label} (${def.unit})` : def.label}
        >
          <input
            className={inputCls}
            type={def.type === "number" ? "number" : "text"}
            step="0.001"
            value={values[def.key] ?? ""}
            onChange={(e) => onChange({ ...values, [def.key]: e.target.value })}
          />
        </Field>
      ))}
    </div>
  );
}
