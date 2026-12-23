// Environment type
type Environment = 'development' | 'staging' | 'production';

function getExpoVersion(): string {
  try {
    const Constants = require('expo-constants') as {
      expoConfig?: { version?: string };
    };
    return Constants.expoConfig?.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

// Determine current environment
const ENV: Environment = (process.env.APP_ENV as Environment) || 'development';

// Environment-specific API URLs
const API_URLS: Record<Environment, string> = {
  development: 'http://localhost:3000/api',
  staging: 'https://staging.petchain.app/api',
  production: 'https://api.petchain.app/api',
};

// App constants
const CONSTANTS = {
  TIMEOUT_MS: 10000, // 10 seconds
  MAX_RETRY_ATTEMPTS: 3,
  MAX_IMAGE_SIZE_MB: 5,
  PAGINATION_LIMIT: 20,
  TOKEN_EXPIRY_DAYS: 7,
} as const;

// Calendar-sync conflict policy for appointments (#1034)
// Controls how two-way calendar synchronization resolves conflicts between
// device-calendar events and PetChain appointments.
type CalendarSyncConflictPolicy = 'device-wins' | 'app-wins' | 'newest-wins' | 'manual';

const CALENDAR_SYNC = {
  // When a conflict is detected, preserve both timestamps and require an
  // explicit resolution unless a deterministic policy is configured.
  conflictPolicy:
    (process.env.CALENDAR_SYNC_CONFLICT_POLICY as CalendarSyncConflictPolicy) || 'manual',
  // Persist external event IDs and source ownership so imports/exports are
  // idempotent and retries do not duplicate events.
  persistExternalEventIds: true,
  trackSourceOwnership: true,
  // Idempotency window (ms) used to dedupe retried sync operations.
  idempotencyWindowMs: Number(process.env.CALENDAR_SYNC_IDEMPOTENCY_WINDOW_MS) || 300000,
  // Sync recurring events and honor device timezone changes.
  syncRecurringEvents: true,
  respectTimezoneChanges: true,
  // Revoked calendar permissions pause sync until re-granted.
  pauseOnRevokedPermission: true,
} as const;

// Support-bundle redaction policy (#1089)
// Support exports must never leak authorization headers, account identifiers,
// or full endpoint URLs. Only allowlisted diagnostic keys survive redaction,
// and the serialized bundle is bounded to keep exports small and safe.
type SupportBundleRedactionPolicy = {
  // Keys that are always dropped, matched case-insensitively at any depth.
  forbiddenKeys: readonly string[];
  // Substrings that, when found in a string value, cause the value to be
  // replaced with a redaction placeholder.
  forbiddenValuePatterns: readonly string[];
  // Maximum serialized bundle size in bytes; oversized bundles are truncated.
  maxBundleBytes: number;
  // Placeholder written in place of redacted values.
  redactionPlaceholder: string;
};

const SUPPORT_BUNDLE_REDACTION: SupportBundleRedactionPolicy = {
  forbiddenKeys: [
    'authorization',
    'auth',
    'token',
    'accessToken',
    'refreshToken',
    'jwt',
    'secret',
    'password',
    'apiKey',
    'cookie',
    'set-cookie',
    'email',
    'phone',
    'accountId',
    'userId',
    'ownerId',
    'deviceId',
    'url',
    'endpoint',
    'baseUrl',
  ],
  forbiddenValuePatterns: ['bearer ', 'authorization:', 'https://', 'http://', '@'],
  maxBundleBytes: Number(process.env.SUPPORT_BUNDLE_MAX_BYTES) || 262144, // 256 KB
  redactionPlaceholder: '[REDACTED]',
};

// Resumable attachment upload policy (#1478)
// Large medical document uploads (X-ray, ultrasound) use a chunked protocol
// with server-side chunk tracking so interrupted uploads resume from the last
// successfully received chunk instead of restarting at byte 0.
type AttachmentUploadResumePolicy = {
  // Size of each upload chunk in bytes.
  chunkSizeBytes: number;
  // Maximum attachment size accepted for resumable uploads (bytes).
  maxFileSizeBytes: number;
  // Abandoned uploads older than this are cleaned up server-side.
  abandonedUploadTtlMs: number;
  // Interval between automatic resume attempts after connectivity returns.
  resumeRetryIntervalMs: number;
  // Maximum number of automatic resume attempts before surfacing an error.
  maxResumeAttempts: number;
};

const ATTACHMENT_UPLOAD_RESUME: AttachmentUploadResumePolicy = {
  chunkSizeBytes: Number(process.env.UPLOAD_CHUNK_SIZE_BYTES) || 5 * 1024 * 1024, // 5 MB
  maxFileSizeBytes: Number(process.env.UPLOAD_MAX_FILE_SIZE_BYTES) || 100 * 1024 * 1024, // 100 MB
  abandonedUploadTtlMs: Number(process.env.UPLOAD_ABANDONED_TTL_MS) || 24 * 60 * 60 * 1000, // 24 hours
  resumeRetryIntervalMs: Number(process.env.UPLOAD_RESUME_RETRY_INTERVAL_MS) || 5000,
  maxResumeAttempts: Number(process.env.UPLOAD_MAX_RESUME_ATTEMPTS) || 5,
};

// Payment idempotency key cleanup policy (#1323)
// Controls how often stale idempotency keys are purged and how long keys
// remain valid before being considered stale.
const PAYMENT_IDEMPOTENCY_CLEANUP = {
  // Interval (ms) between cleanup runs. Defaults to 1 hour.
  intervalMs: Number(process.env.PAYMENT_IDEMPOTENCY_CLEANUP_INTERVAL_MS) || 3600000,
  // TTL (ms) after which an idempotency key is considered stale. Defaults to 24 hours.
  ttlMs: Number(process.env.PAYMENT_IDEMPOTENCY_TTL_MS) || 86400000,
} as const;

// Typed config object
const config = {
  env: ENV,
  isDev: ENV === 'development',
  isStaging: ENV === 'staging',
  isProd: ENV === 'production',

  api: {
    baseUrl: process.env.API_BASE_URL || API_URLS[ENV],
    timeout: CONSTANTS.TIMEOUT_MS,
    maxRetries: CONSTANTS.MAX_RETRY_ATTEMPTS,
  },

  database: {
    url: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/petchain',
    // Read replica used for read-only queries when the primary is unreachable (#1352)
    replicaUrl: process.env.DATABASE_REPLICA_URL || '',
    poolSize: Number(process.env.DB_POOL_SIZE) || 20,
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT) || 30000,
    // Interval for re-checking primary health while failed over (#1352)
    primaryHealthRecheckMs: Number(process.env.DB_PRIMARY_RECHECK_MS) || 30000,
  },

  elasticsearch: {
    url: process.env.ELASTICSEARCH_URL?.trim() || null,
  },

  app: {
    name: process.env.APP_NAME || 'PetChain',
    version: getExpoVersion(),
    maxImageSizeMB: CONSTANTS.MAX_IMAGE_SIZE_MB,
    paginationLimit: CONSTANTS.PAGINATION_LIMIT,
    tokenExpiryDays: CONSTANTS.TOKEN_EXPIRY_DAYS,
    jwtSecret: process.env.JWT_SECRET || 'petchain-dev-secret-key-change-in-prod',
  },

  calendarSync: CALENDAR_SYNC,

  supportBundle: SUPPORT_BUNDLE_REDACTION,

  attachmentUploadResume: ATTACHMENT_UPLOAD_RESUME,
  paymentIdempotencyCleanup: PAYMENT_IDEMPOTENCY_CLEANUP,
} as const;

export type AppConfig = typeof config;
export type {
  CalendarSyncConflictPolicy,
  SupportBundleRedactionPolicy,
  AttachmentUploadResumePolicy,
};
export default config;
