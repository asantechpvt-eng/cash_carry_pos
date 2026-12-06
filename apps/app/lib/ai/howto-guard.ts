// How-to guard — the pure routing classifier for advice/method
// questions (no imports; unit-tested in isolation like parse.ts
// and knowledge.ts, and consumed by facts.ts).
//
// The residual this closes (documented since Phase 2A): the
// intent matcher's generous substring sets hand a FIGURE intent
// to any question that merely CONTAINS a figure word — "stock
// kesay add karte hain?" got the low-stock figures, "sale kesay
// barhayein?" got today's total, "discount kesay lagate hain?"
// got the Theft Radar. A question that asks HOW to do something
// wants the product manual (the conversational / knowledge
// path), not a number.
//
// The precedence rule is deliberate and narrow: the guard fires
// only when the question is how-to SHAPED and does NOT ask for a
// value. A question that asks for a value ("aaj ki sale kitni
// hai?", "how many orders today?") is a figure question however
// it is phrased — figures-first precedence for genuinely
// figure-shaped asks stays exactly as it was. Markers are
// word-boundary-anchored for Latin script (the khata⊂khatam
// lesson) and plain substrings for Urdu script, mirroring the
// scope guard in facts.ts.

const esc = (w: string): string =>
  w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function wordHit(lowered: string, words: string[]): boolean {
  return words.some((w) => new RegExp(`\\b${esc(w)}\\b`).test(lowered));
}

// Method markers — the question asks for a way of DOING
// something. ("tips" / "mashwara" are deliberately absent: those
// are advice words and the older advice guard in facts.ts owns
// them; this guard owns method shape.)
const HOWTO_LATIN = [
  // Roman Urdu "how": kesay / kaise (+ the common kese spelling).
  // kesa / kesi are NOT markers — they are qualitative ("aaj sale
  // kesi rahi?" asks how the day WENT and keeps its figure path).
  "kesay", "kaise", "kese",
  // "method / way"
  "tareeqa", "tareeka", "tareeqay",
  // "how do I make / set one up" verb forms
  "banaun", "banau", "banaoon",
  "lagau", "lagaun", "lagao",
  // growth-purpose shapes not already caught by the advice guard
  "barhayein", "barhain", "barhane ke liye",
  // English method shapes
  "setup", "set up",
  "how to", "how do i", "how can i", "how should i", "how does",
  "steps",
];

const HOWTO_URDU = [
  "کیسے", // how
  "طریقہ", // method
  "بنائیں", // make (polite imperative)
  "لگائیں", // apply / attach
  "بڑھانے", // to increase (purpose forms)
];

// Value markers — the question asks HOW MUCH / HOW MANY of
// something. Presence of one of these keeps the figure path even
// when a method word rides along ("sale kitni barh sakti hai?"
// still asks for a number first).
const FIGURE_ASK_LATIN = [
  "kitni", "kitna", "kitne", "kitny",
  "how much", "how many",
];

const FIGURE_ASK_URDU = ["کتنی", "کتنا", "کتنے"];

/** True when the question is shaped like a request for a method
 *  (how to do something), in English, Roman Urdu or Urdu script. */
export function isHowToSeeking(question: string): boolean {
  if (HOWTO_URDU.some((w) => question.includes(w))) return true;
  return wordHit(question.toLowerCase(), HOWTO_LATIN);
}

/** True when the question asks for a value (how much / how
 *  many), in English, Roman Urdu or Urdu script. */
export function asksForFigure(question: string): boolean {
  if (FIGURE_ASK_URDU.some((w) => question.includes(w))) return true;
  return wordHit(question.toLowerCase(), FIGURE_ASK_LATIN);
}

/** The guard itself: how-to shaped AND not value-asking → the
 *  question belongs to the conversational / knowledge path, no
 *  matter which figure words it happens to contain. */
export function howToGuardApplies(question: string): boolean {
  return isHowToSeeking(question) && !asksForFigure(question);
}
