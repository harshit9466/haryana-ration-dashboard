/**
 * Builds what Alexa says, in Hindi (hi-IN) or English (en-IN).
 *
 * Kept here, next to the data, so the skill's Lambda only speaks `speech` and
 * every wording change ships with a normal Railway deploy.
 *
 * Pure module (no imports) so it can be unit-tested on its own.
 */

export type Lang = "hi" | "en";

export type ShopStatus = {
  fpsId: string;
  /** First nickname, else the dealer name in title case. */
  name: string;
  opened: boolean;
  /** IST "HH:mm" of the first / last transaction today. */
  firstTxnHm: string | null;
  lastTxnHm: string | null;
  /** Last transaction within the last 30 minutes → still distributing. */
  stillRunning: boolean;
  /** Distinct ration cards served today ("kitne log"). */
  cards: number;
  transactions: number;
  commodities: { commodity: string; qty: number }[];
  /** Set when the government site didn't answer in time. */
  error?: "timeout" | "failed";
};

// ── small helpers ─────────────────────────────────────────────────

function hm12(hm: string): { h: number; m: string; hour24: number } {
  const [hh, mm] = hm.split(":");
  const hour24 = Number(hh);
  const h = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return { h, m: mm, hour24 };
}

/** "13:40" → "दोपहर 1:40" / "1:40 PM" */
export function spokenTime(hm: string, lang: Lang): string {
  const { h, m, hour24 } = hm12(hm);
  const clock = m === "00" ? `${h}` : `${h}:${m}`;
  if (lang === "en") {
    return `${clock} ${hour24 < 12 ? "AM" : "PM"}`;
  }
  const part =
    hour24 >= 4 && hour24 < 12
      ? "सुबह"
      : hour24 >= 12 && hour24 < 16
        ? "दोपहर"
        : hour24 >= 16 && hour24 < 19
          ? "शाम"
          : "रात";
  return `${part} ${clock} बजे`;
}

type CommodityWord = { hi: string; en: string; unit?: { hi: string; en: string } };

const KG = { hi: "किलो", en: "kg" };

/** Govt commodity names ("Wheat", "M oil-2") → spoken words. Unknown names pass through. */
function commodityWord(name: string): CommodityWord {
  const n = name.toLowerCase();
  if (n.includes("wheat") || n.includes("atta")) {
    return { hi: "गेहूं", en: "wheat", unit: KG };
  }
  if (n.includes("sugar")) {
    return { hi: "चीनी", en: "sugar", unit: KG };
  }
  if (n.includes("rice")) {
    return { hi: "चावल", en: "rice", unit: KG };
  }
  if (n.includes("bajra")) {
    return { hi: "बाजरा", en: "bajra", unit: KG };
  }
  if (n.includes("oil")) {
    return { hi: "सरसों तेल", en: "mustard oil" };
  }
  if (n.includes("salt")) {
    return { hi: "नमक", en: "salt" };
  }
  if (n.includes("dal") || n.includes("chana") || n.includes("pulse")) {
    return { hi: "दाल", en: "dal" };
  }
  return { hi: name, en: name };
}

function qtyText(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
}

function commoditiesText(items: ShopStatus["commodities"], lang: Lang): string {
  return items
    .filter((c) => c.qty > 0)
    .map((c) => {
      const w = commodityWord(c.commodity);
      const unit = w.unit ? ` ${w.unit[lang]}` : "";
      return `${w[lang]} ${qtyText(c.qty)}${unit}`;
    })
    .join(", ");
}

function list(names: string[], lang: Lang): string {
  if (names.length <= 1) {
    return names.join("");
  }
  const and = lang === "hi" ? "और" : "and";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}

// ── one shop ──────────────────────────────────────────────────────

/** One sentence about an opened shop, without the "didn't open" case. */
function openedLine(s: ShopStatus, lang: Lang): string {
  const goods = commoditiesText(s.commodities, lang);
  const first = s.firstTxnHm ? spokenTime(s.firstTxnHm, lang) : null;
  const last = s.lastTxnHm ? spokenTime(s.lastTxnHm, lang) : null;

  if (lang === "hi") {
    const when = s.stillRunning
      ? `${first ? `${first} से ` : ""}चल रही है, आखिरी entry ${last ?? ""}`
      : first && last
        ? `${first} से ${last} तक`
        : "खुली";
    const people = `${s.cards} कार्ड`;
    return `${s.name}: ${when}, ${s.stillRunning ? "अब तक " : ""}${people}${goods ? `, ${goods}` : ""}।`;
  }

  const when = s.stillRunning
    ? `open${first ? ` since ${first}` : ""}, last entry at ${last ?? ""}`
    : first && last
      ? `${first} to ${last}`
      : "opened";
  const people = `${s.cards} ${s.cards === 1 ? "card" : "cards"}`;
  return `${s.name}: ${when}, ${s.stillRunning ? "so far " : ""}${people}${goods ? `, ${goods}` : ""}.`;
}

export function singleShopSpeech(s: ShopStatus, lang: Lang): string {
  if (s.error) {
    return lang === "hi"
      ? `${s.name} की जानकारी अभी सरकारी site से नहीं मिल पाई। थोड़ी देर बाद पूछिए।`
      : `I couldn't get ${s.name}'s details from the government site just now. Please try again in a bit.`;
  }
  if (!s.opened) {
    return lang === "hi"
      ? `${s.name} आज अभी तक नहीं खुली।`
      : `${s.name} hasn't opened yet today.`;
  }
  return openedLine(s, lang);
}

// ── all shops ─────────────────────────────────────────────────────

export function allShopsSpeech(shops: ShopStatus[], lang: Lang): string {
  if (shops.length === 0) {
    return lang === "hi"
      ? "अभी किसी दुकान पर monitoring चालू नहीं है।"
      : "Monitoring isn't on for any shop right now.";
  }

  const opened = shops.filter((s) => !s.error && s.opened);
  const closed = shops.filter((s) => !s.error && !s.opened);
  const failed = shops.filter((s) => s.error);
  const parts: string[] = [];

  if (opened.length === 0) {
    parts.push(
      lang === "hi"
        ? `आज अभी तक ${failed.length ? "जिन दुकानों की जानकारी मिली, उनमें से " : ""}कोई दुकान नहीं खुली।`
        : `No shop has opened yet today${failed.length ? " among the ones I could check" : ""}.`,
    );
  } else {
    parts.push(
      lang === "hi"
        ? `आज ${shops.length} में से ${opened.length} ${opened.length === 1 ? "दुकान खुली" : "दुकानें खुलीं"}।`
        : `Today ${opened.length} of ${shops.length} ${shops.length === 1 ? "shop" : "shops"} ${opened.length === 1 ? "has" : "have"} opened.`,
    );
    parts.push(...opened.map((s) => openedLine(s, lang)));
    if (closed.length > 0) {
      parts.push(
        lang === "hi"
          ? `नहीं खुलीं: ${list(closed.map((s) => s.name), lang)}।`
          : `Not open: ${list(closed.map((s) => s.name), lang)}.`,
      );
    }
  }

  if (failed.length > 0) {
    parts.push(
      lang === "hi"
        ? `${list(failed.map((s) => s.name), lang)} की जानकारी सरकारी site से नहीं मिल पाई।`
        : `I couldn't get details for ${list(failed.map((s) => s.name), lang)} from the government site.`,
    );
  }
  return parts.join(" ");
}

// ── name not understood ───────────────────────────────────────────

export function ambiguousSpeech(names: string[], lang: Lang): string {
  return lang === "hi"
    ? `आपका मतलब ${names.join(" या ")} है?`
    : `Did you mean ${names.join(" or ")}?`;
}

export function notFoundSpeech(heard: string, names: string[], lang: Lang): string {
  const known = list(names.slice(0, 10), lang);
  return lang === "hi"
    ? `मुझे "${heard}" नाम की दुकान नहीं मिली। आपकी दुकानें हैं: ${known}।`
    : `I couldn't find a shop called "${heard}". Your shops are: ${known}.`;
}
