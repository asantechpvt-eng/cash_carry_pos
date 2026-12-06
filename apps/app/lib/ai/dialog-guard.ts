// Dialog-behaviour guard — pure routing predicate, no imports,
// unit-tested in isolation (like howto-guard.ts). facts.ts wires
// this predicate into matchIntent (returning null, exactly like
// the how-to guard) and into answerQuestion's model-classifier
// skip, so these verdicts ARE the routing verdicts.
//
// A question about the item dialog's behaviour — Desi direct-add
// vs standard dialog-always — belongs to the knowledge path, never
// to a figure intent. Observed live (Oct 2026): "Does the item
// dialog open...?" hit the sessions intent via the bare "till"
// keyword (cashier/waiter branches caught the same asks via
// "open"), and Roman dialog asks fell through to an ungrounded
// model answer carrying the OLD universal rule ("dialog hamesha
// khulta hai"). No figure intent legitimately contains the word
// "dialog" or a direct-add phrase, so the guard is narrow by
// construction: genuine figure questions ("How many till sessions
// are open right now?", "Is waqt kitne till session khulay
// hain?") still route to their figure intents untouched.

export function isDialogSeeking(question: string): boolean {
  const lowered = question.toLowerCase();
  // The word "dialog" itself (word-boundary, so "dialogue" or a
  // longer word does not trip it) or the Urdu-script spelling.
  if (/\bdialog\b/.test(lowered)) return true;
  if (/ڈائیلاگ|ڈائلاگ/.test(question)) return true;
  // Direct-add phrasings ask the same distinction without the word
  // "dialog": Desi plain items join the order directly, standard
  // till items always open the dialog first.
  if (/\bdirect(ly)?\s+add(?:ed|s)?\b/.test(lowered)) return true;
  if (/\badd(?:ed|s)?\s+directly\b/.test(lowered)) return true;
  if (/\bseedha\s+add\b/.test(lowered)) return true;
  return false;
}
