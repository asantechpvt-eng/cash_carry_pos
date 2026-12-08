import { requireAdminSession } from "@/lib/guard";
import RemindersApp from "./RemindersApp";

export const dynamic = "force-dynamic";

// Udhaar Reminders (owner Dec 8, 2026) — khata customers who owe,
// with due dates (oldest unpaid bill + due window), status and a
// one-click WhatsApp reminder. Retail tenants only: the API gates
// on the udhaar feature + the credit module, and the sidebar entry
// renders retail-only.
export default async function RetailUdhaarRemindersPage() {
  await requireAdminSession();
  return <RemindersApp />;
}
