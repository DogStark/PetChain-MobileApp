import crashReporting from '../services/crashReporting';

declare const __DEV__: boolean;

type ErrorContext = {
  service?: string;
  screen?: string;
  action?: string;
  userId?: string;
  status?: number;
  [key: string]: unknown;
};

type LoggedError = {
  message: string;
  stack?: string;
  context?: ErrorContext;
  timestamp: number;
};

const errorFrequency = new Map<string, number>();

const isDev = typeof __DEV__ !== 'undefined' ? __DEV__ : true;

const SENSITIVE_KEY_PATTERN = /(password|passwd|secret|token|authorization|auth|api[-_]?key|credential|cookie|session|private[-_]?key|signature)/i;

function sanitizeParams(params?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!params) {
    return undefined;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else if (value !== null && typeof value === 'object') {
      sanitized[key] = '[object]';
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function addNavigationBreadcrumb(
  screenName: string,
  data?: { petId?: string; userId?: string }
): void {
  crashReporting.addBreadcrumb({
    category: 'navigation',
    message: screenName,
    data: {
      petId: data?.petId,
      userId: data?.userId,
    },
  });
}

export function addServiceBreadcrumb(
  endpoint: string,
  params?: Record<string, unknown>
): void {
  crashReporting.addBreadcrumb({
    category: 'service',
    message: endpoint,
    data: {
      endpoint,
      params: sanitizeParams(params),
    },
  });
}

export function logError(error: Error, context?: ErrorContext): void {
  const key = error.message;

  // Track frequency
  const count = errorFrequency.get(key) || 0;
  const newCount = count + 1;
  errorFrequency.set(key, newCount);

  const log: LoggedError = {
    message: error.message,
    stack: error.stack,
    context,
    timestamp: Date.now(),
  };

  // Dev logging
  if (isDev) {
    console.error('🚨 Error Logged:', log);
  }

  // Send to external service (mock for now)
  sendToService(log, newCount);
}

function sendToService(log: LoggedError, frequency: number): void {
  crashReporting.captureException(Object.assign(new Error(log.message), { stack: log.stack }), {
    ...(log.context ?? {}),
    frequency,
  });
}
