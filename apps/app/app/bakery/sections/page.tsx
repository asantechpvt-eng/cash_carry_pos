import { requireAdminSession } from "@/lib/guard";
import SectionsApp from "./SectionsApp";

export const dynamic = "force-dynamic";

// Bakery sections (169) — departments ARE the production sections.
// Signed in AND PIN-verified like every back-office screen; who may
// actually read/write is enforced by the APIs themselves (owner /
// supervisor / karigar, behind the bakery_karkhana feature key).
export default async function BakerySectionsPage() {
  await requireAdminSession();
  return <SectionsApp />;
}
