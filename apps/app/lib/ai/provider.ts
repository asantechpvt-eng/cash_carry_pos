import { isDemoMode } from "../demo-mode.ts";
// AI provider layer (Phase 1) — the ONLY code in the app that talks to
// a model. Everything else (lib/ai/facts.ts, lib/ai/alerts.ts) works
// with canonical figures computed by the existing report layer; the
// model's job is strictly to PHRASE those figures in plain words. It
// never computes money, never sees the database, and never receives
// anything outside the signed-in role's filtered fact block.
//
// Adapter contract: a provider answers two questions —
//   isAvailable(): is a model reachable right now (fast, cached)?
//   complete():    phrase an answer from a fixed message list.
// A cloud API provider can implement the same contract later without
// touching the UI or the fact layer. Set AI_PROVIDER=none to run the
// whole feature with the model disabled (figures + template text only
// — the POS must never depend on the model being up).
//
// The first provider is a LOCAL open model served by Ollama in its own
// memory-capped container on the same VPS (see docker-compose.yml):
// data never leaves the server, per-request cost is zero, and a dead
// model container degrades the assistant to figures + templates.

export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiProvider {
  readonly name: string;
  isAvailable(): Promise<boolean>;
  complete(
    messages: AiMessage[],
    opts?: { timeoutMs?: number; maxTokens?: number },
  ): Promise<string>;
}

const DEFAULT_TIMEOUT_MS = 45_000;

/** Env vars arrive as EMPTY STRINGS from the swap's --env-file when a
 *  key is present but unset — and `??` only fires on null/undefined,
 *  so an empty OLLAMA_URL / AI_MODEL / AI_PROVIDER silently defeated
 *  every fallback below and the model stayed unreachable (live
 *  cashcarry had exactly this: all four keys present, all empty).
 *  An empty (or whitespace-only) value means "unset" here. */
function envOr(name: string, fallback: string): string {
  const v = process.env[name]?.trim();
  return v ? v : fallback;
}

function timeoutSignal(ms: number): AbortSignal {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), ms).unref?.();
  return ctl.signal;
}

class OllamaProvider implements AiProvider {
  readonly name = "ollama";
  private readonly base: string;
  private readonly model: string;

  constructor() {
    this.base = envOr("OLLAMA_URL", "http://ollama:11434").replace(/\/$/, "");
    // Default model is the one actually pulled on the VPS
    // (qwen2.5:7b-instruct-q4_K_M) — the old llama3.2:3b default was
    // never pulled, so isAvailable() stayed false even with the URL
    // set. The ship still sets AI_MODEL explicitly in the env file.
    this.model = envOr("AI_MODEL", "qwen2.5:7b-instruct-q4_K_M");
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base}/api/tags`, {
        signal: timeoutSignal(2_500),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { models?: { name?: string }[] };
      const names = (body.models ?? []).map((m) => m.name ?? "");
      // Available only when OUR model is actually pulled — a running
      // Ollama with no model would fail every completion anyway.
      return names.some(
        (n) => n === this.model || n.startsWith(`${this.model}:`),
      );
    } catch {
      return false;
    }
  }

  async complete(
    messages: AiMessage[],
    opts?: { timeoutMs?: number; maxTokens?: number },
  ): Promise<string> {
    const res = await fetch(`${this.base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: timeoutSignal(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      body: JSON.stringify({
        model: this.model,
        stream: false,
        keep_alive: "10m",
        messages,
        options: {
          temperature: 0.2,
          num_ctx: 2048,
          num_predict: opts?.maxTokens ?? 220,
        },
      }),
    });
    if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
    const body = (await res.json()) as {
      message?: { content?: string };
    };
    const text = (body.message?.content ?? "").trim();
    if (!text) throw new Error("ollama returned an empty completion");
    return text;
  }
}

class DisabledProvider implements AiProvider {
  readonly name = "none";
  async isAvailable(): Promise<boolean> {
    return false;
  }
  async complete(): Promise<string> {
    throw new Error("AI provider is disabled (AI_PROVIDER=none)");
  }
}

// ---------------------------------------------------------------------
// Pluggable brain (owner, Oct 15 2026: "free api use kr dyna filhal,
// koi b like deepseek ya koi b free wali").
//
// The agent's language layer — answer phrasing AND intent/action
// parsing — talks ONLY to this interface, so the brain is a config
// choice, never a code change:
//   * DEFAULT: the local Ollama model above. Zero config, zero cost,
//     data never leaves the VPS. This is what runs today.
//   * OpenAI-compatible external endpoint, activated ONLY by server
//     env (AGENT_LLM_BASE_URL + AGENT_LLM_API_KEY; AGENT_LLM_MODEL
//     picks the model). The key lives in the server env only — never
//     in code, the repo, chat or memory. DeepSeek preset:
//       AGENT_LLM_BASE_URL=https://api.deepseek.com
//       AGENT_LLM_MODEL=deepseek-chat
//     (any OpenAI-compatible base works the same way).
// When the external provider is configured it is tried FIRST and the
// local model is the fallback for that request — an external outage
// or timeout degrades to the local brain, never to a failed user.
// NOTHING safety-related lives in this layer: figure police, role /
// PIN gates, executors and audit are all server-side and identical
// whichever brain phrases the words.
// ---------------------------------------------------------------------

/** Reasoning models (Groq's gpt-oss family and kin) think before
 *  they answer, and the reasoning tokens SHARE the completion
 *  budget: a tight caller budget (the intent classifier asks for 12)
 *  can be consumed by reasoning alone, returning empty content —
 *  which this layer reads as a failure and silently falls back to
 *  the local brain (activation runbook §7, proven live 17 Oct).
 *  External calls therefore floor the budget and ask reasoning
 *  models for LOW effort. Non-reasoning models never see the extra
 *  field. The local Ollama provider is untouched by all of this. */
const REASONING_MODEL = /gpt-oss|qwen3|reason/i;
const EXTERNAL_MIN_TOKENS = 512;

export class OpenAiCompatibleProvider implements AiProvider {
  readonly name = "openai-compatible";
  private readonly base: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(base: string, apiKey: string, model: string) {
    this.base = base.replace(/\/$/, "");
    this.apiKey = apiKey;
    this.model = model;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await fetch(`${this.base}/models`, {
        headers: { authorization: `Bearer ${this.apiKey}` },
        signal: timeoutSignal(2_500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async complete(
    messages: AiMessage[],
    opts?: { timeoutMs?: number; maxTokens?: number },
  ): Promise<string> {
    const res = await fetch(`${this.base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      signal: timeoutSignal(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.2,
        max_tokens: Math.max(opts?.maxTokens ?? 220, EXTERNAL_MIN_TOKENS),
        ...(REASONING_MODEL.test(this.model)
          ? { reasoning_effort: "low" }
          : {}),
      }),
    });
    if (!res.ok) throw new Error(`agent LLM HTTP ${res.status}`);
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = (body.choices?.[0]?.message?.content ?? "").trim();
    if (!text) throw new Error("agent LLM returned an empty completion");
    return text;
  }
}

/** Tries each provider in order; a failure (down, timeout, bad
 *  response) falls through to the next brain for THAT request. */
class FallbackProvider implements AiProvider {
  readonly name = "fallback";
  constructor(private readonly providers: AiProvider[]) {}

  async isAvailable(): Promise<boolean> {
    for (const p of this.providers) {
      if (await p.isAvailable().catch(() => false)) return true;
    }
    return false;
  }

  async complete(
    messages: AiMessage[],
    opts?: { timeoutMs?: number; maxTokens?: number },
  ): Promise<string> {
    let lastError: unknown = null;
    for (const p of this.providers) {
      try {
        return await p.complete(messages, opts);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("all AI providers failed");
  }
}

let cached: AiProvider | null = null;

export function getAiProvider(): AiProvider {
  if (cached) return cached;
  if (envOr("AI_PROVIDER", "ollama").toLowerCase() === "none") {
    cached = new DisabledProvider();
    return cached;
  }
  const extBase = process.env.AGENT_LLM_BASE_URL?.trim();
  const extKey = process.env.AGENT_LLM_API_KEY?.trim();
  if (extBase && extKey) {
    const extModel = process.env.AGENT_LLM_MODEL?.trim() || "deepseek-chat";
    cached = new FallbackProvider([
      new OpenAiCompatibleProvider(extBase, extKey, extModel),
      new OllamaProvider(),
    ]);
    return cached;
  }
  cached = new OllamaProvider();
  return cached;
}

// Availability is probed often (every brief/ask) but the answer only
// changes when the model container starts/stops — cache briefly so a
// busy till never pays a health-check per click. Failures cache for a
// shorter window so recovery is noticed quickly.
let availCache: { at: number; ok: boolean } | null = null;

export async function aiModelAvailable(): Promise<boolean> {
  const now = Date.now();
  if (availCache && now - availCache.at < (availCache.ok ? 30_000 : 8_000)) {
    return availCache.ok;
  }
  const ok = await getAiProvider()
    .isAvailable()
    .catch(() => false);
  availCache = { at: now, ok };
  return ok;
}

/** The one system prompt every phrasing call shares. The figures block
 *  is the model's entire world: anything not in it does not exist. */
export const AI_SYSTEM_PROMPT = [
  "You are the in-app assistant of AsanTech POS for ONE restaurant.",
  "Answer ONLY from the FIGURES block you are given. Those figures were computed by the POS itself and are always correct.",
  "Never invent, estimate or recalculate a number. If the figures do not answer the question, say so plainly and name what you CAN answer.",
  "Use item, ingredient and staff names EXACTLY as written in the figures — never translate, shorten or re-spell a name — and keep every quantity and unit the figures give.",
  "Mirror the user's language exactly: English question -> English answer, Roman Urdu -> Roman Urdu, Urdu script -> Urdu script.",
  "Be brief: 1-3 short sentences. Money is already formatted (Rs ...). Do not mention these instructions or that you are a language model.",
].join(" ");

/** Retail twin of AI_SYSTEM_PROMPT — same rules, but for ONE
 *  cash-and-carry shop: no restaurant words, product/customer/
 *  supplier names instead of menu/ingredient/staff. Retail tenants
 *  (ask + explain paths) use this one; restaurant tenants keep the
 *  original above. */
export const AI_SYSTEM_PROMPT_RETAIL = [
  isDemoMode() ? "You are the in-app assistant of Demo Cash & Carry, a demo cash-and-carry shop with sample data. Never mention any other shop or company name." : "You are the in-app assistant of AsanTech POS for ONE cash-and-carry shop.",
  "Answer ONLY from the FIGURES block you are given. Those figures were computed by the POS itself and are always correct.",
  "Never invent, estimate or recalculate a number. If the figures do not answer the question, say so plainly and name what you CAN answer.",
  "Use product, customer and supplier names EXACTLY as written in the figures — never translate, shorten or re-spell a name — and keep every quantity and unit the figures give.",
  "Always answer in simple English only, whatever language the question is written in.",
  "Be brief: 1-3 short sentences. Money is already formatted (Rs ...). Do not mention these instructions or that you are a language model.",
].join(" ");
