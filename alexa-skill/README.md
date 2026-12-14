# Alexa skill — ration shop status

Echo se poochho: **"Alexa, राशन दुकान से पूछो आज कौन सी दुकान खुली है"** ya
**"Alexa, ask ration shop is Ramesh wali open"** — dashboard ki monitored
dukaano ka aaj ka status bolega: khuli ya nahi, pehli aur aakhri entry ka time,
kitne card, kya baanta.

```
Echo → Alexa-hosted Lambda (alexa-skill/lambda) → GET /api/alexa/status (Railway web) → govt ePOS (live)
```

- Saari matching aur wording dashboard me hai (`src/lib/alexa/*`). Lambda sirf
  bolta hai jo `data.speech` me aata hai — wording badalne ke liye sirf Railway deploy.
- Sirf `pollEnabled` (monitoring ON) wali dukaanein.
- Nickname: admin page → shop → **Edit** → "Alexa names". Na ho to dealer ka naam
  bhi match hota hai.

## Setup (ek baar)

1. **Railway** → `web` service → variable `ALEXA_API_KEY` = ek lamba random string
   (e.g. `openssl rand -hex 32`). Blank rahe to endpoint band (503).
2. **developer.amazon.com/alexa/console/ask** pe usi Amazon account se login karo
   jo Echo pe hai → *Create Skill* → name "Ration Shop", type **Custom**,
   hosting **Alexa-hosted (Node.js)**, primary locale **Hindi (IN)**.
   Phir *Language settings* me **English (IN)** add karo.
3. **Build → Interaction Model → JSON Editor**: Hindi me `interactionModels/hi-IN.json`,
   English (IN) me `interactionModels/en-IN.json` paste karo. `SHOP_NAME` ki values me
   apne nicknames daalo (Hindi model me Devanagari, English me Latin) — recognition
   behtar hoti hai. Save → **Build Model** (dono locales).
4. **Code** tab: `lambda/index.js` aur `lambda/package.json` replace karo, aur
   `config.example.js` ko `config.js` naam se banao — `API_KEY` = step 1 wali value.
   **Deploy**.
5. **Test** tab → "Development" on karo. Echo pe bhi chalega (same account,
   development mode, publish ki zaroorat nahi).

## Commands

| Intent | Hindi | English / Hinglish |
|---|---|---|
| Saari dukaanein | आज कौन सी राशन की दुकान खुली है · आज किसने राशन दिया | which shops are open today · aaj kisne rashan diya |
| Ek dukaan | रमेश वाली खुली है क्या · मंदिर वाली ने आज क्या दिया | is Ramesh wali open · Ramesh wali ka status batao |

Do dukaanein ek jaisi suni gayi to Alexa poochegi "आपका मतलब A है या B?" — bas naam bol do.

## Test endpoint directly

```bash
curl -s -H "Authorization: Bearer $ALEXA_API_KEY" \
  "https://haryana-ration.up.railway.app/api/alexa/status?lang=hi" | jq .data.speech
curl -s -H "Authorization: Bearer $ALEXA_API_KEY" \
  "https://haryana-ration.up.railway.app/api/alexa/status?lang=en&shop=Ramesh%20wali" | jq .
```

Unit tests (matcher + spoken text): `npm run test:alexa`.
