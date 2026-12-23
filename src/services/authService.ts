import axios, { type AxiosInstance } from 'axios';
import * as SecureStore from 'expo-secure-store';

import sessionMonitoringService from './sessionMonitoringService';
import { incrementLogoutGeneration } from './apiClient';
import { cancelPendingPetRequests } from './petService';
import type {
  LoginRequest,
  LoginResponse,
  RegisterRequest,
  RegisterResponse,
  RefreshTokenResponse,
} from '../../backend/types/api';
import { API_ENDPOINTS } from '../../backend/types/api';
import config from '../config';
import { hashPassword } from '../utils/encryption';
import {
  authenticateWithBiometricGate,
  clearSecureTokens,
  disableBiometricAuthentication as disableBiometricStorage,
  enableBiometricAuthentication as enableBiometricStorage,
  getBiometricAvailability,
  getSecureRefreshToken,
  getSecureToken,
  getSecureTokens,
  isBiometricAuthenticationEnabled as isBiometricStorageEnabled,
  storeSecureTokens,
  setCurrentAccountId,
  getCurrentAccountId,
} from '../utils/encryption/keychain';
import { logError } from '../utils/errorLogger';
import { sanitizeString } from '../utils/sanitize';
import { clearAllData } from './localDB';
import offlineQueue from './offlineQueue';
import syncEngine from './syncEngine';
import widgetService from './widgetService';

// ─── Custom error ─────────────────────────────────────────────────────────────

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AuthSession {
  user: LoginResponse['user'];
  token: string;
  refreshToken?: string;
  expiresIn?: number;
  /** Vet accounts without 2FA must set it up (#1394). */
  twoFactorSetupRequired?: boolean;
  /** When the vet 2FA grace period ends. */
  twoFactorDeadline?: string;
}

export interface StoredSession {
  token: string;
  refreshToken?: string;
}

type OAuthProvider = 'google' | 'apple' | 'facebook';

const _OAUTH_ENDPOINTS: Record<OAuthProvider, string> = {
  google: '/auth/oauth/google',
  apple: '/auth/oauth/apple',
  facebook: '/auth/oauth/facebook',
} as const;

export const OAUTH_ENDPOINTS = _OAUTH_ENDPOINTS;

interface JwtPayload {
  sub: string;
  exp: number;
  iat: number;
  [key: string]: unknown;
}

interface AxiosLikeError {
  isAxiosError: true;
  response?: {
    status?: number;
    data?: { error?: { message?: string } };
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function decodeJwtPayload(token: string): JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    const error = new AuthError('Malformed JWT', 'INVALID_TOKEN');
    logError(error, { service: 'authService', action: 'decode_jwt' });
    throw error;
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
    const bytes: number[] = [];
    for (let i = 0; i < padded.length; i += 4) {
      const c1 = chars.indexOf(padded[i]);
      const c2 = chars.indexOf(padded[i + 1]);
      const c3 = chars.indexOf(padded[i + 2]);
      const c4 = chars.indexOf(padded[i + 3]);
      if (c1 < 0 || c2 < 0 || c3 < 0 || c4 < 0) {
        const error = new AuthError('Failed to decode JWT payload', 'INVALID_TOKEN');
        logError(error, { service: 'authService', action: 'decode_jwt' });
        throw error;
      }
      const chunk = (c1 << 18) | (c2 << 12) | ((c3 & 63) << 6) | (c4 & 63);
      bytes.push((chunk >> 16) & 255);
      if (padded[i + 2] !== '=') bytes.push((chunk >> 8) & 255);
      if (padded[i + 3] !== '=') bytes.push(chunk & 255);
    }
    const raw = decodeURIComponent(
      bytes.map((b) => '%' + b.toString(16).padStart(2, '0')).join(''),
    );
    return JSON.parse(raw) as JwtPayload;
  } catch {
    const error = new AuthError('Failed to decode JWT payload', 'INVALID_TOKEN');
    logError(error, { service: 'authService', action: 'decode_jwt' });
    throw error;
  }
}

function _isTokenExpired(token: string): boolean {
  try {
    const { exp } = decodeJwtPayload(token);
    return Date.now() / 1000 >= exp - 30;
  } catch {
    return true;
  }
}

// ─── Session generation guard (Issue #904) ────────────────────────────────────

/**
 * Monotonic counter identifying the currently authenticated session.
 *
 * Every write of credentials to secure storage is tagged with the generation
 * that was current when the work started. `logout()` and each successful
 * sign-in bump the counter, which invalidates any refresh that is still in
 * flight: when it finally resolves it sees a generation mismatch and discards
 * its response instead of writing it.
 *
 * Without this, an in-flight `POST /auth/refresh` that started before logout
 * would call `storeSecureTokens()` after `clearSecureTokens()` had already
 * run, silently restoring a session the user just ended. The same race
 * restores the *previous* account's tokens when a user switches accounts.
 */
let authGeneration = 0;

/**
 * The refresh currently in flight, if any, together with the generation it
 * belongs to. Concurrent callers within the same generation share one request
 * rather than each issuing their own — several screens calling `getToken()`
 * at once previously fired several refreshes, and whichever finished last won.
 */
let inFlightRefresh: { generation: number; promise: Promise<string> } | null = null;

/** Current session generation. Exposed for tests and diagnostics. */
export function getAuthGeneration(): number {
  return authGeneration;
}

/**
 * Invalidate the current session generation.
 *
 * Call this whenever the identity behind the stored credentials changes —
 * logout, account switch, or a fresh sign-in. Any refresh still in flight is
 * abandoned: it will not write its response.
 *
 * @returns the new generation number
 */
export function invalidateAuthSession(): number {
  authGeneration += 1;
  inFlightRefresh = null;
  return authGeneration;
}

/** True while `generation` is still the live session. */
function isCurrentGeneration(generation: number): boolean {
  return generation === authGeneration;
}

/**
 * Structural check for the stale-session sentinel.
 *
 * Deliberately not `err instanceof AuthError`: subclassing `Error` does not
 * survive Babel's class transform (and behaves inconsistently under Hermes),
 * so `instanceof` can be false for an error this module threw itself.
 */
function isSessionChangedError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === 'SESSION_CHANGED'
  );
}

// ─── Push token rotation on security events (Issue #1313) ─────────────────────

/**
 * Rotate the push notification token after a security-sensitive event
 * (password change or session revocation).
 *
 * Deregisters the current device token from the backend push receipt table
 * and silently re-registers a fresh token so stale tokens can no longer
 * deliver notifications to untrusted devices. Failures are logged and
 * swallowed: token rotation must never block the security action itself.
 */
async function rotatePushTokenOnSecurityEvent(
  reason: 'password_change' | 'session_revocation',
): Promise<void> {
  try {
    // Lazy require avoids a circular import between authService and
    // notificationService (notificationService reads auth state).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const notificationService = require('./notificationService').default as {
      deregisterPushToken?: () => Promise<void>;
      registerPushToken?: () => Promise<void>;
    };
    if (typeof notificationService?.deregisterPushToken === 'function') {
      await notificationService.deregisterPushToken();
    }
    if (typeof notificationService?.registerPushToken === 'function') {
      await notificationService.registerPushToken();
    }
  } catch (err) {
    logError(err, {
      service: 'authService',
      action: 'rotate_push_token',
      reason,
    });
  }
}

// ─── API client ───────────────────────────────────────────────────────────────

function createAuthClient(): AxiosInstance {
  return axios.create({
    baseURL: config.api.baseUrl,
    timeout: config.api.timeoutMs,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
  });
}

const authClient = createAuthClient();

// ─── Public API ───────────────────────────────────────────────────────────────

export async function login(email: string, password: string): Promise<AuthSession> {
  if (!email || !password) {
    const error = new AuthError('Email and password are required', 'MISSING_CREDENTIALS');
    logError(error, { service: 'authService', action: 'login_validation' });
    throw error;
  }

  // Sanitize inputs before sending to the API
  const sanitizedEmail = sanitizeString(email);
  const sanitizedPassword = sanitizeString(password);

  try {
    const payload: LoginRequest = { email: sanitizedEmail, password: sanitizedPassword };
    const { data } = await authClient.post<LoginResponse>(API_ENDPOINTS.AUTH_LOGIN, payload);

    // A new sign-in establishes a new identity: abandon any refresh still in
    // flight from the previous session before writing the new credentials.
    invalidateAuthSession();

    await storeSecureTokens(data.token, data.refreshToken);
    if (data.user?.id) {
      await setCurrentAccountId(String(data.user.id));
    }

    return {
      user: data.user,
      token: data.token,
      refreshToken: data.refreshToken,
      expiresIn: data.expiresIn,
      twoFactorSetupRequired: data.twoFactorSetupRequired,
      twoFactorDeadline: data.twoFactorDeadline,
    };
  } catch (err) {
    if (isSessionChangedError(err)) {
      throw err;
    }
    const error = new AuthError('Login failed', 'LOGIN_FAILED');
    logError(error, { service: 'authService', action: 'login' });
    throw error;
  }
}

/**
 * Change the current user's password.
 *
 * On success the push notification token is rotated (deregistered and
 * silently re-registered) so stale tokens cannot deliver notifications to
 * untrusted devices (Issue #1313).
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (!currentPassword || !newPassword) {
    const error = new AuthError('Passwords are required', 'MISSING_CREDENTIALS');
    logError(error, { service: 'authService', action: 'change_password_validation' });
    throw error;
  }

  const sanitizedCurrent = sanitizeString(currentPassword);
  const sanitizedNew = sanitizeString(newPassword);

  try {
    const token = await getSecureToken();
    await authClient.post(
      API_ENDPOINTS.AUTH_CHANGE_PASSWORD,
      {
        currentPassword: sanitizedCurrent,
        newPassword: sanitizedNew,
        passwordHash: hashPassword(sanitizedNew),
      },
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    );

    await rotatePushTokenOnSecurityEvent('password_change');
  } catch (err) {
    if (isSessionChangedError(err)) {
      throw err;
    }
    const error = new AuthError('Password change failed', 'PASSWORD_CHANGE_FAILED');
    logError(error, { service: 'authService', action: 'change_password' });
    throw error;
  }
}

/**
 * Revoke a session (e.g. sign out other devices).
 *
 * Removes the device's push token from the backend push receipt table and
 * silently re-registers a fresh token (Issue #1313).
 */
export async function revokeSession(sessionId?: string): Promise<void> {
  try {
    const token = await getSecureToken();
    await authClient.post(
      API_ENDPOINTS.AUTH_REVOKE_SESSION,
      sessionId ? { sessionId } : {},
      { headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    );

    await rotatePushTokenOnSecurityEvent('session_revocation');
  } catch (err) {
    if (isSessionChangedError(err)) {
      throw err;
    }
    const error = new AuthError('Session revocation failed', 'SESSION_REVOCATION_FAILED');
    logError(error, { service: 'authService', action: 'revoke_session' });
    throw error;
  }
}

/**
 * Log out the current user, clearing stored credentials and local state.
 */
export async function logout(): Promise<void> {
  invalidateAuthSession();
  incrementLogoutGeneration();
  cancelPendingPetRequests();
  try {
    await clearSecureTokens();
    await clearAllData();
    offlineQueue.clear();
    syncEngine.stop();
    widgetService.clearWidgetData();
    sessionMonitoringService.stopMonitoring();
  } catch (err) {
    logError(err, { service: 'authService', action: 'logout' });
  }
}

/**
 * Refresh the access token using the stored refresh token.
 */
export async function refreshToken(): Promise<string> {
  const generation = authGeneration;
  if (inFlightRefresh && inFlightRefresh.generation === generation) {
    return inFlightRefresh.promise;
  }

  const promise = (async () => {
    const storedRefresh = await getSecureRefreshToken();
    if (!storedRefresh) {
      const error = new AuthError('No refresh token available', 'NO_REFRESH_TOKEN');
      logError(error, { service: 'authService', action: 'refresh_token' });
      throw error;
    }

    const { data } = await authClient.post<RefreshTokenResponse>(
      API_ENDPOINTS.AUTH_REFRESH,
      { refreshToken: storedRefresh },
    );

    if (!isCurrentGeneration(generation)) {
      const error = new AuthError('Session changed during refresh', 'SESSION_CHANGED');
      throw error;
    }

    await storeSecureTokens(data.token, data.refreshToken ?? storedRefresh);
    return data.token;
  })();

  inFlightRefresh = { generation, promise };
  try {
    return await promise;
  } finally {
    if (inFlightRefresh?.promise === promise) {
      inFlightRefresh = null;
    }
  }
}

/**
 * Get a valid access token, refreshing it if expired.
 */
export async function getToken(): Promise<string | null> {
  const token = await getSecureToken();
  if (!token) return null;
  if (_isTokenExpired(token)) {
    try {
      return await refreshToken();
    } catch (err) {
      if (isSessionChangedError(err)) {
        throw err;
      }
      return null;
    }
  }
  return token;
}

/**
 * Register a new account.
 */
export async function register(payload: RegisterRequest): Promise<RegisterResponse> {
  try {
    const { data } = await authClient.post<RegisterResponse>(
      API_ENDPOINTS.AUTH_REGISTER,
      payload,
    );
    return data;
  } catch (err) {
    const error = new AuthError('Registration failed', 'REGISTRATION_FAILED');
    logError(error, { service: 'authService', action: 'register' });
    throw error;
  }
}

/**
 * Retrieve
    }
  }
  return token;
}

/**
 * Register a new account.
 */
export async function register(payload: RegisterRequest): Promise<RegisterResponse> {
  try {
    const { data } = await authClient.post<RegisterResponse>(
      API_ENDPOINTS.AUTH_REGISTER,
      payload,
    );
    return data;
  } catch (err) {
    const error = new AuthError('Registration failed', 'REGISTRATION_FAILED');
    logError(error, { service: 'authService', action: 'register' });
    throw error;
  }
}

/**
 * Retrieve the currently stored session, if any.
 */
export async function getStoredSession(): Promise<StoredSession | null> {
  const tokens = await getSecureTokens();
  if (!tokens?.token) return null;
  return { token: tokens.token, refreshToken: tokens.refreshToken };
}

/**
 * Enable biometric authentication for the current account.
 */
export async function enableBiometricAuthentication(): Promise<void> {
  await enableBiometricStorage();
}

/**
 * Disable biometric authentication for the current account.
 */
export async function disableBiometricAuthentication(): Promise<void> {
  await disableBiometricStorage();
}

/**
 * Check whether biometric authentication is enabled.
 */
export async function isBiometricAuthenticationEnabled(): Promise<boolean> {
  return isBiometricStorageEnabled();
}

/**
 * Check whether biometric authentication is available on this device.
 */
export async function isBiometricAuthenticationAvailable(): Promise<boolean> {
  const availability = await getBiometricAvailability();
  return availability.isAvailable;
}

/**
 * Authenticate using biometrics, returning the stored token on success.
 */
export async function authenticateWithBiometrics(): Promise<string | null> {
  return authenticateWithBiometricGate();
}

/**
 * Return the current account id, if any.
 */
export async function getAccountId(): Promise<string | null> {
  return getCurrentAccountId();
}

// Re-export SecureStore for callers that need direct access.
export { SecureStore };
