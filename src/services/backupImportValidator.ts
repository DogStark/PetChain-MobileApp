import { restoreBackupSnapshot, type BackupSnapshot } from './backupService';
import { encryptionService, type EncryptedPayload } from './encryptionService';
import { getItem, setItem } from './localDB';

/** Magic marker every encrypted backup file must start with. */
export const BACKUP_MAGIC = 'PCBK1';
const SEEN_NONCES_KEY = '@backup_import_seen_nonces';
const MAX_SEEN_NONCES = 200;

export interface EncryptedBackupFile extends EncryptedPayload {
  magic: typeof BACKUP_MAGIC;
}

export class BackupImportError extends Error {
  constructor(
    public readonly code: 'FORMAT' | 'MAGIC' | 'AUTH' | 'REPLAY' | 'DECRYPT' | 'SCHEMA',
    message: string,
  ) {
    super(message);
    this.name = 'BackupImportError';
  }
}

const HEX = /^[0-9a-f]+$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Wraps an encrypted payload in the backup envelope (magic marker + payload fields). */
export function wrapEncryptedBackup(payload: EncryptedPayload): string {
  return JSON.stringify({ magic: BACKUP_MAGIC, ...payload });
}

/** Constant-time string comparison. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Checks magic bytes and envelope structure. Does not touch key material. */
export function parseBackupEnvelope(raw: string): EncryptedBackupFile {
  if (typeof raw !== 'string' || !raw.trimStart().startsWith('{')) {
    throw new BackupImportError('MAGIC', 'File is not an encrypted PetChain backup');
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BackupImportError('FORMAT', 'Backup file is corrupted or not valid JSON');
  }
  if (parsed.magic !== BACKUP_MAGIC) {
    throw new BackupImportError('MAGIC', 'File is not an encrypted PetChain backup');
  }
  const { ciphertext, iv, tag, keyVersion, algorithm } = parsed;
  if (
    typeof ciphertext !== 'string' ||
    !ciphertext ||
    !BASE64.test(ciphertext) ||
    typeof iv !== 'string' ||
    iv.length !== 24 ||
    !HEX.test(iv) ||
    typeof tag !== 'string' ||
    tag.length !== 64 ||
    !HEX.test(tag) ||
    typeof keyVersion !== 'number' ||
    !Number.isInteger(keyVersion) ||
    keyVersion < 1 ||
    algorithm !== 'AES-256-GCM'
  ) {
    throw new BackupImportError('FORMAT', 'Backup encryption envelope is malformed');
  }
  return { magic: BACKUP_MAGIC, ciphertext, iv, tag, keyVersion, algorithm };
}

async function readSeenNonces(): Promise<string[]> {
  try {
    const raw = await getItem(SEEN_NONCES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * Validates and decrypts an encrypted backup. Nothing is written to app storage
 * until envelope, HMAC, replay and schema checks all pass (all-or-nothing).
 * Verify-then-decrypt: HMAC is checked here (constant time, via the key held by
 * encryptionService) before decryptRecord runs.
 */
export async function validateAndDecryptBackup(raw: string): Promise<BackupSnapshot> {
  const envelope = parseBackupEnvelope(raw);

  const seen = await readSeenNonces();
  if (seen.includes(envelope.iv)) {
    throw new BackupImportError('REPLAY', 'This backup file has already been imported');
  }

  const expectedTag = await encryptionService.computeTag(envelope);
  if (!constantTimeEqual(expectedTag, envelope.tag.toLowerCase())) {
    throw new BackupImportError('AUTH', 'Backup failed integrity check and was not imported');
  }

  let snapshot: BackupSnapshot;
  try {
    const { magic: _magic, ...payload } = envelope;
    snapshot = await encryptionService.decryptRecord<BackupSnapshot>(payload);
  } catch {
    throw new BackupImportError('DECRYPT', 'Backup could not be decrypted');
  }
  if (!snapshot || snapshot.version !== 1 || typeof snapshot !== 'object') {
    throw new BackupImportError('SCHEMA', 'Backup contents are not a supported snapshot');
  }
  return snapshot;
}

/** Full import: validate, then restore, then record the nonce to block replays. */
export async function importEncryptedBackup(raw: string): Promise<void> {
  const snapshot = await validateAndDecryptBackup(raw);
  await restoreBackupSnapshot(snapshot);
  const { iv } = parseBackupEnvelope(raw);
  const seen = await readSeenNonces();
  await setItem(SEEN_NONCES_KEY, JSON.stringify([...seen, iv].slice(-MAX_SEEN_NONCES)));
}
