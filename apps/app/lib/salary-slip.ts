// Salary slip figure assembly — pure, dependency-free (the
// payroll-math.ts pattern) so the paisa rules are unit-testable with
// plain `node --test` (lib/salary-slip.test.ts).
//
// The slip NEVER computes salary math. Its figures are one salary
// line produced elsewhere: the FROZEN salary_sheet_lines row when the
// month's sheet is finalized, otherwise the LIVE computeSalaryLine
// result — the exact choice the employee detail popup makes
// (lib/payroll.ts employeeDetail / salarySlip). What lives here is
// only the assembly around that line: which source wins, and how the
// line's components lay out as the slip's earnings / deductions rows
// (the popup's own labels and show-rules, so slip, popup and sheet
// can never tell three different stories).

/** The salary line's figures — structurally the SalaryLineComputation
 *  of lib/payroll.ts (and a frozen salary_sheet_lines row once its
 *  numeric columns are normalized the way fetchSalarySheet does). */
export interface SlipFigures {
  days_present: number;
  days_absent: number;
  days_leave: number;
  base_paisa: number;
  absence_deduction_paisa: number;
  advances_paisa: number;
  fines_paisa: number;
  bonuses_paisa: number;
  commission_sales_paisa: number;
  commission_paisa: number;
  staff_advance_outstanding_paisa: number;
  staff_advance_deduction_paisa: number;
  self_order_outstanding_paisa: number;
  self_order_deduction_paisa: number;
  /** Advanced payroll (191): hours worked from clock in/out, the
   *  overtime hours + pay, and the refreshment pay. All default 0 —
   *  a pre-191 frozen line reads them as 0 and the slip is unchanged. */
  worked_hours: number;
  overtime_hours: number;
  overtime_paisa: number;
  refreshment_paisa: number;
  net_paisa: number;
}

/** Which line the slip prints: the frozen finalized line when there
 *  is one (the month is sealed — live figures would keep moving with
 *  edits the sheet no longer reflects), otherwise the live-computed
 *  line. Null when neither exists (no salary profile / no line). */
export function pickSlipFigures(
  frozen: SlipFigures | null,
  live: SlipFigures | null,
): { figures: SlipFigures; finalized: boolean } | null {
  if (frozen) return { figures: frozen, finalized: true };
  if (live) return { figures: live, finalized: false };
  return null;
}

export interface SlipRow {
  label: string;
  amount_paisa: number;
  /** "" for the gross row, "+" an addition, "−" a deduction. */
  sign: "" | "+" | "−";
  section: "earnings" | "deductions";
}

/** The slip's money rows, in the popup's order with the popup's
 *  labels: the gross always shows; every other component shows only
 *  when it is non-zero (a Rs 0 row would be noise on paper the
 *  employee keeps). The signed sum of the rows ALWAYS equals the
 *  line's net_paisa — the assembly adds and removes nothing:
 *    net = base + bonuses + commission + overtime + refreshment
 *        − absence − advances − fines − tracked advance − self orders
 *  which is exactly how computeSalaryLine composes its net. The
 *  refreshment is ALWAYS its own line (owner rule — never merged
 *  into the base), and the overtime line carries its hours. */
export function buildSlipRows(
  figures: SlipFigures,
  salaryType: "fixed" | "per_day",
  lang: SlipLang = "en",
): SlipRow[] {
  const L = SLIP_LABELS[lang];
  const rows: SlipRow[] = [
    {
      label: salaryType === "per_day" ? L.grossPerDay : L.grossFixed,
      amount_paisa: figures.base_paisa,
      sign: "",
      section: "earnings",
    },
  ];
  if (figures.refreshment_paisa !== 0) {
    rows.push({ label: L.refreshment, amount_paisa: figures.refreshment_paisa, sign: "+", section: "earnings" });
  }
  if (figures.overtime_paisa !== 0) {
    rows.push({
      label: `${L.overtime} (${formatHours(figures.overtime_hours)} ${L.hrs})`,
      amount_paisa: figures.overtime_paisa,
      sign: "+",
      section: "earnings",
    });
  }
  if (figures.bonuses_paisa !== 0) {
    rows.push({ label: L.bonuses, amount_paisa: figures.bonuses_paisa, sign: "+", section: "earnings" });
  }
  if (figures.commission_paisa !== 0) {
    rows.push({ label: L.commission, amount_paisa: figures.commission_paisa, sign: "+", section: "earnings" });
  }
  if (figures.absence_deduction_paisa !== 0) {
    rows.push({ label: L.absence, amount_paisa: figures.absence_deduction_paisa, sign: "−", section: "deductions" });
  }
  if (figures.advances_paisa !== 0) {
    rows.push({ label: L.advancesMonth, amount_paisa: figures.advances_paisa, sign: "−", section: "deductions" });
  }
  if (figures.fines_paisa !== 0) {
    rows.push({ label: L.fines, amount_paisa: figures.fines_paisa, sign: "−", section: "deductions" });
  }
  if (figures.staff_advance_deduction_paisa !== 0) {
    rows.push({ label: L.advanceBalance, amount_paisa: figures.staff_advance_deduction_paisa, sign: "−", section: "deductions" });
  }
  if (figures.self_order_deduction_paisa !== 0) {
    rows.push({ label: L.selfOrders, amount_paisa: figures.self_order_deduction_paisa, sign: "−", section: "deductions" });
  }
  return rows;
}

/** Hours for the slip's overtime line: whole hours plain, fractions
 *  to two places with trailing zeros trimmed ("14", "12.5"). */
export function formatHours(hours: number): string {
  const h = Math.max(0, Number(hours) || 0);
  return Number.isInteger(h) ? String(h) : String(Math.round(h * 100) / 100);
}

// ---------------------------------------------------------------------------
// Slip labels (191): English is the default; Urdu is the owner's
// toggle for staff who read Urdu (research M11 — Urdu slips are the
// local standard). Labels only — figures, signs and order never
// change with the language.
// ---------------------------------------------------------------------------
export type SlipLang = "en" | "ur";

export interface SlipLabels {
  salarySlip: string;
  statusFinalized: string;
  statusDraft: string;
  employee: string;
  name: string;
  staffCode: string;
  role: string;
  designation: string;
  salary: string;
  salaryType: string;
  fixedMonthly: string;
  perDay: string;
  monthlySalary: string;
  dailyRate: string;
  salaryBasis: string;
  days: string;
  perDayRate: string;
  commissionOnSales: string;
  attendance: string;
  present: string;
  absent: string;
  onLeave: string;
  workedHours: string;
  overtimeHours: string;
  earnings: string;
  deductions: string;
  noDeductions: string;
  netPayable: string;
  grossFixed: string;
  grossPerDay: string;
  refreshment: string;
  overtime: string;
  hrs: string;
  bonuses: string;
  commission: string;
  absence: string;
  advancesMonth: string;
  fines: string;
  advanceBalance: string;
  selfOrders: string;
  advanceRemaining: string;
  selfRemaining: string;
  carriesForward: string;
  draftNote: string;
  employeeSignature: string;
  managerSignature: string;
  systemGenerated: string;
  duty: string;
  weeklyOff: string;
}

export const SLIP_LABELS: Record<SlipLang, SlipLabels> = {
  en: {
    salarySlip: "Salary Slip",
    statusFinalized: "Finalized",
    statusDraft: "Draft",
    employee: "Employee",
    name: "Name",
    staffCode: "Staff code",
    role: "Role",
    designation: "Designation",
    salary: "Salary",
    salaryType: "Salary type",
    fixedMonthly: "Fixed monthly",
    perDay: "Per day",
    monthlySalary: "Monthly salary",
    dailyRate: "Daily rate",
    salaryBasis: "Salary basis",
    days: "days",
    perDayRate: "Per-day rate",
    commissionOnSales: "on own sales",
    attendance: "Attendance",
    present: "Present",
    absent: "Absent",
    onLeave: "On leave",
    workedHours: "Worked hours",
    overtimeHours: "Overtime hours",
    earnings: "Earnings",
    deductions: "Deductions",
    noDeductions: "No deductions",
    netPayable: "Net payable",
    grossFixed: "Gross salary (monthly base)",
    grossPerDay: "Gross earnings (days worked × daily rate)",
    refreshment: "Refreshment allowance",
    overtime: "Overtime",
    hrs: "hrs",
    bonuses: "Bonuses",
    commission: "Commission",
    absence: "Absence deduction",
    advancesMonth: "Advances (this month)",
    fines: "Fines",
    advanceBalance: "Advance balance deducted",
    selfOrders: "Staff self-order dues deducted",
    advanceRemaining: "Advance balance remaining after this slip",
    selfRemaining: "Staff self-order dues remaining after this slip",
    carriesForward: "it carries forward to the next salary",
    draftNote:
      "Draft slip — figures are computed from the records so far and become final when the month's salary sheet is finalized.",
    employeeSignature: "Employee signature",
    managerSignature: "Manager signature",
    systemGenerated: "This is a system-generated salary slip.",
    duty: "Duty",
    weeklyOff: "Weekly off",
  },
  ur: {
    salarySlip: "تنخواہ کی پرچی",
    statusFinalized: "حتمی",
    statusDraft: "مسودہ",
    employee: "ملازم",
    name: "نام",
    staffCode: "اسٹاف کوڈ",
    role: "عہدہ",
    designation: "عہدہ",
    salary: "تنخواہ",
    salaryType: "تنخواہ کی قسم",
    fixedMonthly: "ماہانہ مقررہ",
    perDay: "روزانہ",
    monthlySalary: "ماہانہ تنخواہ",
    dailyRate: "روزانہ اجرت",
    salaryBasis: "تنخواہ کی بنیاد",
    days: "دن",
    perDayRate: "فی دن اجرت",
    commissionOnSales: "اپنی فروخت پر",
    attendance: "حاضری",
    present: "حاضر",
    absent: "غیر حاضر",
    onLeave: "چھٹی پر",
    workedHours: "کام کے گھنٹے",
    overtimeHours: "اوور ٹائم گھنٹے",
    earnings: "آمدنی",
    deductions: "کٹوتیاں",
    noDeductions: "کوئی کٹوتی نہیں",
    netPayable: "قابلِ ادا تنخواہ",
    grossFixed: "کل تنخواہ (ماہانہ بنیاد)",
    grossPerDay: "کل کمائی (کام کے دن × روزانہ اجرت)",
    refreshment: "ریفریشمنٹ الاؤنس",
    overtime: "اوور ٹائم",
    hrs: "گھنٹے",
    bonuses: "بونس",
    commission: "کمیشن",
    absence: "غیر حاضری کی کٹوتی",
    advancesMonth: "ایڈوانس (اس مہینے)",
    fines: "جرمانے",
    advanceBalance: "ایڈوانس بیلنس کٹوتی",
    selfOrders: "اپنے آرڈر کی بقایا کٹوتی",
    advanceRemaining: "اس پرچی کے بعد باقی ایڈوانس بیلنس",
    selfRemaining: "اس پرچی کے بعد باقی اپنے آرڈر کی بقایا",
    carriesForward: "اگلی تنخواہ میں منتقل ہو جائے گا",
    draftNote:
      "مسودہ پرچی — اعداد اب تک کے ریکارڈ سے بنے ہیں اور مہینے کی تنخواہ شیٹ حتمی ہونے پر پکے ہو جائیں گے۔",
    employeeSignature: "ملازم کے دستخط",
    managerSignature: "منیجر کے دستخط",
    systemGenerated: "یہ سسٹم کی بنی ہوئی تنخواہ کی پرچی ہے۔",
    duty: "ڈیوٹی",
    weeklyOff: "ہفتہ وار چھٹی",
  },
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-10" → "October 2026" for the slip header. Plain string
 *  work — no Date, so no timezone can shift the month. */
export function monthLabel(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const name = MONTH_NAMES[(m ?? 1) - 1] ?? "";
  return `${name} ${y}`;
}
