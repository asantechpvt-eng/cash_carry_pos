"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import MyAttendanceCard from "../components/MyAttendanceCard";

// My Attendance — the tab's shell. Every staff role lands on their
// OWN record (MyAttendanceCard, shared with /account). Owner and
// accountant never belong here: the owner manages attendance in
// Staff, the accountant works it in Payroll & HR, so a direct visit
// sends them there instead of showing the self view. A role fetch
// that fails renders the card anyway — the data API is self-scoped,
// so a member can only ever see their own days, and a failed
// identity fetch must not lock a staff member out of their own
// attendance.
export default function MyAttendanceApp() {
  const router = useRouter();
  const [role, setRole] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        setRole(typeof d?.role === "string" ? d.role : null);
      })
      .catch(() => {
        if (!cancelled) setRole(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (role === "owner") {
      router.replace("/staff");
    } else if (role === "accountant") {
      router.replace("/payroll");
    }
  }, [role, router]);

  if (role === "owner" || role === "accountant") {
    return (
      <main className="mx-auto min-h-screen w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-6">
        <p className="text-sm text-muted">
          {role === "owner"
            ? "Taking you to Staff…"
            : "Taking you to Payroll & HR…"}
        </p>
      </main>
    );
  }

  return (
    <main className="retail-neat mx-auto min-h-screen w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-6">
      <div className="mb-4">
        <h1 className="text-2xl font-bold">My Attendance</h1>
        <p className="mt-1 text-sm text-muted">
          Your own attendance for the month — which days you were
          present, absent or on leave, and your hours worked. Only
          you can see this; the owner and your manager see the same
          record in Staff.
        </p>
      </div>
      <div className="grid gap-4">
        <MyAttendanceCard />
      </div>
    </main>
  );
}
