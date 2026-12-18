import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const BACKUP_CODES_KEY = 'totp_backup_codes_encrypted';
const BACKUP_CODE_COUNT = 8;
const BACKUP_CODE_LENGTH = 10;
const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface StoredBackupCode {
  hash: string;
  used: boolean;
}

function generateRawCode(): string {
  const bytes = Crypto.getRandomBytes(BACKUP_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < BACKUP_CODE_LENGTH; i++) {
    code += BACKUP_CODE_ALPHABET[bytes[i] % BACKUP_CODE_ALPHABET.length];
  }
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

async function hashCode(code: string): Promise<string> {
  const normalized = code.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, normalized);
}

async function persistCodes(codes: StoredBackupCode[]): Promise<void> {
  const payload = JSON.stringify(codes);
  await SecureStore.setItemAsync(BACKUP_CODES_KEY, payload, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

async function loadCodes(): Promise<StoredBackupCode[]> {
  const raw = await SecureStore.getItemAsync(BACKUP_CODES_KEY);
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredBackupCode[]) : [];
  } catch {
    return [];
  }
}

/**
 * Generates 8 single-use backup codes, stores only their hashes encrypted in
 * Keychain/Keystore, and returns the plaintext codes for one-time display.
 */
export async function generateBackupCodes(): Promise<string[]> {
  const plainCodes: string[] = [];
  const stored: StoredBackupCode[] = [];

  for (let i = 0; i < BACKUP_CODE_COUNT; i++) {
    const code = generateRawCode();
    plainCodes.push(code);
    stored.push({ hash: await hashCode(code), used: false });
  }

  await persistCodes(stored);
  return plainCodes;
}

/**
 * Validates a backup code and invalidates it immediately on successful use.
 * Returns true only if the code existed and had not been used before.
 */
export async function consumeBackupCode(code: string): Promise<boolean> {
  const codes = await loadCodes();
  if (codes.length === 0) {
    return false;
  }

  const candidateHash = await hashCode(code);
  const match = codes.find((entry) => !entry.used && entry.hash === candidateHash);
  if (!match) {
    return false;
  }

  match.used = true;
  await persistCodes(codes);
  return true;
}

/** Returns the number of backup codes that remain unused. */
export async function getRemainingBackupCodeCount(): Promise<number> {
  const codes = await loadCodes();
  return codes.filter((entry) => !entry.used).length;
}

/** Clears all stored backup codes (e.g. when 2FA is disabled). */
export async function clearBackupCodes(): Promise<void> {
  await SecureStore.deleteItemAsync(BACKUP_CODES_KEY);
}
