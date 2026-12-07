import { requireBakeryOrDepartmentPage } from "@/lib/guard";
import DepartmentsApp from "./DepartmentsApp";

export const dynamic = "force-dynamic";

// Departments (145, Phase B/D1) — CRUD for the reporting +
// counter-organisation dimension. Signed in AND PIN-verified like
// every back-office screen; who may actually read/write is enforced
// by the APIs themselves (owner / supervisor / cashier read,
// owner / supervisor write, plus the "departments" feature key
// behind the business-type gate — a plain retail tenant gets a 403
// from the API and never sees the sidebar entry).
export default async function RetailDepartmentsPage() {
  await requireBakeryOrDepartmentPage();
  return <DepartmentsApp />;
}
