import { useCallback, useEffect, useRef, useState } from 'react';
import * as LocalAuthentication from 'expo-local-authentication';

import { verifyPin } from '../services/authService';

type ReAuthStatus = 'checking' | 'locked' | 'prompting' | 'pin' | 'unlocked';

type GateOptions = {
  /** Idle window in ms. Re-auth is skipped when last success is within this window. */
  idleWindowMs?: number;
  /** Max biometric attempts before falling back to PIN. */
  maxBiometricFailures?: number;
  /** Label shown in biometric prompt. */
  promptMessage?: string;
};

const DEFAULT_IDLE_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_MAX_BIOMETRIC_FAILURES = 3;

// Memory-only auth state. Never persisted to AsyncStorage.
const lastSuccessfulAuthAt: Record<string, number> = {};

export function getLastReAuthAt(gateKey: string): number | undefined {
  return lastSuccessfulAuthAt[gateKey];
}

export function resetReAuthGateForTests(gateKey?: string) {
  if (gateKey) {
    delete lastSuccessfulAuthAt[gateKey];
    return;
  }
  for (const key of Object.keys(lastSuccessfulAuthAt)) delete lastSuccessfulAuthAt[key];
}

export function useReAuthGate(gateKey: string, options: GateOptions = {}) {
  const {
    idleWindowMs = DEFAULT_IDLE_WINDOW_MS,
    maxBiometricFailures = DEFAULT_MAX_BIOMETRIC_FAILURES,
    promptMessage = 'Authenticate to continue',
  } = options;

  const [status, setStatus] = useState<ReAuthStatus>('checking');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const failuresRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const markUnlocked = useCallback(() => {
    lastSuccessfulAuthAt[gateKey] = Date.now();
    if (!mountedRef.current) return;
    setError(null);
    setPin('');
    failuresRef.current = 0;
    setStatus('unlocked');
  }, [gateKey]);

  const promptBiometric = useCallback(async () => {
    if (!mountedRef.current) return;
    setStatus('prompting');
    setError(null);

    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = hasHardware ? await LocalAuthentication.isEnrolledAsync() : false;

      if (!hasHardware || !isEnrolled) {
        if (mountedRef.current) setStatus('pin');
        return;
      }

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage,
        fallbackLabel: 'Use PIN',
        cancelLabel: 'Cancel',
        disableDeviceFallback: false,
      });

      if (!mountedRef.current) return;

      if (result.success) {
        markUnlocked();
        return;
      }

      failuresRef.current += 1;
      if (failuresRef.current >= maxBiometricFailures) {
        setStatus('pin');
        setError('Biometric authentication failed. Enter your PIN to continue.');
      } else {
        setStatus('locked');
        setError('Authentication was not successful. Please try again.');
      }
    } catch {
      if (!mountedRef.current) return;
      failuresRef.current += 1;
      if (failuresRef.current >= maxBiometricFailures) {
        setStatus('pin');
        setError('Biometric authentication unavailable. Enter your PIN to continue.');
      } else {
        setStatus('locked');
        setError('Could not start biometric authentication. Please try again.');
      }
    }
  }, [markUnlocked, maxBiometricFailures, promptMessage]);

  useEffect(() => {
    const last = lastSuccessfulAuthAt[gateKey];
    if (typeof last === 'number' && Date.now() - last < idleWindowMs) {
      setStatus('unlocked');
      return;
    }
    failuresRef.current = 0;
    void promptBiometric();
  }, [gateKey, idleWindowMs, promptBiometric]);

  const submitPin = useCallback(async (pinOverride?: string) => {
    const candidate = typeof pinOverride === 'string' ? pinOverride : pin;
    const ok = await verifyPin(candidate);
    if (ok) {
      markUnlocked();
      return true;
    }
    setError('Incorrect PIN. Please try again.');
    return false;
  }, [markUnlocked, pin]);

  const retryBiometric = useCallback(() => {
    if (failuresRef.current >= maxBiometricFailures) {
      setStatus('pin');
      return;
    }
    void promptBiometric();
  }, [maxBiometricFailures, promptBiometric]);

  return {
    status,
    isUnlocked: status === 'unlocked',
    error,
    pin,
    setPin,
    submitPin,
    retryBiometric,
    promptBiometric,
  };
}
