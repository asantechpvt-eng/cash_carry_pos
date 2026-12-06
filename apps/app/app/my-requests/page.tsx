import { requireAdminSession } from "@/lib/guard";
import MyRequestsApp from "./MyRequestsApp";

export const dynamic = "force-dynamic";

// My Requests (owner order, Oct 25 2026): every staff member's own
// leave + advance requests, reachable from their own sidebar in
// every role. The page gate is the standard signed-in + PIN-verified
// session; the lists themselves come only from the self-scoped
// /mine routes, so a member can only ever see their own requests
// here — the privacy rule is enforced by the APIs, not by this
// page hiding. The owner and the accountant have no nav entry for
// this page (their queues live in Staff / Payroll & HR), but the
// page itself stays open to them too — an owner asking for leave
// is decided by the supervisor, like anyone else.
export default async function MyRequestsPage() {
  await requireAdminSession();
  return <MyRequestsApp />;
}
