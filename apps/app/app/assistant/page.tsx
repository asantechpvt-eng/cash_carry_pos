import { requireAdminSession } from "@/lib/guard";
import AssistantApp from "./AssistantApp";

export const dynamic = "force-dynamic";

// AI Assistant (Phase 1) — one agent per role. The page shell is the
// standard signed-in + PIN-verified gate every staff screen uses; the
// role scoping itself is enforced server-side in /api/ai/* (the API
// only ever fetches figures the caller's role may already see).
export default async function AssistantPage() {
  await requireAdminSession();
  return <AssistantApp />;
}
