import http from 'http';

import { createApp, setReadiness } from './app';
import { checkDatabaseConnection, pool, replicaPool, runMigrations } from '../config/database';
import { getRedisClient } from '../config/redis';
import apiKeyService from '../services/apiKeyService';
import { startDataRetentionJob } from '../services/dataRetentionService';
import { startSubscriptionReconciliationJob } from '../services/subscriptionReconciliationService';
import { startReferralMaintenanceJob } from '../services/referralService';
import { startReceiptCheckJob, startScheduledProcessor } from '../services/pushService';
import reconciliationService from '../services/reconciliationService';
import { ensureIndices } from '../services/searchService';
import { startPaymentIdempotencyCleanupJob } from '../services/stellarPaymentService';
import logger from '../utils/logger';

const PORT = Number(process.env.PORT) || 3000;
// In-flight HTTP requests get this long to finish before their connections are force-closed.
const HTTP_DRAIN_TIMEOUT_MS = 30_000;

let isShuttingDown = false;
const backgroundTimers: NodeJS.Timeout[] = [];

function stopBackgroundTasks(): void {
  for (const timer of backgroundTimers) clearInterval(timer);
  backgroundTimers.length = 0;
  reconciliationService.stopScheduler();
}

function closeHttpServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function shutdown(signal: NodeJS.Signals, server: http.Server): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.warn(`Received ${signal} — starting graceful shutdown`);
  // Fail the readiness probe first so the load balancer stops routing traffic here.
  setReadiness(false);
  stopBackgroundTasks();

  let exitCode = 0;

  // 1. Stop accepting new connections and wait up to 30s for in-flight requests.
  const drainTimer = setTimeout(() => {
    logger.error('HTTP drain timed out — force-closing remaining connections', {
      timeoutMs: HTTP_DRAIN_TIMEOUT_MS,
    });
    server.closeAllConnections();
  }, HTTP_DRAIN_TIMEOUT_MS);

  try {
    await closeHttpServer(server);
    logger.info('HTTP server closed — all requests drained');
  } catch (err) {
    exitCode = 1;
    logger.error('Error while closing server', { error: (err as Error).message });
  } finally {
    clearTimeout(drainTimer);
  }

  // 2. No request can issue queries anymore, so the PostgreSQL pools can be closed.
  try {
    await pool.end();
    if (replicaPool) await replicaPool.end();
    logger.info('Database pools closed');
  } catch (err) {
    exitCode = 1;
    logger.error('Error closing database pool', { error: (err as Error).message });
  }

  // 3. QUIT is queued behind pending commands, so they flush before the connection closes.
  try {
    await getRedisClient().quit();
    logger.info('Redis connection closed');
  } catch (err) {
    exitCode = 1;
    logger.error('Error closing Redis', { error: (err as Error).message });
  }

  logger.info('Graceful shutdown complete', { exitCode });
  process.exit(exitCode);
}

async function start(): Promise<void> {
  await checkDatabaseConnection();
  logger.info('[server] Database connection verified.');

  await runMigrations();

  // Per-API-key rate limits are counted in Redis, separate from IP-based limits.
  apiKeyService.setRateLimitRedis(getRedisClient());

  const app = createApp();
  const server = http.createServer(app);

  process.on('SIGTERM', () => void shutdown('SIGTERM', server));
  process.on('SIGINT', () => void shutdown('SIGINT', server));

  server.listen(PORT, () => {
    logger.info(`PetChain REST API listening on http://localhost:${PORT}/api`);
    logger.info(`Health:  http://localhost:${PORT}/api/health`);
    logger.info(`Ready:   http://localhost:${PORT}/api/ready`);
    logger.info(`Admin:   http://localhost:${PORT}/admin/api-keys.html`);

    const rotationInterval = setInterval(
      () => apiKeyService.processRotationExpiry(),
      60_000,
    ) as unknown as NodeJS.Timeout;
    rotationInterval.unref();
    backgroundTimers.push(rotationInterval);

    const idempotencyCleanupInterval = startPaymentIdempotencyCleanupJob();
    idempotencyCleanupInterval.unref();
    backgroundTimers.push(idempotencyCleanupInterval);

    const receiptCheckInterval = startReceiptCheckJob();
    receiptCheckInterval.unref();
    backgroundTimers.push(receiptCheckInterval);

    const scheduledProcessor = startScheduledProcessor();
    scheduledProcessor.unref();
    backgroundTimers.push(scheduledProcessor);

    // Inactive-account retention policy (#1400); runs only when DATA_RETENTION_ENABLED=true.
    const retentionJob = startDataRetentionJob();
    retentionJob?.unref();
    if (retentionJob) backgroundTimers.push(retentionJob);

    // Daily store-subscription reconciliation (#1437).
    startSubscriptionReconciliationJob().unref();

    // Referral conversions after the qualifying period and credit expiry (12 months).
    startReferralMaintenanceJob().unref();

    if (process.send) process.send('ready');
  });
}

start().catch((err) => {
  logger.error('[server] Startup failed:', err);
  process.exit(1);
});
