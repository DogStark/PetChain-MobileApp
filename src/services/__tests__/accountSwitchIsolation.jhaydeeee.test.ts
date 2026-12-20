/**
 * #1281 — Account-switch isolation for local caches.
 *
 * Complements apolloCacheIsolation.test.ts (#978). Runs the real `logout()`
 * against in-memory fakes of the Apollo cache, the SQLite-backed local DB and
 * the secure token store, then checks that a re-login to account 1 starts
 * from an empty state.
 */
const mockSecure: Record<string, string> = {};
const mockLocalDb: Record<string, string> = {};
const mockApollo: Record<string, string> = {};

jest.mock('../../config', () => ({
  __esModule: true,
  default: { api: { baseUrl: 'https://api.petchain.app/api', timeoutMs: 10000 } },
}));
jest.mock('axios', () => {
  const actual = jest.requireActual<typeof import('axios')>('axios');
  return {
    ...actual,
    create: () => ({ post: jest.fn(), get: jest.fn(), delete: jest.fn() }),
    isAxiosError: () => false,
  };
});
jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x' },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET_OR_DEVICE_PASSCODE: 'x' },
  AUTHENTICATION_TYPE: { DEVICE_PASSCODE_OR_BIOMETRICS: 'x' },
  SECURITY_LEVEL: { SECURE_HARDWARE: 'x', ANY: 'x' },
  setGenericPassword: jest.fn().mockResolvedValue(true),
  getGenericPassword: jest.fn().mockResolvedValue(false),
  resetGenericPassword: jest.fn().mockResolvedValue(true),
  getSupportedBiometryType: jest.fn().mockResolvedValue(null),
}));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'x',
  setItemAsync: jest.fn((k: string, v: string) => {
    mockSecure[k] = v;
    return Promise.resolve();
  }),
  getItemAsync: jest.fn((k: string) => Promise.resolve(mockSecure[k] ?? null)),
  deleteItemAsync: jest.fn((k: string) => {
    delete mockSecure[k];
    return Promise.resolve();
  }),
}));
jest.mock('../sessionMonitoringService', () => ({
  __esModule: true,
  default: {
    isBiometricCheckExpired: jest.fn().mockResolvedValue(true),
    setLastBiometricCheck: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../localDB', () => ({
  __esModule: true,
  clearAllData: jest.fn(() => {
    Object.keys(mockLocalDb).forEach((k) => delete mockLocalDb[k]);
    return Promise.resolve();
  }),
}));
jest.mock('../offlineQueue', () => ({
  __esModule: true,
  default: { clearAll: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../syncEngine', () => ({
  __esModule: true,
  default: { clearAll: jest.fn().mockResolvedValue(undefined), destroy: jest.fn() },
}));
jest.mock('../widgetService', () => ({
  __esModule: true,
  default: { clearWidgetData: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../apolloClient', () => ({
  __esModule: true,
  resetApolloStore: jest.fn(() => {
    Object.keys(mockApollo).forEach((k) => delete mockApollo[k]);
    return Promise.resolve();
  }),
}));

import { logout } from '../authService';
import { clearAllData } from '../localDB';
import { resetApolloStore } from '../apolloClient';

function seedAccount1() {
  mockSecure['petchain_access_token'] = 'account-1-token';
  mockLocalDb['kv:pet:1'] = 'Account 1 Dog';
  mockApollo['Pet:pet-1'] = 'Account 1 Dog';
}

describe('#1281 account-switch isolation', () => {
  beforeEach(() => {
    [mockSecure, mockLocalDb, mockApollo].forEach((s) =>
      Object.keys(s).forEach((k) => delete s[k]),
    );
    jest.clearAllMocks();
  });

  it('logout clears the Apollo cache and the SQLite local DB', async () => {
    seedAccount1();
    await logout();
    expect(resetApolloStore).toHaveBeenCalledTimes(1);
    expect(clearAllData).toHaveBeenCalledTimes(1);
    expect(mockApollo).toEqual({});
    expect(mockLocalDb).toEqual({});
  });

  it('logout removes stored auth tokens so account 2 cannot reuse them', async () => {
    seedAccount1();
    await logout();
    expect(Object.values(mockSecure)).not.toContain('account-1-token');
  });

  it('account 2 session does not see account 1 data, and neither does a re-login to account 1', async () => {
    seedAccount1();
    await logout();

    // Account 2 session: only its own data is written.
    mockLocalDb['kv:pet:2'] = 'Account 2 Cat';
    expect(mockLocalDb['kv:pet:1']).toBeUndefined();
    await logout();

    // Back to account 1: nothing stale from either account.
    expect(mockLocalDb).toEqual({});
    expect(mockApollo).toEqual({});
    expect(mockSecure).toEqual({});
  });

  it('still clears the SQLite DB when the Apollo reset fails', async () => {
    seedAccount1();
    (resetApolloStore as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    await expect(logout()).resolves.toBeUndefined();
    expect(mockLocalDb).toEqual({});
  });

  // authService.logout() does not dispatch a Redux reset, and petsSlice /
  // notificationsSlice have no logout handling, so pets in the store survive an
  // account switch. Left as todo until production code resets the store.
  it.todo('clears Redux pets and notifications state on account switch');
});
