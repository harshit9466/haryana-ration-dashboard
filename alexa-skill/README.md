# Alexa skill — ration shop status

Echo se poochho: **"Alexa, राशन दुकान से पूछो आज कौन सी दुकान खुली है"** ya
**"Alexa, ask ration shop is Ramesh wali open"** — dashboard ki monitored
dukaano ka aaj ka status bolega: khuli ya nahi, pehli aur aakhri entry ka time,
kitne card, kya baanta.

```
Echo → Alexa → POST /api/alexa/skill (Railway web) → govt ePOS (live)
```

Amazon ne **8 Dec 2026 se naye Alexa-hosted skills band** kar diye, isliye skill
ka endpoint ab seedha hamara Railway web service hai — AWS account nahi chahiye.

- Saari matching, wording aur skill logic dashboard me hai (`src/lib/alexa/*`).
  Badlaav = normal Railway deploy.
- `/api/alexa/skill` har request pe Amazon ka signature (`Signature-256` +
  cert chain), 150 s timestamp aur (agar set hai) `ALEXA_SKILL_ID` check karta
  hai. Fail → 400.
- Sirf `pollEnabled` (monitoring ON) wali dukaanein.
- Nickname: admin page → shop → **Edit** → "Alexa names". Na ho to dealer ka naam
  bhi match hota hai.

## Setup (ek baar)

1. **developer.amazon.com/alexa/console/ask** pe usi Amazon account se login karo
   jo Echo pe hai → *Create Skill*:
   - name "Ration Shop", primary locale **Hindi (IN)**
   - experience **Other**, model **Custom**, hosting **Provision your own**
   - template **Start from Scratch** → *Create Skill*
2. *Language settings* me **English (IN)** add karo.
3. **Build → Interaction Model → JSON Editor**: Hindi me `interactionModels/hi-IN.json`,
   English (IN) me `interactionModels/en-IN.json` paste karo. `SHOP_NAME` ki values me
   apne nicknames daalo (Hindi model me Devanagari, English me Latin) — recognition
   behtar hoti hai. Save → **Build Model** (dono locales).
4. **Build → Endpoint**: **HTTPS** chuno. Default Region:
   `https://haryana-ration.up.railway.app/api/alexa/skill`, SSL certificate:
   *"My development endpoint is a sub-domain of a domain that has a wildcard
   certificate from a certificate authority"*. **Save Endpoints**.
5. Skill ID (`amzn1.ask.skill.…`, Endpoint page pe dikhta hai) Railway `web` ke
   variable **`ALEXA_SKILL_ID`** me daalo — phir endpoint sirf isi skill ko jawab
   dega.
6. **Test** tab → "Development" on karo. Echo pe bhi chalega (same account,
   development mode, publish ki zaroorat nahi).

**Cold start:** Railway `web` idle hone pe so jaata hai (Serverless). Jaagne +
govt API milake Alexa ki ~8 s limit cross ho sakti hai — tab pehli baar Alexa
"problem" bolegi, dobara poochne pe chalega. Hamesha chahiye to `web` ka
Serverless off karo (thoda extra Railway kharcha).

### Optional: apna AWS Lambda

`lambda/` folder purana Lambda version hai (`GET /api/alexa/status` +
`ALEXA_API_KEY` Bearer). Sirf tab jab endpoint AWS Lambda pe chahiye; upar wale
setup me iski zaroorat nahi.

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

Unit tests (matcher, spoken text, signature check, skill replies): `npm run test:alexa`.
Skill ko poora test karne ka sabse aasaan tareeka: Alexa console ka **Test** tab.
