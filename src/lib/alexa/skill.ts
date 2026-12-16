import type { Lang } from "./speech";

/**
 * The Alexa skill itself: turns an Alexa request into what Echo should say.
 *
 * Amazon stopped new Alexa-hosted skills on 8 Dec 2026, so the skill's endpoint
 * is now our own web service (POST /api/alexa/skill). The status lookup is
 * passed in, so this module stays pure and unit-testable.
 */

export type AlexaSlot = {
  name?: string;
  value?: string;
  resolutions?: {
    resolutionsPerAuthority?: Array<{
      status?: { code?: string };
      values?: Array<{ value?: { name?: string } }>;
    }>;
  };
};

export type AlexaEnvelope = {
  version?: string;
  session?: { application?: { applicationId?: string } };
  context?: { System?: { application?: { applicationId?: string } } };
  request: {
    type: string;
    requestId?: string;
    timestamp?: string;
    locale?: string;
    intent?: { name: string; slots?: Record<string, AlexaSlot> };
  };
};

type Speech = { type: "PlainText"; text: string };

export type AlexaResponse = {
  version: "1.0";
  response: {
    outputSpeech?: Speech;
    reprompt?: { outputSpeech: Speech };
    shouldEndSession?: boolean;
  };
};

export type StatusLookup = (opts: {
  shop?: string;
  lang: Lang;
}) => Promise<{ speech: string; expectReply: boolean }>;

const TEXT = {
  hi: {
    welcome:
      "राशन status में आपका स्वागत है। पूछिए, आज कौन सी दुकान खुली है, या किसी दुकान का नाम लीजिए।",
    reprompt: "आज कौन सी दुकान खुली है, या किसी दुकान का नाम लीजिए।",
    whichShop: "किस दुकान का status चाहिए?",
    help:
      "आप पूछ सकते हैं, आज कौन सी राशन की दुकान खुली है, आज किसने राशन दिया, या रमेश वाली दुकान खुली है क्या।",
    bye: "ठीक है।",
    fallback: "माफ़ कीजिए, समझ नहीं आया। पूछिए, आज कौन सी दुकान खुली है।",
    error: "अभी dashboard से जानकारी नहीं मिल पाई। थोड़ी देर बाद पूछिए।",
  },
  en: {
    welcome:
      "Welcome to ration status. Ask which shops are open today, or say a shop's name.",
    reprompt: "Ask which shops are open today, or say a shop's name.",
    whichShop: "Which shop do you want the status of?",
    help:
      "You can ask: which ration shops are open today, who gave ration today, or is Ramesh wali open.",
    bye: "Okay.",
    fallback: "Sorry, I didn't get that. Ask which shops are open today.",
    error: "I couldn't reach the dashboard just now. Please try again in a bit.",
  },
} as const;

const STOP_INTENTS = new Set([
  "AMAZON.CancelIntent",
  "AMAZON.StopIntent",
  "AMAZON.NavigateHomeIntent",
]);

export function langOf(envelope: AlexaEnvelope): Lang {
  const locale = envelope.request.locale ?? "hi-IN";
  return locale.toLowerCase().startsWith("hi") ? "hi" : "en";
}

export function applicationIdOf(envelope: AlexaEnvelope): string {
  return (
    envelope.context?.System?.application?.applicationId ??
    envelope.session?.application?.applicationId ??
    ""
  );
}

/** The heard shop name: the matched slot value if the model knows it, else the raw words. */
export function shopFromSlot(slot: AlexaSlot | undefined): string {
  if (!slot) {
    return "";
  }
  const matched = slot.resolutions?.resolutionsPerAuthority?.find(
    (authority) => authority.status?.code === "ER_SUCCESS_MATCH",
  );
  const resolved = matched?.values?.[0]?.value?.name;
  return (resolved ?? slot.value ?? "").trim();
}

function say(text: string, opts: { reprompt?: string; end?: boolean } = {}): AlexaResponse {
  const response: AlexaResponse["response"] = {
    outputSpeech: { type: "PlainText", text },
  };
  if (opts.reprompt) {
    response.reprompt = { outputSpeech: { type: "PlainText", text: opts.reprompt } };
    response.shouldEndSession = false;
  } else if (opts.end) {
    response.shouldEndSession = true;
  }
  return { version: "1.0", response };
}

async function answer(
  lookup: StatusLookup,
  lang: Lang,
  shop?: string,
): Promise<AlexaResponse> {
  const text = TEXT[lang];
  try {
    const result = await lookup({ shop, lang });
    return result.expectReply
      ? say(result.speech, { reprompt: text.whichShop })
      : say(result.speech, { end: true });
  } catch (err) {
    console.error("[alexa] status lookup failed:", err instanceof Error ? err.message : err);
    return say(text.error, { end: true });
  }
}

export async function handleSkillRequest(
  envelope: AlexaEnvelope,
  lookup: StatusLookup,
): Promise<AlexaResponse> {
  const lang = langOf(envelope);
  const text = TEXT[lang];
  const { type, intent } = envelope.request;

  if (type === "LaunchRequest") {
    return say(text.welcome, { reprompt: text.reprompt });
  }
  if (type === "SessionEndedRequest") {
    return { version: "1.0", response: {} };
  }
  if (type !== "IntentRequest" || !intent) {
    return { version: "1.0", response: {} };
  }

  switch (intent.name) {
    case "AllShopsStatusIntent":
      return answer(lookup, lang);
    case "ShopStatusIntent": {
      const shop = shopFromSlot(intent.slots?.shop);
      return shop
        ? answer(lookup, lang, shop)
        : say(text.whichShop, { reprompt: text.whichShop });
    }
    case "AMAZON.HelpIntent":
      return say(text.help, { reprompt: text.reprompt });
    case "AMAZON.FallbackIntent":
      return say(text.fallback, { reprompt: text.reprompt });
    default:
      if (STOP_INTENTS.has(intent.name)) {
        return say(text.bye, { end: true });
      }
      return say(text.fallback, { reprompt: text.reprompt });
  }
}
