import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

// Owner Dec 15, 2026: Users and User Security are ONE tab. The old
// Security Users address lands on Users, where the access matrix
// (Counter 1, Counter 2, everyone) lives.
export default function RetailRolesPage() {
  redirect("/retail/users");
}
