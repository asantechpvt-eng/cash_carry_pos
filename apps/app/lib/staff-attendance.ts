// Staff attendance — permissions, scoping and day math.
//
// Owner order (Oct 19, 2026): every staff member has their own detail
// and can SEE their own attendance; attendance add/edit/delete belongs
// to the Owner or the Manager ONLY.
//
// ROLE MAPPING (audit of origin/main, Oct 19 2026): the system has NO
// role literally named "manager". The manager-equivalent is the
// "supervisor" role — it is the second PIN-approval role (lib/pin.ts,
// lib/staff-roles.ts) and the accounting gates already pair it with the
// owner (["owner", "supervisor"]). So throughout this module (and the
// /api/staff routes) "manager" = the supervisor role. Role rows in the
// DB are NOT renamed.
//
// This module is pure (no DB, no Next) so the whole rights matrix is
// unit-tested in lib/staff-attendance.test.ts; the API routes are thin
// shells over these decisions.

/** Roles allowed to ADD / EDIT / DELETE attendance for other people. */
export const ATTENDANCE_MANAGER_ROLES = ["owner", "supervisor"] as const;

/** Every role name the tenant staff system knows (lib/staff-roles.ts). */
export const KNOWN_STAFF_ROLES = [
  "owner",
  "supervisor",
  "cashier",
  "kitchen",
  "waiter",
  "rider",
] as const;

export const ATTENDANCE_STATUSES = ["present", "absent", "leave", "half"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export function isAttendanceStatus(v: unknown): v is AttendanceStatus {
  return typeof v === "string" && (ATTENDANCE_STATUSES as readonly string[]).includes(v);
}

/** Owner + Manager(supervisor) may correct anyone's attendance. */
export function canCorrectAttendance(role: string | null | undefined): boolean {
  return role != null && (ATTENDANCE_MANAGER_ROLES as readonly string[]).includes(role);
}

/**
 * Owner + Manager(supervisor) may ADD a day's attendance by hand —
 * the first-class fallback for when the fingerprint machine is down
 * (owner emphasis, Oct 19 2026). Same set as corrections, named
 * separately because the flows (and their audit actions:
 * staff.attendance_add vs staff.attendance_correct) are distinct.
 */
export function canAddAttendanceManually(role: string | null | undefined): boolean {
  return canCorrectAttendance(role);
}

/**
 * Who may change a staff member's ROLE: the owner only. Nothing in the
 * existing RBAC grants role edits to the supervisor (tenant-side role
 * management did not exist before this module — it was platform-side),
 * so the conservative existing pattern wins: owner-only, never widened
 * silently.
 */
export function canEditStaffRole(role: string | null | undefined): boolean {
  return role === "owner";
}

/**
 * In-tenant staff REGISTRATION matrix (owner addition, Oct 19
 * 2026). The platform-level setup already exists; this is the
 * day-to-day flow inside the restaurant:
 *  - the OWNER may create/manage any canonical role (incl. manager
 *    and — once the Accounting build adds it to the canonical list —
 *    accountant: this matrix reads the LIVE canonical list, so the
 *    option appears for the owner the day the role exists and is
 *    correctly absent before);
 *  - the MANAGER (supervisor) may create/manage ONLY the floor
 *    roles: cashier, waiter, kitchen, rider — and (071) the
 *    purchaser, an operational role in the same tier: he works the
 *    demand book (buys + receives) but holds no approval, report or
 *    money powers of his own. Never an owner, never an accountant,
 *    never another manager;
 *  - nobody else registers staff.
 * "Manage" = reset the member's PIN and (de)activate the account.
 * PINs are set/reset only — never displayed back (existing PIN
 * posture). Every action is audit-logged by the routes.
 */
export const MANAGER_STAFF_ROLES: readonly string[] = [
  "cashier",
  "waiter",
  "kitchen",
  "rider",
  "purchaser",
  // Section Staff (076): a junior operational role like the floor
  // roles above — the manager may register and manage him; his
  // mandatory section is enforced by POST /api/staff itself.
  "section_staff",
];

export function canCreateStaffWithRole(
  actorRole: string | null | undefined,
  targetRole: string,
  canonicalRoles: readonly string[],
): boolean {
  if (!canonicalRoles.includes(targetRole)) return false;
  if (actorRole === "owner") return true;
  if (actorRole === "supervisor") return MANAGER_STAFF_ROLES.includes(targetRole);
  return false;
}

/** PIN reset / (de)activation rights over an EXISTING member. */
export function canManageStaffMember(
  actorRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  if (actorRole === "owner") return true;
  if (actorRole === "supervisor") {
    return targetRole != null && MANAGER_STAFF_ROLES.includes(targetRole);
  }
  return false;
}

/** Deactivation additionally refuses self-deactivation (an owner
 *  locking their own account out helps nobody; the platform keeps
 *  the recovery path). */
export function canSetStaffActive(
  actorRole: string | null | undefined,
  actorUserId: string,
  targetUserId: string,
  targetRole: string | null | undefined,
): boolean {
  if (actorUserId === targetUserId) return false;
  return canManageStaffMember(actorRole, targetRole);
}

/**
 * Who may VIEW a member's salary advances (owner addition, Oct 19
 * 2026). Advances are MONEY, so this follows the existing payroll
 * posture exactly and never widens it:
 *  - the member themself → yes (self-scoped carve-out, like My Leave
 *    and My Attendance — own data, no PIN);
 *  - the OWNER → yes, but only with a PIN-verified session (the same
 *    gate every other payroll-money read uses);
 *  - the MANAGER (supervisor) → NO. The manager runs attendance, not
 *    pay — that line is deliberate and stays;
 *  - every other role → NO.
 */
export function canViewAdvances(
  role: string | null | undefined,
  viewerUserId: string,
  targetUserId: string,
  pinVerified: boolean,
): boolean {
  if (viewerUserId === targetUserId) return true;
  return role === "owner" && pinVerified;
}

export type AttendanceReadScope =
  | { kind: "self" }
  | { kind: "any" }
  | { kind: "deny" };

/**
 * The read-scope decision behind every attendance read:
 *  - asking for your OWN record (or naming nobody) → "self", any role;
 *  - asking for someone else's → "any" for owner/manager, else "deny"
 *    (the route turns "deny" into a 403 — never an empty 200, so a
 *    probe is answered honestly).
 */
export function attendanceReadScope(
  role: string | null | undefined,
  sessionUserId: string,
  requestedUserId: string | null | undefined,
): AttendanceReadScope {
  if (!requestedUserId || requestedUserId === sessionUserId) return { kind: "self" };
  return canCorrectAttendance(role) ? { kind: "any" } : { kind: "deny" };
}

export interface AttendanceDayLike {
  status: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
}

export interface AttendanceSummary {
  present: number;
  half: number;
  absent: number;
  leave: number;
  markedDays: number;
  /** present + half×0.5 — the day's-paid equivalent payroll uses. */
  paidDayEquiv: number;
  workedMinutes: number;
}

/** Month summary over day rows — mirrors payroll's counting semantics
 *  (lib/payroll.ts computeSalaryLine: absent + half×0.5 is the unpaid
 *  equivalent; leave is recorded and never an absence). */
export function summarizeAttendance(
  days: readonly AttendanceDayLike[],
): AttendanceSummary {
  let present = 0, half = 0, absent = 0, leave = 0, workedMinutes = 0;
  for (const d of days) {
    if (d.status === "present") present += 1;
    else if (d.status === "half") half += 1;
    else if (d.status === "absent") absent += 1;
    else if (d.status === "leave") leave += 1;
    if (d.clock_in_at && d.clock_out_at) {
      const mins = Math.round(
        (new Date(d.clock_out_at).getTime() - new Date(d.clock_in_at).getTime()) / 60000,
      );
      if (mins > 0) workedMinutes += mins;
    }
  }
  return {
    present,
    half,
    absent,
    leave,
    markedDays: present + half + absent + leave,
    paidDayEquiv: present + half * 0.5,
    workedMinutes,
  };
}

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMonthString(v: unknown): v is string {
  return typeof v === "string" && MONTH_RE.test(v);
}

export interface CorrectionInput {
  userId: string;
  workDate: string;
  status: AttendanceStatus;
  note: string | null;
  /** "HH:MM" (Asia/Karachi wall time on workDate) or null. */
  clockIn: string | null;
  clockOut: string | null;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

function optTime(v: unknown, field: string): Validation<string | null> {
  if (v === undefined || v === null || v === "") return { ok: true, value: null };
  if (typeof v !== "string" || !TIME_RE.test(v)) {
    return { ok: false, error: `${field} must be "HH:MM" (24-hour) or empty` };
  }
  return { ok: true, value: v };
}

/** Validate a correction body (POST /api/staff/attendance). */
export function validateCorrectionInput(body: unknown): Validation<CorrectionInput> {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.userId !== "string" || !UUID_RE.test(b.userId)) {
    return { ok: false, error: "userId is required" };
  }
  if (typeof b.workDate !== "string" || !DATE_RE.test(b.workDate)) {
    return { ok: false, error: "workDate must be YYYY-MM-DD" };
  }
  if (!isAttendanceStatus(b.status)) {
    return { ok: false, error: `status must be one of: ${ATTENDANCE_STATUSES.join(", ")}` };
  }
  let note: string | null = null;
  if (b.note !== undefined && b.note !== null) {
    if (typeof b.note !== "string" || b.note.length > 500) {
      return { ok: false, error: "note is invalid" };
    }
    note = b.note.trim() === "" ? null : b.note;
  }
  const ci = optTime(b.clockIn, "clockIn");
  if (!ci.ok) return ci;
  const co = optTime(b.clockOut, "clockOut");
  if (!co.ok) return co;
  if (ci.value && co.value && co.value <= ci.value) {
    return { ok: false, error: "clockOut must be after clockIn" };
  }
  return {
    ok: true,
    value: {
      userId: b.userId,
      workDate: b.workDate,
      status: b.status,
      note,
      clockIn: ci.value,
      clockOut: co.value,
    },
  };
}

/** "HH:MM" on a YYYY-MM-DD date, Asia/Karachi wall time → ISO instant.
 *  Pakistan is UTC+5 year-round (no DST), so a fixed offset is exact. */
export function karachiInstant(workDate: string, hhmm: string): string {
  return `${workDate}T${hhmm}:00+05:00`;
}
