import * as Sentry from '@sentry/react-native';

/**
 * Validated runtime configuration schema.
 *
 * Sentry DSN is required in production so the app cannot start silently
 * without crash reporting. In non-production environments it is optional.
 */
export interface AppConfig {
  sentryDsn: string;
  environment: string;
  isProduction: boolean;
}

const CONFIG_SCHEMA = {
  sentryDsn: {
    required: true,
    validate: (value: unknown): value is string =>
      typeof value === 'string' && value.trim().length > 0,
  },
  environment: {
    required: false,
    default: 'development',
    validate: (value: unknown): value is string =>
      typeof value === 'string' && value.trim().length > 0,
  },
} as const;

function readEnv(key: string): string | undefined {
  // React Native / Expo expose env vars via process.env at build time.
  const env = (typeof process !== 'undefined' ? process.env : undefined) as
    | Record<string, string | undefined>
    | undefined;
  return env?.[key];
}

function validateConfig(): AppConfig {
  const isProduction = readEnv('NODE_ENV') === 'production';
  const rawDsn = readEnv('SENTRY_DSN');
  const rawEnvironment = readEnv('SENTRY_ENVIRONMENT') ?? readEnv('NODE_ENV');

  const sentryDsn = rawDsn?.trim() ?? '';
  if (CONFIG_SCHEMA.sentryDsn.required && isProduction && !CONFIG_SCHEMA.sentryDsn.validate(sentryDsn)) {
    throw new Error(
      'Invalid configuration: SENTRY_DSN is required in production. ' +
        'Set SENTRY_DSN before starting the app.'
    );
  }

  const environment =
    rawEnvironment && CONFIG_SCHEMA.environment.validate(rawEnvironment)
      ? rawEnvironment.trim()
      : CONFIG_SCHEMA.environment.default;

  return {
    sentryDsn,
    environment,
    isProduction,
  };
}

export const CONFIG: AppConfig = validateConfig();

/**
 * Initialize Sentry using the validated DSN from CONFIG_SCHEMA.
 * Safe to call multiple times; Sentry ignores duplicate init calls.
 */
export function initSentry(): void {
  if (!CONFIG.sentryDsn) {
    return;
  }

  Sentry.init({
    dsn: CONFIG.sentryDsn,
    environment: CONFIG.environment,
    enabled: true,
    tracesSampleRate: CONFIG.isProduction ? 0.2 : 1.0,
  });
}

export default CONFIG;
