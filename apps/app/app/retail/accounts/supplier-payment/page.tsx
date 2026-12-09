import { redirect } from "next/navigation";

// Owner Dec 9, 2026: this Accounts tab doubled the Supplier
// Ledger, so it was removed. Old links land on the ledger,
// where supplier payments are recorded.
export default function AccountsSupplierPaymentPage() {
  redirect("/retail/ledgers/suppliers");
}
