/**
 * Alexa skill — today's ration shop status.
 *
 * Thin on purpose: all matching and wording live in the dashboard
 * (GET /api/alexa/status), so changes there ship with a normal Railway deploy.
 * This file only: maps the request → query, speaks `data.speech`.
 *
 * Alexa allows ~8 s for the whole answer. Railway may need ~2 s to wake the
 * web service, so a progressive response ("ek second…") plays while we wait.
 */
const https = require("https");
const Alexa = require("ask-sdk-core");
const config = require("./config");

const API_TIMEOUT_MS = 6500;

const TEXT = {
  hi: {
    welcome:
      "राशन status में आपका स्वागत है। पूछिए, आज कौन सी दुकान खुली है, या किसी दुकान का नाम लीजिए।",
    reprompt: "आज कौन सी दुकान खुली है, या किसी दुकान का नाम लीजिए।",
    wait: "एक second, देख रही हूँ।",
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
    wait: "One moment, checking the shops.",
    whichShop: "Which shop do you want the status of?",
    help:
      "You can ask: which ration shops are open today, who gave ration today, or is Ramesh wali open.",
    bye: "Okay.",
    fallback: "Sorry, I didn't get that. Ask which shops are open today.",
    error: "I couldn't reach the dashboard just now. Please try again in a bit.",
  },
};

function langOf(handlerInput) {
  const locale = Alexa.getLocale(handlerInput.requestEnvelope) || "hi-IN";
  return locale.startsWith("hi") ? "hi" : "en";
}

function t(handlerInput, key) {
  return TEXT[langOf(handlerInput)][key];
}

/** GET the dashboard endpoint with the shared key. Resolves to `data`. */
function fetchStatus(lang, shop) {
  const url = new URL(config.API_URL);
  url.searchParams.set("lang", lang);
  if (shop) {
    url.searchParams.set("shop", shop);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { Authorization: `Bearer ${config.API_KEY}` },
        timeout: API_TIMEOUT_MS,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            const json = JSON.parse(body);
            if (res.statusCode === 200 && json.ok) {
              resolve(json.data);
            } else {
              reject(new Error(`HTTP ${res.statusCode}: ${json.error || body.slice(0, 200)}`));
            }
          } catch (err) {
            reject(new Error(`HTTP ${res.statusCode}: bad JSON`));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("dashboard timeout")));
    req.on("error", reject);
  });
}

/** Progressive response. Never fails the request — it's only a nicety. */
function sayWait(handlerInput) {
  try {
    const client = handlerInput.serviceClientFactory.getDirectiveServiceClient();
    return client
      .enqueue({
        header: { requestId: handlerInput.requestEnvelope.request.requestId },
        directive: { type: "VoicePlayer.Speak", speech: t(handlerInput, "wait") },
      })
      .catch((err) => console.warn("progressive response failed:", err.message));
  } catch (err) {
    console.warn("progressive response unavailable:", err.message);
    return Promise.resolve();
  }
}

/** Fetch + speak. Both calls run together; Alexa needs the progressive one done first. */
async function answer(handlerInput, shop) {
  const lang = langOf(handlerInput);
  const [, result] = await Promise.allSettled([
    sayWait(handlerInput),
    fetchStatus(lang, shop),
  ]);

  const rb = handlerInput.responseBuilder;
  if (result.status === "rejected") {
    console.error("status fetch failed:", result.reason && result.reason.message);
    return rb.speak(t(handlerInput, "error")).getResponse();
  }

  const data = result.value;
  if (data.expectReply) {
    // "Did you mean A or B?" / "not found, your shops are…" → let them answer.
    return rb
      .speak(data.speech)
      .reprompt(t(handlerInput, "whichShop"))
      .getResponse();
  }
  return rb.speak(data.speech).withShouldEndSession(true).getResponse();
}

/** The heard shop name: the matched slot value if the model knows it, else the raw words. */
function shopFromSlot(handlerInput) {
  const slot = Alexa.getSlot(handlerInput.requestEnvelope, "shop");
  if (!slot) {
    return "";
  }
  const auth = slot.resolutions && slot.resolutions.resolutionsPerAuthority;
  const matched =
    auth &&
    auth.find((a) => a.status && a.status.code === "ER_SUCCESS_MATCH");
  if (matched && matched.values && matched.values[0]) {
    return matched.values[0].value.name;
  }
  return (slot.value || "").trim();
}

// ── handlers ──────────────────────────────────────────────────────

const LaunchRequestHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === "LaunchRequest";
  },
  handle(h) {
    return h.responseBuilder
      .speak(t(h, "welcome"))
      .reprompt(t(h, "reprompt"))
      .getResponse();
  },
};

const AllShopsStatusIntentHandler = {
  canHandle(h) {
    return (
      Alexa.getRequestType(h.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(h.requestEnvelope) === "AllShopsStatusIntent"
    );
  },
  handle(h) {
    return answer(h, "");
  },
};

const ShopStatusIntentHandler = {
  canHandle(h) {
    return (
      Alexa.getRequestType(h.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(h.requestEnvelope) === "ShopStatusIntent"
    );
  },
  handle(h) {
    const shop = shopFromSlot(h);
    if (!shop) {
      return h.responseBuilder
        .speak(t(h, "whichShop"))
        .reprompt(t(h, "whichShop"))
        .getResponse();
    }
    return answer(h, shop);
  },
};

const HelpIntentHandler = {
  canHandle(h) {
    return (
      Alexa.getRequestType(h.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(h.requestEnvelope) === "AMAZON.HelpIntent"
    );
  },
  handle(h) {
    return h.responseBuilder
      .speak(t(h, "help"))
      .reprompt(t(h, "reprompt"))
      .getResponse();
  },
};

const CancelAndStopIntentHandler = {
  canHandle(h) {
    return (
      Alexa.getRequestType(h.requestEnvelope) === "IntentRequest" &&
      ["AMAZON.CancelIntent", "AMAZON.StopIntent", "AMAZON.NavigateHomeIntent"].includes(
        Alexa.getIntentName(h.requestEnvelope),
      )
    );
  },
  handle(h) {
    return h.responseBuilder.speak(t(h, "bye")).withShouldEndSession(true).getResponse();
  },
};

const FallbackIntentHandler = {
  canHandle(h) {
    return (
      Alexa.getRequestType(h.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(h.requestEnvelope) === "AMAZON.FallbackIntent"
    );
  },
  handle(h) {
    return h.responseBuilder
      .speak(t(h, "fallback"))
      .reprompt(t(h, "reprompt"))
      .getResponse();
  },
};

const SessionEndedRequestHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === "SessionEndedRequest";
  },
  handle(h) {
    console.log("session ended:", JSON.stringify(h.requestEnvelope.request.reason));
    return h.responseBuilder.getResponse();
  },
};

const ErrorHandler = {
  canHandle() {
    return true;
  },
  handle(h, error) {
    console.error("skill error:", error && error.stack);
    return h.responseBuilder.speak(t(h, "error")).getResponse();
  },
};

const builder = Alexa.SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
    AllShopsStatusIntentHandler,
    ShopStatusIntentHandler,
    HelpIntentHandler,
    CancelAndStopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler,
  )
  .addErrorHandlers(ErrorHandler)
  .withApiClient(new Alexa.DefaultApiClient());

if (config.SKILL_ID) {
  builder.withSkillId(config.SKILL_ID);
}

exports.handler = builder.lambda();
