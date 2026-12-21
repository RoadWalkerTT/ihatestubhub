import crypto from "node:crypto";
import { Redis } from "ioredis";
import type { Context, Next } from "hono";
import type { PilotCache } from "../services/provider-pilot.js";
import type { RateLimitRule } from "../middleware/rate-limit.js";
import { InMemoryRateLimiter } from "../middleware/rate-limit.js";

export interface DistributedLock {
  withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface RateLimitMiddlewareProvider {
  middleware(rule: RateLimitRule): (c: Context, next: Next) => Promise<Response | void>;
  close(): Promise<void>;
}

/**
 * In-process async mutex lock for single-node local dev & PGlite testing.
 */
export class InMemoryDistributedLock implements DistributedLock {
  private readonly chains = new Map<string, Promise<unknown>>();

  async withLock<T>(key: string, _ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = prev.then(() => gate);
    this.chains.set(key, nextChain);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.chains.get(key) === nextChain) {
        this.chains.delete(key);
      }
    }
  }

  async close(): Promise<void> {
    this.chains.clear();
  }
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call("ZREMRANGEBYSCORE", key, 0, now - window)
local count = redis.call("ZCARD", key)
if count >= limit then
  return {0, 0}
end
redis.call("ZADD", key, now, member)
redis.call("PEXPIRE", key, window)
return {1, limit - count - 1}
`;

/**
 * Production Redis-backed distributed lock (SET NX PX + atomic Lua release)
 * and sliding-window rate limiter for horizontal multi-pod deployments.
 */
export class RedisClusterCoordinator implements DistributedLock, RateLimitMiddlewareProvider {
  private readonly redis: Redis;

  private readonly prefix: string;

  constructor(redisUrl: string, company?: string) {
    this.prefix = company ? `fth:company:${company}` : "fth";
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  }

  // Ephemeral evidence shared by all replicas of this company. Keep only
  // opaque fingerprints, with a fixed lifetime even if an event is replayed.
  async remember(key: string) {
    await this.redis.set(this.prefix + ":pilot:" + key, "1", "EX", 900, "NX");
  }

  async received(keys: string[]) {
    const values = await this.redis.mget(...keys.map(key => this.prefix + ":pilot:" + key));
    return values.map(value => value === "1");
  }

  async ping(): Promise<void> {
    if (this.redis.status !== "ready" || (await this.redis.ping()) !== "PONG") {
      throw new Error("Redis unavailable");
    }
  }

  async withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const lockKey = `${this.prefix}:lock:${key}`;
    const token = crypto.randomBytes(16).toString("hex");
    const deadline = Date.now() + Math.min(ttlMs, 5000);

    while (Date.now() < deadline) {
      const acquired = await this.redis.set(lockKey, token, "PX", ttlMs, "NX");
      if (acquired === "OK") {
        try {
          return await fn();
        } finally {
          await this.redis.eval(RELEASE_LOCK_LUA, 1, lockKey, token);
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    throw new Error(`Could not acquire distributed lock for ${key} within timeout.`);
  }

  middleware(rule: RateLimitRule) {
    return async (c: Context, next: Next) => {
      const clientKey =
        c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
        c.req.header("x-real-ip") ??
        "local";
      const redisKey = `${this.prefix}:rl:${rule.keyPrefix}:${clientKey}`;
      const member = `${Date.now()}:${crypto.randomBytes(4).toString("hex")}`;
      const result = (await this.redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        redisKey,
        String(Date.now()),
        String(rule.windowMs),
        String(rule.maxRequests),
        member
      )) as [number, number];

      c.header("x-ratelimit-remaining", String(result[1] ?? 0));
      if (result[0] !== 1) {
        return c.json(
          { error: `Rate limit exceeded for ${rule.keyPrefix}. Try again shortly.` },
          429
        );
      }
      await next();
    };
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

export function createCoordinator(redisUrl?: string, company?: string): {
  driver: "redis" | "memory";
  pilotCache?: PilotCache;
  ping: () => Promise<void>;
  lock: DistributedLock;
  rateLimiter: RateLimitMiddlewareProvider;
  close: () => Promise<void>;
} {
  if (redisUrl) {
    const coord = new RedisClusterCoordinator(redisUrl, company);
    return {
      driver: "redis",
      pilotCache: coord,
      ping: () => coord.ping(),
      lock: coord,
      rateLimiter: coord,
      close: () => coord.close()
    };
  }

  const memLock = new InMemoryDistributedLock();
  const memRl = new InMemoryRateLimiter();
  return {
    driver: "memory",
    ping: async () => {},
    lock: memLock,
    rateLimiter: {
      middleware: (rule) => memRl.middleware(rule),
      close: async () => {}
    },
    close: () => memLock.close()
  };
}
