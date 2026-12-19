import type { Context, Next } from "hono";

export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

/**
 * Sliding-window rate limiter protecting lottery, auth OTP, and exchange endpoints
 * against credential stuffing and automated bot probing.
 */
export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  check(key: string, rule: RateLimitRule, nowMs = Date.now()): { allowed: boolean; remaining: number } {
    const fullKey = `${rule.keyPrefix}:${key}`;
    const cutoff = nowMs - rule.windowMs;
    const timestamps = (this.buckets.get(fullKey) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= rule.maxRequests) {
      this.buckets.set(fullKey, timestamps);
      return { allowed: false, remaining: 0 };
    }

    timestamps.push(nowMs);
    this.buckets.set(fullKey, timestamps);
    return { allowed: true, remaining: Math.max(0, rule.maxRequests - timestamps.length) };
  }

  middleware(rule: RateLimitRule) {
    return async (c: Context, next: Next) => {
      const clientKey =
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        c.req.header("x-real-ip") ??
        "local";
      const result = this.check(clientKey, rule);
      c.header("x-ratelimit-remaining", String(result.remaining));
      if (!result.allowed) {
        return c.json(
          { error: `Rate limit exceeded for ${rule.keyPrefix}. Try again shortly.` },
          429
        );
      }
      await next();
    };
  }
}
