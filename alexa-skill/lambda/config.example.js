// Copy to config.js (same folder) in the Alexa console's Code tab and fill in.
// config.js is gitignored here — the real key lives only in your Alexa-hosted
// skill and in the Railway variable ALEXA_API_KEY.
module.exports = {
  // Railway web service + endpoint, no trailing slash
  API_URL: "https://haryana-ration.up.railway.app/api/alexa/status",
  // Same value as Railway variable ALEXA_API_KEY on the "web" service
  API_KEY: "paste-the-same-long-random-string",
  // Optional: your skill ID (amzn1.ask.skill....). Blank = no extra check.
  SKILL_ID: "",
};
