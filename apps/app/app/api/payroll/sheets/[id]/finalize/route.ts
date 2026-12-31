import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { requirePayrollRole } from "@/lib/payroll-gate";
import { isFailure } from "@/lib/till";
import { finalizeSalarySheet } from "@/lib/payroll";

// POST /api/payroll/sheets/[id]/finalize — { supervisorPassword }.
// PIN-gated; freezes the sheet's lines and posts ONE journal entry
// (Dr 5300 Salary Expense / Cr 2040 Salary Payable) for the sheet's
// net total into the Phase 9 books.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): Payroll & HR is owner-only and
  // needs a PIN-verified session — salaries are the most private
  // data in the system.
  const roleDenied = await requirePayrollRole(session);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Salary sheet not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const password = typeof body.supervisorPassword === "string" ? body.supervisorPassword : null;

  const result = await withTenant(session.tenantId, (client) =>
    finalizeSalarySheet(client, session, id, password),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ sheet: result });
}
