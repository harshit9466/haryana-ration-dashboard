// Unit tests for the Alexa name matcher and spoken answers.
// No dependencies: `npm run test:alexa` (Node >= 22.18 strips the TS types).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  transliterate,
  phraseKey,
  matchShop,
  findAliasConflict,
} from "../src/lib/alexa/shopMatcher.ts";
import {
  allShopsSpeech,
  singleShopSpeech,
  spokenTime,
} from "../src/lib/alexa/speech.ts";

const SHOPS = [
  { fpsId: "108200100001", aliases: ["Ramesh wali"], label: "RAMESH KUMAR" },
  { fpsId: "108200100002", aliases: ["mandir wali", "Pandit ji"], label: "AMARJEET KAUR W 9" },
  { fpsId: "108200100003", aliases: [], label: "SURESH CHAND" },
];

test("transliterates Devanagari to the same key as Latin", () => {
  assert.equal(transliterate("रमेश"), "ramesha");
  assert.equal(phraseKey("रमेश वाली"), phraseKey("Ramesh wali"));
  assert.equal(phraseKey("मंदिर वाली दुकान"), phraseKey("mandir wali"));
});

test("matches a nickname heard in Hindi, English or Hinglish", () => {
  for (const heard of ["रमेश वाली", "ramesh", "Ramesh wali dukaan", "रमेश की दुकान"]) {
    const r = matchShop(heard, SHOPS);
    assert.equal(r.kind, "match", heard);
    assert.equal(r.fpsId, "108200100001", heard);
  }
  assert.equal(matchShop("मंदिर वाली", SHOPS).fpsId, "108200100002");
  assert.equal(matchShop("पंडित जी", SHOPS).fpsId, "108200100002");
});

test("tolerates small recognition slips", () => {
  assert.equal(matchShop("rames vali", SHOPS).fpsId, "108200100001");
  assert.equal(matchShop("mandeer wali", SHOPS).fpsId, "108200100002");
});

test("falls back to the dealer name when no nickname is set", () => {
  assert.equal(matchShop("Suresh Chand", SHOPS).fpsId, "108200100003");
  assert.equal(matchShop("सुरेश", SHOPS).fpsId, "108200100003");
  assert.equal(matchShop("Amarjeet Kaur", SHOPS).fpsId, "108200100002");
});

test("asks when two shops sound alike, and gives up on unknown names", () => {
  const twins = [
    { fpsId: "1", aliases: ["Ramesh"], label: "" },
    { fpsId: "2", aliases: ["Rames"], label: "" },
  ];
  assert.equal(matchShop("ramesh", twins).kind, "match");
  const close = [
    { fpsId: "1", aliases: ["Mohan Singh"], label: "" },
    { fpsId: "2", aliases: ["Mohan Lal"], label: "" },
  ];
  assert.deepEqual(matchShop("mohan", close), { kind: "ambiguous", fpsIds: ["1", "2"] });
  assert.equal(matchShop("Mohan Lal", close).fpsId, "2");
  assert.equal(matchShop("gurudwara", SHOPS).kind, "none");
  assert.equal(matchShop("", SHOPS).kind, "none");
});

test("flags nicknames that would sound the same on two shops", () => {
  const others = [{ fpsId: "x", aliases: ["रमेश वाली"] }];
  assert.deepEqual(findAliasConflict(["Ramesh wali"], others), { alias: "Ramesh wali", fpsId: "x" });
  assert.equal(findAliasConflict(["mandir wali"], others), null);
});

const open = {
  fpsId: "1", name: "Ramesh wali", opened: true, firstTxnHm: "09:12", lastTxnHm: "13:40",
  stillRunning: false, cards: 86, transactions: 90,
  commodities: [{ commodity: "Wheat", qty: 1720 }, { commodity: "Sugar", qty: 43 }, { commodity: "M oil-2", qty: 12 }],
};
const closed = { ...open, fpsId: "2", name: "mandir wali", opened: false, firstTxnHm: null, lastTxnHm: null, cards: 0, transactions: 0, commodities: [] };
const failed = { ...closed, fpsId: "3", name: "Pandit ji", error: "timeout" };

test("speaks times naturally", () => {
  assert.equal(spokenTime("09:12", "hi"), "सुबह 9:12 बजे");
  assert.equal(spokenTime("13:40", "hi"), "दोपहर 1:40 बजे");
  assert.equal(spokenTime("13:00", "en"), "1 PM");
});

test("all shops answer, Hindi", () => {
  const s = allShopsSpeech([open, closed, failed], "hi");
  assert.equal(
    s,
    "आज 3 में से 1 दुकान खुली। Ramesh wali: सुबह 9:12 बजे से दोपहर 1:40 बजे तक, 86 कार्ड, गेहूं 1720 किलो, चीनी 43 किलो, सरसों तेल 12। नहीं खुलीं: mandir wali। Pandit ji की जानकारी सरकारी site से नहीं मिल पाई।",
  );
});

test("all shops answer, English", () => {
  const s = allShopsSpeech([open, closed], "en");
  assert.equal(
    s,
    "Today 1 of 2 shops has opened. Ramesh wali: 9:12 AM to 1:40 PM, 86 cards, wheat 1720 kg, sugar 43 kg, mustard oil 12. Not open: mandir wali.",
  );
});

test("single shop: still running, not open, and failed", () => {
  assert.equal(
    singleShopSpeech({ ...open, stillRunning: true }, "hi"),
    "Ramesh wali: सुबह 9:12 बजे से चल रही है, आखिरी entry दोपहर 1:40 बजे, अब तक 86 कार्ड, गेहूं 1720 किलो, चीनी 43 किलो, सरसों तेल 12।",
  );
  assert.equal(singleShopSpeech(closed, "en"), "mandir wali hasn't opened yet today.");
  assert.match(singleShopSpeech(failed, "hi"), /नहीं मिल पाई/);
});

test("no shop open yet", () => {
  assert.equal(allShopsSpeech([closed], "hi"), "आज अभी तक कोई दुकान नहीं खुली।");
});
