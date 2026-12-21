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
import { tillLabel } from "@/lib/retail-device-counter";
import {
  PERMISSION_GROUPS,
  PERMISSION_TABS,
  RETAIL_PERMISSIONS,
  applyTabTicks,
  permissionDef,
  presetPermissionsForRole,
  roleCanHoldPermission,
  tabMainOn,
  tabShowsInSidebar,
  tabTickedInner,
  tabsSharingTick,
  type PermissionTab,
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
  till_counter_no?: number | null;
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
  const [addTicks, setAddTicks] = useState<string[]>(presetPermissionsForRole("counter"));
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
  // Permission breakdown (owner Dec 15, 2026): select a user row,
  // then click a tab name (column header or cell) to open that
  // tab's inner options popup for the selected user.
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [tabPopup, setTabPopup] = useState<{
    userId: string;
    tab: PermissionTab;
    draftInner: string[];
    search: string;
    step: "ticks" | "summary";
  } | null>(null);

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
      const counter = creatableRoles.find((r) => r.role === "counter");
      setRole(counter ? "counter" : creatableRoles[0].role);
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

  async function run(
    fn: () => Promise<void>,
    okMessage: string | (() => string),
  ) {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      setNotice(typeof okMessage === "function" ? okMessage() : okMessage);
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
    let message =
      "User added — they can log in with their username and password.";
    await run(async () => {
      const created = await api<{
        user?: {
          till_label?: string | null;
          till_warning?: string | null;
        };
      }>("/api/retail/users", {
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
      // Say exactly which counter this user is (Counter 3, 4,
      // ...), and warn plainly when the name asked for a seat
      // another user already holds — never a silent mix.
      if (created.user?.till_label) {
        message = `User added as ${created.user.till_label} — their session, drawer and accounts are separate from every other counter. They can log in with their username and password.`;
      }
      if (created.user?.till_warning) {
        message = `${message} ${created.user.till_warning}`;
      }
      setName("");
      setEmail("");
      setPhone("");
      setPassword("");
      setPin("");
    }, () => message);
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

  // Permission breakdown matrix (owner Dec 15, 2026): columns are
  // the main tab names. Select a user, click a tab name, tick the
  // inner options in the popup, review the summary, then save.
  // Main tick ON = tab in that user's sidebar with only ticked
  // inner work; main tick OFF = tab not in the sidebar at all.
  function openTabPopup(u: RetailUserRow, tab: PermissionTab) {
    if (u.role_name === "owner") return;
    setSelectedUserId(u.user_id);
    setError(null);
    setTabPopup({
      userId: u.user_id,
      tab,
      draftInner: tabTickedInner(tab, u.permissions ?? []),
      search: "",
      step: "ticks",
    });
  }

  async function saveTabPopup() {
    if (!tabPopup) return;
    const u = users.find((r) => r.user_id === tabPopup.userId);
    if (!u) return;
    const prev = u.permissions ?? [];
    const next = applyTabTicks(prev, tabPopup.tab, tabPopup.draftInner);
    setMatrixBusyUserId(u.user_id);
    setError(null);
    try {
      await api(`/api/retail/users/${u.user_id}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ permissions: next }),
      });
      setUsers((rows) =>
        rows.map((r) =>
          r.user_id === u.user_id
            ? { ...r, permissions: next, permissions_custom: true }
            : r,
        ),
      );
      setNotice(
        `${tabPopup.tab.label} access saved for ${u.full_name} — applies from their next action.`,
      );
      setTabPopup(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Permission save failed");
    } finally {
      setMatrixBusyUserId(null);
    }
  }

  // Main tick in a cell: turning OFF clears the tab's inner ticks
  // (summary first, in the popup); turning ON opens the popup so
  // the owner picks the inner options.
  function onMainTick(u: RetailUserRow, tab: PermissionTab, on: boolean) {
    if (on) {
      openTabPopup(u, tab);
      return;
    }
    setSelectedUserId(u.user_id);
    setTabPopup({
      userId: u.user_id,
      tab,
      draftInner: [],
      search: "",
      step: "summary",
    });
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

  async function onDeleteUser(u: RetailUserRow) {
    const ok = window.confirm(
      `Delete ${u.full_name}?\n\nLogin will be disabled. Sales, ledger and all history will be preserved — no history will be deleted.`,
    );
    if (!ok) return;
    await run(async () => {
      await api(`/api/retail/users/${u.user_id}`, { method: "DELETE" });
    }, `${u.full_name} deleted — login disabled, history preserved.`);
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
        subtitle="One place for users and security: add a new user, reset username / password / PIN, see who is logged in, and tick each person's access in the matrix below — Counter 1, Counter 2, Counter 3, everyone. Each counter user gets their own separate till and accounts."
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
                    <th className={thCls}>Till</th>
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
                          <td className={tdCls}>
                            {u.till_counter_no != null ? (
                              <span className="inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-extrabold text-amber-600 ring-1 ring-amber-500/30">
                                {tillLabel(u.till_counter_no)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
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
                                {isOwner && !isMe && (
                                  <button
                                    type="button"
                                    className={btnDangerCls}
                                    disabled={busy}
                                    onClick={() => void onDeleteUser(u)}
                                    title="Delete this user — login disabled, history preserved"
                                  >
                                    Delete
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
                            <td className={tdCls} colSpan={9}>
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
                            <td className={tdCls} colSpan={9}>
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
                            <td className={tdCls} colSpan={9}>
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
                            <td className={tdCls} colSpan={9}>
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
                            <td className={tdCls} colSpan={9}>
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
                            <td className={tdCls} colSpan={9}>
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
            summary="Select a user, click a tab name, tick its inner options"
          >
            <p className="mb-3 text-sm text-muted">
              Columns are the main tabs. Select a user row, then click a
              tab name — its inner options open in a popup. Ticked inner
              option = that work opens; unticked = blocked, on screen and
              by direct link. Main tick ON = the tab shows in that
              user&apos;s sidebar; main tick OFF = the tab does not show
              at all. The owner always has full access.
            </p>
            {!loaded ? (
              <p className="text-sm text-muted">Loading users…</p>
            ) : (
              <div className={`${tableWrapCls} overflow-x-auto`}>
                <table className="text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={`${thCls} sticky left-0 z-10 bg-panel`}>
                        User
                      </th>
                      {PERMISSION_TABS.map((tab) => (
                        <th
                          key={tab.key}
                          className={`${thCls} w-[92px] min-w-[92px] text-center align-bottom text-xs leading-tight`}
                        >
                          <button
                            type="button"
                            className="font-semibold text-emerald-700 underline decoration-dotted underline-offset-2 hover:text-emerald-600"
                            title={`Open ${tab.label} inner options for the selected user`}
                            onClick={() => {
                              const sel =
                                users.find(
                                  (r) =>
                                    r.user_id === selectedUserId &&
                                    r.role_name !== "owner",
                                ) ??
                                users.find((r) => r.role_name !== "owner");
                              if (sel) openTabPopup(sel, tab);
                            }}
                          >
                            {tab.label}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {users.map((u) => {
                      const manage = canManage(u) && u.user_id !== myUserId;
                      const selected = selectedUserId === u.user_id;
                      return (
                        <tr
                          key={u.user_id}
                          className={`${trCls} cursor-pointer ${selected ? "bg-emerald-500/10" : ""}`}
                          onClick={() => setSelectedUserId(u.user_id)}
                        >
                          <td className={`${tdCls} sticky left-0 z-10 min-w-[180px] bg-panel font-medium`}>
                            {u.full_name}
                            {selected && (
                              <span className="ml-2 text-xs font-semibold text-emerald-700">
                                Selected
                              </span>
                            )}
                            <span className="block text-xs font-normal text-muted">
                              {roleLabel(u.role_name)}
                              {u.logged_in ? " · Logged in" : ""}
                              {!u.is_active ? " · Inactive" : ""}
                            </span>
                          </td>
                          {PERMISSION_TABS.map((tab) => {
                            if (u.role_name === "owner") {
                              return (
                                <td key={tab.key} className={`${tdCls} text-center text-muted`}>
                                  ✓
                                </td>
                              );
                            }
                            const tickedInner = tabTickedInner(tab, u.permissions ?? []);
                            const mainOn = tabMainOn(tab, u.permissions ?? []);
                            return (
                              <td key={tab.key} className={`${tdCls} text-center`}>
                                <div className="flex flex-col items-center gap-0.5">
                                  <input
                                    type="checkbox"
                                    checked={mainOn}
                                    disabled={!manage || matrixBusyUserId === u.user_id}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => onMainTick(u, tab, e.target.checked)}
                                    aria-label={`${tab.label} main tick for ${u.full_name}`}
                                    title={
                                      mainOn
                                        ? `${tab.label} shows in ${u.full_name}'s sidebar. Untick to remove the tab.`
                                        : `${tab.label} does not show for ${u.full_name}. Tick to choose inner options.`
                                    }
                                    className="h-5 w-5 accent-emerald-600 disabled:opacity-40"
                                  />
                                  <button
                                    type="button"
                                    disabled={!manage}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openTabPopup(u, tab);
                                    }}
                                    className="text-[11px] font-medium text-muted underline decoration-dotted underline-offset-2 hover:text-emerald-700 disabled:opacity-40"
                                    title={`Open ${tab.label} inner options for ${u.full_name}`}
                                  >
                                    {tickedInner.length}/{tab.inner.length}
                                  </button>
                                </div>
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

        {tabPopup && (() => {
          const u = users.find((r) => r.user_id === tabPopup.userId);
          if (!u) return null;
          const tab = tabPopup.tab;
          const q = tabPopup.search.trim().toLowerCase();
          const defs = tab.inner
            .map((k) => permissionDef(k))
            .filter((d): d is NonNullable<typeof d> => !!d)
            .filter(
              (d) =>
                !q ||
                d.label.toLowerCase().includes(q) ||
                d.meaning.toLowerCase().includes(q),
            );
          const available = tab.inner.filter(
            (k) =>
              roleCanHoldPermission(u.role_name, k) &&
              (isOwner || myPermissions.includes(k)),
          );
          const before = tabTickedInner(tab, u.permissions ?? []);
          const given = tabPopup.draftInner.filter((k) => !before.includes(k));
          const removed = before.filter((k) => !tabPopup.draftInner.includes(k));
          const labelOf = (k: string) => permissionDef(k)?.label ?? k;
          return (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
              role="dialog"
              aria-modal="true"
              aria-label={`${tab.label} permissions for ${u.full_name}`}
              onClick={() => setTabPopup(null)}
            >
              <div
                className="flex max-h-[94vh] w-[96vw] max-w-6xl flex-col rounded-2xl bg-panel p-3 shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-0.5 flex items-start justify-between gap-3">
                  <h3 className="text-sm font-bold">
                    {tab.label} — {u.full_name}
                  </h3>
                  <button
                    type="button"
                    className={btnGhostCls}
                    onClick={() => setTabPopup(null)}
                    aria-label="Close"
                  >
                    ✕
                  </button>
                </div>
                <p className="mb-2 text-[11px] leading-tight text-muted">
                  Ticked = access, unticked = no access.{" "}
                  {tabShowsInSidebar(tab, tabPopup.draftInner)
                    ? `${tab.label} will show in ${u.full_name}'s sidebar with only the ticked work open.`
                    : `${tab.label} will not show in ${u.full_name}'s sidebar.`}
                </p>
                {tabPopup.step === "ticks" ? (
                  <>
                    <div className="mb-2 flex flex-wrap items-center gap-1.5">
                      <input
                        className={`${inputCls} h-8 max-w-[220px] py-1 text-xs`}
                        value={tabPopup.search}
                        onChange={(e) =>
                          setTabPopup({ ...tabPopup, search: e.target.value })
                        }
                        placeholder="Search…"
                        aria-label="Search inner options"
                      />
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() =>
                          setTabPopup({
                            ...tabPopup,
                            draftInner: [
                              ...new Set([
                                ...tabPopup.draftInner,
                                ...defs.map((d) => d.key).filter((k) => available.includes(k)),
                              ]),
                            ],
                          })
                        }
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() =>
                          setTabPopup({
                            ...tabPopup,
                            draftInner: tabPopup.draftInner.filter(
                              (k) =>
                                !defs.some((d) => d.key === k) ||
                                (!isOwner && !myPermissions.includes(k)),
                            ),
                          })
                        }
                      >
                        Clear All
                      </button>
                      <span className="text-xs text-muted">
                        {tabPopup.draftInner.filter((k) => roleCanHoldPermission(u.role_name, k)).length} of {tab.inner.filter((k) => roleCanHoldPermission(u.role_name, k)).length} ticked
                      </span>
                    </div>
                    <div className="grid min-h-0 grid-cols-2 gap-1 overflow-y-auto pr-0.5 md:grid-cols-3 xl:grid-cols-4">
                      {defs.map((d) => {
                        const ceilingLocked = !roleCanHoldPermission(u.role_name, d.key);
                        const actorLocked = !isOwner && !myPermissions.includes(d.key);
                        const locked = ceilingLocked || actorLocked;
                        const ticked = tabPopup.draftInner.includes(d.key) && !ceilingLocked;
                        const shared = tabsSharingTick(d.key, tab.key);
                        return (
                          <label
                            key={d.key}
                            className={`flex items-center gap-1.5 rounded-md border border-line px-2 py-1 ${
                              locked ? "opacity-50" : "hover:bg-white/5"
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="h-4 w-4 shrink-0 accent-emerald-600"
                              checked={ticked}
                              disabled={locked}
                              onChange={(e) =>
                                setTabPopup({
                                  ...tabPopup,
                                  draftInner: e.target.checked
                                    ? [...tabPopup.draftInner, d.key]
                                    : tabPopup.draftInner.filter((k) => k !== d.key),
                                })
                              }
                            />
                            <span className="min-w-0 text-xs font-medium leading-tight">
                              {d.label}
                              {shared.length > 0 && (
                                <span className="block text-[10px] font-normal text-muted">
                                  Also in: {shared.join(", ")}
                                </span>
                              )}
                            </span>
                          </label>
                        );
                      })}
                      {defs.length === 0 && (
                        <p className="text-sm text-muted">No inner option matches your search.</p>
                      )}
                    </div>
                    <div className="mt-2.5 flex justify-end gap-2">
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => setTabPopup(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => setTabPopup({ ...tabPopup, step: "summary" })}
                      >
                        Review &amp; Save
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="max-h-[62vh] space-y-1.5 overflow-y-auto rounded-xl border border-line p-3 text-xs leading-snug">
                      <p className="font-semibold">Save summary</p>
                      <p>
                        {tab.label} for {u.full_name}:{" "}
                        {tabShowsInSidebar(tab, tabPopup.draftInner)
                          ? `main tick ON — tab will show in the sidebar. ${tabPopup.draftInner.length} inner option(s) ticked: ${tabPopup.draftInner.map(labelOf).join(", ")}.`
                          : `main tick OFF — tab will not show in the sidebar.${tabPopup.draftInner.length > 0 ? ` ${tabPopup.draftInner.length} inner option(s) still ticked: ${tabPopup.draftInner.map(labelOf).join(", ")}.` : ""}`}
                      </p>
                      {given.length > 0 && (
                        <p className="text-emerald-700">
                          Given: {given.map(labelOf).join(", ")}
                        </p>
                      )}
                      {removed.length > 0 && (
                        <p className="text-red-600">
                          Removed: {removed.map(labelOf).join(", ")}
                        </p>
                      )}
                      {[...given, ...removed].some(
                        (k) => tabsSharingTick(k, tab.key).length > 0,
                      ) && (
                        <p className="text-amber-700">
                          Note:{" "}
                          {[...given, ...removed]
                            .filter((k) => tabsSharingTick(k, tab.key).length > 0)
                            .map(
                              (k) =>
                                `${labelOf(k)} also affects ${tabsSharingTick(k, tab.key).join(", ")}`,
                            )
                            .join("; ")}
                          .
                        </p>
                      )}
                      {given.length === 0 && removed.length === 0 && (
                        <p className="text-muted">No change from current access.</p>
                      )}
                      <p className="text-xs text-muted">
                        Applies from {u.full_name}&apos;s next action — screen and
                        direct link both.
                      </p>
                    </div>
                    <div className="mt-2.5 flex justify-end gap-2">
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => setTabPopup({ ...tabPopup, step: "ticks" })}
                      >
                        Back
                      </button>
                      <button
                        type="button"
                        className={btnCls}
                        disabled={matrixBusyUserId === u.user_id}
                        onClick={() => void saveTabPopup()}
                      >
                        Confirm Save
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          );
        })()}

        {isOwner && <RolesApp embedded />}

        <Card title="Roles in short">
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              <strong className="text-ink">Owner</strong> — full access, always.
            </li>
            <li>
              <strong className="text-ink">Manager / Supervisor</strong> — runs the shop;
              can add counter and purchase officer users.
            </li>
            <li>
              <strong className="text-ink">Counter / Salesman</strong> — the counter.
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
                <strong className="text-ink">Karigar</strong> — production work.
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
