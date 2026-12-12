import { redirect } from "next/navigation";

// Owner Dec 13, 2026: Account Heads tab removed (heads confuse
// karte the; expense type/category sirf Expense tab se banta
// hai). Purana bookmark/link Account Transactions par jaye.
export default function AccountsHeadsPage() {
  redirect("/retail/accounts/transactions");
}
