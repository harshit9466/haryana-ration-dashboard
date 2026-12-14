import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { fail } from "@/lib/http";
import { getAlexaStatus } from "@/lib/alexa/status";
import { applicationIdOf, handleSkillRequest, type AlexaEnvelope } from "@/lib/alexa/skill";
import { isFreshTimestamp, verifyAlexaRequest } from "@/lib/alexa/verify";

/**
 * POST /api/alexa/skill — the Alexa skill's HTTPS endpoint (set it under
 * Build → Endpoint in the Alexa console).
 *
 * EXEMPT from the site password (see src/proxy.ts). Instead every request must
 * carry Amazon's signature (checked against the raw body) and a fresh
 * timestamp; if ALEXA_SKILL_ID is set, it must also be for that skill.
 *
 * Success replies are Alexa's own response JSON, not the `lib/http.ts`
 * envelope, because that is the format Alexa reads. Failures stay on the
 * envelope with HTTP 400, as Amazon asks.
 */
const envelopeSchema = z
  .object({
    request: z
      .object({
        type: z.string().min(1),
        timestamp: z.string().min(1),
        locale: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export async function POST(req: NextRequest) {
  const body = Buffer.from(await req.arrayBuffer());

  try {
    await verifyAlexaRequest({
      body,
      certChainUrl: req.headers.get("signaturecertchainurl"),
      signature256: req.headers.get("signature-256"),
    });
  } catch (err) {
    console.warn("[alexa] rejected request:", err instanceof Error ? err.message : err);
    return fail("Request verification failed", 400);
  }

  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return fail("Invalid JSON", 400);
  }
  const parsed = envelopeSchema.safeParse(json);
  if (!parsed.success) {
    return fail("Not an Alexa request", 400);
  }
  const envelope = parsed.data as AlexaEnvelope;

  if (!isFreshTimestamp(envelope.request.timestamp)) {
    return fail("Request timestamp is too old", 400);
  }
  const skillId = env().ALEXA_SKILL_ID;
  if (skillId && applicationIdOf(envelope) !== skillId) {
    return fail("Request is for another skill", 400);
  }

  return NextResponse.json(await handleSkillRequest(envelope, getAlexaStatus));
}
