import { requireAdminSession } from "@/lib/guard";
import DashboardApp from "../dashboard/DashboardApp";

export const dynamic = "force-dynamic";

// Counter History (owner Dec 16): menu Counter dropdown se khulta
// hai, dashboard par duplicate tab nahi.
export default async function CounterHistoryPage() {
  await requireAdminSession();
  return <DashboardApp mode="counter_history" />;
}
