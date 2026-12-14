import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { ok, fail, failFromError } from "@/lib/http";
import { getAlexaStatus } from "@/lib/alexa/status";

/**
 * GET /api/alexa/status?shop=<heard name>&lang=hi|en
 *
 * Called by the Alexa skill's Lambda. No `shop` → all monitored shops.
 * EXEMPT from the site password (see src/proxy.ts) — uses
 * `Authorization: Bearer ${ALEXA_API_KEY}` instead.
 */
const query = z.object({
  shop: z.string().trim().max(80).optional(),
  lang: z.enum(["hi", "en"]).default("hi"),
});

function authorized(header: string, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(req: NextRequest) {
  const secret = env().ALEXA_API_KEY;
  if (!secret) {
    return fail("ALEXA_API_KEY is not set — Alexa status disabled", 503);
  }
  if (!authorized(req.headers.get("authorization") ?? "", secret)) {
    return fail("Unauthorized", 401);
  }

  const parsed = query.safeParse({
    shop: req.nextUrl.searchParams.get("shop") ?? undefined,
    lang: req.nextUrl.searchParams.get("lang") ?? undefined,
  });
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "Invalid query", 400);
  }

  try {
    return ok(await getAlexaStatus(parsed.data));
  } catch (err) {
    return failFromError(err, 500);
  }
}
