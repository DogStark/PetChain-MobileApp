/**
 * API key lifecycle: generation, bcrypt storage, rotation overlap, usage analytics.
 */

import { createHash, randomBytes } from 'crypto';

import bcrypt from 'bcryptjs';

import type {
  ApiKey,
  ApiKeyCreateResult,
  ApiKeyPublic,
  ApiKeyScope,
  ApiKeyUsageRecord,
  ApiKeyUsageSummary,
  CreateApiKeyInput,
} from '../models/ApiKey';
import { API_KEY_SCOPES, DEFAULT_API_KEY_RATE_LIMIT } from '../models/ApiKey';
import { store, newId } from '../server/store';

const BCRYPT_ROUNDS = process.env.NODE_ENV === 'test' ? 4 : 10;
const KEY_RANDOM_BYTES = 32;
const PREFIX_SEGMENT = 'pk_live';
/** Default overlap window while old and new keys both work during rotation. */
export const DEFAULT_ROTATION_OVERLAP_MS = 7 * 24 * 60 * 60 * 1000;

/** Per-key per-endpoint rate limit: max requests per window. */
const RATE_LIMIT_MAX = DEFAULT_API_KEY_RATE_LIMIT;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

/** Redis key prefix for per-API-key counters (distinct from IP-based `rl:*` keys). */
const API_KEY_RATE_LIMIT_PREFIX = 'rl:apikey:';

interface RateLimitBucket {
  count: number;
  windowStart: number;
}

const rateLimitBuckets = new Map<string, RateLimitBucket>();

/** Minimal Redis surface used for key-level counters (ioredis compatible). */
export interface RateLimitRedis {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  ttl(key: string): Promise<number>;
}

let rateLimitRedis: RateLimitRedis | null = null;

/** Inject a Redis client so key-level limits are shared across instances. */
export function setRateLimitRedis(client: RateLimitRedis | null): void {
  rateLimitRedis = client;
}

export interface ApiKeyRateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets. */
  retryAfter: number;
}

function resolveLimit(key: ApiKey): number {
  const configured = key.rateLimitPerMinute;
  return typeof configured === 'number' && configured > 0 ? configured : RATE_LIMIT_MAX;
}

function isValidRateLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function toPublic(key: ApiKey): ApiKeyPublic {
  const { keyHash: _hash, ...rest } = key;
  return rest;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Cryptographically secure API key material. */
export function generateKeyMaterial(): { secret: string; prefix: string } {
  const randomPart = randomBytes(KEY_RANDOM_BYTES).toString('base64url');
  const secret = `${PREFIX_SEGMENT}_${randomPart}`;
  const prefix = secret.slice(0, PREFIX_SEGMENT.length + 9);
  return { secret, prefix };
}

export async function hashKey(secret: string): Promise<string> {
  return bcrypt.hashSync(secret, BCRYPT_ROUNDS);
}

export async function verifyKey(secret: string, hash: string): Promise<boolean> {
  return bcrypt.compareSync(secret, hash);
}

function isScopeValid(scopes: string[]): scopes is ApiKeyScope[] {
  return (
    scopes.length > 0 && scopes.every((s) => (API_KEY_SCOPES as readonly string[]).includes(s))
  );
}

function isKeyUsable(key: ApiKey, at = Date.now()): boolean {
  if (key.status === 'revoked') return false;
  if (key.expiresAt && new Date(key.expiresAt).getTime() <= at) return false;
  if (key.status === 'rotating' && key.rotationOverlapEndsAt) {
    return new Date(key.rotationOverlapEndsAt).getTime() > at;
  }
  return key.status === 'active' || key.status === 'rotating';
}

/** Expire rotating keys whose overlap window has ended. */
export function processRotationExpiry(): void {
  const now = Date.now();
  for (const key of store.apiKeys.values()) {
    if (
      key.status === 'rotating' &&
      key.rotationOverlapEndsAt &&
      new Date(key.rotationOverlapEndsAt).getTime() <= now
    ) {
      key.status = 'revoked';
      key.revokedAt = nowIso();
      key.updatedAt = nowIso();
    }
  }
}

/**
 * Notification transport for API key expiry warnings. The host application
 * injects an implementation that delivers via email or a registered webhook.
 */
export interface ApiKeyExpiryNotifier {
  send(notification: ApiKeyExpiryNotification): Promise<void>;
}

export interface ApiKeyExpiryNotification {
  keyId: string;
  keyAlias: string;
  keyPrefix: string;
  owner: string;
  expiresAt: string;
  daysUntilExpiry: number;
  subject: string;
  body: string;
  renewalInstructions: string;
}

/** Window before expiry in which owners are warned. */
export const API_KEY_EXPIRY_NOTIFICATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

let expiryNotifier: ApiKeyExpiryNotifier | null = null;

/** Register the email/webhook transport used for expiry notifications. */
export function setApiKeyExpiryNotifier(notifier: ApiKeyExpiryNotifier | null): void {
  expiryNotifier = notifier;
}

/** Build the notification payload, including alias, expiry date and renewal steps. */
export function buildApiKeyExpiryNotification(
  key: ApiKey,
  now = Date.now(),
): ApiKeyExpiryNotification {
  const expiresAt = key.expiresAt as string;
  const daysUntilExpiry = Math.max(
    0,
    Math.ceil((new Date(expiresAt).getTime() - now) / (24 * 60 * 60 * 1000)),
  );
  const renewalInstructions =
    'Rotate this key from the API keys dashboard (POST /api/keys/:id/rotate) before it expires. ' +
    'The old key keeps working during the rotation overlap window so you can deploy the new secret safely.';
  return {
    keyId: key.id,
    keyAlias: key.name,
    keyPrefix: key.keyPrefix,
    owner: key.createdBy,
    expiresAt,
    daysUntilExpiry,
    subject: `API key "${key.name}" expires in ${daysUntilExpiry} day(s)`,
    body:
      `API key "${key.name}" (${key.keyPrefix}…) will expire on ${expiresAt}. ` +
      `Renew it before then to avoid service interruption.`,
    renewalInstructions,
  };
}

/**
 * Daily job: notify owners of API keys expiring within the next 7 days.
 * Each key is notified at most once per expiry window.
 */
export async function notifyExpiringApiKeys(
  now = Date.now(),
): Promise<{ notified: number; skipped: number }> {
  processRotationExpiry();
  const windowEnd = now + API_KEY_EXPIRY_NOTIFICATION_WINDOW_MS;
  let notified = 0;
  let skipped = 0;

  for (const key of store.apiKeys.values()) {
    if (key.status === 'revoked' || !key.expiresAt) continue;
    const expiresAtMs = new Date(key.expiresAt).getTime();
    if (expiresAtMs <= now || expiresAtMs > windowEnd) continue;
    if (key.expiryNotifiedAt) {
      skipped += 1;
      continue;
    }
    if (!expiryNotifier) {
      skipped += 1;
      continue;
    }
    const notification = buildApiKeyExpiryNotification(key, now);
    await expiryNotifier.send(notification);
    key.expiryNotifiedAt = nowIso();
    key.updatedAt = nowIso();
    notified += 1;
  }

  return { notified, skipped };
}

export async function createApiKey(
  input: CreateApiKeyInput,
  createdBy: string,
): Promise<ApiKeyCreateResult> {
  if (!isScopeValid(input.scopes)) {
    throw new Error('INVALID_SCOPES');
  }
  if (input.rateLimitPerMinute !== undefined && !isValidRateLimit(input.rateLimitPerMinute)) {
    throw new Error('INVALID_RATE_LIMIT');
  }

  const { secret, prefix } = generateKeyMaterial();
  const keyHash = await hashKey(secret);
  const t = nowIso();
  const id = newId();

  const record: ApiKey = {
    id,
    name: input.name.trim(),
    keyPrefix: prefix,
    keyHash,
    scopes: input.scopes,
    status: 'active',
    createdBy,
    expiresAt: input.expiresAt,
    rateLimitPerMinute: input.rateLimitPerMinute ?? RATE_LIMIT_MAX,
    createdAt: t,
    updatedAt: t,
  };

  store.apiKeys.set(id, record);

  return { key: toPublic(record), secret };
}

export function listApiKeys(): ApiKeyPublic[] {
  processRotationExpiry();
  return [...store.apiKeys.values()]
    .map(toPublic)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getApiKey(id: string): ApiKeyPublic | undefined {
  processRotationExpiry();
  const key = store.apiKeys.get(id);
  return key ? toPublic(key) : undefined;
}

export async function validateApiKey(secret: string): Promise<ApiKey | null> {
  processRotationExpiry();

  if (!secret.startsWith(`${PREFIX_SEGMENT}_`)) {
    return null;
  }

  const prefix = secret.slice(0, PREFIX_SEGMENT.length + 9);
  const candidates = [...store.apiKeys.values()].filter((k) => k.keyPrefix === prefix);

  for (const candidate of candidates) {
    if (await verifyKey(secret, candidate.keyHash)) {
      if (!isKeyUsable(candidate)) {
        // Key matches but is expired or revoked — surface expiry specifically
        if (
          candidate.status !== 'revoked' &&
          candidate.expiresAt &&
          new Date(candidate.expiresAt).getTime() <= Date.now()
        ) {
          const err = new Error('api_key_expired') as Error & { code: string };
          err.code = 'API_KEY_EXPIRED';
          throw err;
        }
        return null;
      }
      candidate.lastUsedAt = nowIso();
      candidate.updatedAt = nowIso();
      return candidate;
    }
  }

  return null;
}

/**
 * Background job: permanently delete API keys that expired more than 30 days ago.
 * Safe to call on a daily cron schedule.
 */
export function cleanupExpiredApiKeys(): { deleted: number } {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  let deleted = 0;
  for (const [id, key] of store.apiKeys.entries()) {
    if (key.expiresAt && new Date(key.expiresAt).getTime() <= cutoff) {
      store.apiKeys.delete(id);
      deleted += 1;
    }
  }
  return { deleted };
}

export function hasScope(key: ApiKey, required: ApiKeyScope | ApiKeyScope[]): boolean {
  const needed = Array.isArray(required) ? required : [required];
  return needed.every((s) => key.scopes.includes(s));
}

/**
 * Rotate an API key: issue a new secret, mark the old key as rotating with overlap.
 */
export async function rotateApiKey(
  id: string,
  overlapMs = DEFAULT_ROTATION_OVERLAP_MS,
): Promise<ApiKeyCreateResult> {
  if (!Number.isInteger(overlapMs) || overlapMs <= 0) {
    throw new Error('INVALID_OVERLAP');
  }

  const existing = store.apiKeys.get(id);
  if (!existing) {
    throw new Error('NOT_FOUND');
  }
  if (existing.status === 'revoked') {
    throw new Error('ALREADY_REVOKED');
  }

  const overlapEnds = new Date(Date.now() + overlapMs).toISOString();
  existing.status = 'rotating';
  existing.rotationOverlapEndsAt = overlapEnds;
  existing.updatedAt = nowIso();

  const { secret, prefix } = generateKeyMaterial();
  const keyHash = await hashKey(secret);
  const t = nowIso();
  const newKeyId = newId();

  const record: ApiKey = {
    id: newKeyId,
    name: existing.name,
    keyPrefix: prefix,
    keyHash,
    scopes: [...existing.scopes],
    status: 'active',
    createdBy: existing.createdBy,
    expiresAt: existing.expiresAt,
    rateLimitPerMinute: existing.rateLimitPerMinute,
    rotatedFromId: existing.id,
    createdAt: t,
    updatedAt: t,
  };

  store.apiKeys.set(newKeyId, record);

  return { key: toPublic(record), secret };
}
