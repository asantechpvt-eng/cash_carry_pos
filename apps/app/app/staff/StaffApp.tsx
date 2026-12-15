"use client";

// /staff — Staff details + attendance management + fingerprint
// devices (owner order, Oct 19 2026).
//
// Who sees what (the APIs enforce all of it; this is presentation):
//  - Owner + Manager (supervisor): staff list, per-member detail,
//    their attendance, manual ADD of a day (the fingerprint machine
//    is down fallback), corrections and deletes — every write
//    audit-logged server-side.
//  - Owner additionally: role changes and device registration (the
//    device key is shown once, at registration).
//  - NOBODY sees salary data here — pay stays in Payroll & HR
//    (owner-only + PIN) exactly as before.
// Attendance days carry their source honestly: Machine (fingerprint
// feed), Manual (hand-added, with who), Corrected (a manager/owner
// fix over the original — the raw punches stay listed as evidence).

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, apiGet } from "@/lib/client";
import { canManageStaffMember, canSetStaffActive } from "@/lib/staff-attendance";
import { staffRolesForBusinessType } from "@/lib/staff-roles";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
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
} from "../components/ui";

interface StaffRow {
  user_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  staff_code: string | null;
  is_active: boolean;
  branch_name: string | null;
  section_id: string | null;
  section_name: string | null;
  role_name: string | null;
  designation: string | null;
  join_date: string | null;
  employment_status: string;
  device_user_id: string | null;
}

interface Punch {
  id: string;
  punch_at: string;
  punch_state: number;
  device_serial: string;
}

interface AttDay {
  id: string;
  work_date: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  status: string;
  note: string | null;
  marked_by_name: string | null;
  source: string;
  corrected_at: string | null;
  punches: Punch[];
}

interface Summary {
  present: number; half: number; absent: number; leave: number;
  markedDays: number; paidDayEquiv: number; workedMinutes: number;
}

interface Device {
  id: string; serial: string; name: string;
  is_active: boolean; last_seen_at: string | null; created_at: string;
}

interface UnmatchedGroup {
  device_user_id: string; punch_count: number; day_count: number;
  first_punch_at: string; last_punch_at: string; serials: string[];
}

// Role options read the CANONICAL list (STAFF_ROLES, imported
// above) — a role added there (e.g. accountant) appears here
// automatically.
const ROLE_LABELS: Record<string, string> = {
  owner: "Owner", supervisor: "Manager (Supervisor)", cashier: "Cashier",
  kitchen: "Kitchen", waiter: "Waiter", rider: "Rider", purchaser: "Purchaser",
  section_staff: "Section Staff", accountant: "Accountant",
};
const STATUSES = ["present", "absent", "leave", "half"] as const;
const STATUS_LABELS: Record<string, string> = {
  present: "Present", absent: "Absent", leave: "On leave", half: "Half day",
};

function timeOf(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function hhmmOf(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  // Stored instants render in the browser's zone; the business runs
  // on Asia/Karachi — force it so the edit form round-trips exactly.
  return d.toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", timeZone: "Asia/Karachi", hour12: false,
  });
}
function todayKarachi(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" });
}
function monthNow(): string {
  return todayKarachi().slice(0, 7);
}
function sourceBadge(d: AttDay): { label: string; tone: "green" | "amber" | "red" | "blue" } {
  if (d.source === "device") return { label: "Machine", tone: "blue" };
  if (d.source === "correction") return { label: "Corrected", tone: "amber" };
  return { label: "Manual", tone: "green" };
}

export default function StaffApp() {
  const [role, setRole] = useState<string | null>(null);
  const [myId, setMyId] = useState("");
  // (166, Phase 3 People/Shop) — the shift roster serves the bakery
  // and the department-store chain only; the link below shows for
  // those business types and never for a restaurant/retail tenant.
  const [businessType, setBusinessType] = useState("");
  const [tab, setTab] = useState<"staff" | "devices" | "unmatched" | "leaves">("staff");
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [pendingLeaves, setPendingLeaves] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { setRole(d?.role ?? ""); setMyId(d?.userId ?? d?.id ?? ""); setBusinessType(d?.businessType ?? ""); })
      .catch(() => setRole(""));
  }, []);

  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [creatableRoles, setCreatableRoles] = useState<string[]>([]);

  const loadStaff = useCallback(async () => {
    try {
      const d = await apiGet<{ staff: StaffRow[]; branches: { id: string; name: string }[]; creatableRoles: string[] }>("/api/staff");
      setStaff(d.staff);
      setBranches(d.branches ?? []);
      setCreatableRoles(d.creatableRoles ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load staff");
    }
  }, []);

  const loadUnmatchedCount = useCallback(async () => {
    try {
      const d = await apiGet<{ unmatched: UnmatchedGroup[] }>("/api/staff/punches/unmatched");
      setUnmatchedCount(d.unmatched.reduce((n, g) => n + g.punch_count, 0));
    } catch { /* badge only */ }
  }, []);

  // Pending leave requests (My Requests, 085) — the supervisor
  // decides leave here, in Staff, because /payroll stays owner +
  // accountant (money). Badge only; the tab loads the rows itself.
  const loadPendingLeaves = useCallback(async () => {
    try {
      const d = await apiGet<{ leaves: { id: string }[] }>("/api/payroll/leaves?status=pending");
      setPendingLeaves(d.leaves.length);
    } catch { /* badge only */ }
  }, []);

  useEffect(() => {
    if (role === "owner" || role === "supervisor") {
      void loadStaff();
      void loadUnmatchedCount();
      void loadPendingLeaves();
    }
  }, [role, loadStaff, loadUnmatchedCount, loadPendingLeaves]);

  if (role === null) return <main className="mx-auto max-w-6xl p-6"><p className="text-muted">Loading…</p></main>;
  if (role !== "owner" && role !== "supervisor") {
    return (
      <main className="mx-auto max-w-6xl p-6">
        <PageHeader title="Staff" subtitle="Staff details and attendance." />
        <Card title="Not available">
          <p className="text-sm text-muted">
            Staff management is for the owner and the manager. Your own attendance is on your
            Account page — you can view it there any time.
          </p>
        </Card>
      </main>
    );
  }

  return (
    <main className="retail-neat retail-fit mx-auto max-w-6xl p-6">
      <PageHeader
        title="Staff"
        subtitle="Each member's detail and attendance. Attendance is fed by the fingerprint machine; when it is down, add the day by hand — hand-added days are marked Manual. Salaries stay in Payroll & HR."
      />
      <div className="retail-scroll">
      {(businessType === "bakery" || businessType === "department_store") && (
        <p className="mb-4 text-sm">
          <Link href="/staff/roster" className="text-ink2 underline underline-offset-2">
            Shift Roster →
          </Link>
          <span className="text-muted"> — who works which station, when.</span>
        </p>
      )}
      <ErrorBox error={error} />
      <div className="mb-5 flex gap-2">
        {(
          [
            ["staff", "Staff"],
            ["leaves", `Leave requests${pendingLeaves ? ` (${pendingLeaves})` : ""}`],
            ["devices", "Fingerprint Devices"],
            ["unmatched", `Unmatched Punches${unmatchedCount ? ` (${unmatchedCount})` : ""}`],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`min-h-10 rounded-xl px-3 py-1.5 text-sm font-medium transition max-[1100px]:min-h-11 ${tab === t ? "bg-grad-primary text-white shadow" : "border border-line bg-panel text-ink2 hover:text-ink"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "staff" && !selected && (
        <>
          <AddStaffCard
            myRole={role}
            branches={branches}
            creatableRoles={creatableRoles}
            businessType={businessType}
            onCreated={() => { void loadStaff(); }}
          />
          <StaffList staff={staff} onOpen={(id) => setSelected(id)} />
        </>
      )}
      {tab === "staff" && selected && (
        <StaffDetail
          userId={selected}
          myRole={role}
          myId={myId}
          businessType={businessType}
          onBack={() => { setSelected(null); void loadStaff(); void loadUnmatchedCount(); }}
        />
      )}
      {tab === "devices" && <DevicesTab myRole={role} />}
      {tab === "unmatched" && <UnmatchedTab />}
      {tab === "leaves" && (
        <LeaveRequestsTab onDecided={() => { void loadPendingLeaves(); }} />
      )}
      </div>
    </main>
  );
}

// Register a new staff member in-tenant. The role options are the
// ones the SERVER says this actor may create (owner: every canonical
// role; manager: cashier/waiter/kitchen/rider only) — the API
// enforces the same matrix. The PIN is set here and never shown
// again; the staff code is assigned automatically by the database.
function AddStaffCard({ myRole, branches, creatableRoles, businessType, onCreated }: {
  myRole: string;
  branches: { id: string; name: string }[];
  businessType: string;
  creatableRoles: string[];
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("");
  const [branchId, setBranchId] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Section Staff (076) is bound to a section: the picker appears
  // when that role is chosen and a section is REQUIRED — the API
  // refuses the role without one. Sections load from the same
  // endpoint the member detail uses; a tenant without the section
  // module answers 403 and the picker simply stays empty (the
  // server then refuses with its own clear message).
  const [sectionId, setSectionId] = useState("");
  const [sectionOptions, setSectionOptions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!open) return;
    apiGet<{ sections: { id: string; name: string }[] }>("/api/inventory/sections")
      .then((d) => setSectionOptions(d.sections.filter((s) => (s as { is_active?: boolean }).is_active !== false)))
      .catch(() => setSectionOptions([]));
  }, [open ]);

  if (creatableRoles.length === 0) return null;
  const roleOptions = creatableRoles;
  const chosenRole = role || roleOptions[0];
  const isSectionStaff = chosenRole === "section_staff";

  async function create() {
    setBusy(true); setError(null); setDone(null);
    try {
      const d = await api<{ staff: { full_name: string; staff_code: string | null; pin_set: boolean; section_name: string | null } }>("/api/staff", {
        method: "POST",
        body: JSON.stringify({
          name, email, phone: phone || undefined, role: chosenRole,
          branchId: branchId || undefined, password, pin: pin || undefined,
          sectionId: isSectionStaff ? sectionId : undefined,
        }),
      });
      setDone(
        `${d.staff.full_name} added${d.staff.staff_code ? ` — staff code ${d.staff.staff_code}` : ""}` +
        `${d.staff.section_name ? ` — Section Staff for ${d.staff.section_name}` : ""}. ` +
        `Share the login password${d.staff.pin_set ? " and PIN" : ""} with them directly — neither is shown again.`,
      );
      setName(""); setEmail(""); setPhone(""); setPassword(""); setPin(""); setSectionId("");
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the staff member");
    } finally { setBusy(false); }
  }

  return (
    <Card title="Add a staff member" action={
      <button className={btnGhostCls} onClick={() => setOpen(!open)}>{open ? "Close" : "New member"}</button>
    }>
      {done && <p className="mb-3 rounded-xl bg-emerald-500/12 px-3 py-2 text-sm text-emerald-300">{done}</p>}
      {open ? (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Full name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ahmed Raza" /></Field>
            <Field label="Login email"><input className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" /></Field>
            <Field label="Phone"><input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Optional" /></Field>
            <Field label="Role">
              <select className={selectCls} value={role || roleOptions[0]} onChange={(e) => setRole(e.target.value)}>
                {roleOptions.map((r) => <option key={r} value={r}>{ROLE_LABELS[r] ?? r}</option>)}
              </select>
            </Field>
            <Field label="Branch">
              <select className={selectCls} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Default branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
            {isSectionStaff && (
              <Field label="Inventory section (required)">
                <select className={selectCls} value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
                  <option value="">Pick the member's section…</option>
                  {sectionOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Login password"><input type="password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 4 characters" /></Field>
            <Field label="PIN (set now)"><input inputMode="numeric" className={inputCls} value={pin} onChange={(e) => setPin(e.target.value)} placeholder="4–6 digits" /></Field>
            <button className={btnCls} disabled={busy || !name || !email || password.length < 4 || (isSectionStaff && !sectionId)} onClick={() => void create()}>
              Add member
            </button>
          </div>
          {isSectionStaff && sectionOptions.length === 0 && (
            <p className="mt-2 text-xs text-amber-500">
              No sections are available — sections are set up under Settings → Inventory Sections. A Section Staff member cannot be added until his section exists.
            </p>
          )}
          {isSectionStaff && sectionOptions.length > 0 && (
            <p className="mt-2 text-xs text-muted">
              A Section Staff login belongs to one section: he signs in to My Section, sees only that section, and raises demands for it. The section can be changed later from his member detail.
            </p>
          )}
          <ErrorBox error={error} />
          <p className="mt-2 text-xs text-muted">
            {myRole === "supervisor"
              ? isRetailFamilyBusinessType(businessType)
                ? "As manager you can add cashier, rider, purchaser and Section Staff. Owner and accountant accounts are created by the owner."
                : "As manager you can add cashier, waiter, kitchen, rider, purchaser and Section Staff. Owner and accountant accounts are created by the owner."
              : "The staff code is assigned automatically. The PIN can be reset later from the member's detail."}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted">
          Register a new member with their role, login and PIN — they can sign in right away.
        </p>
      )}
    </Card>
  );
}

function StaffList({ staff, onOpen }: { staff: StaffRow[]; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const rows = staff.filter(
    (s) => !q || s.full_name.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <Card title={`Staff members (${rows.length})`} action={
      <input className={inputCls} placeholder="Search name…" value={q} onChange={(e) => setQ(e.target.value)} />
    }>
      <div className="divide-y divide-line">
        {rows.map((s) => (
          <button
            key={s.user_id}
            onClick={() => onOpen(s.user_id)}
            className="flex w-full flex-wrap items-center gap-2 py-3 text-left transition hover:bg-raised/40"
          >
            <span className="min-w-44 font-medium text-ink">
              {s.full_name}
              {s.staff_code && <span className="ml-1.5 font-mono text-xs font-normal text-muted">{s.staff_code}</span>}
            </span>
            <Pill tone="blue">
              {s.role_name === "section_staff" && s.section_name
                ? `Section Staff — ${s.section_name}`
                : (ROLE_LABELS[s.role_name ?? ""] ?? s.role_name ?? "No role")}
            </Pill>
            {s.designation && <span className="text-sm text-muted">{s.designation}</span>}
            <span className="text-sm text-muted">{s.branch_name ?? ""}</span>
            <span className="ml-auto flex items-center gap-2">
              {s.device_user_id
                ? <Pill tone="green">Device ID {s.device_user_id}</Pill>
                : <Pill tone="amber">No device ID</Pill>}
              {!s.is_active || s.employment_status === "left"
                ? <Pill tone="red">Inactive</Pill>
                : <Pill tone="green">Active</Pill>}
            </span>
          </button>
        ))}
        {rows.length === 0 && <EmptyNote>No staff members found.</EmptyNote>}
      </div>
    </Card>
  );
}

function StaffDetail({ userId, myRole, myId, businessType, onBack }: {
  userId: string; myRole: string; myId: string; businessType: string; onBack: () => void;
}) {
  const [staff, setStaff] = useState<StaffRow | null>(null);
  const [records, setRecords] = useState<AttDay[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [month, setMonth] = useState(monthNow());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [roleSel, setRoleSel] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [pinInput, setPinInput] = useState("");
  // Inventory section assignment (069, desi pack). The sections
  // endpoint only exists for desi tenants — elsewhere it 403s and
  // the editor simply never renders.
  const [sectionSel, setSectionSel] = useState("");
  const [sectionOptions, setSectionOptions] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    apiGet<{ sections: { id: string; name: string }[] }>("/api/inventory/sections")
      .then((d) => setSectionOptions(d.sections))
      .catch(() => setSectionOptions([]));
  }, []);

  // The one attendance form: "add" mode for a fresh day, "correct"
  // mode when an existing day is being edited (date locked).
  const [formDate, setFormDate] = useState(todayKarachi());
  const [formStatus, setFormStatus] = useState<string>("present");
  const [formIn, setFormIn] = useState("");
  const [formOut, setFormOut] = useState("");
  const [formNote, setFormNote] = useState("");
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ staff: StaffRow; records: AttDay[]; summary: Summary }>(
        `/api/staff/${userId}?month=${month}`,
      );
      setStaff(d.staff);
      setRecords(d.records);
      setSummary(d.summary);
      setRoleSel(d.staff.role_name ?? "");
      setDeviceId(d.staff.device_user_id ?? "");
      setSectionSel(d.staff.section_id ?? "");
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load detail");
    }
  }, [userId, month]);
  useEffect(() => { void load(); }, [load]);

  async function saveRole() {
    if (!staff || roleSel === (staff.role_name ?? "")) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/staff/${userId}/role`, {
        method: "PUT", body: JSON.stringify({ role: roleSel }),
      });
      setNotice(`Role changed to ${ROLE_LABELS[roleSel] ?? roleSel}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Role change failed");
    } finally { setBusy(false); }
  }

  async function saveSection() {
    if (!staff || sectionSel === (staff.section_id ?? "")) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/staff/${userId}/section`, {
        method: "PUT", body: JSON.stringify({ sectionId: sectionSel || null }),
      });
      setNotice(
        sectionSel
          ? `Section assigned: ${sectionOptions.find((s) => s.id === sectionSel)?.name ?? "section"} — the member's My Section screen follows it`
          : "Section assignment cleared",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saving the section failed");
    } finally { setBusy(false); }
  }

  async function saveDeviceId() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ adoptedPunches: number }>(`/api/staff/${userId}/device`, {
        method: "PUT", body: JSON.stringify({ deviceUserId: deviceId || null }),
      });
      setNotice(
        d.adoptedPunches > 0
          ? `Device ID saved — ${d.adoptedPunches} waiting punch(es) now belong to this member`
          : "Device ID saved",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saving the device ID failed");
    } finally { setBusy(false); }
  }

  async function resetPin() {
    if (!/^\d{4,6}$/.test(pinInput)) { setError("PIN must be 4–6 digits"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/staff/${userId}/pin`, {
        method: "PUT", body: JSON.stringify({ pin: pinInput }),
      });
      setPinInput("");
      setNotice("PIN reset — the new PIN is set (it is never shown again). Tell the member directly.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "PIN reset failed");
    } finally { setBusy(false); }
  }

  async function toggleActive() {
    if (!staff) return;
    const next = !staff.is_active;
    if (!next && !window.confirm(`Deactivate ${staff.full_name}? They will no longer be able to sign in.`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/staff/${userId}/active`, {
        method: "PUT", body: JSON.stringify({ isActive: next }),
      });
      setNotice(next ? "Account activated" : "Account deactivated — sign-in is now blocked");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Changing the active status failed");
    } finally { setBusy(false); }
  }

  async function submitDay() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ mode: string }>("/api/staff/attendance", {
        method: "POST",
        body: JSON.stringify({
          userId,
          workDate: formDate,
          status: formStatus,
          clockIn: formIn || null,
          clockOut: formOut || null,
          note: formNote || null,
        }),
      });
      setNotice(
        d.mode === "added"
          ? "Attendance added (marked Manual — added by hand)"
          : "Attendance corrected (the original machine punches are kept below the day)",
      );
      setEditing(null);
      setFormIn(""); setFormOut(""); setFormNote("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Saving attendance failed");
    } finally { setBusy(false); }
  }

  async function deleteDay(day: AttDay) {
    if (!window.confirm(`Delete the attendance record for ${day.work_date}? The machine punches (if any) are kept.`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/staff/attendance?userId=${userId}&workDate=${day.work_date}`, { method: "DELETE" });
      setNotice(`Deleted the ${day.work_date} record`);
      if (editing === day.work_date) setEditing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally { setBusy(false); }
  }

  function startEdit(day: AttDay) {
    setEditing(day.work_date);
    setFormDate(day.work_date);
    setFormStatus(day.status);
    setFormIn(hhmmOf(day.clock_in_at));
    setFormOut(hhmmOf(day.clock_out_at));
    setFormNote(day.note ?? "");
  }

  if (!staff) return <Card title="Staff detail"><p className="text-sm text-muted">Loading…</p><ErrorBox error={error} /></Card>;

  return (
    <div className="space-y-5">
      <button onClick={onBack} className="text-sm text-muted transition hover:text-ink">← All staff</button>
      <ErrorBox error={error} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">{notice}</p>
      )}

      <Card title={staff.full_name} action={
        staff.is_active && staff.employment_status !== "left" ? <Pill tone="green">Active</Pill> : <Pill tone="red">Inactive</Pill>
      }>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-3">
          <div><dt className="text-muted">Role</dt><dd className="font-medium text-ink">{ROLE_LABELS[staff.role_name ?? ""] ?? staff.role_name ?? "—"}</dd></div>
          <div><dt className="text-muted">Staff code</dt><dd className="font-medium text-ink">{staff.staff_code ?? "—"}</dd></div>
          <div><dt className="text-muted">Designation</dt><dd className="font-medium text-ink">{staff.designation ?? "—"}</dd></div>
          <div><dt className="text-muted">Branch</dt><dd className="font-medium text-ink">{staff.branch_name ?? "—"}</dd></div>
          {sectionOptions.length > 0 && (
            <div><dt className="text-muted">Section</dt><dd className="font-medium text-ink">{staff.section_name ?? "—"}</dd></div>
          )}
          <div><dt className="text-muted">Phone</dt><dd className="font-medium text-ink">{staff.phone ?? "—"}</dd></div>
          <div><dt className="text-muted">Email</dt><dd className="font-medium text-ink">{staff.email ?? "—"}</dd></div>
          <div><dt className="text-muted">Joined</dt><dd className="font-medium text-ink">{staff.join_date ?? "—"}</dd></div>
          <div><dt className="text-muted">Device user ID</dt><dd className="font-medium text-ink">{staff.device_user_id ?? "Not enrolled"}</dd></div>
        </dl>
        <p className="mt-3 text-xs text-muted">
          Salary and pay settings are not shown here — they live in Payroll &amp; HR (owner only).
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <Field label="Fingerprint device user ID">
            <span className="flex gap-2">
              <input className={inputCls} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} placeholder="e.g. 12" />
              <button className={btnGhostCls} disabled={busy} onClick={() => void saveDeviceId()}>Save</button>
            </span>
          </Field>
          {myRole === "owner" ? (
            <Field label="Role">
              <span className="flex gap-2">
                <select className={selectCls} value={roleSel} onChange={(e) => setRoleSel(e.target.value)}>
                  {staffRolesForBusinessType(businessType).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                </select>
                <button className={btnGhostCls} disabled={busy || roleSel === (staff.role_name ?? "")} onClick={() => void saveRole()}>
                  Change role
                </button>
              </span>
            </Field>
          ) : (
            <p className="text-xs text-muted">Only the owner can change a member's role.</p>
          )}
          {sectionOptions.length > 0 && (
            <Field label="Inventory section">
              <span className="flex gap-2">
                <select className={selectCls} value={sectionSel} onChange={(e) => setSectionSel(e.target.value)}>
                  <option value="">No section</option>
                  {sectionOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <button className={btnGhostCls} disabled={busy || sectionSel === (staff.section_id ?? "")} onClick={() => void saveSection()}>
                  Save section
                </button>
              </span>
            </Field>
          )}
        </div>
      </Card>

      {(canManageStaffMember(myRole, staff.role_name) || canSetStaffActive(myRole, myId, userId, staff.role_name)) && (
        <Card title="Account">
          <div className="flex flex-wrap items-end gap-3">
            {canManageStaffMember(myRole, staff.role_name) && (
              <Field label="Reset PIN">
                <span className="flex gap-2">
                  <input inputMode="numeric" className={inputCls} value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)} placeholder="New PIN (4–6 digits)" />
                  <button className={btnGhostCls} disabled={busy || !/^\d{4,6}$/.test(pinInput)} onClick={() => void resetPin()}>
                    Reset PIN
                  </button>
                </span>
              </Field>
            )}
            {canSetStaffActive(myRole, myId, userId, staff.role_name) && (
              <button className={staff.is_active ? btnDangerCls : btnCls} disabled={busy} onClick={() => void toggleActive()}>
                {staff.is_active ? "Deactivate account" : "Activate account"}
              </button>
            )}
          </div>
          <p className="mt-2 text-xs text-muted">
            PINs are set only — never displayed. Deactivation blocks sign-in immediately.
            {myRole === "supervisor" && (isRetailFamilyBusinessType(businessType)
              ? " As manager you can do this for cashier, rider, purchaser and Section Staff accounts."
              : " As manager you can do this for cashier, waiter, kitchen and rider accounts.")}
          </p>
        </Card>
      )}

      <Card title={editing ? `Correct attendance — ${editing}` : "Add attendance by hand"}>
        <p className="mb-3 text-xs text-muted">
          {editing
            ? "You are correcting an existing day. The change is recorded with your name, and the day's original machine punches stay as evidence."
            : "For when the fingerprint machine is down. The day is saved as a Manual entry with your name on it — it never pretends to be a machine punch."}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Date">
            <input type="date" className={inputCls} value={formDate} disabled={!!editing}
              onChange={(e) => setFormDate(e.target.value)} />
          </Field>
          <Field label="Status">
            <select className={selectCls} value={formStatus} onChange={(e) => setFormStatus(e.target.value)}>
              {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select>
          </Field>
          <Field label="Clock in">
            <input type="time" className={inputCls} value={formIn} onChange={(e) => setFormIn(e.target.value)} />
          </Field>
          <Field label="Clock out">
            <input type="time" className={inputCls} value={formOut} onChange={(e) => setFormOut(e.target.value)} />
          </Field>
          <Field label="Note">
            <input className={inputCls} value={formNote} onChange={(e) => setFormNote(e.target.value)} placeholder="Optional" />
          </Field>
          <button className={btnCls} disabled={busy} onClick={() => void submitDay()}>
            {editing ? "Save correction" : "Add attendance"}
          </button>
          {editing && (
            <button className={btnGhostCls} disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
          )}
        </div>
      </Card>

      {myRole === "owner" && <AdvancesBlock userId={userId} />}

      {staff.role_name === "rider" && <RiderWorkBlock userId={userId} month={month} />}

      <Card title="Attendance" action={
        <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
      }>
        {summary && (
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            <Pill tone="green">Present {summary.present}</Pill>
            <Pill tone="blue">Half {summary.half}</Pill>
            <Pill tone="amber">On leave {summary.leave}</Pill>
            <Pill tone="red">Absent {summary.absent}</Pill>
            <Pill tone="blue">{Math.floor(summary.workedMinutes / 60)}h {summary.workedMinutes % 60}m worked</Pill>
          </div>
        )}
        <div className="divide-y divide-line">
          {records.map((d) => {
            const badge = sourceBadge(d);
            return (
              <div key={d.id} className="py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-28 font-medium text-ink">{d.work_date}</span>
                  <Pill tone={d.status === "present" ? "green" : d.status === "absent" ? "red" : d.status === "leave" ? "amber" : "blue"}>
                    {STATUS_LABELS[d.status] ?? d.status}
                  </Pill>
                  <span className="text-sm text-muted">in {timeOf(d.clock_in_at)} · out {timeOf(d.clock_out_at)}</span>
                  <Pill tone={badge.tone}>{badge.label}</Pill>
                  {d.marked_by_name && <span className="text-xs text-muted">by {d.marked_by_name}</span>}
                  <span className="ml-auto flex gap-2">
                    <button className={btnGhostCls} disabled={busy} onClick={() => startEdit(d)}>Edit</button>
                    <button className={btnDangerCls} disabled={busy} onClick={() => void deleteDay(d)}>Delete</button>
                  </span>
                </div>
                {d.note && <p className="mt-1 text-xs text-muted">{d.note}</p>}
                {d.punches.length > 0 && (
                  <p className="mt-1 text-xs text-muted">
                    Machine punches: {d.punches.map((p) => timeOf(p.punch_at)).join(" · ")}
                    {d.source === "correction" ? " (original record — the correction above is what counts)" : ""}
                  </p>
                )}
              </div>
            );
          })}
          {records.length === 0 && <EmptyNote>No attendance recorded this month.</EmptyNote>}
        </div>
      </Card>
    </div>
  );
}

interface AdvanceRow {
  id: string; given_on: string; amount_paisa: number; note: string | null;
  status: string; settled_paisa: number; outstanding_paisa: number;
}

// Advances on the staff detail — OWNER ONLY, and the endpoint behind
// it additionally demands a PIN-verified session (the payroll money
// posture). The manager never sees this block: attendance is the
// manager's domain, pay is not. If the owner's session has not been
// PIN-unlocked, the block says so instead of failing silently.
function AdvancesBlock({ userId }: { userId: string }) {
  const [view, setView] = useState<{
    advances: AdvanceRow[]; outstanding_paisa: number;
    last_settlement: { period: string; amount_paisa: number } | null;
  } | null>(null);
  const [denied, setDenied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ advances: AdvanceRow[]; outstanding_paisa: number; last_settlement: { period: string; amount_paisa: number } | null }>(
      `/api/staff/${userId}/advances`,
    )
      .then((d) => { if (!cancelled) setView(d); })
      .catch((e) => { if (!cancelled) setDenied(e instanceof Error ? e.message : "Unavailable"); });
    return () => { cancelled = true; };
  }, [userId]);

  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (
    <Card title="Advances">
      {denied ? (
        <p className="text-sm text-muted">
          Advances are money data — they need a PIN-verified owner session. Unlock with your PIN
          (Payroll &amp; HR) and this block will load. ({denied})
        </p>
      ) : !view ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : view.advances.length === 0 ? (
        <EmptyNote>No advances for this member. Advances are given from Payroll &amp; HR.</EmptyNote>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            <Pill tone="amber">Still owed {rs(view.outstanding_paisa)}</Pill>
            {view.last_settlement && (
              <Pill tone="green">Last salary ({view.last_settlement.period}) settled {rs(view.last_settlement.amount_paisa)}</Pill>
            )}
          </div>
          <div className="divide-y divide-line">
            {view.advances.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="w-24 font-medium text-ink">{a.given_on}</span>
                <span>{rs(a.amount_paisa)}</span>
                {a.note && <span className="text-muted">{a.note}</span>}
                <span className="ml-auto text-xs text-muted">
                  {a.outstanding_paisa === 0 ? "Settled" : `Settled ${rs(a.settled_paisa)} · Owed ${rs(a.outstanding_paisa)}`}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            Read-only here — give or adjust advances in Payroll &amp; HR / Accounting.
          </p>
        </>
      )}
    </Card>
  );
}

interface RiderDay {
  trading_day: string; branch_name: string | null; delivered_count: number;
  cod_cash_paisa: number; fees_earned_paisa: number; net_payable_paisa: number;
  settled: boolean;
}
interface RiderWorkView {
  days: RiderDay[];
  summary: {
    deliveries: number; fees_earned_paisa: number; cod_collected_paisa: number;
    cod_in_hand_paisa: number; net_to_settle_paisa: number;
    settled_days: number; pending_days: number;
  };
}

// The rider's work block on his staff detail — the same figures he
// sees about himself: deliveries, fees earned, COD collected and
// still in hand, settlement status. Settled days come from the
// immutable settlement snapshots. Display only.
function RiderWorkBlock({ userId, month }: { userId: string; month: string }) {
  const [view, setView] = useState<RiderWorkView | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiGet<RiderWorkView>(`/api/staff/${userId}/rider-work?month=${month}`)
      .then((d) => { if (!cancelled) setView(d); })
      .catch(() => { if (!cancelled) setView(null); });
    return () => { cancelled = true; };
  }, [userId, month]);

  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (!view) return null;
  const s = view.summary;
  return (
    <Card title="Deliveries & earnings (rider work)">
      {view.days.length === 0 ? (
        <EmptyNote>No deliveries this month.</EmptyNote>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            <Pill tone="blue">{s.deliveries} deliveries</Pill>
            <Pill tone="green">Fees earned {rs(s.fees_earned_paisa)}</Pill>
            <Pill tone="amber">COD in hand {rs(s.cod_in_hand_paisa)}</Pill>
            <Pill tone="amber">To settle {rs(s.net_to_settle_paisa)}</Pill>
          </div>
          <div className="divide-y divide-line">
            {view.days.map((d) => (
              <div key={`${d.trading_day}-${d.branch_name ?? ""}`} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="w-28 font-medium text-ink">{d.trading_day}</span>
                <span>{d.delivered_count} deliveries</span>
                <span className="text-muted">COD {rs(d.cod_cash_paisa)} · fees {rs(d.fees_earned_paisa)}</span>
                <span className="ml-auto">
                  {d.settled
                    ? <Pill tone="green">Settled</Pill>
                    : <Pill tone="amber">Pending settlement</Pill>}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            A settled day is final — its figures come from the settlement record and never change.
          </p>
        </>
      )}
    </Card>
  );
}

// Leave requests (My Requests, 085) — the queue the owner and the
// supervisor decide from Staff. The supervisor decides leave here
// because /payroll stays owner + accountant (money); the owner
// decides the same queue from the leaves tab in Payroll & HR.
// Approving writes 'leave' attendance rows for the covered dates
// (the route skips days already worked). A rejection needs its
// reason — the requester sees it on My Requests. The decider's
// session must be PIN-verified, like every payroll decision.
function LeaveRequestsTab({ onDecided }: { onDecided: () => void }) {
  const [leaves, setLeaves] = useState<LeaveRequestRow[]>([]);
  const [decideReason, setDecideReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ leaves: LeaveRequestRow[] }>("/api/payroll/leaves?status=pending");
      setLeaves(d.leaves);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load leave requests");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, decision: "approved" | "rejected") {
    if (decision === "rejected" && decideReason.trim() === "") {
      setError("Give a reason for the rejection — the staff member will see it");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const d = await api<{ daysWritten: number; daysSkipped: number }>(
        `/api/payroll/leaves/${id}/decide`,
        {
          method: "POST",
          body: JSON.stringify({ decision, reason: decideReason.trim() || undefined }),
        },
      );
      setNotice(
        decision === "approved"
          ? `Approved — ${d.daysWritten} leave day(s) written to attendance, ${d.daysSkipped} skipped (already worked/marked)`
          : "Leave rejected",
      );
      setDecideReason("");
      await load();
      onDecided();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decision failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Leave requests">
      <ErrorBox error={error} />
      {notice && (
        <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
          {notice}
        </p>
      )}
      {leaves.length === 0 && <EmptyNote>No pending leave requests.</EmptyNote>}
      <div className="divide-y divide-line">
        {leaves.map((l) => (
          <div key={l.id} className="py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">
                <strong>{l.full_name}</strong>
                {l.staff_code && (
                  <span className="ml-1 font-mono text-xs font-normal text-muted">{l.staff_code}</span>
                )}
                {" "}· {l.from_date} → {l.to_date}
                {l.reason ? ` · ${l.reason}` : ""}
              </p>
              <span className="flex gap-2">
                <button className={btnGhostCls} disabled={busy} onClick={() => void decide(l.id, "approved")}>
                  Approve
                </button>
                <button className={btnGhostCls} disabled={busy} onClick={() => void decide(l.id, "rejected")}>
                  Reject
                </button>
              </span>
            </div>
            <p className="mt-1.5 flex gap-2 text-xs text-muted">
              <span className="shrink-0 pt-1.5">Reason for decision:</span>
              <input
                className={inputCls}
                value={decideReason}
                onChange={(e) => setDecideReason(e.target.value)}
                placeholder="Required when rejecting — the staff member sees it"
              />
            </p>
          </div>
        ))}
      </div>
    </Card>
  );
}

interface LeaveRequestRow {
  id: string;
  full_name: string;
  staff_code: string | null;
  from_date: string;
  to_date: string;
  reason: string | null;
}

function DevicesTab({ myRole }: { myRole: string }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [serial, setSerial] = useState("");
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ serial: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ devices: Device[] }>("/api/staff/devices");
      setDevices(d.devices);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load devices");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function register() {
    setBusy(true); setError(null); setIssued(null);
    try {
      const d = await api<{ device: Device; deviceKey: string }>("/api/staff/devices", {
        method: "POST", body: JSON.stringify({ serial, name: name || undefined }),
      });
      setIssued({ serial: d.device.serial, key: d.deviceKey });
      setSerial(""); setName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Registration failed");
    } finally { setBusy(false); }
  }

  const pushUrl = issued
    ? `${window.location.origin}/iclock?key=${issued.key}`
    : "";

  return (
    <div className="space-y-5">
      <ErrorBox error={error} />
      <Card title="Registered machines">
        <div className="divide-y divide-line">
          {devices.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2 py-2.5">
              <span className="font-medium text-ink">{d.name}</span>
              <span className="font-mono text-xs text-muted">{d.serial}</span>
              {d.is_active ? <Pill tone="green">Active</Pill> : <Pill tone="red">Off</Pill>}
              <span className="ml-auto text-xs text-muted">
                {d.last_seen_at ? `Last punch feed ${new Date(d.last_seen_at).toLocaleString()}` : "Never connected yet"}
              </span>
            </div>
          ))}
          {devices.length === 0 && <EmptyNote>No fingerprint machine registered yet.</EmptyNote>}
        </div>
      </Card>

      {myRole === "owner" ? (
        <Card title="Register a machine">
          <p className="mb-3 text-sm text-muted">
            Enter the machine's serial number (on its About screen / sticker). The system creates a
            device key — it is shown <strong>once</strong>, here. On the machine, set the cloud /
            ADMS server to this app's address with that key in the push URL, and enrol each staff
            member's fingerprint under the same user ID you save on their staff detail.
            Re-registering the same serial issues a NEW key and disables the old one.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Serial number">
              <input className={inputCls} value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="e.g. ZK-AB123456" />
            </Field>
            <Field label="Name">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Entrance machine" />
            </Field>
            <button className={btnCls} disabled={busy || !serial.trim()} onClick={() => void register()}>
              Register &amp; issue key
            </button>
          </div>
          {issued && (
            <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
              <p className="font-medium text-ink">Device key for {issued.serial} — copy it now, it will not be shown again:</p>
              <p className="mt-1 break-all font-mono text-xs">{issued.key}</p>
              <p className="mt-2 text-muted">Push URL to set on the machine:</p>
              <p className="mt-1 break-all font-mono text-xs">{pushUrl}</p>
            </div>
          )}
        </Card>
      ) : (
        <Card title="Register a machine">
          <p className="text-sm text-muted">Only the owner can register a machine or issue a device key.</p>
        </Card>
      )}
    </div>
  );
}

function UnmatchedTab() {
  const [groups, setGroups] = useState<UnmatchedGroup[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiGet<{ unmatched: UnmatchedGroup[] }>("/api/staff/punches/unmatched")
      .then((d) => setGroups(d.unmatched))
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"));
  }, []);
  return (
    <Card title="Unmatched punches">
      <ErrorBox error={error} />
      <p className="mb-3 text-sm text-muted">
        These punches arrived from a machine, but their device user ID is not assigned to any staff
        member yet — nothing is lost. Open the member in the Staff tab, save this ID as their
        fingerprint device user ID, and the whole backlog attaches to them automatically.
      </p>
      <div className="divide-y divide-line">
        {groups.map((g) => (
          <div key={g.device_user_id} className="flex flex-wrap items-center gap-2 py-2.5">
            <span className="font-medium text-ink">Device user ID {g.device_user_id}</span>
            <Pill tone="amber">{g.punch_count} punches · {g.day_count} days</Pill>
            <span className="text-xs text-muted">machine {g.serials.join(", ")}</span>
            <span className="ml-auto text-xs text-muted">
              last {new Date(g.last_punch_at).toLocaleString()}
            </span>
          </div>
        ))}
        {groups.length === 0 && <EmptyNote>No unmatched punches — every machine ID is assigned.</EmptyNote>}
      </div>
    </Card>
  );
}
