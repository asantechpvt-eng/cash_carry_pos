import { redirect } from "next/navigation";
import { readSession } from "@/lib/auth";
import StaffApp from "./StaffApp";

export const dynamic = "force-dynamic";

// /staff — Staff details, attendance management and fingerprint
// devices. Signed-in is enough to LAND here (no PIN wall — attendance
// work is a floor operation); every API behind it enforces the real
// gates (owner + manager/supervisor only), and the app hides itself
// for any other role. Salaries never appear here: they stay in
// Payroll & HR behind its owner-only + PIN gate.
export default async function StaffPage() {
  const session = await readSession();
  if (!session) redirect("/login");
  return <StaffApp />;
}
