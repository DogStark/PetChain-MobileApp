/**
 * Rate limiting middleware using express-rate-limit with Redis backing.
 * Issue #631 — Per-user rate limiting
 *
 * Limits (per user when authenticated, per IP when not):
 *  - Auth endpoints      : 5 req / min  per IP (always IP-based)
 *  - Public endpoints    : 30 req / min per IP (always IP-based)
 *  - Read endpoints      : 200 req / min per user (fallback to IP)
 *  - Write endpoints     : 60 req / min per user (fallback to IP)
 *  - Blockchain endpoints: 20 req / min per user (fallback to IP)
 *
 * Headers returned: X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset
 * On 429 the response also includes a Retry-After header (seconds until reset).
 * Sustained violations (≥ 3 consecutive 429s from the same key) are logged.
 */

import { randomUUID } from 'crypto';

import { type Request, type RequestHandler, type Response } from 'express';
import rateLimit, { type Options, type RateLimitRequestHandler } from 'express-rate-limit';
import * as jwt from 'jsonwebtoken';
import Redis from 'ioredis';
import { RedisStore } from 'rate-limit-redis';

import config from '../config';
import apiKeyService from '../services/apiKeyService';
import paymentService from '../services/paymentService';
import { type AuthenticatedRequest } from './auth';

// ---------------------------------------------------------------------------
// Redis client (shared with redisSession if desired)
// ---------------------------------------------------------------------------

const redisClient = new Redis({
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD,
  lazyConnect: true,
  enableOfflineQueue: false,
});

redisClient.on('error', (err: Error) => {
  console.error('[rateLimiter] Redis error:', err.message);
});

// ---------------------------------------------------------------------------
// Violation tracker (in-memory; replace with Redis INCR for multi-instance)
// ---------------------------------------------------------------------------

const violationCounts = new Map<string, number>();
const VIOLATION_ALERT_THRESHOLD = 3;

function trackViolation(key: string): void {
  const count = (violationCounts.get(key) ?? 0) + 1;
  violationCounts.set(key, count);

  if (count >= VIOLATION_ALERT_THRESHOLD) {
    console.warn(
      `[rateLimiter] ALERT: key "${key}" has hit the rate limit ${count} times consecutively`,
    );
  }
}

// ---------------------------------------------------------------------------
// Key generators
// ---------------------------------------------------------------------------

function ipKey(req: Request): string {
  return (
    (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
    req.socket.remoteAddress ??
    'unknown'
  );
}

/** Use userId for authenticated requests, fall back to IP for unauthenticated. */
function userOrIpKey(req: Request): string {
  const authed = req as AuthenticatedRequest;
  if (authed.user?.id) {
    return `user:${authed.user.id}`;
  }
  return ipKey(req);
}

// ---------------------------------------------------------------------------
// Shared store factory
// ---------------------------------------------------------------------------

function makeStore(prefix: string): RedisStore {
  return new RedisStore({
    // @ts-expect-error — ioredis is compatible but types differ slightly
    sendCommand: (...args: string[]) => redisClient.call(...args),
    prefix,
  });
}

// ---------------------------------------------------------------------------
// Shared options
// ---------------------------------------------------------------------------

const sharedOptions: Partial<Options> = {
  standardHeaders: true,
  legacyHeaders: true, // Return X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset
  skip: (req: Request) => req.path === '/health' || req.path === '/ready',
};

// ---------------------------------------------------------------------------
// Public rate limiter — 30 req / min per IP (unauthenticated traffic)
// ---------------------------------------------------------------------------

export const publicRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: ipKey,
  store: makeStore('rl:public:'),
  handler: (_req: Request, res: Response) => {
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Rate limit exceeded. Please slow down.',
      retryAfter: 60,
    });
  },
});

// ---------------------------------------------------------------------------
// Authentication endpoint limiters
// ---------------------------------------------------------------------------

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const loginIpMax = positiveInt(process.env.AUTH_LOGIN_IP_MAX_ATTEMPTS, 10);
const loginEmailMax = positiveInt(process.env.AUTH_LOGIN_EMAIL_MAX_ATTEMPTS, 5);
const registerIpMax = positiveInt(process.env.AUTH_REGISTER_IP_MAX_ATTEMPTS, 5);

export const loginIpRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: loginIpMax,
  keyGenerator: ipKey,
  store: makeStore('rl:auth:login:ip:'),
  handler: (req: Request, res: Response) => {
    trackViolation(`auth:login:ip:${ipKey(req)}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Too many login attempts from this IP. Please wait 1 minute.',
      retryAfter: 60,
    });
  },
});

export const loginEmailRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: loginEmailMax,
  keyGenerator: (req: Request) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return `email:${email || 'missing'}`;
  },
  store: makeStore('rl:auth:login:email:'),
  handler: (req: Request, res: Response) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    trackViolation(`auth:login:email:${email || 'missing'}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Too many login attempts for this email. Please wait 1 minute.',
      retryAfter: 60,
    });
  },
});

export const registerIpRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 60 * 1000,
  max: registerIpMax,
  keyGenerator: ipKey,
  store: makeStore('rl:auth:register:ip:'),
  handler: (req: Request, res: Response) => {
    trackViolation(`auth:register:ip:${ipKey(req)}`);
    res.setHeader('Retry-After', 3600);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Too many registration attempts from this IP. Please wait 1 hour.',
      retryAfter: 3600,
    });
  },
});

/** @deprecated Use loginIpRateLimiter, loginEmailRateLimiter, or registerIpRateLimiter. */
export const authRateLimiter: RateLimitRequestHandler = loginIpRateLimiter;

// ---------------------------------------------------------------------------
// Read rate limiter — 200 req / min per user (fallback to IP)
// ---------------------------------------------------------------------------

export const readRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: 200,
  keyGenerator: userOrIpKey,
  store: makeStore('rl:read:'),
  handler: (req: Request, res: Response) => {
    const key = userOrIpKey(req);
    trackViolation(`read:${key}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Read rate limit exceeded. Please slow down.',
      retryAfter: 60,
    });
  },
});

// ---------------------------------------------------------------------------
// Write rate limiter — 60 req / min per user (fallback to IP)
// ---------------------------------------------------------------------------

export const writeRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: userOrIpKey,
  store: makeStore('rl:write:'),
  handler: (req: Request, res: Response) => {
    const key = userOrIpKey(req);
    trackViolation(`write:${key}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Write rate limit exceeded. Please slow down.',
      retryAfter: 60,
    });
  },
});

// ---------------------------------------------------------------------------
// Blockchain rate limiter — 20 req / min per user (fallback to IP)
// ---------------------------------------------------------------------------

export const blockchainRateLimiter: RateLimitRequestHandler = rateLimit({
  ...sharedOptions,
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: userOrIpKey,
  store: makeStore('rl:blockchain:'),
  handler: (req: Request, res: Response) => {
    const key = userOrIpKey(req);
    trackViolation(`blockchain:${key}`);
    res.setHeader('Retry-After', 60);
    res.status(429).json({
      error: 'TOO_MANY_REQUESTS',
      message: 'Blockchain rate limit exceeded. Please slow down.',
      retryAfter: 60,
    });
  },
});

// ---------------------------------------------------------------------------
// Legacy alias — kept for backward compatibility with existing route mounts
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tiered limiter — sliding window in Redis, per API key / user / IP
//   API key client: 2000 req/min | premium user: 500 req/min | free or anonymous: 100 req/min
// ---------------------------------------------------------------------------

const TIER_LIMITS = { api: 2000, premium: 500, free: 100 } as const;
type RateLimitTier = keyof typeof TIER_LIMITS;

const WINDOW_MS = 60 * 1000;
const TIERED_KEY_PREFIX = 'rl:tiered:';

/**
 * Atomic sliding-window log. Returns [allowed, remaining, retryAfterMs].
 * Denied requests are not recorded, so a blocked client regains capacity as its oldest hit ages out.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count < limit then
  redis.call('ZADD', key, now, ARGV[4])
  redis.call('PEXPIRE', key, window)
  return {1, limit - count - 1, 0}
end
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
return {0, 0, tonumber(oldest[2]) + window - now}
`;

function extractApiKeySecret(req: Request): string | null {
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.trim()) {
    return header.trim();
  }
  const auth = req.headers.authorization;
  if (auth?.startsWith('ApiKey ')) {
    return auth.slice('ApiKey '.length).trim();
  }
  return null;
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return null;
  return auth.slice('Bearer '.length).trim() || null;
}

/**
 * Credentials are only trusted once verified. An unverified API key or JWT falls back to the
 * IP tier; otherwise random X-Api-Key values would each buy a fresh 2000 req/min bucket.
 */
async function resolveTier(req: Request): Promise<{ key: string; tier: RateLimitTier }> {
  const secret = extractApiKeySecret(req);
  if (secret) {
    try {
      const apiKey = await apiKeyService.validateApiKey(secret);
      if (apiKey) return { key: `apikey:${apiKey.id}`, tier: 'api' };
    } catch {
      // Expired or malformed key: treat as anonymous
    }
  }

  const token = extractBearerToken(req);
  if (token) {
    try {
      const payload = jwt.verify(token, config.app.jwtSecret) as { sub?: string };
      if (payload.sub) {
        const subscription = paymentService.getSubscription(payload.sub);
        const isPremium = subscription !== null && subscription.plan !== 'free';
        return { key: `user:${payload.sub}`, tier: isPremium ? 'premium' : 'free' };
      }
    } catch {
      // Invalid token: authenticateJWT on the route rejects it; limit as anonymous
    }
  }

  return { key: `ip:${ipKey(req)}`, tier: 'free' };
}

export const tieredRateLimiter: RequestHandler = async (req, res, next) => {
  if (req.path === '/health' || req.path === '/ready' || res.locals.rateLimitChecked) {
    return next();
  }
  res.locals.rateLimitChecked = true;

  let result: { key: string; limit: number; allowed: boolean; remaining: number; retryAfterMs: number };
  try {
    const { key, tier } = await resolveTier(req);
    const limit = TIER_LIMITS[tier];
    const [allowed, remaining, retryAfterMs] = (await redisClient.eval(
      SLIDING_WINDOW_LUA,
      1,
      `${TIERED_KEY_PREFIX}${key}`,
      Date.now(),
      WINDOW_MS,
      limit,
      randomUUID(),
    )) as [number, number, number];
    result = { key, limit, allowed: allowed === 1, remaining, retryAfterMs };
  } catch (err) {
    // Fail open: a Redis outage should not take the whole API down with it
    console.error('[rateLimiter] Tiered check failed, allowing request:', (err as Error).message);
    return next();
  }

  res.setHeader('X-RateLimit-Limit', result.limit);
  if (result.allowed) {
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('Retry-After', 0);
    return next();
  }

  const retryAfter = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
  trackViolation(result.key);
  res.setHeader('X-RateLimit-Remaining', 0);
  res.setHeader('Retry-After', retryAfter);
  return res.status(429).json({
    error: 'TOO_MANY_REQUESTS',
    message: `Rate limit of ${result.limit} requests per minute exceeded. Try again in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.`,
    retryAfter,
  });
};

/**
 * @deprecated Route-level mounts are kept for compatibility and delegate to tieredRateLimiter.
 * Each request is counted once, however many times the limiter is mounted.
 */
export const dataRateLimiter: RequestHandler = tieredRateLimiter;
