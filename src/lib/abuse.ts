import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { env, hasSupabase } from "@/lib/env";

/** Best-effort client IP. On Vercel, x-forwarded-for / x-real-ip are set by the edge and cannot be spoofed. */
export function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** IPs are hashed before they reach the database (privacy: no raw IP addresses are stored). */
function ipKey(ip: string) {
  return createHash("sha256").update(`aurelia-rl:${ip}`).digest("hex").slice(0, 32);
}

export type RateRule = { route: string; limit: number; windowSeconds: number };

/** Public endpoint limits (per IP). Tuned for real guests, not for scripts. */
export const RATE = {
  reservation: { route: "reservation", limit: 5, windowSeconds: 600 },
  enquiry: { route: "enquiry", limit: 5, windowSeconds: 600 },
  statusLookup: { route: "status", limit: 15, windowSeconds: 600 },
  paymentOrder: { route: "pay", limit: 10, windowSeconds: 600 },
  quote: { route: "quote", limit: 90, windowSeconds: 60 },
  availability: { route: "avail", limit: 60, windowSeconds: 60 },
} satisfies Record<string, RateRule>;

/**
 * Fixed-window limit stored in Postgres (works across Vercel instances).
 * Returns a 429 response when the limit is exceeded, otherwise null.
 * Fails open if the database cannot be reached, so a limiter fault never blocks real guests.
 */
export async function rateLimit(request: NextRequest, rule: RateRule): Promise<NextResponse | null> {
  if (!hasSupabase) return null;
  try {
    const { data, error } = await createAdminClient().rpc("hit_rate_limit", {
      p_bucket: `${rule.route}:${ipKey(clientIp(request))}`, p_limit: rule.limit, p_window_seconds: rule.windowSeconds,
    });
    if (error) throw error;
    if (data === false) {
      return NextResponse.json(
        { ok: false, error: "Too many requests from your network. Please wait a few minutes and try again, or call the hotel." },
        { status: 429, headers: { "Retry-After": String(rule.windowSeconds), "Cache-Control": "no-store" } },
      );
    }
  } catch (e) {
    console.error("AURELIA_RATE_LIMIT_UNAVAILABLE", rule.route, e);
  }
  return null;
}

export const turnstileEnabled = () => Boolean(env.turnstileSecretKey && env.turnstileSiteKey);

/**
 * Verify a Cloudflare Turnstile token (single use, valid 300 s).
 * Disabled (always passes) until both TURNSTILE keys are set, so deployments without keys keep working.
 */
export async function verifyTurnstile(request: NextRequest, token: unknown, action: string): Promise<NextResponse | null> {
  if (!turnstileEnabled()) return null;
  const fail = NextResponse.json(
    { ok: false, error: "The security check could not be verified. Please refresh the page and try again." },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
  if (typeof token !== "string" || token.length < 10 || token.length > 2048) return fail;
  try {
    const body = new URLSearchParams({ secret: env.turnstileSecretKey!, response: token, remoteip: clientIp(request) });
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", body, signal: AbortSignal.timeout(6000), cache: "no-store",
    });
    const result = (await response.json()) as { success?: boolean; action?: string; "error-codes"?: string[] };
    if (!result.success) {
      console.warn("AURELIA_TURNSTILE_REJECTED", action, result["error-codes"]);
      return fail;
    }
    if (result.action && result.action !== action) {
      console.warn("AURELIA_TURNSTILE_ACTION_MISMATCH", action, result.action);
      return fail;
    }
    return null;
  } catch (e) {
    // Cloudflare unreachable: let the request through (rate limit still applies; bookings still need approval).
    console.error("AURELIA_TURNSTILE_UNAVAILABLE", e);
    return null;
  }
}
