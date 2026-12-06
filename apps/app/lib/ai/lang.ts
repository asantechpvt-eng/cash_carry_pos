// Language detection for Asan answers — pure, no imports, unit-tested
// in isolation (like parse.ts / howto-guard.ts). facts.ts re-exports
// it so the ask path's import surface is unchanged.
//
// Moved verbatim from facts.ts (Oct 2026 routing fix) with two
// guard fixes, both observed live:
//  1. "Do ...?" opening: a question whose ONLY Roman hint is ` do `
//     used to classify as Roman, because the opening-word guard had
//     no "do". "Do items add directly on the Desi till?" is an
//     English question and must get the English answer. "do" is
//     added to the guard list — it only fires when "do" is the
//     SOLE hint, so a Roman ask that leans on "do" ("sale do",
//     "report do") or carries another hint ("Do din ki sale
//     hain?") still classifies Roman.
//  2. Trailing punctuation: the padded-substring match broke when a
//     hint word was followed by punctuation ("...hain?" never
//     matched " hain ", so a Roman question ending in "hain?"
//     classified as English). Sentence punctuation is folded to
//     spaces before matching, so hint boundaries hold at the end
//     of a question exactly as they do mid-sentence.

export type Lang = "en" | "roman" | "ur";

export function detectLang(text: string): Lang {
  if (/[\u0600-\u06FF]/.test(text)) return "ur";
  const t = ` ${text.toLowerCase().replace(/[?.,!;:()"'“”‘’]/g, " ")} `;
  const romanHints = [
    " kya ", " kitni ", " kitna ", " hai ", " hain ", " meri ", " mera ",
    " mere ", " aaj ", " kal ", " batao ", " dikhao ", " konsa ", " konsi ",
    " kesa ", " kesi ", " wala ", " wali ", " mein ", " nahi ", " chahiye ",
    " hogaya ", " bata ", " do ", " ka ", " ki ", " ke ",
    // The how-words (audit fix, Oct 2026): a question built around
    // kesay/kaisay/kaise/kasy is Roman Urdu even when it carries no
    // other hint word ("menu item kaisay add karun?" previously
    // classified as English and got the English answer).
    " kesay ", " kaisay ", " kaise ", " kasy ",
  ];
  if (!romanHints.some((h) => t.includes(h))) return "en";
  // " do " alone proves nothing when the sentence opens as an
  // English question: in "How do I add a menu item?" the word is
  // the English auxiliary, not the Urdu imperative — and that
  // canonical English phrasing must get the ENGLISH guide, not the
  // Roman one (audit fix, Oct 2026). A Roman ask that leans on
  // "do" ("sale do", "report do") does not open with an English
  // question word, so it still classifies Roman; any OTHER hint
  // word present also keeps it Roman.
  const withoutDo = romanHints.filter((h) => h !== " do ");
  if (
    !withoutDo.some((h) => t.includes(h)) &&
    /^\s*(how|what|where|when|why|can|could|would|should|please|do)\b/i.test(text)
  ) {
    return "en";
  }
  return "roman";
}
