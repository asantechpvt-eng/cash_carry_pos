"use client";

// Karkhana Settings (163, Karkhana simplify, Nov 2026) — the owner
// adds / renames / removes extra fields on raw materials, recipes
// and production orders, and changes a number field's unit, without
// code. Definitions are stored in tenant_settings; the fields then
// appear on the matching forms (Karkhana page edits, recipe form).
// Full access for now (owner decision, Nov 2026): no role gate —
// roles are decided later.
import { useCallback, useEffect, useState } from "react";
import { api, apiGet } from "@/lib/client";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
} from "../../components/ui";
import {
  BAKERY_CUSTOM_RECORD_TYPES,
  emptyBakeryCustomFields,
  type BakeryCustomFields,
  type BakeryCustomFieldDef,
  type BakeryCustomRecordType,
} from "@/lib/bakery-custom-fields";

function keyFromLabel(label: string): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
  return base || "field";
}

export default function KarkhanaSettingsApp() {
  const [fields, setFields] = useState<BakeryCustomFields>(emptyBakeryCustomFields());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<
    Record<BakeryCustomRecordType, { label: string; type: "text" | "number"; unit: string }>
  >({
    raw_material: { label: "", type: "text", unit: "" },
    recipe: { label: "", type: "text", unit: "" },
    production_order: { label: "", type: "text", unit: "" },
    // 169 — departments ARE the sections, and demands are raised per
    // department: both get the same owner-custom fields as the rest.
    department: { label: "", type: "text", unit: "" },
    demand: { label: "", type: "text", unit: "" },
  });

  const load = useCallback(async () => {
    try {
      const data = await apiGet<{ fields: BakeryCustomFields }>("/api/bakery/settings");
      setFields(data.fields ?? emptyBakeryCustomFields());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load karkhana settings");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function setDraft(
    type: BakeryCustomRecordType,
    patch: Partial<{ label: string; type: "text" | "number"; unit: string }>,
  ) {
    setDrafts((d) => ({ ...d, [type]: { ...d[type], ...patch } }));
  }

  function addField(type: BakeryCustomRecordType) {
    const draft = drafts[type];
    const label = draft.label.trim();
    if (!label) {
      setError("Give the new field a name first");
      return;
    }
    let key = keyFromLabel(label);
    const taken = new Set(fields[type].map((f) => f.key));
    if (taken.has(key)) {
      let i = 2;
      while (taken.has(`${key}_${i}`)) i += 1;
      key = `${key}_${i}`;
    }
    const def: BakeryCustomFieldDef =
      draft.type === "number" && draft.unit.trim()
        ? { key, label, type: "number", unit: draft.unit.trim() }
        : { key, label, type: draft.type };
    setFields((f) => ({ ...f, [type]: [...f[type], def] }));
    setDraft(type, { label: "", unit: "" });
    setError(null);
    setNotice(null);
  }

  function renameField(type: BakeryCustomRecordType, key: string, label: string) {
    setFields((f) => ({
      ...f,
      [type]: f[type].map((d) => (d.key === key ? { ...d, label } : d)),
    }));
  }

  function changeUnit(type: BakeryCustomRecordType, key: string, unit: string) {
    setFields((f) => ({
      ...f,
      [type]: f[type].map((d) => {
        if (d.key !== key) return d;
        const next = { ...d };
        if (unit.trim()) next.unit = unit.trim();
        else delete next.unit;
        return next;
      }),
    }));
  }

  function removeField(type: BakeryCustomRecordType, key: string) {
    setFields((f) => ({ ...f, [type]: f[type].filter((d) => d.key !== key) }));
    setNotice(null);
  }

  async function save() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const data = await api<{ fields: BakeryCustomFields }>("/api/bakery/settings", {
        method: "PATCH",
        body: JSON.stringify({ fields }),
      });
      setFields(data.fields);
      setNotice("Karkhana settings saved — the fields now appear on the matching forms");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save settings");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Karkhana Settings"
        subtitle="Extra fields for karkhana records — add a field, rename it, or change its unit. The fields appear on the matching forms."
        back={{ href: "/bakery/karkhana", label: "Karkhana" }}
        actions={
          <a href="/bakery/karkhana" className={btnGhostCls}>
            Back to Karkhana
          </a>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />
      {notice ? <p style={{ color: "var(--success, green)" }}>{notice}</p> : null}
      {!loaded ? (
        <EmptyNote>Loading settings…</EmptyNote>
      ) : (
        <>
          {BAKERY_CUSTOM_RECORD_TYPES.map(({ type, label }) => (
            <Card key={type} title={`${label} fields`}>
              {fields[type].length === 0 ? (
                <EmptyNote>No extra fields yet — add one below.</EmptyNote>
              ) : (
                <div className="space-y-3">
                  {fields[type].map((def) => (
                    <div key={def.key} className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
                      <Field label="Field name">
                        <input
                          className={inputCls}
                          type="text"
                          value={def.label}
                          onChange={(e) => renameField(type, def.key, e.target.value)}
                          style={{ maxWidth: 220 }}
                        />
                      </Field>
                      <Field label="Type">
                        <input className={inputCls} type="text" value={def.type} disabled style={{ maxWidth: 100 }} />
                      </Field>
                      {def.type === "number" && (
                        <Field label="Unit">
                          <input
                            className={inputCls}
                            type="text"
                            placeholder="e.g. kg"
                            value={def.unit ?? ""}
                            onChange={(e) => changeUnit(type, def.key, e.target.value)}
                            style={{ maxWidth: 120 }}
                          />
                        </Field>
                      )}
                      <button
                        type="button"
                        className={btnDangerCls}
                        onClick={() => removeField(type, def.key)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-4 flex flex-wrap items-end gap-2 border-t pt-4">
                <Field label="New field name">
                  <input
                    className={inputCls}
                    type="text"
                    placeholder="e.g. Supplier"
                    value={drafts[type].label}
                    onChange={(e) => setDraft(type, { label: e.target.value })}
                    style={{ maxWidth: 220 }}
                  />
                </Field>
                <Field label="Type">
                  <select
                    className={selectCls}
                    value={drafts[type].type}
                    onChange={(e) =>
                      setDraft(type, { type: e.target.value as "text" | "number" })
                    }
                  >
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                  </select>
                </Field>
                {drafts[type].type === "number" && (
                  <Field label="Unit">
                    <input
                      className={inputCls}
                      type="text"
                      placeholder="e.g. kg"
                      value={drafts[type].unit}
                      onChange={(e) => setDraft(type, { unit: e.target.value })}
                      style={{ maxWidth: 120 }}
                    />
                  </Field>
                )}
                <button type="button" className={btnGhostCls} onClick={() => addField(type)}>
                  Add field
                </button>
              </div>
            </Card>
          ))}
          <div>
            <button type="button" className={btnCls} disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save settings"}
            </button>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
