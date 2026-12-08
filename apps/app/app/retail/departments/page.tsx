import { requireDepartmentsPage } from "@/lib/guard";
import DepartmentsApp from "./DepartmentsApp";

export const dynamic = "force-dynamic";

// Departments (145, Phase B/D1) — CRUD for the reporting +
// counter-organisation dimension. Signed in AND PIN-verified like
// every back-office screen; who may actually read/write is enforced
// by the APIs themselves (owner / supervisor / cashier read,
// owner / supervisor write, plus the "departments" feature key
// behind the business-type gate — the gate passes it through for
// retail, bakery and department_store (Dec 7, 2026 + Dec 8, 2026
// parent decision A), so a retail tenant opens this page from the
// sidebar and creates departments here).
export default async function RetailDepartmentsPage() {
  await requireDepartmentsPage();
  return <DepartmentsApp />;
}
