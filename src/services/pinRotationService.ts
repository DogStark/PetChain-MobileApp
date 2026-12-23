/**
 * PIN Rotation Service
 *
 * Manages configurable PIN rotation intervals, dismissal tracking, and
 * invalidation of the old PIN hash after a successful rotation.
 */

export const DEFAULT_PIN_ROTATION_INTERVAL_DAYS = 90;
export const MAX_PIN_ROTATION_DISMISSALS = 3;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface PinRotationState {
  /** ISO timestamp of the last successful PIN rotation (or initial set). */
  lastRotatedAt: string;
  /** Number of times the user has dismissed the rotation prompt. */
  dismissCount: number;
  /** Hash of the currently active PIN. */
  pinHash: string;
}

export interface PinRotationPrompt {
  /** Whether the rotation prompt should be shown. */
  shouldPrompt: boolean;
  /** Whether the prompt is mandatory (non-dismissible). */
  mandatory: boolean;
  /** Number of dismissals remaining before the prompt becomes mandatory. */
  dismissalsRemaining: number;
  /** Days elapsed since the last rotation. */
  daysSinceRotation: number;
}

let rotationState: PinRotationState | null = null;
let rotationIntervalDays: number = DEFAULT_PIN_ROTATION_INTERVAL_DAYS;

/**
 * Configure the rotation interval (in days). Defaults to 90 days.
 */
export function setPinRotationIntervalDays(days: number): void {
  if (days > 0) {
    rotationIntervalDays = days;
  }
}

export function getPinRotationIntervalDays(): number {
  return rotationIntervalDays;
}

/**
 * Initialize or reset the rotation state (e.g. when a PIN is first set).
 */
export function initializePinRotationState(
  pinHash: string,
  lastRotatedAt: Date = new Date(),
): void {
  rotationState = {
    lastRotatedAt: lastRotatedAt.toISOString(),
    dismissCount: 0,
    pinHash,
  };
}

export function getPinRotationState(): PinRotationState | null {
  return rotationState;
}

/**
 * Determine whether the PIN rotation prompt should be shown and whether it is
 * mandatory. The prompt fires once the configurable interval has elapsed and
 * becomes mandatory after MAX_PIN_ROTATION_DISMISSALS dismissals.
 */
export function checkPinRotationPrompt(now: Date = new Date()): PinRotationPrompt {
  if (!rotationState) {
    return {
      shouldPrompt: false,
      mandatory: false,
      dismissalsRemaining: MAX_PIN_ROTATION_DISMISSALS,
      daysSinceRotation: 0,
    };
  }

  const lastRotated = new Date(rotationState.lastRotatedAt).getTime();
  const elapsedMs = now.getTime() - lastRotated;
  const daysSinceRotation = Math.floor(elapsedMs / MS_PER_DAY);
  const intervalElapsed = elapsedMs >= rotationIntervalDays * MS_PER_DAY;

  const dismissalsRemaining = Math.max(
    0,
    MAX_PIN_ROTATION_DISMISSALS - rotationState.dismissCount,
  );
  const mandatory = intervalElapsed && dismissalsRemaining === 0;

  return {
    shouldPrompt: intervalElapsed,
    mandatory,
    dismissalsRemaining,
    daysSinceRotation,
  };
}

/**
 * Record a dismissal of the rotation prompt. Returns the updated prompt state.
 * Once the dismissal limit is reached the prompt becomes mandatory.
 */
export function dismissPinRotationPrompt(now: Date = new Date()): PinRotationPrompt {
  if (rotationState) {
    rotationState.dismissCount = Math.min(
      rotationState.dismissCount + 1,
      MAX_PIN_ROTATION_DISMISSALS,
    );
  }
  return checkPinRotationPrompt(now);
}

/**
 * Complete a PIN rotation. Invalidates the old PIN hash and resets the rotation
 * timer and dismissal counter.
 */
export function completePinRotation(
  newPinHash: string,
  now: Date = new Date(),
): PinRotationState {
  const previousHash = rotationState?.pinHash;
  rotationState = {
    lastRotatedAt: now.toISOString(),
    dismissCount: 0,
    pinHash: newPinHash,
  };

  // Old PIN hash is invalidated: it is no longer the active hash.
  if (previousHash && previousHash === newPinHash) {
    throw new Error('New PIN hash must differ from the old PIN hash');
  }

  return rotationState;
}

/**
 * Returns true if the provided hash matches the currently active PIN hash.
 * After rotation, the old hash will no longer validate.
 */
export function isActivePinHash(hash: string): boolean {
  return rotationState?.pinHash === hash;
}
