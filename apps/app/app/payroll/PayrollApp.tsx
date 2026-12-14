"use client";

// Payroll & HR (Phase 10, M14). Employees are the tenant's login users
// with an HR profile. The salary sheet is computed by the server from
// the recorded attendance + adjustments; finalizing (supervisor PIN)
// freezes it and posts it into the accounting books.

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { usePagedRows } from "../retail/components/PagedList";
import { api, apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  Card, DialogCloseButton, EmptyNote, ErrorBox, Field, SidebarBackButton, btnCls, btnGhostCls, inputCls,
} from "../components/ui";
import Modal from "../components/Modal";
import BarcodeSvg from "../components/BarcodeSvg";
import { SalarySlipOverlay, type SalarySlipData } from "./SalarySlip";

interface CustomField {
  id: string;
  label: string;
  field_type: string;
  options: string[];
  sort_order: number;
}

interface CustomFieldValue {
  field_id: string;
  label: string;
  value: string;
}

interface Employee {
  user_id: string; full_name: string; email: string | null;
  staff_code: string | null;
  user_active: boolean;
  role_name: string | null; profile_id: string | null;
  // Record-only (owner Dec 8, 2026): no login account was made.
  record_only: boolean;
  custom_values: CustomFieldValue[] | null;
  designation: string | null; monthly_salary_paisa: number | null;
  salary_basis_days: number | null; join_date: string | null;
  employment_status: string;
  commission_percent: number | string | null;
  salary_type: string | null;
  daily_rate_paisa: number | null;
  leave_allowance_days: number | null;
  duty_hours: number | string | null;
  break_minutes: number | null;
  overtime_enabled: boolean | null;
  refreshment_paisa: number | null;
  refreshment_mode: string | null;
  // Attendance summary for the selected month (owner Dec 8, 2026):
  // Present / Absent / Leave / Half / Late, from attendance_records.
  attendance?: {
    present: number; absent: number; autoAbsent?: number; leave: number;
    half: number; late: number; off: number;
  } | null;
}
interface DetailProfile {
  user_id: string; full_name: string; email: string | null;
  phone: string | null; staff_code: string | null;
  role_name: string | null; user_active: boolean;
  record_only: boolean;
  custom_values: CustomFieldValue[] | null;
  profile_id: string | null; designation: string | null;
  employment_status: string; join_date: string | null;
}
interface DetailAccrued {
  days_present: number; days_absent: number; auto_absent_days?: number; days_leave: number;
  base_paisa: number; absence_deduction_paisa: number;
  advances_paisa: number; fines_paisa: number; bonuses_paisa: number;
  commission_sales_paisa: number; commission_paisa: number;
  staff_advance_outstanding_paisa: number;
  staff_advance_deduction_paisa: number;
  self_order_outstanding_paisa: number;
  self_order_deduction_paisa: number;
  worked_hours: number; overtime_hours: number;
  overtime_paisa: number; refreshment_paisa: number;
  net_paisa: number; finalized: boolean;
}
interface EmployeeDetailData {
  user_id: string;
  profile: DetailProfile | null;
  salary: {
    salary_type: string; monthly_salary_paisa: number;
    daily_rate_paisa: number; salary_basis_days: number;
    per_day_paisa: number; commission_percent: number;
    leave_allowance_days: number | null;
    duty_hours: number; break_minutes: number;
    overtime_enabled: boolean; refreshment_paisa: number;
    refreshment_mode: string;
  } | null;
  period: string;
  accrued: DetailAccrued | null;
  money: {
    advances_outstanding_paisa: number;
    self_order_outstanding_paisa: number;
    bonuses_this_month_paisa: number;
  };
  leaves: {
    taken_this_month: number; taken_this_year: number;
    allowance_days: number | null; remaining_days: number | null;
  };
}
interface Overview {
  period: string; workforce: number; present_today: number;
  on_leave_today: number; absent_today: number;
  net_payroll_finalized_paisa: number; net_payroll_draft_paisa: number;
}
interface Advance {
  id: string; user_id: string; full_name: string; staff_code: string | null;
  amount_paisa: number; settled_paisa: number; remaining_paisa: number;
  given_on: string; note: string | null; status: string;
  created_by_name: string | null;
}
interface Outstanding {
  user_id: string; full_name: string; staff_code: string | null;
  outstanding_paisa: number; open_advances: number;
}
interface CommissionRow {
  user_id: string; full_name: string; staff_code: string | null;
  role_name: string | null; commission_percent: number;
  sales_paisa: number; commission_paisa: number;
}
interface AttRecord {
  id: string; user_id: string; full_name: string; work_date: string;
  clock_in_at: string | null; clock_out_at: string | null; status: string;
}
interface Leave {
  id: string; user_id: string; full_name: string; staff_code: string | null;
  from_date: string;
  to_date: string; reason: string | null; status: string;
  decided_by_name: string | null; decided_reason: string | null;
}
interface AdvanceRequest {
  id: string; user_id: string; full_name: string; staff_code: string | null;
  amount_paisa: number; reason: string | null; status: string;
  decided_by_name: string | null; decided_reason: string | null;
}
interface Adjustment {
  id: string; user_id: string; full_name: string; period: string;
  kind: string; amount_paisa: number; note: string | null;
  locked?: boolean;
}
interface SheetLine {
  user_id: string; full_name: string; staff_code: string | null;
  days_present: number;
  days_absent: number; auto_absent_days?: number; days_leave: number; base_paisa: number;
  absence_deduction_paisa: number; advances_paisa: number;
  fines_paisa: number; bonuses_paisa: number; net_paisa: number;
  commission_sales_paisa: number; commission_paisa: number;
  staff_advance_outstanding_paisa: number;
  staff_advance_deduction_paisa: number;
  self_order_outstanding_paisa: number;
  self_order_deduction_paisa: number;
  worked_hours: number; overtime_hours: number;
  overtime_paisa: number; refreshment_paisa: number;
}
interface PayrollSettingsData {
  advanced_enabled: boolean;
  duty_hours: number;
  break_minutes: number;
  duty_start_time: string;
  late_grace_minutes: number;
  weekly_off_day: string;
  monthly_off_days: number[];
  ot_multiplier: number;
  refreshment_default_paisa: number;
  refreshment_mode: string;
  advance_cap_percent: number;
}
interface RegisterDayCell {
  date: string; code: string; status: string | null;
  auto_absent?: boolean; incomplete?: string | null;
  clock_in_at: string | null; clock_out_at: string | null;
  worked_minutes: number; overtime_minutes: number;
  late: boolean; source: string | null; note: string | null;
}
interface RegisterEmployeeRow {
  user_id: string; full_name: string; staff_code: string | null;
  designation: string | null; duty_hours: number;
  overtime_enabled: boolean;
  days: RegisterDayCell[];
  totals: {
    present: number; late: number; half: number; absent: number;
    auto_absent?: number; incomplete?: number;
    leave: number; off: number;
    worked_hours: number; overtime_hours: number;
  };
}
interface RegisterData {
  month: string; days_in_month: number; weekly_off_day: string; monthly_off_days: number[];
  employees: RegisterEmployeeRow[];
}
interface Sheet {
  id: string; period: string; status: string; total_net_paisa: number;
  journal_entry_id: string | null; lines?: SheetLine[];
}

const todayStr = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => todayStr().slice(0, 7);

type PayrollTab = "employees" | "attendance" | "register" | "leaves" | "adjustments" | "advances" | "commission" | "sheets" | "settings";
const ALL_TABS: PayrollTab[] = ["employees", "attendance", "register", "leaves", "adjustments", "advances", "commission", "sheets", "settings"];
// The accountant runs the salary surface (employees, adjustments,
// advances, commission, sheets, settings) but NOT attendance admin,
// the month register or leave decisions — those APIs stay owner-only
// (OWNER_ONLY_ROLES), so the tabs are hidden here too. Until /api/me
// resolves, the restricted set renders (fail-closed: no flash of
// forbidden tabs). Retail exception (owner order, Dec 5, 2026): at
// retail-family shops the manager (supervisor) has COMPLETE payroll
// access, so he gets ALL_TABS exactly like the owner — the APIs
// enforce the same rule server-side (lib/payroll-gate).
const ACCOUNTANT_TABS: PayrollTab[] = ["employees", "adjustments", "advances", "commission", "sheets", "settings"];
const TAB_LABELS: Record<PayrollTab, string> = {
  employees: "Employees",
  attendance: "Today Attendance",
  register: "Month Register",
  leaves: "Leaves",
  adjustments: "Adjustments",
  advances: "Advances",
  commission: "Commission",
  sheets: "Payroll Run",
  settings: "Payroll Settings",
};

export default function PayrollApp({ retail = false }: { retail?: boolean }) {
  const [tab, setTab] = useState<PayrollTab>("employees");
  const [role, setRole] = useState<string | null>(null);
  const searchParams = useSearchParams();
  // Sidebar Find deep link (owner order, 7 Dec 2026: "is m andr
  // wali tabs b ayn search m") — ?tab=<id> opens that payroll
  // tab straight from search. Applied once the role is known, and
  // only when the tab is visible for this role, so a forged tab
  // never opens a forbidden tab; the APIs enforce the real gate.
  const deepLinkApplied = useRef(false);
  const [myUserId, setMyUserId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  // Attendance month for the Employees list (owner Dec 8, 2026):
  // current month by default, changeable — the summary on every row
  // follows this month.
  const [attMonth, setAttMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ role?: string; user?: { id?: string } | null }>("/api/me")
      .then((me) => {
        setRole(me.role ?? "");
        setMyUserId(me.user?.id ?? null);
      })
      .catch(() => setRole(""));
  }, []);
  const visibleTabs =
    role === "owner" || (retail && role === "supervisor")
      ? ALL_TABS
      : ACCOUNTANT_TABS;
  useEffect(() => {
    if (deepLinkApplied.current || role === null) return;
    deepLinkApplied.current = true;
    const requested = searchParams.get("tab");
    if (
      requested &&
      (ALL_TABS as readonly string[]).includes(requested) &&
      visibleTabs.includes(requested as PayrollTab)
    ) {
      setTab(requested as PayrollTab);
    }
  }, [role, searchParams, visibleTabs]);

  const loadEmployees = useCallback(async () => {
    try {
      const d = await apiGet<{ employees: Employee[] }>(`/api/payroll/employees?month=${attMonth}`);
      setEmployees(d.employees);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load employees");
    }
  }, [attMonth]);
  useEffect(() => { void loadEmployees(); }, [loadEmployees]);

  // Header refresh button: re-fetch employees in place.
  useRetailRefresh(() => loadEmployees());

  return (
    <main className="payroll-neat retail-neat retail-fit mx-auto w-full max-w-[1500px] p-6">
      <header className="flex flex-wrap items-center gap-3">
        {retail ? (
          <SidebarBackButton />
        ) : (
          <Link href="/" className="inline-flex min-h-10 items-center text-sm text-muted hover:text-ink">← Home</Link>
        )}
        <h1 className="text-xl font-semibold">Payroll & HR</h1>
        <span className="text-sm text-muted">
          Salary = base − absence deduction − advances − fines + bonuses + commission + overtime + refreshment − tracked advance (any balance carries forward). Finalized sheets post to Accounting.
        </span>
      </header>
      <OverviewHeader setError={setError} />
      <div className="mt-4 flex flex-wrap gap-2">
        {visibleTabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`min-h-10 rounded-xl px-3 py-1.5 text-sm font-medium transition duration-200 max-[1100px]:min-h-11 ${tab === t ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>
      <div className="retail-scroll mt-4 space-y-4">
        <ErrorBox error={error} />
        {notice && <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">{notice}</p>}
        {tab === "employees" && (
          <EmployeesTab employees={employees} reload={loadEmployees} setError={setError} setNotice={setNotice} retail={retail} myUserId={myUserId} myRole={role} attMonth={attMonth} setAttMonth={setAttMonth} />
        )}
        {tab === "attendance" && (
          <AttendanceTab employees={employees} setError={setError} setNotice={setNotice} easy={retail} />
        )}
        {tab === "register" && (
          <RegisterTab setError={setError} setNotice={setNotice} />
        )}
        {tab === "leaves" && (
          <LeavesTab employees={employees} setError={setError} setNotice={setNotice} />
        )}
        {tab === "adjustments" && (
          <AdjustmentsTab employees={employees} setError={setError} setNotice={setNotice} />
        )}
        {tab === "advances" && (
          <AdvancesTab employees={employees} setError={setError} setNotice={setNotice} />
        )}
        {tab === "commission" && (
          <CommissionTab setError={setError} retail={retail} />
        )}
        {tab === "sheets" && (
          <SheetsTab setError={setError} setNotice={setNotice} />
        )}
        {tab === "settings" && (
          <SettingsTab setError={setError} setNotice={setNotice} />
        )}
      </div>
    </main>
  );
}

function OverviewHeader({ setError }: { setError: (e: string | null) => void }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiGet<{ overview: Overview }>("/api/payroll/overview")
      .then((d) => { if (!cancelled) setOverview(d.overview); })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load overview");
      });
    return () => { cancelled = true; };
  }, [setError]);
  if (!overview) return null;
  const stats: { label: string; value: string }[] = [
    { label: "Workforce", value: String(overview.workforce) },
    { label: "Present today", value: String(overview.present_today) },
    { label: "On leave today", value: String(overview.on_leave_today) },
    { label: "Absent today", value: String(overview.absent_today) },
    {
      label: `Net payroll — ${overview.period}`,
      value: overview.net_payroll_finalized_paisa > 0
        ? formatPaisa(overview.net_payroll_finalized_paisa)
        : overview.net_payroll_draft_paisa > 0
          ? `${formatPaisa(overview.net_payroll_draft_paisa)} (draft)`
          : formatPaisa(0),
    },
  ];
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
      {stats.map((s) => (
        <div key={s.label} className="rounded-2xl border border-line bg-panel p-4 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">{s.label}</p>
          <p className="mt-1 text-xl font-bold tnum">{s.value}</p>
        </div>
      ))}
    </div>
  );
}

function EmployeesTab({ employees, reload, setError, setNotice, retail = false, myUserId = null, myRole = null, attMonth, setAttMonth }: {
  employees: Employee[];
  reload: () => Promise<void>;
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
  retail?: boolean;
  myUserId?: string | null;
  myRole?: string | null;
  attMonth: string;
  setAttMonth: (m: string) => void;
}) {
  // Retail staff add/delete (owner order, Dec 5, 2026): at
  // retail-family shops the owner AND the manager (supervisor) can
  // add a staff member and delete (deactivate) one from right here.
  // The APIs enforce the rails server-side (never the owner account,
  // never self, never an owner-role creation) — the buttons below
  // simply mirror them.
  const canManageStaff =
    retail && (myRole === "owner" || myRole === "supervisor");
  const [adding, setAdding] = useState(false);
  const [creatableRoles, setCreatableRoles] = useState<
    { role: string; label: string }[]
  >([]);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newRole, setNewRole] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPin, setNewPin] = useState("");
  const [editing, setEditing] = useState<Employee | null>(null);
  const [salary, setSalary] = useState("");
  const [designation, setDesignation] = useState("");
  const [basis, setBasis] = useState("30");
  const [status, setStatus] = useState("active");
  const [commission, setCommission] = useState("0");
  const [salaryType, setSalaryType] = useState<"fixed" | "per_day">("fixed");
  const [dailyRate, setDailyRate] = useState("");
  const [leaveAllowance, setLeaveAllowance] = useState("");
  const [dutyHours, setDutyHours] = useState("12");
  const [breakMinutes, setBreakMinutes] = useState("60");
  const [overtimeOn, setOvertimeOn] = useState(false);
  const [refreshment, setRefreshment] = useState("");
  const [refreshmentMode, setRefreshmentMode] = useState<"per_day" | "monthly">("per_day");
  // Record-only add (owner Dec 8, 2026): "Create login account?"
  // ticked (default) = login email + password, an account is made;
  // unticked = no account, just the payroll record.
  const [createLogin, setCreateLogin] = useState(true);
  // Owner-defined custom fields (migration 198): definitions + this
  // form's values keyed by field id.
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [showAddField, setShowAddField] = useState(false);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldType, setNewFieldType] = useState<"text" | "number" | "date" | "select">("text");
  const [newFieldOptions, setNewFieldOptions] = useState("");
  const [cardFor, setCardFor] = useState<Employee | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reloadCustomFields = useCallback(async () => {
    try {
      const d = await apiGet<{ fields: CustomField[] }>("/api/payroll/custom-fields");
      setCustomFields(d.fields ?? []);
    } catch {
      // Custom fields are additive — a load failure must not block
      // the employee form; the inputs simply stay hidden.
    }
  }, []);
  useEffect(() => { void reloadCustomFields(); }, [reloadCustomFields]);

  /** Defaults for a fresh add form, from Payroll Settings (the gate
   *  values the owner already set — duty 12h, break 60, refreshment 0
   *  — so the add form never invents its own defaults). */
  async function loadAddDefaults() {
    try {
      const d = await apiGet<{ settings: PayrollSettingsData }>("/api/payroll/settings");
      setDutyHours(String(Number(d.settings.duty_hours ?? 12)));
      setBreakMinutes(String(Number(d.settings.break_minutes ?? 60)));
      setRefreshment(d.settings.refreshment_default_paisa ? String(d.settings.refreshment_default_paisa / 100) : "");
      setRefreshmentMode(d.settings.refreshment_mode === "monthly" ? "monthly" : "per_day");
    } catch {
      setDutyHours("12");
      setBreakMinutes("60");
      setRefreshment("");
      setRefreshmentMode("per_day");
    }
  }

  function resetAddForm() {
    setNewName(""); setNewEmail(""); setNewPhone("");
    setNewPassword(""); setNewPin("");
    setCreateLogin(true);
    setDesignation(""); setSalary(""); setDailyRate("");
    setBasis("30"); setStatus("active"); setCommission("0");
    setSalaryType("fixed"); setLeaveAllowance("");
    setDutyHours("12"); setBreakMinutes("60"); setOvertimeOn(false);
    setRefreshment(""); setRefreshmentMode("per_day");
    setCustomValues({});
    setShowAddField(false); setNewFieldLabel(""); setNewFieldOptions("");
  }

  /** Shared profile validation for the add form and the edit form —
   *  the same rules, one place, so the two can never drift apart. */
  function profileValidationError(): string | null {
    const salaryPaisa = rupeesToPaisa(salary);
    const dailyPaisa = rupeesToPaisa(dailyRate);
    if (salaryType === "fixed" && (salaryPaisa === null || salaryPaisa <= 0)) {
      return "Enter the monthly salary in rupees";
    }
    if (salaryType === "per_day" && (dailyPaisa === null || dailyPaisa <= 0)) {
      return "Enter the daily rate in rupees";
    }
    if (leaveAllowance.trim() !== "") {
      const n = Number(leaveAllowance);
      if (!Number.isInteger(n) || n < 0 || n > 366) {
        return "Leave allowance must be a whole number of days per year";
      }
    }
    const commissionPct = Number(commission);
    if (!Number.isFinite(commissionPct) || commissionPct < 0 || commissionPct > 100) {
      return "Commission must be between 0 and 100 percent";
    }
    const duty = Number(dutyHours);
    if (!Number.isFinite(duty) || duty <= 0 || duty > 24) {
      return "Duty hours must be between 0 and 24";
    }
    const brk = Number(breakMinutes);
    if (!Number.isInteger(brk) || brk < 0 || brk >= 1440) {
      return "Break must be a whole number of minutes";
    }
    if (refreshment.trim() !== "") {
      const r = rupeesToPaisa(refreshment);
      if (r === null || r < 0) return "Enter the refreshment amount in rupees";
    }
    return null;
  }

  /** The profile PUT body from the shared add/edit form states. */
  function profilePayload(userId: string) {
    let salaryPaisa = rupeesToPaisa(salary);
    let dailyPaisa = rupeesToPaisa(dailyRate);
    if (salaryType === "fixed") {
      if (dailyPaisa === null) dailyPaisa = 0;
    } else if (salaryPaisa === null) salaryPaisa = 0;
    let leaveDays: number | null = null;
    if (leaveAllowance.trim() !== "") leaveDays = Number(leaveAllowance);
    let refreshmentPaisa = 0;
    if (refreshment.trim() !== "") refreshmentPaisa = rupeesToPaisa(refreshment) ?? 0;
    return {
      userId,
      designation: designation || null,
      monthlySalaryPaisa: salaryPaisa,
      salaryBasisDays: Number(basis) || 30,
      employmentStatus: status,
      commissionPercent: Number(commission),
      salaryType,
      dailyRatePaisa: dailyPaisa,
      leaveAllowanceDays: leaveDays,
      dutyHours: Number(dutyHours),
      breakMinutes: Number(breakMinutes),
      overtimeEnabled: overtimeOn,
      refreshmentPaisa,
      refreshmentMode,
      customValues,
    };
  }

  function startEdit(e: Employee) {
    setEditing(e);
    setAdding(false);
    setDetailId(null);
    setSalary(e.monthly_salary_paisa ? String(e.monthly_salary_paisa / 100) : "");
    setDesignation(e.designation ?? "");
    setBasis(String(e.salary_basis_days ?? 30));
    setStatus(e.employment_status ?? "active");
    setCommission(String(Number(e.commission_percent ?? 0)));
    setSalaryType(e.salary_type === "per_day" ? "per_day" : "fixed");
    setDailyRate(e.daily_rate_paisa ? String(e.daily_rate_paisa / 100) : "");
    setLeaveAllowance(e.leave_allowance_days != null ? String(e.leave_allowance_days) : "");
    setDutyHours(String(Number(e.duty_hours ?? 12)));
    setBreakMinutes(String(e.break_minutes ?? 60));
    setOvertimeOn(e.overtime_enabled === true);
    setRefreshment(e.refreshment_paisa ? String(e.refreshment_paisa / 100) : "");
    setRefreshmentMode(e.refreshment_mode === "monthly" ? "monthly" : "per_day");
    setCustomValues(Object.fromEntries((e.custom_values ?? []).map((v) => [v.field_id, v.value])));
  }

  async function save(ev: FormEvent) {
    ev.preventDefault();
    if (!editing) return;
    const validationError = profileValidationError();
    if (validationError) { setError(validationError); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/employees", {
        method: "PUT",
        body: JSON.stringify(profilePayload(editing.user_id)),
      });
      setNotice(`Profile saved for ${editing.full_name}`);
      setEditing(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setBusy(false); }
  }

  async function openAddForm() {
    setError(null); setNotice(null);
    setEditing(null);
    resetAddForm();
    setAdding(true);
    void loadAddDefaults();
    void reloadCustomFields();
    try {
      const d = await apiGet<{
        creatableRoles?: { role: string; label: string }[];
      }>("/api/retail/users");
      const roles = d.creatableRoles ?? [];
      setCreatableRoles(roles);
      setNewRole((prev) => prev || roles[0]?.role || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the role list");
    }
  }

  async function createStaff(ev: FormEvent) {
    ev.preventDefault();
    if (!newName.trim()) { setError("Enter the staff member's name"); return; }
    if (createLogin) {
      if (!newEmail.trim()) { setError("Enter the login email"); return; }
      if (!newRole) { setError("Choose a role"); return; }
      if (newPassword.length < 4) { setError("Password must be at least 4 characters"); return; }
      if (newPin && !/^\d{4,6}$/.test(newPin)) { setError("PIN must be 4–6 digits"); return; }
    }
    const validationError = profileValidationError();
    if (validationError) { setError(validationError); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ user_id?: string }>("/api/retail/users", {
        method: "POST",
        body: JSON.stringify(createLogin
          ? {
              name: newName.trim(),
              email: newEmail.trim(),
              phone: newPhone.trim() || null,
              role: newRole,
              password: newPassword,
              pin: newPin || null,
            }
          : {
              name: newName.trim(),
              phone: newPhone.trim() || null,
              recordOnly: true,
            }),
      });
      const name = newName.trim();
      // Capture the profile payload BEFORE resetting the form —
      // resetAddForm clears the salary/duty states the PUT reads.
      const payload = d.user_id ? profilePayload(d.user_id) : null;
      setAdding(false);
      resetAddForm();
      // The salary + duty + custom fields ride the same submit: save
      // the HR profile straight away so the member is fully set up.
      let profileSaved = false;
      if (payload) {
        try {
          await api("/api/payroll/employees", {
            method: "PUT",
            body: JSON.stringify(payload),
          });
          profileSaved = true;
        } catch {
          profileSaved = false;
        }
      }
      setNotice(profileSaved
        ? (createLogin
            ? `Staff member added: ${name} — salary and duty set`
            : `Staff member added: ${name} — record only, no login account; salary and duty set`)
        : `Staff member added: ${name} — now set the salary profile`);
      await reload();
      if (!profileSaved && d.user_id) {
        // Fall back to the old two-step flow: open the profile form
        // for the new member so nothing is left half-done.
        const fresh = await apiGet<{ employees: Employee[] }>("/api/payroll/employees");
        const emp = fresh.employees.find((x) => x.user_id === d.user_id);
        if (emp) startEdit(emp);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the staff member");
    } finally { setBusy(false); }
  }

  // Delete = deactivate (the platform's staff-removal semantics):
  // login switches off and the HR profile is marked Left, so salary
  // and attendance history stays intact. Reactivate reverses both.
  async function setStaffActive(e: Employee, active: boolean) {
    const verb = active ? "Reactivate" : "Delete";
    // Record-only members have no login account to switch off — only
    // their HR record is marked Left / Active again.
    if (e.record_only) {
      if (
        !window.confirm(
          active
            ? `Reactivate ${e.full_name}? Their record will be marked Active again (still no login account).`
            : `Delete ${e.full_name}? They have no login account — only their record will be marked as Left. Salary and attendance history stays saved.`,
        )
      ) {
        return;
      }
    } else if (
      !window.confirm(
        active
          ? `Reactivate ${e.full_name}? They will be able to log in again.`
          : `Delete ${e.full_name}? Their login will be switched off and they will be marked as Left. Salary and attendance history stays saved.`,
      )
    ) {
      return;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      if (!e.record_only) {
        await api(`/api/retail/users/${e.user_id}/active`, {
          method: "PUT",
          body: JSON.stringify({ isActive: active }),
        });
      }
      if (e.profile_id) {
        await api("/api/payroll/employees", {
          method: "PUT",
          body: JSON.stringify({
            userId: e.user_id,
            designation: e.designation,
            monthlySalaryPaisa: e.monthly_salary_paisa ?? 0,
            salaryBasisDays: e.salary_basis_days ?? 30,
            employmentStatus: active ? "active" : "left",
            commissionPercent: Number(e.commission_percent ?? 0),
            salaryType: e.salary_type === "per_day" ? "per_day" : "fixed",
            dailyRatePaisa: e.daily_rate_paisa ?? 0,
            leaveAllowanceDays: e.leave_allowance_days,
            dutyHours: Number(e.duty_hours ?? 12),
            breakMinutes: e.break_minutes ?? 60,
            overtimeEnabled: e.overtime_enabled === true,
            refreshmentPaisa: e.refreshment_paisa ?? 0,
            refreshmentMode: e.refreshment_mode === "monthly" ? "monthly" : "per_day",
            customValues: Object.fromEntries((e.custom_values ?? []).map((v) => [v.field_id, v.value])),
          }),
        });
      }
      setNotice(
        active
          ? `${e.full_name} reactivated`
          : e.record_only
            ? `${e.full_name} deleted (record marked Left)`
            : `${e.full_name} deleted (login off, marked Left)`,
      );
      void verb;
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : `${verb} failed`);
    } finally { setBusy(false); }
  }

  const rowsPaging = usePagedRows(employees ?? []);
  return (
    <Card title="Employees">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-muted">
          Attendance month
          <input
            type="month"
            value={attMonth}
            onChange={(e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) setAttMonth(e.target.value); }}
            className={inputCls}
          />
        </label>
      </div>
      {canManageStaff && !adding && (
        <div className="mb-3">
          <button type="button" className={btnCls} onClick={() => void openAddForm()}>
            Add staff member
          </button>
        </div>
      )}
      {canManageStaff && adding && (
        <form onSubmit={createStaff} onKeyDown={handleEnterToNextField} className="mb-4 grid gap-3 rounded-xl border border-line bg-gradient-to-b from-raised/70 to-panel p-4 shadow-sm sm:grid-cols-2">
          <p className="font-medium sm:col-span-2">Add staff member</p>
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line bg-inset/30 px-3 py-2 sm:col-span-2">
            <input
              type="checkbox"
              checked={createLogin}
              onChange={(e) => setCreateLogin(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-emerald-600"
            />
            <span className="text-sm">
              <span className="font-medium">Create login account</span>
              <span className="block text-xs text-muted">
                {createLogin
                  ? "This person gets a login email and password and can open the POS."
                  : "Unticked — no login account is made. The person is added to the records only (attendance + payroll) and cannot log in."}
              </span>
            </span>
          </label>
          <Field label="Full name">
            <input className={inputCls} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Ali Raza" required />
          </Field>
          <Field label="Phone (optional)">
            <input className={inputCls} value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="03xx-xxxxxxx" />
          </Field>
          {createLogin && (
            <>
              <Field label="Role">
                <select className={inputCls} value={newRole} onChange={(e) => setNewRole(e.target.value)} required>
                  {creatableRoles.map((r) => (
                    <option key={r.role} value={r.role}>{r.label}</option>
                  ))}
                </select>
              </Field>
              <Field label="Login email">
                <input className={inputCls} value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="name@shop.pk" required />
              </Field>
              <Field label="Password" hint="At least 4 characters — the staff member logs in with this.">
                <input className={inputCls} type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
              </Field>
              <Field label="PIN (optional)" hint="4–6 digits for till approvals. Leave blank for none.">
                <input className={inputCls} value={newPin} onChange={(e) => setNewPin(e.target.value)} inputMode="numeric" placeholder="e.g. 1234" />
              </Field>
            </>
          )}
          <p className="mt-1 text-sm font-medium sm:col-span-2">Salary &amp; duty — set here, no second step</p>
          <Field label="Designation">
            <input className={inputCls} value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder={retail ? "e.g. Salesman" : "e.g. Cashier"} />
          </Field>
          <Field label="Salary type">
            <div className="flex gap-2">
              {(
                [
                  ["fixed", "Fixed monthly"],
                  ["per_day", "Per day"],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSalaryType(t)}
                  className={`rounded-xl px-3 py-2 text-sm font-medium transition duration-200 ${salaryType === t ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
          {salaryType === "fixed" ? (
            <>
              <Field label="Monthly salary (Rs)">
                <input className={inputCls} value={salary} onChange={(e) => setSalary(e.target.value)} inputMode="decimal" placeholder="e.g. 30000" required />
              </Field>
              <Field label="Salary basis days" hint="Absence deduction = salary × absent ÷ basis">
                <input className={inputCls} value={basis} onChange={(e) => setBasis(e.target.value)} inputMode="numeric" />
              </Field>
            </>
          ) : (
            <Field label="Daily rate (Rs)" hint="Earned for each day worked — a half day earns half the rate. Absent days earn nothing.">
              <input className={inputCls} value={dailyRate} onChange={(e) => setDailyRate(e.target.value)} inputMode="decimal" placeholder="e.g. 1000" required />
            </Field>
          )}
          <Field label="Shift hours (duty)" hint="The full duty span including the break — overtime starts beyond it. Default from Payroll Settings.">
            <input className={inputCls} value={dutyHours} onChange={(e) => setDutyHours(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="Break (minutes)" hint="Meal/refreshment break inside the duty span.">
            <input className={inputCls} value={breakMinutes} onChange={(e) => setBreakMinutes(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Overtime" hint="Pay overtime beyond duty hours for this person (needs Advanced payroll ON in Payroll Settings).">
            <button
              type="button"
              onClick={() => setOvertimeOn((v) => !v)}
              className={`mt-1 block rounded-xl px-3 py-2 text-sm font-medium transition duration-200 ${overtimeOn ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
            >
              {overtimeOn ? "Overtime ON" : "Overtime OFF"}
            </button>
          </Field>
          <Field label="Refreshment allowance (Rs)" hint="Its own line on the salary slip — never part of the base salary. Blank or 0 = off.">
            <input className={inputCls} value={refreshment} onChange={(e) => setRefreshment(e.target.value)} inputMode="decimal" placeholder="e.g. 100" />
          </Field>
          <Field label="Refreshment paid">
            <select className={inputCls} value={refreshmentMode} onChange={(e) => setRefreshmentMode(e.target.value as "per_day" | "monthly")}>
              <option value="per_day">Per present day</option>
              <option value="monthly">Fixed monthly</option>
            </select>
          </Field>
          <Field label="Commission % on own sales" hint="Percent of this person's own paid sales added into salary runs. 0 = off.">
            <input className={inputCls} value={commission} onChange={(e) => setCommission(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="Leave allowance (days / year)" hint="Optional — leave blank when there is no fixed yearly quota.">
            <input className={inputCls} value={leaveAllowance} onChange={(e) => setLeaveAllowance(e.target.value)} inputMode="numeric" placeholder="e.g. 24" />
          </Field>
          <CustomFieldsEditor
            fields={customFields}
            values={customValues}
            onChange={setCustomValues}
            onFieldsChanged={reloadCustomFields}
            setError={setError}
            setNotice={setNotice}
          />
          <div className="flex gap-2 sm:col-span-2">
            <button className={btnCls} disabled={busy}>Add staff member</button>
            <button type="button" className={btnGhostCls} onClick={() => { setAdding(false); resetAddForm(); }}>Cancel</button>
          </div>
        </form>
      )}
      {employees.length === 0 && <EmptyNote>No users yet.</EmptyNote>}
      <div className="divide-y divide-line">
        {rowsPaging.paged.map((e) => (
          <div key={e.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div>
              <p className="font-medium">
                <button
                  type="button"
                  onClick={() => setDetailId(e.user_id)}
                  className="inline-flex min-h-10 items-center text-left font-medium text-ink underline-offset-2 hover:underline"
                  title="Open employee details"
                >
                  {e.full_name}
                </button>
                {e.staff_code && (
                  <span className="ml-2 rounded-md bg-emerald-500/15 px-1.5 py-0.5 align-middle font-mono text-xs font-semibold text-emerald-300">
                    {e.staff_code}
                  </span>
                )}
                {e.record_only && (
                  <span className="ml-2 rounded-md bg-amber-500/15 px-1.5 py-0.5 align-middle text-xs font-semibold text-amber-300">
                    Record only
                  </span>
                )}
                <span className="ml-2 text-sm font-normal text-muted">
                  {e.record_only ? "no login account" : `${e.role_name ?? "no role"} · ${e.email ?? ""}`}
                </span>
                {!e.user_active && !e.record_only && (
                  <span className="ml-2 rounded-md bg-red-500/15 px-1.5 py-0.5 align-middle text-xs font-semibold text-red-300">
                    Inactive
                  </span>
                )}
              </p>
              <p className="text-sm text-muted">
                {e.profile_id
                  ? e.salary_type === "per_day"
                    ? `${e.designation ?? "Staff"} · ${formatPaisa(e.daily_rate_paisa ?? 0)}/day · per-day wage · ${Number(e.duty_hours ?? 12)}h duty · ${e.employment_status}${Number(e.commission_percent ?? 0) > 0 ? ` · commission ${Number(e.commission_percent)}% on own sales` : ""}`
                    : `${e.designation ?? "Staff"} · ${formatPaisa(e.monthly_salary_paisa ?? 0)}/month · basis ${e.salary_basis_days} days · ${Number(e.duty_hours ?? 12)}h duty · ${e.employment_status}${Number(e.commission_percent ?? 0) > 0 ? ` · commission ${Number(e.commission_percent)}% on own sales` : ""}`
                  : "No HR profile yet"}
              </p>
              {e.attendance && (
                <p className="text-sm text-muted">
                  {`Present ${e.attendance.present} · Absent ${e.attendance.absent}${(e.attendance.autoAbsent ?? 0) > 0 ? ` (auto ${e.attendance.autoAbsent})` : ""} · Leave ${e.attendance.leave}${e.attendance.half > 0 ? ` · Half ${e.attendance.half}` : ""}${e.attendance.late > 0 ? ` · Late ${e.attendance.late}` : ""}`}
                </p>
              )}
            </div>
            <span className="flex gap-2">
              <button className={btnGhostCls} onClick={() => setDetailId(e.user_id)}>
                Details
              </button>
              {e.staff_code && (
                <button className={btnGhostCls} onClick={() => setCardFor(e)}>
                  Print card
                </button>
              )}
              <button className={btnGhostCls} onClick={() => startEdit(e)}>
                {e.profile_id ? "Edit profile" : "Add profile"}
              </button>
              {canManageStaff && e.role_name !== "owner" && e.user_id !== myUserId && (
                // Record-only members have no login switch — their
                // Delete/Reactivate follows the HR record's status.
                (e.record_only ? e.employment_status !== "left" : e.user_active) ? (
                  <button
                    className={btnGhostCls}
                    disabled={busy}
                    onClick={() => void setStaffActive(e, false)}
                  >
                    Delete
                  </button>
                ) : (
                  <button
                    className={btnGhostCls}
                    disabled={busy}
                    onClick={() => void setStaffActive(e, true)}
                  >
                    Reactivate
                  </button>
                )
              )}
            </span>
          </div>
        ))}
        {rowsPaging.pager}
      </div>
      {editing && (
        <form onSubmit={save} onKeyDown={handleEnterToNextField} className="payroll-scroll-tall mt-4 grid gap-3 overflow-auto rounded-xl border border-line bg-gradient-to-b from-raised/70 to-panel p-4 shadow-sm sm:grid-cols-2">
          <p className="font-medium sm:col-span-2">{editing.full_name} — HR profile</p>
          <Field label="Designation">
            <input className={inputCls} value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder={retail ? "e.g. Cashier" : "e.g. Head chef"} />
          </Field>
          <Field label="Salary type">
            <div className="flex gap-2">
              {(
                [
                  ["fixed", "Fixed monthly"],
                  ["per_day", "Per day"],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSalaryType(t)}
                  className={`rounded-xl px-3 py-2 text-sm font-medium transition duration-200 ${salaryType === t ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Field>
          {salaryType === "fixed" ? (
            <>
              <Field label="Monthly salary (Rs)">
                <input className={inputCls} value={salary} onChange={(e) => setSalary(e.target.value)} inputMode="decimal" required />
              </Field>
              <Field label="Salary basis days" hint="Absence deduction = salary × absent ÷ basis">
                <input className={inputCls} value={basis} onChange={(e) => setBasis(e.target.value)} inputMode="numeric" />
              </Field>
            </>
          ) : (
            <Field label="Daily rate (Rs)" hint="Earned for each day worked — a half day earns half the rate. Absent days earn nothing.">
              <input className={inputCls} value={dailyRate} onChange={(e) => setDailyRate(e.target.value)} inputMode="decimal" required />
            </Field>
          )}
          <Field label="Employment status">
            <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="active">Active</option>
              <option value="left">Left</option>
            </select>
          </Field>
          <Field label="Commission % on own sales" hint="Percent of this person's own paid sales added into salary runs. 0 = off.">
            <input className={inputCls} value={commission} onChange={(e) => setCommission(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="Leave allowance (days / year)" hint="Optional — leave blank when there is no fixed yearly quota.">
            <input className={inputCls} value={leaveAllowance} onChange={(e) => setLeaveAllowance(e.target.value)} inputMode="numeric" placeholder="e.g. 24" />
          </Field>
          <Field label="Duty hours (in to out)" hint="The full duty span including the break — overtime starts beyond it.">
            <input className={inputCls} value={dutyHours} onChange={(e) => setDutyHours(e.target.value)} inputMode="decimal" />
          </Field>
          <Field label="Break (minutes)" hint="Meal/refreshment break inside the duty span.">
            <input className={inputCls} value={breakMinutes} onChange={(e) => setBreakMinutes(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Overtime" hint="Pay overtime beyond duty hours for this person (needs Advanced payroll ON in Payroll Settings).">
            <button
              type="button"
              onClick={() => setOvertimeOn((v) => !v)}
              className={`mt-1 block rounded-xl px-3 py-2 text-sm font-medium transition duration-200 ${overtimeOn ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
            >
              {overtimeOn ? "Overtime ON" : "Overtime OFF"}
            </button>
          </Field>
          <Field label="Refreshment allowance (Rs)" hint="Its own line on the salary slip — never part of the base salary. Blank or 0 = off.">
            <input className={inputCls} value={refreshment} onChange={(e) => setRefreshment(e.target.value)} inputMode="decimal" placeholder="e.g. 100" />
          </Field>
          <Field label="Refreshment paid">
            <select className={inputCls} value={refreshmentMode} onChange={(e) => setRefreshmentMode(e.target.value as "per_day" | "monthly")}>
              <option value="per_day">Per present day</option>
              <option value="monthly">Fixed monthly</option>
            </select>
          </Field>
          <CustomFieldsEditor
            fields={customFields}
            values={customValues}
            onChange={setCustomValues}
            onFieldsChanged={reloadCustomFields}
            setError={setError}
            setNotice={setNotice}
          />
          <div className="flex gap-2 sm:col-span-2">
            <button className={btnCls} disabled={busy}>Save profile</button>
            <button type="button" className={btnGhostCls} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}
      {cardFor && <EmployeeCardOverlay employee={cardFor} onClose={() => setCardFor(null)} />}
      {detailId && (
        <EmployeeDetailModal
          userId={detailId}
          onClose={() => setDetailId(null)}
          onEdit={() => {
            const emp = employees.find((x) => x.user_id === detailId);
            if (emp) startEdit(emp);
          }}
        />
      )}
    </Card>
  );
}

/** Owner-defined custom employee fields (migration 198, owner Dec 8,
 *  2026): the inputs for this form's values plus the "Add field"
 *  creator, so the owner builds his own fields while completing the
 *  form. Shared by the add form and the profile edit form. */
function CustomFieldsEditor({ fields, values, onChange, onFieldsChanged, setError, setNotice }: {
  fields: CustomField[];
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  onFieldsChanged: () => Promise<void>;
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [label, setLabel] = useState("");
  const [type, setType] = useState<"text" | "number" | "date" | "select">("text");
  const [options, setOptions] = useState("");
  const [busy, setBusy] = useState(false);

  async function createField() {
    if (!label.trim()) { setError("Enter a name for the new field"); return; }
    const parsedOptions = options.split(",").map((o) => o.trim()).filter(Boolean);
    setBusy(true);
    try {
      await api("/api/payroll/custom-fields", {
        method: "POST",
        body: JSON.stringify({ label: label.trim(), fieldType: type, options: parsedOptions }),
      });
      setNotice(`Field added: ${label.trim()}`);
      setLabel(""); setOptions(""); setType("text"); setShowAdd(false);
      await onFieldsChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not add the field");
    } finally { setBusy(false); }
  }

  async function deleteField(f: CustomField) {
    if (!window.confirm(`Delete the "${f.label}" field? Its saved values will be removed too.`)) return;
    setBusy(true);
    try {
      await api(`/api/payroll/custom-fields/${f.id}`, { method: "DELETE" });
      setNotice(`Field deleted: ${f.label}`);
      await onFieldsChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the field");
    } finally { setBusy(false); }
  }

  return (
    <div className="sm:col-span-2">
      <p className="text-sm font-medium">Extra fields</p>
      {fields.length === 0 && !showAdd && (
        <p className="mt-1 text-xs text-muted">No extra fields yet — add your own below if you need one.</p>
      )}
      {fields.length > 0 && (
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <Field key={f.id} label={f.label}>
              <div className="flex items-center gap-2">
                {f.field_type === "select" ? (
                  <select
                    className={inputCls}
                    value={values[f.id] ?? ""}
                    onChange={(e) => onChange({ ...values, [f.id]: e.target.value })}
                  >
                    <option value="">—</option>
                    {f.options.map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    className={inputCls}
                    type={f.field_type === "number" ? "number" : f.field_type === "date" ? "date" : "text"}
                    value={values[f.id] ?? ""}
                    onChange={(e) => onChange({ ...values, [f.id]: e.target.value })}
                    inputMode={f.field_type === "number" ? "decimal" : undefined}
                  />
                )}
                <button
                  type="button"
                  className={btnGhostCls}
                  title={`Delete the "${f.label}" field`}
                  onClick={() => void deleteField(f)}
                  disabled={busy}
                >
                  ×
                </button>
              </div>
            </Field>
          ))}
        </div>
      )}
      {!showAdd ? (
        <button type="button" className={`${btnGhostCls} mt-2`} onClick={() => setShowAdd(true)}>
          + Add field
        </button>
      ) : (
        <div className="mt-2 grid gap-3 rounded-xl border border-line bg-inset/30 p-3 sm:grid-cols-2">
          <Field label="Field name">
            <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Father name" />
          </Field>
          <Field label="Field type">
            <select className={inputCls} value={type} onChange={(e) => setType(e.target.value as "text" | "number" | "date" | "select")}>
              <option value="text">Text</option>
              <option value="number">Number</option>
              <option value="date">Date</option>
              <option value="select">Dropdown</option>
            </select>
          </Field>
          {type === "select" && (
            <Field label="Dropdown options" hint="Separate options with commas.">
              <input className={inputCls} value={options} onChange={(e) => setOptions(e.target.value)} placeholder="e.g. Morning, Evening, Night" />
            </Field>
          )}
          <div className="flex items-end gap-2 sm:col-span-2">
            <button type="button" className={btnCls} disabled={busy} onClick={() => void createField()}>
              Add this field
            </button>
            <button type="button" className={btnGhostCls} onClick={() => { setShowAdd(false); setLabel(""); setOptions(""); }}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Paisa with the fraction always shown — for the per-day figure,
 *  where the paisa part IS the point (Rs 666.67, not Rs 667). */
const formatPaisaExact = (paisa: number) =>
  `Rs ${(paisa / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">{title}</h3>
      <div className="mt-1.5 divide-y divide-line rounded-xl border border-line bg-inset/30 px-3.5">
        {children}
      </div>
    </section>
  );
}

function DetailRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 text-sm">
      <span className="text-muted">{label}</span>
      <span className={`text-right tnum ${strong ? "font-semibold text-ink" : "text-ink2"}`}>{value}</span>
    </div>
  );
}

/** The printable employee card (191, Candela parity): name, staff
 *  code and a real Code 128 barcode of the staff code — scanning it
 *  at the till punches the member in/out (Today Attendance). Same
 *  print machinery as the salary slip (.receipt-print isolation). */
function EmployeeCardOverlay({ employee, onClose }: {
  employee: Employee;
  onClose: () => void;
}) {
  return (
    <Modal>
      <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 p-4" onClick={onClose}>
        <div className="mx-auto w-full max-w-md" onClick={(e) => e.stopPropagation()}>
          <div className="no-print mb-4 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-white">
              Employee card — {employee.full_name}
            </h2>
            <div className="flex gap-2">
              <button
                onClick={() => window.print()}
                className="rounded-xl bg-[var(--brand-solid-600)] px-4 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow transition hover:bg-[var(--brand-solid-500)]"
              >
                Print
              </button>
              <button
                onClick={onClose}
                className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
              >
                Close
              </button>
            </div>
          </div>
          <div className="receipt-print mx-auto w-full max-w-[420px] rounded-2xl bg-white p-6 font-sans text-neutral-900 shadow-2xl">
            <p className="text-center text-[11px] font-bold uppercase tracking-[0.2em] text-neutral-500">
              Employee Card
            </p>
            <p className="mt-2 text-center text-xl font-bold leading-6">{employee.full_name}</p>
            <p className="mt-1 text-center text-sm text-neutral-600">
              {employee.designation ?? employee.role_name ?? "Staff"}
              {employee.staff_code ? ` · ${employee.staff_code}` : ""}
            </p>
            <div className="mt-4 flex justify-center">
              <BarcodeSvg value={employee.staff_code ?? ""} height={72} moduleWidth={2} />
            </div>
            <p className="mt-3 text-center text-[11px] text-neutral-500">
              Scan at the till to punch in / out.
            </p>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function EmployeeDetailModal({ userId, onClose, onEdit }: {
  userId: string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const [data, setData] = useState<EmployeeDetailData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [slip, setSlip] = useState<SalarySlipData | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiGet<{ detail: EmployeeDetailData }>(`/api/payroll/employees/${userId}/detail`)
      .then((d) => { if (!cancelled) setData(d.detail); })
      .catch((e) => { if (!cancelled) setErr(e instanceof Error ? e.message : "Failed to load details"); });
    return () => { cancelled = true; };
  }, [userId]);

  async function printSlip() {
    if (!data) return;
    try {
      const d = await apiGet<{ slip: SalarySlipData }>(
        `/api/payroll/employees/${userId}/slip?period=${data.period}`,
      );
      setSlip(d.slip);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load salary slip");
    }
  }

  const p = data?.profile ?? null;
  const s = data?.salary ?? null;
  const a = data?.accrued ?? null;
  const lines: { label: string; amount: number; sign: "" | "−" | "+"; show: boolean }[] = a && s ? [
    {
      label: s.salary_type === "per_day" ? "Earned so far (days worked × daily rate)" : "Base salary",
      amount: a.base_paisa, sign: "", show: true,
    },
    { label: "Absence deduction", amount: a.absence_deduction_paisa, sign: "−", show: a.absence_deduction_paisa !== 0 },
    { label: "Advances (this month)", amount: a.advances_paisa, sign: "−", show: a.advances_paisa !== 0 },
    { label: "Fines", amount: a.fines_paisa, sign: "−", show: a.fines_paisa !== 0 },
    { label: "Bonuses", amount: a.bonuses_paisa, sign: "+", show: a.bonuses_paisa !== 0 },
    {
      label: `Commission${a.commission_sales_paisa > 0 ? ` (on sales of ${formatPaisa(a.commission_sales_paisa)})` : ""}`,
      amount: a.commission_paisa, sign: "+", show: a.commission_paisa !== 0,
    },
    {
      label: `Overtime (${a.overtime_hours} hrs)`,
      amount: a.overtime_paisa, sign: "+", show: a.overtime_paisa !== 0,
    },
    {
      label: "Refreshment allowance",
      amount: a.refreshment_paisa, sign: "+", show: a.refreshment_paisa !== 0,
    },
    {
      label: `Advance balance deducted (of ${formatPaisa(a.staff_advance_outstanding_paisa)} outstanding)`,
      amount: a.staff_advance_deduction_paisa, sign: "−", show: a.staff_advance_deduction_paisa !== 0,
    },
    {
      label: `Staff self orders deducted (of ${formatPaisa(a.self_order_outstanding_paisa)} due)`,
      amount: a.self_order_deduction_paisa, sign: "−", show: a.self_order_deduction_paisa !== 0,
    },
  ] : [];

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-3 sm:p-4" onClick={onClose}>
        <div
          className="panel-sheen max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">
                {p?.full_name ?? "Employee"}
                {p?.staff_code && (
                  <span className="ml-2 rounded-md bg-emerald-500/15 px-1.5 py-0.5 align-middle font-mono text-xs font-semibold text-emerald-300">
                    {p.staff_code}
                  </span>
                )}
              </h2>
              {p && (
                <p className="text-sm capitalize text-muted">
                  {p.record_only ? "Record only — no login account" : (p.role_name ?? "no role")}
                  {p.profile_id ? ` · ${p.employment_status}` : ""}
                  {!p.user_active && !p.record_only ? " · login disabled" : ""}
                </p>
              )}
            </div>
            <DialogCloseButton onClose={onClose} />
          </div>

          {err && <div className="mt-3"><ErrorBox error={err} /></div>}
          {!data && !err && <p className="mt-4 text-sm text-muted">Loading…</p>}

          {data && p && (
            <>
              <DetailSection title="Profile">
                {p.designation && <DetailRow label="Designation" value={p.designation} />}
                {p.email && <DetailRow label="Email" value={p.email} />}
                {p.phone && <DetailRow label="Phone" value={p.phone} />}
                {p.record_only && (
                  <DetailRow label="Login account" value="No login account — record only" />
                )}
                <DetailRow
                  label="Status"
                  value={p.profile_id ? (p.employment_status === "left" ? "Left" : "Active") : "No HR profile yet"}
                />
                {p.join_date && <DetailRow label="Joined" value={p.join_date} />}
                {(p.custom_values ?? []).map((v) => (
                  <DetailRow key={v.field_id} label={v.label} value={v.value} />
                ))}
              </DetailSection>

              {s ? (
                <DetailSection title="Salary">
                  <DetailRow label="Salary type" value={s.salary_type === "per_day" ? "Per day" : "Fixed monthly"} />
                  {s.salary_type === "per_day" ? (
                    <DetailRow label="Daily rate" value={formatPaisa(s.daily_rate_paisa)} />
                  ) : (
                    <>
                      <DetailRow label="Monthly salary" value={formatPaisa(s.monthly_salary_paisa)} />
                      <DetailRow label="Salary basis" value={`${s.salary_basis_days} days`} />
                    </>
                  )}
                  <DetailRow label="Per-day salary" value={formatPaisaExact(s.per_day_paisa)} strong />
                  {s.commission_percent > 0 && (
                    <DetailRow label="Commission" value={`${s.commission_percent}% on own sales`} />
                  )}
                  <DetailRow
                    label="Duty"
                    value={`${s.duty_hours}h incl. ${s.break_minutes} min break${s.overtime_enabled ? " · overtime ON" : ""}`}
                  />
                  {s.refreshment_paisa > 0 && (
                    <DetailRow
                      label="Refreshment"
                      value={`${formatPaisa(s.refreshment_paisa)} ${s.refreshment_mode === "monthly" ? "monthly" : "per present day"}`}
                    />
                  )}
                </DetailSection>
              ) : (
                <p className="mt-4 rounded-xl border border-line bg-inset/30 px-3.5 py-2.5 text-sm text-muted">
                  No HR profile yet — add one to start this employee&rsquo;s salary, leave and advance records.
                </p>
              )}

              {a && (
                <>
                  <DetailSection title={`This month — ${data.period}`}>
                    <div className="grid grid-cols-3 gap-2 py-2.5 text-center">
                      {[
                        ["Present", a.days_present],
                        ["Absent", a.days_absent],
                        ["On leave", a.days_leave],
                      ].map(([label, v]) => (
                        <div key={label as string}>
                          <p className="text-base font-bold tnum">{v}</p>
                          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">{label}</p>
                        </div>
                      ))}
                    </div>
                  </DetailSection>
                  <DetailSection title={a.finalized ? "Salary — finalized" : "Salary accrued so far"}>
                    {lines.filter((l) => l.show).map((l) => (
                      <DetailRow
                        key={l.label}
                        label={l.label}
                        value={`${l.sign}${l.sign ? " " : ""}${formatPaisa(l.amount)}`}
                      />
                    ))}
                    <DetailRow
                      label={a.finalized ? "Net pay (finalized)" : "Estimated net so far"}
                      value={formatPaisa(a.net_paisa)}
                      strong
                    />
                  </DetailSection>
                  {!a.finalized && (
                    <p className="mt-2 text-xs text-muted">
                      Estimate from the records so far — the same computation the salary sheet runs.
                      Figures freeze when the month&rsquo;s sheet is finalized.
                    </p>
                  )}
                </>
              )}

              <DetailSection title="Money">
                <DetailRow label="Advances outstanding" value={formatPaisa(data.money.advances_outstanding_paisa)} />
                <DetailRow label="Staff self-order dues" value={formatPaisa(data.money.self_order_outstanding_paisa)} />
                <DetailRow label="Bonuses this month" value={formatPaisa(data.money.bonuses_this_month_paisa)} />
              </DetailSection>

              <DetailSection title="Leaves">
                <DetailRow label="Taken this month" value={`${data.leaves.taken_this_month} day${data.leaves.taken_this_month === 1 ? "" : "s"}`} />
                <DetailRow label="Taken this year" value={`${data.leaves.taken_this_year} day${data.leaves.taken_this_year === 1 ? "" : "s"}`} />
                {data.leaves.allowance_days !== null && (
                  <>
                    <DetailRow label="Yearly allowance" value={`${data.leaves.allowance_days} days`} />
                    <DetailRow label="Remaining this year" value={`${data.leaves.remaining_days} day${data.leaves.remaining_days === 1 ? "" : "s"}`} strong />
                  </>
                )}
              </DetailSection>

              <div className="mt-5 flex gap-2">
                <button className={btnCls} onClick={onEdit}>
                  {p.profile_id ? "Edit profile" : "Add profile"}
                </button>
                {a && (
                  <button type="button" className={btnGhostCls} onClick={() => void printSlip()}>
                    Print slip
                  </button>
                )}
                <button type="button" className={btnGhostCls} onClick={onClose}>Close</button>
              </div>
            </>
          )}
        </div>
      </div>
      {slip && <SalarySlipOverlay slip={slip} onClose={() => setSlip(null)} />}
    </Modal>
  );
}

/** Worked hours for one day's clock pair (span − break), for display. */
function workedHoursLabel(
  clockIn: string | null | undefined,
  clockOut: string | null | undefined,
  breakMinutes: number,
): string | null {
  if (!clockIn || !clockOut) return null;
  const span = Math.floor((new Date(clockOut).getTime() - new Date(clockIn).getTime()) / 60_000);
  if (span <= 0) return null;
  const worked = Math.max(0, span - breakMinutes);
  const h = Math.floor(worked / 60);
  const m = worked % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function AttendanceTab({ employees, setError, setNotice, easy = false }: {
  employees: Employee[];
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
  // Retail family: the extra-simple view (big IN/OUT buttons,
  // one-tap Present/Absent, plain words). Same APIs, same rules —
  // presentation only. Restaurant tenants keep the classic view.
  easy?: boolean;
}) {
  const [date, setDate] = useState(todayStr());
  const [records, setRecords] = useState<AttRecord[]>([]);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [pin, setPin] = useState("");
  const [scan, setScan] = useState("");
  const [settings, setSettings] = useState<PayrollSettingsData | null>(null);
  const [busy, setBusy] = useState(false);
  const isToday = date === todayStr();

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ records: AttRecord[] }>(`/api/payroll/attendance?date=${date}`);
      setRecords(d.records);
      setMarks(Object.fromEntries(d.records.map((r) => [r.user_id, r.status])));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load attendance");
    }
  }, [date, setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch attendance in place.
  useRetailRefresh(() => load());
  useEffect(() => {
    apiGet<{ settings: PayrollSettingsData }>("/api/payroll/settings")
      .then((d) => setSettings(d.settings))
      .catch(() => setSettings(null));
  }, []);

  async function clock(action: "in" | "out") {
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/attendance/clock", {
        method: "POST", body: JSON.stringify({ action }),
      });
      setNotice(action === "in" ? "Clocked in" : "Clocked out");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Clock failed");
    } finally { setBusy(false); }
  }

  async function punch(body: { userId?: string; staffCode?: string; action?: "in" | "out" }) {
    if (!pin) { setError("Enter the supervisor PIN to punch staff in/out"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ action: string; full_name: string }>("/api/payroll/attendance/punch", {
        method: "POST", body: JSON.stringify({ ...body, pin }),
      });
      setNotice(`${d.full_name} — punched ${d.action === "in" ? "IN" : "OUT"}`);
      setScan("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Punch failed");
    } finally { setBusy(false); }
  }

  // One-tap mark for the easy view: tap Present/Absent/Leave/Half
  // and it saves at once (no select + Save two-step).
  async function markStatus(userId: string, status: string, name: string) {
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/attendance", {
        method: "POST",
        body: JSON.stringify({ userId, workDate: date, status }),
      });
      const label = status === "present" ? "Present" : status === "absent" ? "Absent" : status === "leave" ? "On leave" : "Half day";
      setNotice(`${name} — marked ${label}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mark failed");
    } finally { setBusy(false); }
  }

  async function mark(userId: string) {
    const status = marks[userId];
    if (!status) { setError("Pick a status first"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/attendance", {
        method: "POST",
        body: JSON.stringify({ userId, workDate: date, status }),
      });
      setNotice("Attendance saved");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Mark failed");
    } finally { setBusy(false); }
  }

  const byUser = new Map(records.map((r) => [r.user_id, r]));
  const counts = { present: 0, absent: 0, leave: 0, half: 0, notIn: 0 };
  for (const e of employees) {
    // Inactive staff never count toward today's board (audit fix,
    // Dec 6, 2026: they showed IN/OUT buttons that dead-ended on
    // "Staff member not found").
    if (!e.user_active) continue;
    const r = byUser.get(e.user_id);
    if (!r) counts.notIn += 1;
    else if (r.status === "present") counts.present += 1;
    else if (r.status === "absent") counts.absent += 1;
    else if (r.status === "leave") counts.leave += 1;
    else if (r.status === "half") counts.half += 1;
  }
  const dutyStartMin = settings
    ? Number(settings.duty_start_time.slice(0, 2)) * 60 + Number(settings.duty_start_time.slice(3, 5))
    : null;
  const isLate = (r: AttRecord | undefined): boolean => {
    if (!r?.clock_in_at || dutyStartMin === null || !settings) return false;
    const d = new Date(r.clock_in_at);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(d);
    const mins = (Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24) * 60
      + Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return mins > dutyStartMin + settings.late_grace_minutes;
  };

  if (easy) {
    const bigInCls = "min-h-12 min-w-24 rounded-xl bg-emerald-600 px-6 py-3 text-lg font-bold text-white shadow transition duration-200 hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-50";
    const bigOutCls = "min-h-12 min-w-24 rounded-xl bg-amber-600 px-6 py-3 text-lg font-bold text-white shadow transition duration-200 hover:bg-amber-500 active:scale-[0.98] disabled:opacity-50";
    const markBtn = (active: boolean) =>
      `min-h-10 rounded-lg px-3 py-2 text-sm font-semibold transition duration-200 active:scale-[0.98] disabled:opacity-50 ${active ? "bg-grad-primary text-white shadow" : "border border-line bg-panel text-ink2 hover:bg-raised hover:text-ink"}`;
    const statusOf = (r: AttRecord | undefined): { label: string; cls: string } => {
      if (!r) return { label: "Not in yet", cls: "text-muted" };
      if (r.status === "present") return isLate(r)
        ? { label: "Late", cls: "text-amber-300" }
        : { label: "Present", cls: "text-emerald-300" };
      if (r.status === "absent") return { label: "Absent", cls: "text-red-300" };
      if (r.status === "leave") return { label: "On leave", cls: "text-sky-300" };
      return { label: "Half day", cls: "text-amber-300" };
    };
    return (
      <Card title="Today Attendance" action={
        <span className="flex gap-2">
          <button className={btnGhostCls} disabled={busy} onClick={() => void clock("in")}>Clock me in</button>
          <button className={btnGhostCls} disabled={busy} onClick={() => void clock("out")}>Clock me out</button>
        </span>
      }>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm font-medium">
            Day
            <input type="date" className="ml-2 rounded-lg border border-line px-3 py-1.5" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <span className="flex flex-wrap gap-1.5 text-sm">
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300">Present {counts.present + counts.half}</span>
            <span className="rounded-full bg-red-500/15 px-2.5 py-1 font-semibold text-red-300">Absent {counts.absent}</span>
            <span className="rounded-full bg-sky-500/15 px-2.5 py-1 font-semibold text-sky-300">On leave {counts.leave}</span>
            <span className="rounded-full bg-amber-500/15 px-2.5 py-1 font-semibold text-amber-300">Not in yet {counts.notIn}</span>
          </span>
        </div>
        {isToday && (
          <div className="mt-3 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-inset/40 p-3">
            <Field label="Supervisor PIN" hint="Type the PIN once, then press IN or OUT next to the name.">
              <input
                type="password" inputMode="numeric" className={`${inputCls} w-40`}
                value={pin} onChange={(e) => setPin(e.target.value)}
                placeholder="PIN" autoComplete="off"
              />
            </Field>
            <Field label="Staff card" hint="Or scan the staff card — first scan IN, second scan OUT.">
              <input
                className={`${inputCls} w-56`} value={scan}
                onChange={(e) => setScan(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && scan.trim()) {
                    e.preventDefault();
                    void punch({ staffCode: scan.trim() });
                  }
                }}
                placeholder="Staff code"
                autoComplete="off"
              />
            </Field>
          </div>
        )}
        <div className="payroll-scroll mt-3 divide-y divide-line">
          {employees.map((e) => {
            const r = byUser.get(e.user_id);
            const worked = workedHoursLabel(r?.clock_in_at, r?.clock_out_at, e.break_minutes ?? settings?.break_minutes ?? 60);
            const st = statusOf(r);
            const punchedIn = Boolean(r?.clock_in_at) && !r?.clock_out_at;
            const done = Boolean(r?.clock_in_at) && Boolean(r?.clock_out_at);
            // Inactive staff: no punch, no marks — the punch API
            // refuses them ("Staff member not found"), so the
            // buttons were a dead end (audit fix, Dec 6, 2026).
            if (!e.user_active) {
              return (
                <div key={e.user_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 opacity-60">
                  <div className="min-w-48 flex-1">
                    <p className="text-lg font-semibold leading-tight">
                      {e.full_name}
                      {e.staff_code && <span className="ml-2 font-mono text-xs font-normal text-muted">{e.staff_code}</span>}
                    </p>
                  </div>
                  <span className="rounded-full bg-inset px-2.5 py-1 text-sm font-semibold text-faint">Inactive</span>
                </div>
              );
            }
            return (
              <div key={e.user_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-48 flex-1">
                  <p className="text-lg font-semibold leading-tight">
                    {e.full_name}
                    {e.staff_code && <span className="ml-2 font-mono text-xs font-normal text-muted">{e.staff_code}</span>}
                  </p>
                  <p className="mt-0.5 text-sm">
                    <span className={`font-bold ${st.cls}`}>{st.label}</span>
                    <span className="text-muted">
                      {r?.clock_in_at ? ` · In ${new Date(r.clock_in_at).toLocaleTimeString()}` : ""}
                      {r?.clock_out_at ? ` · Out ${new Date(r.clock_out_at).toLocaleTimeString()}` : ""}
                      {worked ? ` · Worked ${worked}` : ""}
                    </span>
                  </p>
                </div>
                {isToday && (
                  done ? (
                    <span className="min-w-24 text-center text-sm font-semibold text-muted">Done for today</span>
                  ) : (
                    <button
                      className={punchedIn ? bigOutCls : bigInCls}
                      disabled={busy}
                      onClick={() => void punch({ userId: e.user_id, action: punchedIn ? "out" : "in" })}
                    >
                      {punchedIn ? "OUT" : "IN"}
                    </button>
                  )
                )}
                <span className="flex gap-1.5" aria-label={`Mark ${e.full_name}`}>
                  <button className={markBtn(r?.status === "present")} disabled={busy} onClick={() => void markStatus(e.user_id, "present", e.full_name)}>Present</button>
                  <button className={markBtn(r?.status === "absent")} disabled={busy} onClick={() => void markStatus(e.user_id, "absent", e.full_name)}>Absent</button>
                  <button className={markBtn(r?.status === "leave")} disabled={busy} onClick={() => void markStatus(e.user_id, "leave", e.full_name)}>Leave</button>
                  <button className={markBtn(r?.status === "half")} disabled={busy} onClick={() => void markStatus(e.user_id, "half", e.full_name)}>Half</button>
                </span>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-sm text-muted">
          Only marked days count in salary. A day left unmarked is never counted as absent.
        </p>
      </Card>
    );
  }

  return (
    <Card title="Today Attendance" action={
      <span className="flex gap-2">
        <button className={btnGhostCls} disabled={busy} onClick={() => void clock("in")}>Clock me in</button>
        <button className={btnGhostCls} disabled={busy} onClick={() => void clock("out")}>Clock me out</button>
      </span>
    }>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium">
          Day
          <input type="date" className="ml-2 rounded-lg border border-line px-3 py-1.5" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <span className="flex flex-wrap gap-1.5 text-xs">
          <span className="rounded-full bg-emerald-500/15 px-2 py-1 font-medium text-emerald-300">Present {counts.present + counts.half}</span>
          <span className="rounded-full bg-red-500/15 px-2 py-1 font-medium text-red-300">Absent {counts.absent}</span>
          <span className="rounded-full bg-sky-500/15 px-2 py-1 font-medium text-sky-300">On leave {counts.leave}</span>
          <span className="rounded-full bg-amber-500/15 px-2 py-1 font-medium text-amber-300">Not in yet {counts.notIn}</span>
        </span>
      </div>
      {isToday && (
        <div className="mt-3 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-inset/40 p-3">
          <Field label="Supervisor PIN (to punch staff)">
            <input
              type="password" inputMode="numeric" className={`${inputCls} w-40`}
              value={pin} onChange={(e) => setPin(e.target.value)}
              placeholder="PIN" autoComplete="off"
            />
          </Field>
          <Field label="Scan employee card" hint="Scan the barcode card, or type the staff code and press Enter — first scan IN, second scan OUT.">
            <input
              className={`${inputCls} w-56`} value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && scan.trim()) {
                  e.preventDefault();
                  void punch({ staffCode: scan.trim() });
                }
              }}
              placeholder="Staff code"
              autoComplete="off"
            />
          </Field>
        </div>
      )}
      <div className="payroll-scroll mt-3 divide-y divide-line">
        {employees.map((e) => {
          const r = byUser.get(e.user_id);
          const worked = workedHoursLabel(r?.clock_in_at, r?.clock_out_at, e.break_minutes ?? settings?.break_minutes ?? 60);
          const late = isLate(r);
          const punchedIn = Boolean(r?.clock_in_at) && !r?.clock_out_at;
          const done = Boolean(r?.clock_in_at) && Boolean(r?.clock_out_at);
          // Inactive staff: no punch, no marks (audit fix, Dec 6,
          // 2026 — the buttons dead-ended on "Staff member not
          // found").
          if (!e.user_active) {
            return (
              <div key={e.user_id} className="flex flex-wrap items-center gap-2 py-2 opacity-60">
                <span className="w-44 font-medium">
                  {e.full_name}
                  {e.staff_code && <span className="ml-1.5 font-mono text-xs font-normal text-muted">{e.staff_code}</span>}
                </span>
                <span className="rounded-full bg-inset px-2 py-0.5 text-xs font-medium text-faint">Inactive</span>
              </div>
            );
          }
          return (
            <div key={e.user_id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="w-44 font-medium">
                {e.full_name}
                {e.staff_code && <span className="ml-1.5 font-mono text-xs font-normal text-muted">{e.staff_code}</span>}
              </span>
              <span className="w-64 text-sm text-muted">
                {r?.clock_in_at ? `in ${new Date(r.clock_in_at).toLocaleTimeString()}` : "—"}
                {r?.clock_out_at ? ` · out ${new Date(r.clock_out_at).toLocaleTimeString()}` : ""}
                {worked ? ` · worked ${worked}` : ""}
              </span>
              {r && (
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.status === "present" ? (late ? "bg-amber-500/15 text-amber-300" : "bg-emerald-500/15 text-emerald-300") : r.status === "absent" ? "bg-red-500/15 text-red-300" : r.status === "leave" ? "bg-sky-500/15 text-sky-300" : "bg-amber-500/15 text-amber-300"}`}>
                  {r.status === "present" ? (late ? "Late" : "Present") : r.status === "leave" ? "On leave" : r.status === "half" ? "Half day" : "Absent"}
                </span>
              )}
              {isToday && !done && (
                <button
                  className={punchedIn ? btnGhostCls : btnCls}
                  disabled={busy}
                  onClick={() => void punch({ userId: e.user_id, action: punchedIn ? "out" : "in" })}
                >
                  {punchedIn ? "OUT" : "IN"}
                </button>
              )}
              <select
                className="rounded-lg border border-line px-2 py-1.5 text-sm"
                value={marks[e.user_id] ?? ""}
                onChange={(ev) => setMarks((m) => ({ ...m, [e.user_id]: ev.target.value }))}
              >
                <option value="">— unmarked —</option>
                <option value="present">Present</option>
                <option value="absent">Absent</option>
                <option value="leave">On leave</option>
                <option value="half">Half day</option>
              </select>
              <button className={btnGhostCls} disabled={busy} onClick={() => void mark(e.user_id)}>Save</button>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted">
        A past workday with no record at all counts as auto absent on the salary sheet and
        deducts one day&rsquo;s salary (monthly salary ÷ basis days, default 30) — mark or
        correct the day here or in the Month Register and the auto absent goes away.
        Approved leave writes itself here as “On leave” and never deducts. Punching for a staff
        member needs the supervisor PIN; the approver is recorded in the audit log.
      </p>
    </Card>
  );
}

const REGISTER_CODE_CLS: Record<string, string> = {
  P: "bg-emerald-500/15 text-emerald-300",
  L: "bg-amber-500/15 text-amber-300",
  H: "bg-amber-500/15 text-amber-300",
  A: "bg-red-500/15 text-red-300",
  AA: "bg-red-500/10 text-red-300/80 ring-1 ring-inset ring-red-400/30",
  LV: "bg-sky-500/15 text-sky-300",
  OFF: "bg-inset text-faint",
  "": "text-faint",
};

function RegisterTab({ setError, setNotice }: {
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<RegisterData | null>(null);
  const [cell, setCell] = useState<{ emp: RegisterEmployeeRow; day: RegisterDayCell } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ register: RegisterData }>(`/api/payroll/register?month=${month}`);
      setData(d.register);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the register");
    }
  }, [month, setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch the register in place.
  useRetailRefresh(() => load());

  return (
    <Card title="Month Register" action={
      <span className="flex items-center gap-2">
        <input
          type="month" className="rounded-lg border border-line px-3 py-1.5 text-sm"
          value={month} onChange={(e) => setMonth(e.target.value)}
        />
        <button type="button" className={btnGhostCls} onClick={() => window.print()}>Print register</button>
      </span>
    }>
      {!data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : data.employees.length === 0 ? (
        <EmptyNote>No active staff yet.</EmptyNote>
      ) : (
        <>
          <div className="payroll-scroll-tall overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-inset/80">
                <tr>
                  <th className="sticky left-0 bg-inset px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Staff</th>
                  {data.employees[0].days.map((d) => (
                    <th key={d.date} className="px-1 py-1.5 text-center text-[10px] font-semibold text-faint">
                      {Number(d.date.slice(8, 10))}
                    </th>
                  ))}
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">P</th>
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">L</th>
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">A</th>
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Leave</th>
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Worked</th>
                  <th className="px-2 py-1.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">OT</th>
                </tr>
              </thead>
              <tbody>
                {data.employees.map((emp) => (
                  <tr key={emp.user_id} className="border-b border-line">
                    <td className="sticky left-0 whitespace-nowrap bg-panel px-2 py-1 font-medium text-ink">
                      {emp.full_name}
                      {emp.staff_code && <span className="ml-1 font-mono text-[10px] font-normal text-muted">{emp.staff_code}</span>}
                    </td>
                    {emp.days.map((d) => (
                      <td key={d.date} className="px-0 py-1 text-center">
                        <button
                          type="button"
                          onClick={() => setCell({ emp, day: d })}
                          className={`inline-flex h-6 min-w-5 items-center justify-center rounded px-0.5 text-[10px] font-semibold ${REGISTER_CODE_CLS[d.code] ?? ""}`}
                          title={`${d.date}${d.auto_absent ? " · auto absent (no punch)" : d.status ? ` · ${d.status}` : ""}${d.incomplete ? ` · ${d.incomplete}` : ""}${d.overtime_minutes > 0 ? ` · OT ${(d.overtime_minutes / 60).toFixed(1)}h` : ""}`}
                        >
                          {d.code === "OFF" ? "·" : d.code}
                        </button>
                      </td>
                    ))}
                    <td className="px-2 py-1 text-right tnum">{emp.totals.present}</td>
                    <td className="px-2 py-1 text-right tnum">{emp.totals.late}</td>
                    <td className="px-2 py-1 text-right tnum">{emp.totals.absent}</td>
                    <td className="px-2 py-1 text-right tnum">{emp.totals.leave}</td>
                    <td className="px-2 py-1 text-right tnum">{emp.totals.worked_hours}h</td>
                    <td className="px-2 py-1 text-right tnum">{emp.totals.overtime_hours}h</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted">
            P present · L late (past duty start + grace, no fine) · H half day · A absent ·
            AA auto absent (past workday, no punch — deducts one day&rsquo;s salary) · LV on leave ·
            · off day (weekly: {data.weekly_off_day === "none" ? "none" : data.weekly_off_day}; monthly: {(data.monthly_off_days ?? []).length ? (data.monthly_off_days ?? []).map((d) => d === 31 ? "month end" : d).join(", ") : "none"}). A present day with only an IN punch shows
            “OUT missing” when you click it — it still counts present, never absent. Click any
            day to see its punches or correct it with a reason + supervisor PIN; a correction
            always wins over auto absent.
          </p>
        </>
      )}
      {cell && (
        <RegisterDayModal
          emp={cell.emp}
          day={cell.day}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          onClose={() => setCell(null)}
          onSaved={async () => { setCell(null); await load(); }}
        />
      )}
    </Card>
  );
}

function RegisterDayModal({ emp, day, busy, setBusy, setError, setNotice, onClose, onSaved }: {
  emp: RegisterEmployeeRow;
  day: RegisterDayCell;
  busy: boolean;
  setBusy: (b: boolean) => void;
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toLocal = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const [status, setStatus] = useState(day.status ?? "present");
  const [clockIn, setClockIn] = useState(toLocal(day.clock_in_at));
  const [clockOut, setClockOut] = useState(toLocal(day.clock_out_at));
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const worked = workedHoursLabel(day.clock_in_at, day.clock_out_at, 0);

  async function save(ev: FormEvent) {
    ev.preventDefault();
    if (!reason.trim()) { setError("Give a reason for the correction"); return; }
    if (!pin) { setError("Enter the supervisor PIN"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/attendance/regularize", {
        method: "POST",
        body: JSON.stringify({
          userId: emp.user_id,
          workDate: day.date,
          status,
          clockInAt: clockIn ? new Date(clockIn).toISOString() : null,
          clockOutAt: clockOut ? new Date(clockOut).toISOString() : null,
          reason: reason.trim(),
          pin,
        }),
      });
      setNotice(`Attendance corrected for ${emp.full_name} — ${day.date}`);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Correction failed");
    } finally { setBusy(false); }
  }

  return (
    <Modal>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-3 sm:p-4" onClick={onClose}>
        <div
          className="panel-sheen max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">{emp.full_name} — {day.date}</h2>
              <p className="text-sm text-muted">
                {day.auto_absent ? "Auto absent — no punch recorded" : day.status ?? "Unmarked"}
                {day.incomplete ? ` · ${day.incomplete}` : ""}
                {day.clock_in_at ? ` · in ${new Date(day.clock_in_at).toLocaleTimeString()}` : ""}
                {day.clock_out_at ? ` · out ${new Date(day.clock_out_at).toLocaleTimeString()}` : ""}
                {worked ? ` · span ${worked}` : ""}
                {day.overtime_minutes > 0 ? ` · OT ${(day.overtime_minutes / 60).toFixed(1)}h` : ""}
                {day.source ? ` · ${day.source}` : ""}
              </p>
              {day.note && <p className="mt-1 text-sm text-muted">Note: {day.note}</p>}
            </div>
            <DialogCloseButton onClose={onClose} />
          </div>
          <form onSubmit={save} onKeyDown={handleEnterToNextField} className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="present">Present</option>
                <option value="absent">Absent</option>
                <option value="leave">On leave</option>
                <option value="half">Half day</option>
              </select>
            </Field>
            <Field label="Supervisor PIN">
              <input type="password" inputMode="numeric" className={inputCls} value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" />
            </Field>
            <Field label="Clock in">
              <input type="datetime-local" className={inputCls} value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
            </Field>
            <Field label="Clock out">
              <input type="datetime-local" className={inputCls} value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reason for correction" hint="Kept in the audit log with the before/after values.">
                <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. forgot to punch out" />
              </Field>
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <button className={btnCls} disabled={busy}>Save correction</button>
              <button type="button" className={btnGhostCls} onClick={onClose}>Cancel</button>
            </div>
          </form>
        </div>
      </div>
    </Modal>
  );
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

function SettingsTab({ setError, setNotice }: {
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [s, setS] = useState<PayrollSettingsData | null>(null);
  const [refreshmentRs, setRefreshmentRs] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiGet<{ settings: PayrollSettingsData }>("/api/payroll/settings")
      .then((d) => {
        // Rows from before this setting have no monthly_off_days —
        // default to the 15th + month end until the owner changes it.
        setS({ ...d.settings, monthly_off_days: d.settings.monthly_off_days ?? [15, 31] });
        setRefreshmentRs(d.settings.refreshment_default_paisa ? String(d.settings.refreshment_default_paisa / 100) : "");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load payroll settings"));
  }, [setError]);

  async function save(ev: FormEvent) {
    ev.preventDefault();
    if (!s) return;
    let refreshmentPaisa = 0;
    if (refreshmentRs.trim() !== "") {
      const r = rupeesToPaisa(refreshmentRs);
      if (r === null || r < 0) { setError("Enter the refreshment amount in rupees"); return; }
      refreshmentPaisa = r;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ settings: PayrollSettingsData }>("/api/payroll/settings", {
        method: "PUT",
        body: JSON.stringify({
          advancedEnabled: s.advanced_enabled,
          dutyHours: s.duty_hours,
          breakMinutes: s.break_minutes,
          dutyStartTime: s.duty_start_time,
          lateGraceMinutes: s.late_grace_minutes,
          weeklyOffDay: s.weekly_off_day,
          monthlyOffDays: s.monthly_off_days ?? [],
          otMultiplier: s.ot_multiplier,
          refreshmentDefaultPaisa: refreshmentPaisa,
          refreshmentMode: s.refreshment_mode,
          advanceCapPercent: s.advance_cap_percent,
        }),
      });
      setS(d.settings);
      setNotice("Payroll settings saved");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setBusy(false); }
  }

  if (!s) return <Card title="Payroll Settings"><p className="text-sm text-muted">Loading…</p></Card>;
  const set = (patch: Partial<PayrollSettingsData>) => setS({ ...s, ...patch });

  return (
    <Card title="Payroll Settings">
      <form onSubmit={save} onKeyDown={handleEnterToNextField} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="sm:col-span-2 lg:col-span-3">
          <Field label="Advanced payroll" hint="ON enables overtime (per-employee tick), refreshment lines and the advance instalment cap. OFF keeps the classic salary math exactly as before.">
            <button
              type="button"
              onClick={() => set({ advanced_enabled: !s.advanced_enabled })}
              className={`mt-1 block rounded-xl px-3 py-2 text-sm font-medium transition duration-200 ${s.advanced_enabled ? "bg-grad-primary text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"}`}
            >
              {s.advanced_enabled ? "Advanced payroll ON" : "Advanced payroll OFF"}
            </button>
          </Field>
        </div>
        <Field label="Duty hours (in to out)" hint="Default duty span for new profiles, break included.">
          <input className={inputCls} inputMode="decimal" value={s.duty_hours} onChange={(e) => set({ duty_hours: Number(e.target.value) })} />
        </Field>
        <Field label="Break (minutes)">
          <input className={inputCls} inputMode="numeric" value={s.break_minutes} onChange={(e) => set({ break_minutes: Number(e.target.value) })} />
        </Field>
        <Field label="Duty start time" hint="Late is counted from here + grace. No fine is ever charged.">
          <input type="time" className={inputCls} value={s.duty_start_time} onChange={(e) => set({ duty_start_time: e.target.value })} />
        </Field>
        <Field label="Late grace (minutes)">
          <input className={inputCls} inputMode="numeric" value={s.late_grace_minutes} onChange={(e) => set({ late_grace_minutes: Number(e.target.value) })} />
        </Field>
        <Field label="Weekly off day" hint="None means there is no weekly off — every weekday is a working day.">
          <select className={inputCls} value={s.weekly_off_day} onChange={(e) => set({ weekly_off_day: e.target.value })}>
            <option value="none">None</option>
            {WEEKDAYS.map((d) => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
          </select>
        </Field>
        <Field label="Monthly off days" hint="Tap days of the month that are off. Default: 15th and month end (2 offs a month). End means the last day of the month, also in February. Off days show · in the register and never count as absent.">
          <div className="flex flex-wrap gap-1">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => {
              const on = (s.monthly_off_days ?? []).includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => set({ monthly_off_days: on ? (s.monthly_off_days ?? []).filter((x) => x !== d) : [...(s.monthly_off_days ?? []), d].sort((a, b) => a - b) })}
                  className={`${d === 31 ? "w-11" : "w-8"} rounded-lg px-1 py-1 text-xs font-medium transition duration-150 ${on ? "bg-grad-primary text-white shadow-sm ring-1 ring-inset ring-white/15" : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised"}`}
                >
                  {d === 31 ? "End" : d}
                </button>
              );
            })}
          </div>
        </Field>
        <Field label="Overtime rate" hint="1 = single rate (salary ÷ 30 ÷ duty hours), 2 = double.">
          <select className={inputCls} value={s.ot_multiplier} onChange={(e) => set({ ot_multiplier: Number(e.target.value) })}>
            <option value={1}>1× single</option>
            <option value={1.5}>1.5×</option>
            <option value={2}>2× double</option>
          </select>
        </Field>
        <Field label="Refreshment default (Rs)" hint="Pre-filled on new profiles; each employee's own amount is on their profile.">
          <input className={inputCls} inputMode="decimal" value={refreshmentRs} onChange={(e) => setRefreshmentRs(e.target.value)} placeholder="e.g. 100" />
        </Field>
        <Field label="Refreshment paid">
          <select className={inputCls} value={s.refreshment_mode} onChange={(e) => set({ refreshment_mode: e.target.value })}>
            <option value="per_day">Per present day</option>
            <option value="monthly">Fixed monthly</option>
          </select>
        </Field>
        <Field label="Advance recovery cap (%)" hint="Most of the monthly salary one run may deduct toward advances; the rest carries forward.">
          <input className={inputCls} inputMode="numeric" value={s.advance_cap_percent} onChange={(e) => set({ advance_cap_percent: Number(e.target.value) })} />
        </Field>
        <div className="flex items-end">
          <button className={btnCls} disabled={busy}>Save settings</button>
        </div>
      </form>
    </Card>
  );
}

function LeavesTab({ employees, setError, setNotice }: {
  employees: Employee[];
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [leaves, setLeaves] = useState<Leave[]>([]);
  const [userId, setUserId] = useState("");
  const [from, setFrom] = useState(todayStr());
  const [to, setTo] = useState(todayStr());
  const [reason, setReason] = useState("");
  // The reason for a REJECTION — required by the decide route, so
  // the requester always sees why they were refused. Kept as one
  // shared field for the row being decided (one decision at a time).
  const [decideReason, setDecideReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ leaves: Leave[] }>("/api/payroll/leaves");
      setLeaves(d.leaves);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load leaves");
    }
  }, [setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch leaves in place.
  useRetailRefresh(() => load());

  async function request(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/leaves", {
        method: "POST",
        body: JSON.stringify({ userId: userId || undefined, fromDate: from, toDate: to, reason: reason || null }),
      });
      setNotice("Leave requested");
      setReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally { setBusy(false); }
  }

  async function decide(id: string, decision: "approved" | "rejected") {
    if (decision === "rejected" && decideReason.trim() === "") {
      setError("Give a reason for the rejection — the staff member will see it");
      return;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ daysWritten: number; daysSkipped: number }>(`/api/payroll/leaves/${id}/decide`, {
        method: "POST", body: JSON.stringify({ decision, reason: decideReason.trim() || undefined }),
      });
      setNotice(
        decision === "approved"
          ? `Approved — ${d.daysWritten} leave day(s) written to attendance, ${d.daysSkipped} skipped (already worked/marked)`
          : "Leave rejected",
      );
      setDecideReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decision failed");
    } finally { setBusy(false); }
  }

  return (
    <>
      <Card title="Request leave">
        <form onSubmit={request} onKeyDown={handleEnterToNextField} className="grid gap-3 sm:grid-cols-4">
          <Field label="Employee">
            <select className={inputCls} value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Myself</option>
              {employees.map((e) => <option key={e.user_id} value={e.user_id}>{e.full_name}{e.staff_code ? ` (${e.staff_code})` : ""}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} required /></Field>
          <Field label="To"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} required /></Field>
          <Field label="Reason"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div><button className={btnCls} disabled={busy}>Request</button></div>
        </form>
      </Card>
      <Card title="Leave requests">
        {leaves.length === 0 && <EmptyNote>No leave requests yet.</EmptyNote>}
        <div className="divide-y divide-line">
          {leaves.map((l) => (
            <div key={l.id} className="py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  <strong>{l.full_name}</strong>
                  {l.staff_code && <span className="ml-1 font-mono text-xs font-normal text-muted">{l.staff_code}</span>}
                  {" "}· {l.from_date} → {l.to_date}
                  {l.reason ? ` · ${l.reason}` : ""}{" "}
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${l.status === "approved" ? "bg-emerald-500/15 text-emerald-300" : l.status === "rejected" ? "bg-red-500/15 text-red-300" : "bg-amber-500/15 text-amber-300"}`}>
                    {l.status}
                  </span>
                </p>
                {l.status === "pending" && (
                  <span className="flex gap-2">
                    <button className={btnGhostCls} disabled={busy} onClick={() => void decide(l.id, "approved")}>Approve</button>
                    <button className={btnGhostCls} disabled={busy} onClick={() => void decide(l.id, "rejected")}>Reject</button>
                  </span>
                )}
              </div>
              {l.status === "pending" && (
                <p className="mt-1.5 flex gap-2 text-xs text-muted">
                  <span className="shrink-0 pt-1.5">Reason for decision:</span>
                  <input
                    className={inputCls}
                    value={decideReason}
                    onChange={(e) => setDecideReason(e.target.value)}
                    placeholder="Required when rejecting — the staff member sees it"
                  />
                </p>
              )}
              {l.status !== "pending" && (
                <p className="mt-1 text-xs text-muted">
                  Decided by {l.decided_by_name ?? "—"}
                  {l.decided_reason ? ` · ${l.decided_reason}` : ""}
                </p>
              )}
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}

function AdjustmentsTab({ employees, setError, setNotice }: {
  employees: Employee[];
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [period, setPeriod] = useState(thisMonth());
  const [rows, setRows] = useState<Adjustment[]>([]);
  const [userId, setUserId] = useState("");
  const [kind, setKind] = useState("advance");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Inline edit — rows lock once that employee's sheet for the month
  // is finalized (the server refuses with SHEET_FINALIZED too).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editNote, setEditNote] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ adjustments: Adjustment[] }>(`/api/payroll/adjustments?period=${period}`);
      setRows(d.adjustments);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load adjustments");
    }
  }, [period, setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch adjustments in place.
  useRetailRefresh(() => load());

  function startEdit(r: Adjustment) {
    setEditingId(r.id);
    setEditAmount(String(r.amount_paisa / 100));
    setEditNote(r.note ?? "");
    setError(null);
  }

  async function saveEdit(ev: FormEvent) {
    ev.preventDefault();
    if (!editingId) return;
    const paisa = rupeesToPaisa(editAmount);
    if (paisa === null || paisa <= 0) { setError("Enter an amount in rupees"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/payroll/adjustments/${editingId}`, {
        method: "PUT",
        body: JSON.stringify({ amountPaisa: paisa, note: editNote || null }),
      });
      setNotice("Record updated — draft sheets pick the change up on the next preview");
      setEditingId(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    } finally { setBusy(false); }
  }

  async function removeRow(r: Adjustment) {
    if (!window.confirm(`Delete this ${r.kind} of ${formatPaisa(r.amount_paisa)} for ${r.full_name} (${r.period})? This is recorded in the audit log.`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/payroll/adjustments/${r.id}`, { method: "DELETE" });
      setNotice("Record deleted");
      if (editingId === r.id) setEditingId(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally { setBusy(false); }
  }

  async function add(ev: FormEvent) {
    ev.preventDefault();
    const paisa = rupeesToPaisa(amount);
    if (!userId) { setError("Pick an employee"); return; }
    if (paisa === null || paisa <= 0) { setError("Enter an amount in rupees"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/adjustments", {
        method: "POST",
        body: JSON.stringify({ userId, period, kind, amountPaisa: paisa, note: note || null }),
      });
      setNotice("Adjustment added");
      setAmount(""); setNote("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Add failed");
    } finally { setBusy(false); }
  }

  return (
    <>
      <Card title="Add adjustment">
        <form onSubmit={add} onKeyDown={handleEnterToNextField} className="grid gap-3 sm:grid-cols-5">
          <Field label="Month"><input type="month" className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
          <Field label="Employee">
            <select className={inputCls} value={userId} onChange={(e) => setUserId(e.target.value)} required>
              <option value="">Choose…</option>
              {employees.map((e) => <option key={e.user_id} value={e.user_id}>{e.full_name}{e.staff_code ? ` (${e.staff_code})` : ""}</option>)}
            </select>
          </Field>
          <Field label="Kind">
            <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="advance">Advance (deduct)</option>
              <option value="fine">Fine (deduct)</option>
              <option value="bonus">Bonus (add)</option>
            </select>
          </Field>
          <Field label="Amount (Rs)"><input className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required /></Field>
          <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div><button className={btnCls} disabled={busy}>Add</button></div>
        </form>
      </Card>
      <Card title={`Adjustments — ${period}`}>
        {rows.length === 0 && <EmptyNote>None this month.</EmptyNote>}
        <ul className="divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.id} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{r.full_name} · <span className="capitalize">{r.kind}</span>{r.note ? ` · ${r.note}` : ""}</span>
                <span className="flex items-center gap-2">
                  {r.locked ? (
                    <span className="text-xs text-muted" title="That month's salary sheet is finalized — this record is locked history">
                      Locked — sheet finalized
                    </span>
                  ) : (
                    <>
                      <button type="button" className={btnGhostCls} disabled={busy} onClick={() => startEdit(r)}>Edit</button>
                      <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void removeRow(r)}>Delete</button>
                    </>
                  )}
                  <span className={r.kind === "bonus" ? "text-emerald-300" : "text-red-300"}>
                    {r.kind === "bonus" ? "+" : "−"}{formatPaisa(r.amount_paisa)}
                  </span>
                </span>
              </div>
              {editingId === r.id && !r.locked && (
                <form onSubmit={saveEdit} onKeyDown={handleEnterToNextField} className="mt-2 grid gap-3 rounded-xl border border-line bg-inset/40 p-3 sm:grid-cols-3">
                  <Field label="Amount (Rs)"><input className={inputCls} value={editAmount} onChange={(e) => setEditAmount(e.target.value)} inputMode="decimal" required /></Field>
                  <Field label="Note"><input className={inputCls} value={editNote} onChange={(e) => setEditNote(e.target.value)} /></Field>
                  <div className="flex items-end gap-2">
                    <button className={btnCls} disabled={busy}>Save</button>
                    <button type="button" className={btnGhostCls} disabled={busy} onClick={() => setEditingId(null)}>Cancel</button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted">
          Bonuses are first-class records here (kind “Bonus (add)”) — they land on that month&rsquo;s
          salary sheet as their own Bonus line inside the net pay, counted once in the books through the
          sheet&rsquo;s salary posting. Records can be edited or deleted until that employee&rsquo;s
          sheet for the month is finalized; after that they are locked history. This tab&rsquo;s
          one-month “Advance” kind is separate from the tracked advances under the Advances tab.
        </p>
      </Card>
    </>
  );
}

function SheetsTab({ setError, setNotice }: {
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [period, setPeriod] = useState(thisMonth());
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [slip, setSlip] = useState<SalarySlipData | null>(null);

  async function printSlip(userId: string) {
    if (!sheet) return;
    try {
      const d = await apiGet<{ slip: SalarySlipData }>(
        `/api/payroll/employees/${userId}/slip?period=${sheet.period}`,
      );
      setSlip(d.slip);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load salary slip");
    }
  }

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ sheets: Sheet[] }>("/api/payroll/sheets");
      setSheets(d.sheets);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load sheets");
    }
  }, [setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch sheets in place.
  useRetailRefresh(() => load());

  async function generate() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ sheet: Sheet }>("/api/payroll/sheets", {
        method: "POST", body: JSON.stringify({ period }),
      });
      setSheet(d.sheet);
      setNotice(`Draft sheet for ${period} generated from the recorded attendance + adjustments`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generate failed");
    } finally { setBusy(false); }
  }

  async function open(id: string) {
    try {
      const d = await apiGet<{ sheet: Sheet }>(`/api/payroll/sheets?id=${id}`);
      setSheet(d.sheet);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to open sheet");
    }
  }

  async function finalize() {
    if (!sheet) return;
    if (!pin) { setError("Enter the supervisor PIN to finalize"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      const d = await api<{ sheet: Sheet }>(`/api/payroll/sheets/${sheet.id}/finalize`, {
        method: "POST", body: JSON.stringify({ supervisorPin: pin }),
      });
      setSheet(d.sheet);
      setPin("");
      setNotice("Sheet finalized — figures frozen and posted to Accounting (Dr Salary Expense / Cr Salary Payable)");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Finalize failed");
    } finally { setBusy(false); }
  }

  return (
    <>
      <Card title="Generate salary sheet">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month">
            <input type="month" className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          <button className={btnCls} disabled={busy} onClick={() => void generate()}>
            Generate / refresh draft
          </button>
          <span className="text-sm text-muted">
            Regenerating a draft recomputes from today&rsquo;s records; a finalized sheet never changes.
            Absent includes auto absent days (past workdays with no punch) — the deduction is
            monthly salary ÷ basis days (default 30) × absent days, shown in the Absence column
            before you finalize. Correct any day in the Month Register first if it is wrong.
          </span>
        </div>
        {sheets.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {sheets.map((s) => (
              <button key={s.id} className={btnGhostCls} onClick={() => void open(s.id)}>
                {s.period} · {s.status} · {formatPaisa(s.total_net_paisa)}
              </button>
            ))}
          </div>
        )}
      </Card>
      {sheet && (() => {
        const lines = sheet.lines ?? [];
        // Advanced columns (191) appear only when the sheet actually
        // carries them — a classic sheet reads exactly as before.
        const showAdvanced = lines.some(
          (l) => l.overtime_paisa !== 0 || l.refreshment_paisa !== 0 || l.worked_hours !== 0,
        );
        const th = "px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint";
        const td = "px-3.5 py-3 text-right text-ink2 tnum";
        return (
        <Card title={`Salary sheet — ${sheet.period} (${sheet.status})`}>
          <div className="payroll-scroll overflow-auto">
            <table className="w-full text-sm">
              <thead className="bg-inset/60">
                <tr>
                  <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Employee</th>
                  <th className={th}>Present</th>
                  <th className={th}>Absent</th>
                  <th className={th}>Leave</th>
                  {showAdvanced && <th className={th}>Worked hrs</th>}
                  {showAdvanced && <th className={th}>OT hrs</th>}
                  <th className={th}>Base</th>
                  <th className={th}>Absence −</th>
                  <th className={th}>Advances −</th>
                  <th className={th}>Fines −</th>
                  <th className={th}>Bonuses +</th>
                  <th className={th}>Commission +</th>
                  {showAdvanced && <th className={th}>Overtime +</th>}
                  {showAdvanced && <th className={th}>Refreshment +</th>}
                  <th className={th}>Advance (tracked) −</th>
                  <th className={th}>Staff self orders −</th>
                  <th className={th}>Net</th>
                  <th className={th}>Slip</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.user_id} className="border-b border-line transition-colors duration-150 hover:bg-raised/45">
                    <td className="px-3.5 py-3 font-medium text-ink">
                      {l.full_name}
                      {l.staff_code && <span className="ml-1.5 font-mono text-xs font-normal text-muted">{l.staff_code}</span>}
                    </td>
                    <td className={td}>{l.days_present}</td>
                    <td className={td} title={(l.auto_absent_days ?? 0) > 0 ? `Includes ${l.auto_absent_days} auto absent day(s) — past workdays with no punch. Correct a day in the Month Register, then regenerate the draft.` : undefined}>
                      {l.days_absent}{(l.auto_absent_days ?? 0) > 0 ? <span className="text-muted"> (auto {l.auto_absent_days})</span> : null}
                    </td>
                    <td className={td}>{l.days_leave}</td>
                    {showAdvanced && <td className={td}>{l.worked_hours}</td>}
                    {showAdvanced && <td className={td}>{l.overtime_hours}</td>}
                    <td className={td}>{formatPaisa(l.base_paisa)}</td>
                    <td className={td}>{formatPaisa(l.absence_deduction_paisa)}</td>
                    <td className={td}>{formatPaisa(l.advances_paisa)}</td>
                    <td className={td}>{formatPaisa(l.fines_paisa)}</td>
                    <td className={td}>{formatPaisa(l.bonuses_paisa)}</td>
                    <td className={td} title={l.commission_paisa > 0 ? `On attributable sales of ${formatPaisa(l.commission_sales_paisa)}` : undefined}>
                      {formatPaisa(l.commission_paisa)}
                    </td>
                    {showAdvanced && <td className={td}>{formatPaisa(l.overtime_paisa)}</td>}
                    {showAdvanced && <td className={td}>{formatPaisa(l.refreshment_paisa)}</td>}
                    <td className={td} title={l.staff_advance_outstanding_paisa > 0 ? `Balance before this run: ${formatPaisa(l.staff_advance_outstanding_paisa)} — the unpaid rest carries forward` : undefined}>
                      {formatPaisa(l.staff_advance_deduction_paisa)}
                    </td>
                    <td className={td} title={l.self_order_outstanding_paisa > 0 ? `Confirmed self orders before this run: ${formatPaisa(l.self_order_outstanding_paisa)} — the unpaid rest carries forward` : undefined}>
                      {formatPaisa(l.self_order_deduction_paisa)}
                    </td>
                    <td className="px-3.5 py-3 text-right font-semibold tnum">{formatPaisa(l.net_paisa)}</td>
                    <td className="px-3.5 py-3 text-right">
                      <button type="button" className={btnGhostCls} onClick={() => void printSlip(l.user_id)}>
                        Print slip
                      </button>
                    </td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={showAdvanced ? 16 : 12} className="px-3.5 py-3 text-right font-medium">Total net payable</td>
                  <td className="px-3.5 py-3 text-right font-bold tnum">{formatPaisa(sheet.total_net_paisa)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
          {sheet.status === "draft" ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <input
                type="password" inputMode="numeric" placeholder="Supervisor PIN"
                className="w-48 rounded-lg border border-line px-3 py-2"
                value={pin} onChange={(e) => setPin(e.target.value)}
              />
              <button className={btnCls} disabled={busy} onClick={() => void finalize()}>
                Finalize & post to books
              </button>
            </div>
          ) : (
            <p className="mt-3 text-sm text-emerald-300">
              Finalized{sheet.journal_entry_id ? " — posted to the journal" : ""}. These figures are frozen.
            </p>
          )}
        </Card>
        );
      })()}
      {slip && <SalarySlipOverlay slip={slip} onClose={() => setSlip(null)} />}
    </>
  );
}

function AdvancesTab({ employees, setError, setNotice }: {
  employees: Employee[];
  setError: (e: string | null) => void;
  setNotice: (n: string | null) => void;
}) {
  const [advances, setAdvances] = useState<Advance[]>([]);
  const [outstanding, setOutstanding] = useState<Outstanding[]>([]);
  // Advance requests filed by staff (My Requests, 085) — the queue
  // the finance pair decides. Approving one makes it a real advance
  // (the route inserts the staff_advances row); rejecting needs its
  // reason, which the requester sees on My Requests.
  const [requests, setRequests] = useState<AdvanceRequest[]>([]);
  const [decideReason, setDecideReason] = useState("");
  const [userId, setUserId] = useState("");
  const [amount, setAmount] = useState("");
  const [givenOn, setGivenOn] = useState(todayStr());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Inline edit state — only advances with nothing settled yet can
  // be edited or deleted (the server locks settled ones: 409).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editGivenOn, setEditGivenOn] = useState("");
  const [editNote, setEditNote] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ advances: Advance[]; outstanding: Outstanding[] }>("/api/payroll/advances");
      setAdvances(d.advances);
      setOutstanding(d.outstanding);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load advances");
    }
    try {
      const r = await apiGet<{ advanceRequests: AdvanceRequest[] }>("/api/payroll/advance-requests");
      setRequests(r.advanceRequests);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load advance requests");
    }
  }, [setError]);
  useEffect(() => { void load(); }, [load]);

  async function decideRequest(id: string, decision: "approved" | "rejected") {
    if (decision === "rejected" && decideReason.trim() === "") {
      setError("Give a reason for the rejection — the staff member will see it");
      return;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/payroll/advance-requests/${id}/decide`, {
        method: "POST", body: JSON.stringify({ decision, reason: decideReason.trim() || undefined }),
      });
      setNotice(
        decision === "approved"
          ? "Advance approved — it is now a real advance on the member's record"
          : "Advance request rejected",
      );
      setDecideReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decision failed");
    } finally { setBusy(false); }
  }

  async function record(ev: FormEvent) {
    ev.preventDefault();
    const paisa = rupeesToPaisa(amount);
    if (!userId) { setError("Pick a staff member"); return; }
    if (paisa === null || paisa <= 0) { setError("Enter an amount in rupees"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api("/api/payroll/advances", {
        method: "POST",
        body: JSON.stringify({ userId, amountPaisa: paisa, givenOn, note: note || null }),
      });
      setNotice("Advance recorded — it will be deducted from the next finalized salary sheet, oldest first");
      setAmount(""); setNote("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not record the advance");
    } finally { setBusy(false); }
  }

  function startEdit(a: Advance) {
    setEditingId(a.id);
    setEditAmount(String(a.amount_paisa / 100));
    setEditGivenOn(a.given_on);
    setEditNote(a.note ?? "");
    setError(null);
  }

  async function saveEdit(ev: FormEvent) {
    ev.preventDefault();
    if (!editingId) return;
    const paisa = rupeesToPaisa(editAmount);
    if (paisa === null || paisa <= 0) { setError("Enter an amount in rupees"); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/payroll/advances/${editingId}`, {
        method: "PUT",
        body: JSON.stringify({ amountPaisa: paisa, givenOn: editGivenOn, note: editNote || null }),
      });
      setNotice("Advance updated — the change applies to the next salary sheet");
      setEditingId(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the advance");
    } finally { setBusy(false); }
  }

  async function removeAdvance(a: Advance) {
    if (!window.confirm(`Delete the advance of ${formatPaisa(a.amount_paisa)} given to ${a.full_name} on ${a.given_on}? This is recorded in the audit log.`)) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      await api(`/api/payroll/advances/${a.id}`, { method: "DELETE" });
      setNotice("Advance deleted");
      if (editingId === a.id) setEditingId(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the advance");
    } finally { setBusy(false); }
  }

  return (
    <>
      <Card title="Advance requests">
        {requests.length === 0 && <EmptyNote>No advance requests yet.</EmptyNote>}
        <div className="divide-y divide-line">
          {requests.map((r) => (
            <div key={r.id} className="py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  <strong>{r.full_name}</strong>
                  {r.staff_code && <span className="ml-1 font-mono text-xs font-normal text-muted">{r.staff_code}</span>}
                  {" "}· <strong className="tnum">{formatPaisa(r.amount_paisa)}</strong>
                  {r.reason ? ` · ${r.reason}` : ""}{" "}
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.status === "approved" ? "bg-emerald-500/15 text-emerald-300" : r.status === "rejected" ? "bg-red-500/15 text-red-300" : "bg-amber-500/15 text-amber-300"}`}>
                    {r.status}
                  </span>
                </p>
                {r.status === "pending" && (
                  <span className="flex gap-2">
                    <button className={btnGhostCls} disabled={busy} onClick={() => void decideRequest(r.id, "approved")}>Approve</button>
                    <button className={btnGhostCls} disabled={busy} onClick={() => void decideRequest(r.id, "rejected")}>Reject</button>
                  </span>
                )}
              </div>
              {r.status === "pending" && (
                <p className="mt-1.5 flex gap-2 text-xs text-muted">
                  <span className="shrink-0 pt-1.5">Reason for decision:</span>
                  <input
                    className={inputCls}
                    value={decideReason}
                    onChange={(e) => setDecideReason(e.target.value)}
                    placeholder="Required when rejecting — the staff member sees it"
                  />
                </p>
              )}
              {r.status !== "pending" && (
                <p className="mt-1 text-xs text-muted">
                  Decided by {r.decided_by_name ?? "—"}
                  {r.decided_reason ? ` · ${r.decided_reason}` : ""}
                </p>
              )}
            </div>
          ))}
        </div>
      </Card>
      <Card title="Record an advance">
        <form onSubmit={record} onKeyDown={handleEnterToNextField} className="grid gap-3 sm:grid-cols-5">
          <Field label="Staff member">
            <select className={inputCls} value={userId} onChange={(e) => setUserId(e.target.value)} required>
              <option value="">Choose…</option>
              {employees.map((e) => (
                <option key={e.user_id} value={e.user_id}>
                  {e.full_name}{e.staff_code ? ` (${e.staff_code})` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Amount (Rs)"><input className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" required /></Field>
          <Field label="Given on"><input type="date" className={inputCls} value={givenOn} onChange={(e) => setGivenOn(e.target.value)} required /></Field>
          <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="flex items-end"><button className={btnCls} disabled={busy}>Record advance</button></div>
        </form>
        <p className="mt-3 text-xs text-muted">
          A tracked advance is a balance, not a one-month deduction: each finalized salary sheet deducts
          what the net can cover (never below zero) and the rest carries forward. This is separate from the
          one-month “Advance” adjustment kind.
        </p>
      </Card>
      <Card title="Outstanding balances">
        {outstanding.length === 0 && <EmptyNote>Nobody owes an advance right now.</EmptyNote>}
        <ul className="divide-y divide-line text-sm">
          {outstanding.map((o) => (
            <li key={o.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {o.full_name}
                {o.staff_code && <span className="ml-1.5 font-mono text-xs text-muted">{o.staff_code}</span>}
                <span className="ml-2 text-muted">{o.open_advances} open advance{o.open_advances === 1 ? "" : "s"}</span>
              </span>
              <span className="font-semibold tnum">{formatPaisa(o.outstanding_paisa)}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Advance history">
        {advances.length === 0 && <EmptyNote>No advances recorded yet.</EmptyNote>}
        <div className="divide-y divide-line">
          {advances.map((a) => {
            const locked = a.settled_paisa > 0;
            return (
              <div key={a.id} className="py-2.5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p>
                    <strong>{a.full_name}</strong>
                    {a.staff_code && <span className="ml-1.5 font-mono text-xs text-muted">{a.staff_code}</span>}
                    {" "}· {a.given_on} · {formatPaisa(a.amount_paisa)}
                    {a.settled_paisa > 0 && <span className="text-muted"> · settled {formatPaisa(a.settled_paisa)}</span>}
                    {a.remaining_paisa > 0 && <span className="text-muted"> · remaining {formatPaisa(a.remaining_paisa)}</span>}
                    {a.note ? <span className="text-muted"> · {a.note}</span> : ""}
                    {a.created_by_name ? <span className="text-muted"> · by {a.created_by_name}</span> : ""}
                  </p>
                  <span className="flex items-center gap-2">
                    {locked ? (
                      <span className="text-xs text-muted" title="A finalized salary sheet has settled part of this advance — it is locked history">
                        Locked — settled in a finalized sheet
                      </span>
                    ) : (
                      <>
                        <button type="button" className={btnGhostCls} disabled={busy} onClick={() => startEdit(a)}>Edit</button>
                        <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void removeAdvance(a)}>Delete</button>
                      </>
                    )}
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${a.status === "settled" ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}`}>
                      {a.status}
                    </span>
                  </span>
                </div>
                {editingId === a.id && !locked && (
                  <form onSubmit={saveEdit} onKeyDown={handleEnterToNextField} className="mt-2 grid gap-3 rounded-xl border border-line bg-inset/40 p-3 sm:grid-cols-4">
                    <Field label="Amount (Rs)"><input className={inputCls} value={editAmount} onChange={(e) => setEditAmount(e.target.value)} inputMode="decimal" required /></Field>
                    <Field label="Given on"><input type="date" className={inputCls} value={editGivenOn} onChange={(e) => setEditGivenOn(e.target.value)} required /></Field>
                    <Field label="Note"><input className={inputCls} value={editNote} onChange={(e) => setEditNote(e.target.value)} /></Field>
                    <div className="flex items-end gap-2">
                      <button className={btnCls} disabled={busy}>Save</button>
                      <button type="button" className={btnGhostCls} disabled={busy} onClick={() => setEditingId(null)}>Cancel</button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-muted">
          An advance can be edited or deleted until a finalized salary sheet settles part of it — after
          that it is locked history, and corrections are recorded as a new advance or adjustment.
          Every change is written to the audit log.
        </p>
      </Card>
    </>
  );
}

function CommissionTab({ setError, retail = false }: { setError: (e: string | null) => void; retail?: boolean }) {
  const [period, setPeriod] = useState(thisMonth());
  const [rows, setRows] = useState<CommissionRow[]>([]);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ rows: CommissionRow[] }>(`/api/payroll/commission?period=${period}`);
      setRows(d.rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load commission");
    }
  }, [period, setError]);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch commission in place.
  useRetailRefresh(() => load());

  const totalSales = rows.reduce((s, r) => s + r.sales_paisa, 0);
  const totalCommission = rows.reduce((s, r) => s + r.commission_paisa, 0);

  return (
    <Card title="Commission">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month">
          <input type="month" className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value)} />
        </Field>
        <span className="text-sm text-muted">
          Commission is set per person in Employees (percent of their own sales; 0 = off) and is added
          into that month&rsquo;s salary sheet automatically.
        </span>
      </div>
      {rows.length === 0 ? (
        <div className="mt-3"><EmptyNote>No employees or sales this month.</EmptyNote></div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-inset/60">
              <tr>
                <th className="px-3.5 py-2.5 text-left text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Staff</th>
                <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Attributable sales</th>
                <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Commission %</th>
                <th className="px-3.5 py-2.5 text-right text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">Commission</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.user_id} className="border-b border-line transition-colors duration-150 hover:bg-raised/45">
                  <td className="px-3.5 py-3 font-medium text-ink">
                    {r.full_name}
                    {r.staff_code && <span className="ml-1.5 font-mono text-xs font-normal text-muted">{r.staff_code}</span>}
                    {r.role_name && <span className="ml-2 text-sm font-normal capitalize text-muted">{r.role_name}</span>}
                  </td>
                  <td className="px-3.5 py-3 text-right text-ink2 tnum">{formatPaisa(r.sales_paisa)}</td>
                  <td className="px-3.5 py-3 text-right text-ink2 tnum">{r.commission_percent}%</td>
                  <td className="px-3.5 py-3 text-right font-semibold tnum">{formatPaisa(r.commission_paisa)}</td>
                </tr>
              ))}
              <tr>
                <td className="px-3.5 py-3 text-right font-medium">Totals</td>
                <td className="px-3.5 py-3 text-right font-bold tnum">{formatPaisa(totalSales)}</td>
                <td />
                <td className="px-3.5 py-3 text-right font-bold tnum">{formatPaisa(totalCommission)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">
        {retail ? (
          <>
            Sales counted for commission = paid bills the person made at the counter — the same
            figures as Reports → Sales by cashier. A fully refunded bill drops out; a partial
            refund on a still-paid bill does not reduce it — exactly as in Reports.
          </>
        ) : (
          <>
            Attributable sales = paid orders the person created (cashiers: their till sales; waiters: orders
            they created in the waiter flow) — the same figures as Reports → Sales by cashier. Online-store
            orders count towards the cashier whose till session carries them, not a salesperson. A fully
            refunded order drops out; a partial refund recorded on a still-paid order does not reduce it —
            exactly as in Reports.
          </>
        )}
      </p>
    </Card>
  );
}
