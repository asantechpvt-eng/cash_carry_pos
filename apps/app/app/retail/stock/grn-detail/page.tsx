import { Suspense } from "react";
import { requireAdminSession } from "@/lib/guard";
import GrnDetailApp from "./GrnDetailApp";

export const dynamic = "force-dynamic";

export default async function RetailGrnDetailPage() {
  await requireAdminSession();
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading the GRN…</p>}>
      <GrnDetailApp />
    </Suspense>
  );
}
