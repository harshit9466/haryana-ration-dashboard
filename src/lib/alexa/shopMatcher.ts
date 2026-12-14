/**
 * Finds a monitored shop from the name heard by Alexa.
 *
 * Alexa's hi-IN locale gives Hindi words in Devanagari and English words in
 * Latin ("रमेश वाली", "Ramesh wali", "mandir वाली"), and speech recognition is
 * never exact. So both the heard text and every nickname are reduced to the
 * same rough phonetic key before comparing:
 *   Devanagari → Latin → drop filler words (dukaan, wali, ration…) →
 *   merge sounds ASR mixes up (sh/s, v/w, aspirated h) → drop vowels.
 *
 * Pure module (no imports) so it can be unit-tested on its own.
 */

export type MatchCandidate = {
  fpsId: string;
  /** Harshit's own nicknames for the shop. */
  aliases: string[];
  /** Dealer name from the master list. Matched too, with a small penalty. */
  label: string;
};

export type MatchResult =
  | { kind: "match"; fpsId: string; score: number }
  | { kind: "ambiguous"; fpsIds: string[] }
  | { kind: "none" };

/** Below this, a name is not considered heard correctly. */
const MIN_SCORE = 0.75;
/** Two shops this close to each other → ask which one. */
const AMBIGUITY_GAP = 0.06;
/** A dealer-name match is a little less trusted than a chosen nickname. */
const LABEL_PENALTY = 0.05;

/** Words that say "shop" rather than which shop. Compared by phonetic skeleton. */
const FILLER_WORDS = [
  "dukaan", "shop", "store", "depot", "ration", "rashan",
  "wali", "wala", "ki", "ka", "ke", "of",
];

// ── Devanagari → Latin ────────────────────────────────────────────

const CONSONANTS: Record<string, string> = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
  "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
  "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
  "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
  "ष": "sh", "स": "s", "ह": "h", "ळ": "l",
};

const NUKTA_CONSONANTS: Record<string, string> = {
  "क": "q", "ख": "kh", "ग": "g", "ज": "z", "ड": "r", "ढ": "rh", "फ": "f",
};

const VOWELS: Record<string, string> = {
  "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
  "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o",
};

const MATRAS: Record<string, string> = {
  "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri",
  "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o",
};

const VIRAMA = "्";
const NUKTA = "़";
const NASALS = new Set(["ं", "ँ"]);
const VISARGA = "ः";

const DIGITS: Record<string, string> = {
  "०": "0", "१": "1", "२": "2", "३": "3", "४": "4",
  "५": "5", "६": "6", "७": "7", "८": "8", "९": "9",
};

/**
 * Rough Devanagari → Latin. Each consonant carries an inherent "a" unless a
 * matra or virama follows. Exactness doesn't matter: vowels are dropped later.
 */
export function transliterate(input: string): string {
  const chars = [...input.normalize("NFC")];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    if (c in CONSONANTS) {
      let latin = CONSONANTS[c];
      let j = i + 1;
      if (next === NUKTA) {
        latin = NUKTA_CONSONANTS[c] ?? latin;
        j++;
      }
      const after = chars[j];
      if (after === VIRAMA) {
        out += latin;
        i = j;
      } else if (after && after in MATRAS) {
        out += latin + MATRAS[after];
        i = j;
      } else {
        out += latin + "a";
        i = j - 1;
      }
    } else if (c in VOWELS) {
      out += VOWELS[c];
    } else if (c in MATRAS) {
      out += MATRAS[c];
    } else if (NASALS.has(c)) {
      out += "n";
    } else if (c === VISARGA) {
      out += "h";
    } else if (c in DIGITS) {
      out += DIGITS[c];
    } else if (c === NUKTA || c === VIRAMA) {
      // stray marks — ignore
    } else {
      out += c;
    }
  }
  return out;
}

// ── keys ──────────────────────────────────────────────────────────

/** Lower-case Latin words, filler removed. Falls back to all words if only filler. */
export function normalizeWords(input: string): string[] {
  const latin = transliterate(input)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  const words = latin.split(/[^a-z0-9]+/).filter(Boolean);
  const meaningful = words.filter((w) => !fillerSkeletons().has(skeleton(w)));
  return meaningful.length > 0 ? meaningful : words;
}

/** Phonetic skeleton of one word: merged sounds, no vowels, no doubles. */
export function skeleton(word: string): string {
  if (/^\d+$/.test(word)) {
    return word;
  }
  const merged = word
    .replace(/ph/g, "f")
    .replace(/sh/g, "s")
    .replace(/chh|ch/g, "c")
    .replace(/([kgjtdbr])h/g, "$1")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/q/g, "k")
    .replace(/x/g, "ks");
  const first = merged[0] ?? "";
  // keep a leading vowel so "amar" and "mar" stay apart
  const rest = merged.slice(1).replace(/[aeiouy]/g, "");
  return (first + rest).replace(/(.)\1+/g, "$1");
}

let fillerCache: Set<string> | null = null;
function fillerSkeletons(): Set<string> {
  fillerCache ??= new Set(FILLER_WORDS.map(skeleton));
  return fillerCache;
}

/** Phrase key: skeletons of its meaningful words, joined. */
export function phraseKey(input: string): string {
  return normalizeWords(input).map(skeleton).join(" ");
}

// ── scoring ───────────────────────────────────────────────────────

function levenshtein(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (!a.length) {
    return b.length;
  }
  if (!b.length) {
    return a.length;
  }
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 0 : 1 - levenshtein(a, b) / max;
}

/** 0..1 — how well the heard text matches one name. */
export function scoreName(heard: string, name: string): number {
  const h = phraseKey(heard);
  const n = phraseKey(name);
  if (!h || !n) {
    return 0;
  }
  if (h === n) {
    return 1;
  }
  const whole = similarity(h.replace(/ /g, ""), n.replace(/ /g, ""));

  // "Ramesh" heard, nickname "Ramesh Kumar" (or the reverse): every word of the
  // shorter side found in the longer one counts as a strong match.
  const hw = h.split(" ");
  const nw = n.split(" ");
  const [short, long] = hw.length <= nw.length ? [hw, nw] : [nw, hw];
  const contained = short.every((w) =>
    long.some((x) => x === w || (w.length >= 3 && similarity(w, x) >= 0.8)),
  );
  return contained ? Math.max(whole, 0.9) : whole;
}

export function matchShop(
  heard: string,
  shops: MatchCandidate[],
): MatchResult {
  if (!heard.trim()) {
    return { kind: "none" };
  }
  const scored = shops
    .map((s) => {
      const aliasBest = Math.max(0, ...s.aliases.map((a) => scoreName(heard, a)));
      const labelScore = s.label ? scoreName(heard, s.label) - LABEL_PENALTY : 0;
      return { fpsId: s.fpsId, score: Math.max(aliasBest, labelScore) };
    })
    .filter((s) => s.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { kind: "none" };
  }
  const [best, second] = scored;
  if (best.score < 1 && second && best.score - second.score < AMBIGUITY_GAP) {
    return {
      kind: "ambiguous",
      fpsIds: scored
        .filter((s) => best.score - s.score < AMBIGUITY_GAP)
        .slice(0, 3)
        .map((s) => s.fpsId),
    };
  }
  return { kind: "match", fpsId: best.fpsId, score: best.score };
}

/**
 * Two nicknames that reduce to the same key would always be ambiguous.
 * Returns the first conflicting alias, or null.
 */
export function findAliasConflict(
  aliases: string[],
  otherShops: { fpsId: string; aliases: string[] }[],
): { alias: string; fpsId: string } | null {
  for (const alias of aliases) {
    const key = phraseKey(alias);
    for (const other of otherShops) {
      if (other.aliases.some((a) => phraseKey(a) === key)) {
        return { alias, fpsId: other.fpsId };
      }
    }
  }
  return null;
}
