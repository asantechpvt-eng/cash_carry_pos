"use client";

// AI Assistant — the full-page view of the signed-in role's agent.
// The brief (role cards + suggestions) comes from /api/ai/brief; the
// conversation itself is the shared AgentChat component — the same
// one the corner widget renders — so Q&A, clarifying questions and
// action proposal cards (Confirm / Cancel / PIN) behave identically
// on both surfaces. The page computes nothing; all scoping, gating
// and figures live server-side.
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { Card, EmptyNote, PageHeader } from "../components/ui";
import { IconAssistant } from "../components/icons";
import AgentChat from "../components/AgentChat";
import AvatarStage from "../components/AvatarStage";
import { useAvatarPrefs } from "@/lib/use-avatar-prefs";

interface AiCard {
  key: string;
  title: string;
  lines: { label: string; value: string }[];
}
interface Brief {
  role: string;
  cards: AiCard[];
  suggestions: string[];
  pin_required: boolean;
  model_available: boolean;
  business_type?: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  owner: "Owner",
  supervisor: "Supervisor",
  cashier: "Cashier",
  waiter: "Waiter",
  kitchen: "Kitchen",
  rider: "Rider",
  purchaser: "Purchaser",
};

export default function AssistantApp() {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [failed, setFailed] = useState(false);
  const [modelAvailable, setModelAvailable] = useState<boolean | null>(null);
  const avatarPrefs = useAvatarPrefs();

  useEffect(() => {
    let cancelled = false;
    apiGet<Brief>("/api/ai/brief")
      .then((b) => {
        if (cancelled) return;
        setBrief(b);
        setModelAvailable(b.model_available);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader
        title="AI Assistant"
        subtitle={
          brief
            ? `Your ${ROLE_LABELS[brief.role] ?? brief.role} guide — ask a question or ask how to do something; I'll walk you through the steps. I never change anything myself.`
            : "Loading your guide…"
        }
      />

      {modelAvailable === false && (
        <div className="mb-4 rounded-2xl border border-amber-500/30 bg-amber-500/[0.08] px-4 py-3 text-[13px] text-amber-200">
          The assistant's AI phrasing is not available right now —
          answers will be built straight from your figures, and all
          your cards below are here as usual. Everything else in the
          POS is working normally.
        </div>
      )}
      {brief?.pin_required && (
        <div className="mb-4 rounded-2xl border border-line bg-panel px-4 py-3 text-[13px] text-muted">
          For sales and report figures, please{" "}
          <a href="/pin" className="font-semibold text-emerald-300 underline">
            verify your PIN
          </a>{" "}
          first — the other cards and alerts are available either way.
        </div>
      )}

      {failed ? (
        <Card title="Assistant">
          <EmptyNote>
            The assistant could not be loaded. If AI is switched off
            for this business, it has to be enabled from the
            platform first.
          </EmptyNote>
        </Card>
      ) : brief === null ? (
        <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl"
            >
              <span className="skeleton-shimmer block h-3.5 w-24 rounded" />
              <span className="skeleton-shimmer mt-4 block h-5 w-40 rounded" />
              <span className="skeleton-shimmer mt-2.5 block h-3.5 w-32 rounded" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {brief.cards.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              {brief.cards.map((c) => (
                <Card key={c.key} title={c.title}>
                  <ul className="divide-y divide-line">
                    {c.lines.map((l, i) => (
                      <li
                        key={i}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <span className="min-w-0 truncate text-[13px] text-muted">
                          {l.label}
                        </span>
                        <span className="tnum shrink-0 text-sm font-semibold text-ink">
                          {l.value}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          )}

          <div className="panel-sheen mt-4 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel shadow-xl">
            {avatarPrefs.style === "3d" && (
              <div className="border-b border-line">
                <AvatarStage heightClass="h-52" />
              </div>
            )}
            <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-300 ring-1 ring-inset ring-white/10">
                <IconAssistant className="h-[18px] w-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">
                  Ask a question — or ask how to do something
                </p>
                <p className="text-xs text-faint">
                  {modelAvailable
                    ? "Answers are built from your real figures — in English, Roman Urdu or Urdu, whichever you write in. Ask me to do something and I'll give you the steps instead."
                    : "The AI phrasing is offline — answers come straight from your figures and the POS guide. Ask me to do something and I'll give you the steps instead."}
                </p>
              </div>
              {modelAvailable !== null && (
                <span
                  className={`ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                    modelAvailable
                      ? "bg-emerald-500/12 text-emerald-300"
                      : "bg-amber-500/12 text-amber-300"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      modelAvailable ? "bg-emerald-400" : "bg-amber-400"
                    }`}
                  />
                  {modelAvailable ? "AI on" : "Figures mode"}
                </span>
              )}
            </div>

            <AgentChat
              role={brief.role}
              suggestions={brief.suggestions}
              businessType={brief.business_type}
              onModelState={setModelAvailable}
            />
          </div>
        </>
      )}
    </div>
  );
}
