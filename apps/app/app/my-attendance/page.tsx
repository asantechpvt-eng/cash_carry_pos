import { requireAdminSession } from "@/lib/guard";
import MyAttendanceApp from "./MyAttendanceApp";

export const dynamic = "force-dynamic";

// My Attendance (owner order, Oct 25 2026): every staff member's own
// attendance record, reachable from their own sidebar in every role.
// The page gate is the standard signed-in + PIN-verified session;
// the figures themselves come only from the self-scoped
// /api/payroll/attendance/mine, so a member can only ever see their
// own record here — the privacy rule is enforced by the API, not by
// this page hiding.
export default async function MyAttendancePage() {
  await requireAdminSession();
  return <MyAttendanceApp />;
}
