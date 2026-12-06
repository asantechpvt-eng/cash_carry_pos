import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { ACCOUNTING_BOOKS_ROLES } from "@/lib/finance-roles";
import { isFailure, reverseJournalEntry } from "@/lib/accounting";

// POST /api/accounting/journal/[id]/reverse — { pin }
// Writes the mirror entry (supervisor PIN required — a posting is a
// financial record, unwinding one is a supervisor act). The original
// entry is never edited or deleted.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "accounting");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ACCOUNTING_BOOKS_ROLES, { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Journal entry not found");
  const body = (await readJson(req)) ?? {};
  const pin = typeof body.pin === "string" ? body.pin : null;

  const result = await withTenant(session.tenantId, (client) =>
    reverseJournalEntry(client, session, id, { pin, requirePin: true }),
  );
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ reversal: result });
}
