// Unit tests: the assistant PANEL is English (owner order,
// 19 Oct 2026) and carries no action machinery.
//   (b) no Roman-Urdu chrome strings remain in the assistant
//       panel components (AgentChat, AgentWidget, AssistantApp,
//       AvatarCompanion) or in Asan's /account settings card and
//       mic notes — answer CONTENT is exempt by design (answers
//       mirror the asker's language; only the chrome is pinned
//       to English), which is why this scans components, not the
//       answer layer;
//   (f) the Confirm/proposal machinery is gone from the client:
//       no proposal card type, nothing posts to /api/ai/act.
// Run: node --test lib/panel-english.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

const PANEL_FILES = [
  "../app/components/AgentChat.tsx",
  "../app/components/AgentWidget.tsx",
  "../app/components/AvatarCompanion.tsx",
  "../app/assistant/AssistantApp.tsx",
  "../app/account/page.tsx",
  "./speech-input.ts",
];

// Roman-Urdu chrome strings the panel used to ship (buttons,
// headings, placeholders, notes). Any one of them reappearing in
// a panel component is a regression of the owner's order.
const BANNED_CHROME = [
  "Bhejein",
  "Sawal",
  "poochein",
  "Aksar",
  "lazmi",
  "Sun raha hoon",
  "Awaz (voice)",
  "chhupayein",
  "wapas layein",
  "band karein",
  "Soch raha hai",
  "Jawab nahi ban saka",
  "kaam kahein",
  "Price badlo",
  "Order banao",
  "badlo",
  "Mere orders",
  "Mera COD",
  "dikhayein",
  "neeche kone",
  "ijazat",
  "Confirm ke baghair",
  "Confirm card par ayegi",
  "Agent commands",
];

test("(b) no Roman-Urdu chrome strings in the assistant panel", () => {
  for (const rel of PANEL_FILES) {
    const src = read(rel);
    for (const banned of BANNED_CHROME) {
      assert.ok(
        !src.includes(banned),
        `${rel} still carries Roman-Urdu chrome: "${banned}"`,
      );
    }
  }
});

test("(b) the English chrome is in place", () => {
  const chat = read("../app/components/AgentChat.tsx");
  for (const s of [
    "Type a question or ask for help…",
    "Send",
    "Guides &amp; help",
    "Frequently asked questions",
    "Thinking…",
    "How do I add a menu item?",
    "Test voice",
    "Announcement language",
  ]) {
    assert.ok(chat.includes(s), `AgentChat missing English chrome: ${s}`);
  }
  const widget = read("../app/components/AgentWidget.tsx");
  assert.ok(widget.includes("I guide"), "widget subtitle must state guide-only");
  const companion = read("../app/components/AvatarCompanion.tsx");
  assert.ok(companion.includes("Voice announcements"));
  assert.ok(companion.includes("Announcement language"));
  assert.ok(companion.includes("Test voice"));
});

test("(f) no Confirm/proposal machinery remains in the client", () => {
  const chat = read("../app/components/AgentChat.tsx");
  assert.ok(!chat.includes("ProposalCard"), "proposal cards are gone");
  assert.ok(!chat.includes("/api/ai/act"), "the panel never posts executions");
  assert.ok(!chat.includes("confirmProposal"), "no confirm handler");
  const companion = read("../app/components/AvatarCompanion.tsx");
  assert.ok(!companion.includes("/api/ai/act"));
});
