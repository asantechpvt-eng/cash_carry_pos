// isDialogSeeking unit tests — leaf module, run via `node --test`
// from apps/app. facts.ts wires this predicate into matchIntent
// (returning null, exactly like the how-to guard) and into
// answerQuestion's model-classifier skip, so these verdicts ARE
// the dialog-routing verdicts: true means the question reaches
// the knowledge path, false means figure-intent routing is
// untouched.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isDialogSeeking } from "./dialog-guard.ts";

describe("isDialogSeeking", () => {
  it("flags English dialog questions", () => {
    assert.equal(
      isDialogSeeking("Does the item dialog open when I tap an item on the till?"),
      true,
    );
    assert.equal(isDialogSeeking("Does the dialog open on every click?"), true);
  });

  it("flags direct-add phrasings, which ask the same distinction", () => {
    assert.equal(isDialogSeeking("Do items add directly on the Desi till?"), true);
    assert.equal(isDialogSeeking("Do plain items add directly?"), true);
    assert.equal(isDialogSeeking("Are plain items added directly on the Desi till?"), true);
    assert.equal(isDialogSeeking("Desi till par plain item seedha add ho jata hai?"), true);
  });

  it("flags Roman and Urdu-script dialog questions", () => {
    assert.equal(
      isDialogSeeking("Desi till par item tap karne par dialog khulta hai?"),
      true,
    );
    assert.equal(isDialogSeeking("Item tap karne par dialog khulta hain?"), true);
    assert.equal(isDialogSeeking("ڈائیلاگ کب کھلتا ہے؟"), true);
  });

  it("does not flag genuine figure questions", () => {
    // Routing regression guards: these must keep their figure
    // intents (sessions / orders / sales) even though they mention
    // "till", "open", or a session.
    assert.equal(isDialogSeeking("How many till sessions are open right now?"), false);
    assert.equal(isDialogSeeking("How many till sessions are open?"), false);
    assert.equal(isDialogSeeking("What are my open orders?"), false);
    assert.equal(isDialogSeeking("Aaj ki sale kitni hai?"), false);
    assert.equal(isDialogSeeking("How many deliveries are pending?"), false);
    assert.equal(isDialogSeeking("Show me today's sales"), false);
    assert.equal(isDialogSeeking("Is waqt kitne till session khulay hain?"), false);
    assert.equal(isDialogSeeking("Session band karne ka tareeqa kya hai?"), false);
  });
});
