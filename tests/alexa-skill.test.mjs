// Unit tests for the Alexa skill endpoint: request verification + skill replies.
// `npm run test:alexa`. The signature tests make a throwaway CA with openssl
// and are skipped where openssl isn't installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate, createSign } from "node:crypto";
import {
  normalizeCertChainUrl,
  isFreshTimestamp,
  verifyAlexaRequest,
  AlexaVerifyError,
} from "../src/lib/alexa/verify.ts";
import { handleSkillRequest, shopFromSlot } from "../src/lib/alexa/skill.ts";

test("accepts only Amazon's cert chain URLs", () => {
  const good = "https://s3.amazonaws.com/echo.api/echo-api-cert.pem";
  assert.equal(normalizeCertChainUrl(good), good);
  assert.equal(normalizeCertChainUrl("HTTPS://s3.AmazonAWS.com:443/echo.api/x.pem"), "https://s3.amazonaws.com/echo.api/x.pem");
  assert.equal(normalizeCertChainUrl("https://s3.amazonaws.com/echo.api/../echo.api/x.pem"), "https://s3.amazonaws.com/echo.api/x.pem");
  for (const bad of [
    "http://s3.amazonaws.com/echo.api/x.pem",
    "https://notamazon.com/echo.api/x.pem",
    "https://s3.amazonaws.com/EcHo.aPi/x.pem",
    "https://s3.amazonaws.com/invalid.path/x.pem",
    "https://s3.amazonaws.com:563/echo.api/x.pem",
    "https://s3.amazonaws.com/echo.api/../invalid.path/x.pem",
    "not a url",
  ]) {
    assert.equal(normalizeCertChainUrl(bad), null, bad);
  }
});

test("timestamp must be within 150 seconds", () => {
  const now = new Date("2026-12-14T18:00:00Z");
  assert.equal(isFreshTimestamp("2026-12-14T17:58:00Z", now), true);
  assert.equal(isFreshTimestamp("2026-12-14T17:57:00Z", now), false);
  assert.equal(isFreshTimestamp(undefined, now), false);
  assert.equal(isFreshTimestamp("garbage", now), false);
});

function hasOpenssl() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Throwaway root → intermediate → leaf, like Amazon's real chain. */
function makeChain(san) {
  const dir = mkdtempSync(join(tmpdir(), "alexa-ca-"));
  const run = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  try {
    writeFileSync(join(dir, "ca.ext"), "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n");
    writeFileSync(join(dir, "leaf.ext"), `basicConstraints=CA:FALSE\nsubjectAltName=DNS:${san}\n`);
    run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "root.key", "-out", "root.pem",
      "-days", "3650", "-subj", "/CN=Test Root", "-addext", "basicConstraints=critical,CA:TRUE",
      "-addext", "keyUsage=critical,keyCertSign,cRLSign");
    run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "int.key", "-out", "int.csr", "-subj", "/CN=Test Intermediate");
    run("x509", "-req", "-in", "int.csr", "-CA", "root.pem", "-CAkey", "root.key", "-CAcreateserial",
      "-out", "int.pem", "-days", "3650", "-extfile", "ca.ext");
    run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", `/CN=${san}`);
    run("x509", "-req", "-in", "leaf.csr", "-CA", "int.pem", "-CAkey", "int.key", "-CAcreateserial",
      "-out", "leaf.pem", "-days", "365", "-extfile", "leaf.ext");
    const read = (f) => readFileSync(join(dir, f), "utf8");
    return {
      root: new X509Certificate(read("root.pem")),
      chainPem: read("leaf.pem") + read("int.pem"),
      leafKey: read("leaf.key"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const signed = (key, body) => createSign("sha256").update(body).sign(key, "base64");
const CERT_URL = "https://s3.amazonaws.com/echo.api/echo-api-cert-99.pem";

test("verifies a correctly signed request and rejects tampering", { skip: !hasOpenssl() }, async () => {
  const { root, chainPem, leafKey } = makeChain("echo-api.amazon.com");
  const body = Buffer.from(JSON.stringify({ request: { type: "LaunchRequest" } }));
  const base = {
    body,
    certChainUrl: CERT_URL,
    signature256: signed(leafKey, body),
    loadChain: async () => chainPem,
    roots: [root],
  };

  await verifyAlexaRequest(base);

  await assert.rejects(
    verifyAlexaRequest({ ...base, body: Buffer.from(body.toString().replace("Launch", "Intent")) }),
    AlexaVerifyError,
  );
  await assert.rejects(verifyAlexaRequest({ ...base, roots: [] }), /trusted root/);
  await assert.rejects(verifyAlexaRequest({ ...base, signature256: null }), /Signature-256/);
  await assert.rejects(verifyAlexaRequest({ ...base, certChainUrl: "https://evil.example/echo.api/x.pem" }), /SignatureCertChainUrl/);
  await assert.rejects(verifyAlexaRequest({ ...base, now: new Date("2099-01-01T00:00:00Z") }), /expired/);
});

test("rejects a chain whose signing cert isn't for echo-api.amazon.com", { skip: !hasOpenssl() }, async () => {
  const { root, chainPem, leafKey } = makeChain("evil.example.com");
  const body = Buffer.from("{}");
  await assert.rejects(
    verifyAlexaRequest({
      body,
      certChainUrl: CERT_URL,
      signature256: signed(leafKey, body),
      loadChain: async () => chainPem,
      roots: [root],
    }),
    /echo-api\.amazon\.com/,
  );
});

const intent = (name, locale = "hi-IN", slots) => ({
  request: { type: "IntentRequest", locale, timestamp: "", intent: { name, slots } },
});

test("skill speaks the status, in the request's language", async () => {
  const calls = [];
  const lookup = async (opts) => {
    calls.push(opts);
    return { speech: `status ${opts.lang} ${opts.shop ?? "all"}`, expectReply: false };
  };

  const all = await handleSkillRequest(intent("AllShopsStatusIntent", "en-IN"), lookup);
  assert.equal(all.response.outputSpeech.text, "status en all");
  assert.equal(all.response.shouldEndSession, true);

  const one = await handleSkillRequest(
    intent("ShopStatusIntent", "hi-IN", { shop: { name: "shop", value: "रमेश वाली" } }),
    lookup,
  );
  assert.equal(one.response.outputSpeech.text, "status hi रमेश वाली");
  assert.deepEqual(calls[1], { shop: "रमेश वाली", lang: "hi" });
});

test("skill keeps the session open when it asks which shop", async () => {
  const lookup = async () => ({ speech: "Mohan Singh ya Mohan Lal?", expectReply: true });
  const res = await handleSkillRequest(
    intent("ShopStatusIntent", "hi-IN", { shop: { name: "shop", value: "mohan" } }),
    lookup,
  );
  assert.equal(res.response.shouldEndSession, false);
  assert.ok(res.response.reprompt.outputSpeech.text);

  const empty = await handleSkillRequest(intent("ShopStatusIntent", "hi-IN", {}), lookup);
  assert.equal(empty.response.shouldEndSession, false);
});

test("skill handles launch, stop, session end and lookup failure", async () => {
  const failing = async () => {
    throw new Error("down");
  };
  const launch = await handleSkillRequest({ request: { type: "LaunchRequest", locale: "en-IN" } }, failing);
  assert.match(launch.response.outputSpeech.text, /Welcome/);
  assert.equal(launch.response.shouldEndSession, false);

  const stop = await handleSkillRequest(intent("AMAZON.StopIntent", "en-IN"), failing);
  assert.equal(stop.response.shouldEndSession, true);

  const ended = await handleSkillRequest({ request: { type: "SessionEndedRequest" } }, failing);
  assert.deepEqual(ended, { version: "1.0", response: {} });

  const broken = await handleSkillRequest(intent("AllShopsStatusIntent", "en-IN"), failing);
  assert.match(broken.response.outputSpeech.text, /couldn't reach/);
});

test("slot value prefers the model's matched name", () => {
  assert.equal(
    shopFromSlot({
      value: "ramesh vaali",
      resolutions: {
        resolutionsPerAuthority: [
          { status: { code: "ER_SUCCESS_MATCH" }, values: [{ value: { name: "Ramesh wali" } }] },
        ],
      },
    }),
    "Ramesh wali",
  );
  assert.equal(shopFromSlot({ value: " mandir wali " }), "mandir wali");
  assert.equal(shopFromSlot(undefined), "");
});
