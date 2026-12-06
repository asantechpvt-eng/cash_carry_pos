import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";

// POST /api/ai/act — TOMBSTONE (guide-only conversion, 19 Oct
// 2026; owner reversed the Oct-15 action-agent order).
//
// This route used to execute the Action Agent's confirmed
// proposals (price changes, stock entries, orders…). Asan is now
// a GUIDE-ONLY assistant: it cannot add, change or delete
// anything. The proposal machinery is deleted (lib/ai/proposals.ts
// is gone; no code path issues tokens any more), and this endpoint
// refuses EVERY execution attempt — including one carrying a
// still-valid pre-conversion token — with 410 GUIDE_ONLY. The
// refusal is audit-logged (agent.refused, reason "guide_only")
// whenever a session is present, so the trail stays honest: the
// attempt happened, nothing executed. A cancel report is accepted
// purely so an old client closing a stale card does not error —
// cancelling never executed anything anyway.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;

  const body = await readJson(req);
  const isCancel = body?.cancel === true;

  await withTenant(session.tenantId, async (client) => {
    await audit(
      client,
      session,
      isCancel ? "agent.cancelled" : "agent.refused",
      "ai_agent",
      null,
      isCancel
        ? { reason: "guide_only" }
        : { reason: "guide_only", attempted_execution: true },
    );
  }).catch(() => undefined);

  if (isCancel) {
    return NextResponse.json({ ok: true, cancelled: true });
  }
  return NextResponse.json(
    {
      error:
        "Asan is a guide-only assistant now — it explains how to do things but cannot change anything. Please make the change on the screen itself.",
      code: "GUIDE_ONLY",
    },
    { status: 410 },
  );
}
