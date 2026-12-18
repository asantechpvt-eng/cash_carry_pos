import { NextResponse } from "next/server";

// PATCH /api/retail/accounts/heads/[id] — removed (owner Dec 13,
// 2026: Account Heads tab gone, heads are not renamed or
// deactivated from any screen; postings keep their system heads).
// 410 so an old bookmark/script fails plainly instead of quietly
// renaming a head nobody can see.
export async function PATCH(): Promise<Response> {
  return NextResponse.json(
    { error: "Account Heads are removed. Expense categories are managed from the Expense tab." },
    { status: 410 },
  );
}
