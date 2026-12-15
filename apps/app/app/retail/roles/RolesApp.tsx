"use client";

// Roles & Access screen (Phase 4, migration 168) — /retail/roles.
// The role × module matrix: one checkbox per role and module.
// Unchecked = that role cannot open that screen (the API refuses
// with 403 too — the sidebar only hides it). The owner row is
// always full access and is not editable. The matrix only takes
// effect while Roles is switched on in System Configuration — with it
// off, everyone keeps the access they have today, and the banner
// says so plainly. Defaults are all allowed, so switching it on
// alone changes nothing.

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { api, apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  RETAIL_MATRIX_ROLE_LABELS,
  retailMatrixRolesForBusinessType,
  retailModulesForBusinessType,
  type RolePermissionRow,
} from "@/lib/retail-roles-core";
import {
  Card,
  ErrorBox,
  PageHeader,
  btnCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface RolesResponse {
  rolesEnabled: boolean;
  permissions: RolePermissionRow[];
}

export default function RolesApp({ embedded = false }: { embedded?: boolean } = {}) {
  const [rolesEnabled, setRolesEnabled] = useState<boolean | null>(null);
  const [permissions, setPermissions] = useState<RolePermissionRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rolesOffDismissed, setRolesOffDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  // No-bakery sweep (Dec 7 2026): the matrix shows only this
  // tenant's modules / roles — a retail tenant never sees a
  // Karkhana column or a Karigar row. Unresolved → retail set
  // (fail closed). Dec 8 2026 branch order: a multi-branch retail
  // tenant DOES see the Branches column (features.multi_branch
  // from /api/me). Dec 8 2026 parent decision A: a retail tenant
  // with the departments feature DOES see the Departments column
  // (features.departments from /api/me).
  const [businessType, setBusinessType] = useState<string | null>(null);
  const [multiBranch, setMultiBranch] = useState(false);
  const [departmentsFeature, setDepartmentsFeature] = useState(false);

  const load = useCallback(async () => {
    try {
      const [d, me] = await Promise.all([
        apiGet<RolesResponse>("/api/retail/roles"),
        apiGet<{ businessType?: string; features?: Record<string, boolean> }>("/api/me").catch(() => null),
      ]);
      setRolesEnabled(d.rolesEnabled);
      setPermissions(d.permissions ?? []);
      if (me?.businessType) setBusinessType(me.businessType);
      setMultiBranch(me?.features?.multi_branch === true);
      setDepartmentsFeature(me?.features?.departments === true);
      setLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch the permission matrix in place.
  useRetailRefresh(() => load());

  const allowed = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const p of permissions) map.set(`${p.role}:${p.module}`, p.allowed);
    return map;
  }, [permissions]);

  function toggle(role: string, module: string) {
    if (role === "owner") return;
    setPermissions((prev) =>
      prev.map((p) =>
        p.role === role && p.module === module ? { ...p, allowed: !p.allowed } : p,
      ),
    );
    setDirty(true);
    setNotice(null);
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await api("/api/retail/roles", {
        method: "PUT",
        body: JSON.stringify({ permissions }),
      });
      setDirty(false);
      const denied = permissions.filter((p) => !p.allowed).length;
      setNotice(
        denied === 0
          ? "Saved — every role can open every screen."
          : `Saved — ${denied} restriction${denied === 1 ? "" : "s"} now in force${rolesEnabled ? "" : " once Roles is switched on in System Configuration"}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  // Roles the owner may restrict, in the order the market lists
  // them: manager first, then the till and floor roles, then the
  // back-office roles. Modules + roles are the business-type sets
  // (no-bakery sweep) — a retail tenant sees retail screens only,
  // and no Karigar row; a bakery keeps its karkhana modules.
  const modules = useMemo(
    () =>
      retailModulesForBusinessType(businessType, {
        multiBranch,
        departments: departmentsFeature,
      }),
    [businessType, multiBranch, departmentsFeature],
  );
  const rows = retailMatrixRolesForBusinessType(businessType).filter(
    (r) => r !== "owner",
  );

  const body = (
    <>

      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {rolesEnabled === false && !rolesOffDismissed && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-sm text-amber-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">
            Roles is switched off — everyone keeps the access they have today, whatever is ticked below. Switch it on in{" "}
            <Link href="/retail/settings" className="font-semibold underline">
              System Configuration
            </Link>{" "}
            to make this matrix apply.
          </span>
          <button type="button" onClick={() => setRolesOffDismissed(true)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}

      <Card title="Role screen access" collapsible summary="Whole-role screen ticks — applies while Roles is on in System Configuration">
        {!loaded ? (
          <p className="text-sm text-muted">Loading roles…</p>
        ) : (
          <form onKeyDown={handleEnterToNextField} onSubmit={onSave}>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Role</th>
                    {modules.map((m) => (
                      <th key={m.key} className={`${thCls} text-center`}>
                        {m.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <tr className={trCls}>
                    <td className={`${tdCls} font-medium`}>
                      {RETAIL_MATRIX_ROLE_LABELS.owner}
                      <span className="block text-xs font-normal text-muted">
                        Always full access
                      </span>
                    </td>
                    {modules.map((m) => (
                      <td key={m.key} className={`${tdCls} text-center text-muted`}>
                        ✓
                      </td>
                    ))}
                  </tr>
                  {rows.map((role) => (
                    <tr key={role} className={trCls}>
                      <td className={`${tdCls} font-medium`}>
                        {RETAIL_MATRIX_ROLE_LABELS[role]}
                      </td>
                      {modules.map((m) => (
                        <td key={m.key} className={`${tdCls} text-center`}>
                          <input
                            type="checkbox"
                            checked={allowed.get(`${role}:${m.key}`) ?? true}
                            onChange={() => toggle(role, m.key)}
                            aria-label={`Allow ${RETAIL_MATRIX_ROLE_LABELS[role]} to open ${m.label}`}
                            className="h-5 w-5 accent-emerald-600"
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button className={btnCls} disabled={busy || !dirty}>
                Save access matrix
              </button>
              {dirty && <span className="text-sm text-muted">Unsaved changes.</span>}
            </div>
          </form>
        )}
      </Card>

      <Card title="How roles usually work">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>
            <strong className="text-ink">Manager / Supervisor</strong> — everything
            except Users and System Configuration.
          </li>
          <li>
            <strong className="text-ink">Cashier</strong> — the counter and day-close
            only; no stock, prices, or settings.
          </li>
          <li>
            <strong className="text-ink">Salesman</strong> — the counter and customers;
            no stock, purchases, or settings.
          </li>
          <li>
            <strong className="text-ink">Stock Keeper</strong> — stock, purchases, and
            transfers only; no counter, no money.
          </li>
          {businessType === "bakery" && (
            <li>
              <strong className="text-ink">Karigar</strong> — production, raw materials, and
              production only.
            </li>
          )}
          <li>
            <strong className="text-ink">Accountant</strong> — reports, ledgers, expenses,
            and day-close; no counter or stock changes.
          </li>
          <li>
            <strong className="text-ink">Purchase Officer</strong> — purchases, suppliers,
            and stock receiving only.
          </li>
        </ul>
      </Card>
    </>
  );
  if (embedded) return body;
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Users"
        subtitle="Who can open what. One tick per role and screen — unticked means that role cannot open that screen at all. The owner always has full access. The matrix only applies while Roles is switched on in System Configuration."
        back="sidebar"
      />
      <div className="retail-scroll space-y-4">{body}</div>
    </div>
  );
}
