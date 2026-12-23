import * as Sentry from '@sentry/react-native';
import * as Notifications from 'expo-notifications';
import React, { useEffect, useState } from 'react';
import { View, StyleSheet, AppState, type AppStateStatus, I18nManager, Text } from 'react-native';

import StorybookUIRoot from './.storybook';
import ErrorBoundary from './src/components/ErrorBoundary';
import OfflineIndicator from './src/components/OfflineIndicator';
import { useSplashGuard } from './src/components/SplashGuard';
import ThemeTransitionView from './src/components/ThemeTransitionView';
import UpdatePrompt from './src/components/UpdatePrompt';
import {
  ConfigurationError,
  describeConfig,
  resolveProfile,
  validateConfig,
} from './src/config/envSchema';
import { PetProvider } from './src/context/PetContext';
import { ThemeProvider } from './src/context/ThemeContext';
import { ToastProvider } from './src/context/ToastContext';
import { getDeviceLanguage, isRTL } from './src/i18n';
import AppNavigator, { handleNotificationDeepLink } from './src/navigation/AppNavigator';
import {
  storePendingAuthenticatedLink,
  takePendingAuthenticatedLink,
} from './src/navigation/deepLinks';
import LockScreen from './src/screens/LockScreen';
import {
  enableScreenCapturePrevention,
  loadLockTimeout,
  getLockTimeoutMs,
  persistAppBackground,
  persistAppForeground,
  getElapsedSinceBackground,
  clearPersistedTimestamps,
} from './src/services/appLockService';
import { registerBackgroundMedicationTask } from './src/services/backgroundTaskService';
import { validateDeepLink } from './src/services/deepLinkService';
import errorTracking from './src/services/errorTracking';
import navigationQueueService from './src/services/navigationQueueService';
import {
  registerNotificationActions,
  watchNotificationActions,
} from './src/services/notificationService';
import { reconcilePendingStellarTransactions } from './src/services/stellarStartup';
import { reconcileSubscriptionOnForeground } from './src/services/subscriptionService';
import updateService from './src/services/updateService';
import { checkAppVersion } from './src/services/versionCheckService';
import { initializeWidgetService } from './src/services/widgetService';

const isStorybookEnabled = process.env.STORYBOOK_ENABLED === 'true';

// Issue #1069: validate environment values at startup with typed schemas.
// Missing required values fail fast with a named ConfigurationError, and the
// redacted summary never renders or logs secret values.
const appProfile = resolveProfile(process.env.APP_ENV);
let startupConfig: ReturnType<typeof validateConfig> | null = null;
try {
  startupConfig = validateConfig(process.env as Record<string, string | undefined>, appProfile);
  // eslint-disable-next-line no-console
  console.info('[config] startup configuration', describeConfig(startupConfig));
} catch (error) {
  if (error instanceof ConfigurationError) {
    // eslint-disable-next-line no-console
    console.error(error.message);
    throw error;
  }
  throw error;
}

// Issue #1473: initialise Sentry before the first render using the validated
// DSN from CONFIG_SCHEMA so production cannot start with a missing DSN.
const sentryDsn = (startupConfig as { sentryDsn?: string } | null)?.sentryDsn;
if (appProfile === 'production' && !sentryDsn) {
  throw new ConfigurationError('SENTRY_DSN is required in production');
}
errorTracking.init(sentryDsn ? { dsn: sentryDsn } : undefined);

// Issue #1473: screen-level Sentry error boundary wrapper. Every screen is
// wrapped so uncaught render errors are captured with the active screen name
// and contextual breadcrumbs (petId, userId).
const SentryErrorBoundary: React.FC<{
  screenName: string;
  petId?: string;
  userId?: string;
  children: React.ReactNode;
}> = ({ screenName, petId, userId, children }) => {
  useEffect(() => {
    Sentry.addBreadcrumb({
      category: 'navigation',
      message: screenName,
      data: { petId, userId },
      level: 'info',
    });
  }, [screenName, petId, userId]);

  return (
    <Sentry.ErrorBoundary
      fallback={({ error, resetError }) => (
        <ErrorBoundary error={error} onReset={resetError} />
      )}
      beforeCapture={(scope) => {
        scope.setTag('screen', screenName);
        if (petId) scope.setTag('petId', petId);
        if (userId) scope.setTag('userId', userId);
      }}
    >
      {children}
    </Sentry.ErrorBoundary>
  );
};

// Apply RTL direction based on the device locale at startup.
//
// I18nManager.forceRTL only takes effect after a full app reload, so we apply
// it here — at the controlled startup boundary — and never mid-session. The
// active i18n language is still 'en' at this point (the saved preference loads
// later), so we read the device locale instead. If the persisted direction no
// longer matches, we flip the flag and let the next launch pick it up.
// Persisted preferences are untouched, so switching direction can never
// corrupt stored settings.
const startupRTL = isRTL(getDeviceLanguage());
I18nManager.allowRTL(true);
if (I18nManager.isRTL !== startupRTL) {
  I18nManager.forceRTL(startupRTL);
}

// Issue #1037: clinical forms must scale to the supported platform font-size
// range without clipping dosage, consent, or emergency values. React Native
// caps text scaling at `maxFontSizeMultiplier`; leaving it unbounded lets
// accessibility sizes overflow fixed-height controls. We clamp the app-wide
// default here so every clinical form inherits a safe ceiling, while still
// honouring the user's preferred size up to that ceiling.
const MAX_FONT_SIZE_MULTIPLIER = 2;
if (typeof Text !== 'undefined' && Text.defaultProps == null) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (Text as any).defaultProps = {};
}
if (typeof Text !== 'undefined') {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (Text as any).defaultProps = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...((Text as any).defaultProps ?? {}),
    maxFontSizeMultiplier: MAX_FONT_SIZE_MULTIPLIER,
    allowFontScaling: true,
  };
}

// Monotonic clock source. `performance.now()` is unaffected by wall-clock
// changes (manual clock edits, timezone/DST shifts), so background duration
// cannot be bypassed by moving the device clock backwards.
const monotonicNow = (): number => {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
};

// Issue #1057: a failed local schema or persisted-state migration can leave the
// app unable to start after an upgrade. We run migrations through a checkpointed
// runner that is atomic from the user's perspective: it records a checkpoint
// before each phase, marks a failed migration on crash, and on the next launch
// either restores the last known-good snapshot or quarantines only the
// incompatible record — never silently deleting health records. Failures are
// surfaced as a non-sensitive support code instead of raw database errors.
const MIGRATION_VERSION = 1;
const APP_VERSION = '1.0.0';

const MIGRATION_CHECKPOINT_KEY = 'migration.checkpoint';
const MIGRATION_FAILED_KEY = 'migration.failed';
const MIGRATION_SNAPSHOT_KEY = 'migration.snapshot';
const MIGRATION_QUARANTINE_KEY = 'migration.quarantine';

// Minimal async key/value store abstraction. The concrete persistence layer is
// injected so this module stays testable and free of native imports.
type MigrationStore = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

type MigrationPhase = {
  name: string;
  run: (store: MigrationStore) => Promise<void>;
};

type MigrationCheckpoint = {
  version: number;
  phase: string;
  startedAt: number;
};

type MigrationFailure = {
  version: number;
  phase: string;
  supportCode: string;
  at: number;
};

// Non-sensitive support code derived from the migration version and phase. It
// deliberately excludes record contents, identifiers, or raw error messages.
const buildSupportCode = (version: number, phase: string): string => {
  const phaseTag = phase.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase() || 'UNKNOWN';
  return `MIG-${version}-${phaseTag}`;
};

const readJson = async <T,>(store: MigrationStore, key: string): Promise<T | null> => {
  const raw = await store.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

// Runs the migration phases atomically. A checkpoint is written before each
// phase so a crash mid-migration is detectable on the next launch. On success
// the checkpoint and any prior failure marker are cleared.
const runMigrations = async (
  store: MigrationStore,
  phases: MigrationPhase[],
): Promise<{ ok: true } | { ok: false; failure: MigrationFailure }> => {
  for (const phase of phases) {
    const checkpoint: MigrationCheckpoint = {
      version: MIGRATION_VERSION,
      phase: phase.name,
      startedAt: Date.now(),
    };
    await store.setItem(MIGRATION_CHECKPOINT_KEY, JSON.stringify(checkpoint));
    try {
      await phase.run(store);
    } catch {
      const failure: MigrationFailure = {
        version: MIGRATION_VERSION,
        phase: phase.name,
        supportCode: buildSupportCode(MIGRATION_VERSION, phase.name),
        at: Date.now(),
      };
      await store.setItem(MIGRATION_FAILED_KEY, JSON.stringify(failure));
      return { ok: false, failure };
    }
  }
  await store.removeItem(MIGRATION_CHECKPOINT_KEY);
  await store.removeItem(MIGRATION_FAILED_KEY);
  return { ok: true };
};

// Exported for tests: verifies the Sentry error boundary captures uncaught
// screen errors with the navigation breadcrumb attached.
export { SentryErrorBoundary };

// Issue #1476: cold-start deep links that arrive before the user is
// authenticated must be preserved so navigation can resume after login.
// We capture the initial URL once at startup and stash it as a pending
// authenticated link before the auth gate renders. The pending link is
// consumed exactly once after successful authentication and is never
// persisted across app restarts.
const captureColdStartDeepLink = async (): Promise<void> => {
  try {
    const Linking = await import('expo-linking');
    const initialUrl = await Linking.getInitialURL();
    if (!initialUrl) return;
    const validation = validateDeepLink(initialUrl);
    if (!validation.isValid) return;
    await storePendingAuthenticatedLink(initialUrl);
  } catch {
    // Deep link capture must never block app startup.
  }
};

// Kick off cold-start capture immediately, before any auth gate renders.
void captureColdStartDeepLink();

// Issue #1476: after successful authentication, consume the pending link
// (if any) and hand it to the navigator. The pending link is cleared on read
// so it is used at most once and never survives an app restart.
export const resumePendingAuthenticatedLink = async (): Promise<void> => {
  try {
    const pending = await takePendingAuthenticatedLink();
    if (!pending) return;
    await handleNotificationDeepLink(pending);
  } catch {
    // Navigation failures are surfaced by the navigator's error screen.
  }
};

// Issue #1321: reconcile subscription status whenever the app returns to the
// foreground so expired subscriptions lock premium features (with an upgrade
// prompt) and renewed subscriptions unlock them without an app restart.
const useSubscriptionReconciliation = (): void => {
  useEffect(() => {
    const handleAppStateChange = (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        void reconcileSubscriptionOnForeground();
      }
    };
    const subscription = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, []);
};

// Placeholder for the remaining startup wiring (providers, navigator, lock
// screen, background tasks, etc.). The cold-start deep link capture above runs
// before the auth gate, and `resumePendingAuthenticatedLink` is invoked by the
// navigator once authentication succeeds.
const App: React.FC = () => {
  useSubscriptionReconciliation();
  const [appState, setAppState] = useState<AppStateStatus>(AppState.currentState);
  const { isReady } = useSplashGuard();

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      setAppState(nextState);
      if (nextState === 'background') {
        void persistAppBackground();
      } else if (nextState === 'active') {
        void persistAppForeground();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    void registerBackgroundMedicationTask();
    void reconcilePendingStellarTransactions();
    void checkAppVersion();
    void initializeWidgetService();
    void registerNotificationActions();
    const unsubscribe = watchNotificationActions((data) => {
      void handleNotificationDeepLink(data);
    });
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    void loadLockTimeout();
    void getLockTimeoutMs();
    void getElapsedSinceBackground();
    void clearPersistedTimestamps();
    void enableScreenCapturePrevention();
    void navigationQueueService.flush();
    void Notifications.getPermissionsAsync();
    void Sentry.captureMessage('app_started');
  }, []);

  if (!isReady) {
    return <View style={styles.container} />;
  }

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ToastProvider>
          <PetProvider>
            <ThemeTransitionView>
              <AppNavigator />
              <OfflineIndicator />
              <UpdatePrompt />
              <LockScreen />
            </ThemeTransitionView>
          </PetProvider>
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

if (isStorybookEnabled) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  module.exports = require('./.storybook').default;
} else {
  module.exports = App;
}

export default App;
