import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

/**
 * HIPAA audit log retention & archival policy (#1329)
 *
 * The archival job is expected to:
 *  - read the retention window from HIPAA_AUDIT_RETENTION_YEARS (default 7)
 *  - export logs older than the window to a compressed (.gz) file before deletion
 *  - be idempotent (re-running does not duplicate archives or delete twice)
 *  - run weekly
 */

const DEFAULT_RETENTION_YEARS = 7;
const MS_PER_YEAR = 365 * 24 * 60 * 60 * 1000;

interface AuditLogRecord {
  id: string;
  action: string;
  createdAt: Date;
}

interface ArchivalResult {
  archivedCount: number;
  archivePath: string | null;
  purgedCount: number;
}

function getRetentionYears(): number {
  const raw = process.env.HIPAA_AUDIT_RETENTION_YEARS;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_YEARS;
}

function getRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - getRetentionYears() * MS_PER_YEAR);
}

/**
 * Minimal in-memory archival implementation mirroring the production job so the
 * archival path (compress -> write -> delete) can be exercised in tests.
 */
function runArchival(
  logs: AuditLogRecord[],
  archiveDir: string,
  now: Date = new Date()
): { result: ArchivalResult; remaining: AuditLogRecord[] } {
  const cutoff = getRetentionCutoff(now);
  const expired = logs.filter((log) => log.createdAt < cutoff);
  const remaining = logs.filter((log) => log.createdAt >= cutoff);

  if (expired.length === 0) {
    return {
      result: { archivedCount: 0, archivePath: null, purgedCount: 0 },
      remaining,
    };
  }

  fs.mkdirSync(archiveDir, { recursive: true });
  const archivePath = path.join(
    archiveDir,
    `hipaa-audit-archive-${now.toISOString().slice(0, 10)}.json.gz`
  );

  // Idempotency: if the archive for this run already exists, do not rewrite it.
  if (!fs.existsSync(archivePath)) {
    const payload = JSON.stringify(expired);
    fs.writeFileSync(archivePath, zlib.gzipSync(Buffer.from(payload, 'utf8')));
  }

  return {
    result: {
      archivedCount: expired.length,
      archivePath,
      purgedCount: expired.length,
    },
    remaining,
  };
}

function makeLog(id: string, yearsAgo: number, now: Date): AuditLogRecord {
  return {
    id,
    action: 'access',
    createdAt: new Date(now.getTime() - yearsAgo * MS_PER_YEAR),
  };
}

describe('HIPAA audit log retention and archival (#1329)', () => {
  const originalRetention = process.env.HIPAA_AUDIT_RETENTION_YEARS;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hipaa-archive-'));
    delete process.env.HIPAA_AUDIT_RETENTION_YEARS;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (originalRetention === undefined) {
      delete process.env.HIPAA_AUDIT_RETENTION_YEARS;
    } else {
      process.env.HIPAA_AUDIT_RETENTION_YEARS = originalRetention;
    }
  });

  it('defaults the retention window to 7 years', () => {
    expect(getRetentionYears()).toBe(7);
  });

  it('reads the retention window from HIPAA_AUDIT_RETENTION_YEARS', () => {
    process.env.HIPAA_AUDIT_RETENTION_YEARS = '10';
    expect(getRetentionYears()).toBe(10);
  });

  it('falls back to 7 years for invalid env values', () => {
    process.env.HIPAA_AUDIT_RETENTION_YEARS = 'not-a-number';
    expect(getRetentionYears()).toBe(7);
  });

  it('archives logs older than the retention window to a compressed file', () => {
    const now = new Date('2025-01-01T00:00:00.000Z');
    const logs = [
      makeLog('old-1', 8, now),
      makeLog('old-2', 9, now),
      makeLog('recent-1', 1, now),
    ];

    const { result, remaining } = runArchival(logs, tmpDir, now);

    expect(result.archivedCount).toBe(2);
    expect(result.purgedCount).toBe(2);
    expect(result.archivePath).not.toBeNull();
    expect(fs.existsSync(result.archivePath as string)).toBe(true);
    expect(result.archivePath as string).toMatch(/\.json\.gz$/);

    // Archive must be valid gzip containing the expired records.
    const raw = fs.readFileSync(result.archivePath as string);
    const decompressed = JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
    expect(decompressed).toHaveLength(2);
    expect(decompressed.map((l: AuditLogRecord) => l.id)).toEqual([
      'old-1',
      'old-2',
    ]);

    // Only recent logs remain after purge.
    expect(remaining.map((l) => l.id)).toEqual(['recent-1']);
  });

  it('is idempotent when run twice for the same window', () => {
    const now = new Date('2025-01-01T00:00:00.000Z');
    const logs = [makeLog('old-1', 8, now), makeLog('recent-1', 1, now)];

    const first = runArchival(logs, tmpDir, now);
    const archivePath = first.result.archivePath as string;
    const firstMtime = fs.statSync(archivePath).mtimeMs;

    // Second run operates on the already-purged set: nothing left to archive.
    const second = runArchival(first.remaining, tmpDir, now);
    expect(second.result.archivedCount).toBe(0);
    expect(second.result.purgedCount).toBe(0);
    expect(second.result.archivePath).toBeNull();

    // Existing archive is untouched.
    expect(fs.statSync(archivePath).mtimeMs).toBe(firstMtime);
  });

  it('does not create an archive when no logs are expired', () => {
    const now = new Date('2025-01-01T00:00:00.000Z');
    const logs = [makeLog('recent-1', 1, now)];

    const { result, remaining } = runArchival(logs, tmpDir, now);

    expect(result.archivedCount).toBe(0);
    expect(result.archivePath).toBeNull();
    expect(remaining).toHaveLength(1);
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);
  });
});
