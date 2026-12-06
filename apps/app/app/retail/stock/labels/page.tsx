import { Suspense } from "react";
import { requireAdminSession } from "@/lib/guard";
import LabelsApp from "./LabelsApp";

export const dynamic = "force-dynamic";

// Retail barcode labels (038) — select products, choose copies, print.
// (DOE #28) LabelsApp reads ?grn= for print-in-sequence, so it sits
// behind Suspense like the GRN detail page.
export default async function RetailLabelsPage() {
  await requireAdminSession();
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading labels…</p>}>
      <LabelsApp />
    </Suspense>
  );
}
