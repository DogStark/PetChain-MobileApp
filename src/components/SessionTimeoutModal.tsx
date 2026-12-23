/**
 * SessionTimeoutModal
 *
 * Displayed 60 seconds before the inactivity auto-lock fires. Shows a live
 * countdown and offers "Extend Session" (resets the inactivity timer) and
 * "Lock now" actions. If the user ignores the modal, the auto-lock proceeds
 * normally. The warning is skipped on SOS and emergency screens.
 *
 * Wire up by subscribing to inactivityTracker.onWarning() and
 * inactivityTracker.onLock() in your root component or context.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import appLockService from '../services/appLockService';
import inactivityTracker from '../services/inactivityTracker';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// ── Component ─────────────────────────────────────────────────────────────────

const SessionTimeoutModal: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(60);
  const stayButtonRef = useRef<any>(null);

  const dismiss = useCallback(() => {
    setVisible(false);
  }, []);

  const handleExtendSession = useCallback(() => {
    dismiss();
    inactivityTracker.resetTimer();
  }, [dismiss]);

  const handleLockNow = useCallback(async () => {
    dismiss();
    await appLockService.lock();
  }, [dismiss]);

  useEffect(() => {
    const unsubWarning = inactivityTracker.onWarning(({ secondsRemaining: secs }) => {
      // Skip the warning on SOS and emergency screens.
      if (inactivityTracker.isSuppressed()) {
        return;
      }
      setSecondsRemaining(secs);
      setVisible(true);
      // Announce to screen readers
      AccessibilityInfo.announceForAccessibility(
        `Your session will lock in ${formatCountdown(secs)}. Tap Extend Session to continue.`,
      );
    });

    const unsubLock = inactivityTracker.onLock(() => {
      setVisible(false);
    });

    return () => {
      unsubWarning();
      unsubLock();
    };
  }, []);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleExtendSession}
      accessibilityViewIsModal
    >
      <View style={styles.overlay}>
        <View style={styles.card} accessibilityRole="alert">
          <Text style={styles.title} accessibilityRole="header">
            Session expiring soon
          </Text>
          <Text style={styles.message}>
            Your session will lock in{' '}
            <Text style={styles.countdown} accessibilityLabel={formatCountdown(secondsRemaining)}>
              {formatCountdown(secondsRemaining)}
            </Text>{' '}
            — tap Extend Session to continue.
          </Text>

          <TouchableOpacity
            ref={stayButtonRef}
            style={[styles.button, styles.primaryButton]}
            onPress={handleExtendSession}
            accessibilityRole="button"
            accessibilityLabel="Extend Session"
            accessibilityHint="Resets the inactivity timer and dismisses this dialog"
          >
            <Text style={styles.primaryButtonText}>Extend Session</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.button, styles.secondaryButton]}
            onPress={handleLockNow}
            accessibilityRole="button"
            accessibilityLabel="Lock now"
            accessibilityHint="Immediately locks the app"
          >
            <Text style={styles.secondaryButtonText}>Lock now</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 24,
    width: '100%',
    maxWidth: 400,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 8,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
    color: '#1a1a1a',
  },
  message: {
    fontSize: 15,
    color: '#444',
    marginBottom: 24,
    lineHeight: 22,
  },
  countdown: {
    fontWeight: '700',
    color: '#d32f2f',
  },
  button: {
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 10,
  },
  primaryButton: {
    backgroundColor: '#1976d2',
  },
  primaryButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 15,
  },
  secondaryButton: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#999',
  },
  secondaryButtonText: {
    color: '#444',
    fontWeight: '500',
    fontSize: 15,
  },
});

export default SessionTimeoutModal;
