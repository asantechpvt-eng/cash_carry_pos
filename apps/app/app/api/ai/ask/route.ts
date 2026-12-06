import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
  reqString,
} from "@/lib/api";
import { answerQuestion } from "@/lib/ai/facts";

// POST /api/ai/ask { question } — one question to the role's agent.
// The server enforces scope BEFORE fetching anything (lib/ai/facts):
// out-of-scope topics are refused from a template, in-scope figures
// come from the canonical reports, and the model — when reachable —
// only phrases them. The audit record keeps role + intent + source
// only; the question text itself is never stored (plan §5.4).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const question = reqString(body.question, 500);
  if (!question) return badRequest("question is required (max 500 characters)");
  const role = (await sessionRole(session)) ?? "";

  const result = await withTenant(session.tenantId, async (client) => {
    const r = await answerQuestion(client, session, role, question);
    await audit(client, session, "ai.ask", "ai_assistant", null, {
      role,
      intent: r.intent,
      source: r.source,
      refused: r.refused,
      model_available: r.model_available,
      action: r.action_id,
    });
    return r;
  });
  return NextResponse.json(result);
}
