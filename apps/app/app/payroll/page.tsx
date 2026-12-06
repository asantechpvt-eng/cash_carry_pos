import { requireAdminSession } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { payrollRolesForBusinessType } from "@/lib/finance-roles";
import { tenantBusinessType } from "@/lib/features";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import PayrollApp from "./PayrollApp";
import FinanceOnlyNotice from "../components/FinanceOnlyNotice";

export const dynamic = "force-dynamic";

// Payroll & HR — salary sheets, employee money, slips. Owner +
// accountant ONLY (PAYROLL_ROLES in lib/finance-roles.ts; the
// Oct-12 salary lock, reaffirmed by the Oct-22 finance privacy
// lockdown): the page refuses every other role server-side and
// every payroll money API enforces the same gate with PIN on
// top. A staff member's own money lives on /account ("My Money"),
// never here. Retail-family exception (owner order, Dec 5, 2026):
// at retail shops the manager (supervisor) has COMPLETE payroll +
// staff access, so payrollRolesForBusinessType admits him there;
// restaurant tenants are unchanged.
export default async function PayrollPage() {
  const session = await requireAdminSession();
  const role = await sessionRole(session);
  const businessType = await tenantBusinessType(session.tenantId);
  if (!role || !payrollRolesForBusinessType(businessType).includes(role)) {
    return (
      <FinanceOnlyNotice
        area="Payroll & HR"
        place={isRetailFamilyBusinessType(businessType) ? "shop" : "restaurant"}
      />
    );
  }
  // Retail-family tenants (retail / bakery / department store) get
  // the extra-simple attendance view and shop wording; restaurant
  // tenants keep the existing screens word for word (owner,
  // Dec 3, 2026: "attendance bilkul easy ... restaurant ka kahi
  // zikr na ho").
  const retail = isRetailFamilyBusinessType(businessType);
  return <PayrollApp retail={retail} />;
}
