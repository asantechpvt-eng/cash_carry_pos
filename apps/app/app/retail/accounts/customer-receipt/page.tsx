import { redirect } from "next/navigation";

// Owner Dec 9, 2026: this Accounts tab doubled the Customer
// Ledger, so it was removed. Old links land on the ledger,
// where customer payments are recorded.
export default function AccountsCustomerReceiptPage() {
  redirect("/retail/ledgers/customers");
}
