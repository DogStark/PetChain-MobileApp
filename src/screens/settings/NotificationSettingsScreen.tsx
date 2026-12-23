import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Notification privacy levels for health data.
 *
 * - full:    Full health content (pet names, medication names, medical details).
 * - minimal: Generic content only. Lock-screen payloads MUST NOT contain any
 *            diagnosis, medication, or location data.
 * - silent:  No visible content at all; delivered silently.
 *
 * Default is `minimal` so a fresh install never leaks health data on a locked
 * device shared with other people.
 */
export type NotificationPrivacyLevel = 'full' | 'minimal' | 'silent';

export const DEFAULT_NOTIFICATION_PRIVACY_LEVEL: NotificationPrivacyLevel = 'minimal';

export const NOTIFICATION_PRIVACY_STORAGE_KEY = '@notification_privacy_level';

/**
 * Notification channels that can be individually configured for quiet hours.
 * The SOS channel is a critical alert and always bypasses quiet hours.
 */
export type NotificationChannel = 'reminders' | 'health' | 'sos';

export interface QuietHoursConfig {
  enabled: boolean;
  /** Window start in 24h "HH:MM" format. */
  start: string;
  /** Window end in 24h "HH:MM" format. */
  end: string;
}

export const QUIET_HOURS_STORAGE_KEY = '@notification_quiet_hours';

export const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  enabled: false,
  start: '22:00',
  end: '07:00',
};

const QUIET_HOURS_CHANNELS: { value: NotificationChannel; title: string; description: string }[] = [
  {
    value: 'reminders',
    title: 'Reminders',
    description: 'Medication and appointment reminders.',
  },
  {
    value: 'health',
    title: 'Health updates',
    description: 'General health and activity notifications.',
  },
  {
    value: 'sos',
    title: 'SOS alerts',
    description: 'Critical alerts always bypass quiet hours.',
  },
];

const PRIVACY_LEVELS: {
  value: NotificationPrivacyLevel;
  title: string;
  description: string;
}[] = [
  {
    value: 'full',
    title: 'Full content',
    description: 'Show pet names, medication names, and medical details on the lock screen.',
  },
  {
    value: 'minimal',
    title: 'Minimal content',
    description:
      'Show a generic reminder only. No diagnosis, medication, or location data on the lock screen.',
  },
  {
    value: 'silent',
    title: 'Silent',
    description: 'Deliver notifications silently with no visible content.',
  },
];

/**
 * Redact a notification payload according to the selected privacy level.
 *
 * In `minimal` mode the returned payload contains no diagnosis, medication,
 * or location data. In `silent` mode no visible content is produced at all.
 * Notification actions are preserved so they keep working without sensitive
 * data being embedded in the payload.
 */
export function redactNotificationPayload(
  payload: Record<string, unknown>,
  level: NotificationPrivacyLevel,
): Record<string, unknown> {
  const actions = payload.actions;

  if (level === 'silent') {
    return {
      ...(actions ? { actions } : {}),
      contentAvailable: true,
      silent: true,
    };
  }

  if (level === 'minimal') {
    return {
      title: 'Health reminder',
      body: 'You have a health reminder. Open the app for details.',
      ...(actions ? { actions } : {}),
      contentAvailable: true,
    };
  }

  return payload;
}

const NotificationSettingsScreen: React.FC = () => {
  const [level, setLevel] = useState<NotificationPrivacyLevel>(
    DEFAULT_NOTIFICATION_PRIVACY_LEVEL,
  );
  const [quietHours, setQuietHours] = useState<QuietHoursConfig>(DEFAULT_QUIET_HOURS);
  const [channelQuietHours, setChannelQuietHours] = useState<
    Record<NotificationChannel, boolean>
  >({
    reminders: true,
    health: true,
    sos: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      try {
        const [stored, storedQuietHours] = await Promise.all([
          AsyncStorage.getItem(NOTIFICATION_PRIVACY_STORAGE_KEY),
          AsyncStorage.getItem(QUIET_HOURS_STORAGE_KEY),
        ]);
        if (mounted && stored) {
          setLevel(stored as NotificationPrivacyLevel);
        }
        if (mounted && storedQuietHours) {
          const parsed = JSON.parse(storedQuietHours) as {
            config?: QuietHoursConfig;
            channels?: Record<NotificationChannel, boolean>;
          };
          if (parsed.config) {
            setQuietHours({ ...DEFAULT_QUIET_HOURS, ...parsed.config });
          }
          if (parsed.channels) {
            setChannelQuietHours((prev) => ({ ...prev, ...parsed.channels, sos: false }));
          }
        }
      } catch {
        // Fall back to the documented default on read failure.
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    load();

    return () => {
      mounted = false;
    };
  }, []);

  const selectLevel = useCallback(async (next: NotificationPrivacyLevel) => {
    setLevel(next);
    setSaving(true);
    try {
      await AsyncStorage.setItem(NOTIFICATION_PRIVACY_STORAGE_KEY, next);
    } catch {
      // Keep the in-memory selection; persistence will retry on next change.
    } finally {
      setSaving(false);
    }
  }, []);

  const persistQuietHours = useCallback(
    async (nextConfig: QuietHoursConfig, nextChannels: Record<NotificationChannel, boolean>) => {
      setSaving(true);
      try {
        await AsyncStorage.setItem(
          QUIET_HOURS_STORAGE_KEY,
          JSON.stringify({ config: nextConfig, channels: nextChannels }),
        );
      } catch {
        // Keep the in-memory selection; persistence will retry on next change.
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  const toggleQuietHours = useCallback(
    (enabled: boolean) => {
      const nextConfig = { ...quietHours, enabled };
      setQuietHours(nextConfig);
      persistQuietHours(nextConfig, channelQuietHours);
    },
    [quietHours, channelQuietHours, persistQuietHours],
  );

  const toggleChannelQuietHours = useCallback(
    (channel: NotificationChannel, enabled: boolean) => {
      if (channel === 'sos') {
        return;
      }
      const nextChannels = { ...channelQuietHours, [channel]: enabled };
      setChannelQuietHours(nextChannels);
      persistQuietHours(quietHours, nextChannels);
    },
    [quietHours, channelQuietHours, persistQuietHours],
  );

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.heading}>Notification privacy</Text>
      <Text style={styles.subheading}>
        Choose how much health information appears in notifications, including on the lock
        screen.
      </Text>

      {PRIVACY_LEVELS.map((option) => {
        const selected = option.value === level;
        return (
          <TouchableOpacity
            key={option.value}
            style={[styles.option, selected && styles.optionSelected]}
            onPress={() => selectLevel(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
          >
            <View style={styles.optionText}>
              <Text style={styles.optionTitle}>{option.title}</Text>
              <Text style={styles.optionDescription}>{option.description}</Text>
            </View>
            <Switch
              value={selected}
              onValueChange={() => selectLevel(option.value)}
              disabled={saving}
            />
          </TouchableOpacity>
        );
      })}

      <Text style={styles.heading}>Quiet hours</Text>
      <Text style={styles.subheading}>
        Notifications sent during quiet hours ({quietHours.start}–{quietHours.end}) are
        deferred until the window ends.
      </Text>

      <View style={styles.option}>
        <View style={styles.optionText}>
          <Text style={styles.optionTitle}>Enable quiet hours</Text>
          <Text style={styles.optionDescription}>
            Defer non-critical notifications to the end of the quiet window.
          </Text>
        </View>
        <Switch
          value={quietHours.enabled}
          onValueChange={toggleQuietHours}
          disabled={saving}
        />
      </View>

      {QUIET_HOURS_CHANNELS.map((channel) => {
        const isSos = channel.value === 'sos';
        const enabled = isSos ? false : channelQuietHours[channel.value];
        return (
          <View key={channel.value} style={styles.option}>
            <View style={styles.optionText}>
              <Text style={styles.optionTitle}>{channel.title}</Text>
              <Text style={styles.optionDescription}>{channel.description}</Text>
            </View>
            <Switch
              value={enabled}
              onValueChange={(value) => toggleChannelQuietHours(channel.value, value)}
              disabled={saving || isSos || !quietHours.enabled}
            />
          </View>
        );
      })}

      <Text style={styles.footnote}>
        Default: minimal. Notification actions continue to work in every mode without
        embedding sensitive data in the payload.
      </Text>
      <Text style={styles.footnote}>
        Geofence zone enter/exit alerts are configured per pet (Home, Vet clinic, Park) with SOS, appointment, and general channels.
      </Text>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heading: {
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 8,
  },
  subheading: {
    fontSize: 14,
    color: '#555',
    marginBottom: 16,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 10,
    marginBottom: 12,
  },
  optionSelected: {
    borderColor: '#2f6fed',
    backgroundColor: '#f2f6ff',
  },
  optionText: {
    flex: 1,
    paddingRight: 12,
  },
  optionTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 4,
  },
  optionDescription: {
    fontSize: 13,
    color: '#666',
  },
  footnote: {
    fontSize: 12,
    color: '#888',
    marginTop: 8,
  },
});

export default NotificationSettingsScreen;
