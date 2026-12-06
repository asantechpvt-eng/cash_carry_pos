"use client";

// Retail Manual Profits (Xona full-parity, Nov 2026) —
// /retail/manual-profits. Hand-entered profit the till did not
// capture (a side sale, a cash adjustment the owner counts as
// profit). The list is append-only by design — a record never
// touches the journal or the sales totals — and the form fields
// are exactly the store's (lib/retail-manual-profits.ts): Date,
// Source (max 120), Amount (Rs), Note (optional, max 500).
// The section below is the same component /retail/reports
// renders, so the two can never disagree.
import { PageHeader } from "../../components/ui";
import { ManualProfitsSection, ReportPrintShell } from "../components/ReportSections";

export default function ManualProfitsApp() {
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Manual Profits"
        subtitle="Profit the till did not capture, recorded by hand. It never touches the journal or the sales totals."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
      />
      <div className="retail-scroll">
        <ReportPrintShell title="Manual profits">
          <ManualProfitsSection />
        </ReportPrintShell>
      </div>
    </div>
  );
}
