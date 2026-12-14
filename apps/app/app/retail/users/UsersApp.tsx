"use client";

// Users screen (owner order, Dec 3 2026) — /retail/users.
// The owner adds users himself, with roles: name, login email,
// password, till PIN, role. The list below manages them — edit
// name/phone, change role, reset PIN, reset password,
// deactivate/reactivate. Passwords and PINs are set-only: the
// fields are always blank and nothing secret is ever shown back.
// Who may do what is the retail staff matrix (lib/retail-users —
// owner anyone; manager anyone except the owner account, Dec 5,
// 2026) enforced by the API; this screen only hides the buttons
// the actor cannot use.

import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { usePagedRows } from "../components/PagedList";
import { api, apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  RETAIL_MATRIX_ROLE_LABELS,
  isRetailMatrixRole,
  retailMatrixRolesForBusinessType,
} from "@/lib/retail-roles-core";
import RolesApp from "../roles/RolesApp";
import {
  PERMISSION_GROUPS,
  RETAIL_PERMISSIONS,
  presetPermissionsForRole,
  roleCanHoldPermission,
} from "@/lib/retail-permissions-core";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface RetailUserRow {
  user_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  staff_code: string | null;
  is_active: boolean;
  branch_id: string | null;
  role_name: string | null;
  branch_name: string | null;
  has_pin: boolean;
  logged_in?: boolean;
  session_source?: string | null;
  permissions: string[];
  permissions_custom: boolean;
}

interface UsersResponse {
  users: RetailUserRow[];
  branches: { id: string; name: string }[];
  myRole: string;
  myUserId: string;
  creatableRoles: { role: string; label: string }[];
  myPermissions: string[];
}

// Client mirror of the server manage matrix (lib/retail-users
// canRetailActorManageMember — Dec 5, 2026: the manager manages
// everyone except the owner account) — only decides which buttons
// render; the API enforces the real gate on every call.

function roleLabel(role: string | null): string {
  if (!role) return "—";
  return isRetailMatrixRole(role) ? RETAIL_MATRIX_ROLE_LABELS[role] : role;
}

type RowAction = "edit" | "role" | "branch" | "pin" | "password" | "permissions" | null;


// Grouped permission tick cards (Dec 9, 2026): plain-English name
// + one-line meaning per tick, search filter, ceiling-locked ticks
// greyed with the reason, ticks the actor does not hold disabled
// (a supervisor can never grant beyond his own).
function PermissionTicks(props: {
  role: string;
  ticks: string[];
  myPermissions: string[];
  isOwner: boolean;
  onChange: (ticks: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  if (props.role === "owner") {
    return (
      <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
        Owner — full access, always. Permissions cannot be restricted.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${inputCls} max-w-xs`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search permissions…"
          aria-label="Search permissions"
        />
        <span className="text-xs text-muted">
          {props.ticks.length} of {RETAIL_PERMISSIONS.length} ticked
        </span>
        <button
          type="button"
          className={btnGhostCls}
          onClick={() => props.onChange(presetPermissionsForRole(props.role))}
        >
          Reset to role preset
        </button>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {PERMISSION_GROUPS.map((group) => {
          const defs = RETAIL_PERMISSIONS.filter(
            (d) =>
              d.group === group.key &&
              (!q ||
                d.label.toLowerCase().includes(q) ||
                d.meaning.toLowerCase().includes(q)),
          );
          if (defs.length === 0) return null;
          return (
            <div key={group.key} className="rounded-xl border border-line p-3">
              <h4 className="mb-2 text-sm font-semibold">{group.label}</h4>
              <div className="space-y-1.5">
                {defs.map((d) => {
                  const ceilingLocked = !roleCanHoldPermission(props.role, d.key);
                  const actorLocked =
                    !props.isOwner && !props.myPermissions.includes(d.key);
                  const locked = ceilingLocked || actorLocked;
                  const ticked = props.ticks.includes(d.key) && !ceilingLocked;
                  return (
                    <label
                      key={d.key}
                      className={`flex items-start gap-2.5 rounded-lg px-2 py-1.5 ${
                        locked ? "opacity-50" : "hover:bg-white/5"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0"
                        checked={ticked}
                        disabled={locked}
                        onChange={(e) =>
                          props.onChange(
                            e.target.checked
                              ? [...props.ticks, d.key]
                              : props.ticks.filter((k) => k !== d.key),
                          )
                        }
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{d.label}</span>
                        <span className="block text-xs text-muted">
                          {ceilingLocked
                            ? "Not available for this role."
                            : actorLocked
                              ? "You do not have this yourself, so you cannot give it."
                              : d.meaning}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function UsersApp() {
  const [users, setUsers] = useState<RetailUserRow[]>([]);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [myRole, setMyRole] = useState<string>("");
  const [myUserId, setMyUserId] = useState<string>("");
  const [creatableRoles, setCreatableRoles] = useState<{ role: string; label: string }[]>([]);
  const [myPermissions, setMyPermissions] = useState<string[]>([]);
  const [addTicks, setAddTicks] = useState<string[]>(presetPermissionsForRole("cashier"));
  const [editTicks, setEditTicks] = useState<string[]>([]);
  // No-bakery sweep (Dec 7 2026): the per-row role list is the
  // business-type set — a retail tenant never sees Karigar here.
  // (The add form uses the server's creatableRoles, filtered the
  // same way.) Unresolved → retail set (fail closed).
  const [businessType, setBusinessType] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matrixBusyUserId, setMatrixBusyUserId] = useState<string | null>(null);

  // Add-user form
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("");
  const [branchId, setBranchId] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");

  // Per-row action panel
  const [actionUserId, setActionUserId] = useState<string | null>(null);
  const [action, setAction] = useState<RowAction>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editBranch, setEditBranch] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const load = useCallback(async () => {
    try {
      const [d, me] = await Promise.all([
        apiGet<UsersResponse>("/api/retail/users"),
        apiGet<{ businessType?: string }>("/api/me").catch(() => null),
      ]);
      setUsers(d.users ?? []);
      setBranches(d.branches ?? []);
      setMyRole(d.myRole ?? "");
      setMyUserId(d.myUserId ?? "");
      setCreatableRoles(d.creatableRoles ?? []);
      setMyPermissions(d.myPermissions ?? []);
      if (me?.businessType) setBusinessType(me.businessType);
      setLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch the users list in place.
  useRetailRefresh(() => load());

  useEffect(() => {
    if (!role && creatableRoles.length > 0) {
      const cashier = creatableRoles.find((r) => r.role === "cashier");
      setRole(cashier ? "cashier" : creatableRoles[0].role);
    }
  }, [creatableRoles, role]);

  const isOwner = myRole === "owner";

  function canManage(u: RetailUserRow): boolean {
    if (isOwner) return true;
    if (myRole === "supervisor") {
      return u.role_name != null && u.role_name !== "owner";
    }
    return false;
  }

  function openAction(u: RetailUserRow, next: RowAction) {
    setError(null);
    setNotice(null);
    if (actionUserId === u.user_id && action === next) {
      setActionUserId(null);
      setAction(null);
      return;
    }
    setActionUserId(u.user_id);
    setAction(next);
    setEditName(u.full_name);
    setEditPhone(u.phone ?? "");
    setEditEmail(u.email ?? "");
    setEditRole(u.role_name ?? "");
    setEditTicks(u.permissions ?? []);
    setEditBranch(u.branch_id ?? branches[0]?.id ?? "");
    setNewPin("");
    setNewPassword("");
  }

  async function run(fn: () => Promise<void>, okMessage: string) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      setNotice(okMessage);
      setActionUserId(null);
      setAction(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/retail/users", {
        method: "POST",
        body: JSON.stringify({
          name,
          email,
          phone: phone || undefined,
          role,
          password,
          pin: pin || undefined,
          branchId: branchId || undefined,
          ...(businessType === "bakery" ? {} : { permissions: addTicks }),
        }),
      });
      setName("");
      setEmail("");
      setPhone("");
      setPassword("");
      setPin("");
    }, "User added — they can log in with their username and password.");
  }

  async function onEditSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: editName, phone: editPhone, email: editEmail }),
      });
    }, "User updated.");
  }

  async function onRoleSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/role`, {
        method: "PUT",
        body: JSON.stringify({ role: editRole }),
      });
    }, "Role changed.");
  }

  async function onPermissionsSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ permissions: editTicks }),
      });
    }, "Permissions saved — they apply from the user's next action.");
  }

  // Access matrix (owner Dec 15, 2026): one row per user —
  // Counter 1, Counter 2, everyone — tick/untick saves at once
  // through the same permissions API the server gates enforce.
  async function onMatrixToggle(u: RetailUserRow, key: string, ticked: boolean) {
    const prev = u.permissions ?? [];
    const next = ticked ? [...prev, key] : prev.filter((k) => k !== key);
    setUsers((rows) =>
      rows.map((r) =>
        r.user_id === u.user_id
          ? { ...r, permissions: next, permissions_custom: true }
          : r,
      ),
    );
    setMatrixBusyUserId(u.user_id);
    setError(null);
    try {
      await api(`/api/retail/users/${u.user_id}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ permissions: next }),
      });
      const def = RETAIL_PERMISSIONS.find((d) => d.key === key);
      setNotice(
        `${def?.label ?? key} ${ticked ? "given to" : "removed from"} ${u.full_name} — applies from their next action.`,
      );
    } catch (err) {
      setUsers((rows) =>
        rows.map((r) => (r.user_id === u.user_id ? { ...r, permissions: prev } : r)),
      );
      setError(err instanceof Error ? err.message : "Permission save failed");
    } finally {
      setMatrixBusyUserId(null);
    }
  }

  async function onBranchSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/branch`, {
        method: "PUT",
        body: JSON.stringify({ branchId: editBranch }),
      });
    }, "Branch changed — the user now works in that branch only.");
  }

  async function onPinSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/pin`, {
        method: "PUT",
        body: JSON.stringify({ pin: newPin }),
      });
    }, "PIN reset — give the new PIN to the user.");
  }

  async function onPasswordSave(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/password`, {
        method: "PUT",
        body: JSON.stringify({ password: newPassword }),
      });
    }, "Password reset — give the new password to the user.");
  }

  async function onForceLogout(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/force-logout`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    }, `${u.full_name} logged out — they can log in again now.`);
  }

  async function onToggleActive(u: RetailUserRow) {
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}/active`, {
        method: "PUT",
        body: JSON.stringify({ isActive: !u.is_active }),
      });
    }, u.is_active ? "User deactivated — they can no longer log in." : "User reactivated.");
  }

  const rowsPaging = usePagedRows(users ?? []);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Users"
        subtitle="One place for users and security: add a new user, reset username / password / PIN, see who is logged in, and tick each person's access in the matrix below — Counter 1, Counter 2, everyone."
        back="sidebar"
      />
      <div className="retail-scroll space-y-4">
        <ErrorBox error={error} />
        {notice && (
          <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
            {notice}
          </p>
        )}

        <Card title="Add user" collapsible summary="New counter or staff login">
          <form onSubmit={onAdd} onKeyDown={handleEnterToNextField} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Full name">
              <input
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ali Raza"
                required
              />
            </Field>
            <Field label="Username" hint="Plain username works — no @ needed. Email also works.">
              <input
                className={inputCls}
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="e.g. counter1"
                required
              />
            </Field>
            <Field label="Phone (optional)">
              <input
                className={inputCls}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 0300 1234567"
              />
            </Field>
            <Field label="Role">
              <select
                className={selectCls}
                value={role}
                onChange={(e) => {
                  setRole(e.target.value);
                  setAddTicks(presetPermissionsForRole(e.target.value));
                }}
                required
              >
                {creatableRoles.map((r) => (
                  <option key={r.role} value={r.role}>
                    {r.label}
                  </option>
                ))}
              </select>
            </Field>
            {branches.length > 1 && (
              <Field label="Branch">
                <select
                  className={selectCls}
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                >
                  <option value="">{branches[0]?.name ?? "Main branch"}</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Password" hint="At least 4 characters.">
              <input
                className={inputCls}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </Field>
            <Field label="Till PIN (optional)" hint="4–6 digits. Needed for till approvals.">
              <input
                className={inputCls}
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                autoComplete="new-password"
              />
            </Field>
            <div className="flex items-end">
              <button className={btnCls} disabled={busy}>
                Add user
              </button>
            </div>
          </form>
          {businessType !== "bakery" && (
            <div className="mt-4 border-t border-line pt-4">
              <h3 className="mb-1 text-sm font-semibold">Permissions for this user</h3>
              <p className="mb-3 text-xs text-muted">
                The role preset is ticked for you — tick or untick anything
                before adding. Only ticked work will open for this user.
              </p>
              <PermissionTicks
                role={role}
                ticks={addTicks}
                myPermissions={myPermissions}
                isOwner={isOwner}
                onChange={setAddTicks}
              />
            </div>
          )}
        </Card>

        <Card title="Shop users">
          {!loaded ? (
            <p className="text-sm text-muted">Loading users…</p>
          ) : users.length === 0 ? (
            <EmptyNote>No users yet — add the first one above.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Name</th>
                    <th className={thCls}>Username</th>
                    <th className={thCls}>Role</th>
                    <th className={thCls}>Branch</th>
                    <th className={thCls}>PIN</th>
                    <th className={thCls}>Permissions</th>
                    <th className={thCls}>Status</th>
                    <th className={`${thCls} text-right`}>Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rowsPaging.paged.map((u) => {
                    const manage = canManage(u);
                    const isMe = u.user_id === myUserId;
                    const open = actionUserId === u.user_id;
                    return (
                      <Fragment key={u.user_id}>
                        <tr className={trCls}>
                          <td className={`${tdCls} font-medium`}>
                            {u.full_name}
                            {isMe && (
                              <span className="ml-2 text-xs font-normal text-muted">(you)</span>
                            )}
                            {u.staff_code && (
                              <span className="block text-xs font-normal text-muted">
                                Code {u.staff_code}
                              </span>
                            )}
                          </td>
                          <td className={tdCls}>{u.email}</td>
                          <td className={tdCls}>{roleLabel(u.role_name)}</td>
                          <td className={tdCls}>{u.branch_name ?? "—"}</td>
                          <td className={tdCls}>{u.has_pin ? "Set" : "Not set"}</td>
                          <td className={tdCls}>
                            {u.role_name === "owner"
                              ? "Full access"
                              : `${u.permissions?.length ?? 0} ticked`}
                            {u.role_name !== "owner" && (
                              <span className="block text-xs text-muted">
                                {u.permissions_custom ? "Custom ticks" : "Role access"}
                              </span>
                            )}
                          </td>
                          <td className={tdCls}>
                            {u.is_active ? (
                              <Pill tone="green">Active</Pill>
                            ) : (
                              <Pill tone="red">Inactive</Pill>
                            )}
                            {u.logged_in && (
                              <span className="block text-xs text-muted">
                                Logged in{u.session_source === "offline" ? " (offline POS)" : ""}
                              </span>
                            )}
                          </td>
                          <td className={`${tdCls} text-right`}>
                            {manage ? (
                              <div className="flex flex-wrap justify-end gap-1.5">
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  disabled={busy}
                                  onClick={() => openAction(u, "edit")}
                                >
                                  Edit
                                </button>
                                {(isOwner || myRole === "supervisor") && !isMe && (
                                  <button
                                    type="button"
                                    className={btnGhostCls}
                                    disabled={busy}
                                    onClick={() => openAction(u, "role")}
                                  >
                                    Role
                                  </button>
                                )}
                                {isOwner && !isMe && u.role_name !== "owner" && branches.length > 1 && (
                                  <button
                                    type="button"
                                    className={btnGhostCls}
                                    disabled={busy}
                                    onClick={() => openAction(u, "branch")}
                                  >
                                    Branch
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  disabled={busy}
                                  onClick={() => openAction(u, "pin")}
                                >
                                  Reset PIN
                                </button>
                                <button
                                  type="button"
                                  className={btnGhostCls}
                                  disabled={busy}
                                  onClick={() => openAction(u, "password")}
                                >
                                  Reset password
                                </button>
                                {isOwner && !isMe && u.logged_in && (
                                  <button
                                    type="button"
                                    className={btnDangerCls}
                                    disabled={busy}
                                    onClick={() => void onForceLogout(u)}
                                  >
                                    Force logout
                                  </button>
                                )}
                                {!isMe && (
                                  <button
                                    type="button"
                                    className={u.is_active ? btnDangerCls : btnGhostCls}
                                    disabled={busy}
                                    onClick={() => void onToggleActive(u)}
                                  >
                                    {u.is_active ? "Deactivate" : "Reactivate"}
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-muted">—</span>
                            )}
                          </td>
                        </tr>
                        {open && action === "edit" && (
                          <tr key={`${u.user_id}-edit`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <div className="flex flex-wrap items-end gap-3">
                                <Field label="Full name">
                                  <input
                                    className={inputCls}
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                  />
                                </Field>
                                <Field label="Username" hint="Plain username works — no @ needed.">
                                  <input
                                    className={inputCls}
                                    value={editEmail}
                                    onChange={(e) => setEditEmail(e.target.value)}
                                  />
                                </Field>
                                <Field label="Phone">
                                  <input
                                    className={inputCls}
                                    value={editPhone}
                                    onChange={(e) => setEditPhone(e.target.value)}
                                  />
                                </Field>
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy}
                                  onClick={() => void onEditSave(u)}
                                >
                                  Save
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {open && action === "role" && (
                          <tr key={`${u.user_id}-role`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <div className="flex flex-wrap items-end gap-3">
                                <Field label="New role">
                                  <select
                                    className={selectCls}
                                    value={editRole}
                                    onChange={(e) => setEditRole(e.target.value)}
                                  >
                                    {retailMatrixRolesForBusinessType(businessType).filter(
                                      (r) => isOwner || r !== "owner",
                                    ).map((r) => (
                                      <option key={r} value={r}>
                                        {RETAIL_MATRIX_ROLE_LABELS[r]}
                                      </option>
                                    ))}
                                  </select>
                                </Field>
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy}
                                  onClick={() => void onRoleSave(u)}
                                >
                                  Change role
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {open && action === "branch" && (
                          <tr key={`${u.user_id}-branch`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <div className="flex flex-wrap items-end gap-3">
                                <Field label="Branch" hint="Staff work in their own branch only. Only the owner can change it.">
                                  <select
                                    className={selectCls}
                                    value={editBranch}
                                    onChange={(e) => setEditBranch(e.target.value)}
                                  >
                                    {branches.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        {b.name}
                                      </option>
                                    ))}
                                  </select>
                                </Field>
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy || !editBranch}
                                  onClick={() => void onBranchSave(u)}
                                >
                                  Change branch
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {open && action === "permissions" && (
                          <tr key={`${u.user_id}-permissions`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <p className="mb-3 text-xs text-muted">
                                {u.permissions_custom
                                  ? "Custom ticks are saved for this user."
                                  : "This user is on role access (as before) — saving ticks makes them custom."}{" "}
                                Unticked work will not open for {u.full_name}, on screen or by direct link.
                              </p>
                              <PermissionTicks
                                role={u.role_name ?? ""}
                                ticks={editTicks}
                                myPermissions={myPermissions}
                                isOwner={isOwner}
                                onChange={setEditTicks}
                              />
                              <div className="mt-3">
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy}
                                  onClick={() => void onPermissionsSave(u)}
                                >
                                  Save permissions
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {open && action === "pin" && (
                          <tr key={`${u.user_id}-pin`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <div className="flex flex-wrap items-end gap-3">
                                <Field label="New PIN" hint="4–6 digits.">
                                  <input
                                    className={inputCls}
                                    type="password"
                                    inputMode="numeric"
                                    value={newPin}
                                    onChange={(e) => setNewPin(e.target.value)}
                                    autoComplete="new-password"
                                  />
                                </Field>
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy}
                                  onClick={() => void onPinSave(u)}
                                >
                                  Reset PIN
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {open && action === "password" && (
                          <tr key={`${u.user_id}-password`} className={trCls}>
                            <td className={tdCls} colSpan={8}>
                              <div className="flex flex-wrap items-end gap-3">
                                <Field label="New password" hint="At least 4 characters.">
                                  <input
                                    className={inputCls}
                                    type="password"
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    autoComplete="new-password"
                                  />
                                </Field>
                                <button
                                  type="button"
                                  className={btnCls}
                                  disabled={busy}
                                  onClick={() => void onPasswordSave(u)}
                                >
                                  Reset password
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              {rowsPaging.pager}
              </table>
            </div>
          )}
        </Card>

        {businessType !== "bakery" && (
          <Card
            title="Access matrix"
            summary="Tick what each person may do — saves at once"
          >
            <p className="mb-3 text-sm text-muted">
              One row per user, one tick per permission. Tick Reports for
              Counter 1 and Reports opens for them; untick it and Reports
              is blocked — on screen and by direct link. The owner always
              has full access and cannot be restricted.
            </p>
            {!loaded ? (
              <p className="text-sm text-muted">Loading users…</p>
            ) : (
              <div className={`${tableWrapCls} overflow-x-auto`}>
                <table className="text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={`${thCls} sticky left-0 z-10 bg-surface`} rowSpan={2}>
                        User
                      </th>
                      {PERMISSION_GROUPS.map((g) => (
                        <th
                          key={g.key}
                          className={`${thCls} border-l border-line text-center`}
                          colSpan={RETAIL_PERMISSIONS.filter((d) => d.group === g.key).length}
                        >
                          {g.label}
                        </th>
                      ))}
                    </tr>
                    <tr>
                      {RETAIL_PERMISSIONS.map((d) => (
                        <th
                          key={d.key}
                          className={`${thCls} w-[76px] min-w-[76px] text-center align-bottom text-xs leading-tight`}
                          title={d.meaning}
                        >
                          {d.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {users.map((u) => {
                      const manage = canManage(u) && u.user_id !== myUserId;
                      return (
                        <tr key={u.user_id} className={trCls}>
                          <td className={`${tdCls} sticky left-0 z-10 min-w-[180px] bg-surface font-medium`}>
                            {u.full_name}
                            <span className="block text-xs font-normal text-muted">
                              {roleLabel(u.role_name)}
                              {u.logged_in ? " · Logged in" : ""}
                              {!u.is_active ? " · Inactive" : ""}
                            </span>
                          </td>
                          {RETAIL_PERMISSIONS.map((d) => {
                            if (u.role_name === "owner") {
                              return (
                                <td key={d.key} className={`${tdCls} text-center text-muted`}>
                                  ✓
                                </td>
                              );
                            }
                            const ceilingLocked = !roleCanHoldPermission(u.role_name, d.key);
                            const actorLocked = !isOwner && !myPermissions.includes(d.key);
                            const locked = ceilingLocked || actorLocked || !manage;
                            const ticked =
                              (u.permissions ?? []).includes(d.key) && !ceilingLocked;
                            return (
                              <td key={d.key} className={`${tdCls} text-center`}>
                                <input
                                  type="checkbox"
                                  checked={ticked}
                                  disabled={locked || matrixBusyUserId === u.user_id}
                                  onChange={(e) =>
                                    void onMatrixToggle(u, d.key, e.target.checked)
                                  }
                                  aria-label={`${d.label} for ${u.full_name}`}
                                  title={
                                    ceilingLocked
                                      ? "Not available for this role."
                                      : actorLocked
                                        ? "You do not have this yourself, so you cannot give it."
                                        : d.meaning
                                  }
                                  className="h-5 w-5 accent-emerald-600 disabled:opacity-40"
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {isOwner && <RolesApp embedded />}

        <Card title="Roles in short">
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              <strong className="text-ink">Owner</strong> — full access, always.
            </li>
            <li>
              <strong className="text-ink">Manager / Supervisor</strong> — runs the shop;
              can add cashier and purchase officer users.
            </li>
            <li>
              <strong className="text-ink">Cashier / Salesman</strong> — the counter.
            </li>
            <li>
              <strong className="text-ink">Stock Keeper</strong> — stock and transfers.
            </li>
            <li>
              <strong className="text-ink">Purchase Officer</strong> — purchases and stock
              receiving.
            </li>
            <li>
              <strong className="text-ink">Accountant</strong> — reports, ledgers, expenses.
            </li>
            {businessType === "bakery" && (
              <li>
                <strong className="text-ink">Karigar</strong> — karkhana and production.
              </li>
            )}
          </ul>
          <p className="mt-3 text-sm text-muted">
            The access matrix above decides each person's work — one tick per user and permission, all on this one tab.
          </p>
        </Card>
      </div>
    </div>
  );
}
