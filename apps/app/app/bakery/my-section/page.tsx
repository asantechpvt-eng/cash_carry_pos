import { requireAdminSession } from "@/lib/guard";
import MySectionApp from "./MySectionApp";

export const dynamic = "force-dynamic";

// My Section (169) — the signed-in karigar's own department: their
// stock, running-low lines, open demands and in-progress orders.
// Signed in AND PIN-verified like every back-office screen; the API
// returns a plain message when the user has no department assigned.
export default async function BakeryMySectionPage() {
  await requireAdminSession();
  return <MySectionApp />;
}
