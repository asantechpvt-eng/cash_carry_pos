import { requireAdminSession } from "@/lib/guard";
import CounterApp from "./CounterApp";

export const dynamic = "force-dynamic";

// Retail Counter (037, Retail POS C1). Same gate as the till: signed
// in AND PIN-verified. The retail_counter feature + business-type
// gate are enforced by the APIs this screen loads from.
export default async function RetailCounterPage() {
  await requireAdminSession();
  return <CounterApp />;
}
