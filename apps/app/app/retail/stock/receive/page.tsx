import { requireAdminSession } from "@/lib/guard";
import ReceiveApp from "./ReceiveApp";

export const dynamic = "force-dynamic";

// Retail GRN receiving wizard (038) — see ReceiveApp for the flow.
export default async function RetailReceivePage() {
  await requireAdminSession();
  return <ReceiveApp />;
}
