import { prisma } from "@/lib/db";
import { getFpsTransactions } from "@/lib/eposApi";
import { currentMonthYear } from "@/lib/params";
import { istDateKey, istTimeHm, hmToMinutes } from "@/lib/normalize";
import { matchShop, type MatchCandidate } from "@/lib/alexa/shopMatcher";
import {
  allShopsSpeech,
  ambiguousSpeech,
  notFoundSpeech,
  singleShopSpeech,
  type Lang,
  type ShopStatus,
} from "@/lib/alexa/speech";

/**
 * Today's status for the Alexa skill — read-only, live from the government API
 * (same source as the status emails; nothing is stored or cached).
 *
 * Alexa gives a skill about 8 s for its whole answer, including our cold start
 * on Railway (~2 s). So every shop is fetched in parallel and each fetch gets a
 * hard budget; a shop that doesn't answer in time is reported as "couldn't get".
 */

const FETCH_BUDGET_MS = 4_500;
/** Last transaction this recent → shop is still distributing. */
const STILL_RUNNING_MIN = 30;

export type AlexaStatusResult = {
  date: string;
  /** What the skill should say. */
  speech: string;
  /** "all" → all monitored shops; the rest are for a named shop. */
  match: "all" | "match" | "ambiguous" | "none";
  /** For "ambiguous": names to offer back. */
  choices: string[];
  /** Keep the Alexa session open for a follow-up ("which one?"). */
  expectReply: boolean;
  shops: ShopStatus[];
};

type Config = {
  fpsId: string;
  label: string;
  aliases: string[];
};

export async function getAlexaStatus(opts: {
  shop?: string;
  lang: Lang;
}): Promise<AlexaStatusResult> {
  const today = istDateKey();
  const configs: Config[] = await prisma.monitorConfig.findMany({
    where: { pollEnabled: true },
    orderBy: { createdAt: "asc" },
    select: { fpsId: true, label: true, aliases: true },
  });

  const heard = opts.shop?.trim() ?? "";
  if (!heard) {
    const shops = await Promise.all(configs.map((c) => fetchStatus(c, today)));
    return {
      date: today,
      speech: allShopsSpeech(shops, opts.lang),
      match: "all",
      choices: [],
      expectReply: false,
      shops,
    };
  }

  const candidates: MatchCandidate[] = configs.map((c) => ({
    fpsId: c.fpsId,
    aliases: c.aliases,
    label: c.label,
  }));
  const result = matchShop(heard, candidates);
  const byFps = new Map(configs.map((c) => [c.fpsId, c]));

  if (result.kind === "none") {
    return {
      date: today,
      speech: notFoundSpeech(heard, configs.map(displayName), opts.lang),
      match: "none",
      choices: [],
      expectReply: true,
      shops: [],
    };
  }

  if (result.kind === "ambiguous") {
    const choices = result.fpsIds
      .map((id) => byFps.get(id))
      .filter((c): c is Config => Boolean(c))
      .map(displayName);
    return {
      date: today,
      speech: ambiguousSpeech(choices, opts.lang),
      match: "ambiguous",
      choices,
      expectReply: true,
      shops: [],
    };
  }

  const config = byFps.get(result.fpsId);
  if (!config) {
    throw new Error(`matched shop ${result.fpsId} is not monitored`);
  }
  const shop = await fetchStatus(config, today);
  return {
    date: today,
    speech: singleShopSpeech(shop, opts.lang),
    match: "match",
    choices: [],
    expectReply: false,
    shops: [shop],
  };
}

/** First nickname, else the dealer name in title case ("AMARJEET KAUR" → "Amarjeet Kaur"). */
function displayName(c: Config): string {
  const alias = c.aliases.find((a) => a.trim());
  if (alias) {
    return alias.trim();
  }
  const label = c.label.trim() || c.fpsId;
  return label.toLowerCase().replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function withBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BudgetExceeded()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

class BudgetExceeded extends Error {
  constructor() {
    super("government site did not answer in time");
    this.name = "BudgetExceeded";
  }
}

async function fetchStatus(config: Config, today: string): Promise<ShopStatus> {
  const name = displayName(config);
  const { month, year } = currentMonthYear();
  try {
    const txns = await withBudget(
      getFpsTransactions(config.fpsId, month, year, today),
      FETCH_BUDGET_MS,
    );
    const times = txns.transactions
      .map((t) => t.loginTime.slice(11, 16))
      .filter((hm) => /^\d{2}:\d{2}$/.test(hm))
      .sort();
    const firstTxnHm = times[0] ?? null;
    const lastTxnHm = times[times.length - 1] ?? null;
    const cards = new Set(
      txns.transactions.map((t) => t.rc).filter(Boolean),
    ).size;

    return {
      fpsId: config.fpsId,
      name,
      opened: txns.count > 0,
      firstTxnHm,
      lastTxnHm,
      stillRunning: lastTxnHm ? minutesAgo(lastTxnHm) <= STILL_RUNNING_MIN : false,
      cards: cards || txns.count,
      transactions: txns.count,
      commodities: txns.byCommodity
        .filter((c) => c.qty > 0)
        .map((c) => ({ commodity: c.commodity, qty: c.qty }))
        .sort((a, b) => b.qty - a.qty),
    };
  } catch (err) {
    console.error(
      `[alexa] ${config.fpsId}:`,
      err instanceof Error ? err.message : err,
    );
    return {
      fpsId: config.fpsId,
      name,
      opened: false,
      firstTxnHm: null,
      lastTxnHm: null,
      stillRunning: false,
      cards: 0,
      transactions: 0,
      commodities: [],
      error: err instanceof BudgetExceeded ? "timeout" : "failed",
    };
  }
}

/** Minutes between an IST "HH:mm" today and now (IST). */
function minutesAgo(hm: string): number {
  return hmToMinutes(istTimeHm()) - hmToMinutes(hm);
}
