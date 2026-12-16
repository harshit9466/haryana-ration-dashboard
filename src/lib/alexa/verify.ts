import { X509Certificate, verify as verifySignature } from "node:crypto";
import { posix } from "node:path";
import { rootCertificates } from "node:tls";

/**
 * Checks that a request really comes from Alexa, as Amazon requires for a skill
 * hosted as a web service (developer.amazon.com → "Host a Custom Skill as a
 * Web Service"):
 *
 *   1. `SignatureCertChainUrl` is https://s3.amazonaws.com/echo.api/… (port 443).
 *   2. The chain from that URL is in date, its signing cert names
 *      echo-api.amazon.com, and it chains to a trusted root CA.
 *   3. `Signature-256` is a valid SHA-256 RSA signature of the raw body.
 *   4. `request.timestamp` is within 150 s of now.
 *
 * Only node:* imports, so the unit tests can load it directly.
 */

const CERT_HOST = "s3.amazonaws.com";
const CERT_PATH_PREFIX = "/echo.api/";
const SIGNING_SAN = "echo-api.amazon.com";
export const MAX_TIMESTAMP_SKEW_MS = 150_000;

const CHAIN_FETCH_TIMEOUT_MS = 3_000;
const CHAIN_CACHE_MS = 60 * 60 * 1000;
const CHAIN_CACHE_MAX = 8;

export class AlexaVerifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlexaVerifyError";
  }
}

/** The normalized cert chain URL, or null if it isn't one Amazon would use. */
export function normalizeCertChainUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol.toLowerCase() !== "https:") {
    return null;
  }
  if (url.hostname.toLowerCase() !== CERT_HOST) {
    return null;
  }
  if (url.port !== "" && url.port !== "443") {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  const path = posix.normalize(url.pathname);
  if (!path.startsWith(CERT_PATH_PREFIX)) {
    return null;
  }
  return `https://${CERT_HOST}${path}`;
}

export function isFreshTimestamp(
  timestamp: string | undefined,
  now: Date = new Date(),
): boolean {
  if (!timestamp) {
    return false;
  }
  const at = Date.parse(timestamp);
  return Number.isFinite(at) && Math.abs(now.getTime() - at) <= MAX_TIMESTAMP_SKEW_MS;
}

export function splitPemChain(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

let trustedRoots: X509Certificate[] | null = null;

function systemRoots(): X509Certificate[] {
  if (!trustedRoots) {
    trustedRoots = rootCertificates.map((pem) => new X509Certificate(pem));
  }
  return trustedRoots;
}

function inDate(cert: X509Certificate, now: Date): boolean {
  const t = now.getTime();
  return t >= Date.parse(cert.validFrom) && t <= Date.parse(cert.validTo);
}

function hasSigningSan(cert: X509Certificate): boolean {
  return (cert.subjectAltName ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .some((entry) => entry === `DNS:${SIGNING_SAN}`);
}

function issuedBy(child: X509Certificate, parent: X509Certificate): boolean {
  return parent.ca && child.checkIssued(parent) && child.verify(parent.publicKey);
}

/** The signing cert, once the chain checks out; throws otherwise. */
export function verifyCertChain(
  pems: string[],
  now: Date,
  roots: X509Certificate[] = systemRoots(),
): X509Certificate {
  if (pems.length === 0) {
    throw new AlexaVerifyError("empty certificate chain");
  }
  const chain = pems.map((pem) => new X509Certificate(pem));
  const signer = chain[0];

  if (!chain.every((cert) => inDate(cert, now))) {
    throw new AlexaVerifyError("certificate chain is expired or not yet valid");
  }
  if (!hasSigningSan(signer)) {
    throw new AlexaVerifyError(`signing certificate is not for ${SIGNING_SAN}`);
  }
  for (let i = 0; i < chain.length - 1; i++) {
    if (!issuedBy(chain[i], chain[i + 1])) {
      throw new AlexaVerifyError("certificate chain is broken");
    }
  }

  const top = chain[chain.length - 1];
  const anchored = roots.some(
    (root) =>
      inDate(root, now) &&
      (root.fingerprint256 === top.fingerprint256 || issuedBy(top, root)),
  );
  if (!anchored) {
    throw new AlexaVerifyError("certificate chain does not reach a trusted root");
  }
  return signer;
}

type ChainLoader = (url: string) => Promise<string>;

const chainCache = new Map<string, { pem: string; until: number }>();

async function downloadChain(url: string): Promise<string> {
  const cached = chainCache.get(url);
  if (cached && cached.until > Date.now()) {
    return cached.pem;
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(CHAIN_FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    throw new AlexaVerifyError(`certificate chain download failed: HTTP ${res.status}`);
  }
  const pem = await res.text();
  if (chainCache.size >= CHAIN_CACHE_MAX) {
    chainCache.clear();
  }
  chainCache.set(url, { pem, until: Date.now() + CHAIN_CACHE_MS });
  return pem;
}

export async function verifyAlexaRequest(input: {
  body: Buffer;
  certChainUrl: string | null;
  signature256: string | null;
  now?: Date;
  loadChain?: ChainLoader;
  roots?: X509Certificate[];
}): Promise<void> {
  const now = input.now ?? new Date();
  const url = input.certChainUrl ? normalizeCertChainUrl(input.certChainUrl) : null;
  if (!url) {
    throw new AlexaVerifyError("missing or invalid SignatureCertChainUrl");
  }
  if (!input.signature256) {
    throw new AlexaVerifyError("missing Signature-256");
  }

  const pem = await (input.loadChain ?? downloadChain)(url);
  const signer = verifyCertChain(splitPemChain(pem), now, input.roots);

  const valid = verifySignature(
    "sha256",
    input.body,
    signer.publicKey,
    Buffer.from(input.signature256, "base64"),
  );
  if (!valid) {
    throw new AlexaVerifyError("request signature does not match");
  }
}
