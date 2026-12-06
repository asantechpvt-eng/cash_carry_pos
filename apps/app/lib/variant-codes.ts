/**
 * Variant code pills for the till item card — compact codes DERIVED from
 * variant names (item_variants has no code column, and none is added:
 * the name already carries the information).
 *
 * Derivation rule (deterministic — same names in, same codes out):
 *   1. First candidate: the first letter of the name, uppercased
 *      ("Small" → "S", "Large" → "L").
 *   2. If that collides inside THIS item's variant set, use the word
 *      initials, uppercased ("Chicken Tikka" → "CT", "Chicken Fajita"
 *      → "CF"). Single-word names instead extend with their own second
 *      letter, lowercased ("Small" / "Spicy" → "Sm" / "Sp").
 *   3. If still tied, extend with successive letters of the name
 *      (letters only, lowercased) until the code is unique
 *      ("Chicken Tikka" / "Cheese Tikka" → "Chi" / "Che").
 *   Variant names are unique per item (DB constraint), so step 3 always
 *   terminates; a name with no letters at all falls back to its raw
 *   first character, disambiguated by position if even that ties.
 *
 * Examples: Small/Medium/Large → S/M/L · Regular/Large → R/L ·
 *           Small/Spicy → Sm/Sp · Chicken Tikka/Chicken Fajita → CT/CF.
 */
export function variantCodes(names: string[]): string[] {
  const lettersOf = (name: string) => name.replace(/[^A-Za-z]/g, "");
  const wordsOf = (name: string) =>
    name.trim().split(/\s+/).filter((w) => /[A-Za-z]/.test(w));

  function candidate(name: string, stage: number): string {
    const letters = lettersOf(name);
    const words = wordsOf(name);
    if (letters.length === 0) {
      // No letters to derive from — raw first character (or "?").
      const raw = (name.trim().charAt(0) || "?").toUpperCase();
      return stage === 0 ? raw : `${raw}${stage}`;
    }
    if (stage === 0) return letters.charAt(0).toUpperCase();
    if (stage === 1) {
      if (words.length >= 2) {
        return words.map((w) => lettersOf(w).charAt(0).toUpperCase()).join("");
      }
      // Single word: first letter upper + second letter lower ("Sm").
      return (
        letters.charAt(0).toUpperCase() +
        (letters.charAt(1) ? letters.charAt(1).toLowerCase() : "")
      );
    }
    // Stage ≥ 2: lengthen the single-word-style prefix until unique.
    const len = Math.min(letters.length, stage + 1);
    return (
      letters.charAt(0).toUpperCase() + letters.slice(1, len).toLowerCase()
    );
  }

  const stages = names.map(() => 0);
  const codes = names.map((n, i) => candidate(n, stages[i]));
  // Bump only the colliding entries, one stage at a time, until unique.
  for (let guard = 0; guard < 64; guard++) {
    const seen = new Map<string, number>();
    let dup = false;
    codes.forEach((c, i) => {
      if (seen.has(c)) dup = true;
      seen.set(c, i);
    });
    if (!dup) break;
    const counts = new Map<string, number>();
    codes.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1));
    codes.forEach((c, i) => {
      if ((counts.get(c) ?? 0) > 1) {
        stages[i] += 1;
        codes[i] = candidate(names[i], stages[i]);
      }
    });
  }
  return codes;
}
