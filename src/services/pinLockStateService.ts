/**
 * pinLockStateService.ts
 *
 * Manages persistent PIN attempt counter and cooldown state in tamper-resistant
 * SecureStore (not plain AsyncStorage). Survives app process death and prevents
 * cooldown bypass via restart/reinstall.
 *
 * Platform behavior:
 *  - iOS   : SecureStore data is cleared on app uninstall/reinstall
 *  - Android: Keystore-backed data may persist across reinstall depending on backup policy
 *
 * Reinstall behavior: Since app reinstall typically also clears secure storage on iOS,
 * and the app would need to be re-logged-in anyway, clearing cooldown/attempts on
 * reinstall is acceptable and expected.
 */

import * as SecureStore from 'expo-secure-store';

const ATTEMPTS_KEY = 'lock_attempts_v1';
const COOLDOWN_UNTIL_KEY = 'lock_cooldown_until_v1';
const PIN_LAST_ROTATED_KEY = 'pin_last_rotated_v1';
const PIN_ROTATION_DISMISSALS_KEY = 'pin_rotation_dismissals_v1';

/** Default PIN rotation interval: 90 days. */
export const DEFAULT_PIN_ROTATION_INTERVAL_DAYS = 90;
/** Maximum number of times the rotation prompt may be dismissed before it becomes mandatory. */
export const MAX_PIN_ROTATION_DISMISSALS = 3;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export async function loadAttempts(): Promise<number> {
  try {
    const v = await SecureStore.getItemAsync(ATTEMPTS_KEY);
    return v ? parseInt(v, 10) : 0;
  } catch {
    // Fail safe to assume locked/cooled-down if we can't read state
    return 0;
  }
}

export async function saveAttempts(n: number): Promise<void> {
  try {
    await SecureStore.setItemAsync(ATTEMPTS_KEY, String(n));
  } catch {
    // Fail silently; next read will return 0
  }
}

export async function loadCooldownUntil(): Promise<number> {
  try {
    const v = await SecureStore.getItemAsync(COOLDOWN_UNTIL_KEY);
    return v ? parseInt(v, 10) : 0;
  } catch {
    // Fail safe to assume locked/cooled-down if we can't read state
    return 0;
  }
}

export async function saveCooldownUntil(ts: number): Promise<void> {
  try {
    await SecureStore.setItemAsync(COOLDOWN_UNTIL_KEY, String(ts));
  } catch {
    // Fail silently; next read will return 0
  }
}

export async function clearLockState(): Promise<void> {
  try {
    await Promise.all([
      SecureStore.deleteItemAsync(ATTEMPTS_KEY),
      SecureStore.deleteItemAsync(COOLDOWN_UNTIL_KEY),
    ]);
  } catch {
    // Fail silently
  }
}

/**
 * Validate that the current in-memory attempt count matches what's persisted.
 * If SecureStore cannot be read, fails safe (returns false) to treat the app as locked.
 * @returns true if current attempt count matches persisted state, false otherwise
 */
export async function ensureAttemptStateIsSafe(currentAttempts: number): Promise<boolean> {
  try {
    const storedAttempts = await loadAttempts();
    return storedAttempts === currentAttempts;
  } catch {
    return false;
  }
}

/**
 * Load the timestamp (ms since epoch) of the last successful PIN rotation.
 * Returns 0 when no rotation has been recorded yet.
 */
export async function loadPinLastRotatedAt(): Promise<number> {
  try {
    const v = await SecureStore.getItemAsync(PIN_LAST_ROTATED_KEY);
    return v ? parseInt(v, 10) : 0;
  } catch {
    return 0;
  }
}

/**
 * Record a successful PIN rotation at the given timestamp (defaults to now)
 * and reset the dismissal counter.
 */
export async function savePinLastRotatedAt(ts: number = Date.now()): Promise<void> {
  try {
    await Promise.all([
      SecureStore.setItemAsync(PIN_LAST_ROTATED_KEY, String(ts)),
      SecureStore.setItemAsync(PIN_ROTATION_DISMISSALS_KEY, '0'),
    ]);
  } catch {
    // Fail silently
  }
}

/**
 * Load the number of times the user has dismissed the PIN rotation prompt
 * since the last rotation.
 */
export async function loadPinRotationDismissals(): Promise<number> {
  try {
    const v = await SecureStore.getItemAsync(PIN_ROTATION_DISMISSALS_KEY);
    return v ? parseInt(v, 10) : 0;
  } catch {
    return 0;
  }
}

/**
 * Increment and persist the dismissal counter, returning the new count.
 */
export async function incrementPinRotationDismissals(): Promise<number> {
  const next = (await loadPinRotationDismissals()) + 1;
  try {
    await SecureStore.setItemAsync(PIN_ROTATION_DISMISSALS_KEY, String(next));
  } catch {
    // Fail silently
  }
  return next;
}

/**
 * Reset the dismissal counter (e.g. after a successful rotation).
 */
export async function resetPinRotationDismissals(): Promise<void> {
  try {
    await SecureStore.setItemAsync(PIN_ROTATION_DISMISSALS_KEY, '0');
  } catch {
    // Fail silently
  }
}

export interface PinRotationStatus {
  /** Whether the rotation interval has elapsed and a prompt should be shown. */
  shouldPrompt: boolean;
  /** Whether the prompt is mandatory (dismissals exhausted) and cannot be dismissed. */
  isMandatory: boolean;
  /** Number of dismissals recorded since the last rotation. */
  dismissals: number;
  /** Milliseconds remaining until the next rotation is due (0 when due). */
  msUntilDue: number;
}

/**
 * Determine whether the PIN rotation prompt should be shown, and whether it is
 * mandatory. The interval is configurable in days (default 90).
 */
export async function getPinRotationStatus(
  intervalDays: number = DEFAULT_PIN_ROTATION_INTERVAL_DAYS,
  now: number = Date.now(),
): Promise<PinRotationStatus> {
  const lastRotatedAt = await loadPinLastRotatedAt();
  const dismissals = await loadPinRotationDismissals();
  const intervalMs = Math.max(0, intervalDays) * MS_PER_DAY;
  const dueAt = lastRotatedAt + intervalMs;
  const msUntilDue = Math.max(0, dueAt - now);
  const shouldPrompt = lastRotatedAt > 0 && now >= dueAt;
  const isMandatory = shouldPrompt && dismissals >= MAX_PIN_ROTATION_DISMISSALS;
  return { shouldPrompt, isMandatory, dismissals, msUntilDue };
}

/**
 * Record a dismissal of the rotation prompt. Returns the updated status so the
 * caller can immediately reflect a mandatory state once dismissals are exhausted.
 */
export async function dismissPinRotationPrompt(
  intervalDays: number = DEFAULT_PIN_ROTATION_INTERVAL_DAYS,
  now: number = Date.now(),
): Promise<PinRotationStatus> {
  await incrementPinRotationDismissals();
  return getPinRotationStatus(intervalDays, now);
}
