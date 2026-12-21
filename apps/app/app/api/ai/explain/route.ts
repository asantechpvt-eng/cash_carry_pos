import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  notFound,
  readJson,
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
  reqString,
} from "@/lib/api";
import { computeSmartAlerts, type AlertAudience } from "@/lib/ai/alerts";
import {
  aiModelAvailable,
  getAiProvider,
  AI_SYSTEM_PROMPT,
  AI_SYSTEM_PROMPT_RETAIL,
} from "@/lib/ai/provider";
import { answerFiguresAreFaithful } from "@/lib/ai/facts";
import { fetchBusinessType, isRetailTenant } from "@/lib/ai/retail-facts";
import { detectLang } from "@/lib/ai/lang";

// POST /api/ai/explain { id } — ask the model to phrase ONE alert in
// plain words. The client sends only the alert's stable id; the
// server recomputes the caller's alerts and phrases the matching one,
// so nothing the client claims about figures is ever trusted. Model
// down → the alert's own template detail is returned as the
// explanation (source: "template"), never an error.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const id = reqString(body.id, 200);
  if (!id) return badRequest("id is required");
  const role = (await sessionRole(session)) ?? "";
  const audience: AlertAudience =
    role === "owner" || role === "supervisor"
      ? {
          kind: "manager",
          isOwner: role === "owner",
          pinVerified: session.pinVerified === true,
        }
      : { kind: "role", role, userId: session.userId };

  const { alerts, isRetail } = await withTenant(session.tenantId, async (client) => {
    const { alerts } = await computeSmartAlerts(client, session.tenantId, audience);
    const businessType = await fetchBusinessType(client, session.tenantId);
    return { alerts, isRetail: isRetailTenant(businessType) };
  });
  const alert = alerts.find((a) => a.id === id);
  if (!alert) return notFound("That alert is no longer active");

  const available = await aiModelAvailable();
  if (available) {
    try {
      const figures = alert.figures
        .map((f) => `${f.label}: ${f.value}`)
        .join("; ");
      const text = await getAiProvider().complete(
        [
          // Retail tenants get the retail system prompt (no
          // restaurant words) — same rule as the ask path.
          { role: "system", content: isRetail ? AI_SYSTEM_PROMPT_RETAIL : AI_SYSTEM_PROMPT },
          {
            role: "user",
            content: `FIGURES (the only facts you may use):\nAlert: ${alert.title}\n${figures}\nDetail: ${alert.detail}\n\nQUESTION: Explain this alert in one or two plain sentences — what happened and what should be checked first.`,
          },
        ],
        { maxTokens: 140 },
      );
      const allowedFacts = `${alert.title}\n${figures}\n${alert.detail}`;
      if (
        text &&
        text.length <= 1200 &&
        // Retail is English only: a Roman Urdu/Urdu model phrasing
        // falls back to the alert's English template detail.
        (!isRetail || detectLang(text) === "en") &&
        answerFiguresAreFaithful(text, allowedFacts)
      ) {
        return NextResponse.json({ explanation: text, source: "model" });
      }
    } catch {
      // fall through to the template
    }
  }
  return NextResponse.json({ explanation: alert.detail, source: "template" });
}
