/**
 * backup.ts — Daily PostgreSQL + file backup to S3
 *
 * Environment variables:
 *   DATABASE_URL          — PostgreSQL connection string
 *   BACKUP_S3_BUCKET      — S3 bucket for backups
 *   BACKUP_S3_PREFIX      — Key prefix (default: 'backups')
 *   BACKUP_S3_REGION      — AWS region (default: 'us-east-1')
 *   AWS_ACCESS_KEY_ID     — AWS credentials (or use IAM role)
 *   AWS_SECRET_ACCESS_KEY — AWS credentials
 *   BACKUP_RETENTION_DAYS — Days to retain backups (default: 30)
 *   BACKUP_FILES_DIR      — Local user-files directory to back up incrementally
 *   PAGERDUTY_ROUTING_KEY — PagerDuty Events API v2 routing key for alerts
 *   BACKUP_TEMP_DIR       — Temp directory for dump files (default: /tmp)
 *   HIPAA_AUDIT_RETENTION_YEARS — Years to retain HIPAA audit logs (default: 7)
 */

import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { createReadStream, createWriteStream, statSync } from 'fs';
import { unlink, readdir, stat } from 'fs/promises';
import https from 'https';
import path from 'path';
import { promisify } from 'util';
import { createGzip } from 'zlib';

import logger from '../utils/logger';

const execFileAsync = promisify(execFile);

// ─── Configuration ────────────────────────────────────────────────────────────

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/petchain';
const S3_BUCKET = process.env.BACKUP_S3_BUCKET || '';
const S3_PREFIX = (process.env.BACKUP_S3_PREFIX || 'backups').replace(/\/$/, '');
const S3_REGION = process.env.BACKUP_S3_REGION || 'us-east-1';
const RETENTION_DAYS = Number(process.env.BACKUP_RETENTION_DAYS) || 30;
const FILES_DIR = process.env.BACKUP_FILES_DIR || '';
const TEMP_DIR = process.env.BACKUP_TEMP_DIR || '/tmp';
const PAGERDUTY_KEY = process.env.PAGERDUTY_ROUTING_KEY || '';
const HIPAA_AUDIT_RETENTION_YEARS = Number(process.env.HIPAA_AUDIT_RETENTION_YEARS) || 7;
const HIPAA_AUDIT_ARCHIVE_PREFIX = `${S3_PREFIX}/hipaa-audit-archive`;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface BackupResult {
  timestamp: string;
  dbKey: string;
  dbChecksum: string;
  dbSizeBytes: number;
  filesBackedUp: number;
  verified: boolean;
}

export interface AuditArchivalResult {
  cutoffDate: string;
  archiveKey: string;
  archivedCount: number;
  purgedCount: number;
  skipped: boolean;
}

// ─── S3 client (dynamic require — @aws-sdk/client-s3 optional peer dep) ──────

interface S3Client {
  send(cmd: unknown): Promise<unknown>;
}

interface S3GetObjectOutput {
  Body?: { transformToByteArray(): Promise<Uint8Array> };
}

function getS3Client(): S3Client {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { S3Client: Client } = require('@aws-sdk/client-s3') as {
    S3Client: new (cfg: object) => S3Client;
  };
  return new Client({ region: S3_REGION });
}

async function s3PutObject(
  key: string,
  body: Buffer,
  contentType = 'application/octet-stream',
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PutObjectCommand } = require('@aws-sdk/client-s3') as {
    PutObjectCommand: new (input: object) => unknown;
  };
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
  );
}

async function s3GetObject(key: string): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { GetObjectCommand } = require('@aws-sdk/client-s3') as {
    GetObjectCommand: new (input: object) => unknown;
  };
  const client = getS3Client();
  const resp = (await client.send(
    new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }),
  )) as S3GetObjectOutput;
  if (!resp.Body) throw new Error(`Empty S3 response for key: ${key}`);
  const bytes = await resp.Body.transformToByteArray();
  return Buffer.from(bytes);
}

async function s3ListObjects(prefix: string): Promise<Array<{ Key: string; LastModified: Date }>> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ListObjectsV2Command } = require('@aws-sdk/client-s3') as {
    ListObjectsV2Command: new (input: object) => unknown;
  };
  const client = getS3Client();
  const resp = (await client.send(
    new ListObjectsV2Command({ Bucket: S3_BUCKET, Prefix: prefix }),
  )) as {
    Contents?: Array<{ Key: string; LastModified: Date }>;
  };
  return resp.Contents ?? [];
}

async function s3DeleteObject(key: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3') as {
    DeleteObjectCommand: new (input: object) => unknown;
  };
  const client = getS3Client();
  await client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
}

// ─── Checksum ─────────────────────────────────────────────────────────────────

export function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(filePath)
      .on('error', reject)
      .pipe(hash)
      .on('error', reject)
      .on('finish', () => resolve(hash.digest('hex')));
  });
}

export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

// ─── PostgreSQL dump ──────────────────────────────────────────────────────────

export async function dumpDatabase(outPath: string): Promise<void> {
  const url = new URL(DATABASE_URL);
  const env = {
    ...process.env,
    PGPASSWORD: url.password,
  };

  await execFileAsync(
    'pg_dump',
    [
      '--format=custom',
      '--compress=9',
      `--host=${url.hostname}`,
      `--port=${url.port || '5432'}`,
      `--username=${url.username}`,
      `--dbname=${url.pathname.slice(1)}`,
      `--file=${outPath}`,
    ],
    { env },
  );
}

// ─── Compress file ────────────────────────────────────────────────────────────

export function gzipFile(src: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = createReadStream(src);
    const output = createWriteStream(dest);
    const gz = createGzip({ level: 9 });
    input.on('error', reject);
    output.on('error', reject);
    output.on('finish', resolve);
    input.pipe(gz).pipe(output);
  });
}

// ─── HIPAA audit log retention & archival ─────────────────────────────────────

/**
 * Returns the retention cutoff date for HIPAA audit logs. Logs older than this
 * date are eligible for archival to cold storage and subsequent purge.
 */
export function getAuditRetentionCutoff(now: Date = new Date()): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - HIPAA_AUDIT_RETENTION_YEARS);
  return cutoff;
}

/**
 * Archives HIPAA audit logs older than the retention window to a compressed
 * (gzip) JSON file in S3, then purges them from the primary table.
 *
 * Idempotent: the archive key is derived from the cutoff date, so re-running
 * the job for the same window overwrites the same object and only purges rows
 * that still exist. If no rows are eligible, nothing is uploaded or deleted.
 */
export async function archiveAndPurgeAuditLogs(
  now: Date = new Date(),
): Promise<AuditArchivalResult> {
  const cutoff = getAuditRetentionCutoff(now);
  const cutoffDate = cutoff.toISOString();
  const archiveKey = `${HIPAA_AUDIT_ARCHIVE_PREFIX}/audit-logs-${cutoffDate.slice(0, 10)}.json.gz`;

  const url = new URL(DATABASE_URL);
  const env = { ...process.env, PGPASSWORD: url.password };
  const psqlArgs = [
    `--host=${url.hostname}`,
    `--port=${url.port || '5432'}`,
    `--username=${url.username}`,
    `--dbname=${url.pathname.slice(1)}`,
    '--no-psqlrc',
    '--tuples-only',
    '--no-align',
  ];

  // 1. Export eligible rows as JSON.
  const { stdout: exported } = await execFileAsync(
    'psql',
    [
      ...psqlArgs,
      '-c',
      `SELECT COALESCE(json_agg(t), '[]'::json) FROM audit_logs t WHERE created_at < '${cutoffDate}'::timestamptz`,
    ],
    { env },
  );

  const rows = JSON.parse(exported.trim() || '[]') as unknown[];
  if (rows.length === 0) {
    logger.info(`[hipaa-audit] No audit logs older than ${cutoffDate}; skipping archival.`);
    return { cutoffDate, archiveKey, archivedCount: 0, purgedCount: 0, skipped: true };
  }

  // 2. Compress and upload to cold storage before deletion.
  const tmpJson = path.join(TEMP_DIR, `hipaa-audit-${Date.now()}.json`);
  const tmpGz = `${tmpJson}.gz`;
  try {
    await import('fs/promises').then((fs) => fs.writeFile(tmpJson, exported.trim(), 'utf8'));
    await gzipFile(tmpJson, tmpGz);
    const compressed = await import('fs/promises').then((fs) => fs.readFile(tmpGz));
    await s3PutObject(archiveKey, compressed, 'application/gzip');
  } finally {
    await unlink(tmpJson).catch(() => undefined);
    await unlink(tmpGz).catch(() => undefined);
  }

  // 3. Purge archived rows from the primary table.
  const { stdout: purgedOut } = await execFileAsync(
    'psql',
    [
      ...psqlArgs,
      '-c',
      `DELETE FROM audit_logs WHERE created_at < '${cutoffDate}'::timestamptz RETURNING id`,
    ],
    { env },
  );
  const purgedCount = purgedOut.trim() ? purgedOut.trim().split('\n').length : 0;

  logger.info(
    `[hipaa-audit] Archived ${rows.length} audit logs to ${archiveKey} and purged ${purgedCount} rows.`,
  );

  return { cutoffDate, archiveKey, archivedCount: rows.length, purgedCount, skipped: false };
}

/**
 * Weekly scheduler for the HIPAA audit archival job. Runs immediately on start
 * and then every 7 days. Returns a stop function for graceful shutdown.
 */
export function scheduleWeeklyAuditArchival(
  intervalMs: number = 7 * 24 * 60 * 60 * 1000,
): () => void {
  const run = () => {
    archiveAndPurgeAuditLogs().catch((err) => {
      logger.error('[hipaa-audit] Archival job failed:', err);
    });
  };
  run();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

// ─── Incremental file backup ──────────────────────────────────────────────────

async function listLocalFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...(await listLocalFiles(full)));
    } else {
      files.push(full);
    }
  }
  return files;
}

export async function backupFiles(filesDir: string, s3Prefix: string): Promise<number> {
  if (!filesDir) return 0;

  let count = 0;
  const files = await listLocalFiles(filesDir);

  for (const filePath of files) {
    const relKey = path.relative(filesDir, filePath).replace(/\\/g, '/');
    const s3Key = `${s3Prefix}/${relKey}`;
    const localChecksum = await sha256File(filePath);

    // Check if S3 already has this version via checksum metadata
    let remoteChecksum = '';
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { HeadObjectCommand } = require('@aws-sdk/client-s3') as {
        HeadObjectCommand: new (input: object) => unknown;
      };
      const client = getS3Client();
      const head = (await client.send(
        new HeadObjectCommand({ Bucket: S3_BUCKET, Key: s3Key }),
      )) as {
        Metadata?: Record<string, string>;
      };
      remoteChecksum = head.Metadata?.['sha256'] ?? '';
    } catch {
      // Object doesn't exist yet — upload it
    }

    if (remoteChecksum === localChecksum) continue; // unchanged

    const fileBuffer = await import('fs/promises').then((fs) => fs.readFile(filePath));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PutObjectCommand } = require('@aws-sdk/client-s3') as {
      PutObjectCommand: new (input: object) => unknown;
    };
    const client = getS3Client();
    await client.send(
      new PutObjectCommand({
        Bucket: S3_BUCKET,
        Key: s3Key,
        Body: fileBuffer,
        ContentType: 'application/octet-stream',
        Metadata: { sha256: localChecksum },
      }),
    );
    count += 1;
  }

  return count;
}

// ─── Retention cleanup ────────────────────────────────────────────────────────

export async function pruneOldBackups(prefix: string, retentionDays: number): Promise<number> {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const objects = await s3ListObjects(prefix);
  let deleted = 0;
  for (const obj of objects) {
    if (obj.LastModified.getTime() < cutoff) {
      await s3DeleteObject(obj.Key);
      deleted += 1;
    }
  }
  return deleted;
}

// ─── Verification ─────────────────────────────────────────────────────────────

export async function verifyBackup(key: string, expectedChecksum: string): Promise<boolean> {
  const buf = await s3GetObject(key);
  return sha256Buffer(buf) === expectedChecksum;
}

// ─── Alerting ─────────────────────────────────────────────────────────────────

function sendPagerDutyAlert(summary: string, severity: 'error' | 'warning' = 'error'): void {
  if (!PAGERDUTY_KEY) return;
  const payload = JSON.stringify({
    routing_key: PAGERDUTY_KEY,
    event_action: 'trigger',
    payload: {
      summary,
      severity,
      source: 'petchain-backup',
    },
  });
  const req = https.request(
    {
      hostname: 'events.pagerduty.com',
      path: '/v2/enqueue',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    },
    (res) => {
      res.resume();
    },
  );
  req.on('error', (err) => logger.error('[backup] PagerDuty alert failed:', err));
  req.write(payload);
  req.end();
}

// ─── Main backup flow ─────────────────────────────────────────────────────────

export async function runBackup(): Promise<BackupResult> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpPath = path.join(TEMP_DIR, `petchain-${timestamp}.dump`);
  const gzPath = `${dumpPath}.gz`;
  const dbKey = `${S3_PREFIX}/db/petchain-${timestamp}.dump.gz`;

  try {
    await dumpDatabase(dumpPath);
    await gzipFile(dumpPath, gzPath);

    const compressed = await import('fs/promises').then((fs) => fs.readFile(gzPath));
    const dbChecksum = sha256Buffer(compressed);
    const dbSizeBytes = statSync(gzPath).size;

    await s3PutObject(dbKey, compressed, 'application/gzip');

    const verified = await verifyBackup(dbKey, dbChecksum);
    if (!verified) {
      throw new Error(`Backup verification failed for ${dbKey}`);
    }

    const filesBackedUp = await backupFiles(FILES_DIR, `${S3_PREFIX}/files`);
    await pruneOldBackups(`${S3_PREFIX}/db`, RETENTION_DAYS);

    return {
      timestamp,
      dbKey,
      dbChecksum,
      dbSizeBytes,
      filesBackedUp,
      verified,
    };
  } catch (err) {
    sendPagerDutyAlert(`PetChain backup failed: ${(err as Error).message}`);
    throw err;
  } finally {
    await unlink(dumpPath).catch(() => undefined);
    await unlink(gzPath).catch(() => undefined);
  }
}

// ─── CLI entrypoint ───────────────────────────────────────────────────────────

if (require.main === module) {
  runBackup()
    .then((result) => {
      logger.info('[backup] Completed:', result);
      process.exit(0);
    })
    .catch((err) => {
      logger.error('[backup] Failed:', err);
      process.exit(1);
    });
}
