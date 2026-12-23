const secureStore: Record<string, string> = {};
const kv: Record<string, string> = {};

jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn((k: string, v: string) => {
    secureStore[k] = v;
    return Promise.resolve();
  }),
  getItemAsync: jest.fn((k: string) => Promise.resolve(secureStore[k] ?? null)),
  deleteItemAsync: jest.fn(),
}));
jest.mock('../localDB', () => ({
  getItem: jest.fn((k: string) => Promise.resolve(kv[k] ?? null)),
  setItem: jest.fn((k: string, v: string) => {
    kv[k] = v;
    return Promise.resolve();
  }),
}));
const restore = jest.fn().mockResolvedValue(undefined);
jest.mock('../backupService', () => ({ restoreBackupSnapshot: (s: unknown) => restore(s) }));

import { encryptionService } from '../encryptionService';
import {
  BackupImportError,
  importEncryptedBackup,
  parseBackupEnvelope,
  wrapEncryptedBackup,
} from '../backupImportValidator';

const snapshot = { version: 1, createdAt: 'now', pets: [] };

async function makeFile(): Promise<string> {
  return wrapEncryptedBackup(await encryptionService.encryptRecord(snapshot));
}

describe('backupImportValidator', () => {
  beforeEach(async () => {
    Object.keys(secureStore).forEach((k) => delete secureStore[k]);
    Object.keys(kv).forEach((k) => delete kv[k]);
    restore.mockClear();
    await encryptionService.provisionKey('123456');
  });

  it('imports a valid backup', async () => {
    await importEncryptedBackup(await makeFile());
    expect(restore).toHaveBeenCalledWith(snapshot);
  });

  it('rejects files without the magic marker', () => {
    expect(() => parseBackupEnvelope('{"version":1}')).toThrow(BackupImportError);
    expect(() => parseBackupEnvelope('%PDF-1.4')).toThrow(/not an encrypted/);
  });

  it('rejects a malformed envelope', async () => {
    const obj = JSON.parse(await makeFile());
    obj.iv = 'zz';
    await expect(importEncryptedBackup(JSON.stringify(obj))).rejects.toMatchObject({
      code: 'FORMAT',
    });
    expect(restore).not.toHaveBeenCalled();
  });

  it('rejects tampered ciphertext before decryption and imports nothing', async () => {
    const obj = JSON.parse(await makeFile());
    obj.ciphertext = Buffer.from('tampered-data-xx').toString('base64');
    await expect(importEncryptedBackup(JSON.stringify(obj))).rejects.toMatchObject({
      code: 'AUTH',
    });
    expect(restore).not.toHaveBeenCalled();
  });

  it('rejects a replayed backup file', async () => {
    const file = await makeFile();
    await importEncryptedBackup(file);
    await expect(importEncryptedBackup(file)).rejects.toMatchObject({ code: 'REPLAY' });
    expect(restore).toHaveBeenCalledTimes(1);
  });
});
